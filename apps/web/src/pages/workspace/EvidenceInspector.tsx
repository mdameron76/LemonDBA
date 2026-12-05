import type { RefObject } from "react";
import type { EvidenceOut } from "../../api/types";
import { EvidenceViewer } from "../../components/EvidenceViewer";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/Notice";
import { Panel } from "../../components/ui/Panel";
import { useEvidenceSelection } from "../../hooks/evidenceSelection";
import { cx } from "../../lib/cx";
import { formatUtcTime, plural } from "../../lib/format";

interface EvidenceInspectorProps {
  evidence: readonly EvidenceOut[];
  /** Whether more evidence may still arrive. */
  active: boolean;
  /** Focus target: selecting an evidence chip anywhere moves focus here. */
  focusRef: RefObject<HTMLElement | null>;
  className?: string;
}

/**
 * The raw, sanitized diagnostic data behind the assessment. Lists every evidence record of
 * the investigation and shows the selected one in full.
 */
export function EvidenceInspector({ evidence, active, focusRef, className }: EvidenceInspectorProps) {
  const selection = useEvidenceSelection();
  const selectedId = selection?.selectedId ?? null;
  const cited = selection?.citedIds ?? new Set<string>();
  const selected = evidence.find((record) => record.evidence_id === selectedId) ?? null;

  return (
    <Panel
      title="Evidence inspector"
      meta={`${plural(evidence.length, "record")} · sanitized diagnostic data as stored`}
      flush
      focusRef={focusRef}
      {...(className ? { className } : {})}
    >
      <div>
        {evidence.length === 0 ? (
          <div className="p-3">
            <EmptyState title="No evidence collected yet">
              {active
                ? "Evidence records appear here as diagnostics complete."
                : "This investigation did not store any evidence."}
            </EmptyState>
          </div>
        ) : (
          <>
            <ul aria-label="Evidence records" className="max-h-52 overflow-y-auto border-b border-line">
              {evidence.map((record) => {
                const isSelected = record.evidence_id === selectedId;
                const isCited = cited.has(record.evidence_id);
                return (
                  <li key={record.evidence_id} className="border-b border-line/60 last:border-b-0">
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => selection?.select(record.evidence_id)}
                      className={cx(
                        "flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 border-l-2 px-3 py-1.5 text-left text-xs hover:bg-hover",
                        isSelected ? "border-accent-fg bg-raised" : isCited ? "border-info bg-info-tint" : "border-transparent",
                      )}
                    >
                      <span className="font-mono text-fg">{record.evidence_id}</span>
                      <span className="font-mono text-muted">{record.tool_name}</span>
                      <span className="ml-auto flex items-center gap-1">
                        {isCited ? (
                          <Badge tone="info" title="Cited by the selected finding or claim">
                            Cited
                          </Badge>
                        ) : null}
                        {!record.integrity_ok ? <Badge tone="crit">Integrity failed</Badge> : null}
                        {record.error ? (
                          <Badge tone="crit">Not collected</Badge>
                        ) : (
                          <Badge>{plural(record.row_count, "row")}</Badge>
                        )}
                        <time dateTime={record.collected_at} className="font-mono text-[11px] text-faint tabular-nums">
                          {formatUtcTime(record.collected_at)}
                        </time>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="p-3">
              {selected ? (
                <EvidenceViewer key={selected.evidence_id} evidence={selected} />
              ) : (
                <EmptyState title="Select an evidence record">
                  Choose a record above, or select any evidence id next to a finding, root cause,
                  recommendation or timeline event to see the data it refers to.
                </EmptyState>
              )}
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
