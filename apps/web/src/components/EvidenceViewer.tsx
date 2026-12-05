import { useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import type { EvidenceOut } from "../api/types";
import { cx } from "../lib/cx";
import { evidenceColumns } from "../lib/evidence";
import { NA, formatMs, formatUtc, formatValue, humanizeKey, plural, prettyJson } from "../lib/format";
import { readString } from "../lib/read";
import { formatParameters } from "../lib/timeline";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { CodeBlock } from "./ui/CodeBlock";
import { KeyValueList } from "./ui/KeyValue";
import { Notice } from "./ui/Notice";
import { Section } from "./ui/Panel";
import { Table, Td, Th, THead, Tr } from "./ui/Table";

function Cell({ row, column }: { row: Record<string, unknown>; column: string }) {
  if (!Object.prototype.hasOwnProperty.call(row, column)) {
    return <span className="sr-only">no value</span>;
  }
  const value = row[column];
  if (value === null) return <span className="text-faint italic">null</span>;
  return <>{formatValue(value)}</>;
}

function EvidenceRows({ evidence }: { evidence: EvidenceOut }) {
  const [view, setView] = useState<"table" | "json">("table");
  const rows = evidence.data;
  const columns = evidenceColumns(rows);

  return (
    <Section
      title="Row data"
      meta={
        <span className="font-normal tracking-normal text-muted normal-case">
          {rows.length === evidence.row_count
            ? plural(evidence.row_count, "row")
            : `${rows.length} of ${plural(evidence.row_count, "row")} stored`}
        </span>
      }
    >
      <div className="mb-1.5 flex items-center gap-1" role="group" aria-label="Row data view">
        <Button
          size="sm"
          variant={view === "table" ? "secondary" : "ghost"}
          aria-pressed={view === "table"}
          onClick={() => {
            setView("table");
          }}
        >
          Table
        </Button>
        <Button
          size="sm"
          variant={view === "json" ? "secondary" : "ghost"}
          aria-pressed={view === "json"}
          onClick={() => {
            setView("json");
          }}
        >
          Raw JSON
        </Button>
      </div>

      {view === "json" ? (
        <CodeBlock code={prettyJson(rows)} label="Raw evidence rows (JSON)" maxHeight="max-h-96" />
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-line bg-app px-2 py-2 text-xs text-muted">
          {evidence.error
            ? "No rows: the diagnostic did not complete."
            : "The diagnostic returned no rows."}
        </p>
      ) : (
        <Table
          caption={`Rows returned by ${evidence.tool_name}`}
          maxHeight="max-h-96"
          className="rounded-md border border-line bg-app"
        >
          <THead>
            <tr>
              {columns.map((column) => (
                <Th key={column} className="font-mono tracking-normal normal-case">
                  {column}
                </Th>
              ))}
            </tr>
          </THead>
          <tbody>
            {rows.map((row, index) => (
              // Rows have no identity of their own; they are an ordered, immutable snapshot.
              <Tr key={index}>
                {columns.map((column) => (
                  <Td key={column} className="max-w-md min-w-16 font-mono whitespace-pre-wrap wrap-anywhere">
                    <Cell row={row} column={column} />
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Section>
  );
}

interface EvidenceViewerProps {
  evidence: EvidenceOut;
  className?: string;
}

/**
 * One evidence record exactly as stored: what was run, when, with which sanitized
 * parameters, what came back, and whether the stored content still matches its hash.
 */
export function EvidenceViewer({ evidence, className }: EvidenceViewerProps) {
  const parameters = formatParameters(evidence.parameters);
  const errorType = readString(evidence.error, "type");
  const errorText = readString(evidence.error, "message");

  return (
    <article aria-label={`Evidence ${evidence.evidence_id}`} className={cx("flex min-w-0 flex-col gap-3", className)}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-mono text-[13px] font-semibold text-fg">{evidence.evidence_id}</h3>
        <span className="font-mono text-xs text-muted">{evidence.tool_name}</span>
        {evidence.integrity_ok ? (
          <Badge tone="ok" title="The stored content matches its SHA-256 content hash">
            <ShieldCheck aria-hidden="true" size={11} />
            Integrity verified
          </Badge>
        ) : (
          <Badge tone="crit">
            <ShieldAlert aria-hidden="true" size={11} />
            Integrity check failed
          </Badge>
        )}
        {evidence.truncated ? (
          <Badge tone="warn" title="The diagnostic returned more rows than were stored">
            Truncated
          </Badge>
        ) : null}
      </header>

      {!evidence.integrity_ok ? (
        <Notice tone="crit" role="alert" title="Integrity check failed">
          The stored content of this record no longer matches its content hash. It may have been
          altered after collection. Do not rely on it.
        </Notice>
      ) : null}

      {evidence.error ? (
        <Notice tone="crit" role="alert" title="This diagnostic could not be collected">
          {errorType || errorText ? (
            <span className="font-mono">{[errorType, errorText].filter(Boolean).join(": ")}</span>
          ) : (
            <span className="font-mono">{formatValue(evidence.error)}</span>
          )}
        </Notice>
      ) : null}

      <KeyValueList
        items={[
          { label: "Tool", value: evidence.tool_name, mono: true },
          { label: "Query template", value: evidence.query_template_id ?? NA, mono: true },
          { label: "Collected at", value: formatUtc(evidence.collected_at) },
          { label: "Engine", value: evidence.engine },
          { label: "Target id", value: evidence.target_id, mono: true },
          { label: "Duration", value: formatMs(evidence.duration_ms) },
          { label: "Row count", value: String(evidence.row_count) },
          { label: "Truncated", value: evidence.truncated ? "Yes" : "No" },
          { label: "Sanitized parameters", value: parameters ?? "None", mono: parameters !== null },
          { label: "Content hash (SHA-256)", value: evidence.content_hash || NA, mono: true },
          {
            label: "Integrity",
            value: evidence.integrity_ok
              ? "Verified: stored content matches the hash"
              : "FAILED: stored content does not match the hash",
          },
        ]}
      />

      {evidence.limitations.length > 0 ? (
        <Section title="Limitations">
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg">
            {evidence.limitations.map((item, index) => (
              <li key={index} className="wrap-anywhere">
                {item}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Provenance">
        {Object.keys(evidence.provenance).length > 0 ? (
          <KeyValueList
            items={Object.entries(evidence.provenance).map(([key, value]) => ({
              label: humanizeKey(key),
              value: formatValue(value),
              mono: true,
            }))}
          />
        ) : (
          <p className="text-xs text-muted">No provenance recorded.</p>
        )}
      </Section>

      <EvidenceRows evidence={evidence} />
    </article>
  );
}

