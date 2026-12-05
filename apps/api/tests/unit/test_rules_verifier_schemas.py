from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from conftest import BLOCKING_ROW, HEALTH_ROW
from lemondba.juice.schemas import Conclusion, Plan, extract_json
from lemondba.pulp import verifier
from lemondba.pulp.evidence import EvidenceError, EvidenceRecord, build_evidence
from lemondba.pulp.verifier import Claim
from lemondba.zest.rules import evaluate_rules, health_status


def evidence(
    tool: str, rows: list[dict[str, Any]], error: EvidenceError | None = None
) -> EvidenceRecord:
    return build_evidence(
        tool_name=tool,
        target_id="t1",
        engine="fake",
        parameters={},
        investigation_id="i1",
        provenance={"source": "test"},
        rows=rows,
        template_id="t.v1",
        error=error,
    )


# --- deterministic rules -------------------------------------------------------------


def test_blocking_rule_reports_only_values_present_in_evidence() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW, {**BLOCKING_ROW, "blocked_pid": 3303}])
    [finding] = evaluate_rules([record])
    assert finding.rule_id == "pg.blocking_chain"
    assert finding.facts["blocking_pid"] == 1101
    assert finding.facts["blocked_pids"] == [2202, 3303]
    assert finding.facts["blocker_idle_in_transaction"] is True
    assert finding.severity == "high"  # 75 s wait
    assert finding.evidence_ids == [record.evidence_id]
    assert "1101" in finding.detail and "2202" in finding.detail


def test_blocking_rule_follows_the_chain_to_the_root_blocker() -> None:
    """As PostgreSQL reports it: 2202 waits on 1101, and 3303 waits behind 2202."""
    behind_waiter = {
        **BLOCKING_ROW,
        "blocked_pid": 3303,
        "blocking_pid": 2202,
        "blocking_state": "active",
        "blocking_pid_is_root": False,
        "blocked_wait_seconds": 90.0,
    }
    [finding] = evaluate_rules([evidence("get_blocking_chains", [BLOCKING_ROW, behind_waiter])])
    assert finding.facts["blocking_pid"] == 1101
    assert finding.facts["blocked_pids"] == [2202, 3303]
    assert finding.facts["directly_blocked_pids"] == [2202]
    assert finding.facts["max_wait_seconds"] == 90.0
    assert "queued behind another waiting session" in finding.detail


def test_no_rule_fires_without_a_signal() -> None:
    quiet = {**HEALTH_ROW, "blocked_sessions": 0, "longest_transaction_seconds": 1}
    findings = evaluate_rules(
        [evidence("get_database_health", [quiet]), evidence("get_blocking_chains", [])]
    )
    assert findings == []
    assert health_status(findings) == "healthy"


def test_failed_diagnostics_never_produce_findings() -> None:
    failed = evidence("get_blocking_chains", [], EvidenceError(type="timeout", message="x"))
    assert evaluate_rules([failed]) == []


def test_connection_pressure_uses_usable_connections() -> None:
    row = {**HEALTH_ROW, "max_connections": 60, "reserved_connections": 3, "client_connections": 55}
    [finding] = [
        f
        for f in evaluate_rules([evidence("get_database_health", [row])])
        if f.rule_id == "pg.connection_pressure"
    ]
    assert finding.severity == "critical"  # 55 / 57
    assert finding.facts["usable_connections"] == 57


# --- evidence verifier ---------------------------------------------------------------


def test_citations_must_resolve_to_stored_evidence() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW])
    store = {record.evidence_id: record}
    good = verifier.verify_claim(
        Claim("c1", "finding", "pid 1101 blocks pid 2202", [record.evidence_id]), store
    )
    invented = verifier.verify_claim(Claim("c2", "finding", "x", ["ev_does_not_exist"]), store)
    uncited = verifier.verify_claim(Claim("c3", "finding", "the disk is full", []), store)
    assert good.status == verifier.CITATIONS_VERIFIED
    assert invented.status == verifier.UNSUPPORTED and invented.invalid_citations == 1
    assert uncited.status == verifier.UNSUPPORTED


def test_session_ids_must_appear_in_the_cited_evidence() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW])
    verdict = verifier.verify_claim(
        Claim(
            "c1", "root_cause", "Session 9999 is blocking pids 2202 and 4242", [record.evidence_id]
        ),
        {record.evidence_id: record},
    )
    assert verdict.status == verifier.UNSUPPORTED
    assert "4242" in verdict.notes[-1] and "9999" in verdict.notes[-1]
    assert "2202" not in verdict.notes[-1]


def test_model_verifier_can_lower_but_never_raise() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW])
    store = {record.evidence_id: record}
    bad = verifier.verify_claim(Claim("c", "finding", "x", ["ev_missing"]), store)
    verifier.merge_model_verdict(bad, "supported", "looks fine")
    assert bad.status == verifier.UNSUPPORTED
    good = verifier.verify_claim(Claim("c", "finding", "pid 1101", [record.evidence_id]), store)
    verifier.merge_model_verdict(good, "partially_supported", "only part")
    assert good.status == verifier.PARTIALLY_SUPPORTED


def test_only_a_model_only_rejection_counts_as_a_dispute() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW])
    store = {record.evidence_id: record}
    # Deterministic checks pass, the model verifier rejects: a dispute.
    sound = verifier.verify_claim(Claim("c", "root_cause", "pid 1101", [record.evidence_id]), store)
    verifier.merge_model_verdict(sound, "unsupported", "not explicit")
    assert sound.status == verifier.UNSUPPORTED and sound.disputed_by_model
    # Deterministic checks already failed: nothing for a rule to rescue.
    invented = verifier.verify_claim(
        Claim("c", "root_cause", "pid 9999", [record.evidence_id]), store
    )
    verifier.merge_model_verdict(invented, "unsupported", "no such session")
    assert invented.status == verifier.UNSUPPORTED and not invented.disputed_by_model


def test_rule_corroboration_requires_the_same_session_and_the_same_evidence() -> None:
    finding = {"evidence_ids": ["ev_a"], "facts": {"blocking_pid": 1101}}
    tools = {
        "ev_a": "get_blocking_chains",
        "ev_b": "get_blocking_chains",
        "ev_c": "get_top_queries",
    }

    def corroborates(text: str, ids: list[str]) -> bool:
        return verifier.rule_corroborates(
            root_text=text, root_evidence_ids=ids, rule_findings=[finding], evidence_tools=tools
        )

    assert corroborates("Session pid 1101 is blocking others.", ["ev_a"])
    assert corroborates("Session pid 1101 is blocking others.", ["ev_b"])  # same diagnostic
    assert not corroborates("Session pid 2202 is blocking others.", ["ev_a"])  # other session
    assert not corroborates("A lock is held too long.", ["ev_a"])  # names no session
    assert not corroborates("Session pid 1101 is slow.", ["ev_c"])  # unrelated evidence


def test_confidence_reflects_sufficiency_and_conflict() -> None:
    record = evidence("get_blocking_chains", [BLOCKING_ROW])
    rule = evaluate_rules([record])[0].as_dict()
    root = verifier.verify_claim(
        Claim("root_cause", "root_cause", "pid 1101 blocks 2202", [record.evidence_id]),
        {record.evidence_id: record},
    )
    args: dict[str, Any] = {
        "determination": "root_cause_identified",
        "root_verdict": root,
        "root_evidence_ids": [record.evidence_id],
        "other_verdicts": [],
    }
    assert verifier.assess_confidence(**args, rule_findings=[rule])[0] == "well_supported"
    assert verifier.assess_confidence(**args, rule_findings=[])[0] == "partially_supported"
    unrelated = {**rule, "evidence_ids": ["ev_other"], "severity": "critical"}
    assert verifier.assess_confidence(**args, rule_findings=[unrelated])[0] == "conflicting"

    # The model normally re-runs a diagnostic that triage already ran. A rule finding on
    # the earlier run of the same diagnostic still corroborates the root cause...
    tools = {record.evidence_id: "get_blocking_chains", "ev_triage": "get_blocking_chains"}
    earlier = {**rule, "evidence_ids": ["ev_triage"]}
    label, _ = verifier.assess_confidence(**args, rule_findings=[earlier], evidence_tools=tools)
    assert label == "well_supported"
    # ...unless the root cause names a different blocker than the rule found.
    label, basis = verifier.assess_confidence(
        **args,
        rule_findings=[earlier],
        evidence_tools=tools,
        root_text="Session pid 2202 is the blocker",
    )
    assert label == "partially_supported"
    assert any("does not name the blocking session" in b for b in basis)
    args["determination"] = "insufficient_evidence"
    assert verifier.assess_confidence(**args, rule_findings=[rule])[0] == "insufficient_evidence"


# --- structured output ----------------------------------------------------------------


def test_extract_json_tolerates_fences_and_prose() -> None:
    assert extract_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert extract_json('Here you go: {"a": {"b": 2}} hope that helps') == {"a": {"b": 2}}
    with pytest.raises(ValueError):
        extract_json("no json here")


def test_conclusion_normalises_harmless_drift() -> None:
    conclusion = Conclusion.model_validate(
        {
            "determination": "root_cause_identified",
            "summary": "s",
            "root_cause": {"statement": "x", "evidence_ids": "ev_1"},
            "findings": [{"title": "t", "severity": "SEVERE", "evidence_ids": None}],
            "alternative_explanations": ["maybe load"],
            "recommendations": [{"title": "r", "steps": "do it", "risk": "Low", "sql": ["a", "b"]}],
            "missing_evidence": "plans",
        }
    )
    assert conclusion.root_cause is not None and conclusion.root_cause.evidence_ids == ["ev_1"]
    assert conclusion.findings[0].severity == "medium"
    assert conclusion.alternative_explanations[0].statement == "maybe load"
    assert conclusion.recommendations[0].steps == ["do it"]
    assert conclusion.recommendations[0].risk == "low"
    assert conclusion.recommendations[0].sql == "a\nb"
    assert conclusion.missing_evidence == ["plans"]


def test_conclusion_rejects_a_root_cause_claim_without_a_root_cause() -> None:
    with pytest.raises(ValidationError):
        Conclusion.model_validate({"determination": "root_cause_identified", "summary": "s"})
    insufficient = Conclusion.model_validate(
        {
            "determination": "insufficient_evidence",
            "summary": "s",
            "root_cause": {"statement": "guess", "evidence_ids": []},
        }
    )
    assert insufficient.root_cause is None


def test_plan_is_bounded() -> None:
    plan = Plan.model_validate({"hypotheses": [f"h{i}" for i in range(20)], "plan": "one step"})
    assert len(plan.hypotheses) == 5 and plan.plan == ["one step"]
