import { useState, type SyntheticEvent } from "react";
import { Play } from "lucide-react";
import {
  buildParameters,
  constraintHint,
  fieldsFromSchema,
  type FormValues,
  type SchemaField,
} from "../lib/schemaForm";
import { humanizeKey } from "../lib/format";
import { Button } from "./ui/Button";
import { SelectField, TextField } from "./ui/Field";

interface SchemaFormProps {
  /** The tool's JSON-schema `parameters` object from `GET /tools`. */
  schema: unknown;
  onSubmit: (parameters: Record<string, unknown>) => void;
  busy?: boolean;
  submitLabel?: string;
}

function hint(field: SchemaField): string {
  return [field.description, constraintHint(field)].filter(Boolean).join(" ");
}

/** Inputs for a diagnostic tool, generated from its JSON-schema parameters. */
export function SchemaForm({ schema, onSubmit, busy = false, submitLabel = "Run diagnostic" }: SchemaFormProps) {
  const fields = fieldsFromSchema(schema);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  function set(name: string, value: string) {
    setValues((current) => ({ ...current, [name]: value }));
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const built = buildParameters(fields, values);
    setErrors(built.errors);
    if (Object.keys(built.errors).length === 0) onSubmit(built.parameters);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      {fields.length === 0 ? (
        <p className="text-xs text-muted">This tool takes no parameters.</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map((field) => {
            const label = humanizeKey(field.name);
            const value = values[field.name] ?? "";
            const error = errors[field.name];
            if (field.kind === "unsupported") {
              return (
                <div key={field.name} className="text-xs text-muted">
                  <p className="font-medium text-fg">{label}</p>
                  <p>
                    This form cannot edit a parameter of type “{field.schemaType}”. It is left
                    out of the request.
                  </p>
                  {error ? (
                    <p role="alert" className="mt-1 text-crit">
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            }
            if (field.kind === "enum" || field.kind === "boolean") {
              const options = field.kind === "boolean" ? ["true", "false"] : field.options;
              return (
                <SelectField
                  key={field.name}
                  label={label}
                  hint={hint(field)}
                  error={error}
                  required={field.required}
                  value={value}
                  onChange={(event) => {
                    set(field.name, event.target.value);
                  }}
                >
                  <option value="">{field.required ? "Select a value" : "Server default"}</option>
                  {options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </SelectField>
              );
            }
            const numeric = field.kind === "number" || field.kind === "integer";
            return (
              <TextField
                key={field.name}
                label={label}
                hint={hint(field)}
                error={error}
                required={field.required}
                value={value}
                inputMode={numeric ? (field.kind === "integer" ? "numeric" : "decimal") : "text"}
                placeholder={field.required ? undefined : "Server default"}
                autoComplete="off"
                spellCheck={false}
                className={numeric ? "font-mono" : undefined}
                onChange={(event) => {
                  set(field.name, event.target.value);
                }}
              />
            );
          })}
        </div>
      )}
      <div>
        <Button type="submit" variant="primary" busy={busy} icon={<Play aria-hidden="true" size={12} />}>
          {busy ? "Running" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
