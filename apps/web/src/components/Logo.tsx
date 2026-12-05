/** LemonDBA wordmark: a lemon-slice glyph and the product name. Original artwork. */
export function LemonGlyph({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <circle cx="12" cy="12" r="11" className="fill-accent" />
      <circle cx="12" cy="12" r="8.4" fill="none" className="stroke-on-accent" strokeWidth="1.3" />
      <g className="stroke-on-accent" strokeWidth="1.3" strokeLinecap="round">
        <line x1="12" y1="12" x2="12" y2="4.6" />
        <line x1="12" y1="12" x2="18.4" y2="8.3" />
        <line x1="12" y1="12" x2="18.4" y2="15.7" />
        <line x1="12" y1="12" x2="12" y2="19.4" />
        <line x1="12" y1="12" x2="5.6" y2="15.7" />
        <line x1="12" y1="12" x2="5.6" y2="8.3" />
      </g>
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2">
      <LemonGlyph />
      <span className="text-[15px] font-semibold tracking-tight text-fg">
        Lemon<span className="text-accent-fg">DBA</span>
      </span>
    </span>
  );
}
