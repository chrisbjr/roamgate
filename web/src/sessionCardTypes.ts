// Personal build (`chris` branch): the session panel's cards, as the server
// answers them (crates/roamgate-agents/src/session_card.rs, which bounds and
// cleans the model-written text in them).

export type SessionCardSteps = {
  current: number;
  total: number;
  label?: string;
};

export type SessionCard = {
  /** What the session is for, for a reader who has forgotten it. */
  purpose: string;
  /** Whether the session waits on the user. */
  needs: "you" | "nothing";
  waiting_on?: string;
  done?: string[];
  next?: string;
  /**
   * Replies the session suggests the user send it, the one it recommends
   * first. Each must make sense on its own.
   */
  replies?: string[];
  steps?: SessionCardSteps;
  /** Mermaid source, one of the kinds the bundled renderer draws. */
  diagram?: string;
  diagram_caption?: string;
};

/** What the panel shows for one agent pane. */
export type SessionCardEntry = {
  pane_id: string;
  /** The session's title, as its terminal shows it. */
  title?: string;
  card?: SessionCard;
  /** When the message holding the card was written. */
  written_at?: string;
  /** The start of the session's last answer, for a session with no card. */
  excerpt?: string;
  /**
   * The lines on a waiting session's screen, where its question is; the
   * browser reads the question and its choices from them.
   */
  screen?: string[];
};
