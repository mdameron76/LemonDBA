import {
  Ban,
  Brain,
  CircleAlert,
  CircleDashed,
  CircleX,
  ClipboardCheck,
  Cpu,
  Flag,
  Hourglass,
  ListChecks,
  Scale,
  SkipForward,
  Target,
  TriangleAlert,
  Unplug,
  Workflow,
  Wrench,
  FileCheck,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { TimelineEventOut } from "../../api/types";
import { EvidenceChips } from "../../components/EvidenceChip";
import { Badge, StatusDot } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/Notice";
import { Panel } from "../../components/ui/Panel";
import type { TimelineMode } from "../../hooks/useTimeline";
import { cx } from "../../lib/cx";
import { formatUtc, formatUtcTime, plural } from "../../lib/format";
import type { Tone } from "../../lib/status";
import { describeEvent, type TimelineIcon } from "../../lib/timeline";

const ICONS: Record<TimelineIcon, LucideIcon> = {
  status: Flag,
  phase: Workflow,
  target: Target,
  "tool-request": Wrench,
  "tool-denied": Ban,
  "tool-done": FileCheck,
  "tool-error": CircleX,
  rule: Scale,
  "inference-off": Unplug,
  model: Cpu,
  plan: ListChecks,
  "model-call": Brain,
  limit: Hourglass,
  conclusion: ClipboardCheck,
  "invalid-output": TriangleAlert,
  verification: ClipboardCheck,
  skipped: SkipForward,
  error: CircleAlert,
  unknown: CircleDashed,
};

const ICON_TONE: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  crit: "text-crit",
  info: "text-info",
  neutral: "text-muted",
  accent: "text-accent-fg",
};

const MODE: Record<TimelineMode, { tone: Tone; label: string }> = {
  connecting: { tone: "neutral", label: "Connecting to event stream" },
  live: { tone: "info", label: "Live" },
  polling: { tone: "warn", label: "Polling (event stream unavailable)" },
  ended: { tone: "neutral", label: "Stream ended" },
};

function TimelineItem({ event }: { event: TimelineEventOut }) {
  const line = describeEvent(event);
  const Icon = ICONS[line.icon];
  const phase = line.icon === "phase";
  return (
    <li
      className={cx(
        "grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 px-3 py-1.5",
        phase ? "border-y border-line bg-raised" : "border-b border-line/60 last:border-b-0",
      )}
    >
      <Icon aria-hidden="true" size={14} className={cx("mt-0.5", ICON_TONE[line.tone])} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <p className={cx("min-w-0 flex-1 text-xs wrap-anywhere text-fg", phase ? "font-semibold" : "font-medium")}>
            {line.title}
          </p>
          {line.tags.map((tag) => (
            <Badge key={tag} tone={tag === "MOCK" ? "crit" : line.tone === "ok" ? "warn" : line.tone}>
              {tag}
            </Badge>
          ))}
          <time
            dateTime={event.ts}
            title={formatUtc(event.ts)}
            className="shrink-0 font-mono text-[11px] text-faint tabular-nums"
          >
            {formatUtcTime(event.ts)}
          </time>
        </div>
        {line.details.map((detail, index) => (
          <p key={index} className="mt-0.5 text-xs wrap-anywhere text-muted">
            {detail}
          </p>
        ))}
        {line.evidenceIds.length > 0 ? (
          <div className="mt-1">
            <EvidenceChips ids={line.evidenceIds} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

interface TimelinePanelProps {
  events: readonly TimelineEventOut[];
  mode: TimelineMode;
  error: string | null;
  className?: string;
}

/** Chronological record of what the investigation did. Times are UTC. */
export function TimelinePanel({ events, mode, error, className }: TimelinePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  // Keep the newest event in view while the user has not scrolled away from the end.
  useEffect(() => {
    const node = scrollRef.current;
    if (node && followRef.current) node.scrollTop = node.scrollHeight;
  }, [events.length]);

  const status = MODE[mode];

  return (
    <Panel
      title="Activity timeline"
      meta={
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone={status.tone} label={status.label} />
          {status.label} · {plural(events.length, "event")} · UTC
        </span>
      }
      flush
      {...(className ? { className } : {})}
    >
      {error ? (
        <p role="alert" className="border-b border-line px-3 py-1.5 text-xs text-crit">
          Timeline request failed: {error}. Retrying.
        </p>
      ) : null}
      <div
        ref={scrollRef}
        tabIndex={0}
        role="region"
        aria-label="Activity timeline events"
        onScroll={(event) => {
          const node = event.currentTarget;
          followRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
        className="max-h-80 overflow-y-auto 2xl:max-h-[calc(100vh-8rem)]"
      >
        {events.length === 0 ? (
          <div className="p-3">
            <EmptyState title={mode === "ended" ? "No events were recorded" : "Waiting for the first event"}>
              {mode === "ended"
                ? "This investigation has no stored timeline events."
                : "Events appear here as the investigation runs."}
            </EmptyState>
          </div>
        ) : (
          <ol aria-live="polite" aria-relevant="additions">
            {events.map((event) => (
              <TimelineItem key={event.seq} event={event} />
            ))}
          </ol>
        )}
      </div>
    </Panel>
  );
}
