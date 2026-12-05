import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { Link } from "react-router";
import { benchmarkRunsQuery } from "../api/queries";
import type { BenchmarkRunOut } from "../api/types";
import { PageHeader } from "../components/PageHeader";
import { Badge, MockTag, StatusBadge } from "../components/ui/Badge";
import { CodeBlock } from "../components/ui/CodeBlock";
import { EmptyState, ErrorNotice, Loading, Notice } from "../components/ui/Notice";
import { Panel } from "../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../components/ui/Table";
import { NA, formatMs, formatNumber, formatRate, formatSeconds, formatUtc, plural, prettyJson } from "../lib/format";
import { isRecord, readBoolean, readNumber, readString } from "../lib/read";
import { confidence, determination } from "../lib/status";

/** `plan: valid, conclude: repaired`, or n/a when no structured call was made. */
function structuredOutput(metrics: Record<string, unknown>): string {
  const value = metrics.structured_output;
  if (!isRecord(value)) return NA;
  const entries = Object.entries(value);
  if (entries.length === 0) return NA;
  return entries.map(([purpose, outcome]) => `${purpose}: ${String(outcome)}`).join(", ");
}

function RunRows({ run, expanded, onToggle }: { run: BenchmarkRunOut; expanded: boolean; onToggle: () => void }) {
  const m = run.metrics;
  const estimated = readBoolean(m, "token_counts_estimated") === true;
  const detailsId = `benchmark-${run.id}`;
  const tokens = (key: string) => {
    const value = readNumber(m, key);
    return value === null ? NA : `${formatNumber(value)}${estimated ? " (est.)" : ""}`;
  };
  const rate = readNumber(m, "tokens_per_second_mean");

  return (
    <Fragment>
      <Tr>
        <Td className="w-6 pr-0">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${expanded ? "Hide" : "Show"} full metrics and environment for run ${run.id}`}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          >
            {expanded ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
          </button>
        </Td>
        <Td className="whitespace-nowrap tabular-nums">{formatUtc(run.created_at)}</Td>
        <Td>
          <div>{run.kind}</div>
          {run.scenario ? <div className="text-muted">{run.scenario}</div> : null}
        </Td>
        <Td className="min-w-40">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono wrap-anywhere">{run.model ?? NA}</span>
            {run.is_mock ? <MockTag /> : null}
          </div>
        </Td>
        <Td>{run.provider ?? NA}</Td>
        <Td className="text-right font-mono whitespace-nowrap tabular-nums">{formatSeconds(readNumber(m, "duration_seconds"))}</Td>
        <Td className="text-right font-mono tabular-nums">{formatNumber(readNumber(m, "llm_calls"))}</Td>
        <Td className="text-right font-mono whitespace-nowrap tabular-nums">{tokens("prompt_tokens")}</Td>
        <Td className="text-right font-mono whitespace-nowrap tabular-nums">{tokens("completion_tokens")}</Td>
        <Td className="text-right font-mono whitespace-nowrap tabular-nums">{formatMs(readNumber(m, "time_to_first_token_ms_mean"))}</Td>
        <Td className="text-right font-mono whitespace-nowrap tabular-nums">{rate === null ? NA : formatNumber(rate)}</Td>
        <Td className="text-right font-mono tabular-nums">{formatRate(readNumber(m, "tool_call_success_rate"))}</Td>
        <Td className="font-mono">{structuredOutput(m)}</Td>
        <Td className="text-right font-mono tabular-nums">{formatRate(readNumber(m, "citation_validity_rate"))}</Td>
        <Td className="text-right font-mono tabular-nums">{formatRate(readNumber(m, "unsupported_claim_rate"))}</Td>
        <Td>
          <StatusBadge status={determination(readString(m, "determination"))} dot={false} />
        </Td>
        <Td>
          <StatusBadge status={confidence(readString(m, "confidence"))} dot={false} />
        </Td>
      </Tr>
      {expanded ? (
        <Tr id={detailsId} className="bg-app">
          <Td colSpan={17} className="px-4 py-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span>
                Run <span className="font-mono text-fg">{run.id}</span>
              </span>
              {run.investigation_id ? (
                <Link
                  to={`/investigations/${encodeURIComponent(run.investigation_id)}`}
                  className="text-accent-fg underline underline-offset-2"
                >
                  Open investigation {run.investigation_id}
                </Link>
              ) : null}
              {estimated ? <Badge tone="warn">Token counts estimated: the server did not report usage</Badge> : null}
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <CodeBlock code={prettyJson(run.metrics)} label="Metrics (JSON)" copyable maxHeight="max-h-96" />
              <CodeBlock code={prettyJson(run.environment)} label="Environment (JSON)" copyable maxHeight="max-h-96" />
            </div>
          </Td>
        </Tr>
      ) : null}
    </Fragment>
  );
}

export function BenchmarksPage() {
  const runs = useQuery(benchmarkRunsQuery);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <>
      <PageHeader
        title="Model Benchmarking"
        description="Measurements recorded from real runs on this machine. Nothing on this page is estimated, averaged across machines or taken from published figures."
      />
      <div className="flex flex-col gap-3 p-4">
        <Notice title="How to read this table">
          <ul className="list-disc pl-4">
            <li>Every row is one recorded run. Each investigation records one when it finishes.</li>
            <li>
              “n/a” means the value was not measured for that run (for example, no model was
              used, or the inference server did not report it). It never means zero.
            </li>
            <li>Rows tagged MOCK were produced by the test mock and say nothing about any model.</li>
            <li>The scenario benchmark suite, which replays fixed incidents against each model, is planned and not available yet.</li>
          </ul>
        </Notice>

        {runs.isPending ? <Loading label="Loading recorded runs" /> : null}
        {runs.isError ? (
          <ErrorNotice
            title={runs.data ? "Runs could not be refreshed; showing the last response" : "Recorded runs could not be loaded"}
            error={runs.error}
          />
        ) : null}
        {runs.data ? (
          <Panel title="Recorded runs" meta={`${plural(runs.data.length, "run")}, newest first`} flush>
            {runs.data.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  title="No runs recorded yet"
                  action={
                    <Link to="/investigations?new=1" className="text-accent-fg underline underline-offset-2">
                      Start an investigation
                    </Link>
                  }
                >
                  A run is recorded each time an investigation finishes. Run one to see its
                  measurements here.
                </EmptyState>
              </div>
            ) : (
              <Table caption="Recorded benchmark runs">
                <THead>
                  <tr>
                    <Th>
                      <span className="sr-only">Details</span>
                    </Th>
                    <Th>Created (UTC)</Th>
                    <Th>Kind</Th>
                    <Th>Model</Th>
                    <Th>Provider</Th>
                    <Th className="text-right">Duration</Th>
                    <Th className="text-right">LLM calls</Th>
                    <Th className="text-right">Prompt tok.</Th>
                    <Th className="text-right">Compl. tok.</Th>
                    <Th className="text-right" title="Mean time to first token">TTFT</Th>
                    <Th className="text-right" title="Mean tokens per second">Tok/s</Th>
                    <Th className="text-right" title="Tool calls that succeeded / tool calls the model requested">Tool success</Th>
                    <Th title="Validity of each structured output: valid, repaired or invalid">Structured output</Th>
                    <Th className="text-right" title="Citations that resolve to stored evidence">Citation validity</Th>
                    <Th className="text-right" title="Material claims not supported by their citations">Unsupported claims</Th>
                    <Th>Determination</Th>
                    <Th title="Evidence sufficiency, not a probability">Evidence sufficiency</Th>
                  </tr>
                </THead>
                <tbody>
                  {runs.data.map((run) => (
                    <RunRows
                      key={run.id}
                      run={run}
                      expanded={expanded.has(run.id)}
                      onToggle={() => {
                        toggle(run.id);
                      }}
                    />
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
        ) : null}
      </div>
    </>
  );
}
