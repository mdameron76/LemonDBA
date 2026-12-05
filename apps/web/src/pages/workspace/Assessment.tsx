import { Crosshair } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { FindingOut, InvestigationDetail, ToolInvocationOut } from "../../api/types";
import { EvidenceChip, EvidenceChips } from "../../components/EvidenceChip";
import { StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ObjectKeyValues } from "../../components/ui/KeyValue";
import { EmptyState, Notice } from "../../components/ui/Notice";
import { Panel, Section } from "../../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../../components/ui/Table";
import { Tabs, type TabItem } from "../../components/ui/Tabs";
import { cx } from "../../lib/cx";
import { NA, formatMs, formatUtcTime, plural } from "../../lib/format";
import { hasKey, isRecord, readBoolean, readString, readStringList } from "../../lib/read";
import {
  confidence,
  determination,
  findingSource,
  hypothesisStatus,
  isActiveStatus,
  isDeterministicFallback,
  severity,
  toolDecision,
  toolStatus,
  verification,
} from "../../lib/status";
import { formatParameters, roleLabel } from "../../lib/timeline";
import { RECOMMENDATION_DISCLAIMER, RecommendationCard } from "./RecommendationCard";

/** Hardware is reported by the inference server; null means it did not say. */
export const HARDWARE_NOT_REPORTED = "Not reported by the inference server";

interface ClaimSelection {
  /** Key of the claim whose citations are highlighted, e.g. `finding:fnd_ab12`. */
  activeClaim: string | null;
  onSelectClaim: (claimKey: string, evidenceIds: readonly string[]) => void;
}

function CitedButton({ claimKey, evidenceIds, label, selection }: {
  claimKey: string;
  evidenceIds: readonly string[];
  label: string;
  selection: ClaimSelection;
}) {
  const active = selection.activeClaim === claimKey;
  return (
    <Button
      size="sm"
      variant={active ? "secondary" : "ghost"}
      aria-pressed={active}
      disabled={evidenceIds.length === 0}
      onClick={() => {
        selection.onSelectClaim(claimKey, evidenceIds);
      }}
      icon={<Crosshair aria-hidden="true" size={12} />}
      aria-label={`Highlight evidence cited by ${label}`}
      title={evidenceIds.length === 0 ? "This item cites no evidence" : "Highlight the cited records in the evidence inspector"}
    >
      {active ? "Cited evidence highlighted" : "Highlight cited evidence"}
    </Button>
  );
}

function Notes({ notes }: { notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="mt-1 list-disc pl-4 text-xs text-muted">
      {notes.map((note, index) => (
        <li key={index} className="wrap-anywhere">
          {note}
        </li>
      ))}
    </ul>
  );
}

// --- outcome ---------------------------------------------------------------------------------

function StateNotices({ detail }: { detail: InvestigationDetail }) {
  const notices: ReactNode[] = [];
  if (detail.status === "failed") {
    notices.push(
      <Notice key="failed" tone="crit" role="alert" title="The investigation failed">
        {detail.error ?? "No error message was recorded."}
      </Notice>,
    );
  } else if (detail.status === "cancelled" || detail.status === "interrupted") {
    notices.push(
      <Notice key="stopped" tone="warn" title={`The investigation was ${detail.status}`}>
        {detail.error ?? "No reason was recorded."} What was collected before it stopped is shown below.
      </Notice>,
    );
  } else if (isActiveStatus(detail.status)) {
    notices.push(
      <Notice key="running" tone="info" role="status" title="Investigation in progress">
        Deterministic findings and evidence appear as they are collected. The assessment is
        written only after analysis and verification finish.
      </Notice>,
    );
  }
  if (isDeterministicFallback(detail.determination)) {
    notices.push(
      <Notice
        key="fallback"
        tone={detail.determination === "analysis_failed" ? "crit" : "warn"}
        title={
          detail.determination === "analysis_failed"
            ? "AI analysis failed. Deterministic findings are shown."
            : "AI analysis was skipped. Deterministic findings are shown."
        }
      >
        {detail.inference_note ?? "The API did not record a reason."}
      </Notice>,
    );
  }
  if (notices.length === 0) return null;
  return <div className="flex flex-col gap-2">{notices}</div>;
}

function Outcome({ detail }: { detail: InvestigationDetail }) {
  return (
    <Panel title="Assessment">
      <div className="flex flex-col gap-3">
        <Section title="Summary">
          {detail.summary ? (
            <p className="text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap text-fg">{detail.summary}</p>
          ) : (
            <p className="text-xs text-muted">
              {isActiveStatus(detail.status) ? "No summary yet." : "No summary was recorded."}
            </p>
          )}
        </Section>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Section title="Determination">
            <StatusBadge status={determination(detail.determination)} />
            {determination(detail.determination).hint ? (
              <p className="mt-1 text-xs text-muted">{determination(detail.determination).hint}</p>
            ) : null}
          </Section>
          <Section title="Evidence sufficiency">
            <StatusBadge status={confidence(detail.confidence)} />
            <p className="mt-1 text-xs text-muted">
              How well the stored evidence supports the assessment. This is not a probability.
            </p>
          </Section>
        </div>

        {detail.confidence_basis.length > 0 ? (
          <Section title="Basis for evidence sufficiency">
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg">
              {detail.confidence_basis.map((item, index) => (
                <li key={index} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </div>
    </Panel>
  );
}

function RootCause({ detail, selection }: { detail: InvestigationDetail; selection: ClaimSelection }) {
  const root = detail.root_cause;
  if (!root) {
    return (
      <Panel title="Root cause">
        <p className="text-xs text-muted">
          {isActiveStatus(detail.status)
            ? "Not determined yet."
            : "No root cause was reported for this investigation."}
        </p>
      </Panel>
    );
  }
  const statement = readString(root, "statement");
  const withheld = readBoolean(root, "withheld") === true;
  const evidenceIds = readStringList(root, "evidence_ids");
  const notes = readStringList(root, "verification_notes");
  const status = readString(root, "verification_status");

  return (
    <Panel
      title={withheld ? "Proposed root cause (withheld)" : "Root cause"}
      actions={<CitedButton claimKey="root_cause" evidenceIds={evidenceIds} label="the root cause" selection={selection} />}
      className={withheld ? "border-crit/50" : undefined}
    >
      {withheld ? (
        <Notice tone="crit" title="Proposed root cause withheld: not supported by cited evidence" className="mb-2">
          The model proposed the statement below, but verification found that the evidence it
          cites does not support it. It is not presented as a root cause.
          <Notes notes={notes} />
        </Notice>
      ) : null}
      <p className={cx("text-[13px] leading-5 wrap-anywhere", withheld ? "text-muted line-through decoration-crit" : "text-fg")}>
        {statement ?? "No statement was recorded."}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          Verification: <StatusBadge status={verification(status)} dot={false} />
        </span>
        <span className="inline-flex flex-wrap items-center gap-1.5">
          Evidence: <EvidenceChips ids={evidenceIds} />
        </span>
      </div>
      {!withheld ? <Notes notes={notes} /> : null}
    </Panel>
  );
}

// --- findings --------------------------------------------------------------------------------

function FindingCard({ finding, selection }: { finding: FindingOut; selection: ClaimSelection }) {
  const claimKey = `finding:${finding.id}`;
  const active = selection.activeClaim === claimKey;
  return (
    <li
      className={cx(
        "rounded-md border bg-app p-2.5",
        active ? "border-accent-fg" : "border-line",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge status={severity(finding.severity)} />
        <StatusBadge status={findingSource(finding.source)} dot={false} />
        <h4 className="min-w-0 flex-1 text-[13px] font-medium wrap-anywhere text-fg">{finding.title}</h4>
      </div>
      {finding.detail ? <p className="mt-1 text-xs wrap-anywhere text-fg">{finding.detail}</p> : null}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          Verification: <StatusBadge status={verification(finding.verification_status)} dot={false} />
        </span>
        {finding.rule_id ? (
          <span>
            Rule: <span className="font-mono text-fg">{finding.rule_id}</span>
          </span>
        ) : null}
        <span className="inline-flex flex-wrap items-center gap-1.5">
          Evidence: <EvidenceChips ids={finding.evidence_ids} />
        </span>
      </div>
      <Notes notes={finding.verification_notes} />
      <div className="mt-1.5">
        <CitedButton claimKey={claimKey} evidenceIds={finding.evidence_ids} label={finding.title} selection={selection} />
      </div>
    </li>
  );
}

function Findings({ detail, selection }: { detail: InvestigationDetail; selection: ClaimSelection }) {
  const rule = detail.findings.filter((f) => f.source === "rule");
  const ai = detail.findings.filter((f) => f.source === "ai");
  const other = detail.findings.filter((f) => f.source !== "rule" && f.source !== "ai");

  const group = (title: string, hint: string, items: FindingOut[], empty: string) => (
    <Section
      title={title}
      meta={<span className="font-normal tracking-normal text-muted normal-case">{hint}</span>}
    >
      {items.length === 0 ? (
        <p className="text-xs text-muted">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((finding) => (
            <FindingCard key={finding.id} finding={finding} selection={selection} />
          ))}
        </ul>
      )}
    </Section>
  );

  return (
    <Panel title="Findings" meta={plural(detail.findings.length, "finding")}>
      <div className="flex flex-col gap-4">
        {group(
          "Deterministic rule findings",
          "Fixed rules over collected evidence. No model involved.",
          rule,
          "No deterministic rule was triggered.",
        )}
        {group(
          "AI findings",
          "Written by the model, then checked against the evidence each one cites.",
          ai,
          isDeterministicFallback(detail.determination)
            ? "None: AI analysis did not produce an assessment for this investigation."
            : isActiveStatus(detail.status)
              ? "None yet."
              : "The model reported no findings.",
        )}
        {other.length > 0 ? group("Other findings", "Source not recognized by this console.", other, "") : null}
      </div>
    </Panel>
  );
}

// --- hypotheses, alternatives, gaps --------------------------------------------------------------

function Reasoning({ detail, selection }: { detail: InvestigationDetail; selection: ClaimSelection }) {
  return (
    <Panel title="Hypotheses and gaps">
      <div className="flex flex-col gap-4">
        <Section title="Hypotheses">
          {detail.hypotheses.length === 0 ? (
            <p className="text-xs text-muted">No hypotheses were recorded.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {detail.hypotheses.map((hypothesis) => (
                <li key={hypothesis.id} className="rounded-md border border-line bg-app p-2">
                  <div className="flex flex-wrap items-start gap-1.5">
                    <StatusBadge status={hypothesisStatus(hypothesis.status)} dot={false} />
                    <p className="min-w-0 flex-1 text-xs wrap-anywhere text-fg">{hypothesis.statement}</p>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    Evidence: <EvidenceChips ids={hypothesis.evidence_ids} />
                    <CitedButton
                      claimKey={`hypothesis:${hypothesis.id}`}
                      evidenceIds={hypothesis.evidence_ids}
                      label="this hypothesis"
                      selection={selection}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {detail.plan.length > 0 ? (
          <Section title="Investigation plan">
            <ol className="list-decimal space-y-0.5 pl-5 text-xs text-fg">
              {detail.plan.map((step, index) => (
                <li key={index} className="wrap-anywhere">
                  {step}
                </li>
              ))}
            </ol>
          </Section>
        ) : null}

        <Section title="Alternative explanations">
          {detail.alternatives.length === 0 ? (
            <p className="text-xs text-muted">None were recorded.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {detail.alternatives.map((alternative, index) => {
                const statement = readString(alternative, "statement");
                const why = readString(alternative, "why_less_likely");
                return (
                  <li key={index} className="text-xs wrap-anywhere">
                    <p className="text-fg">{statement ?? JSON.stringify(alternative)}</p>
                    {why ? <p className="text-muted">Why less likely: {why}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Missing evidence">
          {detail.missing_evidence.length === 0 ? (
            <p className="text-xs text-muted">None were recorded.</p>
          ) : (
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg">
              {detail.missing_evidence.map((item, index) => (
                <li key={index} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </Panel>
  );
}

// --- recommendations -------------------------------------------------------------------------

function Recommendations({
  detail,
  reviewer,
  onReviewerChange,
}: {
  detail: InvestigationDetail;
  reviewer: string;
  onReviewerChange: (name: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <Notice tone="warn" title={RECOMMENDATION_DISCLAIMER}>
        Recommendations are exported for a person to review and carry out. Approving or rejecting
        one here only records that decision.
      </Notice>
      {detail.recommendations.length === 0 ? (
        <EmptyState title="No recommendations">
          {isActiveStatus(detail.status)
            ? "Recommendations are written when the investigation finishes."
            : "This investigation did not produce any recommendations."}
        </EmptyState>
      ) : (
        detail.recommendations.map((recommendation) => (
          <RecommendationCard
            key={recommendation.id}
            investigationId={detail.id}
            recommendation={recommendation}
            reviewer={reviewer}
            onReviewerChange={onReviewerChange}
          />
        ))
      )}
    </div>
  );
}

// --- tool invocations ------------------------------------------------------------------------

function ToolInvocations({ invocations }: { invocations: readonly ToolInvocationOut[] }) {
  if (invocations.length === 0) {
    return <EmptyState title="No tool invocations recorded" />;
  }
  return (
    <Panel title="Tool invocations" meta="Every request, including the ones the policy engine denied" flush>
      <Table caption="Diagnostic tool invocations">
        <THead>
          <tr>
            <Th>Requested (UTC)</Th>
            <Th>Tool</Th>
            <Th>Requested by</Th>
            <Th>Decision</Th>
            <Th>Status</Th>
            <Th className="text-right">Duration</Th>
            <Th>Evidence</Th>
            <Th>Denial reason</Th>
          </tr>
        </THead>
        <tbody>
          {invocations.map((invocation) => {
            const parameters = formatParameters(invocation.parameters);
            return (
              <Tr key={invocation.id}>
                <Td className="font-mono whitespace-nowrap tabular-nums">{formatUtcTime(invocation.requested_at)}</Td>
                <Td>
                  <div className="font-mono text-fg">{invocation.tool_name}</div>
                  <div className="font-mono wrap-anywhere text-muted">{parameters ?? "no parameters"}</div>
                </Td>
                <Td>{roleLabel(invocation.requested_by)}</Td>
                <Td>
                  <StatusBadge status={toolDecision(invocation.decision)} dot={false} />
                </Td>
                <Td>
                  <StatusBadge status={toolStatus(invocation.status)} dot={false} />
                </Td>
                <Td className="text-right font-mono whitespace-nowrap tabular-nums">{formatMs(invocation.duration_ms)}</Td>
                <Td>{invocation.evidence_id ? <EvidenceChip evidenceId={invocation.evidence_id} /> : NA}</Td>
                <Td className="max-w-xs wrap-anywhere">
                  {invocation.denial_code || invocation.denial_reason ? (
                    <>
                      {invocation.denial_code ? <span className="font-mono text-crit">{invocation.denial_code}</span> : null}
                      {invocation.denial_reason ? <div className="text-muted">{invocation.denial_reason}</div> : null}
                    </>
                  ) : (
                    NA
                  )}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </Panel>
  );
}

// --- limits, usage, metrics ------------------------------------------------------------------

function Measurements({ detail }: { detail: InvestigationDetail }) {
  const environment = detail.environment;
  const hardware = environment && hasKey(environment, "hardware") ? environment.hardware : undefined;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Panel title="Limits" meta="Bounds this investigation ran under">
          <ObjectKeyValues value={detail.limits} />
        </Panel>
        <Panel title="Usage" meta="What it used">
          {Object.keys(detail.usage).length === 0 ? (
            <p className="text-xs text-muted">
              {isActiveStatus(detail.status) ? "Reported when the investigation finishes." : "No usage was recorded."}
            </p>
          ) : (
            <ObjectKeyValues value={detail.usage} />
          )}
        </Panel>
      </div>
      <Panel title="Metrics" meta="Measured during this run; n/a means not measured">
        {detail.metrics ? (
          <ObjectKeyValues value={detail.metrics} columns={2} />
        ) : (
          <p className="text-xs text-muted">
            {isActiveStatus(detail.status)
              ? "Recorded when the investigation finishes."
              : "No measurements were recorded for this investigation."}
          </p>
        )}
      </Panel>
      <Panel title="Environment">
        {environment ? (
          <div className="flex flex-col gap-3">
            <ObjectKeyValues value={environment} omit={["hardware"]} columns={2} />
            <Section title="Hardware">
              {isRecord(hardware) ? (
                <ObjectKeyValues value={hardware} columns={2} />
              ) : (
                <p className="text-xs text-muted">{HARDWARE_NOT_REPORTED}</p>
              )}
            </Section>
          </div>
        ) : (
          <p className="text-xs text-muted">
            {isActiveStatus(detail.status)
              ? "Recorded when the investigation finishes."
              : "No environment was recorded for this investigation."}
          </p>
        )}
      </Panel>
    </div>
  );
}

// --- tabs ------------------------------------------------------------------------------------

interface AssessmentProps {
  detail: InvestigationDetail;
  activeClaim: string | null;
  onSelectClaim: (claimKey: string, evidenceIds: readonly string[]) => void;
  className?: string;
}

export function Assessment({ detail, activeClaim, onSelectClaim, className }: AssessmentProps) {
  const [tab, setTab] = useState("assessment");
  // Kept here so the reviewer's name survives switching tabs.
  const [reviewer, setReviewer] = useState("");
  const selection: ClaimSelection = { activeClaim, onSelectClaim };

  const items: TabItem[] = [
    {
      id: "assessment",
      label: "Assessment",
      content: (
        <div className="flex flex-col gap-3">
          <StateNotices detail={detail} />
          <Outcome detail={detail} />
          <RootCause detail={detail} selection={selection} />
          <Findings detail={detail} selection={selection} />
          <Reasoning detail={detail} selection={selection} />
        </div>
      ),
    },
    {
      id: "recommendations",
      label: "Recommendations",
      count: detail.recommendations.length,
      content: <Recommendations detail={detail} reviewer={reviewer} onReviewerChange={setReviewer} />,
    },
    {
      id: "tools",
      label: "Tool invocations",
      count: detail.tool_invocations.length,
      content: <ToolInvocations invocations={detail.tool_invocations} />,
    },
    {
      id: "measurements",
      label: "Limits, usage and metrics",
      content: <Measurements detail={detail} />,
    },
  ];

  return (
    <Tabs
      label="Investigation results"
      items={items}
      activeId={tab}
      onChange={setTab}
      {...(className ? { className } : {})}
    />
  );
}
