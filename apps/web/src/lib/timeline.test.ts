import { describe, expect, it } from "vitest";
import { timelineEvent } from "../test/fixtures";
import {
  currentPhase,
  describeEvent,
  formatParameters,
  isTerminalEvent,
  lastSeq,
  mergeEvents,
  parseTimelineEvent,
  roleLabel,
} from "./timeline";

describe("describeEvent", () => {
  it("status: running, and a terminal status with its error", () => {
    expect(describeEvent(timelineEvent(1, "status", { status: "running" }))).toMatchObject({
      icon: "status",
      tone: "info",
      title: "Investigation running",
      details: [],
    });
    expect(
      describeEvent(timelineEvent(2, "status", { status: "failed", error: "cannot reach the target database" })),
    ).toMatchObject({ tone: "crit", title: "Investigation failed", details: ["cannot reach the target database"] });
  });

  it("phase", () => {
    expect(describeEvent(timelineEvent(1, "phase", { phase: "triage" }))).toMatchObject({
      icon: "phase",
      title: "Phase: triage",
    });
  });

  it("target_identified: engine, version, read-only state and unavailable tools", () => {
    const line = describeEvent(
      timelineEvent(1, "target_identified", {
        name: "orders-primary",
        engine: "postgresql",
        engine_version: "16.4",
        read_only_enforced: true,
        unavailable_tools: ["get_top_queries (pg_stat_statements is not installed)"],
      }),
    );
    expect(line.title).toBe("Target identified: orders-primary (postgresql 16.4)");
    expect(line.details).toEqual([
      "Read-only session enforced",
      "Unavailable on this target: get_top_queries (pg_stat_statements is not installed)",
    ]);
  });

  it("target_identified: warns when the session is not read-only", () => {
    const line = describeEvent(timelineEvent(1, "target_identified", { name: "x", read_only_enforced: false }));
    expect(line.tone).toBe("warn");
    expect(line.details).toContain("Read-only session NOT enforced");
  });

  it("tool_requested: who asked, which tool, with which parameters", () => {
    const line = describeEvent(
      timelineEvent(1, "tool_requested", {
        tool: "get_active_sessions",
        parameters: { state: "idle in transaction", limit: 10 },
        by: "reliability_engineer",
      }),
    );
    expect(line.title).toBe("Reliability engineer (AI role) requested get_active_sessions");
    expect(line.details).toEqual(["Parameters: state=idle in transaction, limit=10"]);
  });

  it("tool_requested: deterministic triage with no parameters", () => {
    const line = describeEvent(
      timelineEvent(1, "tool_requested", { tool: "get_database_health", parameters: {}, by: "zest.triage" }),
    );
    expect(line.title).toBe("Deterministic triage requested get_database_health");
    expect(line.details).toEqual(["No parameters"]);
  });

  it("tool_denied: code and reason", () => {
    const line = describeEvent(
      timelineEvent(1, "tool_denied", {
        tool: "drop_table",
        code: "unknown_tool",
        reason: "'drop_table' is not an approved diagnostic tool",
      }),
    );
    expect(line).toMatchObject({
      icon: "tool-denied",
      tone: "crit",
      title: "Tool denied: drop_table (unknown_tool)",
      details: ["'drop_table' is not an approved diagnostic tool"],
    });
  });

  it("tool_completed: evidence id, row count, duration and the truncated flag", () => {
    const line = describeEvent(
      timelineEvent(1, "tool_completed", {
        tool: "get_blocking_chains",
        evidence_id: "ev_abc123",
        row_count: 3,
        truncated: true,
        duration_ms: 18.2,
        error: null,
        by: "zest.triage",
      }),
    );
    expect(line).toMatchObject({
      icon: "tool-done",
      tone: "ok",
      title: "get_blocking_chains completed",
      details: ["3 rows, 18.2 ms"],
      evidenceIds: ["ev_abc123"],
      tags: ["truncated"],
    });
  });

  it("tool_completed with an error: says it could not be collected and keeps the evidence id", () => {
    const line = describeEvent(
      timelineEvent(1, "tool_completed", {
        tool: "get_top_queries",
        evidence_id: "ev_err1",
        row_count: 0,
        duration_ms: 4,
        error: { type: "permission_denied", message: "permission denied for pg_stat_statements" },
      }),
    );
    expect(line.icon).toBe("tool-error");
    expect(line.tone).toBe("crit");
    expect(line.title).toBe("get_top_queries could not be collected");
    expect(line.details[0]).toBe("permission_denied: permission denied for pg_stat_statements");
    expect(line.evidenceIds).toEqual(["ev_err1"]);
  });

  it("rule_finding: rule id, title, severity and cited evidence", () => {
    const line = describeEvent(
      timelineEvent(1, "rule_finding", {
        rule_id: "pg.blocking_chain",
        title: "Session 4100 is blocking 2 session(s)",
        detail: "Session 4100 holds locks.",
        severity: "critical",
        evidence_ids: ["ev_abc123"],
      }),
    );
    expect(line).toMatchObject({
      icon: "rule",
      tone: "crit",
      title: "Deterministic rule pg.blocking_chain: Session 4100 is blocking 2 session(s)",
      details: ["Session 4100 holds locks."],
      evidenceIds: ["ev_abc123"],
      tags: ["critical"],
    });
  });

  it("inference_unavailable: code and reason, and that the run continues deterministically", () => {
    const line = describeEvent(
      timelineEvent(1, "inference_unavailable", { code: "server_unreachable", reason: "connection refused" }),
    );
    expect(line.title).toBe("AI inference unavailable (server_unreachable)");
    expect(line.details).toEqual(["connection refused", "Continuing with deterministic diagnostics only."]);
  });

  it("model_selected: model, local verdict, tool-calling check, context window and the MOCK tag", () => {
    const line = describeEvent(
      timelineEvent(1, "model_selected", {
        model: "test-model-a",
        recipe: "llamacpp",
        provider: "mock",
        is_mock: true,
        local_execution: "in-process deterministic mock",
        tool_calling_check: "returned a valid tool call",
        context_window: 8192,
        context_window_source: "server",
      }),
    );
    expect(line.title).toBe("Model selected: test-model-a");
    expect(line.tags).toEqual(["MOCK"]);
    expect(line.details).toEqual([
      "Provider: mock, Recipe: llamacpp",
      "Local execution: in-process deterministic mock",
      "Tool-calling check: returned a valid tool call",
      "Context window 8,192 tokens (server)",
    ]);
  });

  it("plan_created: lists hypotheses and steps", () => {
    const line = describeEvent(
      timelineEvent(1, "plan_created", {
        hypotheses: ["A session holds locks", "Connections are exhausted"],
        plan: ["Check blocking chains"],
      }),
    );
    expect(line.title).toBe("Plan created: 2 hypotheses, 1 step");
    expect(line.details).toEqual([
      "Hypothesis 1: A session holds locks",
      "Hypothesis 2: Connections are exhausted",
      "Step 1: Check blocking chains",
    ]);
  });

  it("model_call: purpose, latency, tokens, tokens per second and requested tools", () => {
    const line = describeEvent(
      timelineEvent(1, "model_call", {
        purpose: "collect",
        latency_ms: 2450,
        time_to_first_token_ms: 310,
        prompt_tokens: 1820,
        completion_tokens: 96,
        tokens_per_second: 41.5,
        tool_calls: ["get_lock_waits"],
      }),
    );
    expect(line.title).toBe("Model call: collect");
    expect(line.details).toEqual([
      "latency 2.5 s, first token 310 ms, tokens 1,820 in / 96 out, 41.5 tok/s",
      "Requested tools: get_lock_waits",
    ]);
  });

  it("model_call: leaves out measurements the server did not report instead of showing zero", () => {
    const line = describeEvent(
      timelineEvent(1, "model_call", {
        purpose: "plan",
        latency_ms: 900,
        time_to_first_token_ms: null,
        prompt_tokens: null,
        completion_tokens: null,
        tokens_per_second: null,
        tool_calls: [],
      }),
    );
    expect(line.details).toEqual(["latency 900 ms, token counts not reported"]);
    expect(line.details.join(" ")).not.toMatch(/\b0\b/);
  });

  it("limit_reached", () => {
    expect(describeEvent(timelineEvent(1, "limit_reached", { limit: "the token limit was reached" }))).toMatchObject({
      icon: "limit",
      tone: "warn",
      title: "Limit reached: the token limit was reached",
    });
  });

  it("conclusion_drafted: marked as a draft that verification can change", () => {
    const line = describeEvent(
      timelineEvent(1, "conclusion_drafted", { determination: "root_cause_identified", summary: "Session 4100 blocks." }),
    );
    expect(line.title).toBe("Conclusion drafted: root cause identified");
    expect(line.details[0]).toBe("Session 4100 blocks.");
    expect(line.details[1]).toMatch(/^Draft only/);
  });

  it("structured_output_invalid", () => {
    const line = describeEvent(
      timelineEvent(1, "structured_output_invalid", { purpose: "conclude", problem: "summary: Field required" }),
    );
    expect(line.tone).toBe("crit");
    expect(line.title).toBe("Model output rejected (conclude): not valid structured output");
    expect(line.details).toEqual(["summary: Field required"]);
  });

  it("verification: counts claims and lists each verdict with its notes", () => {
    const line = describeEvent(
      timelineEvent(1, "verification", {
        llm_verifier_ran: true,
        claims: [
          { claim_id: "root_cause", kind: "root_cause", status: "supported", notes: [] },
          { claim_id: "finding_0", kind: "finding", status: "unsupported", notes: ["cites no evidence"] },
        ],
      }),
    );
    expect(line.icon).toBe("verification");
    expect(line.tone).toBe("crit");
    expect(line.title).toBe("Verification: 2 claims checked, 1 unsupported, 0 partially supported");
    expect(line.details).toEqual([
      "Independent model verification pass ran",
      "root_cause: supported",
      "finding_0: unsupported (cites no evidence)",
    ]);
  });

  it("verification_skipped and inference_error", () => {
    expect(describeEvent(timelineEvent(1, "verification_skipped", { reason: "the time limit was reached" }))).toMatchObject({
      tone: "warn",
      title: "Independent verification pass skipped",
      details: ["the time limit was reached"],
    });
    expect(describeEvent(timelineEvent(2, "inference_error", { error: "HTTP 500 from the server" }))).toMatchObject({
      tone: "crit",
      title: "AI inference error",
      details: ["HTTP 500 from the server"],
    });
  });

  it("an unknown event type is shown as is, with its payload", () => {
    const line = describeEvent(timelineEvent(1, "something_new", { a: 1 }));
    expect(line.icon).toBe("unknown");
    expect(line.title).toBe("Event: something_new");
    expect(line.details).toEqual(['{"a":1}']);
  });

  it("tolerates a malformed payload without throwing or inventing values", () => {
    const line = describeEvent(timelineEvent(1, "tool_completed", { tool: 42, row_count: "many" }));
    expect(line.title).toBe("unknown tool completed");
    expect(line.details).toEqual([]);
    expect(line.evidenceIds).toEqual([]);
  });
});

describe("timeline helpers", () => {
  it("mergeEvents de-duplicates by seq and keeps order (safe across reconnect replays)", () => {
    const first = [timelineEvent(1, "status"), timelineEvent(2, "phase")];
    const merged = mergeEvents(first, [timelineEvent(2, "phase"), timelineEvent(4, "phase"), timelineEvent(3, "phase")]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it("mergeEvents returns the same array when nothing new arrived", () => {
    const first = [timelineEvent(1, "status")];
    expect(mergeEvents(first, [timelineEvent(1, "status")])).toBe(first);
    expect(mergeEvents(first, [])).toBe(first);
  });

  it("lastSeq is the cursor for ?after=", () => {
    expect(lastSeq([])).toBe(0);
    expect(lastSeq([timelineEvent(3, "phase"), timelineEvent(7, "phase")])).toBe(7);
  });

  it("parseTimelineEvent accepts well-formed events and rejects the rest", () => {
    expect(parseTimelineEvent({ seq: 5, ts: "2026-03-01T10:00:00Z", type: "phase", payload: { phase: "triage" } })).toEqual({
      seq: 5,
      ts: "2026-03-01T10:00:00Z",
      type: "phase",
      payload: { phase: "triage" },
    });
    expect(parseTimelineEvent({ seq: "5", ts: "x", type: "phase", payload: {} })).toBeNull();
    expect(parseTimelineEvent({})).toBeNull();
    expect(parseTimelineEvent(null)).toBeNull();
    expect(parseTimelineEvent({ seq: 1, ts: "t", type: "phase", payload: null })?.payload).toEqual({});
  });

  it("isTerminalEvent recognises only terminal status events", () => {
    expect(isTerminalEvent(timelineEvent(1, "status", { status: "running" }))).toBe(false);
    expect(isTerminalEvent(timelineEvent(2, "status", { status: "completed" }))).toBe(true);
    expect(isTerminalEvent(timelineEvent(3, "status", { status: "cancelled" }))).toBe(true);
    expect(isTerminalEvent(timelineEvent(4, "phase", { phase: "completed" }))).toBe(false);
  });

  it("currentPhase is the latest phase event", () => {
    expect(currentPhase([])).toBeNull();
    expect(
      currentPhase([timelineEvent(1, "phase", { phase: "triage" }), timelineEvent(2, "tool_requested"), timelineEvent(3, "phase", { phase: "planning" })]),
    ).toBe("planning");
  });

  it("formatParameters and roleLabel", () => {
    expect(formatParameters({})).toBeNull();
    expect(formatParameters(null)).toBeNull();
    expect(formatParameters({ limit: 5, schema_name: null })).toBe("limit=5, schema_name=null");
    expect(roleLabel("operator")).toBe("Operator");
    expect(roleLabel("custom_role")).toBe("custom_role");
    expect(roleLabel(null)).toBe("Unknown requester");
  });
});
