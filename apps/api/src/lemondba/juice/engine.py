"""Investigation engine.

A fixed state machine, not a free-running agent:

    preflight -> triage -> planning -> collecting -> analyzing -> verifying -> completed

Each phase is bounded (duration, iterations, tool calls, repeated calls, tokens), every
transition is persisted, and the run can be cancelled at any await. If no usable local
model exists the engine still finishes, with deterministic findings only.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ValidationError
from sqlalchemy import select, update

from lemondba.config import Settings
from lemondba.core.errors import ConnectorError, InferenceError, InferenceUnavailable, PolicyDenied
from lemondba.core.util import json_dumps, new_id, utcnow
from lemondba.juice import prompts
from lemondba.juice.events import TERMINAL_STATUSES, EventBus
from lemondba.juice.schemas import Conclusion, Plan, VerifierReply, extract_json
from lemondba.peel.base import TargetConfig
from lemondba.pulp import verifier
from lemondba.pulp.evidence import EvidenceRecord
from lemondba.pulp.verifier import Claim, ClaimVerdict
from lemondba.security.policy import ToolBudget
from lemondba.squeeze.provider import ChatResult, ToolCall
from lemondba.squeeze.runtime import InferenceRuntime, ResolvedModel
from lemondba.store import models as orm
from lemondba.store.db import Database
from lemondba.zest.executor import InvocationContext, TargetProfile, ToolExecutor
from lemondba.zest.rules import RuleFinding, evaluate_rules
from lemondba.zest.tools import (
    ROLE_PERFORMANCE,
    ROLE_RELIABILITY,
    ROLE_TRIAGE,
    ToolRegistry,
)
from lemondba.zest.triage import TRIAGE_TOOLS

log = logging.getLogger(__name__)

_RELIABILITY_WORDS = (
    "block",
    "lock",
    "deadlock",
    "hang",
    "hung",
    "stuck",
    "wait",
    "timeout",
    "timing out",
    "connection",
    "idle in transaction",
)
_RELIABILITY_RULES = {"pg.blocking_chain", "pg.long_running_transaction", "pg.connection_pressure"}
CHARS_PER_TOKEN = 3.0  # deliberately conservative estimate, used only for budgeting


class _LimitReached(Exception):
    """An investigation limit was hit; finish with what has been collected."""


def target_config(row: orm.DatabaseTarget) -> TargetConfig:
    return TargetConfig(
        id=row.id,
        name=row.name,
        engine=row.engine,
        host=row.host,
        port=row.port,
        database=row.database,
        username=row.username,
        secret_ref=row.secret_ref,
        sslmode=row.sslmode,
    )


def select_role(question: str, rule_findings: list[RuleFinding]) -> str:
    """Deterministic routing to a specialist role."""
    text = question.lower()
    if any(f.rule_id in _RELIABILITY_RULES for f in rule_findings):
        return ROLE_RELIABILITY
    if any(word in text for word in _RELIABILITY_WORDS):
        return ROLE_RELIABILITY
    return ROLE_PERFORMANCE


@dataclass
class _Run:
    investigation_id: str
    target: TargetConfig
    limits: dict[str, Any]
    budget: ToolBudget
    deadline: float
    started: float
    evidence: dict[str, EvidenceRecord] = field(default_factory=dict)
    rule_findings: list[RuleFinding] = field(default_factory=list)
    resolved: ResolvedModel | None = None
    role: str = ROLE_PERFORMANCE
    limit_note: str | None = None
    usage: dict[str, Any] = field(
        default_factory=lambda: {
            "llm_calls": 0,
            "llm_latency_ms": 0.0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "token_counts_estimated": False,
            "ttft_ms": [],
            "tokens_per_second": [],
            "tokens_per_second_sources": [],
            "tool_calls_requested": 0,
            "tool_calls_succeeded": 0,
            "tool_calls_failed": 0,
            "tool_calls_denied": 0,
            "tool_calls_malformed": 0,
            "structured_output": {},
        }
    )

    @property
    def tokens_used(self) -> int:
        return int(self.usage["prompt_tokens"] + self.usage["completion_tokens"])


class InvestigationEngine:
    def __init__(
        self,
        settings: Settings,
        db: Database,
        runtime: InferenceRuntime,
        executor: ToolExecutor,
        registry: ToolRegistry,
        bus: EventBus,
    ) -> None:
        self.settings = settings
        self.db = db
        self.runtime = runtime
        self.executor = executor
        self.registry = registry
        self.bus = bus
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # Sequential by default so several models are never loaded at once.
        self._slots = asyncio.Semaphore(max(settings.agent_concurrency, 1))

    # --- lifecycle ---------------------------------------------------------

    def default_limits(self) -> dict[str, Any]:
        s = self.settings
        return {
            "max_seconds": s.investigation_max_seconds,
            "max_iterations": s.investigation_max_iterations,
            "max_tool_calls": s.investigation_max_tool_calls,
            "max_repeated_tool_calls": s.investigation_max_repeated_tool_calls,
            "max_tokens": s.investigation_max_tokens,
            "max_concurrent_db_queries": s.db_max_concurrent_queries,
        }

    async def create(self, target_id: str, question: str, trigger: str = "user") -> str:
        investigation_id = new_id("inq")
        async with self.db.sessions() as session:
            session.add(
                orm.Investigation(
                    id=investigation_id,
                    target_id=target_id,
                    question=question,
                    trigger=trigger,
                    limits=self.default_limits(),
                    inference_provider=self.runtime.provider.name,
                    inference_is_mock=self.runtime.provider.is_mock,
                )
            )
            await session.commit()
        return investigation_id

    def start(self, investigation_id: str) -> asyncio.Task[None]:
        task = asyncio.create_task(self._guarded(investigation_id), name=investigation_id)
        self._tasks[investigation_id] = task
        task.add_done_callback(lambda _: self._tasks.pop(investigation_id, None))
        return task

    def is_running(self, investigation_id: str) -> bool:
        return investigation_id in self._tasks

    async def cancel(self, investigation_id: str) -> bool:
        task = self._tasks.get(investigation_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def recover_interrupted(self) -> int:
        """Mark investigations left running by a previous process as interrupted."""
        async with self.db.sessions() as session:
            result = await session.execute(
                update(orm.Investigation)
                .where(orm.Investigation.status.in_(["created", "running"]))
                .values(
                    status="interrupted",
                    completed_at=utcnow(),
                    error="the application stopped while this investigation was running",
                )
            )
            await session.commit()
            return result.rowcount or 0  # pyright: ignore[reportAttributeAccessIssue]

    # --- persistence helpers --------------------------------------------------

    async def _event(self, investigation_id: str, type_: str, payload: dict[str, Any]) -> None:
        async with self.db.sessions() as session:
            row = orm.TimelineEvent(investigation_id=investigation_id, type=type_, payload=payload)
            session.add(row)
            await session.commit()
            event = {"seq": row.seq, "ts": row.ts.isoformat(), "type": type_, "payload": payload}
        self.bus.publish(investigation_id, event)

    async def _update(self, investigation_id: str, **values: Any) -> None:
        async with self.db.sessions() as session:
            await session.execute(
                update(orm.Investigation)
                .where(orm.Investigation.id == investigation_id)
                .values(**values)
            )
            await session.commit()

    async def _phase(self, run: _Run, phase: str) -> None:
        await self._update(run.investigation_id, phase=phase)
        await self._event(run.investigation_id, "phase", {"phase": phase})

    async def _finish(
        self, investigation_id: str, status: str, *, error: str | None = None, **values: Any
    ) -> None:
        assert status in TERMINAL_STATUSES
        await self._update(
            investigation_id, status=status, completed_at=utcnow(), error=error, **values
        )
        await self._event(investigation_id, "status", {"status": status, "error": error})

    # --- run ---------------------------------------------------------------------

    async def _guarded(self, investigation_id: str) -> None:
        try:
            async with self._slots:
                await self._execute(investigation_id)
        except asyncio.CancelledError:
            await asyncio.shield(
                self._finish(investigation_id, "cancelled", error="cancelled before completion")
            )
        except Exception as exc:
            log.exception("investigation failed", extra={"investigation": investigation_id})
            await self._finish(
                investigation_id, "failed", error=f"{type(exc).__name__}: {exc}"[:500]
            )

    async def _execute(self, investigation_id: str) -> None:
        async with self.db.sessions() as session:
            investigation = await session.get(orm.Investigation, investigation_id)
            if investigation is None:
                return
            target_row = await session.get(orm.DatabaseTarget, investigation.target_id)
            question = investigation.question
            limits = dict(investigation.limits)
        if target_row is None:
            await self._finish(investigation_id, "failed", error="target no longer exists")
            return

        now = time.monotonic()
        run = _Run(
            investigation_id=investigation_id,
            target=target_config(target_row),
            limits=limits,
            budget=ToolBudget(limits["max_tool_calls"], limits["max_repeated_tool_calls"]),
            deadline=now + limits["max_seconds"],
            started=now,
        )
        await self._update(investigation_id, status="running", started_at=utcnow())
        await self._event(investigation_id, "status", {"status": "running"})

        # 1. Preflight: identify the target and what it supports.
        await self._phase(run, "preflight")
        try:
            profile = await self.executor.profile(run.target, refresh=True)
        except ConnectorError as exc:
            await self._finish(
                investigation_id, "failed", error=f"cannot reach the target database: {exc}"
            )
            return
        target_info = {
            "name": run.target.name,
            "engine": profile.info.engine,
            "engine_version": profile.info.engine_version,
            "read_only_enforced": profile.info.read_only_enforced,
        }
        unavailable = [
            f"{tool.name} ({cap.reason})"
            for tool in self.registry.all()
            if (cap := profile.capabilities.get(tool.operation)) is not None and not cap.supported
        ]
        await self._event(
            investigation_id,
            "target_identified",
            {**target_info, "unavailable_tools": unavailable},
        )

        # 2. Deterministic triage (no model involved).
        await self._phase(run, "triage")
        for tool_name, params in TRIAGE_TOOLS:
            await self._run_tool(run, tool_name, params, ROLE_TRIAGE)
        run.rule_findings = evaluate_rules(list(run.evidence.values()))
        await self._store_rule_findings(run)
        run.role = select_role(question, run.rule_findings)
        await self._update(investigation_id, agent_role=run.role)

        # 3. Is a usable local model available? If not, finish deterministically.
        try:
            run.resolved = await self.runtime.resolve("investigation")
        except InferenceUnavailable as exc:
            await self._event(
                investigation_id, "inference_unavailable", {"code": exc.code, "reason": exc.reason}
            )
            await self._finish_deterministic(run, f"AI analysis was skipped: {exc.reason}")
            return
        resolved = run.resolved
        await self._update(
            investigation_id,
            inference_model=resolved.model.id,
            inference_note=resolved.verdict.summary,
        )
        await self._event(
            investigation_id,
            "model_selected",
            {
                "model": resolved.model.id,
                "recipe": resolved.model.recipe,
                "provider": self.runtime.provider.name,
                "is_mock": self.runtime.provider.is_mock,
                "local_execution": resolved.verdict.summary,
                "tool_calling_check": resolved.probe.detail,
                "context_window": resolved.context_window,
                "context_window_source": resolved.context_window_source,
            },
        )

        try:
            await self._ai_phases(run, question, target_info, unavailable, profile)
        except _LimitReached as limit:
            await self._event(investigation_id, "limit_reached", {"limit": str(limit)})
            await self._finish_deterministic(
                run, f"AI analysis stopped early: {limit}", determination="analysis_failed"
            )
        except InferenceError as exc:
            await self._event(investigation_id, "inference_error", {"error": str(exc)[:400]})
            await self._finish_deterministic(
                run, f"AI analysis failed: {exc}", determination="analysis_failed"
            )

    async def _ai_phases(
        self,
        run: _Run,
        question: str,
        target_info: dict[str, Any],
        unavailable: list[str],
        profile: TargetProfile,
    ) -> None:
        investigation_id = run.investigation_id
        tools = [
            tool
            for tool in self.registry.for_role(run.role)
            if (cap := profile.capabilities.get(tool.operation)) is not None and cap.supported
        ]
        rule_dicts = [f.as_dict() for f in run.rule_findings]

        # 4. Planning: hypotheses and a short plan.
        await self._phase(run, "planning")
        plan = await self._structured(
            run,
            "plan",
            Plan,
            [
                {"role": "system", "content": prompts.PLAN_SYSTEM},
                {
                    "role": "user",
                    "content": prompts.plan_user(
                        question,
                        target_info,
                        [t.name for t in tools],
                        unavailable,
                        rule_dicts,
                        self._blocks(run, max_rows=5, max_chars=1500),
                    ),
                },
            ],
            max_tokens=512,
        )
        hypotheses = plan.hypotheses if plan else []
        steps = plan.plan if plan else []
        hypothesis_ids: dict[str, str] = {}
        async with self.db.sessions() as session:
            for statement in hypotheses:
                row = orm.Hypothesis(
                    id=new_id("hyp"), investigation_id=investigation_id, statement=statement
                )
                hypothesis_ids[_norm(statement)] = row.id
                session.add(row)
            await session.commit()
        await self._update(investigation_id, plan=steps)
        await self._event(
            investigation_id, "plan_created", {"hypotheses": hypotheses, "plan": steps}
        )

        # 5. Collection: the specialist role requests tools; the policy engine decides.
        await self._phase(run, "collecting")
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": prompts.collect_system(run.role)},
            {
                "role": "user",
                "content": prompts.collect_user(
                    question,
                    target_info,
                    hypotheses,
                    steps,
                    unavailable,
                    self._blocks(run, max_rows=10, max_chars=3000),
                ),
            },
        ]
        tool_schemas = [t.openai_tool() for t in tools]
        collector_summary = ""
        for iteration in range(1, run.limits["max_iterations"] + 1):
            if run.budget.remaining == 0:
                run.limit_note = "the tool-call limit was reached before collection finished"
                break
            if time.monotonic() >= run.deadline:
                run.limit_note = "the time limit was reached before collection finished"
                break
            try:
                result = await self._llm(run, "collect", messages, tools=tool_schemas)
            except _LimitReached as limit:
                run.limit_note = f"collection stopped early: {limit}"
                break
            if not result.tool_calls:
                collector_summary = result.content
                break
            messages.append(_assistant_message(result))
            for call in result.tool_calls:
                content = await self._model_tool_call(run, call)
                messages.append({"role": "tool", "tool_call_id": call.id, "content": content})
            if iteration == run.limits["max_iterations"]:
                run.limit_note = "the iteration limit was reached before collection finished"
        if run.limit_note:
            await self._event(investigation_id, "limit_reached", {"limit": run.limit_note})

        # 6. Analysis: structured conclusion from the stored evidence.
        await self._phase(run, "analyzing")
        conclusion = await self._structured(
            run,
            "conclude",
            Conclusion,
            [
                {"role": "system", "content": prompts.CONCLUDE_SYSTEM},
                {
                    "role": "user",
                    "content": prompts.conclude_user(
                        question,
                        target_info,
                        hypotheses,
                        rule_dicts,
                        collector_summary,
                        self._blocks(run, max_rows=20, max_chars=self._evidence_char_budget(run)),
                        run.limit_note,
                    ),
                },
            ],
            max_tokens=self.settings.max_output_tokens,
        )
        if conclusion is None:
            await self._finish_deterministic(
                run,
                "the model did not produce a valid structured assessment",
                determination="analysis_failed",
            )
            return
        await self._event(
            investigation_id,
            "conclusion_drafted",
            {"determination": conclusion.determination, "summary": conclusion.summary},
        )

        # 7. Verification: deterministic citation checks, then an independent model pass.
        await self._phase(run, "verifying")
        claims = _claims(conclusion)
        verdicts = verifier.verify_claims(claims, run.evidence)
        llm_verified = False
        if self.settings.investigation_llm_verifier and claims:
            llm_verified = await self._llm_verify(run, claims, verdicts)
        await self._finalize(run, conclusion, claims, verdicts, hypothesis_ids, llm_verified)

    # --- tools -------------------------------------------------------------------

    async def _run_tool(
        self, run: _Run, tool_name: str, raw_params: Any, requested_by: str
    ) -> tuple[EvidenceRecord | None, PolicyDenied | None]:
        ctx = InvocationContext(
            target=run.target,
            requested_by=requested_by,
            investigation_id=run.investigation_id,
            budget=run.budget,
        )
        await self._event(
            run.investigation_id,
            "tool_requested",
            {"tool": str(tool_name)[:80], "parameters": _bounded(raw_params), "by": requested_by},
        )
        try:
            evidence = await self.executor.execute(tool_name, raw_params, ctx)
        except PolicyDenied as denied:
            await self._event(
                run.investigation_id,
                "tool_denied",
                {"tool": str(tool_name)[:80], "code": denied.code, "reason": denied.reason},
            )
            return None, denied
        run.evidence[evidence.evidence_id] = evidence
        await self._event(
            run.investigation_id,
            "tool_completed",
            {
                "tool": evidence.tool_name,
                "evidence_id": evidence.evidence_id,
                "row_count": evidence.row_count,
                "truncated": evidence.truncated,
                "duration_ms": evidence.duration_ms,
                "error": evidence.error.model_dump() if evidence.error else None,
                "by": requested_by,
            },
        )
        return evidence, None

    async def _model_tool_call(self, run: _Run, call: ToolCall) -> str:
        """Handle one tool call requested by the model and return the tool message content."""
        run.usage["tool_calls_requested"] += 1
        try:
            arguments = json.loads(call.arguments) if call.arguments.strip() else {}
        except json.JSONDecodeError:
            run.usage["tool_calls_malformed"] += 1
            await self._event(
                run.investigation_id,
                "tool_denied",
                {
                    "tool": call.name[:80],
                    "code": "malformed_arguments",
                    "reason": "arguments were not valid JSON",
                },
            )
            return json_dumps({"error": "malformed_arguments", "reason": "send a JSON object"})
        evidence, denied = await self._run_tool(run, call.name, arguments, run.role)
        if denied is not None or evidence is None:
            run.usage["tool_calls_denied"] += 1
            code = denied.code if denied else "denied"
            reason = denied.reason if denied else "request refused"
            return json_dumps({"error": "denied", "code": code, "reason": reason})
        run.usage["tool_calls_succeeded" if evidence.ok else "tool_calls_failed"] += 1
        return json_dumps(evidence.for_model(max_rows=15, max_chars=4000))

    def _blocks(self, run: _Run, *, max_rows: int, max_chars: int) -> list[str]:
        return [
            prompts.evidence_block(e.for_model(max_rows=max_rows, max_chars=max_chars))
            for e in run.evidence.values()
        ]

    def _evidence_char_budget(self, run: _Run, records: int | None = None) -> int:
        """Characters available per evidence record in a prompt that shows `records` of them
        (all of the investigation's evidence by default)."""
        assert run.resolved is not None
        input_tokens = run.resolved.context_window - self.settings.max_output_tokens - 1200
        total_chars = max(int(input_tokens * CHARS_PER_TOKEN), 2000)
        shown = len(run.evidence) if records is None else records
        return max(total_chars // max(shown, 1), 800)

    # --- model calls -------------------------------------------------------------

    def _fit_context(self, run: _Run, messages: list[dict[str, Any]], reserve: int) -> None:
        """Shrink old tool results until the prompt fits the model's context window."""
        assert run.resolved is not None
        limit_chars = (run.resolved.context_window - reserve - 256) * CHARS_PER_TOKEN

        def size() -> int:
            return sum(len(json_dumps(m)) for m in messages)

        for message in messages:
            if size() <= limit_chars:
                return
            if message.get("role") != "tool" or len(message.get("content") or "") < 400:
                continue
            try:
                envelope = json.loads(message["content"])
            except json.JSONDecodeError:
                continue
            message["content"] = json_dumps(
                {
                    "evidence_id": envelope.get("evidence_id"),
                    "tool": envelope.get("tool"),
                    "row_count": envelope.get("row_count"),
                    "note": "rows omitted to fit the model context; the evidence is stored",
                }
            )

    async def _llm(
        self,
        run: _Run,
        purpose: str,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        json_mode: bool = False,
        max_tokens: int | None = None,
    ) -> ChatResult:
        assert run.resolved is not None
        if run.tokens_used >= run.limits["max_tokens"]:
            raise _LimitReached("the token limit was reached")
        remaining = run.deadline - time.monotonic()
        if remaining <= 0:
            raise _LimitReached("the time limit was reached")
        out_tokens = max_tokens or self.settings.max_output_tokens
        self._fit_context(run, messages, out_tokens)
        try:
            result = await asyncio.wait_for(
                self.runtime.provider.chat(
                    model=run.resolved.model.id,
                    messages=messages,
                    tools=tools,
                    json_mode=json_mode,
                    max_tokens=out_tokens,
                    purpose=purpose,
                ),
                timeout=remaining,
            )
        except TimeoutError:
            raise _LimitReached("the time limit was reached during inference") from None
        metrics = result.metrics
        usage = run.usage
        usage["llm_calls"] += 1
        usage["llm_latency_ms"] += metrics.latency_ms
        if metrics.prompt_tokens is None or metrics.completion_tokens is None:
            # The server did not report usage; budget with an estimate and say so.
            usage["token_counts_estimated"] = True
            prompt_tokens = int(sum(len(json_dumps(m)) for m in messages) / CHARS_PER_TOKEN)
            completion_tokens = int(len(result.content) / CHARS_PER_TOKEN)
        else:
            prompt_tokens, completion_tokens = metrics.prompt_tokens, metrics.completion_tokens
        usage["prompt_tokens"] += prompt_tokens
        usage["completion_tokens"] += completion_tokens
        if metrics.time_to_first_token_ms is not None:
            usage["ttft_ms"].append(metrics.time_to_first_token_ms)
        if metrics.tokens_per_second is not None:
            usage["tokens_per_second"].append(metrics.tokens_per_second)
            usage["tokens_per_second_sources"].append(metrics.tokens_per_second_source)
        self.runtime.record_metrics(purpose, run.resolved.model.id, metrics)
        await self._event(
            run.investigation_id,
            "model_call",
            {
                "purpose": purpose,
                "latency_ms": metrics.latency_ms,
                "time_to_first_token_ms": metrics.time_to_first_token_ms,
                "prompt_tokens": metrics.prompt_tokens,
                "completion_tokens": metrics.completion_tokens,
                "tokens_per_second": metrics.tokens_per_second,
                "tool_calls": [c.name for c in result.tool_calls],
            },
        )
        return result

    async def _structured[T: BaseModel](
        self,
        run: _Run,
        purpose: str,
        schema: type[T],
        messages: list[dict[str, Any]],
        *,
        max_tokens: int,
    ) -> T | None:
        """One structured call with a single repair attempt. Records output validity."""
        outcome = "valid"
        for attempt in (1, 2):
            result = await self._llm(run, purpose, messages, json_mode=True, max_tokens=max_tokens)
            try:
                parsed = schema.model_validate(extract_json(result.content))
            except (ValueError, ValidationError) as exc:
                problem = (
                    "; ".join(
                        f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}"
                        for e in exc.errors()[:4]
                    )
                    if isinstance(exc, ValidationError)
                    else str(exc)
                )
                if attempt == 2:
                    run.usage["structured_output"][purpose] = "invalid"
                    await self._event(
                        run.investigation_id,
                        "structured_output_invalid",
                        {"purpose": purpose, "problem": problem[:300]},
                    )
                    return None
                outcome = "repaired"
                messages = [
                    *messages,
                    {"role": "assistant", "content": result.content[:4000]},
                    {
                        "role": "user",
                        "content": f"That reply was not usable: {problem[:300]}. Reply again "
                        "with only the corrected JSON object.",
                    },
                ]
                continue
            run.usage["structured_output"][purpose] = outcome
            return parsed
        return None

    async def _llm_verify(
        self, run: _Run, claims: list[Claim], verdicts: dict[str, ClaimVerdict]
    ) -> bool:
        cited = {e for claim in claims for e in claim.evidence_ids if e in run.evidence}
        # Only cited records are shown, so the budget is shared among those alone.
        budget = self._evidence_char_budget(run, len(cited))
        blocks = [
            prompts.evidence_block(run.evidence[e].for_model(max_rows=20, max_chars=budget))
            for e in sorted(cited)
        ]
        payload = [
            {"claim_id": c.claim_id, "claim": c.text[:600], "evidence_ids": c.evidence_ids}
            for c in claims
            if c.evidence_ids
        ]
        if not payload:
            return False
        try:
            reply = await self._structured(
                run,
                "verify",
                VerifierReply,
                [
                    {"role": "system", "content": prompts.VERIFY_SYSTEM},
                    {"role": "user", "content": prompts.verify_user(payload, blocks)},
                ],
                max_tokens=768,
            )
        except (_LimitReached, InferenceError) as exc:
            await self._event(
                run.investigation_id, "verification_skipped", {"reason": str(exc)[:300]}
            )
            return False
        if reply is None:
            return False
        for item in reply.verdicts:
            if item.claim_id in verdicts:
                verifier.merge_model_verdict(verdicts[item.claim_id], item.verdict, item.note)
        return True

    # --- results -----------------------------------------------------------------

    async def _store_rule_findings(self, run: _Run) -> None:
        if not run.rule_findings:
            return
        async with self.db.sessions() as session:
            for finding in run.rule_findings:
                session.add(
                    orm.Finding(
                        id=new_id("fnd"),
                        investigation_id=run.investigation_id,
                        source="rule",
                        rule_id=finding.rule_id,
                        title=finding.title,
                        detail=finding.detail,
                        severity=finding.severity,
                        evidence_ids=finding.evidence_ids,
                        verification_status="deterministic",
                    )
                )
            await session.commit()
        for finding in run.rule_findings:
            await self._event(run.investigation_id, "rule_finding", finding.as_dict())

    async def _finish_deterministic(
        self, run: _Run, note: str, *, determination: str = "deterministic_only"
    ) -> None:
        """Complete without an AI assessment, using rule findings only."""
        findings = run.rule_findings
        if findings:
            summary = "Deterministic diagnostics found: " + " ".join(f.detail for f in findings)
        else:
            summary = (
                "Deterministic diagnostics ran and no rule was triggered. No root cause was "
                "determined."
            )
        async with self.db.sessions() as session:
            for finding in findings:
                if finding.guidance:
                    session.add(
                        orm.Recommendation(
                            id=new_id("rec"),
                            investigation_id=run.investigation_id,
                            source="rule",
                            title=f"Next steps: {finding.title}",
                            rationale="Standard guidance for this deterministic finding.",
                            risk="low",
                            steps=finding.guidance,
                            evidence_ids=finding.evidence_ids,
                            verification_status="deterministic",
                        )
                    )
            await session.commit()
        await self._record_metrics(run, determination, None, [], {})
        await self._finish(
            run.investigation_id,
            "completed",
            determination=determination,
            confidence=None,
            confidence_basis=[note],
            summary=summary,
            inference_note=note,
            usage=_public_usage(run),
        )

    async def _finalize(
        self,
        run: _Run,
        conclusion: Conclusion,
        claims: list[Claim],
        verdicts: dict[str, ClaimVerdict],
        hypothesis_ids: dict[str, str],
        llm_verified: bool,
    ) -> None:
        investigation_id = run.investigation_id
        determination = conclusion.determination
        root = conclusion.root_cause
        root_verdict = verdicts.get("root_cause")
        root_payload: dict[str, Any] | None = None
        missing = list(conclusion.missing_evidence)
        rule_dicts = [f.as_dict() for f in run.rule_findings]
        evidence_tools = {eid: e.tool_name for eid, e in run.evidence.items()}
        if root is not None and root_verdict is not None:
            withheld = False
            if root_verdict.status == verifier.UNSUPPORTED:
                if root_verdict.disputed_by_model and verifier.rule_corroborates(
                    root_text=root.statement,
                    root_evidence_ids=root.evidence_ids,
                    rule_findings=rule_dicts,
                    evidence_tools=evidence_tools,
                ):
                    # Only the model verifier objected, and a deterministic rule found the
                    # same session from the same evidence. Keep it, marked as disputed.
                    verifier.keep_disputed_root_cause(root_verdict)
                else:
                    # The proposed cause is not backed by evidence: do not present it as one.
                    determination = "insufficient_evidence"
                    withheld = True
                    missing.append(
                        "The model proposed a root cause that its cited evidence does not support."
                    )
            root_payload = {
                "statement": root.statement,
                "evidence_ids": root.evidence_ids,
                "verification_status": root_verdict.status,
                "verification_notes": root_verdict.notes,
                "withheld": withheld,
            }

        confidence, basis = verifier.assess_confidence(
            determination=determination,
            root_verdict=root_verdict if determination == "root_cause_identified" else None,
            root_evidence_ids=root.evidence_ids if root else [],
            other_verdicts=[v for k, v in verdicts.items() if k != "root_cause"],
            rule_findings=rule_dicts,
            evidence_tools=evidence_tools,
            root_text=root.statement if root else "",
        )
        if not llm_verified and self.settings.investigation_llm_verifier:
            basis.append("the independent verification pass did not run or returned no verdict")

        by_id = {c.claim_id: c for c in claims}
        async with self.db.sessions() as session:
            planned = (
                (
                    await session.execute(
                        select(orm.Hypothesis).where(
                            orm.Hypothesis.investigation_id == investigation_id
                        )
                    )
                )
                .scalars()
                .all()
            )
            planned_by_id = {h.id: h for h in planned}
            for index, hypothesis in enumerate(conclusion.hypotheses):
                verdict = verdicts[f"hypothesis_{index}"]
                status = hypothesis.status
                if status == "supported" and verdict.status == verifier.UNSUPPORTED:
                    status = "inconclusive"
                existing = planned_by_id.get(hypothesis_ids.get(_norm(hypothesis.statement), ""))
                if existing is not None:
                    existing.status = status
                    existing.evidence_ids = hypothesis.evidence_ids
                else:
                    session.add(
                        orm.Hypothesis(
                            id=new_id("hyp"),
                            investigation_id=investigation_id,
                            statement=hypothesis.statement,
                            status=status,
                            evidence_ids=hypothesis.evidence_ids,
                        )
                    )
            for row in planned:
                if row.status == "open":
                    row.status = "inconclusive"
            for index, finding in enumerate(conclusion.findings):
                verdict = verdicts[f"finding_{index}"]
                session.add(
                    orm.Finding(
                        id=new_id("fnd"),
                        investigation_id=investigation_id,
                        source="ai",
                        title=finding.title,
                        detail=finding.detail,
                        severity=finding.severity,
                        evidence_ids=finding.evidence_ids,
                        verification_status=verdict.status,
                        verification_notes=verdict.notes,
                    )
                )
            for index, rec in enumerate(conclusion.recommendations):
                verdict = verdicts[f"recommendation_{index}"]
                session.add(
                    orm.Recommendation(
                        id=new_id("rec"),
                        investigation_id=investigation_id,
                        source="ai",
                        title=rec.title,
                        rationale=rec.rationale,
                        risk=rec.risk,
                        steps=rec.steps,
                        validation=rec.validation,
                        rollback=rec.rollback,
                        sql=rec.sql,
                        evidence_ids=rec.evidence_ids,
                        verification_status=verdict.status,
                        verification_notes=verdict.notes,
                    )
                )
            await session.commit()

        await self._event(
            investigation_id,
            "verification",
            {
                "llm_verifier_ran": llm_verified,
                "claims": [
                    {
                        "claim_id": v.claim_id,
                        "kind": by_id[v.claim_id].kind,
                        "status": v.status,
                        "notes": v.notes,
                    }
                    for v in verdicts.values()
                ],
            },
        )
        await self._record_metrics(run, determination, confidence, claims, verdicts)
        await self._finish(
            investigation_id,
            "completed",
            determination=determination,
            confidence=confidence,
            confidence_basis=basis,
            summary=conclusion.summary,
            root_cause=root_payload,
            alternatives=[a.model_dump() for a in conclusion.alternative_explanations],
            missing_evidence=missing,
            usage=_public_usage(run),
        )

    async def _record_metrics(
        self,
        run: _Run,
        determination: str,
        confidence: str | None,
        claims: list[Claim],
        verdicts: dict[str, ClaimVerdict],
    ) -> None:
        usage = run.usage
        requested = usage["tool_calls_requested"]
        citations_valid = sum(v.valid_citations for v in verdicts.values())
        citations_total = citations_valid + sum(v.invalid_citations for v in verdicts.values())
        material = [c for c in claims if c.material]
        unsupported = [c for c in material if verdicts[c.claim_id].status == verifier.UNSUPPORTED]
        resolved = run.resolved
        probe = resolved.probe if resolved else None
        metrics: dict[str, Any] = {
            "duration_seconds": round(time.monotonic() - run.started, 2),
            "determination": determination,
            "confidence": confidence,
            "deterministic_rule_findings": len(run.rule_findings),
            "evidence_records": len(run.evidence),
            "llm_calls": usage["llm_calls"],
            "llm_latency_ms_total": round(usage["llm_latency_ms"], 1),
            "prompt_tokens": usage["prompt_tokens"] if usage["llm_calls"] else None,
            "completion_tokens": usage["completion_tokens"] if usage["llm_calls"] else None,
            "token_counts_estimated": usage["token_counts_estimated"],
            "time_to_first_token_ms_mean": _mean(usage["ttft_ms"]),
            "tokens_per_second_mean": _mean(usage["tokens_per_second"]),
            "tokens_per_second_sources": sorted(
                {s for s in usage["tokens_per_second_sources"] if s}
            ),
            "tool_probe_latency_ms": probe.latency_ms if probe else None,
            "tool_probe_was_cold_start": probe.cold_start if probe else None,
            "tool_calls_requested": requested,
            "tool_calls_succeeded": usage["tool_calls_succeeded"],
            "tool_calls_failed": usage["tool_calls_failed"],
            "tool_calls_denied": usage["tool_calls_denied"],
            "tool_calls_malformed": usage["tool_calls_malformed"],
            "tool_call_success_rate": round(usage["tool_calls_succeeded"] / requested, 4)
            if requested
            else None,
            "structured_output": usage["structured_output"],
            "citations_total": citations_total,
            "citations_valid": citations_valid,
            "citation_validity_rate": round(citations_valid / citations_total, 4)
            if citations_total
            else None,
            "material_claims": len(material),
            "unsupported_claims": len(unsupported),
            "unsupported_claim_rate": round(len(unsupported) / len(material), 4)
            if material
            else None,
        }
        environment: dict[str, Any] = {"strict_local": self.settings.strict_local}
        if resolved is not None:
            environment.update(
                {
                    "model": resolved.model.id,
                    "recipe": resolved.model.recipe,
                    "checkpoint": resolved.model.checkpoint,
                    "context_window": resolved.context_window,
                    "context_window_source": resolved.context_window_source,
                    "local_execution": resolved.verdict.summary,
                    "server_version": resolved.status.server_version,
                    "hardware": resolved.status.hardware,
                }
            )
        async with self.db.sessions() as session:
            session.add(
                orm.BenchmarkRun(
                    id=new_id("bm"),
                    kind="investigation",
                    investigation_id=run.investigation_id,
                    provider=self.runtime.provider.name,
                    model=resolved.model.id if resolved else None,
                    is_mock=self.runtime.provider.is_mock,
                    metrics=metrics,
                    environment=environment,
                )
            )
            await session.commit()


def _norm(text: str) -> str:
    return " ".join(text.lower().split())


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 2) if values else None


def _bounded(raw: Any) -> dict[str, Any]:
    """Bounded copy of model-supplied arguments for the timeline (they are untrusted)."""
    if not isinstance(raw, dict):
        return {"_raw": str(raw)[:200]}
    bounded: dict[str, Any] = {}
    for key, value in list(raw.items())[:10]:
        bounded[str(key)[:60]] = (
            value if isinstance(value, (int, float, bool)) or value is None else str(value)[:200]
        )
    return bounded


def _assistant_message(result: ChatResult) -> dict[str, Any]:
    return {
        "role": "assistant",
        "content": result.content or None,
        "tool_calls": [
            {
                "id": call.id,
                "type": "function",
                "function": {"name": call.name, "arguments": call.arguments or "{}"},
            }
            for call in result.tool_calls
        ],
    }


def _public_usage(run: _Run) -> dict[str, Any]:
    usage = run.usage
    return {
        "llm_calls": usage["llm_calls"],
        "prompt_tokens": usage["prompt_tokens"],
        "completion_tokens": usage["completion_tokens"],
        "token_counts_estimated": usage["token_counts_estimated"],
        "tool_calls_used": run.budget.used,
        "tool_calls_requested_by_model": usage["tool_calls_requested"],
        "tool_calls_denied": usage["tool_calls_denied"],
        "duration_seconds": round(time.monotonic() - run.started, 2),
        "limit_note": run.limit_note,
    }


def _claims(conclusion: Conclusion) -> list[Claim]:
    claims: list[Claim] = []
    if conclusion.root_cause is not None:
        claims.append(
            Claim(
                "root_cause",
                "root_cause",
                conclusion.root_cause.statement,
                conclusion.root_cause.evidence_ids,
            )
        )
    for index, hypothesis in enumerate(conclusion.hypotheses):
        claims.append(
            Claim(
                f"hypothesis_{index}",
                "hypothesis",
                hypothesis.statement,
                hypothesis.evidence_ids,
                material=hypothesis.status == "supported",
            )
        )
    for index, finding in enumerate(conclusion.findings):
        claims.append(
            Claim(
                f"finding_{index}",
                "finding",
                f"{finding.title}. {finding.detail}",
                finding.evidence_ids,
            )
        )
    for index, rec in enumerate(conclusion.recommendations):
        claims.append(
            Claim(
                f"recommendation_{index}",
                "recommendation",
                f"{rec.title}. {rec.rationale}",
                rec.evidence_ids,
                material=False,
            )
        )
    return claims
