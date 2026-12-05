import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "../../lib/cx";

export interface TabItem {
  id: string;
  label: string;
  /** Count shown after the label. */
  count?: number | undefined;
  content: ReactNode;
}

interface TabsProps {
  label: string;
  items: TabItem[];
  activeId: string;
  onChange: (id: string) => void;
  className?: string;
}

/**
 * WAI-ARIA tabs with automatic activation: Left/Right/Home/End move between tabs, only the
 * selected tab is in the tab order, and only the selected panel is rendered.
 */
export function Tabs({ label, items, activeId, onChange, className }: TabsProps) {
  const baseId = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const active = items.find((item) => item.id === activeId) ?? items[0];

  function focusTab(index: number) {
    const item = items[(index + items.length) % items.length];
    if (!item) return;
    onChange(item.id);
    refs.current.get(item.id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.id === active?.id);
    if (event.key === "ArrowRight") focusTab(index + 1);
    else if (event.key === "ArrowLeft") focusTab(index - 1);
    else if (event.key === "Home") focusTab(0);
    else if (event.key === "End") focusTab(items.length - 1);
    else return;
    event.preventDefault();
  }

  if (!active) return null;

  return (
    <div className={cx("min-w-0", className)}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex gap-0.5 overflow-x-auto border-b border-line"
      >
        {items.map((item) => {
          const selected = item.id === active.id;
          return (
            <button
              key={item.id}
              ref={(node) => {
                if (node) refs.current.set(item.id, node);
                else refs.current.delete(item.id);
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => {
                onChange(item.id);
              }}
              className={cx(
                "-mb-px inline-flex h-8 items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium whitespace-nowrap",
                selected
                  ? "border-accent-fg text-fg"
                  : "border-transparent text-muted hover:text-fg",
              )}
            >
              {item.label}
              {item.count !== undefined ? (
                <span className="rounded-sm bg-raised px-1 text-[11px] text-muted tabular-nums">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`${baseId}-panel-${active.id}`}
        aria-labelledby={`${baseId}-tab-${active.id}`}
        tabIndex={0}
        className="pt-3"
      >
        {active.content}
      </div>
    </div>
  );
}
