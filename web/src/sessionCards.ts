import { useEffect, useSyncExternalStore } from "react";
import type { SessionCardEntry } from "../../server/src/agent/session-card";
import { roamgateLocalStorage, subscribeLocalStorage } from "./browserStorage";
import { shallowEqual, useStoreSelector } from "./store";
import type { Pane } from "./types";
import {
  connectionClientScopeKey,
  useConnectionClient,
} from "./useConnectionClient";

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

// ----- the cards: one copy for the rail's button and the panel -----

type CardClient = ReturnType<typeof useConnectionClient>;
const EMPTY: ReadonlyMap<string, SessionCardEntry> = new Map();

// Every hook call gets its own client object for the same connection, so
// the cards are kept by the connection the client stands for.
const connectionKey = (client: CardClient) => connectionClientScopeKey(client);

let cards: { key: string; entries: ReadonlyMap<string, SessionCardEntry> } = {
  key: "",
  entries: EMPTY,
};
/** The connection whose cards are on screen; another's answer is dropped. */
let shownKey = "";
const cardListeners = new Set<() => void>();
const subscribeCards = (listener: () => void) => {
  cardListeners.add(listener);
  return () => {
    cardListeners.delete(listener);
  };
};
function setCards(key: string, entries: ReadonlyMap<string, SessionCardEntry>) {
  if (key !== shownKey) return;
  cards = { key, entries };
  for (const listener of cardListeners) listener();
}

/** Asks the bridge for every agent's card entry, or one pane's alone. */
export async function fetchSessionCards(
  client: CardClient,
  paneId?: string,
): Promise<SessionCardEntry[]> {
  const result = (await client.call(
    "agent_cards.get",
    paneId ? { pane_id: paneId } : {},
  )) as { cards?: SessionCardEntry[] } | null;
  return Array.isArray(result?.cards) ? result.cards : [];
}

const loading = new Map<string, { again: boolean }>();

/**
 * Reads every card of a connection. A change that arrives while a read
 * runs is read after it, once, so answers never land out of order.
 */
async function loadSessionCards(client: CardClient) {
  const key = connectionKey(client);
  shownKey = key;
  const running = loading.get(key);
  if (running) {
    running.again = true;
    return;
  }
  const run = { again: false };
  loading.set(key, run);
  try {
    do {
      run.again = false;
      const list = await fetchSessionCards(client);
      setCards(key, new Map(list.map((entry) => [entry.pane_id, entry])));
    } while (run.again);
  } catch {
    // The cards shown stay until the next change reads them again.
  } finally {
    loading.delete(key);
  }
}

/**
 * Reads one pane's entry again and returns it: a waiting session's screen
 * changes with no change of state (a key moved its menu).
 */
export async function refreshSessionCard(
  client: CardClient,
  paneId: string,
): Promise<SessionCardEntry | undefined> {
  const key = connectionKey(client);
  const [entry] = await fetchSessionCards(client, paneId);
  if (cards.key === key) {
    const entries = new Map(cards.entries);
    if (entry) entries.set(paneId, entry);
    else entries.delete(paneId);
    setCards(key, entries);
  }
  return entry;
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
  const fingerprint = sessionCardsFingerprint(panes);
  useEffect(() => {
    if (fingerprint) void loadSessionCards(client);
  }, [client, fingerprint]);
  const current = useSyncExternalStore(subscribeCards, () => cards);
  // Another connection's cards never show under this one's panes.
  return current.key === connectionKey(client) ? current.entries : EMPTY;
}

// ----- whether the panel is open, and its view; kept for this browser -----

export type SessionPanelView = "this" | "all";
const OPEN_KEY = "personal.sessionPanel";
const VIEW_KEY = "personal.sessionPanel.view";
const WIDTH_KEY = "personal.sessionPanel.width";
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

function write(key: string, value: string | null) {
  if (value === null) roamgateLocalStorage.removeItem(key);
  else roamgateLocalStorage.setItem(key, value);
  for (const listener of listeners) listener();
}

const SESSION_PANEL_MIN_WIDTH = 280;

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
  setWidth: (width: number | null) =>
    write(WIDTH_KEY, width === null ? null : String(Math.round(width))),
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
