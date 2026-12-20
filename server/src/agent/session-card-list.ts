import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentSessionFileAccess } from "./session-file-access";
import {
  type AgentSessionResolverContext,
  resolveAgentSessionInfo,
} from "./session-resolver";
import {
  createSessionCardReader,
  line,
  screenLines,
  type SessionCardEntry,
} from "./session-card";
import type { HerdrCall, SessionFile } from "./session-types";
import { isRecord, normalizeAgentName } from "./session-utils";

// Personal build (`chris` branch): one card entry for each agent pane.

const TITLE_LIMIT = 120;

const title = (agent: Record<string, unknown>) =>
  line(agent.terminal_title_stripped ?? agent.terminal_title, TITLE_LIMIT);

/** The folder Claude Code keeps a directory's transcripts in. */
export function claudeProjectDirectory(cwd: string, root?: string): string {
  return join(
    root ?? join(homedir(), ".claude", "projects"),
    cwd.replace(/[^A-Za-z0-9]/g, "-"),
  );
}

const TRANSCRIPT_CANDIDATES = 12;

/** A directory's most recently written transcripts on this host, newest first. */
export async function recentClaudeTranscripts(
  cwd: string,
  root?: string,
): Promise<SessionFile[]> {
  const directory = claudeProjectDirectory(cwd, root);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const found: SessionFile[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(directory, name);
    try {
      const info = await stat(path);
      if (info.isFile())
        found.push({ path, mtimeMs: info.mtimeMs, size: info.size });
    } catch {
      // Removed meanwhile.
    }
  }
  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, TRANSCRIPT_CANDIDATES);
}

const foldTitle = (title: string) =>
  title.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Whether a transcript's title is the one a pane's terminal shows. A long
 * title is cut on the pane's side, ending in an ellipsis.
 */
export function sameSessionTitle(
  transcript: string | undefined,
  pane: string | undefined,
): boolean {
  if (!transcript || !pane) return false;
  const a = foldTitle(transcript);
  const b = foldTitle(pane);
  if (a === b) return true;
  const cut = b.replace(/(?:…|\.\.\.)$/, "").trimEnd();
  return cut !== b && cut.length >= 12 && a.startsWith(cut);
}

const TRANSCRIPT_LOOKUP_MS = 5_000;

/**
 * `find`, asked at most once every few seconds for a directory: listing a
 * folder of some hundred transcripts on every call is wasted work.
 */
export function cachedTranscriptFinder(
  find: (cwd: string) => Promise<SessionFile[]>,
  now: () => number = Date.now,
) {
  const known = new Map<
    string,
    { at: number; files: Promise<SessionFile[]> }
  >();
  return (cwd: string) => {
    const cached = known.get(cwd);
    if (cached && now() - cached.at < TRANSCRIPT_LOOKUP_MS) return cached.files;
    if (known.size > 200) known.clear();
    const files = find(cwd);
    known.set(cwd, { at: now(), files });
    return files;
  };
}

const paneCwd = (agent: Record<string, unknown>) =>
  typeof agent.foreground_cwd === "string" && agent.foreground_cwd
    ? agent.foreground_cwd
    : typeof agent.cwd === "string"
      ? agent.cwd
      : "";

/**
 * Lists a card entry for every agent Herdr knows. Cards come from Claude
 * transcripts on this host; any other agent, and every agent of a remote
 * connection, gets its title only. A session Herdr calls blocked also
 * gets its screen, where its question is. One unreadable session never
 * hides the rest.
 */
export function createSessionCardLister(
  herdrCall: HerdrCall,
  files: AgentSessionFileAccess,
  context: AgentSessionResolverContext,
  readCard = createSessionCardReader(),
  findTranscripts: (
    cwd: string,
  ) => Promise<SessionFile[]> = cachedTranscriptFinder((cwd) =>
    recentClaudeTranscripts(cwd),
  ),
) {
  /** The lines on a waiting session's screen, where its question is. */
  async function readScreen(paneId: string): Promise<string[] | undefined> {
    try {
      const result = await herdrCall(
        "pane.read",
        {
          pane_id: paneId,
          source: "visible",
          format: "text",
          strip_ansi: true,
        },
        3_000,
      );
      const read = isRecord(result) ? result.read : null;
      if (
        isRecord(read) &&
        read.pane_id === paneId &&
        typeof read.text === "string"
      )
        return screenLines(read.text);
    } catch {
      // No screen: the card says the session waits, without choices.
    }
  }

  /**
   * A Claude pane's card. Herdr names the pane's transcript when its Claude
   * integration is installed. Without it, the pane gets the transcript in
   * its folder whose session title is the one its terminal shows: another
   * session of that folder (a second pane, a scheduled run) has another
   * title, and a pane whose title matches none gets no card.
   */
  async function readTranscriptCard(
    agent: Record<string, unknown>,
    paneId: string,
    paneTitle: string | undefined,
  ): Promise<Pick<SessionCardEntry, "card" | "written_at" | "excerpt">> {
    try {
      const resolved = await resolveAgentSessionInfo(
        { pane_id: paneId },
        agent,
        files,
        context,
      );
      let file = resolved.file;
      const cwd = paneCwd(agent);
      if (!file && resolved.status === "missing_session" && cwd && paneTitle)
        for (const candidate of await findTranscripts(cwd)) {
          const peek = await readCard(candidate, { shallow: true });
          if (sameSessionTitle(peek.session_title, paneTitle)) {
            file = candidate;
            break;
          }
        }
      if (!file) return {};
      // The session's title stays here; the pane's own goes with the entry.
      const { card, written_at, excerpt } = await readCard(file);
      return {
        ...(card ? { card } : {}),
        ...(written_at ? { written_at } : {}),
        ...(excerpt ? { excerpt } : {}),
      };
    } catch {
      // Missing or unreadable: the title stands in.
      return {};
    }
  }

  /**
   * Every agent's entry, or with `pane_id` that pane's alone: what the
   * panel asks for while it watches one waiting session's screen.
   */
  return async function list(
    params: Record<string, unknown> = {},
  ): Promise<{ cards: SessionCardEntry[] }> {
    const only = typeof params.pane_id === "string" ? params.pane_id : null;
    const result = await herdrCall("agent.list", {});
    const agents =
      isRecord(result) && Array.isArray(result.agents)
        ? result.agents.filter(isRecord)
        : [];
    const isClaude = (agent: Record<string, unknown>) =>
      normalizeAgentName(String(agent.agent ?? "")) === "claude";
    const cards: SessionCardEntry[] = [];
    let next = 0;
    // Bound filesystem work when many agents are open.
    await Promise.all(
      Array.from({ length: Math.min(4, agents.length) }, async () => {
        while (next < agents.length) {
          const index = next++;
          const agent = agents[index];
          if (typeof agent.pane_id !== "string") continue;
          if (only !== null && agent.pane_id !== only) continue;
          const entry: SessionCardEntry = { pane_id: agent.pane_id };
          const name = title(agent);
          if (name) entry.title = name;
          cards[index] = entry;
          if (agent.agent_status === "blocked") {
            const screen = await readScreen(agent.pane_id);
            if (screen) entry.screen = screen;
          }
          if (files.remote || !isClaude(agent)) continue;
          Object.assign(
            entry,
            await readTranscriptCard(agent, agent.pane_id, name),
          );
        }
      }),
    );
    return { cards: cards.filter(Boolean) };
  };
}
