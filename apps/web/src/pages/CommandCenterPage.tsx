import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, HeartPulse, Microscope, RefreshCw } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../api/client";
import { keys, overviewQuery } from "../api/queries";
import type { InvestigationSummary, OverviewOut, OverviewTarget, RuntimeOut } from "../api/types";
import { EvidenceChips } from "../components/EvidenceChip";
import { EvidenceDrawer } from "../components/EvidenceDrawer";
import { PageHeader } from "../components/PageHeader";
import { Badge, MockTag, StatusBadge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { buttonClass } from "../components/ui/buttonClass";
import { KeyValueList, ObjectKeyValues } from "../components/ui/KeyValue";
import { EmptyState, ErrorNotice, Loading, Notice } from "../components/ui/Notice";
import { Panel } from "../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../components/ui/Table";
import { cx } from "../lib/cx";
import { NOT_REPORTED, formatMetric, formatUtc, plural } from "../lib/format";
import { hasKey, readString, readStringList } from "../lib/read";
import { summarizeRuntime } from "../lib/runtime";
import {
  confidence,
  connectionStatus,
  determination,
  healthStatus,
  investigationStatus,
  severity,
  type Tone,
} from "../lib/status";

const TONE_TEXT: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  crit: "text-crit",
  info: "text-info",
  neutral: "text-fg",
  accent: "text-accent-fg",
};

function investigateLink(targetId: string): string {
  return `/investigations?new=1&target=${encodeURIComponent(targetId)}`;
}

// --- summary strip ---------------------------------------------------------------------------

function Stat({ label, value, note, tone = "neutral" }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0 border-b border-line bg-panel px-3 py-2 last:border-b-0 sm:border-r sm:border-b-0 sm:last:border-r-0">
      <dt className="text-[11px] font-semibold tracking-wide text-faint uppercase">{label}</dt>
      <dd className={cx("mt-0.5 truncate text-lg leading-6 font-semibold tabular-nums", TONE_TEXT[tone])}>
        {value}
      </dd>
      {note ? <dd className="truncate text-xs text-muted">{note}</dd> : null}
    </div>
  );
}

function SummaryStrip({ overview }: { overview: OverviewOut }) {
  const connected = overview.targets.filter((t) => t.target.last_status === "connected").length;
  const withSnapshot = overview.targets.filter((t) => t.health !== null).length;
  const runtime = summarizeRuntime(overview.runtime);
  const blocked = overview.blocked_sessions_total;

  return (
    <dl className="grid grid-cols-1 overflow-hidden rounded-md border border-line sm:grid-cols-5">
      <Stat
        label="Database instances"
        value={overview.targets.length}
        note={`${connected} connected, ${withSnapshot} with a health snapshot`}
      />
      <Stat
        label="Blocked sessions"
        value={blocked ?? NOT_REPORTED}
        tone={blocked !== null && blocked > 0 ? "crit" : "neutral"}
        note={
          blocked === null
            ? "No health snapshot reports it yet"
            : "Total across latest health snapshots"
        }
      />
      <Stat
        label="Critical findings"
        value={overview.critical_findings.length}
        tone={overview.critical_findings.length > 0 ? "crit" : "neutral"}
        note="High and critical, deterministic rules"
      />
      <Stat
        label="Active investigations"
        value={overview.active_investigations.length}
        tone={overview.active_investigations.length > 0 ? "info" : "neutral"}
        note="Created or running"
      />
      <Stat
        label="AI runtime"
        value={<span className="text-sm">{runtime.state}</span>}
        tone={runtime.tone}
        note={runtime.detail}
      />
    </dl>
  );
}

// --- database instances ------------------------------------------------------------------------

/** A health metric cell: the reported value, or "Not reported" when the key is absent. */
function metricText(metrics: Record<string, unknown> | undefined, key: string): string {
  if (!metrics || !hasKey(metrics, key)) return NOT_REPORTED;
  return formatMetric(key, metrics[key], NOT_REPORTED);
}

function connectionsText(metrics: Record<string, unknown> | undefined): string {
  if (!metrics) return NOT_REPORTED;
  const hasClient = hasKey(metrics, "client_connections");
  const hasMax = hasKey(metrics, "max_connections");
  if (!hasClient && !hasMax) return NOT_REPORTED;
  return `${metricText(metrics, "client_connections")} / ${metricText(metrics, "max_connections")}`;
}

function TargetRows({
  item,
  expanded,
  onToggle,
  onCollect,
  collecting,
  collectError,
}: {
  item: OverviewTarget;
  expanded: boolean;
  onToggle: () => void;
  onCollect: () => void;
  collecting: boolean;
  collectError: string | null;
}) {
  const { target, health } = item;
  const metrics = health?.metrics;
  const snapshotError = readString(metrics, "error");
  const detailsId = `target-metrics-${target.id}`;

  return (
    <Fragment>
      <Tr>
        <Td className="w-6 pr-0">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${expanded ? "Hide" : "Show"} all health metrics for ${target.name}`}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          >
            {expanded ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
          </button>
        </Td>
        <Td className="min-w-52">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-medium text-fg">{target.name}</span>
            {target.is_demo ? <Badge>Demo</Badge> : null}
          </div>
          <div className="font-mono text-[11px] wrap-anywhere text-muted">
            {target.engine} {target.engine_version ?? ""} · {target.host}:{target.port}/{target.database}
          </div>
        </Td>
        <Td>
          <StatusBadge status={connectionStatus(target.last_status)} />
          {target.last_error ? (
            <div className="mt-0.5 max-w-64 wrap-anywhere text-crit">{target.last_error}</div>
          ) : null}
        </Td>
        <Td>
          <StatusBadge status={healthStatus(health?.status)} />
          <div className="mt-0.5 whitespace-nowrap text-muted">
            {health ? formatUtc(health.collected_at) : "Collect a snapshot to see health"}
          </div>
          {snapshotError ? <div className="mt-0.5 max-w-64 wrap-anywhere text-crit">{snapshotError}</div> : null}
        </Td>
        <Td className="font-mono whitespace-nowrap tabular-nums">{connectionsText(metrics)}</Td>
        <Td className="font-mono whitespace-nowrap tabular-nums">{metricText(metrics, "blocked_sessions")}</Td>
        <Td className="font-mono whitespace-nowrap tabular-nums">
          {metricText(metrics, "longest_transaction_seconds")}
        </Td>
        <Td>
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button
              size="sm"
              busy={collecting}
              onClick={onCollect}
              icon={<HeartPulse aria-hidden="true" size={12} />}
              aria-label={`Collect health snapshot for ${target.name}`}
            >
              {collecting ? "Collecting" : "Collect health snapshot"}
            </Button>
            <Link
              to={investigateLink(target.id)}
              className={buttonClass("secondary", "sm")}
              aria-label={`Investigate ${target.name}`}
            >
              <Microscope aria-hidden="true" size={12} />
              Investigate
            </Link>
          </div>
          {collectError ? (
            <p role="alert" className="mt-1 max-w-72 text-right wrap-anywhere text-crit">
              {collectError}
            </p>
          ) : null}
        </Td>
      </Tr>
      {expanded ? (
        <Tr id={detailsId} className="bg-app">
          <Td colSpan={8} className="px-4 py-3">
            {health ? (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-muted">
                  Health snapshot <span className="font-mono text-fg">{health.id}</span> collected{" "}
                  {formatUtc(health.collected_at)}. Values are shown exactly as the diagnostic
                  reported them.
                </p>
                <ObjectKeyValues value={health.metrics} columns={3} missing={NOT_REPORTED} />
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  Evidence: <EvidenceChips ids={health.evidence_ids} emptyLabel="none recorded" />
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted">
                No health snapshot has been collected for this database. Use “Collect health
                snapshot” to run the deterministic health check.
              </p>
            )}
          </Td>
        </Tr>
      ) : null}
    </Fragment>
  );
}

function DatabaseInstances({ overview }: { overview: OverviewOut }) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const collect = useMutation({
    mutationFn: (targetId: string) => api.collectHealth(targetId),
    onMutate: (targetId) => {
      setErrors((current) =>
        Object.fromEntries(Object.entries(current).filter(([id]) => id !== targetId)),
      );
    },
    onError: (error, targetId) => {
      setErrors((current) => ({ ...current, [targetId]: errorMessage(error) }));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.overview }),
  });

  function toggle(targetId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(targetId)) next.delete(targetId);
      else next.add(targetId);
      return next;
    });
  }

  return (
    <Panel title="Database instances" meta={plural(overview.targets.length, "target")} flush>
      {overview.targets.length === 0 ? (
        <div className="p-3">
          <EmptyState
            title="No databases are connected yet"
            action={
              <Link to="/fleet" className={buttonClass("primary")}>
                Go to Database Fleet
              </Link>
            }
          >
            Register a database target in Database Fleet. LemonDBA connects read-only and only
            through approved diagnostic tools.
          </EmptyState>
        </div>
      ) : (
        <Table caption="Connected database instances and their latest health snapshot">
          <THead>
            <tr>
              <Th>
                <span className="sr-only">Details</span>
              </Th>
              <Th>Database</Th>
              <Th>Connection</Th>
              <Th>Health</Th>
              <Th title="client_connections / max_connections">Connections</Th>
              <Th title="blocked_sessions">Blocked</Th>
              <Th title="longest_transaction_seconds">Longest txn</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </THead>
          <tbody>
            {overview.targets.map((item) => (
              <TargetRows
                key={item.target.id}
                item={item}
                expanded={expanded.has(item.target.id)}
                onToggle={() => {
                  toggle(item.target.id);
                }}
                onCollect={() => {
                  collect.mutate(item.target.id);
                }}
                collecting={collect.isPending && collect.variables === item.target.id}
                collectError={errors[item.target.id] ?? null}
              />
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

// --- critical findings -----------------------------------------------------------------------

function CriticalFindings({ overview, onEvidence }: { overview: OverviewOut; onEvidence: (id: string) => void }) {
  const findings = overview.critical_findings;
  return (
    <Panel title="Critical findings" meta="Deterministic rules, latest health snapshot per database">
      {findings.length === 0 ? (
        <EmptyState title="No high or critical findings">
          {overview.targets.some((t) => t.health !== null)
            ? "The latest health snapshots did not trigger a high or critical rule."
            : "No health snapshot has been collected yet. Collect one from the database list above."}
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-2">
          {findings.map((finding, index) => {
            const title = readString(finding, "title");
            const detail = readString(finding, "detail");
            const ruleId = readString(finding, "rule_id");
            const targetId = readString(finding, "target_id");
            const targetName = readString(finding, "target_name");
            const collectedAt = readString(finding, "collected_at");
            return (
              <li key={`${targetId ?? "target"}-${ruleId ?? "rule"}-${index}`} className="rounded-md border border-line bg-app p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={severity(readString(finding, "severity"))} />
                  <Badge title="Produced by a fixed rule; no model involved">Deterministic rule</Badge>
                  <span className="text-[13px] font-medium wrap-anywhere text-fg">{title ?? NOT_REPORTED}</span>
                </div>
                {detail ? <p className="mt-1 text-xs wrap-anywhere text-fg">{detail}</p> : null}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>
                    Database: <span className="text-fg">{targetName ?? NOT_REPORTED}</span>
                  </span>
                  {ruleId ? (
                    <span>
                      Rule: <span className="font-mono text-fg">{ruleId}</span>
                    </span>
                  ) : null}
                  {collectedAt ? <span>Collected {formatUtc(collectedAt)}</span> : null}
                  <span className="inline-flex items-center gap-1">
                    Evidence:{" "}
                    <EvidenceChips ids={readStringList(finding, "evidence_ids")} onSelect={onEvidence} />
                  </span>
                  {targetId ? (
                    <Link to={investigateLink(targetId)} className="text-accent-fg underline underline-offset-2">
                      Investigate
                    </Link>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// --- investigations --------------------------------------------------------------------------

function InvestigationList({ items, showOutcome }: { items: InvestigationSummary[]; showOutcome: boolean }) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => (
        <li key={item.id} className="border-b border-line py-2 first:pt-0 last:border-b-0 last:pb-0">
          <Link
            to={`/investigations/${encodeURIComponent(item.id)}`}
            className="block text-[13px] font-medium wrap-anywhere text-fg underline-offset-2 hover:underline"
          >
            {item.question}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={investigationStatus(item.status)} />
            {showOutcome ? (
              <>
                <StatusBadge status={determination(item.determination)} dot={false} />
                <Badge tone={confidence(item.confidence).tone} title="Evidence sufficiency, not a probability">
                  Evidence: {confidence(item.confidence).label}
                </Badge>
              </>
            ) : (
              <Badge>Phase: {item.phase}</Badge>
            )}
            {item.inference_is_mock ? <MockTag /> : null}
          </div>
          <p className="mt-1 text-xs text-muted">
            {item.target_name ?? NOT_REPORTED} · {formatUtc(showOutcome ? item.completed_at : item.created_at)}
          </p>
        </li>
      ))}
    </ul>
  );
}

// --- runtime -----------------------------------------------------------------------------------

function RuntimePanel({ runtime }: { runtime: RuntimeOut }) {
  const summary = summarizeRuntime(runtime);
  return (
    <Panel
      title="Local AI runtime"
      meta={runtime.is_mock ? <MockTag /> : undefined}
      actions={
        <Link to="/runtime" className={buttonClass("ghost", "sm")}>
          Open AI Runtime
        </Link>
      }
    >
      <KeyValueList
        items={[
          {
            label: `Connectivity (${runtime.provider})`,
            value: (
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge tone={runtime.reachable ? "ok" : "crit"} dot>
                  {runtime.reachable ? "Reachable" : "Unreachable"}
                </Badge>
                {runtime.error ? <span className="text-crit">{runtime.error}</span> : null}
              </span>
            ),
          },
          { label: "Endpoint", value: runtime.endpoint, mono: true },
          {
            label: "Active AI model",
            value: runtime.active_model ?? "None usable",
            mono: runtime.active_model !== null,
          },
          {
            label: "Endpoint local",
            value: (
              <div>
                <Badge tone={runtime.endpoint_local.verified_local ? "ok" : "crit"} dot>
                  {runtime.endpoint_local.verified_local ? "Verified local" : "Not verified local"}
                </Badge>
                {runtime.endpoint_local.reasons.length > 0 ? (
                  <ul className="mt-1 list-disc pl-4 text-muted">
                    {runtime.endpoint_local.reasons.map((reason, index) => (
                      <li key={index}>{reason}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ),
          },
          { label: "Model local execution", value: runtime.active_model_detail ?? NOT_REPORTED },
          {
            label: "Strict local mode",
            value: runtime.strict_local
              ? "On: cloud-routed models are refused"
              : "Off: cloud-routed models are allowed",
          },
        ]}
      />
      {!runtime.active_model ? (
        <Notice tone={summary.tone === "crit" ? "crit" : "warn"} title="No model is usable for investigations" className="mt-3">
          <p>{runtime.unavailable_reason ?? NOT_REPORTED}</p>
          {runtime.unavailable_code ? (
            <p className="mt-0.5 font-mono text-[11px]">{runtime.unavailable_code}</p>
          ) : null}
          <p className="mt-1">Investigations still run and report deterministic findings only.</p>
        </Notice>
      ) : null}
    </Panel>
  );
}

// --- page --------------------------------------------------------------------------------------

export function CommandCenterPage() {
  const overview = useQuery(overviewQuery);
  const [evidenceId, setEvidenceId] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Command Center"
        description="Connected databases, deterministic health findings, investigations and the local AI runtime. Refreshes every 10 seconds."
        actions={
          <>
            {overview.data ? (
              <span className="text-xs text-muted">Generated {formatUtc(overview.data.generated_at)}</span>
            ) : null}
            <Button
              busy={overview.isFetching}
              onClick={() => void overview.refetch()}
              icon={<RefreshCw aria-hidden="true" size={12} />}
            >
              Refresh
            </Button>
          </>
        }
      />
      <div className="flex flex-col gap-3 p-4">
        {overview.isPending ? <Loading label="Loading overview" /> : null}
        {overview.isError ? (
          <ErrorNotice
            title={overview.data ? "The overview could not be refreshed; showing the last response" : "The overview could not be loaded"}
            error={overview.error}
          />
        ) : null}
        {overview.data ? (
          <>
            <SummaryStrip overview={overview.data} />
            <div className="grid grid-cols-1 items-start gap-3 2xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
              <div className="flex min-w-0 flex-col gap-3">
                <DatabaseInstances overview={overview.data} />
                <CriticalFindings overview={overview.data} onEvidence={setEvidenceId} />
              </div>
              <div className="flex min-w-0 flex-col gap-3">
                <RuntimePanel runtime={overview.data.runtime} />
                <Panel title="Active investigations" meta={String(overview.data.active_investigations.length)}>
                  {overview.data.active_investigations.length === 0 ? (
                    <EmptyState title="No investigation is running">
                      Start one with “Investigate” on a database, or from the Investigations page.
                    </EmptyState>
                  ) : (
                    <InvestigationList items={overview.data.active_investigations} showOutcome={false} />
                  )}
                </Panel>
                <Panel
                  title="Recent investigations"
                  actions={
                    <Link to="/investigations" className={buttonClass("ghost", "sm")}>
                      View all
                    </Link>
                  }
                >
                  {overview.data.recent_investigations.length === 0 ? (
                    <EmptyState title="No finished investigations yet">
                      Completed, failed, cancelled and interrupted investigations appear here.
                    </EmptyState>
                  ) : (
                    <InvestigationList items={overview.data.recent_investigations} showOutcome />
                  )}
                </Panel>
              </div>
            </div>
          </>
        ) : null}
      </div>
      <EvidenceDrawer
        evidenceId={evidenceId}
        onClose={() => {
          setEvidenceId(null);
        }}
      />
    </>
  );
}
