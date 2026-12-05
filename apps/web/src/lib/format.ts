/**
 * Formatting for values that come from the API. Nothing here invents data: a missing value
 * becomes one of the two placeholders below, never zero and never a guess.
 */

/** A value the API says the source did not report. */
export const NOT_REPORTED = "Not reported";
/** A value that was not measured or does not apply. */
export const NA = "n/a";

const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** Parse an API timestamp. The API always writes UTC; a missing offset is read as UTC. */
export function parseApiTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(HAS_OFFSET.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** `2026-12-05 14:03:22 UTC` */
export function formatUtc(value: string | null | undefined): string {
  const date = parseApiTime(value);
  if (!date) return NA;
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
  );
}

/** `14:03:22.418` (UTC), for dense timelines. */
export function formatUtcTime(value: string | null | undefined): string {
  const date = parseApiTime(value);
  if (!date) return NA;
  return (
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}` +
    `.${pad(date.getUTCMilliseconds(), 3)}`
  );
}

/** A duration given in seconds: `850 ms`, `12.4 s`, `3m 05s`, `2h 14m`, `3d 04h`. */
export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return NA;
  if (seconds < 0) return `${seconds} s`;
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 60) return `${trimNumber(seconds, 1)} s`;
  const total = Math.round(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${pad(hours)}h`;
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  return `${minutes}m ${pad(secs)}s`;
}

/** A duration given in milliseconds: `42 ms`, `1.3 s`, `2m 05s`. */
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return NA;
  if (ms < 1000) return `${trimNumber(ms, ms < 100 ? 1 : 0)} ms`;
  return formatSeconds(ms / 1000);
}

/** Elapsed time between two API timestamps, or null when either is missing. */
export function secondsBetween(
  start: string | null | undefined,
  end: string | null | undefined,
): number | null {
  const a = parseApiTime(start);
  const b = parseApiTime(end);
  if (!a || !b) return null;
  return (b.getTime() - a.getTime()) / 1000;
}

function trimNumber(value: number, digits: number): string {
  return value.toFixed(digits).replace(/\.0+$/, "");
}

/** A plain number with thousands separators; decimals are kept as reported (max 2). */
export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
}

/** A 0..1 rate as a percentage: `0.8333` becomes `83.3%`. */
export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return `${trimNumber(value * 100, 1)}%`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return NA;
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${trimNumber(value, unit === 0 ? 0 : 1)} ${units[unit] ?? "B"}`;
}

export function formatYesNo(value: boolean | null | undefined, missing = NOT_REPORTED): string {
  if (value === null || value === undefined) return missing;
  return value ? "Yes" : "No";
}

/** `client_connections` becomes `Client connections`. */
export function humanizeKey(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Text for an arbitrary JSON value in a table cell or key/value list. Arrays and objects
 * are JSON-stringified; null and undefined become the given placeholder.
 */
export function formatValue(value: unknown, missing: string = NA): string {
  if (value === null || value === undefined) return missing;
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : missing;
  if (typeof value === "boolean") return value ? "true" : "false";
  try {
    return JSON.stringify(value);
  } catch {
    return missing;
  }
}

/**
 * Like formatValue, but applies a unit when the key name states one (`*_seconds`, `*_ms`,
 * `*_bytes`, `*_rate`). The number shown is always the reported number.
 */
export function formatMetric(key: string, value: unknown, missing: string = NA): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (/_seconds$/.test(key)) return formatSeconds(value);
    if (/_ms(_|$)/.test(key)) return formatMs(value);
    if (/_bytes$/.test(key)) return formatBytes(value);
    if (/_rate$/.test(key)) return formatRate(value);
    if (/^tokens_per_second/.test(key)) return `${formatNumber(value)} tok/s`;
    return formatNumber(value);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return formatValue(value, missing);
}

export function prettyJson(value: unknown): string {
  try {
    // JSON.stringify returns undefined for values JSON cannot represent.
    const text = JSON.stringify(value, null, 2) as string | undefined;
    return text ?? "null";
  } catch {
    return String(value);
  }
}

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}
