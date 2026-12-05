import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Square } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, reportUrl } from "../../api/client";
import { keys, useInvestigation } from "../../api/queries";
import type { InvestigationDetail } from "../../api/types";
import { MockBanner } from "../../components/MockBanner";
import { Badge, MockTag, StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { buttonClass } from "../../components/ui/buttonClass";
import { EmptyState, ErrorNotice, Loading } from "../../components/ui/Notice";
import { EvidenceSelectionContext, type EvidenceSelection } from "../../hooks/evidenceSelection";
import { useTimeline } from "../../hooks/useTimeline";
import { NA, NOT_REPORTED, formatSeconds, formatUtc, secondsBetween } from "../../lib/format";
import { mockBanner } from "../../lib/mock";
import { TERMINAL_STATUSES, investigationStatus, isActiveStatus } from "../../lib/status";
import { currentPhase, roleLabel } from "../../lib/timeline";
import { Assessment } from "./Assessment";
import { EvidenceInspector } from "./EvidenceInspector";
import { TimelinePanel } from "./TimelinePanel";

export function WorkspacePage() {
  const { investigationId } = useParams();
  if (!investigationId) {
    return (
      <div className="p-4">
        <EmptyState title="No investigation selected" />
      </div>
    );
  }
  // Keyed so the timeline and the evidence selection start empty for each investigation.
  return <Workspace key={investigationId} investigationId={investigationId} />;
}

function HeaderFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold tracking-wide text-faint uppercase">{label}</dt>
      <dd className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-fg">{children}</dd>
    </div>
  );
}

function WorkspaceHeader({ detail, livePhase }: { detail: InvestigationDetail; livePhase: string | null }) {
  const queryClient = useQueryClient();
  const active = isActiveStatus(detail.status);
  // While running, the live timeline knows the phase sooner than the polled record.
  const phase = active ? (livePhase ?? detail.phase) : detail.phase;
  const duration = secondsBetween(detail.started_at, detail.completed_at);

  const cancel = useMutation({
    mutationFn: () => api.cancelInvestigation(detail.id),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.investigation(detail.id) }),
        queryClient.invalidateQueries({ queryKey: keys.investigations }),
      ]),
  });

  return (
    <header className="border-b border-line bg-panel px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">
            <Link to="/investigations" className="underline underline-offset-2 hover:text-fg">
              Investigations
            </Link>{" "}
            / <span className="font-mono">{detail.id}</span>
          </p>
          <h1 className="mt-0.5 text-base font-semibold wrap-anywhere text-fg">{detail.question}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {active ? (
            <Button
              variant="danger"
              busy={cancel.isPending}
              onClick={() => {
                cancel.mutate();
              }}
              icon={<Square aria-hidden="true" size={11} />}
            >
              {cancel.isPending ? "Cancelling" : "Cancel investigation"}
            </Button>
          ) : null}
          <a href={reportUrl(detail.id)} className={buttonClass("secondary")} download>
            <Download aria-hidden="true" size={13} />
            Export report (Markdown)
          </a>
        </div>
      </div>
      {cancel.isError ? (
        <ErrorNotice className="mt-2" title="The investigation could not be cancelled" error={cancel.error} />
      ) : null}
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 md:grid-cols-3 xl:grid-cols-6">
        <HeaderFact label="Target">{detail.target_name ?? NOT_REPORTED}</HeaderFact>
        <HeaderFact label="Status">
          <StatusBadge status={investigationStatus(detail.status)} />
          <Badge title="Current phase of the investigation state machine">Phase: {phase}</Badge>
        </HeaderFact>
        <HeaderFact label="Agent role">
          {detail.agent_role ? roleLabel(detail.agent_role) : active ? "Not assigned yet" : NOT_REPORTED}
        </HeaderFact>
        <HeaderFact label="Model">
          <span className="font-mono wrap-anywhere">{detail.inference_model ?? "None used"}</span>
          {detail.inference_provider ? <Badge>{detail.inference_provider}</Badge> : null}
          {detail.inference_is_mock ? <MockTag /> : null}
        </HeaderFact>
        <HeaderFact label="Started (UTC)">
          <span className="tabular-nums">{detail.started_at ? formatUtc(detail.started_at) : "Not started"}</span>
        </HeaderFact>
        <HeaderFact label="Duration">
          <span className="tabular-nums">
            {duration !== null ? formatSeconds(duration) : active ? "In progress" : NA}
          </span>
        </HeaderFact>
      </dl>
    </header>
  );
}

function Workspace({ investigationId }: { investigationId: string }) {
  const queryClient = useQueryClient();
  const investigation = useInvestigation(investigationId);
  const detail = investigation.data;

  const refetchOnEnd = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: keys.investigation(investigationId) });
    void queryClient.invalidateQueries({ queryKey: keys.investigations });
  }, [queryClient, investigationId]);

  const timeline = useTimeline(investigationId, {
    onEnd: refetchOnEnd,
    investigationTerminal: detail ? TERMINAL_STATUSES.has(detail.status) : false,
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeClaim, setActiveClaim] = useState<string | null>(null);
  const [citedIds, setCitedIds] = useState<ReadonlySet<string>>(new Set());
  const inspectorRef = useRef<HTMLElement>(null);

  const evidence = detail?.evidence;
  const knownIds = useMemo(() => new Set((evidence ?? []).map((e) => e.evidence_id)), [evidence]);

  const revealInspector = useCallback(() => {
    const node = inspectorRef.current;
    if (!node) return;
    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
    node.focus({ preventScroll: true });
  }, []);

  const select = useCallback(
    (evidenceId: string) => {
      setSelectedId(evidenceId);
      revealInspector();
    },
    [revealInspector],
  );

  const selectClaim = useCallback(
    (claimKey: string, evidenceIds: readonly string[]) => {
      setActiveClaim(claimKey);
      setCitedIds(new Set(evidenceIds));
      const first = evidenceIds.find((id) => knownIds.has(id));
      if (first) setSelectedId(first);
      revealInspector();
    },
    [knownIds, revealInspector],
  );

  const selection = useMemo<EvidenceSelection>(
    () => ({
      knownIds,
      // Until the user picks one, show the first record so raw data is always on screen.
      selectedId: selectedId ?? evidence?.[0]?.evidence_id ?? null,
      citedIds,
      select,
    }),
    [knownIds, selectedId, evidence, citedIds, select],
  );

  if (investigation.isPending) {
    return (
      <div className="p-4">
        <Loading label="Loading investigation" />
      </div>
    );
  }
  if (!detail) {
    const notFound = investigation.error instanceof ApiError && investigation.error.status === 404;
    return (
      <div className="flex flex-col gap-3 p-4">
        <ErrorNotice
          title={notFound ? "Investigation not found" : "The investigation could not be loaded"}
          error={investigation.error}
        />
        <div>
          <Link to="/investigations" className={buttonClass("secondary")}>
            Back to investigations
          </Link>
        </div>
      </div>
    );
  }

  const banner = mockBanner("investigation", detail.inference_is_mock);
  const active = isActiveStatus(detail.status);

  return (
    <EvidenceSelectionContext value={selection}>
      {banner ? <MockBanner banner={banner} /> : null}
      <WorkspaceHeader detail={detail} livePhase={currentPhase(timeline.events)} />
      {investigation.isError ? (
        <div className="px-4 pt-3">
          <ErrorNotice title="The investigation could not be refreshed; showing the last response" error={investigation.error} />
        </div>
      ) : null}
      <div
        className={
          "grid grid-cols-1 items-start gap-3 p-4 " +
          "[grid-template-areas:'timeline'_'assessment'_'evidence'] " +
          "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:[grid-template-areas:'timeline_timeline'_'assessment_evidence'] " +
          "2xl:grid-cols-[340px_minmax(0,1fr)_minmax(0,1fr)] 2xl:[grid-template-areas:'timeline_assessment_evidence']"
        }
      >
        <TimelinePanel
          events={timeline.events}
          mode={timeline.mode}
          error={timeline.error}
          className="[grid-area:timeline] 2xl:sticky 2xl:top-3"
        />
        <Assessment
          detail={detail}
          activeClaim={activeClaim}
          onSelectClaim={selectClaim}
          className="[grid-area:assessment]"
        />
        <EvidenceInspector
          evidence={detail.evidence}
          active={active}
          focusRef={inspectorRef}
          className="[grid-area:evidence] lg:sticky lg:top-3 lg:max-h-[calc(100vh-1.5rem)] lg:overflow-y-auto"
        />
      </div>
    </EvidenceSelectionContext>
  );
}
