/**
 * Contract test: `src/api/types.ts` against `docs/api/openapi.json`.
 *
 * Two halves that meet in the manifest below:
 *  - `satisfies Shape<T.X>` makes the TypeScript compiler reject the manifest unless it
 *    lists exactly the properties of the hand-written type, with the same optionality and
 *    nullability (`npm run typecheck`).
 *  - the test compares the same manifest with the OpenAPI document (`npm test`).
 * So a change on either side that is not mirrored on the other fails one of the two.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type * as T from "./types";

type Flag<Type, Key extends keyof Type> = `${Partial<Pick<Type, Key>> extends Pick<Type, Key>
  ? "opt"
  : "req"}${null extends Type[Key] ? "|null" : ""}`;
type Shape<Type> = { [Key in keyof Type]-?: Flag<Type, Key> };

const ApprovalIn = {
  decided_by: "req",
  decision: "req",
  note: "opt|null",
} satisfies Shape<T.ApprovalIn>;

const ApprovalOut = {
  created_at: "req",
  decided_by: "req",
  decision: "req",
  id: "req",
  note: "req|null",
  recommendation_id: "req",
} satisfies Shape<T.ApprovalOut>;

const AuditEventOut = {
  action: "req",
  actor: "req",
  detail: "req",
  id: "req",
  investigation_id: "req|null",
  target_id: "req|null",
  ts: "req",
} satisfies Shape<T.AuditEventOut>;

const BenchmarkRunOut = {
  created_at: "req",
  environment: "req",
  id: "req",
  investigation_id: "req|null",
  is_mock: "req",
  kind: "req",
  metrics: "req",
  model: "req|null",
  provider: "req|null",
  scenario: "req|null",
} satisfies Shape<T.BenchmarkRunOut>;

const CapabilityOut = {
  kind: "req|null",
  operation: "req",
  reason: "req|null",
  supported: "req",
} satisfies Shape<T.CapabilityOut>;

const DiagnosticIn = {
  parameters: "opt",
} satisfies Shape<T.DiagnosticIn>;

const EvidenceOut = {
  collected_at: "req",
  content_hash: "req",
  data: "req",
  duration_ms: "req|null",
  engine: "req",
  error: "req|null",
  evidence_id: "req",
  integrity_ok: "req",
  investigation_id: "req|null",
  limitations: "req",
  parameters: "req",
  provenance: "req",
  query_template_id: "req|null",
  row_count: "req",
  target_id: "req",
  tool_name: "req",
  truncated: "req",
} satisfies Shape<T.EvidenceOut>;

const FindingOut = {
  detail: "req",
  evidence_ids: "req",
  id: "req",
  rule_id: "req|null",
  severity: "req",
  source: "req",
  title: "req",
  verification_notes: "req",
  verification_status: "req",
} satisfies Shape<T.FindingOut>;

const HTTPValidationError = {
  detail: "opt",
} satisfies Shape<T.HTTPValidationError>;

const HealthOut = {
  status: "req",
  version: "req",
} satisfies Shape<T.HealthOut>;

const HealthSnapshotOut = {
  collected_at: "req",
  evidence_ids: "req",
  id: "req",
  metrics: "req",
  rule_findings: "req",
  status: "req",
  target_id: "req",
} satisfies Shape<T.HealthSnapshotOut>;

const HypothesisOut = {
  evidence_ids: "req",
  id: "req",
  statement: "req",
  status: "req",
} satisfies Shape<T.HypothesisOut>;

const InvestigationDetail = {
  agent_role: "req|null",
  alternatives: "req",
  completed_at: "req|null",
  confidence: "req|null",
  confidence_basis: "req",
  created_at: "req",
  determination: "req|null",
  environment: "req|null",
  error: "req|null",
  evidence: "req",
  findings: "req",
  hypotheses: "req",
  id: "req",
  inference_is_mock: "req",
  inference_model: "req|null",
  inference_note: "req|null",
  inference_provider: "req|null",
  limits: "req",
  metrics: "req|null",
  missing_evidence: "req",
  phase: "req",
  plan: "req",
  question: "req",
  recommendations: "req",
  root_cause: "req|null",
  started_at: "req|null",
  status: "req",
  summary: "req|null",
  target_id: "req",
  target_name: "opt|null",
  tool_invocations: "req",
  trigger: "req",
  usage: "req",
} satisfies Shape<T.InvestigationDetail>;

const InvestigationIn = {
  question: "req",
  target_id: "req",
} satisfies Shape<T.InvestigationIn>;

const InvestigationSummary = {
  agent_role: "req|null",
  completed_at: "req|null",
  confidence: "req|null",
  created_at: "req",
  determination: "req|null",
  error: "req|null",
  id: "req",
  inference_is_mock: "req",
  inference_model: "req|null",
  inference_provider: "req|null",
  phase: "req",
  question: "req",
  started_at: "req|null",
  status: "req",
  summary: "req|null",
  target_id: "req",
  target_name: "opt|null",
  trigger: "req",
} satisfies Shape<T.InvestigationSummary>;

const LocalVerdictOut = {
  reasons: "req",
  verified_local: "req",
} satisfies Shape<T.LocalVerdictOut>;

const ModelOut = {
  checkpoint: "req|null",
  context_window: "req|null",
  downloaded: "req|null",
  id: "req",
  labels: "req",
  loaded: "req",
  local: "req",
  recipe: "req|null",
  size_gb: "req|null",
  tool_calling_label: "req",
  usable: "req",
} satisfies Shape<T.ModelOut>;

const ModelSelectionIn = {
  model_id: "opt|null",
  role: "req",
} satisfies Shape<T.ModelSelectionIn>;

const OverviewOut = {
  active_investigations: "req",
  blocked_sessions_total: "req|null",
  critical_findings: "req",
  generated_at: "req",
  recent_investigations: "req",
  runtime: "req",
  targets: "req",
} satisfies Shape<T.OverviewOut>;

const OverviewTarget = {
  health: "req|null",
  target: "req",
} satisfies Shape<T.OverviewTarget>;

const ReadyOut = {
  database: "req",
  inference: "req",
  inference_detail: "opt|null",
  ready: "req",
} satisfies Shape<T.ReadyOut>;

const RecommendationOut = {
  approvals: "opt",
  evidence_ids: "req",
  executed: "opt",
  id: "req",
  rationale: "req",
  risk: "req",
  rollback: "req|null",
  source: "req",
  sql: "req|null",
  steps: "req",
  title: "req",
  validation: "req",
  verification_notes: "req",
  verification_status: "req",
} satisfies Shape<T.RecommendationOut>;

const RuntimeOut = {
  active_model: "req|null",
  active_model_detail: "req|null",
  backends: "req|null",
  cloud_providers_configured: "req",
  context_window: "req|null",
  context_window_source: "req|null",
  endpoint: "req",
  endpoint_local: "req",
  error: "req|null",
  hardware: "req|null",
  is_mock: "req",
  last_inference_metrics: "req|null",
  limits: "req",
  loaded_models: "req",
  provider: "req",
  reachable: "req",
  selections: "req",
  server_version: "req|null",
  strict_local: "req",
  tool_calling_check: "req|null",
  unavailable_code: "req|null",
  unavailable_reason: "req|null",
} satisfies Shape<T.RuntimeOut>;

const TargetIn = {
  database: "req",
  engine: "req",
  host: "req",
  name: "req",
  port: "req",
  secret_ref: "req",
  sslmode: "opt",
  username: "req",
} satisfies Shape<T.TargetIn>;

const TargetOut = {
  capabilities: "opt",
  created_at: "req",
  database: "req",
  engine: "req",
  engine_version: "req|null",
  host: "req",
  id: "req",
  is_demo: "req",
  last_checked_at: "req|null",
  last_error: "req|null",
  last_status: "req",
  name: "req",
  port: "req",
  read_only_enforced: "req|null",
  secret_available: "opt",
  secret_ref: "req",
  sslmode: "req",
  username: "req",
} satisfies Shape<T.TargetOut>;

const TimelineEventOut = {
  payload: "req",
  seq: "req",
  ts: "req",
  type: "req",
} satisfies Shape<T.TimelineEventOut>;

const ToolInvocationOut = {
  decision: "req",
  denial_code: "req|null",
  denial_reason: "req|null",
  duration_ms: "req|null",
  evidence_id: "req|null",
  id: "req",
  parameters: "req",
  requested_at: "req",
  requested_by: "req",
  status: "req",
  tool_name: "req",
} satisfies Shape<T.ToolInvocationOut>;

const ToolOut = {
  description: "req",
  name: "req",
  operation: "req",
  parameters: "req",
  roles: "req",
} satisfies Shape<T.ToolOut>;

const ValidationError = {
  ctx: "opt",
  input: "opt|null",
  loc: "req",
  msg: "req",
  type: "req",
} satisfies Shape<T.ValidationError>;

const MANIFEST: Record<string, Record<string, string>> = {
  ApprovalIn,
  ApprovalOut,
  AuditEventOut,
  BenchmarkRunOut,
  CapabilityOut,
  DiagnosticIn,
  EvidenceOut,
  FindingOut,
  HTTPValidationError,
  HealthOut,
  HealthSnapshotOut,
  HypothesisOut,
  InvestigationDetail,
  InvestigationIn,
  InvestigationSummary,
  LocalVerdictOut,
  ModelOut,
  ModelSelectionIn,
  OverviewOut,
  OverviewTarget,
  ReadyOut,
  RecommendationOut,
  RuntimeOut,
  TargetIn,
  TargetOut,
  TimelineEventOut,
  ToolInvocationOut,
  ToolOut,
  ValidationError,
};

/** Every operation the client in `client.ts` calls. */
const CLIENT_OPERATIONS: readonly (readonly [method: string, path: string])[] = [
  ["get", "/api/v1/runtime"],
  ["get", "/api/v1/models"],
  ["put", "/api/v1/models/selection"],
  ["get", "/api/v1/engines"],
  ["get", "/api/v1/tools"],
  ["get", "/api/v1/benchmarks/runs"],
  ["get", "/api/v1/overview"],
  ["get", "/api/v1/targets"],
  ["post", "/api/v1/targets"],
  ["delete", "/api/v1/targets/{target_id}"],
  ["post", "/api/v1/targets/{target_id}/test"],
  ["post", "/api/v1/targets/{target_id}/health"],
  ["post", "/api/v1/targets/{target_id}/diagnostics/{tool_name}"],
  ["get", "/api/v1/investigations"],
  ["post", "/api/v1/investigations"],
  ["get", "/api/v1/investigations/{investigation_id}"],
  ["post", "/api/v1/investigations/{investigation_id}/cancel"],
  ["get", "/api/v1/investigations/{investigation_id}/timeline"],
  ["get", "/api/v1/investigations/{investigation_id}/events"],
  ["get", "/api/v1/investigations/{investigation_id}/report"],
  ["get", "/api/v1/evidence/{evidence_id}"],
  ["post", "/api/v1/recommendations/{recommendation_id}/approvals"],
];

interface SchemaNode {
  type?: string;
  anyOf?: SchemaNode[];
  $ref?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, SchemaNode>;
  required?: string[];
}

interface OpenApiDocument {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, SchemaNode> };
}

// Tests run with apps/web as the working directory.
const DOCUMENT_PATH = resolve(process.cwd(), "..", "..", "docs", "api", "openapi.json");
// The document lives outside apps/web; skip (rather than fail) where it is not checked out,
// such as inside the Docker build context.
const available = existsSync(DOCUMENT_PATH);

function load(): OpenApiDocument {
  return JSON.parse(readFileSync(DOCUMENT_PATH, "utf8")) as OpenApiDocument;
}

function isNullable(node: SchemaNode): boolean {
  if (node.anyOf?.some((option) => option.type === "null")) return true;
  // An empty schema accepts any JSON value, including null.
  return !node.type && !node.anyOf && !node.$ref && !node.enum && node.const === undefined;
}

function flagsOf(schema: SchemaNode): Record<string, string> {
  const required = new Set(schema.required ?? []);
  return Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([name, node]) => [
      name,
      `${required.has(name) ? "req" : "opt"}${isNullable(node) ? "|null" : ""}`,
    ]),
  );
}

describe.skipIf(!available)("API types match docs/api/openapi.json", () => {
  it("declares a type for every schema in the document, and no others", () => {
    expect(Object.keys(MANIFEST).sort()).toEqual(Object.keys(load().components.schemas).sort());
  });

  it.each(Object.keys(MANIFEST))("%s has the same properties, optionality and nullability", (name) => {
    const schema = load().components.schemas[name];
    expect(schema, `schema ${name} is missing from the document`).toBeDefined();
    expect(MANIFEST[name]).toEqual(flagsOf(schema!));
  });

  it("only calls operations the document defines", () => {
    const { paths } = load();
    for (const [method, path] of CLIENT_OPERATIONS) {
      expect(paths[path]?.[method], `${method.toUpperCase()} ${path}`).toBeDefined();
    }
  });
});
