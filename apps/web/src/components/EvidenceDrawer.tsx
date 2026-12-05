import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { EvidenceViewer } from "./EvidenceViewer";
import { Dialog } from "./ui/Dialog";
import { ErrorNotice, Loading } from "./ui/Notice";

interface EvidenceDrawerProps {
  /** The record to show, or null when the drawer is closed. */
  evidenceId: string | null;
  onClose: () => void;
}

/** Loads one evidence record by id (`GET /evidence/{id}`) and shows it in a drawer. */
export function EvidenceDrawer({ evidenceId, onClose }: EvidenceDrawerProps) {
  const evidence = useQuery({
    queryKey: ["evidence", evidenceId],
    queryFn: ({ signal }) => api.evidence(evidenceId ?? "", signal),
    enabled: evidenceId !== null,
    staleTime: 60_000,
  });

  return (
    <Dialog
      open={evidenceId !== null}
      onClose={onClose}
      variant="drawer"
      title="Evidence record"
      description="Sanitized diagnostic data exactly as stored."
    >
      {evidence.isPending ? <Loading label="Loading evidence" /> : null}
      {evidence.isError ? <ErrorNotice title="The evidence record could not be loaded" error={evidence.error} /> : null}
      {evidence.data ? <EvidenceViewer evidence={evidence.data} /> : null}
    </Dialog>
  );
}
