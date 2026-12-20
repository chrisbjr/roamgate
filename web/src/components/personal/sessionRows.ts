import { useMemo } from "react";
import {
  type SessionCardQuestion,
  sessionCardQuestion,
} from "../../sessionCardPrompt";
import {
  type SessionCardRow,
  sessionCardRows,
  useAgentPanes,
  useSessionCards,
} from "../../sessionCards";
import type { Pane } from "../../types";

// Personal build (`chris` branch): the session panel's rows, shared by the
// rail's button (always loaded) and the panel (loaded when first opened).

export type SessionRow = SessionCardRow<Pane> & {
  question: SessionCardQuestion | null;
};

/** One row for each agent pane, with the question a waiting one shows. */
export function useSessionRows(): SessionRow[] {
  const panes = useAgentPanes();
  const entries = useSessionCards(panes);
  return useMemo(() => {
    const questions = new Map(
      panes.map((pane) => [
        pane.pane_id,
        sessionCardQuestion(entries.get(pane.pane_id)?.screen),
      ]),
    );
    // A menu read from a screen counts even before Herdr's state says so.
    const asking = new Set(
      panes
        .filter((pane) => questions.get(pane.pane_id))
        .map((pane) => pane.pane_id),
    );
    return sessionCardRows(panes, entries, asking).map((row) => ({
      ...row,
      question: questions.get(row.pane.pane_id) ?? null,
    }));
  }, [panes, entries]);
}
