import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, HeartPulse, PlugZap, Plus, Stethoscope, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../../api/client";
import { keys, targetsQuery } from "../../api/queries";
import type { HealthSnapshotOut, TargetOut } from "../../api/types";
import { EvidenceChips } from "../../components/EvidenceChip";
import { EvidenceDrawer } from "../../components/EvidenceDrawer";
import { PageHeader } from "../../components/PageHeader";
import { Badge, StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { EmptyState, ErrorNotice, Loading, Notice } from "../../components/ui/Notice";
import { Panel, Section } from "../../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../../components/ui/Table";
import { NA, NOT_REPORTED, formatUtc, plural } from "../../lib/format";
import { capabilityKind, connectionStatus, healthStatus } from "../../lib/status";
import { AddTargetDialog } from "./AddTargetDialog";
import { DiagnosticDrawer } from "./DiagnosticDrawer";

type RowResult =
  | { kind: "error"; action: string; message: string }
  | { kind: "tested"; target: TargetOut }
  | { kind: "health"; snapshot: HealthSnapshotOut };

function CapabilityMatrix({ target }: { target: TargetOut }) {
  const capabilities = target.capabilities ?? [];
  if (capabilities.length === 0) {
    return (
      <p className="text-xs text-muted">
        No capability matrix yet. It is built when the connection is tested successfully.
      </p>
    );
  }
  return (
    <Table caption={`Capability matrix for ${target.name}`} className="rounded-md border border-line bg-panel">
      <THead>
        <tr>
          <Th>Operation</Th>
          <Th>Supported</Th>
          <Th>Kind</Th>
          <Th>Reason</Th>
        </tr>
      </THead>
      <tbody>
        {capabilities.map((capability) => (
          <Tr key={capability.operation}>
            <Td className="font-mono">{capability.operation}</Td>
            <Td>
              <Badge tone={capability.supported ? "ok" : "neutral"} dot>
                {capability.supported ? "Supported" : "Not supported"}
              </Badge>
            </Td>
            <Td>{capability.kind ? <StatusBadge status={capabilityKind(capability.kind)} dot={false} /> : NA}</Td>
            <Td className="wrap-anywhere">{capability.reason ?? NA}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function RowResultNotice({ result, onEvidence }: { result: RowResult; onEvidence: (id: string) => void }) {
  if (result.kind === "error") {
    return (
      <Notice tone="crit" role="alert" title={`${result.action} failed`}>
        {result.message}
      </Notice>
    );
  }
  if (result.kind === "tested") {
    const ok = result.target.last_status === "connected";
    return (
      <Notice tone={ok ? "info" : "crit"} role="status" title={`Connection test result: ${connectionStatus(result.target.last_status).label}`}>
        {result.target.last_error ?? `Checked ${formatUtc(result.target.last_checked_at)}. The capability matrix was refreshed.`}
      </Notice>
    );
  }
  const { snapshot } = result;
  return (
    <Notice
      tone={snapshot.status === "healthy" ? "info" : snapshot.status === "warning" ? "warn" : "crit"}
      role="status"
      title={`Health snapshot collected: ${healthStatus(snapshot.status).label}`}
    >
      <p>
        {formatUtc(snapshot.collected_at)}. {plural(snapshot.rule_findings.length, "deterministic rule finding")}.
        See Command Center for the metrics.
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-1.5">
        Evidence: <EvidenceChips ids={snapshot.evidence_ids} onSelect={onEvidence} emptyLabel="none recorded" />
      </p>
    </Notice>
  );
}

export function FleetPage() {
  const queryClient = useQueryClient();
  const targets = useQuery(targetsQuery);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [addOpen, setAddOpen] = useState(false);
  const [diagnosticTargetId, setDiagnosticTargetId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TargetOut | null>(null);
  const [evidenceId, setEvidenceId] = useState<string | null>(null);

  function setResult(targetId: string, result: RowResult) {
    setResults((current) => ({ ...current, [targetId]: result }));
    setExpanded((current) => new Set(current).add(targetId));
  }

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.targets }),
      queryClient.invalidateQueries({ queryKey: keys.overview }),
    ]);

  const test = useMutation({
    mutationFn: (targetId: string) => api.testTarget(targetId),
    onSuccess: (target) => {
      setResult(target.id, { kind: "tested", target });
    },
    onError: (error, targetId) => {
      setResult(targetId, { kind: "error", action: "Connection test", message: errorMessage(error) });
    },
    onSettled: refresh,
  });

  const health = useMutation({
    mutationFn: (targetId: string) => api.collectHealth(targetId),
    onSuccess: (snapshot, targetId) => {
      setResult(targetId, { kind: "health", snapshot });
    },
    onError: (error, targetId) => {
      setResult(targetId, { kind: "error", action: "Health collection", message: errorMessage(error) });
    },
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (targetId: string) => api.deleteTarget(targetId),
    onSuccess: async () => {
      setDeleteTarget(null);
      await refresh();
    },
  });

  function toggle(targetId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(targetId)) next.delete(targetId);
      else next.add(targetId);
      return next;
    });
  }

  const diagnosticTarget = targets.data?.find((t) => t.id === diagnosticTargetId) ?? null;

  return (
    <>
      <PageHeader
        title="Database Fleet"
        description="Registered database targets, their connection state and what each one supports. Passwords are resolved on the API host from environment variables and are never shown, entered or stored here."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setAddOpen(true);
            }}
            icon={<Plus aria-hidden="true" size={13} />}
          >
            Add target
          </Button>
        }
      />
      <div className="p-4">
        {targets.isPending ? <Loading label="Loading database targets" /> : null}
        {targets.isError ? (
          <ErrorNotice
            className="mb-3"
            title={targets.data ? "Targets could not be refreshed; showing the last response" : "Targets could not be loaded"}
            error={targets.error}
          />
        ) : null}
        {targets.data ? (
          <Panel title="Targets" meta={plural(targets.data.length, "target")} flush>
            {targets.data.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  title="No database targets yet"
                  action={
                    <Button
                      variant="primary"
                      onClick={() => {
                        setAddOpen(true);
                      }}
                    >
                      Add target
                    </Button>
                  }
                >
                  Add a database to monitor. You will need its host, port, database name, a
                  read-only user, and the name of an environment variable on the API host that
                  holds that user’s password.
                </EmptyState>
              </div>
            ) : (
              <Table caption="Database targets">
                <THead>
                  <tr>
                    <Th>
                      <span className="sr-only">Details</span>
                    </Th>
                    <Th>Name</Th>
                    <Th>Engine</Th>
                    <Th>Address</Th>
                    <Th>Read-only</Th>
                    <Th>Secret</Th>
                    <Th>Last status</Th>
                    <Th className="text-right">Actions</Th>
                  </tr>
                </THead>
                <tbody>
                  {targets.data.map((target) => {
                    const isExpanded = expanded.has(target.id);
                    const result = results[target.id];
                    const detailsId = `target-details-${target.id}`;
                    const supported = (target.capabilities ?? []).filter((c) => c.supported).length;
                    return (
                      <Fragment key={target.id}>
                        <Tr>
                          <Td className="w-6 pr-0">
                            <button
                              type="button"
                              onClick={() => {
                                toggle(target.id);
                              }}
                              aria-expanded={isExpanded}
                              aria-controls={detailsId}
                              aria-label={`${isExpanded ? "Hide" : "Show"} capability matrix for ${target.name}`}
                              className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
                            >
                              {isExpanded ? (
                                <ChevronDown aria-hidden="true" size={14} />
                              ) : (
                                <ChevronRight aria-hidden="true" size={14} />
                              )}
                            </button>
                          </Td>
                          <Td className="min-w-40">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-medium text-fg">{target.name}</span>
                              {target.is_demo ? <Badge>Demo</Badge> : null}
                            </div>
                            <div className="font-mono text-[11px] text-faint">{target.id}</div>
                          </Td>
                          <Td>
                            <div>{target.engine}</div>
                            <div className="text-muted">
                              Version: {target.engine_version ?? NOT_REPORTED}
                            </div>
                          </Td>
                          <Td className="min-w-52 font-mono wrap-anywhere">
                            <div>
                              {target.host}:{target.port}/{target.database}
                            </div>
                            <div className="text-muted">
                              user {target.username} · sslmode {target.sslmode}
                            </div>
                          </Td>
                          <Td>
                            {target.read_only_enforced === null ? (
                              <Badge title="Known after a successful connection test">{NOT_REPORTED}</Badge>
                            ) : target.read_only_enforced ? (
                              <Badge tone="ok" dot>
                                Enforced
                              </Badge>
                            ) : (
                              <Badge tone="crit" dot>
                                Not enforced
                              </Badge>
                            )}
                          </Td>
                          <Td className="min-w-52">
                            <div className="font-mono wrap-anywhere">{target.secret_ref}</div>
                            {target.secret_available === undefined ? (
                              <Badge>{NOT_REPORTED}</Badge>
                            ) : target.secret_available ? (
                              <Badge tone="ok" dot>
                                Available on API host
                              </Badge>
                            ) : (
                              <Badge tone="crit" dot title="Set this environment variable on the API host">
                                Not set on API host
                              </Badge>
                            )}
                          </Td>
                          <Td>
                            <StatusBadge status={connectionStatus(target.last_status)} />
                            <div className="mt-0.5 whitespace-nowrap text-muted">
                              {target.last_checked_at ? `Checked ${formatUtc(target.last_checked_at)}` : "Never checked"}
                            </div>
                            {target.last_error ? (
                              <div className="mt-0.5 max-w-64 wrap-anywhere text-crit">{target.last_error}</div>
                            ) : null}
                          </Td>
                          <Td>
                            <div className="flex flex-wrap justify-end gap-1.5">
                              <Button
                                size="sm"
                                busy={test.isPending && test.variables === target.id}
                                onClick={() => {
                                  test.mutate(target.id);
                                }}
                                icon={<PlugZap aria-hidden="true" size={12} />}
                                aria-label={`Test connection to ${target.name}`}
                              >
                                Test connection
                              </Button>
                              <Button
                                size="sm"
                                busy={health.isPending && health.variables === target.id}
                                onClick={() => {
                                  health.mutate(target.id);
                                }}
                                icon={<HeartPulse aria-hidden="true" size={12} />}
                                aria-label={`Collect health for ${target.name}`}
                              >
                                Collect health
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => {
                                  setDiagnosticTargetId(target.id);
                                }}
                                icon={<Stethoscope aria-hidden="true" size={12} />}
                                aria-label={`Run diagnostic on ${target.name}`}
                              >
                                Run diagnostic
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => {
                                  remove.reset();
                                  setDeleteTarget(target);
                                }}
                                icon={<Trash2 aria-hidden="true" size={12} />}
                                aria-label={`Delete ${target.name}`}
                              >
                                Delete
                              </Button>
                            </div>
                          </Td>
                        </Tr>
                        {isExpanded ? (
                          <Tr id={detailsId} className="bg-app">
                            <Td colSpan={8} className="px-4 py-3">
                              <div className="flex flex-col gap-3">
                                {result ? <RowResultNotice result={result} onEvidence={setEvidenceId} /> : null}
                                <Section
                                  title="Capability matrix"
                                  meta={
                                    <span className="font-normal tracking-normal text-muted normal-case">
                                      {supported} of {plural((target.capabilities ?? []).length, "operation")} supported
                                    </span>
                                  }
                                >
                                  <CapabilityMatrix target={target} />
                                </Section>
                                <p className="text-xs text-muted">
                                  Added {formatUtc(target.created_at)}.{" "}
                                  <Link
                                    to={`/investigations?new=1&target=${encodeURIComponent(target.id)}`}
                                    className="text-accent-fg underline underline-offset-2"
                                  >
                                    Start an investigation on this database
                                  </Link>
                                </p>
                              </div>
                            </Td>
                          </Tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </Panel>
        ) : null}
      </div>

      <AddTargetDialog
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
        }}
      />
      <DiagnosticDrawer
        target={diagnosticTarget}
        onClose={() => {
          setDiagnosticTargetId(null);
        }}
      />
      <EvidenceDrawer
        evidenceId={evidenceId}
        onClose={() => {
          setEvidenceId(null);
        }}
      />
      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          setDeleteTarget(null);
        }}
        title={deleteTarget ? `Delete target ${deleteTarget.name}?` : "Delete target"}
        description="This removes the target from LemonDBA. Nothing is changed on the database itself."
        footer={
          <>
            <Button
              data-autofocus
              onClick={() => {
                setDeleteTarget(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              busy={remove.isPending}
              onClick={() => {
                if (deleteTarget) remove.mutate(deleteTarget.id);
              }}
            >
              {remove.isPending ? "Deleting" : "Delete target"}
            </Button>
          </>
        }
      >
        {deleteTarget ? (
          <p className="font-mono text-xs wrap-anywhere text-muted">
            {deleteTarget.engine} · {deleteTarget.host}:{deleteTarget.port}/{deleteTarget.database}
          </p>
        ) : null}
        <p className="mt-2 text-xs text-fg">
          A target that has investigations cannot be deleted, because their history refers to it.
        </p>
        {remove.isError ? (
          <ErrorNotice className="mt-3" title="The target was not deleted" error={remove.error} />
        ) : null}
      </Dialog>
    </>
  );
}
