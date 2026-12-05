import { useId, type ReactNode, type RefObject } from "react";
import { cx } from "../../lib/cx";

interface PanelProps {
  title: ReactNode;
  /** Small text to the right of the title (counts, timestamps). */
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Remove body padding, for tables that run edge to edge. */
  flush?: boolean;
  /**
   * Makes the panel a programmatic focus target (tabIndex -1), e.g. so that selecting
   * something elsewhere on the page can move focus to it.
   */
  focusRef?: RefObject<HTMLElement | null>;
}

export function Panel({
  title,
  meta,
  actions,
  children,
  className,
  flush = false,
  focusRef,
}: PanelProps) {
  const headingId = useId();
  const focusable = focusRef !== undefined;
  return (
    <section
      ref={focusRef}
      tabIndex={focusable ? -1 : undefined}
      aria-labelledby={headingId}
      className={cx(
        "min-w-0 rounded-md border border-line bg-panel",
        focusable && "focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus",
        className,
      )}
    >
      <header className="flex min-h-9 items-center gap-2 border-b border-line px-3 py-1">
        <h2 id={headingId} className="text-xs font-semibold tracking-wide text-fg uppercase">
          {title}
        </h2>
        {meta ? <span className="text-xs text-faint">{meta}</span> : null}
        {actions ? <div className="ml-auto flex items-center gap-1.5">{actions}</div> : null}
      </header>
      <div className={flush ? undefined : "p-3"}>{children}</div>
    </section>
  );
}

/** A titled group inside a panel. */
export function Section({ title, children, meta }: { title: string; children: ReactNode; meta?: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-1.5 flex items-center gap-2 text-[11px] font-semibold tracking-wide text-faint uppercase">
        {title}
        {meta}
      </h3>
      {children}
    </div>
  );
}
