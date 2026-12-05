"""Deterministic rules over collected evidence.

Rules use established diagnostic reasoning and fixed thresholds. They run without any model
and are the baseline that AI-assisted investigation is compared against. Every statement a
rule makes is assembled from values present in the cited evidence.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from lemondba.pulp.evidence import EvidenceRecord

SEVERITY_ORDER = ["info", "low", "medium", "high", "critical"]


@dataclass(frozen=True)
class RuleThresholds:
    blocking_medium_seconds: float = 10
    blocking_high_seconds: float = 60
    blocking_critical_seconds: float = 300
    blocking_critical_sessions: int = 5
    long_transaction_medium_seconds: float = 300
    long_transaction_high_seconds: float = 3600
    connection_medium_ratio: float = 0.80
    connection_critical_ratio: float = 0.95


@dataclass
class RuleFinding:
    rule_id: str
    title: str
    detail: str
    severity: str
    evidence_ids: list[str]
    facts: dict[str, Any] = field(default_factory=dict)
    guidance: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "rule_id": self.rule_id,
            "title": self.title,
            "detail": self.detail,
            "severity": self.severity,
            "evidence_ids": self.evidence_ids,
            "facts": self.facts,
            "guidance": self.guidance,
        }


def max_severity(severities: list[str]) -> str | None:
    known = [s for s in severities if s in SEVERITY_ORDER]
    return max(known, key=SEVERITY_ORDER.index) if known else None


_BLOCKING_GUIDANCE = [
    "Identify what the blocking session is doing and who owns it before acting on it.",
    "If the blocker is idle in transaction, ask its owner to commit or roll back.",
    "Ending the blocker (pg_cancel_backend, then pg_terminate_backend) rolls back its open "
    "work; treat that as a human decision.",
    "To prevent recurrence, consider idle_in_transaction_session_timeout and lock_timeout for "
    "the affected application role, and keep transactions short.",
]


def _num(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _blocking_rule(evidence: EvidenceRecord, t: RuleThresholds) -> list[RuleFinding]:
    if not evidence.ok or not evidence.data:
        return []
    rows = evidence.data
    roots = [r for r in rows if r.get("blocking_pid_is_root")] or rows
    findings: list[RuleFinding] = []
    waiters_of: dict[Any, set[Any]] = {}
    for r in rows:
        waiters_of.setdefault(r.get("blocking_pid"), set()).add(r.get("blocked_pid"))
    for blocking_pid in sorted({r["blocking_pid"] for r in roots if r.get("blocking_pid")}):
        direct = [r for r in rows if r.get("blocking_pid") == blocking_pid]
        # Follow the chain: a session waiting behind a waiter is blocked by the root too.
        chain: set[Any] = set()
        frontier = {r["blocked_pid"] for r in direct}
        while frontier:
            chain |= frontier
            frontier = {w for pid in frontier for w in waiters_of.get(pid, ())} - chain
        chain.discard(blocking_pid)
        blocked_pids = sorted(chain)
        directly_blocked = sorted({r["blocked_pid"] for r in direct})
        mine = [r for r in rows if r.get("blocked_pid") in chain]
        max_wait = max(_num(r.get("blocked_wait_seconds")) for r in mine)
        head = direct[0]
        state = head.get("blocking_state") or "unknown"
        tx_age = _num(head.get("blocking_transaction_age_seconds"))
        if max_wait >= t.blocking_critical_seconds or len(blocked_pids) >= (
            t.blocking_critical_sessions
        ):
            severity = "critical"
        elif max_wait >= t.blocking_high_seconds:
            severity = "high"
        elif max_wait >= t.blocking_medium_seconds:
            severity = "medium"
        else:
            severity = "low"
        app = head.get("blocking_application") or "unnamed application"
        idle = str(state).startswith("idle in transaction")
        detail = (
            f"Session {blocking_pid} ({app}, state '{state}') holds locks that "
            f"{len(blocked_pids)} session(s) are waiting for: "
            f"{', '.join(str(p) for p in blocked_pids)}. Longest wait {max_wait:.0f}s. "
            f"The blocking transaction has been open for {tx_age:.0f}s."
        )
        if len(blocked_pids) > len(directly_blocked):
            detail += (
                f" {len(blocked_pids) - len(directly_blocked)} of those sessions is queued "
                "behind another waiting session rather than directly on the blocker."
                if len(blocked_pids) - len(directly_blocked) == 1
                else f" {len(blocked_pids) - len(directly_blocked)} of those sessions are "
                "queued behind another waiting session rather than directly on the blocker."
            )
        if idle:
            detail += (
                " The blocker is not running a statement: it is idle inside an open "
                "transaction, so the locks will be held until that transaction ends."
            )
        findings.append(
            RuleFinding(
                rule_id="pg.blocking_chain",
                title=f"Session {blocking_pid} is blocking {len(blocked_pids)} session(s)",
                detail=detail,
                severity=severity,
                evidence_ids=[evidence.evidence_id],
                facts={
                    "blocking_pid": blocking_pid,
                    "blocked_pids": blocked_pids,
                    "directly_blocked_pids": directly_blocked,
                    "max_wait_seconds": max_wait,
                    "blocking_state": state,
                    "blocking_transaction_age_seconds": tx_age,
                    "blocker_idle_in_transaction": idle,
                },
                guidance=_BLOCKING_GUIDANCE,
            )
        )
    return findings


def _health_rules(evidence: EvidenceRecord, t: RuleThresholds) -> list[RuleFinding]:
    if not evidence.ok or not evidence.data:
        return []
    row = evidence.data[0]
    findings: list[RuleFinding] = []

    longest = _num(row.get("longest_transaction_seconds"))
    if longest >= t.long_transaction_medium_seconds:
        findings.append(
            RuleFinding(
                rule_id="pg.long_running_transaction",
                title=f"A transaction has been open for {longest:.0f}s",
                detail=(
                    f"The oldest open transaction is {longest:.0f}s old. Long transactions "
                    "hold locks, and delay vacuum from removing dead rows."
                ),
                severity="high" if longest >= t.long_transaction_high_seconds else "medium",
                evidence_ids=[evidence.evidence_id],
                facts={"longest_transaction_seconds": longest},
                guidance=[
                    "List open transactions by age and identify the owner and application.",
                    "Check whether the session is active or idle in transaction.",
                ],
            )
        )

    max_connections = _num(row.get("max_connections"))
    usable = max_connections - _num(row.get("reserved_connections"))
    used = _num(row.get("client_connections"))
    if usable > 0:
        ratio = used / usable
        if ratio >= t.connection_medium_ratio:
            findings.append(
                RuleFinding(
                    rule_id="pg.connection_pressure",
                    title=f"{used:.0f} of {usable:.0f} usable connections are in use",
                    detail=(
                        f"{used:.0f} client connections against max_connections="
                        f"{max_connections:.0f} with {usable:.0f} available to ordinary roles "
                        f"({ratio:.0%}). New connections fail when the limit is reached."
                    ),
                    severity="critical" if ratio >= t.connection_critical_ratio else "medium",
                    evidence_ids=[evidence.evidence_id],
                    facts={
                        "client_connections": used,
                        "usable_connections": usable,
                        "utilization": round(ratio, 4),
                    },
                    guidance=[
                        "Group connections by role, application and state to find the source.",
                        "Many idle connections usually point to pool sizing, not load.",
                        "Raising max_connections costs memory; prefer a connection pooler.",
                    ],
                )
            )
    return findings


def evaluate_rules(
    evidence: list[EvidenceRecord], thresholds: RuleThresholds | None = None
) -> list[RuleFinding]:
    t = thresholds or RuleThresholds()
    findings: list[RuleFinding] = []
    for record in evidence:
        if record.tool_name == "get_blocking_chains":
            findings.extend(_blocking_rule(record, t))
        elif record.tool_name == "get_database_health":
            findings.extend(_health_rules(record, t))
    return findings


def health_status(findings: list[RuleFinding]) -> str:
    worst = max_severity([f.severity for f in findings])
    if worst in {"critical", "high"}:
        return "critical"
    if worst in {"medium", "low"}:
        return "warning"
    return "healthy"
