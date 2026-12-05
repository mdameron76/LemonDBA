/**
 * Maps the status vocabularies used by the API to a label and a visual tone.
 *
 * The label is a readable form of the API value, nothing more. A value this file does not
 * know is shown verbatim in a neutral tone, and a missing value is shown as "n/a": the UI
 * never substitutes a status of its own.
 */
import { NA, humanizeKey } from "./format";

export type Tone = "ok" | "warn" | "crit" | "neutral" | "info" | "accent";

export interface StatusDisplay {
  label: string;
  tone: Tone;
  /** One-line explanation for tooltips and screen readers, when the value has one. */
  hint?: string;
}

type Table = Record<string, StatusDisplay>;

function lookup(table: Table, value: string | null | undefined, missing: StatusDisplay): StatusDisplay {
  if (value === null || value === undefined || value === "") return missing;
  return table[value] ?? { label: humanizeKey(value), tone: "neutral" };
}

const MISSING: StatusDisplay = { label: NA, tone: "neutral" };

// --- investigations ------------------------------------------------------------------------

export const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export function isActiveStatus(status: string): boolean {
  return status === "created" || status === "running";
}

const INVESTIGATION_STATUS: Table = {
  created: { label: "Created", tone: "neutral", hint: "Waiting to start" },
  running: { label: "Running", tone: "info" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "crit" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  interrupted: {
    label: "Interrupted",
    tone: "warn",
    hint: "The application stopped while this investigation was running",
  },
};

export function investigationStatus(status: string | null | undefined): StatusDisplay {
  return lookup(INVESTIGATION_STATUS, status, MISSING);
}

const DETERMINATION: Table = {
  root_cause_identified: {
    label: "Root cause identified",
    tone: "ok",
    hint: "The assessment names a root cause backed by cited evidence",
  },
  insufficient_evidence: {
    label: "Insufficient evidence",
    tone: "warn",
    hint: "The evidence collected does not establish a root cause",
  },
  deterministic_only: {
    label: "Deterministic only",
    tone: "neutral",
    hint: "AI analysis was skipped; only deterministic rule findings are shown",
  },
  analysis_failed: {
    label: "Analysis failed",
    tone: "crit",
    hint: "AI analysis did not finish; only deterministic rule findings are shown",
  },
};

export function determination(value: string | null | undefined): StatusDisplay {
  return lookup(DETERMINATION, value, MISSING);
}

/** Determinations where no AI assessment exists and `inference_note` explains why. */
export function isDeterministicFallback(value: string | null | undefined): boolean {
  return value === "deterministic_only" || value === "analysis_failed";
}

const CONFIDENCE: Table = {
  well_supported: {
    label: "Well supported",
    tone: "ok",
    hint: "Citations resolve to stored evidence and a deterministic rule agrees",
  },
  partially_supported: {
    label: "Partially supported",
    tone: "warn",
    hint: "Some of the assessment is not corroborated by the evidence",
  },
  conflicting: {
    label: "Conflicting",
    tone: "crit",
    hint: "Deterministic diagnostics raised a serious finding the root cause does not explain",
  },
  insufficient_evidence: {
    label: "Insufficient evidence",
    tone: "neutral",
    hint: "No root cause was established from the evidence",
  },
};

/** Evidence sufficiency label. It is not a probability. */
export function confidence(value: string | null | undefined): StatusDisplay {
  return lookup(CONFIDENCE, value, MISSING);
}

// --- findings and recommendations --------------------------------------------------------------

const SEVERITY: Table = {
  critical: { label: "Critical", tone: "crit" },
  high: { label: "High", tone: "crit" },
  medium: { label: "Medium", tone: "warn" },
  low: { label: "Low", tone: "neutral" },
  info: { label: "Info", tone: "neutral" },
};

export function severity(value: string | null | undefined): StatusDisplay {
  return lookup(SEVERITY, value, MISSING);
}

const VERIFICATION: Table = {
  deterministic: {
    label: "Deterministic",
    tone: "neutral",
    hint: "Produced by a fixed rule from the cited evidence; no model involved",
  },
  supported: {
    label: "Supported",
    tone: "ok",
    hint: "Citations resolve and the independent verification pass agreed",
  },
  citations_verified: {
    label: "Citations verified",
    tone: "ok",
    hint: "Every citation resolves to stored evidence",
  },
  partially_supported: { label: "Partially supported", tone: "warn" },
  unsupported: {
    label: "Unsupported",
    tone: "crit",
    hint: "The cited evidence does not support this claim",
  },
};

export function verification(value: string | null | undefined): StatusDisplay {
  return lookup(VERIFICATION, value, MISSING);
}

const HYPOTHESIS: Table = {
  open: { label: "Open", tone: "neutral" },
  supported: { label: "Supported", tone: "ok" },
  refuted: { label: "Refuted", tone: "crit" },
  inconclusive: { label: "Inconclusive", tone: "warn" },
};

export function hypothesisStatus(value: string | null | undefined): StatusDisplay {
  return lookup(HYPOTHESIS, value, MISSING);
}

const RISK: Table = {
  low: { label: "Low risk", tone: "neutral" },
  medium: { label: "Medium risk", tone: "warn" },
  high: { label: "High risk", tone: "crit" },
};

export function risk(value: string | null | undefined): StatusDisplay {
  if (value && !(value in RISK)) return { label: `${humanizeKey(value)} risk`, tone: "neutral" };
  return lookup(RISK, value, MISSING);
}

const SOURCE: Table = {
  rule: { label: "Deterministic rule", tone: "neutral", hint: "Fixed rule over collected evidence" },
  ai: { label: "AI", tone: "accent", hint: "Produced by the model and checked against evidence" },
};

export function findingSource(value: string | null | undefined): StatusDisplay {
  return lookup(SOURCE, value, MISSING);
}

const APPROVAL: Table = {
  approved: { label: "Approved", tone: "ok" },
  rejected: { label: "Rejected", tone: "crit" },
};

export function approvalDecision(value: string | null | undefined): StatusDisplay {
  return lookup(APPROVAL, value, MISSING);
}

// --- tools -------------------------------------------------------------------------------------

const TOOL_DECISION: Table = {
  allowed: { label: "Allowed", tone: "ok" },
  denied: { label: "Denied", tone: "crit" },
};

export function toolDecision(value: string | null | undefined): StatusDisplay {
  return lookup(TOOL_DECISION, value, MISSING);
}

const TOOL_STATUS: Table = {
  succeeded: { label: "Succeeded", tone: "ok" },
  failed: { label: "Failed", tone: "crit" },
  denied: { label: "Denied", tone: "crit" },
  running: { label: "Running", tone: "info" },
};

export function toolStatus(value: string | null | undefined): StatusDisplay {
  return lookup(TOOL_STATUS, value, MISSING);
}

// --- targets -----------------------------------------------------------------------------------

const CONNECTION: Table = {
  connected: { label: "Connected", tone: "ok" },
  unreachable: { label: "Unreachable", tone: "crit" },
  unknown: { label: "Unknown", tone: "neutral", hint: "The connection has not been tested yet" },
};

export function connectionStatus(value: string | null | undefined): StatusDisplay {
  return lookup(CONNECTION, value, MISSING);
}

const HEALTH: Table = {
  healthy: { label: "Healthy", tone: "ok" },
  warning: { label: "Warning", tone: "warn" },
  critical: { label: "Critical", tone: "crit" },
  unreachable: { label: "Unreachable", tone: "crit" },
};

/** Status of a health snapshot. With no snapshot there is no status to show. */
export function healthStatus(value: string | null | undefined): StatusDisplay {
  return lookup(HEALTH, value, { label: "No snapshot", tone: "neutral" });
}

const CAPABILITY_KIND: Table = {
  unsupported: { label: "Unsupported", tone: "neutral" },
  unauthorized: { label: "Unauthorized", tone: "warn" },
  limited: { label: "Limited", tone: "warn" },
};

export function capabilityKind(value: string | null | undefined): StatusDisplay {
  return lookup(CAPABILITY_KIND, value, MISSING);
}
