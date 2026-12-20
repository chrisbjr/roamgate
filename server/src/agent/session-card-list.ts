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
  screenLines,
  type SessionCardEntry,
} from "./session-card";
import type { HerdrCall, SessionFile } from "./session-types";
import { isRecord, normalizeAgentName } from "./session-utils";

// Personal build (`chris` branch): one card entry for each agent pane.

const TITLE_LIMIT = 120;

function title(agent: Record<string, unknown>): string | undefined {
  const raw = agent.terminal_title_stripped ?? agent.terminal_title;
  if (typeof raw !== "string") return;
  const text = raw.replace(/\s+/g, " ").trim().slice(0, TITLE_LIMIT);
  return text || undefined;
}

/** The folder Claude Code keeps a directory's transcripts in. */
export function claudeProjectDirectory(cwd: string, root?: string): string {
  return join(
    root ?? join(homedir(), ".claude", "projects"),
    cwd.replace(/[^A-Za-z0-9]/g, "-"),
  );
}

/** The transcript last written for a directory, on this host. */
export async function newestClaudeTranscript(
  cwd: string,
  root?: string,
): Promise<SessionFile | null> {
  const directory = claudeProjectDirectory(cwd, root);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return null;
  }
  let newest: SessionFile | null = null;
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(directory, name);
    try {
      const info = await stat(path);
      if (info.isFile() && (!newest || info.mtimeMs > newest.mtimeMs))
        newest = { path, mtimeMs: info.mtimeMs, size: info.size };
    } catch {
      // Removed meanwhile.
    }
  }
  return newest;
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
 *
 * Herdr reports a pane's Claude session only with its Claude integration
 * installed. Without it, the one Claude pane of a directory gets that
 * directory's newest transcript; panes that share a directory cannot be
 * told apart and get no card.
 */
export function createSessionCardLister(
  herdrCall: HerdrCall,
  files: AgentSessionFileAccess,
  context: AgentSessionResolverContext,
  readCard = createSessionCardReader(),
  findTranscript: (cwd: string) => Promise<SessionFile | null> = (cwd) =>
    newestClaudeTranscript(cwd),
) {
  return async function list(): Promise<{ cards: SessionCardEntry[] }> {
    const result = await herdrCall("agent.list", {});
    const agents =
      isRecord(result) && Array.isArray(result.agents)
        ? result.agents.filter(isRecord)
        : [];
    const isClaude = (agent: Record<string, unknown>) =>
      normalizeAgentName(String(agent.agent ?? "")) === "claude";
    const claudePanesIn = new Map<string, number>();
    for (const agent of agents)
      if (isClaude(agent)) {
        const cwd = paneCwd(agent);
        claudePanesIn.set(cwd, (claudePanesIn.get(cwd) ?? 0) + 1);
      }
    const cards: SessionCardEntry[] = [];
    let next = 0;
    // Bound filesystem work when many agents are open.
    await Promise.all(
      Array.from({ length: Math.min(4, agents.length) }, async () => {
        while (next < agents.length) {
          const index = next++;
          const agent = agents[index];
          if (typeof agent.pane_id !== "string") continue;
          const entry: SessionCardEntry = { pane_id: agent.pane_id };
          const name = title(agent);
          if (name) entry.title = name;
          cards[index] = entry;
          if (agent.agent_status === "blocked") {
            try {
              const result = await herdrCall(
                "pane.read",
                {
                  pane_id: agent.pane_id,
                  source: "visible",
                  format: "text",
                  strip_ansi: true,
                },
                3_000,
              );
              const read = isRecord(result) ? result.read : null;
              if (
                isRecord(read) &&
                read.pane_id === agent.pane_id &&
                typeof read.text === "string"
              )
                entry.screen = screenLines(read.text);
            } catch {
              // No screen: the card says the session waits, without choices.
            }
          }
          if (files.remote || !isClaude(agent)) continue;
          try {
            const resolved = await resolveAgentSessionInfo(
              { pane_id: agent.pane_id },
              agent,
              files,
              context,
            );
            const cwd = paneCwd(agent);
            const file =
              resolved.file ??
              (resolved.status === "missing_session" &&
              cwd &&
              claudePanesIn.get(cwd) === 1
                ? await findTranscript(cwd)
                : null);
            if (file) Object.assign(entry, await readCard(file));
          } catch {
            // Missing or unreadable: the title stands in.
          }
        }
      }),
    );
    return { cards: cards.filter(Boolean) };
  };
}
