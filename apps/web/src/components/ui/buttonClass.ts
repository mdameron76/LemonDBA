import { cx } from "../../lib/cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

const VARIANT: Record<ButtonVariant, string> = {
  // Dark text on the lemon fill: about 12:1.
  primary: "bg-accent text-on-accent border-accent hover:brightness-95 font-semibold",
  secondary: "bg-raised text-fg border-line-input/60 hover:bg-hover",
  ghost: "bg-transparent text-muted border-transparent hover:bg-hover hover:text-fg",
  danger: "bg-crit-tint text-crit border-crit/50 hover:border-crit",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "h-6 px-2 text-xs gap-1",
  md: "h-7 px-2.5 text-[13px] gap-1.5",
};

/** Button styling, also usable on links that should look like buttons. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md"): string {
  return cx(
    "inline-flex shrink-0 items-center justify-center rounded-md border whitespace-nowrap select-none",
    "disabled:opacity-50 aria-disabled:opacity-50",
    VARIANT[variant],
    SIZE[size],
  );
}
