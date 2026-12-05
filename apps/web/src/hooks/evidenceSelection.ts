import { createContext, useContext } from "react";

/**
 * Shared evidence selection for a page that shows conclusions next to raw evidence.
 * Any evidence-id chip on the page can select a record in the inspector.
 */
export interface EvidenceSelection {
  /** Evidence ids that exist on this page. A citation outside this set is a bad citation. */
  knownIds: ReadonlySet<string>;
  /** The record open in the inspector. */
  selectedId: string | null;
  /** Records cited by the finding (or other claim) the user last selected. */
  citedIds: ReadonlySet<string>;
  select: (evidenceId: string) => void;
}

export const EvidenceSelectionContext = createContext<EvidenceSelection | null>(null);

/** Null outside a provider: chips then render as plain, non-interactive ids. */
export function useEvidenceSelection(): EvidenceSelection | null {
  return useContext(EvidenceSelectionContext);
}
