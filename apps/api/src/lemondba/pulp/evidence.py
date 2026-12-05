"""Evidence records.

Every diagnostic tool invocation produces exactly one evidence record, including failed
ones. A failed or unsupported diagnostic is evidence of *what could not be observed*; it is
never represented as an empty successful result.
"""

from __future__ import annotations

import hashlib
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from lemondba.core.util import json_dumps, new_id, utcnow
from lemondba.security.redaction import redact_rows
from lemondba.store import models


class EvidenceError(BaseModel):
    # capability_unsupported | capability_unauthorized | timeout | connector_error
    type: str
    message: str


class EvidenceRecord(BaseModel):
    evidence_id: str
    tool_name: str
    target_id: str
    engine: str
    collected_at: datetime
    query_template_id: str | None = None
    parameters: dict[str, Any] = Field(default_factory=dict)
    duration_ms: float | None = None
    data: list[dict[str, Any]] = Field(default_factory=list)
    row_count: int = 0
    truncated: bool = False
    limitations: list[str] = Field(default_factory=list)
    error: EvidenceError | None = None
    provenance: dict[str, Any] = Field(default_factory=dict)
    content_hash: str = ""
    investigation_id: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None

    def compute_hash(self) -> str:
        """Hash of the observation itself, so later tampering or drift is detectable."""
        body = {
            "tool_name": self.tool_name,
            "target_id": self.target_id,
            "collected_at": self.collected_at.isoformat(),
            "query_template_id": self.query_template_id,
            "parameters": self.parameters,
            "data": self.data,
            "error": self.error.model_dump() if self.error else None,
        }
        return hashlib.sha256(json_dumps(body).encode("utf-8")).hexdigest()

    def for_model(self, *, max_rows: int = 20, max_chars: int = 6000) -> dict[str, Any]:
        """Compact, bounded view of the evidence for inclusion in a prompt."""
        rows = self.data[:max_rows]
        envelope: dict[str, Any] = {
            "evidence_id": self.evidence_id,
            "tool": self.tool_name,
            "collected_at": self.collected_at.isoformat(),
            "row_count": self.row_count,
            "truncated": self.truncated or len(rows) < len(self.data),
            "limitations": self.limitations,
            "error": self.error.model_dump() if self.error else None,
            "rows": rows,
        }
        while len(json_dumps(envelope)) > max_chars and len(envelope["rows"]) > 1:
            envelope["rows"] = envelope["rows"][: len(envelope["rows"]) // 2]
            envelope["truncated"] = True
        if len(json_dumps(envelope)) > max_chars:
            envelope["rows"] = []
            envelope["truncated"] = True
            envelope["limitations"] = [
                *self.limitations,
                "Rows omitted from this view because they exceed the prompt budget.",
            ]
        return envelope


def build_evidence(
    *,
    tool_name: str,
    target_id: str,
    engine: str,
    parameters: dict[str, Any],
    investigation_id: str | None,
    provenance: dict[str, Any],
    rows: list[dict[str, Any]] | None = None,
    template_id: str | None = None,
    duration_ms: float | None = None,
    truncated: bool = False,
    limitations: list[str] | None = None,
    error: EvidenceError | None = None,
) -> EvidenceRecord:
    cleaned, redactions = redact_rows(rows or [])
    record = EvidenceRecord(
        evidence_id=new_id("ev"),
        tool_name=tool_name,
        target_id=target_id,
        engine=engine,
        collected_at=utcnow(),
        query_template_id=template_id,
        parameters=parameters,
        duration_ms=duration_ms,
        data=cleaned,
        row_count=len(cleaned),
        truncated=truncated,
        limitations=list(limitations or []),
        error=error,
        provenance={**provenance, "redacted_values": redactions},
        investigation_id=investigation_id,
    )
    record.content_hash = record.compute_hash()
    return record


def evidence_to_row(record: EvidenceRecord) -> models.Evidence:
    return models.Evidence(
        id=record.evidence_id,
        investigation_id=record.investigation_id,
        target_id=record.target_id,
        tool_name=record.tool_name,
        engine=record.engine,
        collected_at=record.collected_at,
        query_template_id=record.query_template_id,
        parameters=record.parameters,
        duration_ms=record.duration_ms,
        data=record.data,
        row_count=record.row_count,
        truncated=record.truncated,
        limitations=record.limitations,
        error=record.error.model_dump() if record.error else None,
        provenance=record.provenance,
        content_hash=record.content_hash,
    )


def evidence_from_row(row: models.Evidence) -> EvidenceRecord:
    return EvidenceRecord(
        evidence_id=row.id,
        tool_name=row.tool_name,
        target_id=row.target_id,
        engine=row.engine,
        collected_at=row.collected_at,
        query_template_id=row.query_template_id,
        parameters=row.parameters,
        duration_ms=row.duration_ms,
        data=row.data,
        row_count=row.row_count,
        truncated=row.truncated,
        limitations=row.limitations,
        error=EvidenceError(**row.error) if row.error else None,
        provenance=row.provenance,
        content_hash=row.content_hash,
        investigation_id=row.investigation_id,
    )
