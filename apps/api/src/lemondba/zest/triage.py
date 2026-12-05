"""Deterministic triage: the model-free first look at a database.

Used on its own for health snapshots, and as the first step of every investigation. It is
also the diagnostics-only baseline that AI-assisted results are measured against.
"""

from __future__ import annotations

from typing import Any

from lemondba.core.errors import PolicyDenied
from lemondba.core.util import new_id
from lemondba.peel.base import TargetConfig
from lemondba.pulp.evidence import EvidenceRecord
from lemondba.store import models
from lemondba.store.db import Database
from lemondba.zest.executor import InvocationContext, ToolExecutor
from lemondba.zest.rules import RuleFinding, evaluate_rules, health_status
from lemondba.zest.tools import ROLE_TRIAGE

TRIAGE_TOOLS: list[tuple[str, dict[str, Any]]] = [
    ("get_database_health", {}),
    ("get_blocking_chains", {}),
]


async def run_triage(
    executor: ToolExecutor, ctx: InvocationContext
) -> tuple[list[EvidenceRecord], list[RuleFinding]]:
    evidence: list[EvidenceRecord] = []
    for tool_name, params in TRIAGE_TOOLS:
        try:
            evidence.append(await executor.execute(tool_name, params, ctx))
        except PolicyDenied:
            # Rate limit or budget: triage degrades rather than failing the caller.
            continue
    return evidence, evaluate_rules(evidence)


async def collect_health_snapshot(
    executor: ToolExecutor, db: Database, target: TargetConfig
) -> models.HealthSnapshot:
    ctx = InvocationContext(target=target, requested_by=ROLE_TRIAGE)
    evidence, findings = await run_triage(executor, ctx)
    health = next((e for e in evidence if e.tool_name == "get_database_health"), None)
    if health is None or not health.ok:
        status = "unreachable"
        metrics: dict[str, Any] = {
            "error": health.error.message if health and health.error else "no health evidence"
        }
    else:
        status = health_status(findings)
        metrics = health.data[0] if health.data else {}
    snapshot = models.HealthSnapshot(
        id=new_id("hs"),
        target_id=target.id,
        status=status,
        metrics=metrics,
        rule_findings=[f.as_dict() for f in findings],
        evidence_ids=[e.evidence_id for e in evidence],
    )
    async with db.sessions() as session:
        session.add(snapshot)
        await session.commit()
    return snapshot
