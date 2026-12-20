import { expect, test } from "bun:test";
import { mkdtemp, mkdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSessionResolverContext } from "./session-resolver";
import {
  cachedTranscriptFinder,
  claudeProjectDirectory,
  createSessionCardLister,
  recentClaudeTranscripts,
  sameSessionTitle,
} from "./session-card-list";
import { localAgentSessionFiles } from "./session-file-access";
import type { SessionFile } from "./session-types";

const agent = (pane_id: string, extra: Record<string, unknown> = {}) => ({
  pane_id,
  agent: "claude",
  agent_status: "idle",
  cwd: `/work/${pane_id}`,
  terminal_title_stripped: `  Title of\n${pane_id} `,
  ...extra,
});

/** Transcripts by folder; each file's path stands for its session's title. */
function lister(
  agents: unknown[],
  options: {
    remote?: boolean;
    screen?: string | Error;
    transcripts?: Record<string, string[]>;
  } = {},
) {
  const calls: string[] = [];
  const reads: string[] = [];
  const list = createSessionCardLister(
    async (method, params) => {
      calls.push(method);
      if (method === "agent.list") return { agents };
      if (method === "pane.read") {
        if (options.screen instanceof Error) throw options.screen;
        return {
          read: { pane_id: params?.pane_id, text: options.screen ?? "" },
        };
      }
      throw new Error(`unexpected ${method}`);
    },
    { ...localAgentSessionFiles, remote: options.remote ?? false },
    createAgentSessionResolverContext(),
    async (file, read) => {
      reads.push(`${read?.shallow ? "peek" : "read"} ${file.path}`);
      return {
        card: { purpose: `Card of ${file.path}`, needs: "nothing" },
        session_title: file.path,
      };
    },
    async (cwd) =>
      (options.transcripts?.[cwd] ?? []).map(
        (path): SessionFile => ({ path, mtimeMs: 1 }),
      ),
  );
  return { list, calls, reads };
}

test("every agent gets an entry with its title, in Herdr's order", async () => {
  const { list } = lister([
    agent("a"),
    { agent: "claude" },
    agent("b", { agent: "codex", terminal_title_stripped: "" }),
  ]);
  expect((await list()).cards).toEqual([
    { pane_id: "a", title: "Title of a" },
    { pane_id: "b" },
  ]);
});

test("a pane gets the transcript of its folder that carries its title", async () => {
  const transcripts = {
    "/work/shared": ["Scheduled run", "Title of c", "Title of b"],
  };
  const { list, reads } = lister(
    [
      agent("b", { cwd: "/work/shared" }),
      agent("c", { cwd: "/work/shared" }),
      agent("d", { cwd: "/work/shared", agent: "codex" }),
      agent("e", { cwd: "/work/shared" }),
    ],
    { transcripts },
  );
  const cards = (await list()).cards;
  expect(cards[0]?.card?.purpose).toBe("Card of Title of b");
  expect(cards[1]?.card?.purpose).toBe("Card of Title of c");
  // Another agent, and a pane whose title no transcript carries: no card.
  expect(cards[2]).toEqual({ pane_id: "d", title: "Title of d" });
  expect(cards[3]).toEqual({ pane_id: "e", title: "Title of e" });
  // The session's title never leaves with the entry.
  expect(Object.keys(cards[0] ?? {}).sort()).toEqual([
    "card",
    "pane_id",
    "title",
  ]);
  // Candidates are only peeked at; the one that matches is read.
  expect(reads.filter((entry) => entry.startsWith("read "))).toHaveLength(2);
});

test("a pane without a title gets no transcript by its folder", async () => {
  const { list } = lister([agent("a", { terminal_title_stripped: "" })], {
    transcripts: { "/work/a": [""] },
  });
  expect((await list()).cards).toEqual([{ pane_id: "a" }]);
});

test("a remote connection's agents get no card from this host", async () => {
  const { list } = lister([agent("a")], {
    remote: true,
    transcripts: { "/work/a": ["Title of a"] },
  });
  expect((await list()).cards).toEqual([{ pane_id: "a", title: "Title of a" }]);
});

test("a blocked session's screen comes with its entry", async () => {
  const { list, calls } = lister(
    [agent("a", { agent_status: "blocked" }), agent("b")],
    { screen: "Trust this folder?\n ❯ No\n   Yes" },
  );
  const cards = (await list()).cards;
  expect(cards[0]?.screen).toEqual(["Trust this folder?", " ❯ No", "   Yes"]);
  expect(cards[1]?.screen).toBeUndefined();
  expect(calls.filter((method) => method === "pane.read")).toHaveLength(1);
});

test("a screen that cannot be read leaves the entry without one", async () => {
  const { list } = lister([agent("a", { agent_status: "blocked" })], {
    screen: new Error("no pane.read"),
  });
  expect((await list()).cards).toEqual([{ pane_id: "a", title: "Title of a" }]);
});

test("one pane's entry can be asked for alone", async () => {
  const { list } = lister([agent("a"), agent("b"), agent("c")]);
  expect((await list({ pane_id: "b" })).cards).toEqual([
    { pane_id: "b", title: "Title of b" },
  ]);
  expect((await list({ pane_id: "gone" })).cards).toEqual([]);
});

test("titles match whatever their case and spacing, and when cut short", () => {
  expect(sameSessionTitle("Fix the  Login page", "fix the login page")).toBe(
    true,
  );
  expect(
    sameSessionTitle(
      "Prioritizing document submissions after meetings",
      "Prioritizing document submi…",
    ),
  ).toBe(true);
  expect(sameSessionTitle("Fix the login page", "Fix the logout page")).toBe(
    false,
  );
  // Too short a stub says nothing about which session it is.
  expect(sameSessionTitle("Fix the login page", "Fix…")).toBe(false);
  expect(sameSessionTitle(undefined, "Fix the login page")).toBe(false);
  expect(sameSessionTitle("Fix the login page", undefined)).toBe(false);
});

test("a folder is listed again only after a few seconds", async () => {
  let now = 0;
  const asked: string[] = [];
  const find = cachedTranscriptFinder(
    async (cwd) => {
      asked.push(cwd);
      return [{ path: `${cwd}/${asked.length}.jsonl`, mtimeMs: 1 }];
    },
    () => now,
  );
  expect((await find("/a"))[0]?.path).toBe("/a/1.jsonl");
  now = 4_000;
  expect((await find("/a"))[0]?.path).toBe("/a/1.jsonl");
  expect((await find("/b"))[0]?.path).toBe("/b/2.jsonl");
  now = 6_000;
  expect((await find("/a"))[0]?.path).toBe("/a/3.jsonl");
  expect(asked).toEqual(["/a", "/b", "/a"]);
});

test("a directory's transcripts are in Claude Code's folder for it, newest first", async () => {
  const root = await mkdtemp(join(tmpdir(), "cards-"));
  expect(claudeProjectDirectory("/home/me/my.app_x", root)).toBe(
    join(root, "-home-me-my-app-x"),
  );
  expect(await recentClaudeTranscripts("/home/me/none", root)).toEqual([]);
  const directory = claudeProjectDirectory("/home/me/app", root);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "old.jsonl"), "{}\n");
  await writeFile(join(directory, "new.jsonl"), "{}\n{}\n");
  await writeFile(join(directory, "notes.txt"), "newest, but not a transcript");
  await utimes(join(directory, "old.jsonl"), 1_000, 1_000);
  await utimes(join(directory, "new.jsonl"), 2_000, 2_000);
  await utimes(join(directory, "notes.txt"), 3_000, 3_000);
  const found = await recentClaudeTranscripts("/home/me/app", root);
  expect(found.map((file) => file.path)).toEqual([
    join(directory, "new.jsonl"),
    join(directory, "old.jsonl"),
  ]);
  expect(found[0]?.size).toBe(6);
});
