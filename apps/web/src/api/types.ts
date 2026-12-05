/**
 * Types for the LemonDBA API (v1).
 *
 * Hand-written to match `docs/api/openapi.json` (OpenAPI 3.1, API version 0.1.0a0) one to
 * one: every interface below is a schema under `components.schemas`, with the same property
 * names, the same optionality (`?` only where the document does not list the property as
 * required) and the same nullability. `src/api/contract.test.ts` compares the property names
 * and required lists against the document, so drift fails the test suite.
 *
 * Open-ended objects (`additionalProperties: true` in the document) are typed as
 * `JsonObject`. Nothing here narrows them: code that reads them goes through the defensive
 * readers in `src/lib/read.ts`.
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
/** An object the API documents only as "any JSON object". */
export type JsonObject = Record<string, unknown>;
/** ISO 8601 timestamp (`format: date-time`). */
export type IsoDateTime = string;

// --- system ------------------------------------------------------------------------------

export interface HealthOut {
  status: "ok";
  version: string;
}

export interface ReadyOut {
  ready: boolean;
  database: "ok" | "error";
  inference: "available" | "unavailable";
  inference_detail?: string | null;
}

export interface LocalVerdictOut {
  verified_local: boolean;
  reasons: string[];
}

export interface ModelOut {
  id: string;
  recipe: string | null;
  labels: string[];
  downloaded: boolean | null;
  size_gb: number | null;
  context_window: number | null;
  checkpoint: string | null;
  loaded: boolean;
  tool_calling_label: boolean;
  local: LocalVerdictOut;
  /** False when strict local mode would refuse this model. */
  usable: boolean;
}

export type ModelRole = "investigation" | "routing" | "analysis" | "embedding";

export interface ModelSelectionIn {
  role: ModelRole;
  model_id?: string | null;
}

/** Response of `PUT /models/selection`: role name to selected model id (null = automatic). */
export type ModelSelections = Record<string, string | null>;

export interface RuntimeOut {
  provider: string;
  is_mock: boolean;
  endpoint: string;
  reachable: boolean;
  error: string | null;
  server_version: string | null;
  strict_local: boolean;
  endpoint_local: LocalVerdictOut;
  loaded_models: string[];
  selections: Record<string, string | null>;
  /** The model an investigation would use right now, or null with the reason below. */
  active_model: string | null;
  active_model_detail: string | null;
  unavailable_code: string | null;
  unavailable_reason: string | null;
  tool_calling_check: string | null;
  context_window: number | null;
  context_window_source: string | null;
  /** As reported by the inference server. Null means the server did not report it. */
  hardware: JsonObject | null;
  backends: JsonObject | null;
  cloud_providers_configured: string[];
  limits: JsonObject;
  last_inference_metrics: JsonObject | null;
}

export interface ToolOut {
  name: string;
  description: string;
  operation: string;
  /** JSON schema of the tool's parameters. */
  parameters: JsonObject;
  roles: string[];
}

export interface BenchmarkRunOut {
  id: string;
  kind: string;
  investigation_id: string | null;
  scenario: string | null;
  provider: string | null;
  model: string | null;
  is_mock: boolean;
  metrics: JsonObject;
  environment: JsonObject;
  created_at: IsoDateTime;
}

export interface AuditEventOut {
  id: number;
  ts: IsoDateTime;
  actor: string;
  action: string;
  target_id: string | null;
  investigation_id: string | null;
  detail: JsonObject;
}

// --- targets -----------------------------------------------------------------------------

export interface CapabilityOut {
  operation: string;
  supported: boolean;
  kind: string | null;
  reason: string | null;
}

export type SslMode = "disable" | "allow" | "prefer" | "require" | "verify-ca" | "verify-full";

export interface TargetIn {
  name: string;
  engine: string;
  host: string;
  port: number;
  database: string;
  username: string;
  /** Name of the secret holding the password (LEMONDBA_SECRET_<NAME>). Never a password. */
  secret_ref: string;
  sslmode?: SslMode;
}

export interface TargetOut {
  id: string;
  name: string;
  engine: string;
  host: string;
  port: number;
  database: string;
  username: string;
  secret_ref: string;
  secret_available?: boolean;
  sslmode: string;
  is_demo: boolean;
  created_at: IsoDateTime;
  last_checked_at: IsoDateTime | null;
  last_status: string;
  last_error: string | null;
  engine_version: string | null;
  read_only_enforced: boolean | null;
  capabilities?: CapabilityOut[];
}

export interface HealthSnapshotOut {
  id: string;
  target_id: string;
  collected_at: IsoDateTime;
  status: string;
  metrics: JsonObject;
  rule_findings: JsonObject[];
  evidence_ids: string[];
}

export interface DiagnosticIn {
  parameters?: JsonObject;
}

// --- investigations ----------------------------------------------------------------------

export interface InvestigationIn {
  target_id: string;
  question: string;
}

export interface InvestigationSummary {
  id: string;
  target_id: string;
  target_name?: string | null;
  question: string;
  trigger: string;
  status: string;
  phase: string;
  created_at: IsoDateTime;
  started_at: IsoDateTime | null;
  completed_at: IsoDateTime | null;
  determination: string | null;
  confidence: string | null;
  summary: string | null;
  agent_role: string | null;
  inference_provider: string | null;
  inference_model: string | null;
  inference_is_mock: boolean;
  error: string | null;
}

export interface HypothesisOut {
  id: string;
  statement: string;
  status: string;
  evidence_ids: string[];
}

export interface FindingOut {
  id: string;
  source: string;
  rule_id: string | null;
  title: string;
  detail: string;
  severity: string;
  evidence_ids: string[];
  verification_status: string;
  verification_notes: string[];
}

export interface ApprovalOut {
  id: string;
  recommendation_id: string;
  decision: string;
  decided_by: string;
  note: string | null;
  created_at: IsoDateTime;
}

export interface ApprovalIn {
  decision: "approved" | "rejected";
  decided_by: string;
  note?: string | null;
}

export interface RecommendationOut {
  id: string;
  source: string;
  title: string;
  rationale: string;
  risk: string;
  steps: string[];
  validation: string[];
  rollback: string | null;
  sql: string | null;
  evidence_ids: string[];
  verification_status: string;
  verification_notes: string[];
  /** Always false: LemonDBA exports recommendations and never executes them. */
  executed?: false;
  approvals?: ApprovalOut[];
}

export interface ToolInvocationOut {
  id: string;
  tool_name: string;
  parameters: JsonObject;
  requested_by: string;
  decision: string;
  denial_code: string | null;
  denial_reason: string | null;
  status: string;
  requested_at: IsoDateTime;
  duration_ms: number | null;
  evidence_id: string | null;
}

export interface EvidenceOut {
  evidence_id: string;
  investigation_id: string | null;
  tool_name: string;
  target_id: string;
  engine: string;
  collected_at: IsoDateTime;
  query_template_id: string | null;
  parameters: JsonObject;
  duration_ms: number | null;
  data: JsonObject[];
  row_count: number;
  truncated: boolean;
  limitations: string[];
  error: JsonObject | null;
  provenance: JsonObject;
  content_hash: string;
  /** Recomputed on read; false means the stored evidence no longer matches its hash. */
  integrity_ok: boolean;
}

export interface TimelineEventOut {
  seq: number;
  ts: IsoDateTime;
  type: string;
  payload: JsonObject;
}

export interface InvestigationDetail extends InvestigationSummary {
  confidence_basis: string[];
  root_cause: JsonObject | null;
  alternatives: JsonObject[];
  missing_evidence: string[];
  plan: string[];
  limits: JsonObject;
  usage: JsonObject;
  inference_note: string | null;
  hypotheses: HypothesisOut[];
  findings: FindingOut[];
  recommendations: RecommendationOut[];
  tool_invocations: ToolInvocationOut[];
  evidence: EvidenceOut[];
  metrics: JsonObject | null;
  environment: JsonObject | null;
}

// --- command center ----------------------------------------------------------------------

export interface OverviewTarget {
  target: TargetOut;
  health: HealthSnapshotOut | null;
}

export interface OverviewOut {
  generated_at: IsoDateTime;
  targets: OverviewTarget[];
  active_investigations: InvestigationSummary[];
  recent_investigations: InvestigationSummary[];
  /** Deterministic high and critical findings from each target's latest health snapshot. */
  critical_findings: JsonObject[];
  blocked_sessions_total: number | null;
  runtime: RuntimeOut;
}

// --- errors ------------------------------------------------------------------------------

export interface ValidationError {
  loc: (string | number)[];
  msg: string;
  type: string;
  input?: unknown;
  ctx?: JsonObject;
}

export interface HTTPValidationError {
  detail?: ValidationError[];
}
