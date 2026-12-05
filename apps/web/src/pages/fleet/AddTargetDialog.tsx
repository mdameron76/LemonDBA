import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { ApiError, api } from "../../api/client";
import { enginesQuery, keys } from "../../api/queries";
import type { SslMode, TargetIn } from "../../api/types";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { SelectField, TextField } from "../../components/ui/Field";
import { ErrorNotice, Notice } from "../../components/ui/Notice";

const SSL_MODES: readonly SslMode[] = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"];
const FIELDS = ["name", "engine", "host", "port", "database", "username", "secret_ref", "sslmode"] as const;
type FieldName = (typeof FIELDS)[number];
type Values = Record<FieldName, string>;

const EMPTY: Values = {
  name: "",
  engine: "",
  host: "",
  port: "",
  database: "",
  username: "",
  secret_ref: "",
  // The API's own default for sslmode.
  sslmode: "prefer",
};

function isSslMode(value: string): value is SslMode {
  return (SSL_MODES as readonly string[]).includes(value);
}

/** Client-side checks only for what would make the request malformed; the API validates the rest. */
function validate(values: Values, engine: string): { body: TargetIn | null; errors: Partial<Values> } {
  const errors: Partial<Values> = {};
  for (const field of ["name", "host", "database", "username", "secret_ref"] as const) {
    if (!values[field].trim()) errors[field] = "Required.";
  }
  if (!engine) errors.engine = "Required.";
  const port = Number(values.port);
  if (!values.port.trim()) errors.port = "Required.";
  else if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = "Must be a whole number from 1 to 65535.";
  if (!isSslMode(values.sslmode)) errors.sslmode = "Choose one of the listed modes.";
  if (Object.keys(errors).length > 0 || !isSslMode(values.sslmode)) return { body: null, errors };
  return {
    body: {
      name: values.name.trim(),
      engine,
      host: values.host.trim(),
      port,
      database: values.database.trim(),
      username: values.username.trim(),
      secret_ref: values.secret_ref.trim(),
      sslmode: values.sslmode,
    },
    errors,
  };
}

export function AddTargetDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add database target"
      description="LemonDBA connects read-only and reaches the database only through approved diagnostic tools."
      width="max-w-2xl"
    >
      {open ? <AddTargetForm onClose={onClose} /> : null}
    </Dialog>
  );
}

function AddTargetForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const engines = useQuery(enginesQuery);
  const [values, setValues] = useState<Values>(EMPTY);
  const [localErrors, setLocalErrors] = useState<Partial<Values>>({});

  // Engine options come from the API; with a single connector there is nothing to choose.
  const engine = values.engine || (engines.data?.length === 1 ? (engines.data[0] ?? "") : "");

  const create = useMutation({
    mutationFn: api.createTarget,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.targets });
      void queryClient.invalidateQueries({ queryKey: keys.overview });
      onClose();
    },
  });

  function set(field: FieldName, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const { body, errors } = validate(values, engine);
    setLocalErrors(errors);
    if (body) create.mutate(body);
  }

  const apiError = create.error instanceof ApiError ? create.error : null;
  const fieldError = (field: FieldName) => localErrors[field] ?? apiError?.fieldMessage(field);
  const general = apiError ? apiError.generalMessages(FIELDS) : [];

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField
          label="Name"
          required
          data-autofocus
          value={values.name}
          error={fieldError("name")}
          hint="Letters, digits, spaces, dot, underscore and hyphen. Must be unique."
          maxLength={120}
          autoComplete="off"
          onChange={(e) => {
            set("name", e.target.value);
          }}
        />
        <SelectField
          label="Engine"
          required
          value={engine}
          error={fieldError("engine") ?? (engines.isError ? "Engines could not be loaded from the API." : undefined)}
          hint="Engines that have a connector on this API."
          disabled={engines.isPending}
          onChange={(e) => {
            set("engine", e.target.value);
          }}
        >
          <option value="">{engines.isPending ? "Loading engines" : "Select an engine"}</option>
          {(engines.data ?? []).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Host"
          required
          value={values.host}
          error={fieldError("host")}
          hint="Hostname or IP address as reachable from the API host."
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(e) => {
            set("host", e.target.value);
          }}
        />
        <TextField
          label="Port"
          required
          inputMode="numeric"
          value={values.port}
          error={fieldError("port")}
          hint="1 to 65535."
          autoComplete="off"
          className="font-mono"
          onChange={(e) => {
            set("port", e.target.value);
          }}
        />
        <TextField
          label="Database"
          required
          value={values.database}
          error={fieldError("database")}
          maxLength={120}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(e) => {
            set("database", e.target.value);
          }}
        />
        <TextField
          label="Username"
          required
          value={values.username}
          error={fieldError("username")}
          hint="A read-only monitoring role is recommended."
          maxLength={120}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(e) => {
            set("username", e.target.value);
          }}
        />
        <TextField
          label="Secret reference"
          required
          fieldClassName="sm:col-span-2"
          value={values.secret_ref}
          error={fieldError("secret_ref")}
          placeholder="LEMONDBA_SECRET_<NAME>"
          hint={
            <>
              The name of an environment variable on the API host, in the form{" "}
              <code className="font-mono text-fg">LEMONDBA_SECRET_&lt;NAME&gt;</code>, that holds
              the password. Passwords are never entered here and LemonDBA never stores them.
            </>
          }
          maxLength={120}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(e) => {
            set("secret_ref", e.target.value);
          }}
        />
        <SelectField
          label="SSL mode"
          value={values.sslmode}
          error={fieldError("sslmode")}
          onChange={(e) => {
            set("sslmode", e.target.value);
          }}
        >
          {SSL_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {mode}
            </option>
          ))}
        </SelectField>
      </div>

      {general.length > 0 ? (
        <Notice tone="crit" role="alert" title="The target was not added">
          <ul className="list-disc pl-4">
            {general.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {create.isError && !apiError ? (
        <ErrorNotice title="The target was not added" error={create.error} />
      ) : null}

      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={create.isPending}>
          {create.isPending ? "Adding and testing connection" : "Add target"}
        </Button>
      </div>
    </form>
  );
}
