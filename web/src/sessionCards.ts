import { useEffect, useState, useSyncExternalStore } from "react";
import type { SessionCardEntry } from "../../server/src/agent/session-card";
import { roamgateLocalStorage, subscribeLocalStorage } from "./browserStorage";
import { shallowEqual, useStoreSelector } from "./store";
import type { Pane } from "./types";
import { useConnectionClient } from "./useConnectionClient";

// Personal build (`chris` branch): the session panel's data. A card is
// what a session wrote about itself (server/src/agent/session-card.ts).

export type {
  SessionCard,
  SessionCardEntry,
} from "../../server/src/agent/session-card";

export type SessionCardState =
  | "needs-you"
  | "working"
  | "finished"
  | "no-summary";

export const SESSION_CARD_STATE_LABEL: Record<SessionCardState, string> = {
  "needs-you": "Needs you",
  working: "Working",
  finished: "Finished",
  "no-summary": "No summary yet",
};

type CardPane = Pick<Pane, "pane_id" | "agent_status" | "last_activity_at">;

/**
 * Where a session stands. Herdr's status wins over what the card says: a
 * card that asked for the user is out of date once the session works
 * again, and a session Herdr calls blocked waits whatever its card says.
 */
export function sessionCardState(
  pane: Pick<Pane, "agent_status">,
  entry: Pick<SessionCardEntry, "card"> | undefined,
  asking = false,
): SessionCardState {
  if (pane.agent_status === "blocked" || asking) return "needs-you";
  if (pane.agent_status === "working") return "working";
  if (!entry?.card) return "no-summary";
  return entry.card.needs === "you" ? "needs-you" : "finished";
}

/** When a session last changed, in epoch milliseconds; 0 when unknown. */
export function sessionCardChangedAt(
  pane: Pick<Pane, "last_activity_at">,
  entry: Pick<SessionCardEntry, "written_at"> | undefined,
): number {
  if (pane.last_activity_at) return pane.last_activity_at;
  const written = entry?.written_at ? Date.parse(entry.written_at) : NaN;
  return Number.isFinite(written) ? written : 0;
}

const STATE_RANK: Record<SessionCardState, number> = {
  "needs-you": 0,
  working: 1,
  finished: 2,
  "no-summary": 2,
};

export type SessionCardRow<P extends CardPane = CardPane> = {
  pane: P;
  entry: SessionCardEntry | undefined;
  state: SessionCardState;
  changedAt: number;
};

/**
 * One row for each agent pane: the sessions that need the user first, then
 * the working ones, then the rest; the newest change first in each group.
 */
export function sessionCardRows<P extends CardPane>(
  panes: readonly P[],
  entries: ReadonlyMap<string, SessionCardEntry>,
  asking: ReadonlySet<string> = new Set(),
): SessionCardRow<P>[] {
  return panes
    .map((pane) => {
      const entry = entries.get(pane.pane_id);
      return {
        pane,
        entry,
        state: sessionCardState(pane, entry, asking.has(pane.pane_id)),
        changedAt: sessionCardChangedAt(pane, entry),
      };
    })
    .sort(
      (a, b) =>
        STATE_RANK[a.state] - STATE_RANK[b.state] ||
        b.changedAt - a.changedAt ||
        a.pane.pane_id.localeCompare(b.pane.pane_id),
    );
}

/** How long ago, in one short word: "now", "5m", "2h", "3d". */
export function sessionCardAge(changedAt: number, now: number): string {
  if (!changedAt) return "";
  const minutes = Math.floor(Math.max(0, now - changedAt) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * What changes when any session's card may have: Herdr's state and the
 * transcript's modification time, both already in the store's agent list.
 */
export function sessionCardsFingerprint(panes: readonly CardPane[]): string {
  return panes
    .map(
      (pane) =>
        `${pane.pane_id}:${pane.agent_status}:${pane.last_activity_at ?? 0}`,
    )
    .join("|");
}

const agentPanes = (panes: Pane[]) => panes.filter((pane) => !!pane.agent);

/** The connection's agent panes, stable while none of them changes. */
export function useAgentPanes(): Pane[] {
  return useStoreSelector((s) => agentPanes(s.panes), shallowEqual);
}

/**
 * Every agent pane's card entry, read again whenever a session's state or
 * transcript changes; the store refreshes those on Herdr's events and its
 * own few-second poll, so a card follows its session without a reload.
 */
export function useSessionCards(
  panes: readonly Pane[],
): ReadonlyMap<string, SessionCardEntry> {
  const client = useConnectionClient();
  const turn = useSyncExternalStore(subscribeRefresh, () => refreshes);
  const fingerprint = panes.length
    ? `${turn}#${sessionCardsFingerprint(panes)}`
    : "";
  const [cards, setCards] = useState<{
    client: unknown;
    entries: ReadonlyMap<string, SessionCardEntry>;
  }>({ client, entries: new Map() });
  useEffect(() => {
    if (!fingerprint) return;
    let live = true;
    void readCards(client, fingerprint).then(
      (result) => {
        if (!live) return;
        const list = (result as { cards?: SessionCardEntry[] } | null)?.cards;
        if (!Array.isArray(list)) return;
        setCards({
          client,
          entries: new Map(list.map((entry) => [entry.pane_id, entry])),
        });
      },
      () => {
        // The cards shown stay until the next change reads them again.
      },
    );
    return () => {
      live = false;
    };
  }, [client, fingerprint]);
  // Another connection's cards never show under this one's panes.
  return cards.client === client ? cards.entries : EMPTY;
}

const EMPTY: ReadonlyMap<string, SessionCardEntry> = new Map();

// A waiting session's screen changes with no change of state (a key moved
// its menu), so the panel asks for the cards again itself.
let refreshes = 0;
const refreshListeners = new Set<() => void>();
function subscribeRefresh(listener: () => void) {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

/** Reads every card again now. */
export function refreshSessionCards() {
  refreshes++;
  for (const listener of refreshListeners) listener();
}

// The rail's button and the panel ask for the same cards at the same
// moment: one request serves both.
let shared: {
  client: unknown;
  fingerprint: string;
  reply: Promise<unknown>;
} | null = null;
function readCards(
  client: ReturnType<typeof useConnectionClient>,
  fingerprint: string,
) {
  if (shared?.client !== client || shared.fingerprint !== fingerprint)
    shared = {
      client,
      fingerprint,
      reply: client.call("agent_cards.get", {}),
    };
  return shared.reply;
}

// ----- whether the panel is open, and its view; kept for this browser -----

export type SessionPanelView = "this" | "all";
const OPEN_KEY = "personal.sessionPanel";
const VIEW_KEY = "personal.sessionPanel.view";
const listeners = new Set<() => void>();

const readOpen = () => roamgateLocalStorage.getItem(OPEN_KEY) === "open";
const readView = (): SessionPanelView =>
  roamgateLocalStorage.getItem(VIEW_KEY) === "all" ? "all" : "this";

function subscribe(listener: () => void) {
  listeners.add(listener);
  const unsubscribe = subscribeLocalStorage((key) => {
    if (
      key === null ||
      key === OPEN_KEY ||
      key === VIEW_KEY ||
      key === WIDTH_KEY
    )
      listener();
  });
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
}

function write(key: string, value: string) {
  roamgateLocalStorage.setItem(key, value);
  for (const listener of listeners) listener();
}

const WIDTH_KEY = "personal.sessionPanel.width";
export const SESSION_PANEL_MIN_WIDTH = 280;

/**
 * A panel width that fits: never under the least that holds a card, never
 * so wide that under 200px of the panes show beside it.
 */
export function clampSessionPanelWidth(width: number, viewport: number) {
  const most = Math.max(SESSION_PANEL_MIN_WIDTH, viewport - 200);
  return Math.round(Math.min(most, Math.max(SESSION_PANEL_MIN_WIDTH, width)));
}

/** The width the user dragged the panel to, or null for its own. */
const readWidth = (): number | null => {
  const saved = Number(roamgateLocalStorage.getItem(WIDTH_KEY));
  return Number.isFinite(saved) && saved >= SESSION_PANEL_MIN_WIDTH
    ? saved
    : null;
};

export const sessionPanel = {
  setWidth: (width: number | null) => {
    if (width === null) roamgateLocalStorage.removeItem(WIDTH_KEY);
    else roamgateLocalStorage.setItem(WIDTH_KEY, String(Math.round(width)));
    for (const listener of listeners) listener();
  },
  setOpen: (open: boolean) => write(OPEN_KEY, open ? "open" : "closed"),
  toggle: () => write(OPEN_KEY, readOpen() ? "closed" : "open"),
  setView: (view: SessionPanelView) => write(VIEW_KEY, view),
};

export function useSessionPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, readOpen, () => false);
}

export function useSessionPanelView(): SessionPanelView {
  return useSyncExternalStore(subscribe, readView, () => "this" as const);
}

export function useSessionPanelWidth(): number | null {
  return useSyncExternalStore(subscribe, readWidth, () => null);
}
