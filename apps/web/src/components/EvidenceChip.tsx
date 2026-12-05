import { FileSearch } from "lucide-react";
import { cx } from "../lib/cx";
import { useEvidenceSelection } from "../hooks/evidenceSelection";

const BASE =
  "inline-flex h-5 max-w-full items-center gap-1 rounded-sm border px-1.5 font-mono text-[11px] leading-none";

interface EvidenceChipProps {
  evidenceId: string;
  /** Overrides the page-level selection handler (used where there is no inspector). */
  onSelect?: (evidenceId: string) => void;
}

/**
 * An evidence id. Inside an evidence-selection context (or with `onSelect`) it is a button
 * that opens the record; a cited id that does not exist on the page is flagged instead.
 */
export function EvidenceChip({ evidenceId, onSelect }: EvidenceChipProps) {
  const selection = useEvidenceSelection();
  const handler = onSelect ?? selection?.select;

  if (selection && !onSelect && !selection.knownIds.has(evidenceId)) {
    return (
      <span
        className={cx(BASE, "border-crit/50 bg-crit-tint text-crit")}
        title="This id does not match any evidence record in this investigation"
      >
        <span className="truncate">{evidenceId}</span>
        <span className="font-sans">not found</span>
      </span>
    );
  }

  if (!handler) {
    return (
      <span className={cx(BASE, "border-line bg-raised text-muted")}>
        <span className="truncate">{evidenceId}</span>
      </span>
    );
  }

  const selected = selection?.selectedId === evidenceId;
  return (
    <button
      type="button"
      onClick={() => {
        handler(evidenceId);
      }}
      aria-label={`Show evidence ${evidenceId}`}
      aria-pressed={selection ? selected : undefined}
      className={cx(
        BASE,
        selected
          ? "border-accent-fg bg-accent-tint text-fg"
          : "border-line-input/60 bg-raised text-fg hover:border-accent-fg",
      )}
    >
      <FileSearch aria-hidden="true" size={11} className="shrink-0 text-accent-fg" />
      <span className="truncate">{evidenceId}</span>
    </button>
  );
}

export function EvidenceChips({
  ids,
  onSelect,
  emptyLabel = "No evidence cited",
}: {
  ids: readonly string[];
  onSelect?: (evidenceId: string) => void;
  emptyLabel?: string;
}) {
  if (ids.length === 0) return <span className="text-xs text-faint">{emptyLabel}</span>;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
      {ids.map((id) => (
        <EvidenceChip key={id} evidenceId={id} {...(onSelect ? { onSelect } : {})} />
      ))}
    </span>
  );
}
