import type { RuntimeOut } from "../api/types";
import { NOT_REPORTED } from "./format";
import type { Tone } from "./status";

export interface RuntimeSummary {
  tone: Tone;
  /** Short state, e.g. "Reachable". */
  state: string;
  /** The active model, or the reason there is none. */
  detail: string;
}

/**
 * One-line summary of the inference runtime: reachable or not, and the active model or the
 * reason no model is usable. All text comes from the runtime status.
 */
export function summarizeRuntime(runtime: RuntimeOut): RuntimeSummary {
  if (!runtime.reachable) {
    return {
      tone: "crit",
      state: "Unreachable",
      detail: runtime.error ?? runtime.unavailable_reason ?? "No reason reported",
    };
  }
  if (runtime.active_model) {
    return { tone: "ok", state: "Reachable", detail: runtime.active_model };
  }
  return {
    tone: "warn",
    state: "Reachable, no usable model",
    detail: runtime.unavailable_reason ?? NOT_REPORTED,
  };
}
