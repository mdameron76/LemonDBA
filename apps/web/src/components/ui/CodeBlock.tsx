import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "./Button";
import { cx } from "../../lib/cx";

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    const ok = await writeClipboard(text);
    setState(ok ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setState("idle");
    }, 2000);
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        onClick={copy}
        icon={state === "copied" ? <Check aria-hidden="true" size={12} /> : <Copy aria-hidden="true" size={12} />}
      >
        {label}
      </Button>
      <span role="status" className="text-[11px] text-muted">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed; select the text instead" : ""}
      </span>
    </span>
  );
}

interface CodeBlockProps {
  code: string;
  /** Accessible name, e.g. "Proposed SQL". */
  label: string;
  copyable?: boolean;
  maxHeight?: string;
  className?: string;
}

/** Read-only, selectable code. The content is rendered as text, never as markup. */
export function CodeBlock({ code, label, copyable = false, maxHeight = "max-h-72", className }: CodeBlockProps) {
  return (
    <div className={cx("min-w-0", className)}>
      {copyable ? (
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wide text-faint uppercase">{label}</span>
          <CopyButton text={code} />
        </div>
      ) : null}
      <pre
        tabIndex={0}
        aria-label={label}
        className={cx(
          "overflow-auto rounded-md border border-line bg-app p-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-fg",
          maxHeight,
        )}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
