import { expect, test } from "bun:test";
import { mkdtemp, mkdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSessionResolverContext } from "./session-resolver";
import {
  cachedTranscriptFinder,
  claudeProjectDirectory,
  createSessionCardLister,
  newestClaudeTranscript,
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

function lister(
  agents: unknown[],
  options: {
    remote?: boolean;
    screen?: string | Error;
    transcripts?: Record<string, SessionFile>;
  } = {},
) {
  const calls: string[] = [];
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
    async (file) => ({ card: { purpose: file.path, needs: "nothing" } }),
    async (cwd) => options.transcripts?.[cwd] ?? null,
  );
  return { list, calls };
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

test("the one Claude pane of a directory gets its newest transcript", async () => {
  const transcripts = {
    "/work/a": { path: "/t/a.jsonl", mtimeMs: 1 },
    "/work/shared": { path: "/t/shared.jsonl", mtimeMs: 1 },
  };
  const { list } = lister(
    [
      agent("a"),
      agent("b", { cwd: "/work/shared" }),
      agent("c", { cwd: "/work/shared" }),
      agent("d", { agent: "codex", cwd: "/work/a" }),
    ],
    { transcripts },
  );
  const cards = (await list()).cards;
  expect(cards[0]?.card?.purpose).toBe("/t/a.jsonl");
  // Two Claude panes in one directory cannot be told apart.
  expect(cards[1]?.card).toBeUndefined();
  expect(cards[2]?.card).toBeUndefined();
  expect(cards[3]?.card).toBeUndefined();
});

test("a remote connection's agents get no card from this host", async () => {
  const { list } = lister([agent("a")], {
    remote: true,
    transcripts: { "/work/a": { path: "/t/a.jsonl", mtimeMs: 1 } },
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

test("a directory's transcripts are in Claude Code's folder for it", async () => {
  const root = await mkdtemp(join(tmpdir(), "cards-"));
  expect(claudeProjectDirectory("/home/me/my.app_x", root)).toBe(
    join(root, "-home-me-my-app-x"),
  );
  expect(await newestClaudeTranscript("/home/me/none", root)).toBeNull();
  const directory = claudeProjectDirectory("/home/me/app", root);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "old.jsonl"), "{}\n");
  await writeFile(join(directory, "new.jsonl"), "{}\n{}\n");
  await writeFile(join(directory, "notes.txt"), "newest, but not a transcript");
  await utimes(join(directory, "old.jsonl"), 1_000, 1_000);
  await utimes(join(directory, "new.jsonl"), 2_000, 2_000);
  await utimes(join(directory, "notes.txt"), 3_000, 3_000);
  const found = await newestClaudeTranscript("/home/me/app", root);
  expect(found?.path).toBe(join(directory, "new.jsonl"));
  expect(found?.size).toBe(6);
});

test("one pane's entry can be asked for alone", async () => {
  const { list } = lister([agent("a"), agent("b"), agent("c")]);
  expect((await list({ pane_id: "b" })).cards).toEqual([
    { pane_id: "b", title: "Title of b" },
  ]);
  expect((await list({ pane_id: "gone" })).cards).toEqual([]);
});

test("a folder is listed again only after a few seconds", async () => {
  let now = 0;
  const asked: string[] = [];
  const find = cachedTranscriptFinder(
    async (cwd) => {
      asked.push(cwd);
      return { path: `${cwd}/${asked.length}.jsonl`, mtimeMs: 1 };
    },
    () => now,
  );
  expect((await find("/a"))?.path).toBe("/a/1.jsonl");
  now = 4_000;
  expect((await find("/a"))?.path).toBe("/a/1.jsonl");
  expect((await find("/b"))?.path).toBe("/b/2.jsonl");
  now = 6_000;
  expect((await find("/a"))?.path).toBe("/a/3.jsonl");
  expect(asked).toEqual(["/a", "/b", "/a"]);
});
