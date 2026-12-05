import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, api } from "../api/client";
import { keys, targetsQuery } from "../api/queries";
import { QUESTION_MAX_LENGTH, QUESTION_MIN_LENGTH, SUGGESTED_QUESTIONS } from "../lib/suggestions";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { SelectField, TextAreaField } from "./ui/Field";
import { EmptyState, ErrorNotice, Loading, Notice } from "./ui/Notice";
import { buttonClass } from "./ui/buttonClass";

interface NewInvestigationDialogProps {
  open: boolean;
  onClose: () => void;
  /** Preselects this target (the "Investigate" shortcut from another page). */
  initialTargetId?: string | null;
}

export function NewInvestigationDialog({ open, onClose, initialTargetId }: NewInvestigationDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New investigation"
      description="Deterministic triage runs first. If a usable local model is available it then plans, collects evidence with approved read-only tools, and drafts an assessment that is verified against that evidence."
      width="max-w-xl"
    >
      {open ? <NewInvestigationForm onClose={onClose} initialTargetId={initialTargetId ?? null} /> : null}
    </Dialog>
  );
}

function NewInvestigationForm({ onClose, initialTargetId }: { onClose: () => void; initialTargetId: string | null }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const targets = useQuery(targetsQuery);
  const [chosenTargetId, setChosenTargetId] = useState<string | null>(initialTargetId);
  const [question, setQuestion] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  // Until the user chooses, fall back to the only sensible default: the first target listed.
  const targetId =
    chosenTargetId && targets.data?.some((t) => t.id === chosenTargetId)
      ? chosenTargetId
      : (targets.data?.[0]?.id ?? "");

  const create = useMutation({
    mutationFn: api.createInvestigation,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: keys.investigations });
      void queryClient.invalidateQueries({ queryKey: keys.overview });
      await navigate(`/investigations/${encodeURIComponent(created.id)}`);
    },
  });

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const trimmed = question.trim();
    if (trimmed.length < QUESTION_MIN_LENGTH) {
      setLocalError(`Describe the problem in at least ${QUESTION_MIN_LENGTH} characters.`);
      return;
    }
    setLocalError(null);
    create.mutate({ target_id: targetId, question: trimmed });
  }

  if (targets.isPending) return <Loading label="Loading database targets" />;
  if (targets.isError) {
    return <ErrorNotice title="Database targets could not be loaded" error={targets.error} />;
  }
  if (targets.data.length === 0) {
    return (
      <EmptyState
        title="No database targets yet"
        action={
          <Link to="/fleet" className={buttonClass("primary")}>
            Go to Database Fleet
          </Link>
        }
      >
        An investigation runs against a registered database. Add one in Database Fleet first.
      </EmptyState>
    );
  }

  const apiError = create.error instanceof ApiError ? create.error : null;
  const general = apiError ? apiError.generalMessages(["target_id", "question"]) : [];

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <SelectField
        label="Database target"
        required
        value={targetId}
        error={apiError?.fieldMessage("target_id")}
        data-autofocus
        onChange={(event) => {
          setChosenTargetId(event.target.value);
        }}
      >
        {targets.data.map((target) => (
          <option key={target.id} value={target.id}>
            {target.name} ({target.engine}, {target.host}:{target.port}/{target.database})
          </option>
        ))}
      </SelectField>

      <TextAreaField
        label="Question"
        required
        rows={4}
        maxLength={QUESTION_MAX_LENGTH}
        value={question}
        placeholder="Describe the symptom you are seeing."
        error={localError ?? apiError?.fieldMessage("question")}
        hint={`${question.length} / ${QUESTION_MAX_LENGTH} characters`}
        onChange={(event) => {
          setQuestion(event.target.value);
        }}
      />

      <div>
        <p id="suggested-questions" className="mb-1 text-xs font-medium text-fg">
          Suggested questions
        </p>
        <ul aria-labelledby="suggested-questions" className="flex flex-col gap-1">
          {SUGGESTED_QUESTIONS.map((suggestion) => (
            <li key={suggestion}>
              <button
                type="button"
                onClick={() => {
                  setQuestion(suggestion);
                  setLocalError(null);
                }}
                className="w-full rounded-md border border-line bg-raised px-2 py-1 text-left text-xs text-fg hover:border-line-input hover:bg-hover"
              >
                {suggestion}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {create.isError && general.length === 0 && !apiError ? (
        <ErrorNotice title="The investigation could not be started" error={create.error} />
      ) : null}
      {general.length > 0 ? (
        <Notice tone="crit" role="alert" title="The investigation could not be started">
          {general.join("; ")}
        </Notice>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" busy={create.isPending}>
          {create.isPending ? "Starting" : "Start investigation"}
        </Button>
      </div>
    </form>
  );
}
