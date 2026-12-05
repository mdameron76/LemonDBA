import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "../../api/client";
import { keys } from "../../api/queries";
import type { RecommendationOut } from "../../api/types";
import { EvidenceChips } from "../../components/EvidenceChip";
import { Badge, StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { CodeBlock } from "../../components/ui/CodeBlock";
import { TextAreaField, TextField } from "../../components/ui/Field";
import { ErrorNotice } from "../../components/ui/Notice";
import { Section } from "../../components/ui/Panel";
import { formatUtc } from "../../lib/format";
import { approvalDecision, findingSource, risk, verification } from "../../lib/status";

export const RECOMMENDATION_DISCLAIMER = "Proposal for human review. LemonDBA does not execute changes.";

interface RecommendationCardProps {
  investigationId: string;
  recommendation: RecommendationOut;
  /** Name carried between cards so the reviewer types it once. */
  reviewer: string;
  onReviewerChange: (name: string) => void;
}

export function RecommendationCard({
  investigationId,
  recommendation: rec,
  reviewer,
  onReviewerChange,
}: RecommendationCardProps) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [reviewerError, setReviewerError] = useState<string | null>(null);

  const record = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      api.recordApproval(rec.id, {
        decision,
        decided_by: reviewer.trim(),
        note: note.trim() ? note.trim() : null,
      }),
    onSuccess: async () => {
      setNote("");
      await queryClient.invalidateQueries({ queryKey: keys.investigation(investigationId) });
    },
  });

  function decide(decision: "approved" | "rejected") {
    if (!reviewer.trim()) {
      setReviewerError("Enter your name so the decision can be attributed.");
      return;
    }
    setReviewerError(null);
    record.mutate(decision);
  }

  const apiError = record.error instanceof ApiError ? record.error : null;
  const approvals = rec.approvals ?? [];

  return (
    <article aria-label={`Recommendation: ${rec.title}`} className="rounded-md border border-line bg-app">
      <header className="border-b border-line px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="mr-1 text-[13px] font-semibold wrap-anywhere text-fg">{rec.title}</h3>
          <StatusBadge status={risk(rec.risk)} dot={false} />
          <StatusBadge status={findingSource(rec.source)} dot={false} />
          <StatusBadge status={verification(rec.verification_status)} dot={false} />
        </div>
        <p className="mt-1 text-xs font-medium text-warn">{RECOMMENDATION_DISCLAIMER}</p>
      </header>

      <div className="flex flex-col gap-3 p-3">
        {rec.rationale ? <p className="text-xs wrap-anywhere text-fg">{rec.rationale}</p> : null}

        {rec.verification_notes.length > 0 ? (
          <Section title="Verification notes">
            <ul className="list-disc pl-4 text-xs text-muted">
              {rec.verification_notes.map((item, index) => (
                <li key={index} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        <Section title="Steps">
          {rec.steps.length > 0 ? (
            <ol className="list-decimal space-y-0.5 pl-5 text-xs text-fg">
              {rec.steps.map((step, index) => (
                <li key={index} className="wrap-anywhere">
                  {step}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted">No steps were provided.</p>
          )}
        </Section>

        <Section title="Validation">
          {rec.validation.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg">
              {rec.validation.map((item, index) => (
                <li key={index} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted">No validation steps were provided.</p>
          )}
        </Section>

        <Section title="Rollback">
          <p className="text-xs wrap-anywhere text-fg">{rec.rollback ?? "No rollback was provided."}</p>
        </Section>

        {rec.sql ? (
          <div>
            <CodeBlock code={rec.sql} label="Proposed SQL (read-only, not executed)" copyable />
            <p className="mt-1 text-xs text-muted">
              Shown for review and export only. LemonDBA has no way to run it.
            </p>
          </div>
        ) : null}

        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          Evidence: <EvidenceChips ids={rec.evidence_ids} />
        </p>

        <Section title="Recorded decisions">
          {approvals.length === 0 ? (
            <p className="text-xs text-muted">No decision has been recorded.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {approvals.map((approval) => (
                <li key={approval.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
                  <StatusBadge status={approvalDecision(approval.decision)} dot={false} />
                  <span className="text-fg">by {approval.decided_by}</span>
                  <span className="text-muted tabular-nums">{formatUtc(approval.created_at)}</span>
                  {approval.note ? <span className="w-full wrap-anywhere text-muted">Note: {approval.note}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <fieldset className="rounded-md border border-line bg-panel p-3">
          <legend className="px-1 text-xs font-semibold text-fg">Record a decision</legend>
          <p className="mb-2 text-xs text-muted">
            This only records your decision in the audit trail. It does not execute anything, on
            any database.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <TextField
              label="Decided by"
              required
              value={reviewer}
              maxLength={120}
              autoComplete="name"
              error={reviewerError ?? apiError?.fieldMessage("decided_by")}
              onChange={(event) => {
                onReviewerChange(event.target.value);
              }}
            />
            <TextAreaField
              label="Note"
              value={note}
              maxLength={2000}
              rows={1}
              className="min-h-7"
              error={apiError?.fieldMessage("note")}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </div>
          {record.isError && (apiError?.generalMessages(["decided_by", "note"]).length ?? 1) > 0 ? (
            <ErrorNotice className="mt-2" title="The decision was not recorded" error={record.error} />
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              busy={record.isPending}
              onClick={() => {
                decide("approved");
              }}
            >
              Record approval
            </Button>
            <Button
              busy={record.isPending}
              onClick={() => {
                decide("rejected");
              }}
            >
              Record rejection
            </Button>
            {rec.executed === false ? <Badge title="Reported by the API">Executed: no</Badge> : null}
            <span role="status" className="text-xs text-muted">
              {record.isSuccess ? "Decision recorded." : ""}
            </span>
          </div>
        </fieldset>
      </div>
    </article>
  );
}
