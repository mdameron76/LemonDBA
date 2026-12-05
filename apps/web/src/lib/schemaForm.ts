/**
 * Derives form fields from a diagnostic tool's JSON-schema `parameters` and turns what the
 * user typed back into a parameters object.
 *
 * Supported property types: string, number, integer, boolean, and any of these with an
 * `enum`. Every field is optional unless the schema lists it in `required`. A blank
 * optional field is omitted from the request so the server applies its own default; the
 * form never invents a default (the API strips defaults from the schema it publishes).
 */
import { isRecord } from "./read";

export type SchemaFieldKind = "string" | "number" | "integer" | "boolean" | "enum" | "unsupported";

export interface SchemaField {
  name: string;
  kind: SchemaFieldKind;
  required: boolean;
  description: string | null;
  /** Allowed values for `enum` fields, as strings for the select control. */
  options: string[];
  /** Whether enum values are numeric in the schema (so they are sent as numbers). */
  numericEnum: boolean;
  minimum: number | null;
  maximum: number | null;
  minLength: number | null;
  maxLength: number | null;
  pattern: string | null;
  /** The raw JSON-schema type, for the note shown on unsupported fields. */
  schemaType: string;
}

export type FormValues = Record<string, string>;

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fieldKind(property: Record<string, unknown>): SchemaFieldKind {
  if (Array.isArray(property.enum) && property.enum.length > 0) {
    const scalar = property.enum.every((v) => typeof v === "string" || typeof v === "number");
    return scalar ? "enum" : "unsupported";
  }
  switch (property.type) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "integer":
      return "integer";
    case "boolean":
      return "boolean";
    default:
      return "unsupported";
  }
}

export function fieldsFromSchema(schema: unknown): SchemaField[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((r): r is string => typeof r === "string")
      : [],
  );
  const fields: SchemaField[] = [];
  for (const [name, raw] of Object.entries(schema.properties)) {
    const property = isRecord(raw) ? raw : {};
    const kind = fieldKind(property);
    const enumValues = Array.isArray(property.enum) ? property.enum : [];
    fields.push({
      name,
      kind,
      required: required.has(name),
      description: typeof property.description === "string" ? property.description : null,
      options: kind === "enum" ? enumValues.map(String) : [],
      numericEnum: kind === "enum" && enumValues.every((v) => typeof v === "number"),
      minimum: numberOrNull(property.minimum),
      maximum: numberOrNull(property.maximum),
      minLength: numberOrNull(property.minLength),
      maxLength: numberOrNull(property.maxLength),
      pattern: typeof property.pattern === "string" ? property.pattern : null,
      schemaType: typeof property.type === "string" ? property.type : "unknown",
    });
  }
  return fields;
}

export interface BuiltParameters {
  parameters: Record<string, unknown>;
  /** Field name to problem. Empty when the values are valid. */
  errors: Record<string, string>;
}

function rangeText(field: SchemaField): string {
  if (field.minimum !== null && field.maximum !== null) {
    return `between ${field.minimum} and ${field.maximum}`;
  }
  if (field.minimum !== null) return `at least ${field.minimum}`;
  if (field.maximum !== null) return `at most ${field.maximum}`;
  return "";
}

/** Short constraint summary for the field hint, e.g. `integer, 1 to 100`. */
export function constraintHint(field: SchemaField): string {
  const parts: string[] = [];
  if (field.kind === "integer" || field.kind === "number") {
    parts.push(field.kind);
    if (field.minimum !== null && field.maximum !== null) {
      parts.push(`${field.minimum} to ${field.maximum}`);
    } else if (field.minimum !== null) {
      parts.push(`min ${field.minimum}`);
    } else if (field.maximum !== null) {
      parts.push(`max ${field.maximum}`);
    }
  }
  if (field.kind === "string" && field.maxLength !== null) {
    parts.push(`up to ${field.maxLength} characters`);
  }
  if (field.kind === "string" && field.pattern !== null) parts.push(`pattern ${field.pattern}`);
  parts.push(field.required ? "required" : "optional; blank uses the server default");
  return parts.join(", ");
}

export function buildParameters(fields: readonly SchemaField[], values: FormValues): BuiltParameters {
  const parameters: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    if (field.kind === "unsupported") {
      if (field.required) {
        errors[field.name] = `This form cannot edit a required "${field.schemaType}" parameter.`;
      }
      continue;
    }
    const raw = (values[field.name] ?? "").trim();
    if (raw === "") {
      if (field.required) errors[field.name] = "Required.";
      continue;
    }

    switch (field.kind) {
      case "string": {
        if (field.minLength !== null && raw.length < field.minLength) {
          errors[field.name] = `Must be at least ${field.minLength} characters.`;
        } else if (field.maxLength !== null && raw.length > field.maxLength) {
          errors[field.name] = `Must be at most ${field.maxLength} characters.`;
        } else if (field.pattern !== null && !matchesPattern(field.pattern, raw)) {
          errors[field.name] = `Must match ${field.pattern}`;
        } else {
          parameters[field.name] = raw;
        }
        break;
      }
      case "number":
      case "integer": {
        const value = Number(raw);
        if (!Number.isFinite(value)) {
          errors[field.name] = "Must be a number.";
        } else if (field.kind === "integer" && !Number.isInteger(value)) {
          errors[field.name] = "Must be a whole number.";
        } else if (
          (field.minimum !== null && value < field.minimum) ||
          (field.maximum !== null && value > field.maximum)
        ) {
          errors[field.name] = `Must be ${rangeText(field)}.`;
        } else {
          parameters[field.name] = value;
        }
        break;
      }
      case "boolean": {
        if (raw === "true") parameters[field.name] = true;
        else if (raw === "false") parameters[field.name] = false;
        else errors[field.name] = "Choose true or false.";
        break;
      }
      case "enum": {
        if (!field.options.includes(raw)) {
          errors[field.name] = `Must be one of: ${field.options.join(", ")}.`;
        } else {
          parameters[field.name] = field.numericEnum ? Number(raw) : raw;
        }
        break;
      }
    }
  }
  return { parameters, errors };
}

/** JSON-schema patterns are ECMA-262; an unparseable one is left for the server to judge. */
function matchesPattern(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return true;
  }
}
