import type {
  ApprovalIn,
  ApprovalOut,
  BenchmarkRunOut,
  DiagnosticIn,
  EvidenceOut,
  HealthSnapshotOut,
  InvestigationDetail,
  InvestigationIn,
  InvestigationSummary,
  ModelOut,
  ModelSelectionIn,
  ModelSelections,
  OverviewOut,
  RuntimeOut,
  TargetIn,
  TargetOut,
  TimelineEventOut,
  ToolOut,
} from "./types";

/** The app always talks to the API on its own origin. Vite (dev) and nginx (container) proxy it. */
export const API_BASE = "/api/v1";

/** One problem reported by the API, optionally tied to a request field. */
export interface ApiProblem {
  /** Request body field the problem refers to, when the API said so (422 validation). */
  field: string | null;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  /** The raw `detail` value from the response body, if there was one. */
  readonly detail: unknown;
  readonly problems: ApiProblem[];

  constructor(status: number, detail: unknown, fallback: string) {
    const problems = problemsFromDetail(detail);
    super(problems.length > 0 ? problems.map(formatProblem).join("; ") : fallback);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.problems = problems;
  }

  /** Message for one request field, or undefined when the API did not flag it. */
  fieldMessage(field: string): string | undefined {
    const matches = this.problems.filter((p) => p.field === field).map((p) => p.message);
    return matches.length > 0 ? matches.join("; ") : undefined;
  }

  /** Problems that are not tied to any of the given fields. */
  generalMessages(knownFields: readonly string[] = []): string[] {
    return this.problems
      .filter((p) => p.field === null || !knownFields.includes(p.field))
      .map(formatProblem);
  }
}

function formatProblem(problem: ApiProblem): string {
  return problem.field ? `${problem.field}: ${problem.message}` : problem.message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * FastAPI's `detail` comes in three shapes in this API:
 *  - a string (HTTPException with a message),
 *  - a list of validation errors (422 from request validation),
 *  - an object `{code, reason}` (a diagnostic refused by the policy engine).
 */
export function problemsFromDetail(detail: unknown): ApiProblem[] {
  if (typeof detail === "string") {
    return detail.trim() ? [{ field: null, message: detail }] : [];
  }
  if (Array.isArray(detail)) {
    const problems: ApiProblem[] = [];
    for (const item of detail) {
      if (!isRecord(item) || typeof item.msg !== "string") continue;
      const loc = Array.isArray(item.loc) ? item.loc : [];
      // loc is e.g. ["body", "port"]; drop the leading location segment.
      const path = loc
        .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
        .filter((part, index) => !(index === 0 && (part === "body" || part === "query" || part === "path")))
        .map(String);
      problems.push({ field: path.length > 0 ? path.join(".") : null, message: item.msg });
    }
    return problems;
  }
  if (isRecord(detail)) {
    const reason = typeof detail.reason === "string" ? detail.reason : null;
    const code = typeof detail.code === "string" ? detail.code : null;
    if (reason && code) return [{ field: null, message: `${reason} (${code})` }];
    if (reason) return [{ field: null, message: reason }];
    if (code) return [{ field: null, message: code }];
    return [{ field: null, message: JSON.stringify(detail) }];
  }
  return [];
}

/** A human-readable message for anything thrown by the client. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Unexpected error";
}

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const init: RequestInit = { method, headers, signal: options.signal ?? null };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, null, "The LemonDBA API could not be reached. Check that it is running.");
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const detail = isRecord(parsed) && "detail" in parsed ? parsed.detail : null;
    const fallback =
      response.status === 502 || response.status === 503 || response.status === 504
        ? `The LemonDBA API is not responding (HTTP ${response.status}). Check that it is running.`
        : `Request failed (HTTP ${response.status})`;
    throw new ApiError(response.status, detail, fallback);
  }
  if (parsed === null && text) {
    throw new ApiError(response.status, null, "The API returned a response that is not JSON.");
  }
  return parsed as T;
}

const enc = encodeURIComponent;

export const api = {
  // system
  runtime: (signal?: AbortSignal) => request<RuntimeOut>("GET", "/runtime", { signal }),
  models: (signal?: AbortSignal) => request<ModelOut[]>("GET", "/models", { signal }),
  selectModel: (body: ModelSelectionIn) =>
    request<ModelSelections>("PUT", "/models/selection", { body }),
  engines: (signal?: AbortSignal) => request<string[]>("GET", "/engines", { signal }),
  tools: (signal?: AbortSignal) => request<ToolOut[]>("GET", "/tools", { signal }),
  benchmarkRuns: (signal?: AbortSignal) =>
    request<BenchmarkRunOut[]>("GET", "/benchmarks/runs", { signal }),
  overview: (signal?: AbortSignal) => request<OverviewOut>("GET", "/overview", { signal }),

  // targets
  targets: (signal?: AbortSignal) => request<TargetOut[]>("GET", "/targets", { signal }),
  createTarget: (body: TargetIn) => request<TargetOut>("POST", "/targets", { body }),
  deleteTarget: (targetId: string) => request<undefined>("DELETE", `/targets/${enc(targetId)}`),
  testTarget: (targetId: string) => request<TargetOut>("POST", `/targets/${enc(targetId)}/test`),
  collectHealth: (targetId: string) =>
    request<HealthSnapshotOut>("POST", `/targets/${enc(targetId)}/health`),
  runDiagnostic: (targetId: string, toolName: string, body: DiagnosticIn) =>
    request<EvidenceOut>("POST", `/targets/${enc(targetId)}/diagnostics/${enc(toolName)}`, { body }),

  // investigations
  investigations: (signal?: AbortSignal) =>
    request<InvestigationSummary[]>("GET", "/investigations", { signal }),
  createInvestigation: (body: InvestigationIn) =>
    request<InvestigationSummary>("POST", "/investigations", { body }),
  investigation: (investigationId: string, signal?: AbortSignal) =>
    request<InvestigationDetail>("GET", `/investigations/${enc(investigationId)}`, { signal }),
  cancelInvestigation: (investigationId: string) =>
    request<InvestigationSummary>("POST", `/investigations/${enc(investigationId)}/cancel`),
  timeline: (investigationId: string, after: number, signal?: AbortSignal) =>
    request<TimelineEventOut[]>(
      "GET",
      `/investigations/${enc(investigationId)}/timeline?after=${after}`,
      { signal },
    ),
  evidence: (evidenceId: string, signal?: AbortSignal) =>
    request<EvidenceOut>("GET", `/evidence/${enc(evidenceId)}`, { signal }),
  recordApproval: (recommendationId: string, body: ApprovalIn) =>
    request<ApprovalOut>("POST", `/recommendations/${enc(recommendationId)}/approvals`, { body }),
};

/** URL of the live timeline (Server-Sent Events). */
export function eventsUrl(investigationId: string, after: number): string {
  return `${API_BASE}/investigations/${enc(investigationId)}/events?after=${after}`;
}

/** URL of the exportable Markdown report (the API sends it as an attachment). */
export function reportUrl(investigationId: string): string {
  return `${API_BASE}/investigations/${enc(investigationId)}/report?format=markdown`;
}
