import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import type { StatusDisplay, Tone } from "../../lib/status";

const TONE: Record<Tone, string> = {
  ok: "text-ok bg-ok-tint border-ok/40",
  warn: "text-warn bg-warn-tint border-warn/40",
  crit: "text-crit bg-crit-tint border-crit/40",
  info: "text-info bg-info-tint border-info/40",
  neutral: "text-muted bg-neutral-tint border-neutral/40",
  accent: "text-accent-fg bg-accent-tint border-accent-fg/40",
};

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  crit: "bg-crit",
  info: "bg-info",
  neutral: "bg-neutral",
  accent: "bg-accent-fg",
};

interface BadgeProps {
  tone?: Tone;
  children: ReactNode;
  title?: string | undefined;
  /** Leading status dot. Status is always also conveyed by the text. */
  dot?: boolean;
  className?: string;
}

export function Badge({ tone = "neutral", children, title, dot = false, className }: BadgeProps) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex h-5 items-center gap-1 rounded-sm border px-1.5 text-[11px] leading-none font-medium whitespace-nowrap",
        TONE[tone],
        className,
      )}
    >
      {dot ? <span aria-hidden="true" className={cx("size-1.5 rounded-full", DOT[tone])} /> : null}
      {children}
    </span>
  );
}

/** A badge for one of the mapped API statuses in `lib/status.ts`. */
export function StatusBadge({ status, dot = true }: { status: StatusDisplay; dot?: boolean }) {
  return (
    <Badge tone={status.tone} title={status.hint} dot={dot}>
      {status.label}
    </Badge>
  );
}

/** A small standalone status dot with a text alternative. */
export function StatusDot({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span role="img" aria-label={label} title={label} className={cx("inline-block size-2 rounded-full", DOT[tone])} />
  );
}

/** Marks anything produced by the test mock instead of a model. */
export function MockTag() {
  return (
    <Badge tone="crit" title="Produced by the test mock, not by a model">
      MOCK
    </Badge>
  );
}
