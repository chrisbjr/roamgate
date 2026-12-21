import { expect, test } from "bun:test";
import {
  CARD_LIMITS,
  answerExcerpt,
  createSessionCardReader,
  parseSessionCard,
  sessionCardFromCommand,
  sessionCardFromJson,
  sessionCardFromRecords,
  stripSessionCards,
  tailRecords,
} from "./session-card";

const block = (card: unknown) =>
  `\`\`\`session-card\n${typeof card === "string" ? card : JSON.stringify(card)}\n\`\`\``;

const assistant = (text: string, timestamp?: string, extra = {}) => ({
  type: "assistant",
  ...(timestamp ? { timestamp } : {}),
  message: { content: [{ type: "text", text }] },
  ...extra,
});

test("a card needs a purpose and defaults to needing nothing", () => {
  expect(sessionCardFromJson({ needs: "you" })).toBeUndefined();
  expect(sessionCardFromJson("purpose")).toBeUndefined();
  expect(
    sessionCardFromJson({ purpose: "  Move the site\nto PHP 8.5 " }),
  ).toEqual({ purpose: "Move the site to PHP 8.5", needs: "nothing" });
  expect(sessionCardFromJson({ purpose: "x", needs: "maybe" })?.needs).toBe(
    "nothing",
  );
});

test("text over its limit is cut and lists are bounded", () => {
  const card = sessionCardFromJson({
    purpose: "p".repeat(500),
    needs: "you",
    waiting_on: "w".repeat(500),
    done: ["a", "", 3, "b", "c", "d"],
    next: "n".repeat(500),
  });
  expect(card?.purpose).toHaveLength(CARD_LIMITS.purpose);
  expect(card?.purpose.endsWith("…")).toBe(true);
  expect(card?.waiting_on).toHaveLength(CARD_LIMITS.waiting_on);
  expect(card?.next).toHaveLength(CARD_LIMITS.next);
  expect(card?.done).toEqual(["a", "b", "c"]);
});

test("a field of the wrong shape is dropped and the rest kept", () => {
  expect(
    sessionCardFromJson({
      purpose: "Ship it",
      done: "everything",
      next: 4,
      steps: { current: 5, total: 3 },
      diagram: "pie title Pets",
      diagram_caption: "No diagram, so no caption",
    }),
  ).toEqual({ purpose: "Ship it", needs: "nothing" });
});

test("steps are whole numbers within their total", () => {
  const steps = (value: unknown) =>
    sessionCardFromJson({ purpose: "x", steps: value })?.steps;
  expect(steps({ current: 2, total: 7, label: "tests" })).toEqual({
    current: 2,
    total: 7,
    label: "tests",
  });
  expect(steps({ current: 0, total: 1 })).toEqual({ current: 0, total: 1 });
  expect(steps({ current: 1.5, total: 3 })).toBeUndefined();
  expect(steps({ current: 1, total: 0 })).toBeUndefined();
  expect(steps({ current: "1", total: 3 })).toBeUndefined();
});

test("only the diagram kinds the renderer draws are kept", () => {
  const diagram = (value: string) =>
    sessionCardFromJson({ purpose: "x", diagram: value })?.diagram;
  for (const source of [
    "flowchart LR\n  A --> B",
    "\n graph TD\n  A --> B",
    "sequenceDiagram\n  A->>B: hi",
    "stateDiagram-v2\n  [*] --> A",
    "classDiagram\n  class A",
    "erDiagram\n  A ||--o{ B : has",
    "xychart-beta\n  x-axis [a, b]\n  bar [1, 2]",
  ])
    expect(diagram(source)).toBe(source.trim());
  expect(diagram("pie title Pets")).toBeUndefined();
  expect(diagram("timeline\n  2026 : x")).toBeUndefined();
  expect(diagram(`flowchart LR\n${"A --> B\n".repeat(400)}`)).toBeUndefined();
});

test("the last valid block of a message is its card", () => {
  const text = [
    "Done.",
    block({ purpose: "First" }),
    block({ purpose: "Second", needs: "you" }),
    block("{not json"),
    block({ needs: "you" }),
    '---\n🔊 "pleased: Done."',
  ].join("\n\n");
  expect(parseSessionCard(text)).toEqual({ purpose: "Second", needs: "you" });
  expect(parseSessionCard("No card here")).toBeUndefined();
  expect(stripSessionCards(text)).not.toContain("session-card");
});

test("an excerpt leaves out cards, markup and the spoken briefing", () => {
  expect(
    answerExcerpt(
      `## Result\n\nThe **build** passes.\n\n${block({ purpose: "x" })}\n\n---\n🔊 "pleased: It passes."`,
    ),
  ).toBe("Result The build passes.");
  expect(answerExcerpt(block({ purpose: "x" }))).toBeUndefined();
});

test("a transcript gives its newest card and its last answer", () => {
  const records = [
    assistant(
      `Old.\n${block({ purpose: "Old purpose" })}`,
      "2026-12-21T01:00:00Z",
    ),
    { type: "user", message: { content: "next" } },
    assistant(`A subagent.\n${block({ purpose: "Sidechain" })}`, undefined, {
      isSidechain: true,
    }),
    assistant(
      `New.\n${block({ purpose: "New purpose" })}`,
      "2026-12-21T02:00:00Z",
    ),
    assistant("Still working on it."),
  ];
  expect(sessionCardFromRecords(records)).toEqual({
    card: { purpose: "New purpose", needs: "nothing" },
    written_at: "2026-12-21T02:00:00Z",
    excerpt: "Still working on it.",
  });
  expect(sessionCardFromRecords([assistant("Just text.")])).toEqual({
    excerpt: "Just text.",
  });
  expect(sessionCardFromRecords([])).toEqual({});
});

test("a tail skips its cut first line and unfinished lines", () => {
  const text = `{"cut":tr\n{"type":"user"}\n[1]\n{"type":"assis`;
  expect(tailRecords(text, true)).toEqual([{ type: "user" }]);
  expect(tailRecords('{"a":1}\n', false)).toEqual([{ a: 1 }]);
});

test("the reader reads a changed transcript only and keeps the last card", async () => {
  const jsonl = (...records: unknown[]) =>
    records.map((record) => JSON.stringify(record)).join("\n");
  let text = jsonl(assistant(`Hi.\n${block({ purpose: "Kept" })}`, "T1"));
  const reads: number[] = [];
  const read = createSessionCardReader(async (_path, bytes) => {
    reads.push(bytes);
    // The short tail holds only the newest record; the deep one everything.
    return bytes > 2_000_000
      ? { text, cut: false }
      : { text: text.split("\n").slice(-1).join("\n"), cut: false };
  });
  const file = { path: "/s.jsonl", mtimeMs: 1, size: 10 };
  expect((await read(file)).card?.purpose).toBe("Kept");
  await read(file);
  expect(reads).toHaveLength(1);

  text = jsonl(
    assistant(`Hi.\n${block({ purpose: "Kept" })}`),
    assistant("More."),
  );
  const later = await read({ ...file, mtimeMs: 2, size: 20 });
  expect(later).toEqual({
    card: { purpose: "Kept", needs: "nothing" },
    written_at: "T1",
    excerpt: "More.",
  });
});

test("a session with no card in reach gets one deeper look", async () => {
  const reads: number[] = [];
  const read = createSessionCardReader(async (_path, bytes) => {
    reads.push(bytes);
    return bytes > 2_000_000
      ? {
          text: `cut\n${JSON.stringify(assistant(`Deep.\n${block({ purpose: "Deep" })}`))}`,
          cut: true,
        }
      : { text: `cut\n${JSON.stringify(assistant("Recent."))}`, cut: true };
  });
  expect(await read({ path: "/big.jsonl", mtimeMs: 1, size: 1 })).toEqual({
    card: { purpose: "Deep", needs: "nothing" },
    excerpt: "Recent.",
  });
  expect(reads).toHaveLength(2);
});

test("suggested replies are bounded lines, the recommended one first", () => {
  const replies = (value: unknown) =>
    sessionCardFromJson({ purpose: "x", replies: value })?.replies;
  expect(
    replies(["Yes, install it", " ", 4, "No,\nleave it", "c", "d"]),
  ).toEqual(["Yes, install it", "No, leave it", "c"]);
  expect(replies(["r".repeat(500)])?.[0]).toHaveLength(CARD_LIMITS.reply);
  expect(replies("Yes")).toBeUndefined();
  expect(replies([])).toBeUndefined();
});

test("the deeper look is not repeated for a session that has no card", async () => {
  const reads: number[] = [];
  const read = createSessionCardReader(async (_path, bytes) => {
    reads.push(bytes);
    return { text: `cut\n${JSON.stringify(assistant("No card."))}`, cut: true };
  });
  const file = { path: "/none.jsonl", mtimeMs: 1, size: 1 };
  await read(file);
  await read({ ...file, mtimeMs: 2, size: 2 });
  await read({ ...file, mtimeMs: 3, size: 3 });
  expect(reads.filter((bytes) => bytes > 2_000_000)).toHaveLength(1);
  expect(reads).toHaveLength(4);
});

test("control and invisible characters never survive in card text", () => {
  const card = sessionCardFromJson({
    purpose: "Ship\u0007 it\u200b now",
    replies: ["Looks good\u001b[201~\u0003rm -rf ~\r", "\u202eevil"],
  });
  expect(card?.purpose).toBe("Ship it now");
  expect(card?.replies).toEqual(["Looks good [201~ rm -rf ~", "evil"]);
});

test("a card the user has answered since no longer waits on them", () => {
  const asking = block({
    purpose: "Deploy the site",
    needs: "you",
    waiting_on: "Deploy now?",
    replies: ["Yes, deploy"],
    next: "Deploy",
  });
  const user = (content: unknown, extra = {}) => ({
    type: "user",
    message: { content },
    ...extra,
  });
  const settled = {
    purpose: "Deploy the site",
    needs: "nothing",
    next: "Deploy",
  } as const;
  expect(
    sessionCardFromRecords([
      assistant(`Ready.\n${asking}`),
      user("Yes, deploy"),
      assistant("Deploying."),
    ]).card,
  ).toEqual(settled);
  expect(
    sessionCardFromRecords([
      assistant(`Ready.\n${asking}`),
      user([{ type: "text", text: "go" }]),
    ]).card,
  ).toEqual(settled);
  // A tool's result, a note Claude Code wrote, and a subagent's turn are
  // not the user answering.
  expect(
    sessionCardFromRecords([
      assistant(`Ready.\n${asking}`),
      user([{ type: "tool_result", tool_use_id: "t", content: "ok" }]),
      user("reminder", { isMeta: true }),
      user("task", { isSidechain: true }),
    ]).card?.needs,
  ).toBe("you");
});

test("a transcript gives its session's newest title", () => {
  expect(
    sessionCardFromRecords([
      { type: "ai-title", aiTitle: "First title" },
      assistant("Hello."),
      { type: "ai-title", aiTitle: " Second\ntitle " },
    ]).session_title,
  ).toBe("Second title");
  expect(
    sessionCardFromRecords([assistant("Hello.")]).session_title,
  ).toBeUndefined();
});

test("a shallow read never takes the deeper look; a full one after it does", async () => {
  const reads: number[] = [];
  const read = createSessionCardReader(async (_path, bytes) => {
    reads.push(bytes);
    return bytes > 2_000_000
      ? {
          text: `cut\n${JSON.stringify(assistant(`Deep.\n${block({ purpose: "Deep" })}`))}`,
          cut: true,
        }
      : {
          text: `cut\n${JSON.stringify({ type: "ai-title", aiTitle: "Mine" })}`,
          cut: true,
        };
  });
  const file = { path: "/s.jsonl", mtimeMs: 1, size: 1 };
  expect(await read(file, { shallow: true })).toEqual({
    session_title: "Mine",
  });
  await read(file, { shallow: true });
  expect(reads).toHaveLength(1);
  expect(await read(file)).toEqual({
    card: { purpose: "Deep", needs: "nothing" },
    excerpt: "Deep.",
    session_title: "Mine",
  });
  await read(file);
  expect(reads).toHaveLength(2);
});

test("a card can be written by running the session-card command", () => {
  const json = JSON.stringify({ purpose: "Dad's {odd} report", needs: "you" });
  const card = { purpose: "Dad's {odd} report", needs: "you" } as const;
  expect(
    sessionCardFromCommand(`session-card <<'CARD'\n${json}\nCARD`),
  ).toEqual(card);
  expect(sessionCardFromCommand(`  session-card '${json}'`)).toEqual({
    ...card,
  });
  expect(sessionCardFromCommand(`echo session-card ${json}`)).toBeUndefined();
  expect(sessionCardFromCommand(`session-cards ${json}`)).toBeUndefined();
  expect(sessionCardFromCommand("session-card")).toBeUndefined();
  expect(sessionCardFromCommand("session-card {not json}")).toBeUndefined();
});

test("a transcript's newest card may come from the command", () => {
  const run = (command: string, timestamp?: string, extra = {}) => ({
    type: "assistant",
    ...(timestamp ? { timestamp } : {}),
    message: {
      content: [
        { type: "tool_use", id: "t", name: "Bash", input: { command } },
      ],
    },
    ...extra,
  });
  const command = (purpose: string, needs = "nothing") =>
    `session-card <<'CARD'\n${JSON.stringify({ purpose, needs })}\nCARD`;
  const result = {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t", content: "card ok" }],
    },
  };
  expect(
    sessionCardFromRecords([
      assistant(`Old.\n${block({ purpose: "From a block" })}`),
      run(command("From the command", "you"), "T2"),
      result,
      assistant("The answer."),
    ]),
  ).toEqual({
    card: { purpose: "From the command", needs: "you" },
    written_at: "T2",
    excerpt: "The answer.",
  });
  // Another tool's call, another command, and a subagent's are not cards.
  expect(
    sessionCardFromRecords([
      run(command("Sidechain"), undefined, { isSidechain: true }),
      run("ls -la"),
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "w",
              name: "Write",
              input: { command: command("Not Bash") },
            },
          ],
        },
      },
    ]).card,
  ).toBeUndefined();
  // Answered since: it no longer waits on the user.
  expect(
    sessionCardFromRecords([
      run(command("Asked", "you")),
      result,
      assistant("Which one?"),
      { type: "user", message: { content: "The first." } },
    ]).card,
  ).toEqual({ purpose: "Asked", needs: "nothing" });
});
