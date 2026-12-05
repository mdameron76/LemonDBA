import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { NA, formatMetric, humanizeKey } from "../../lib/format";

export interface KeyValueItem {
  label: string;
  value: ReactNode;
  /** Render the value in the monospace face (ids, hashes, model names). */
  mono?: boolean;
}

interface KeyValueListProps {
  items: KeyValueItem[];
  /** Grid columns for the pairs. */
  columns?: 1 | 2 | 3;
  className?: string;
}

const COLUMNS: Record<1 | 2 | 3, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3",
};

export function KeyValueList({ items, columns = 1, className }: KeyValueListProps) {
  return (
    <dl className={cx("grid gap-x-4 gap-y-1", COLUMNS[columns], className)}>
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 items-baseline gap-2 border-b border-line/60 py-1 last:border-b-0">
          <dt className="w-2/5 max-w-48 shrink-0 text-xs text-muted">{item.label}</dt>
          <dd className={cx("min-w-0 flex-1 text-xs wrap-anywhere text-fg", item.mono && "font-mono")}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Key/value rows for an open-ended API object. Only keys present in the object are shown;
 * a null value is shown with the given placeholder, never as zero.
 */
export function ObjectKeyValues({
  value,
  missing = NA,
  columns = 1,
  omit = [],
}: {
  value: Record<string, unknown>;
  missing?: string;
  columns?: 1 | 2 | 3;
  omit?: readonly string[];
}) {
  const entries = Object.entries(value).filter(([key]) => !omit.includes(key));
  if (entries.length === 0) return <p className="text-xs text-muted">No values reported.</p>;
  return (
    <KeyValueList
      columns={columns}
      items={entries.map(([key, raw]) => ({
        label: humanizeKey(key),
        value: formatMetric(key, raw, missing),
        mono: typeof raw === "object" && raw !== null,
      }))}
    />
  );
}
