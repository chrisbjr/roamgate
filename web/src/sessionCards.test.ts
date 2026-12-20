import { expect, test } from "bun:test";
import {
  clampSessionPanelWidth,
  sessionCardAge,
  sessionCardChangedAt,
  sessionCardRows,
  sessionCardState,
  sessionCardsFingerprint,
  type SessionCardEntry,
} from "./sessionCards";

const card = (needs: "you" | "nothing"): Pick<SessionCardEntry, "card"> => ({
  card: { purpose: "p", needs },
});

test("Herdr's status wins over what the card says", () => {
  expect(sessionCardState({ agent_status: "blocked" }, card("nothing"))).toBe(
    "needs-you",
  );
  expect(sessionCardState({ agent_status: "working" }, card("you"))).toBe(
    "working",
  );
  expect(sessionCardState({ agent_status: "working" }, undefined)).toBe(
    "working",
  );
});

test("an idle session needs the user only when its card says so", () => {
  expect(sessionCardState({ agent_status: "idle" }, card("you"))).toBe(
    "needs-you",
  );
  expect(sessionCardState({ agent_status: "done" }, card("nothing"))).toBe(
    "finished",
  );
  expect(sessionCardState({ agent_status: "idle" }, {})).toBe("no-summary");
  expect(sessionCardState({ agent_status: "idle" }, undefined)).toBe(
    "no-summary",
  );
});

test("a question on screen needs the user whatever else is known", () => {
  expect(sessionCardState({ agent_status: "working" }, undefined, true)).toBe(
    "needs-you",
  );
});

test("a session changed when its transcript did, else when its card was written", () => {
  expect(
    sessionCardChangedAt({ last_activity_at: 5 }, { written_at: "x" }),
  ).toBe(5);
  expect(sessionCardChangedAt({}, { written_at: "2026-12-21T00:00:00Z" })).toBe(
    Date.parse("2026-12-21T00:00:00Z"),
  );
  expect(sessionCardChangedAt({}, { written_at: "never" })).toBe(0);
  expect(sessionCardChangedAt({}, undefined)).toBe(0);
});

test("rows put the sessions that need the user first, then the newest", () => {
  const pane = (pane_id: string, agent_status: string, at: number) => ({
    pane_id,
    agent_status,
    last_activity_at: at,
  });
  const panes = [
    pane("old-done", "idle", 1),
    pane("working", "working", 2),
    pane("asks", "idle", 3),
    pane("blocked", "blocked", 9),
    pane("new-done", "done", 8),
    pane("bare", "idle", 5),
    pane("menu", "idle", 4),
  ];
  const entries = new Map<string, SessionCardEntry>([
    ["old-done", { pane_id: "old-done", ...card("nothing") }],
    ["new-done", { pane_id: "new-done", ...card("nothing") }],
    ["asks", { pane_id: "asks", ...card("you") }],
  ]);
  const rows = sessionCardRows(panes, entries, new Set(["menu"]));
  expect(rows.map((row) => row.pane.pane_id)).toEqual([
    "blocked",
    "menu",
    "asks",
    "working",
    "new-done",
    "bare",
    "old-done",
  ]);
  expect(rows.map((row) => row.state)).toEqual([
    "needs-you",
    "needs-you",
    "needs-you",
    "working",
    "finished",
    "no-summary",
    "finished",
  ]);
});

test("an age is one short word", () => {
  const minute = 60_000;
  const now = 1_000 * minute;
  expect(sessionCardAge(0, now)).toBe("");
  expect(sessionCardAge(now - 30_000, now)).toBe("now");
  expect(sessionCardAge(now + minute, now)).toBe("now");
  expect(sessionCardAge(now - 5 * minute, now)).toBe("5m");
  expect(sessionCardAge(now - 119 * minute, now)).toBe("1h");
  expect(sessionCardAge(now - 49 * 60 * minute, now)).toBe("2d");
});

test("the fingerprint changes with a session's state or transcript", () => {
  const pane = { pane_id: "a", agent_status: "idle", last_activity_at: 1 };
  const base = sessionCardsFingerprint([pane]);
  expect(sessionCardsFingerprint([{ ...pane }])).toBe(base);
  expect(sessionCardsFingerprint([{ ...pane, agent_status: "done" }])).not.toBe(
    base,
  );
  expect(sessionCardsFingerprint([{ ...pane, last_activity_at: 2 }])).not.toBe(
    base,
  );
  expect(sessionCardsFingerprint([])).toBe("");
});

test("a dragged width keeps a card readable and the panes in view", () => {
  expect(clampSessionPanelWidth(100, 1440)).toBe(280);
  expect(clampSessionPanelWidth(500.4, 1440)).toBe(500);
  expect(clampSessionPanelWidth(5000, 1440)).toBe(1240);
  expect(clampSessionPanelWidth(5000, 300)).toBe(280);
});
