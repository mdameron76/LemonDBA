"""Evidence verification.

The deterministic pass here does not trust the model at all: it checks every claim's
citations against the evidence actually stored for the investigation, and checks that
session identifiers named in a claim really occur in the evidence it cites. The optional
model-based pass (run by the engine) can only lower a claim's standing, never raise it.

A model verifier is fallible in the other direction too: a small model will reject a correct
root cause. So when the model verifier alone rejects a root cause whose citations hold and
which a deterministic rule independently corroborates, the engine keeps the root cause,
records the dispute and caps confidence at "partially supported" (see `rule_corroborates`).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from lemondba.pulp.evidence import EvidenceRecord

SUPPORTED = "supported"
CITATIONS_VERIFIED = "citations_verified"
PARTIALLY_SUPPORTED = "partially_supported"
UNSUPPORTED = "unsupported"
_RANK = {UNSUPPORTED: 0, PARTIALLY_SUPPORTED: 1, CITATIONS_VERIFIED: 2, SUPPORTED: 3}

_PID_MENTION = re.compile(
    r"(?i)\b(?:pid|pids|session|sessions)\s*(?:id\s*)?#?:?\s*"
    r"(\d{2,7}(?:\s*(?:,|and|&)\s*\d{2,7})*)"
)
_NUMBER = re.compile(r"\d{2,7}")


@dataclass
class Claim:
    claim_id: str
    kind: str  # root_cause | finding | hypothesis | recommendation
    text: str
    evidence_ids: list[str]
    # Material claims assert facts about the database and must cite evidence.
    material: bool = True


@dataclass
class ClaimVerdict:
    claim_id: str
    status: str
    notes: list[str] = field(default_factory=list)
    valid_citations: int = 0
    invalid_citations: int = 0
    # True when the deterministic checks passed and only the model verifier rejected it.
    disputed_by_model: bool = False


def _pids_in(value: Any, *, key: str = "") -> set[int]:
    found: set[int] = set()
    if isinstance(value, dict):
        for k, v in value.items():
            found |= _pids_in(v, key=str(k))
    elif isinstance(value, list):
        for v in value:
            found |= _pids_in(v, key=key)
    elif isinstance(value, bool):
        return found
    elif isinstance(value, int) and "pid" in key.lower():
        found.add(value)
    return found


def mentioned_pids(text: str) -> set[int]:
    pids: set[int] = set()
    for match in _PID_MENTION.finditer(text):
        pids |= {int(n) for n in _NUMBER.findall(match.group(1))}
    return pids


def verify_claim(claim: Claim, evidence: dict[str, EvidenceRecord]) -> ClaimVerdict:
    verdict = ClaimVerdict(claim.claim_id, CITATIONS_VERIFIED)
    cited = [evidence[e] for e in claim.evidence_ids if e in evidence]
    unknown = [e for e in claim.evidence_ids if e not in evidence]
    verdict.valid_citations = len(cited)
    verdict.invalid_citations = len(unknown)

    if unknown:
        verdict.status = UNSUPPORTED
        verdict.notes.append(
            "cites evidence that does not exist in this investigation: " + ", ".join(unknown)
        )
    if not claim.evidence_ids:
        verdict.status = UNSUPPORTED if claim.material else PARTIALLY_SUPPORTED
        verdict.notes.append("cites no evidence")
    if cited and all(not e.ok for e in cited):
        verdict.notes.append("every cited diagnostic failed; it shows what could not be observed")

    observed: set[int] = set()
    for record in cited:
        observed |= _pids_in(record.data)
    missing = sorted(mentioned_pids(claim.text) - observed)
    if missing and claim.evidence_ids:
        verdict.status = UNSUPPORTED
        verdict.notes.append(
            "names session id(s) that do not appear in the cited evidence: "
            + ", ".join(str(p) for p in missing)
        )
    return verdict


def verify_claims(
    claims: list[Claim], evidence: dict[str, EvidenceRecord]
) -> dict[str, ClaimVerdict]:
    return {claim.claim_id: verify_claim(claim, evidence) for claim in claims}


def merge_model_verdict(verdict: ClaimVerdict, model_status: str, note: str) -> None:
    """Fold in the independent model verifier's opinion. It can only lower the status."""
    if model_status not in (SUPPORTED, PARTIALLY_SUPPORTED, UNSUPPORTED):
        return
    if verdict.status == CITATIONS_VERIFIED and model_status == SUPPORTED:
        verdict.status = SUPPORTED
    elif _RANK[model_status] < _RANK[verdict.status]:
        verdict.disputed_by_model = model_status == UNSUPPORTED and verdict.status in (
            CITATIONS_VERIFIED,
            SUPPORTED,
        )
        verdict.status = model_status
    if note:
        verdict.notes.append(f"verifier: {note}"[:400])


def _same_observation(
    finding: dict[str, Any], root_evidence_ids: list[str], tools: Mapping[str, str]
) -> bool:
    """A rule finding and the root cause cite the same record, or the same diagnostic."""
    root_ids = set(root_evidence_ids)
    root_tools = {tools[e] for e in root_ids if e in tools}
    ids = set(finding.get("evidence_ids", []))
    return bool(ids & root_ids or {tools[e] for e in ids if e in tools} & root_tools)


def rule_corroborates(
    *,
    root_text: str,
    root_evidence_ids: list[str],
    rule_findings: list[dict[str, Any]],
    evidence_tools: Mapping[str, str] | None = None,
) -> bool:
    """True when a deterministic rule names the same blocking session as the root cause,
    from the same evidence or diagnostic. Deliberately strict: the root cause must name the
    session explicitly."""
    named = mentioned_pids(root_text)
    for finding in rule_findings:
        blocker = (finding.get("facts") or {}).get("blocking_pid")
        if (
            isinstance(blocker, int)
            and blocker in named
            and _same_observation(finding, root_evidence_ids, evidence_tools or {})
        ):
            return True
    return False


def keep_disputed_root_cause(verdict: ClaimVerdict) -> None:
    """Record that a root cause rejected only by the model verifier is kept on the strength
    of deterministic corroboration. It is never presented as better than partially supported."""
    verdict.status = PARTIALLY_SUPPORTED
    verdict.notes.append(
        "kept although the AI verification pass disputed it: a deterministic rule "
        "identified the same blocking session from the same evidence"
    )


def assess_confidence(
    *,
    determination: str,
    root_verdict: ClaimVerdict | None,
    root_evidence_ids: list[str],
    other_verdicts: list[ClaimVerdict],
    rule_findings: list[dict[str, Any]],
    evidence_tools: Mapping[str, str] | None = None,
    root_text: str = "",
) -> tuple[str, list[str]]:
    """Confidence label from evidence sufficiency and conflicts. Not a probability.

    A rule finding and the root cause are about the same observation when they cite the same
    evidence record, or records produced by the same diagnostic (the model usually re-runs a
    diagnostic that triage already ran, which yields a new evidence id).
    """
    if determination != "root_cause_identified" or root_verdict is None:
        return "insufficient_evidence", ["no root cause was established from the evidence"]

    tools = evidence_tools or {}
    root_pids = mentioned_pids(root_text)

    def same_observation(finding: dict[str, Any]) -> bool:
        return _same_observation(finding, root_evidence_ids, tools)

    def agrees(finding: dict[str, Any]) -> bool:
        blocker = (finding.get("facts") or {}).get("blocking_pid")
        return blocker is None or not root_pids or blocker in root_pids

    basis: list[str] = []
    serious = [f for f in rule_findings if f.get("severity") in {"high", "critical"}]
    unexplained = [f for f in serious if not same_observation(f)]
    if unexplained:
        titles = "; ".join(str(f.get("title")) for f in unexplained[:3])
        return "conflicting", [
            f"deterministic diagnostics raised a serious finding the root cause does not "
            f"account for: {titles}"
        ]

    related = [f for f in rule_findings if same_observation(f)]
    corroborated = any(agrees(f) for f in related)
    if related and not corroborated:
        basis.append(
            "the root cause does not name the blocking session that deterministic "
            "diagnostics identified"
        )
    unsupported = [v for v in other_verdicts if v.status == UNSUPPORTED]
    if root_verdict.status in (SUPPORTED, CITATIONS_VERIFIED):
        basis.append("every citation of the root cause resolves to stored evidence")
    if root_verdict.status == SUPPORTED:
        basis.append("an independent verification pass judged the root cause supported")
    if corroborated:
        basis.append("a deterministic rule reached a consistent finding from the same evidence")
    if unsupported:
        basis.append(f"{len(unsupported)} other claim(s) were not supported by their citations")

    strong = root_verdict.status in (SUPPORTED, CITATIONS_VERIFIED) and corroborated
    if strong and not unsupported:
        return "well_supported", basis
    if root_verdict.disputed_by_model:
        basis.append(
            "the AI verification pass disputed the root cause; it is kept because a "
            "deterministic rule identified the same blocking session from the same evidence"
        )
    elif root_verdict.status == PARTIALLY_SUPPORTED:
        basis.append("the verification pass judged the root cause only partially supported")
    if not corroborated:
        basis.append("no deterministic rule corroborates the root cause")
    return "partially_supported", basis
