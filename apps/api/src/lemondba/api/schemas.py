"""Public API models (v1). These define the OpenAPI contract used by the web application."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lemondba.core.errors import SecretResolutionError
from lemondba.security.secrets import validate_secret_ref


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- system -----------------------------------------------------------------


class HealthOut(BaseModel):
    status: Literal["ok"]
    version: str


class ReadyOut(BaseModel):
    ready: bool
    database: Literal["ok", "error"]
    # Inference is reported but never required: deterministic diagnostics work without it.
    inference: Literal["available", "unavailable"]
    inference_detail: str | None = None


class LocalVerdictOut(BaseModel):
    verified_local: bool
    reasons: list[str]


class ModelOut(BaseModel):
    id: str
    recipe: str | None
    labels: list[str]
    downloaded: bool | None
    size_gb: float | None
    context_window: int | None
    checkpoint: str | None
    loaded: bool
    tool_calling_label: bool
    local: LocalVerdictOut
    # False when strict local mode would refuse this model.
    usable: bool


class ModelSelectionIn(BaseModel):
    role: Literal["investigation", "routing", "analysis", "embedding"]
    model_id: str | None = Field(default=None, max_length=160)


class RuntimeOut(BaseModel):
    provider: str
    is_mock: bool
    endpoint: str
    reachable: bool
    error: str | None
    server_version: str | None
    strict_local: bool
    endpoint_local: LocalVerdictOut
    loaded_models: list[str]
    selections: dict[str, str | None]
    # The model an investigation would use right now, or why none is usable.
    active_model: str | None
    active_model_detail: str | None
    unavailable_code: str | None
    unavailable_reason: str | None
    tool_calling_check: str | None
    context_window: int | None
    context_window_source: str | None
    # As reported by the inference server. Null means the server did not report it.
    hardware: dict[str, Any] | None
    backends: dict[str, Any] | None
    cloud_providers_configured: list[str]
    limits: dict[str, Any]
    last_inference_metrics: dict[str, Any] | None


class ToolOut(BaseModel):
    name: str
    description: str
    operation: str
    parameters: dict[str, Any]
    roles: list[str]


# --- targets ----------------------------------------------------------------


class CapabilityOut(_Out):
    operation: str
    supported: bool
    kind: str | None
    reason: str | None


class TargetIn(BaseModel):
    # Unknown fields are rejected so that a client sending "password" gets an error instead
    # of believing the credential was accepted.
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9][A-Za-z0-9 ._-]*$")
    engine: str = Field(max_length=40)
    host: str = Field(min_length=1, max_length=255, pattern=r"^[A-Za-z0-9._:\-\[\]]+$")
    port: int = Field(ge=1, le=65535)
    database: str = Field(min_length=1, max_length=120)
    username: str = Field(min_length=1, max_length=120)
    # Name of the secret holding the password (LEMONDBA_SECRET_<NAME>). Passwords are never
    # accepted by the API and never stored.
    secret_ref: str = Field(max_length=120)
    sslmode: Literal["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] = "prefer"

    @field_validator("secret_ref")
    @classmethod
    def _secret_ref(cls, value: str) -> str:
        try:
            return validate_secret_ref(value)
        except SecretResolutionError as exc:
            raise ValueError(str(exc)) from None


class TargetOut(_Out):
    id: str
    name: str
    engine: str
    host: str
    port: int
    database: str
    username: str
    secret_ref: str
    secret_available: bool = False
    sslmode: str
    is_demo: bool
    created_at: datetime
    last_checked_at: datetime | None
    last_status: str
    last_error: str | None
    engine_version: str | None
    read_only_enforced: bool | None
    capabilities: list[CapabilityOut] = []


class HealthSnapshotOut(_Out):
    id: str
    target_id: str
    collected_at: datetime
    status: str
    metrics: dict[str, Any]
    rule_findings: list[dict[str, Any]]
    evidence_ids: list[str]


class DiagnosticIn(BaseModel):
    parameters: dict[str, Any] = Field(default_factory=dict)


# --- investigations ---------------------------------------------------------


class InvestigationIn(BaseModel):
    target_id: str = Field(max_length=40)
    question: str = Field(min_length=3, max_length=2000)


class InvestigationSummary(_Out):
    id: str
    target_id: str
    target_name: str | None = None
    question: str
    trigger: str
    status: str
    phase: str
    created_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    determination: str | None
    confidence: str | None
    summary: str | None
    agent_role: str | None
    inference_provider: str | None
    inference_model: str | None
    inference_is_mock: bool
    error: str | None


class HypothesisOut(_Out):
    id: str
    statement: str
    status: str
    evidence_ids: list[str]


class FindingOut(_Out):
    id: str
    source: str
    rule_id: str | None
    title: str
    detail: str
    severity: str
    evidence_ids: list[str]
    verification_status: str
    verification_notes: list[str]


class ApprovalOut(_Out):
    id: str
    recommendation_id: str
    decision: str
    decided_by: str
    note: str | None
    created_at: datetime


class ApprovalIn(BaseModel):
    decision: Literal["approved", "rejected"]
    decided_by: str = Field(min_length=1, max_length=120)
    note: str | None = Field(default=None, max_length=2000)


class RecommendationOut(_Out):
    id: str
    source: str
    title: str
    rationale: str
    risk: str
    steps: list[str]
    validation: list[str]
    rollback: str | None
    sql: str | None
    evidence_ids: list[str]
    verification_status: str
    verification_notes: list[str]
    # Always false: LemonDBA exports recommendations and never executes them.
    executed: Literal[False] = False
    approvals: list[ApprovalOut] = []


class ToolInvocationOut(_Out):
    id: str
    tool_name: str
    parameters: dict[str, Any]
    requested_by: str
    decision: str
    denial_code: str | None
    denial_reason: str | None
    status: str
    requested_at: datetime
    duration_ms: float | None
    evidence_id: str | None


class EvidenceOut(BaseModel):
    evidence_id: str
    investigation_id: str | None
    tool_name: str
    target_id: str
    engine: str
    collected_at: datetime
    query_template_id: str | None
    parameters: dict[str, Any]
    duration_ms: float | None
    data: list[dict[str, Any]]
    row_count: int
    truncated: bool
    limitations: list[str]
    error: dict[str, Any] | None
    provenance: dict[str, Any]
    content_hash: str
    # Recomputed on read; false means the stored evidence no longer matches its hash.
    integrity_ok: bool


class TimelineEventOut(BaseModel):
    seq: int
    ts: datetime
    type: str
    payload: dict[str, Any]


class InvestigationDetail(InvestigationSummary):
    confidence_basis: list[str]
    root_cause: dict[str, Any] | None
    alternatives: list[dict[str, Any]]
    missing_evidence: list[str]
    plan: list[str]
    limits: dict[str, Any]
    usage: dict[str, Any]
    inference_note: str | None
    hypotheses: list[HypothesisOut]
    findings: list[FindingOut]
    recommendations: list[RecommendationOut]
    tool_invocations: list[ToolInvocationOut]
    evidence: list[EvidenceOut]
    metrics: dict[str, Any] | None
    environment: dict[str, Any] | None


class BenchmarkRunOut(_Out):
    id: str
    kind: str
    investigation_id: str | None
    scenario: str | None
    provider: str | None
    model: str | None
    is_mock: bool
    metrics: dict[str, Any]
    environment: dict[str, Any]
    created_at: datetime


class AuditEventOut(_Out):
    id: int
    ts: datetime
    actor: str
    action: str
    target_id: str | None
    investigation_id: str | None
    detail: dict[str, Any]


# --- command center ----------------------------------------------------------


class OverviewTarget(BaseModel):
    target: TargetOut
    health: HealthSnapshotOut | None


class OverviewOut(BaseModel):
    generated_at: datetime
    targets: list[OverviewTarget]
    active_investigations: list[InvestigationSummary]
    recent_investigations: list[InvestigationSummary]
    # Deterministic high and critical findings from each target's latest health snapshot.
    critical_findings: list[dict[str, Any]]
    blocked_sessions_total: int | None
    runtime: RuntimeOut
