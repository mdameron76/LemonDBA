import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cx } from "../../lib/cx";

interface TableProps {
  /** Accessible name; rendered as a visually hidden caption. */
  caption: string;
  children: ReactNode;
  className?: string;
  /** Max height of the scroll container, e.g. "max-h-80". */
  maxHeight?: string;
}

/** A compact data table inside its own scroll container (keyboard scrollable). */
export function Table({ caption, children, className, maxHeight }: TableProps) {
  return (
    <div
      className={cx("overflow-auto", maxHeight, className)}
      tabIndex={0}
      role="region"
      aria-label={caption}
    >
      <table className="w-full border-collapse text-left text-xs">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return <thead className="sticky top-0 z-10 bg-raised">{children}</thead>;
}

export function Th({ className, children, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope="col"
      className={cx(
        "border-b border-line px-2 py-1.5 text-[11px] font-semibold tracking-wide whitespace-nowrap text-muted uppercase",
        className,
      )}
      {...rest}
    >
      {children}
    </th>
  );
}

export function Tr({ className, children, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr className={cx("border-b border-line last:border-b-0", className)} {...rest}>
      {children}
    </tr>
  );
}

export function Td({ className, children, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cx("px-2 py-1.5 align-top", className)} {...rest}>
      {children}
    </td>
  );
}
