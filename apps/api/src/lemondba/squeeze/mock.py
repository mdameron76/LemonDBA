"""Deterministic mock inference provider. FOR AUTOMATED TESTS ONLY.

It runs no model. It follows a fixed script and builds its "conclusion" by reading the
evidence blocks in the prompt, so engine behaviour can be tested in CI without model
hardware. It is not a demonstration of AI capability and must never be presented as one:

* it is only constructed when LEMONDBA_ALLOW_MOCK_INFERENCE is true;
* every investigation that used it is stored with inference_is_mock = true;
* the API and UI label those investigations "MOCK INFERENCE".
"""

from __future__ import annotations

import json
import re
from typing import Any

from lemondba.squeeze.provider import (
    ChatResult,
    InferenceMetrics,
    ModelInfo,
    RuntimeStatus,
    ToolCall,
)

MOCK_MODEL_ID = "mock-deterministic"
_EVIDENCE_BLOCK = re.compile(r"<evidence>(.*?)</evidence>", re.DOTALL)
_CLAIMS_BLOCK = re.compile(r"<claims>(.*?)</claims>", re.DOTALL)
_COLLECTION_SCRIPT = ["get_blocking_chains", "get_lock_waits", "get_active_sessions"]


class MockProvider:
    name = "mock"
    is_mock = True
    endpoint = "mock://deterministic"

    async def aclose(self) -> None:
        return None

    async def status(self) -> RuntimeStatus:
        return RuntimeStatus(
            provider=self.name,
            is_mock=True,
            endpoint=self.endpoint,
            reachable=True,
            server_version="mock",
            loaded_models=[MOCK_MODEL_ID],
        )

    async def list_models(self) -> list[ModelInfo]:
        return [
            ModelInfo(
                id=MOCK_MODEL_ID,
                recipe="mock",
                labels=["chat", "tool-calling"],
                downloaded=True,
                context_window=8192,
                loaded=True,
            )
        ]

    async def chat(
        self,
        *,
        model: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | None = None,
        json_mode: bool = False,
        max_tokens: int | None = None,
        temperature: float = 0.0,
        purpose: str = "chat",
    ) -> ChatResult:
        content = ""
        calls: list[ToolCall] = []
        offered = [t["function"]["name"] for t in tools or []]
        if purpose == "probe" and offered:
            calls = [ToolCall("call_probe", offered[0], '{"status":"ready"}')]
        elif purpose == "plan":
            content = json.dumps(
                {
                    "hypotheses": [
                        "A session holding a lock is blocking other sessions.",
                        "The database is running out of connections.",
                    ],
                    "plan": [
                        "Inspect blocking chains and the locks involved.",
                        "Inspect the sessions taking part.",
                    ],
                }
            )
        elif purpose == "collect":
            already = {
                call["function"]["name"]
                for message in messages
                for call in message.get("tool_calls") or []
            }
            pending = [
                name for name in _COLLECTION_SCRIPT if name in offered and name not in already
            ]
            if pending:
                calls = [ToolCall(f"call_{len(already)}", pending[0], "{}")]
            else:
                content = "Collection complete."
        elif purpose == "conclude":
            content = json.dumps(_conclude(_blocks(messages, _EVIDENCE_BLOCK)))
        elif purpose == "verify":
            claims = [c for block in _blocks(messages, _CLAIMS_BLOCK) for c in block]
            content = json.dumps(
                {
                    "verdicts": [
                        {"claim_id": c.get("claim_id"), "verdict": "supported", "note": "mock"}
                        for c in claims
                        if isinstance(c, dict)
                    ]
                }
            )
        return ChatResult(
            content=content,
            tool_calls=calls,
            finish_reason="tool_calls" if calls else "stop",
            model=model,
            metrics=InferenceMetrics(latency_ms=0.0),
        )


def _blocks(messages: list[dict[str, Any]], pattern: re.Pattern[str]) -> list[Any]:
    found: list[Any] = []
    for message in messages:
        text = message.get("content")
        if not isinstance(text, str):
            continue
        for match in pattern.finditer(text):
            try:
                found.append(json.loads(match.group(1)))
            except json.JSONDecodeError:
                continue
    return found


def _conclude(evidence: list[Any]) -> dict[str, Any]:
    chains = [
        e
        for e in evidence
        if isinstance(e, dict) and e.get("tool") == "get_blocking_chains" and e.get("rows")
    ]
    if not chains:
        return {
            "determination": "insufficient_evidence",
            "summary": "The collected evidence does not establish a root cause.",
            "root_cause": None,
            "hypotheses": [],
            "findings": [],
            "alternative_explanations": [],
            "recommendations": [],
            "missing_evidence": ["No blocking chain or other anomaly was observed."],
        }
    chain = chains[-1]
    rows = chain["rows"]
    row = next((r for r in rows if r.get("blocking_pid_is_root")), rows[0])
    evidence_id = chain["evidence_id"]
    blocker, blocked = row.get("blocking_pid"), row.get("blocked_pid")
    statement = (
        f"Session pid {blocker} holds a lock inside an open transaction and is blocking "
        f"session pid {blocked}."
    )
    return {
        "determination": "root_cause_identified",
        "summary": statement,
        "root_cause": {"statement": statement, "evidence_ids": [evidence_id]},
        "hypotheses": [
            {
                "statement": "A session holding a lock is blocking other sessions.",
                "status": "supported",
                "evidence_ids": [evidence_id],
            }
        ],
        "findings": [
            {
                "title": f"pid {blocker} blocks pid {blocked}",
                "detail": statement,
                "severity": "high",
                "evidence_ids": [evidence_id],
            }
        ],
        "alternative_explanations": [],
        "recommendations": [
            {
                "title": "Have the owner of the blocking session end its transaction",
                "rationale": "The locks are released when the blocking transaction ends.",
                "risk": "low",
                "steps": ["Identify the owner of the blocking session.", "Commit or roll back."],
                "validation": ["Re-run get_blocking_chains and confirm it returns no rows."],
                "rollback": "Not applicable.",
                "sql": None,
                "evidence_ids": [evidence_id],
            }
        ],
        "missing_evidence": [],
    }
