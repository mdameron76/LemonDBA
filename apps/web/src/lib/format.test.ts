import { describe, expect, it } from "vitest";
import {
  NA,
  NOT_REPORTED,
  formatBytes,
  formatMetric,
  formatMs,
  formatNumber,
  formatRate,
  formatSeconds,
  formatUtc,
  formatUtcTime,
  formatValue,
  formatYesNo,
  humanizeKey,
  secondsBetween,
} from "./format";

describe("formatting never fabricates a value", () => {
  it("shows a placeholder, not zero, for null and undefined", () => {
    for (const format of [formatNumber, formatRate, formatSeconds, formatMs, formatBytes]) {
      expect(format(null)).toBe(NA);
      expect(format(undefined)).toBe(NA);
    }
    expect(formatUtc(null)).toBe(NA);
    expect(formatUtc("not a date")).toBe(NA);
    expect(formatValue(null)).toBe(NA);
    expect(formatValue(undefined, NOT_REPORTED)).toBe(NOT_REPORTED);
    expect(formatMetric("tokens_per_second_mean", null)).toBe(NA);
    expect(formatYesNo(null)).toBe(NOT_REPORTED);
  });

  it("keeps a real zero as zero", () => {
    expect(formatNumber(0)).toBe("0");
    expect(formatRate(0)).toBe("0%");
    expect(formatMetric("blocked_sessions", 0)).toBe("0");
    expect(formatYesNo(false)).toBe("No");
  });

  it("uses em-dash-free placeholders", () => {
    expect(NA).toBe("n/a");
    expect(NOT_REPORTED).toBe("Not reported");
  });
});

describe("formatting", () => {
  it("formats API timestamps in UTC, reading a missing offset as UTC", () => {
    expect(formatUtc("2026-03-01T10:15:30.250000+00:00")).toBe("2026-03-01 10:15:30 UTC");
    expect(formatUtc("2026-03-01T12:15:30+02:00")).toBe("2026-03-01 10:15:30 UTC");
    expect(formatUtc("2026-03-01T10:15:30")).toBe("2026-03-01 10:15:30 UTC");
    expect(formatUtcTime("2026-03-01T10:15:30.250000+00:00")).toBe("10:15:30.250");
  });

  it("formats durations", () => {
    expect(formatMs(12.5)).toBe("12.5 ms");
    expect(formatMs(310)).toBe("310 ms");
    expect(formatMs(2450)).toBe("2.5 s");
    expect(formatSeconds(0.25)).toBe("250 ms");
    expect(formatSeconds(64.2)).toBe("1m 04s");
    expect(formatSeconds(7500)).toBe("2h 05m");
    expect(formatSeconds(200000)).toBe("2d 07h");
    expect(secondsBetween("2026-03-01T10:15:01+00:00", "2026-03-01T10:16:05+00:00")).toBe(64);
    expect(secondsBetween("2026-03-01T10:15:01+00:00", null)).toBeNull();
  });

  it("formats rates, numbers and bytes", () => {
    expect(formatRate(0.8333)).toBe("83.3%");
    expect(formatRate(1)).toBe("100%");
    expect(formatNumber(8192)).toBe("8,192");
    expect(formatBytes(1536)).toBe("1.5 KiB");
  });

  it("applies the unit a metric key states", () => {
    expect(formatMetric("longest_transaction_seconds", 3725)).toBe("1h 02m");
    expect(formatMetric("llm_latency_ms_total", 1500)).toBe("1.5 s");
    expect(formatMetric("database_size_bytes", 1048576)).toBe("1 MiB");
    expect(formatMetric("citation_validity_rate", 0.5)).toBe("50%");
    expect(formatMetric("max_connections", 100)).toBe("100");
    expect(formatMetric("structured_output", { plan: "valid" })).toBe('{"plan":"valid"}');
    expect(formatMetric("token_counts_estimated", false)).toBe("No");
  });

  it("humanizes keys", () => {
    expect(humanizeKey("client_connections")).toBe("Client connections");
    expect(humanizeKey("verify-full")).toBe("Verify full");
  });
});
