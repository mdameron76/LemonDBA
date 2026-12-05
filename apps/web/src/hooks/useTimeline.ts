import { useEffect, useRef, useState } from "react";
import { api, eventsUrl } from "../api/client";
import type { TimelineEventOut } from "../api/types";
import { isTerminalEvent, lastSeq, mergeEvents, parseTimelineEvent } from "../lib/timeline";

export type TimelineMode =
  /** Connecting to the event stream. */
  | "connecting"
  /** Receiving Server-Sent Events. */
  | "live"
  /** The stream failed; polling the stored timeline instead. */
  | "polling"
  /** The investigation reached a terminal status; no more events will arrive. */
  | "ended";

export interface TimelineState {
  events: readonly TimelineEventOut[];
  mode: TimelineMode;
  /** Last error from the polling fallback, if the API could not be reached. */
  error: string | null;
}

const POLL_INTERVAL_MS = 2_000;

interface Options {
  /** Called once when the stream ends, so the caller can refetch the final state. */
  onEnd?: () => void;
  /**
   * Whether the investigation record itself is in a terminal status. Only the polling
   * fallback needs it: an investigation interrupted by an API restart has no terminal
   * timeline event, so polling would otherwise never stop.
   */
  investigationTerminal?: boolean;
}

function parseEventData(data: string): TimelineEventOut | null {
  try {
    return parseTimelineEvent(JSON.parse(data));
  } catch {
    return null;
  }
}

/**
 * Live investigation timeline.
 *
 * Opens the SSE stream (`/events?after=<seq>`) and appends `timeline` events until the
 * server sends `end`. Events are de-duplicated by `seq`, so a replay after a reconnect is
 * harmless. If EventSource is unavailable or errors, the hook closes it and polls
 * `/timeline?after=<seq>` until the terminal status event arrives.
 *
 * The hook keeps the events of one investigation: mount its component with
 * `key={investigationId}` so a different investigation starts from an empty timeline.
 */
export function useTimeline(investigationId: string, options: Options = {}): TimelineState {
  const [state, setState] = useState<TimelineState>({ events: [], mode: "connecting", error: null });
  const onEndRef = useRef(options.onEnd);
  const terminalRef = useRef(options.investigationTerminal === true);

  useEffect(() => {
    onEndRef.current = options.onEnd;
    terminalRef.current = options.investigationTerminal === true;
  }, [options.onEnd, options.investigationTerminal]);

  useEffect(() => {
    let disposed = false;
    let source: EventSource | null = null;
    let pollTimer: number | undefined;
    let controller: AbortController | null = null;
    let events: readonly TimelineEventOut[] = [];
    let ended = false;

    // Read through functions: both flags change while a request is awaited.
    const isDisposed = () => disposed;
    const hasEnded = () => ended;

    function publish(mode: TimelineMode, error: string | null = null) {
      if (disposed) return;
      setState({ events, mode, error });
    }

    function finish() {
      if (ended) return;
      ended = true;
      source?.close();
      source = null;
      window.clearTimeout(pollTimer);
      publish("ended");
      onEndRef.current?.();
    }

    function add(incoming: TimelineEventOut[]) {
      events = mergeEvents(events, incoming);
    }

    async function poll() {
      if (disposed || ended) return;
      controller = new AbortController();
      try {
        const raw = await api.timeline(investigationId, lastSeq(events), controller.signal);
        if (isDisposed()) return;
        add(raw.map(parseTimelineEvent).filter((e): e is TimelineEventOut => e !== null));
        // The terminal status may also be in what the stream delivered before it failed.
        if (events.some(isTerminalEvent) || terminalRef.current) {
          finish();
          return;
        }
        publish("polling");
      } catch (error) {
        if (isDisposed()) return;
        publish("polling", error instanceof Error ? error.message : "Timeline request failed");
      }
      if (!hasEnded()) pollTimer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    }

    function startPolling() {
      source?.close();
      source = null;
      if (disposed || ended) return;
      void poll();
    }

    if (typeof EventSource === "undefined") {
      startPolling();
    } else {
      source = new EventSource(eventsUrl(investigationId, 0));
      source.addEventListener("open", () => {
        if (!ended) publish("live");
      });
      source.addEventListener("timeline", (message) => {
        const parsed = parseEventData((message as MessageEvent<string>).data);
        if (!parsed) return;
        add([parsed]);
        publish("live");
      });
      source.addEventListener("end", () => {
        finish();
      });
      // Any stream error: stop the browser's own reconnect loop and fall back to polling,
      // resuming after the last sequence number already received.
      source.addEventListener("error", () => {
        if (ended) return;
        startPolling();
      });
    }

    return () => {
      disposed = true;
      source?.close();
      controller?.abort();
      window.clearTimeout(pollTimer);
    };
  }, [investigationId]);

  return state;
}
