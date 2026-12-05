/**
 * Defensive readers for the open-ended objects in API responses (metrics, payloads,
 * provenance, ...). They return null instead of guessing, so the UI can say "Not reported"
 * rather than invent a value.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(source: unknown, key: string): string | null {
  if (!isRecord(source)) return null;
  const value = source[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function readNumber(source: unknown, key: string): number | null {
  if (!isRecord(source)) return null;
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readBoolean(source: unknown, key: string): boolean | null {
  if (!isRecord(source)) return null;
  const value = source[key];
  return typeof value === "boolean" ? value : null;
}

export function readRecord(source: unknown, key: string): Record<string, unknown> | null {
  if (!isRecord(source)) return null;
  const value = source[key];
  return isRecord(value) ? value : null;
}

/** A list of strings; non-string scalars are stringified, everything else is dropped. */
export function readStringList(source: unknown, key: string): string[] {
  if (!isRecord(source)) return [];
  const value = source[key];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") out.push(item);
    else if (typeof item === "number" || typeof item === "boolean") out.push(String(item));
  }
  return out;
}

export function readRecordList(source: unknown, key: string): Record<string, unknown>[] {
  if (!isRecord(source)) return [];
  const value = source[key];
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** True when the key exists on the object, whatever its value (including null). */
export function hasKey(source: unknown, key: string): boolean {
  return isRecord(source) && Object.prototype.hasOwnProperty.call(source, key);
}
