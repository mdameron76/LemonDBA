import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBadge } from "../components/ui/Badge";
import {
  confidence,
  connectionStatus,
  determination,
  healthStatus,
  investigationStatus,
  isActiveStatus,
  isDeterministicFallback,
  severity,
  verification,
} from "./status";

describe("status and confidence badge mapping", () => {
  it.each([
    ["well_supported", "Well supported", "ok"],
    ["partially_supported", "Partially supported", "warn"],
    ["conflicting", "Conflicting", "crit"],
    ["insufficient_evidence", "Insufficient evidence", "neutral"],
  ])("confidence %s", (value, label, tone) => {
    expect(confidence(value)).toMatchObject({ label, tone });
  });

  it.each([
    ["root_cause_identified", "Root cause identified", "ok"],
    ["insufficient_evidence", "Insufficient evidence", "warn"],
    ["deterministic_only", "Deterministic only", "neutral"],
    ["analysis_failed", "Analysis failed", "crit"],
  ])("determination %s", (value, label, tone) => {
    expect(determination(value)).toMatchObject({ label, tone });
  });

  it.each([
    ["created", "neutral"],
    ["running", "info"],
    ["completed", "ok"],
    ["failed", "crit"],
    ["cancelled", "neutral"],
    ["interrupted", "warn"],
  ])("investigation status %s", (value, tone) => {
    expect(investigationStatus(value).tone).toBe(tone);
  });

  it("uses green only for healthy, amber for warning and red for critical health", () => {
    expect(healthStatus("healthy").tone).toBe("ok");
    expect(healthStatus("warning").tone).toBe("warn");
    expect(healthStatus("critical").tone).toBe("crit");
    expect(healthStatus("unreachable").tone).toBe("crit");
    expect(connectionStatus("unknown").tone).toBe("neutral");
  });

  it("maps severities and verification verdicts", () => {
    expect(severity("critical").tone).toBe("crit");
    expect(severity("medium").tone).toBe("warn");
    expect(severity("info").tone).toBe("neutral");
    expect(verification("unsupported").tone).toBe("crit");
    expect(verification("citations_verified").tone).toBe("ok");
    expect(verification("deterministic").tone).toBe("neutral");
  });

  it("shows a missing value as n/a in a neutral tone instead of inventing a status", () => {
    for (const map of [confidence, determination, investigationStatus, severity, verification]) {
      expect(map(null)).toEqual({ label: "n/a", tone: "neutral" });
      expect(map(undefined)).toEqual({ label: "n/a", tone: "neutral" });
    }
    expect(healthStatus(null)).toEqual({ label: "No snapshot", tone: "neutral" });
  });

  it("shows an unknown API value verbatim (humanized) and neutral", () => {
    expect(confidence("somewhat_new_value")).toEqual({ label: "Somewhat new value", tone: "neutral" });
    expect(investigationStatus("paused")).toEqual({ label: "Paused", tone: "neutral" });
  });

  it("knows which statuses are still active and which determinations have no AI assessment", () => {
    expect(isActiveStatus("created")).toBe(true);
    expect(isActiveStatus("running")).toBe(true);
    expect(isActiveStatus("completed")).toBe(false);
    expect(isDeterministicFallback("deterministic_only")).toBe(true);
    expect(isDeterministicFallback("analysis_failed")).toBe(true);
    expect(isDeterministicFallback("root_cause_identified")).toBe(false);
    expect(isDeterministicFallback(null)).toBe(false);
  });

  it("renders the label as text with the hint as its title", () => {
    render(<StatusBadge status={confidence("conflicting")} />);
    const badge = screen.getByText("Conflicting");
    expect(badge).toHaveAttribute("title", expect.stringMatching(/does not explain/));
    expect(badge.className).toContain("text-crit");
  });
});
