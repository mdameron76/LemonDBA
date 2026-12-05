import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "../api/client";
import { keys, modelsQuery, runtimeQuery } from "../api/queries";
import type { LocalVerdictOut, ModelOut, RuntimeOut } from "../api/types";
import { PageHeader } from "../components/PageHeader";
import { Badge, MockTag } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { KeyValueList, ObjectKeyValues } from "../components/ui/KeyValue";
import { EmptyState, ErrorNotice, Loading, Notice } from "../components/ui/Notice";
import { Panel } from "../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../components/ui/Table";
import { NA, NOT_REPORTED, formatNumber, formatYesNo, plural } from "../lib/format";

const NOT_REPORTED_BY_SERVER = "Not reported by the inference server";
/** The role investigations resolve their model for. */
const INVESTIGATION_ROLE = "investigation";

function LocalVerdict({ verdict, subject }: { verdict: LocalVerdictOut; subject: string }) {
  return (
    <div>
      <Badge tone={verdict.verified_local ? "ok" : "crit"} dot>
        {verdict.verified_local ? `${subject} verified local` : `${subject} not verified local`}
      </Badge>
      {verdict.reasons.length > 0 ? (
        <ul className="mt-1 list-disc pl-4 text-xs text-muted">
          {verdict.reasons.map((reason, index) => (
            <li key={index} className="wrap-anywhere">
              {reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RuntimeStatus({ runtime }: { runtime: RuntimeOut }) {
  return (
    <Panel title="Inference server" meta={runtime.is_mock ? <MockTag /> : undefined}>
      <KeyValueList
        items={[
          { label: "Provider", value: runtime.provider },
          { label: "Endpoint", value: runtime.endpoint, mono: true },
          {
            label: "Reachability",
            value: (
              <div>
                <Badge tone={runtime.reachable ? "ok" : "crit"} dot>
                  {runtime.reachable ? "Reachable" : "Unreachable"}
                </Badge>
                {runtime.error ? <p className="mt-1 text-crit">{runtime.error}</p> : null}
              </div>
            ),
          },
          { label: "Server version", value: runtime.server_version ?? NOT_REPORTED, mono: runtime.server_version !== null },
          {
            label: "Strict local mode",
            value: (
              <div>
                <Badge tone={runtime.strict_local ? "ok" : "warn"} dot>
                  {runtime.strict_local ? "On" : "Off"}
                </Badge>
                <p className="mt-1 text-muted">
                  {runtime.strict_local
                    ? "Only models verified to run locally may be used. Cloud-routed models are refused."
                    : "Models that are not verified local may be used."}
                </p>
              </div>
            ),
          },
          {
            label: "Endpoint local verification",
            value: <LocalVerdict verdict={runtime.endpoint_local} subject="Endpoint" />,
          },
          {
            label: "Loaded models",
            value:
              runtime.loaded_models.length > 0 ? (
                <ul className="font-mono">
                  {runtime.loaded_models.map((model) => (
                    <li key={model} className="wrap-anywhere">
                      {model}
                    </li>
                  ))}
                </ul>
              ) : (
                "None loaded"
              ),
          },
          {
            label: "Configured cloud providers",
            value: (
              <div>
                {runtime.cloud_providers_configured.length > 0 ? (
                  <span className="flex flex-wrap gap-1">
                    {runtime.cloud_providers_configured.map((provider) => (
                      <Badge key={provider} tone="warn">
                        {provider}
                      </Badge>
                    ))}
                  </span>
                ) : (
                  "None configured on the inference server"
                )}
                <p className="mt-1 text-muted">
                  Strict local mode refuses any model that would be routed to a cloud provider.
                </p>
              </div>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function ActiveModel({ runtime }: { runtime: RuntimeOut }) {
  const selections = Object.entries(runtime.selections);
  return (
    <Panel title="Model for investigations">
      {runtime.active_model ? (
        <KeyValueList
          items={[
            { label: "Active model", value: runtime.active_model, mono: true },
            { label: "Local execution", value: runtime.active_model_detail ?? NOT_REPORTED },
            { label: "Tool-calling check", value: runtime.tool_calling_check ?? NOT_REPORTED },
            {
              label: "Context window",
              value:
                runtime.context_window !== null
                  ? `${formatNumber(runtime.context_window)} tokens`
                  : NOT_REPORTED,
            },
            { label: "Context window source", value: runtime.context_window_source ?? NOT_REPORTED },
          ]}
        />
      ) : (
        <Notice tone={runtime.reachable ? "warn" : "crit"} title="No model is usable for investigations">
          <p>{runtime.unavailable_reason ?? NOT_REPORTED}</p>
          {runtime.unavailable_code ? (
            <p className="mt-0.5 font-mono text-[11px]">Code: {runtime.unavailable_code}</p>
          ) : null}
          <p className="mt-1">
            Investigations still run. They report deterministic rule findings only.
          </p>
        </Notice>
      )}

      <h3 className="mt-3 mb-1.5 text-[11px] font-semibold tracking-wide text-faint uppercase">
        Selected model per role
      </h3>
      {selections.length === 0 ? (
        <p className="text-xs text-muted">The API reported no roles.</p>
      ) : (
        <KeyValueList
          items={selections.map(([role, modelId]) => ({
            label: role,
            value: modelId ?? "Automatic (no explicit selection)",
            mono: modelId !== null,
          }))}
        />
      )}
    </Panel>
  );
}

function ModelsPanel({ runtime }: { runtime: RuntimeOut | undefined }) {
  const queryClient = useQueryClient();
  const models = useQuery(modelsQuery);
  const selectedId = runtime?.selections[INVESTIGATION_ROLE] ?? null;

  const select = useMutation({
    mutationFn: (modelId: string | null) =>
      api.selectModel({ role: INVESTIGATION_ROLE, model_id: modelId }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.runtime }),
        queryClient.invalidateQueries({ queryKey: keys.models }),
        queryClient.invalidateQueries({ queryKey: keys.overview }),
      ]),
  });

  return (
    <Panel
      title="Models"
      meta={models.data ? `${plural(models.data.length, "model")} discovered on the inference server` : undefined}
      actions={
        <>
          <Button
            size="sm"
            disabled={selectedId === null}
            busy={select.isPending && select.variables === null}
            onClick={() => {
              select.mutate(null);
            }}
            title={selectedId === null ? "No explicit selection to clear" : undefined}
          >
            Clear selection (automatic)
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={models.isFetching}
            onClick={() => void models.refetch()}
            icon={<RefreshCw aria-hidden="true" size={12} />}
          >
            Rediscover
          </Button>
        </>
      }
      flush
    >
      <div className="flex flex-col gap-2 p-3 pb-2 text-xs text-muted">
        <p>
          Investigation model:{" "}
          {selectedId ? (
            <span className="font-mono text-fg">{selectedId}</span>
          ) : (
            <span className="text-fg">Automatic. The API picks a verified local, tool-calling model.</span>
          )}
        </p>
        {select.isError ? (
          <ErrorNotice
            title={
              select.variables === null
                ? "The selection could not be cleared"
                : `Model ${select.variables} was not selected`
            }
            error={select.error}
          />
        ) : null}
        {models.isError ? (
          <ErrorNotice
            title={models.data ? "Models could not be refreshed; showing the last response" : "Models could not be loaded"}
            error={models.error}
          />
        ) : null}
      </div>
      {models.isPending ? (
        <div className="px-3 pb-3">
          <Loading label="Discovering models" />
        </div>
      ) : null}
      {models.data && models.data.length === 0 ? (
        <div className="px-3 pb-3">
          <EmptyState title="The inference server reported no models">
            Check that the server is running and has at least one model downloaded, then use
            Rediscover.
          </EmptyState>
        </div>
      ) : null}
      {models.data && models.data.length > 0 ? (
        <Table caption="Models discovered on the inference server">
          <THead>
            <tr>
              <Th>Model id</Th>
              <Th>Recipe</Th>
              <Th>Labels</Th>
              <Th className="text-right">Size</Th>
              <Th className="text-right">Context window</Th>
              <Th>Downloaded</Th>
              <Th>Loaded</Th>
              <Th title="Whether the server labels the model as supporting tool calls">Tool-calling label</Th>
              <Th>Local verification</Th>
              <Th>Usable</Th>
              <Th className="text-right">Investigation role</Th>
            </tr>
          </THead>
          <tbody>
            {models.data.map((model: ModelOut) => {
              const isSelected = model.id === selectedId;
              const isActive = runtime?.active_model === model.id;
              return (
                <Tr key={model.id}>
                  <Td className="min-w-48">
                    <div className="font-mono wrap-anywhere text-fg">{model.id}</div>
                    {model.checkpoint ? <div className="font-mono text-[11px] wrap-anywhere text-faint">{model.checkpoint}</div> : null}
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {isActive ? <Badge tone="accent">Active for investigations</Badge> : null}
                      {isSelected ? <Badge tone="info">Selected</Badge> : null}
                    </div>
                  </Td>
                  <Td className="font-mono">{model.recipe ?? NA}</Td>
                  <Td>
                    {model.labels.length > 0 ? (
                      <span className="flex flex-wrap gap-1">
                        {model.labels.map((label) => (
                          <Badge key={label}>{label}</Badge>
                        ))}
                      </span>
                    ) : (
                      NA
                    )}
                  </Td>
                  <Td className="text-right font-mono whitespace-nowrap tabular-nums">
                    {model.size_gb !== null ? `${formatNumber(model.size_gb)} GB` : NA}
                  </Td>
                  <Td className="text-right font-mono whitespace-nowrap tabular-nums">
                    {model.context_window !== null ? formatNumber(model.context_window) : NA}
                  </Td>
                  <Td>{formatYesNo(model.downloaded)}</Td>
                  <Td>{formatYesNo(model.loaded)}</Td>
                  <Td>{formatYesNo(model.tool_calling_label)}</Td>
                  <Td className="max-w-sm">
                    <LocalVerdict verdict={model.local} subject="Model" />
                  </Td>
                  <Td>
                    <Badge tone={model.usable ? "ok" : "crit"} dot title={model.usable ? undefined : "Strict local mode would refuse this model"}>
                      {model.usable ? "Usable" : "Refused"}
                    </Badge>
                  </Td>
                  <Td className="text-right">
                    <Button
                      size="sm"
                      variant={isSelected ? "ghost" : "secondary"}
                      disabled={isSelected}
                      busy={select.isPending && select.variables === model.id}
                      onClick={() => {
                        select.mutate(model.id);
                      }}
                      aria-label={isSelected ? `${model.id} is selected for investigations` : `Use ${model.id} for investigations`}
                    >
                      {isSelected ? "Selected" : "Use for investigations"}
                    </Button>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}
    </Panel>
  );
}

export function RuntimePage() {
  const runtime = useQuery(runtimeQuery);
  const data = runtime.data;

  return (
    <>
      <PageHeader
        title="AI Runtime"
        description="The local inference server LemonDBA uses, what it reports about itself, and which model investigations will use."
        actions={
          <Button
            busy={runtime.isFetching}
            onClick={() => void runtime.refetch()}
            icon={<RefreshCw aria-hidden="true" size={12} />}
          >
            Refresh
          </Button>
        }
      />
      <div className="flex flex-col gap-3 p-4">
        {runtime.isPending ? <Loading label="Loading runtime status" /> : null}
        {runtime.isError ? (
          <ErrorNotice
            title={data ? "Runtime status could not be refreshed; showing the last response" : "Runtime status could not be loaded"}
            error={runtime.error}
          />
        ) : null}
        {data ? (
          <>
            <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
              <RuntimeStatus runtime={data} />
              <div className="flex min-w-0 flex-col gap-3">
                <ActiveModel runtime={data} />
                <Panel title="Request limits" meta="Configured on the LemonDBA API">
                  <ObjectKeyValues value={data.limits} />
                </Panel>
              </div>
            </div>
            <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-3">
              <Panel title="Last inference metrics" meta="Most recent model call">
                {data.last_inference_metrics ? (
                  <ObjectKeyValues value={data.last_inference_metrics} />
                ) : (
                  <p className="text-xs text-muted">
                    No model call has been made since the API started.
                  </p>
                )}
              </Panel>
              <Panel title="Hardware" meta="As reported by the inference server">
                {data.hardware ? (
                  <ObjectKeyValues value={data.hardware} missing={NOT_REPORTED} />
                ) : (
                  <p className="text-xs text-muted">{NOT_REPORTED_BY_SERVER}</p>
                )}
              </Panel>
              <Panel title="Backends" meta="As reported by the inference server">
                {data.backends ? (
                  <ObjectKeyValues value={data.backends} missing={NOT_REPORTED} />
                ) : (
                  <p className="text-xs text-muted">{NOT_REPORTED_BY_SERVER}</p>
                )}
              </Panel>
            </div>
          </>
        ) : null}
        <ModelsPanel runtime={data} />
      </div>
    </>
  );
}
