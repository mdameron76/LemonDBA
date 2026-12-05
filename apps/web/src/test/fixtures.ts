/**
 * Test fixtures. These objects exist only in the test suite: the application itself never
 * contains sample data and shows only what the API returns.
 */
import type { EvidenceOut, InvestigationDetail, RuntimeOut, TimelineEventOut } from "../api/types";

export function evidence(overrides: Partial<EvidenceOut> = {}): EvidenceOut {
  return {
    evidence_id: "ev_blocking01",
    investigation_id: "inq_test01",
    tool_name: "get_blocking_chains",
    target_id: "tgt_test01",
    engine: "postgresql",
    collected_at: "2026-03-01T10:15:30.250000+00:00",
    query_template_id: "pg.blocking_chains.v1",
    parameters: { limit: 25 },
    duration_ms: 12.5,
    data: [
      {
        blocked_pid: 4242,
        blocking_pid: 4100,
        blocked_wait_seconds: 93.4,
        blocking_state: "idle in transaction",
        blocked_query: "UPDATE accounts SET balance = balance - $1 WHERE id = $2",
        blocking_application: null,
        blocked_by_pids: [4100],
      },
      {
        blocked_pid: 4243,
        blocking_pid: 4100,
        blocked_wait_seconds: 41,
        blocking_state: "idle in transaction",
        blocked_query: "<img src=x onerror=alert(1)>",
      },
    ],
    row_count: 2,
    truncated: false,
    limitations: ["Query text is truncated to 500 characters."],
    error: null,
    provenance: { connector: "postgres", redacted_values: 2 },
    content_hash: "9f2c7a1d4b6e8f00112233445566778899aabbccddeeff00112233445566aabb",
    integrity_ok: true,
    ...overrides,
  };
}

export function timelineEvent(
  seq: number,
  type: string,
  payload: Record<string, unknown> = {},
): TimelineEventOut {
  return { seq, ts: `2026-03-01T10:15:${String(seq).padStart(2, "0")}.000000+00:00`, type, payload };
}

export function runtime(overrides: Partial<RuntimeOut> = {}): RuntimeOut {
  return {
    provider: "lemonade",
    is_mock: false,
    endpoint: "http://127.0.0.1:8000/api/v1",
    reachable: true,
    error: null,
    server_version: "9.9.9-test",
    strict_local: true,
    endpoint_local: { verified_local: true, reasons: ["loopback address"] },
    loaded_models: ["test-model-a"],
    selections: { investigation: null },
    active_model: "test-model-a",
    active_model_detail: "runs on a local recipe",
    unavailable_code: null,
    unavailable_reason: null,
    tool_calling_check: "returned a valid tool call",
    context_window: 8192,
    context_window_source: "server",
    hardware: null,
    backends: null,
    cloud_providers_configured: [],
    limits: { max_output_tokens: 1024 },
    last_inference_metrics: null,
    ...overrides,
  };
}

export function investigation(overrides: Partial<InvestigationDetail> = {}): InvestigationDetail {
  const blocking = evidence();
  const health = evidence({
    evidence_id: "ev_health01",
    tool_name: "get_database_health",
    query_template_id: "pg.database_health.v1",
    parameters: {},
    data: [{ client_connections: 14, max_connections: 100, blocked_sessions: 2 }],
    row_count: 1,
    limitations: [],
  });
  return {
    id: "inq_test01",
    target_id: "tgt_test01",
    target_name: "orders-primary",
    question: "Sessions appear to be stuck. Is anything blocking?",
    trigger: "user",
    status: "completed",
    phase: "verifying",
    created_at: "2026-03-01T10:15:00+00:00",
    started_at: "2026-03-01T10:15:01+00:00",
    completed_at: "2026-03-01T10:16:05+00:00",
    determination: "root_cause_identified",
    confidence: "well_supported",
    summary: "Session 4100 is idle in transaction and blocks two sessions.",
    agent_role: "reliability_engineer",
    inference_provider: "lemonade",
    inference_model: "test-model-a",
    inference_is_mock: false,
    error: null,
    confidence_basis: ["every citation of the root cause resolves to stored evidence"],
    root_cause: {
      statement: "Session 4100 holds row locks inside an idle transaction.",
      evidence_ids: ["ev_blocking01"],
      verification_status: "supported",
      verification_notes: [],
      withheld: false,
    },
    alternatives: [{ statement: "A long-running batch job", why_less_likely: "No such session is active." }],
    missing_evidence: ["Application logs for the blocking session"],
    plan: ["Check blocking chains"],
    limits: { max_seconds: 300, max_tool_calls: 12 },
    usage: { llm_calls: 4, prompt_tokens: 5120, completion_tokens: 640 },
    inference_note: "runs on a local recipe",
    hypotheses: [
      { id: "hyp_1", statement: "A session is holding locks", status: "supported", evidence_ids: ["ev_blocking01"] },
    ],
    findings: [
      {
        id: "fnd_rule1",
        source: "rule",
        rule_id: "pg.blocking_chain",
        title: "Session 4100 is blocking 2 session(s)",
        detail: "Session 4100 holds locks that 2 session(s) are waiting for.",
        severity: "high",
        evidence_ids: ["ev_blocking01"],
        verification_status: "deterministic",
        verification_notes: [],
      },
      {
        id: "fnd_ai1",
        source: "ai",
        rule_id: null,
        title: "Connection usage is low",
        detail: "14 of 100 connections are in use.",
        severity: "info",
        evidence_ids: ["ev_health01", "ev_missing99"],
        verification_status: "unsupported",
        verification_notes: ["cites evidence that does not exist in this investigation: ev_missing99"],
      },
    ],
    recommendations: [
      {
        id: "rec_1",
        source: "ai",
        title: "Set idle_in_transaction_session_timeout",
        rationale: "Prevents idle transactions from holding locks indefinitely.",
        risk: "medium",
        steps: ["Agree a timeout with the application owner."],
        validation: ["Confirm no session stays idle in transaction beyond the timeout."],
        rollback: "Reset the setting to 0.",
        sql: "ALTER ROLE app SET idle_in_transaction_session_timeout = '60s';",
        evidence_ids: ["ev_blocking01"],
        verification_status: "citations_verified",
        verification_notes: [],
        executed: false,
        approvals: [],
      },
    ],
    tool_invocations: [
      {
        id: "inv_1",
        tool_name: "get_blocking_chains",
        parameters: { limit: 25 },
        requested_by: "zest.triage",
        decision: "allowed",
        denial_code: null,
        denial_reason: null,
        status: "succeeded",
        requested_at: "2026-03-01T10:15:02+00:00",
        duration_ms: 12.5,
        evidence_id: "ev_blocking01",
      },
    ],
    evidence: [health, blocking],
    metrics: { duration_seconds: 64.2, tokens_per_second_mean: null },
    environment: { strict_local: true, model: "test-model-a", hardware: null },
    ...overrides,
  };
}
