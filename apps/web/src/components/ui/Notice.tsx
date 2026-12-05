import type { ReactNode } from "react";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { cx } from "../../lib/cx";
import { errorMessage } from "../../api/client";

type NoticeTone = "info" | "warn" | "crit";

const TONE: Record<NoticeTone, string> = {
  info: "border-info/40 bg-info-tint",
  warn: "border-warn/40 bg-warn-tint",
  crit: "border-crit/40 bg-crit-tint",
};

const ICON_TONE: Record<NoticeTone, string> = {
  info: "text-info",
  warn: "text-warn",
  crit: "text-crit",
};

interface NoticeProps {
  tone?: NoticeTone;
  title: string;
  children?: ReactNode;
  /** Use `alert` for something that just happened, `status` for standing information. */
  role?: "alert" | "status" | "note";
  className?: string;
  actions?: ReactNode;
}

export function Notice({ tone = "info", title, children, role = "note", className, actions }: NoticeProps) {
  const Icon = tone === "info" ? Info : tone === "warn" ? TriangleAlert : CircleAlert;
  return (
    <div role={role} className={cx("flex gap-2 rounded-md border px-3 py-2", TONE[tone], className)}>
      <Icon aria-hidden="true" size={14} className={cx("mt-0.5 shrink-0", ICON_TONE[tone])} />
      <div className="min-w-0 flex-1 text-xs">
        <p className="font-semibold text-fg">{title}</p>
        {children ? <div className="mt-0.5 wrap-anywhere text-fg/90">{children}</div> : null}
      </div>
      {actions ? <div className="shrink-0">{actions}</div> : null}
    </div>
  );
}

/** Shows what an API call reported when it failed. Nothing is substituted for the data. */
export function ErrorNotice({ title, error, className }: { title: string; error: unknown; className?: string }) {
  return (
    <Notice tone="crit" role="alert" title={title} {...(className ? { className } : {})}>
      {errorMessage(error)}
    </Notice>
  );
}

/** Explains why a region has nothing in it and what to do about it. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-line-input/50 px-4 py-5 text-center">
      <p className="text-[13px] font-medium text-fg">{title}</p>
      {children ? <div className="mx-auto mt-1 max-w-prose text-xs text-muted">{children}</div> : null}
      {action ? <div className="mt-3 flex justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <p role="status" className="px-1 py-3 text-xs text-muted">
      {label}
    </p>
  );
}
