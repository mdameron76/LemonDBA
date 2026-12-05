"""Structured outputs the model must produce, validated leniently but strictly typed.

Small local models drift on formatting (a string where a list is expected, an unknown
severity). Harmless drift is normalised here; anything that changes meaning is rejected so
the engine can ask for a repair.
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def extract_json(text: str) -> Any:
    """Parse the JSON object in a model reply, tolerating code fences and stray prose."""
    cleaned = _FENCE.sub("", text.strip())
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("reply does not contain a JSON object")
    try:
        return json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as exc:
        raise ValueError(f"reply is not valid JSON: {exc.msg}") from None


def _str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value.strip() else []
    if isinstance(value, list):
        return [str(v) for v in value if v is not None and str(v).strip()]
    return [str(value)]


def _choice(value: Any, allowed: tuple[str, ...], default: str) -> str:
    text = str(value or "").strip().lower().replace(" ", "_")
    return text if text in allowed else default


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore")


class _Cited(_Model):
    evidence_ids: list[str] = Field(default_factory=list)

    @field_validator("evidence_ids", mode="before")
    @classmethod
    def _ids(cls, value: Any) -> list[str]:
        return [v.strip() for v in _str_list(value)]


class RootCause(_Cited):
    statement: str = Field(min_length=1)


class HypothesisOut(_Cited):
    statement: str = Field(min_length=1)
    status: str = "inconclusive"

    @field_validator("status", mode="before")
    @classmethod
    def _status(cls, value: Any) -> str:
        return _choice(value, ("supported", "refuted", "inconclusive"), "inconclusive")


class FindingOut(_Cited):
    title: str = Field(min_length=1)
    detail: str = ""
    severity: str = "medium"

    @field_validator("severity", mode="before")
    @classmethod
    def _severity(cls, value: Any) -> str:
        return _choice(value, ("critical", "high", "medium", "low", "info"), "medium")


class Alternative(_Model):
    statement: str = Field(min_length=1)
    why_less_likely: str = ""

    @model_validator(mode="before")
    @classmethod
    def _from_string(cls, value: Any) -> Any:
        return {"statement": value} if isinstance(value, str) else value


class RecommendationOut(_Cited):
    title: str = Field(min_length=1)
    rationale: str = ""
    risk: str = "medium"
    steps: list[str] = Field(default_factory=list)
    validation: list[str] = Field(default_factory=list)
    rollback: str | None = None
    sql: str | None = None

    @field_validator("risk", mode="before")
    @classmethod
    def _risk(cls, value: Any) -> str:
        return _choice(value, ("low", "medium", "high"), "medium")

    @field_validator("steps", "validation", mode="before")
    @classmethod
    def _lists(cls, value: Any) -> list[str]:
        return _str_list(value)

    @field_validator("rollback", "sql", mode="before")
    @classmethod
    def _optional_text(cls, value: Any) -> str | None:
        if value is None:
            return None
        text = "\n".join(_str_list(value)) if isinstance(value, list) else str(value)
        return text.strip() or None


class Conclusion(_Model):
    determination: Literal["root_cause_identified", "insufficient_evidence"]
    summary: str = Field(min_length=1)
    root_cause: RootCause | None = None
    hypotheses: list[HypothesisOut] = Field(default_factory=list)
    findings: list[FindingOut] = Field(default_factory=list)
    alternative_explanations: list[Alternative] = Field(default_factory=list)
    recommendations: list[RecommendationOut] = Field(default_factory=list)
    missing_evidence: list[str] = Field(default_factory=list)

    @field_validator("missing_evidence", mode="before")
    @classmethod
    def _missing(cls, value: Any) -> list[str]:
        return _str_list(value)

    @model_validator(mode="after")
    def _consistent(self) -> Conclusion:
        if self.determination == "root_cause_identified" and self.root_cause is None:
            raise ValueError("determination is root_cause_identified but root_cause is null")
        if self.determination == "insufficient_evidence":
            self.root_cause = None
        return self


class Plan(_Model):
    hypotheses: list[str] = Field(default_factory=list)
    plan: list[str] = Field(default_factory=list)

    @field_validator("hypotheses", "plan", mode="before")
    @classmethod
    def _lists(cls, value: Any) -> list[str]:
        return [item[:400] for item in _str_list(value)][:5]


class VerifierVerdict(_Model):
    claim_id: str
    verdict: str = "partially_supported"
    note: str = ""

    @field_validator("claim_id", mode="before")
    @classmethod
    def _id(cls, value: Any) -> str:
        return str(value)

    @field_validator("verdict", mode="before")
    @classmethod
    def _verdict(cls, value: Any) -> str:
        return _choice(
            value, ("supported", "partially_supported", "unsupported"), "partially_supported"
        )


class VerifierReply(_Model):
    verdicts: list[VerifierVerdict] = Field(default_factory=list)
