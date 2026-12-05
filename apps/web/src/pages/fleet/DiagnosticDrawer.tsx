import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client";
import { toolsQuery } from "../../api/queries";
import type { TargetOut } from "../../api/types";
import { EvidenceViewer } from "../../components/EvidenceViewer";
import { SchemaForm } from "../../components/SchemaForm";
import { Dialog } from "../../components/ui/Dialog";
import { SelectField } from "../../components/ui/Field";
import { ErrorNotice, Loading, Notice } from "../../components/ui/Notice";
import { Section } from "../../components/ui/Panel";

interface DiagnosticDrawerProps {
  /** The target to run against, or null when the drawer is closed. */
  target: TargetOut | null;
  onClose: () => void;
}

export function DiagnosticDrawer({ target, onClose }: DiagnosticDrawerProps) {
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      variant="drawer"
      title={target ? `Run diagnostic on ${target.name}` : "Run diagnostic"}
      description="Runs one approved, read-only diagnostic tool and stores the result as an evidence record."
    >
      {target ? <DiagnosticPanel key={target.id} target={target} /> : null}
    </Dialog>
  );
}

function DiagnosticPanel({ target }: { target: TargetOut }) {
  const tools = useQuery(toolsQuery);
  const [chosen, setChosen] = useState<string | null>(null);

  const toolName = chosen ?? tools.data?.[0]?.name ?? "";
  const tool = tools.data?.find((t) => t.name === toolName);
  const capability = tool ? target.capabilities?.find((c) => c.operation === tool.operation) : undefined;

  const run = useMutation({
    mutationFn: (parameters: Record<string, unknown>) =>
      api.runDiagnostic(target.id, toolName, { parameters }),
  });

  if (tools.isPending) return <Loading label="Loading diagnostic tools" />;
  if (tools.isError) return <ErrorNotice title="Diagnostic tools could not be loaded" error={tools.error} />;
  if (tools.data.length === 0) {
    return <Notice title="The API reports no diagnostic tools." />;
  }

  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label="Diagnostic tool"
        value={toolName}
        data-autofocus
        hint={tool?.description}
        onChange={(event) => {
          setChosen(event.target.value);
          run.reset();
        }}
      >
        {tools.data.map((t) => (
          <option key={t.name} value={t.name}>
            {t.name}
          </option>
        ))}
      </SelectField>

      {tool ? (
        <>
          {capability && !capability.supported ? (
            <Notice tone="warn" title="This target reports the operation as unavailable">
              {capability.reason ?? "No reason reported."} You can still run it; the result will
              record what could not be collected.
            </Notice>
          ) : null}
          <Section title="Parameters">
            <SchemaForm
              key={tool.name}
              schema={tool.parameters}
              busy={run.isPending}
              onSubmit={(parameters) => {
                run.mutate(parameters);
              }}
            />
          </Section>
        </>
      ) : null}

      {run.isError ? <ErrorNotice title="The diagnostic was not run" error={run.error} /> : null}
      {run.data ? (
        <Section title="Result">
          <div className="rounded-md border border-line bg-panel p-3">
            <EvidenceViewer evidence={run.data} />
          </div>
        </Section>
      ) : null}
    </div>
  );
}
