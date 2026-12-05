/**
 * Turns investigation timeline events into display lines.
 *
 * Pure functions: the timeline component only maps the result to markup. Every string in
 * the output is either a fixed label or a value taken from the event payload; payload
 * fields that are missing are left out rather than filled in. Model "thinking" is never
 * part of an event and is never shown.
 */
import type { TimelineEventOut } from "../api/types";
import { formatMs, formatNumber, formatValue, humanizeKey, plural } from "./format";
import { isRecord, readBoolean, readNumber, readRecord, readRecordList, readString, readStringList } from "./read";
import { TERMINAL_STATUSES, type Tone } from "./status";

export type TimelineIcon =
  | "status"
  | "phase"
  | "target"
  | "tool-request"
  | "tool-denied"
  | "tool-done"
  | "tool-error"
  | "rule"
  | "inference-off"
  | "model"
  | "plan"
  | "model-call"
  | "limit"
  | "conclusion"
  | "invalid-output"
  | "verification"
  | "skipped"
  | "error"
  | "unknown";

export interface TimelineLine {
  icon: TimelineIcon;
  tone: Tone;
  /** The one-line, human-readable description of the event. */
  title: string;
  /** Secondary lines, shown beneath the title. */
  details: string[];
  /** Evidence records this event refers to (rendered as selectable chips). */
  evidenceIds: string[];
  /** Short tags such as "MOCK" or "truncated". */
  tags: string[];
}

const ROLE_LABELS: Record<string, string> = {
  operator: "Operator",
  "zest.triage": "Deterministic triage",
  performance_engineer: "Performance engineer (AI role)",
  reliability_engineer: "Reliability engineer (AI role)",
};

/** Readable name for a `requested_by` / `agent_role` value. Unknown roles are shown as is. */
export function roleLabel(role: string | null | undefined): string {
  if (!role) return "Unknown requester";
  return ROLE_LABELS[role] ?? role;
}

/** `limit=25, state=active`, or null when there are no parameters. */
export function formatParameters(parameters: unknown): string | null {
  if (!isRecord(parameters)) return null;
  const entries = Object.entries(parameters);
  if (entries.length === 0) return null;
  return entries.map(([key, value]) => `${key}=${formatValue(value, "null")}`).join(", ");
}

function line(
  icon: TimelineIcon,
  tone: Tone,
  title: string,
  extra: Partial<Omit<TimelineLine, "icon" | "tone" | "title">> = {},
): TimelineLine {
  return {
    icon,
    tone,
    title,
    details: extra.details ?? [],
    evidenceIds: extra.evidenceIds ?? [],
    tags: extra.tags ?? [],
  };
}

function statusTone(status: string | null): Tone {
  switch (status) {
    case "completed":
      return "ok";
    case "failed":
      return "crit";
    case "interrupted":
      return "warn";
    case "running":
      return "info";
    default:
      return "neutral";
  }
}

function severityTone(severity: string | null): Tone {
  if (severity === "critical" || severity === "high") return "crit";
  if (severity === "medium") return "warn";
  return "neutral";
}

function verdictTone(status: string | null): Tone {
  if (status === "unsupported") return "crit";
  if (status === "partially_supported") return "warn";
  return "ok";
}

export function describeEvent(event: TimelineEventOut): TimelineLine {
  const p = event.payload;

  switch (event.type) {
    case "status": {
      const status = readString(p, "status");
      const error = readString(p, "error");
      return line("status", statusTone(status), `Investigation ${status ?? "status changed"}`, {
        details: error ? [error] : [],
      });
    }

    case "phase": {
      const phase = readString(p, "phase");
      return line("phase", "neutral", `Phase: ${phase ?? "not reported"}`);
    }

    case "target_identified": {
      const name = readString(p, "name");
      const engine = readString(p, "engine");
      const version = readString(p, "engine_version");
      const readOnly = readBoolean(p, "read_only_enforced");
      const unavailable = readStringList(p, "unavailable_tools");
      const details: string[] = [];
      if (readOnly !== null) {
        details.push(readOnly ? "Read-only session enforced" : "Read-only session NOT enforced");
      }
      if (unavailable.length > 0) {
        details.push(`Unavailable on this target: ${unavailable.join("; ")}`);
      }
      const identity = [engine, version].filter(Boolean).join(" ");
      return line(
        "target",
        readOnly === false ? "warn" : "neutral",
        `Target identified: ${name ?? "unnamed"}${identity ? ` (${identity})` : ""}`,
        { details },
      );
    }

    case "tool_requested": {
      const tool = readString(p, "tool") ?? "unknown tool";
      const params = formatParameters(readRecord(p, "parameters"));
      return line("tool-request", "neutral", `${roleLabel(readString(p, "by"))} requested ${tool}`, {
        details: [params ? `Parameters: ${params}` : "No parameters"],
      });
    }

    case "tool_denied": {
      const tool = readString(p, "tool") ?? "unknown tool";
      const code = readString(p, "code");
      const reason = readString(p, "reason");
      return line("tool-denied", "crit", `Tool denied: ${tool}${code ? ` (${code})` : ""}`, {
        details: reason ? [reason] : [],
      });
    }

    case "tool_completed": {
      const tool = readString(p, "tool") ?? "unknown tool";
      const evidenceId = readString(p, "evidence_id");
      const rowCount = readNumber(p, "row_count");
      const duration = readNumber(p, "duration_ms");
      const error = readRecord(p, "error");
      const evidenceIds = evidenceId ? [evidenceId] : [];
      if (error) {
        const kind = readString(error, "type");
        const message = readString(error, "message");
        return line("tool-error", "crit", `${tool} could not be collected`, {
          details: [
            [kind, message].filter(Boolean).join(": ") || formatValue(error),
            ...(duration !== null ? [`Duration ${formatMs(duration)}`] : []),
          ],
          evidenceIds,
        });
      }
      const facts: string[] = [];
      if (rowCount !== null) facts.push(plural(rowCount, "row"));
      if (duration !== null) facts.push(formatMs(duration));
      return line("tool-done", "ok", `${tool} completed`, {
        details: facts.length > 0 ? [facts.join(", ")] : [],
        evidenceIds,
        tags: readBoolean(p, "truncated") ? ["truncated"] : [],
      });
    }

    case "rule_finding": {
      const ruleId = readString(p, "rule_id");
      const title = readString(p, "title") ?? "Rule finding";
      const severity = readString(p, "severity");
      const detail = readString(p, "detail");
      return line(
        "rule",
        severityTone(severity),
        `Deterministic rule${ruleId ? ` ${ruleId}` : ""}: ${title}`,
        {
          details: detail ? [detail] : [],
          evidenceIds: readStringList(p, "evidence_ids"),
          tags: severity ? [severity] : [],
        },
      );
    }

    case "inference_unavailable": {
      const code = readString(p, "code");
      const reason = readString(p, "reason");
      return line("inference-off", "warn", `AI inference unavailable${code ? ` (${code})` : ""}`, {
        details: [
          ...(reason ? [reason] : []),
          "Continuing with deterministic diagnostics only.",
        ],
      });
    }

    case "model_selected": {
      const model = readString(p, "model") ?? "unnamed model";
      const provider = readString(p, "provider");
      const recipe = readString(p, "recipe");
      const local = readString(p, "local_execution");
      const probe = readString(p, "tool_calling_check");
      const window = readNumber(p, "context_window");
      const source = readString(p, "context_window_source");
      const details: string[] = [];
      const origin = [provider ? `Provider: ${provider}` : null, recipe ? `Recipe: ${recipe}` : null]
        .filter(Boolean)
        .join(", ");
      if (origin) details.push(origin);
      if (local) details.push(`Local execution: ${local}`);
      if (probe) details.push(`Tool-calling check: ${probe}`);
      if (window !== null) {
        details.push(`Context window ${formatNumber(window)} tokens${source ? ` (${source})` : ""}`);
      }
      return line("model", "neutral", `Model selected: ${model}`, {
        details,
        tags: readBoolean(p, "is_mock") ? ["MOCK"] : [],
      });
    }

    case "plan_created": {
      const hypotheses = readStringList(p, "hypotheses");
      const steps = readStringList(p, "plan");
      return line(
        "plan",
        "neutral",
        `Plan created: ${plural(hypotheses.length, "hypothesis", "hypotheses")}, ${plural(steps.length, "step")}`,
        {
          details: [
            ...hypotheses.map((h, i) => `Hypothesis ${i + 1}: ${h}`),
            ...steps.map((s, i) => `Step ${i + 1}: ${s}`),
          ],
        },
      );
    }

    case "model_call": {
      const purpose = readString(p, "purpose");
      const latency = readNumber(p, "latency_ms");
      const ttft = readNumber(p, "time_to_first_token_ms");
      const prompt = readNumber(p, "prompt_tokens");
      const completion = readNumber(p, "completion_tokens");
      const rate = readNumber(p, "tokens_per_second");
      const toolCalls = readStringList(p, "tool_calls");
      const facts: string[] = [];
      if (latency !== null) facts.push(`latency ${formatMs(latency)}`);
      if (ttft !== null) facts.push(`first token ${formatMs(ttft)}`);
      if (prompt !== null || completion !== null) {
        facts.push(
          `tokens ${prompt !== null ? formatNumber(prompt) : "n/a"} in / ` +
            `${completion !== null ? formatNumber(completion) : "n/a"} out`,
        );
      } else {
        facts.push("token counts not reported");
      }
      if (rate !== null) facts.push(`${formatNumber(rate)} tok/s`);
      const details = [facts.join(", ")];
      if (toolCalls.length > 0) details.push(`Requested tools: ${toolCalls.join(", ")}`);
      return line("model-call", "neutral", `Model call${purpose ? `: ${purpose}` : ""}`, { details });
    }

    case "limit_reached": {
      const limit = readString(p, "limit");
      return line("limit", "warn", `Limit reached${limit ? `: ${limit}` : ""}`);
    }

    case "conclusion_drafted": {
      const determination = readString(p, "determination");
      const summary = readString(p, "summary");
      return line(
        "conclusion",
        "neutral",
        `Conclusion drafted${determination ? `: ${humanizeKey(determination).toLowerCase()}` : ""}`,
        {
          details: [
            ...(summary ? [summary] : []),
            "Draft only. Verification against the evidence follows and can change it.",
          ],
        },
      );
    }

    case "structured_output_invalid": {
      const purpose = readString(p, "purpose");
      const problem = readString(p, "problem");
      return line(
        "invalid-output",
        "crit",
        `Model output rejected${purpose ? ` (${purpose})` : ""}: not valid structured output`,
        { details: problem ? [problem] : [] },
      );
    }

    case "verification": {
      const claims = readRecordList(p, "claims");
      const llmRan = readBoolean(p, "llm_verifier_ran");
      const unsupported = claims.filter((c) => readString(c, "status") === "unsupported").length;
      const partial = claims.filter((c) => readString(c, "status") === "partially_supported").length;
      const details: string[] = [];
      if (llmRan !== null) {
        details.push(
          llmRan
            ? "Independent model verification pass ran"
            : "Independent model verification pass did not run; citation checks only",
        );
      }
      for (const claim of claims) {
        const id = readString(claim, "claim_id") ?? "claim";
        const status = readString(claim, "status") ?? "not reported";
        const notes = readStringList(claim, "notes");
        details.push(`${id}: ${status}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`);
      }
      const worst = unsupported > 0 ? "unsupported" : partial > 0 ? "partially_supported" : null;
      const counts =
        unsupported > 0 || partial > 0
          ? `, ${unsupported} unsupported, ${partial} partially supported`
          : "";
      return line(
        "verification",
        claims.length === 0 ? "neutral" : verdictTone(worst),
        `Verification: ${plural(claims.length, "claim")} checked${counts}`,
        { details },
      );
    }

    case "verification_skipped": {
      const reason = readString(p, "reason");
      return line("skipped", "warn", "Independent verification pass skipped", {
        details: reason ? [reason] : [],
      });
    }

    case "inference_error": {
      const error = readString(p, "error");
      return line("error", "crit", "AI inference error", { details: error ? [error] : [] });
    }

    default:
      return line("unknown", "neutral", `Event: ${event.type}`, {
        details: Object.keys(p).length > 0 ? [formatValue(p)] : [],
      });
  }
}

/** Validates one event from the SSE stream or the timeline endpoint. */
export function parseTimelineEvent(raw: unknown): TimelineEventOut | null {
  if (!isRecord(raw)) return null;
  const { seq, ts, type, payload } = raw;
  if (typeof seq !== "number" || !Number.isInteger(seq)) return null;
  if (typeof ts !== "string" || typeof type !== "string") return null;
  return { seq, ts, type, payload: isRecord(payload) ? payload : {} };
}

/**
 * Merge newly received events into the ordered list, de-duplicating by `seq`. Returns the
 * same array instance when nothing new arrived, so React state does not churn.
 */
export function mergeEvents(
  existing: readonly TimelineEventOut[],
  incoming: readonly TimelineEventOut[],
): readonly TimelineEventOut[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((e) => e.seq));
  const fresh = incoming.filter((e) => {
    if (seen.has(e.seq)) return false;
    seen.add(e.seq);
    return true;
  });
  if (fresh.length === 0) return existing;
  return [...existing, ...fresh].sort((a, b) => a.seq - b.seq);
}

export function lastSeq(events: readonly TimelineEventOut[]): number {
  return events.reduce((max, e) => Math.max(max, e.seq), 0);
}

/** True for the `status` event that ends an investigation. */
export function isTerminalEvent(event: TimelineEventOut): boolean {
  if (event.type !== "status") return false;
  const status = readString(event.payload, "status");
  return status !== null && TERMINAL_STATUSES.has(status);
}

/** The most recent phase named in the events, or null when none has been announced. */
export function currentPhase(events: readonly TimelineEventOut[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.type === "phase") return readString(event.payload, "phase");
  }
  return null;
}
