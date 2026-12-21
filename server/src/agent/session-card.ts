import { isRecord, textFromContent } from "./session-utils";

// Personal build (`chris` branch): the session panel's cards. A Claude
// session says what it is for and where it stands in a card of JSON, written
// by running the `session-card` command or as a fenced `session-card` block
// at the end of a message; the panel shows the newest valid one. Everything here is model-written text: it is
// bounded, and the browser renders it as text.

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

export const CARD_LIMITS = {
  purpose: 140,
  waiting_on: 140,
  next: 140,
  done_items: 3,
  done_item: 80,
  replies: 3,
  reply: 160,
  step_label: 40,
  diagram: 2000,
  diagram_caption: 80,
  excerpt: 280,
} as const;

/** The diagram kinds beautiful-mermaid draws. */
const DIAGRAM_KIND =
  /^(?:graph|flowchart|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?)\b/;

const CARD_BLOCK = /```session-card[^\n]*\n([\s\S]*?)\n[ \t]*```/g;

/** C0 and C1 controls, zero-width and bidirectional format characters. */
const UNSAFE_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** One line of bounded text: runs of whitespace fold, the excess is cut. */
export function line(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return;
  // Control and invisible format characters never reach the page or, by a
  // suggested reply, a terminal: an escape there is a key press.
  const text = value
    .replace(UNSAFE_CHARACTERS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return;
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/** A list of bounded lines: the empty and the excess are left out. */
function lines(value: unknown, limit: number, most: number): string[] {
  return Array.isArray(value)
    ? value
        .map((item) => line(item, limit))
        .filter((item): item is string => !!item)
        .slice(0, most)
    : [];
}

function steps(value: unknown): SessionCardSteps | undefined {
  if (!isRecord(value)) return;
  const { current, total } = value;
  if (
    typeof current !== "number" ||
    typeof total !== "number" ||
    !Number.isInteger(current) ||
    !Number.isInteger(total) ||
    total < 1 ||
    total > 99 ||
    current < 0 ||
    current > total
  )
    return;
  const label = line(value.label, CARD_LIMITS.step_label);
  return { current, total, ...(label ? { label } : {}) };
}

function diagram(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const source = value.trim();
  // A cut diagram does not draw, so one over the limit is dropped whole.
  if (!source || source.length > CARD_LIMITS.diagram) return;
  const first = source.split("\n").find((row) => row.trim() !== "");
  return first && DIAGRAM_KIND.test(first.trim()) ? source : undefined;
}

/**
 * The card a JSON value describes, or nothing without a purpose. A field of
 * the wrong shape is dropped and the rest kept; text over its limit is cut.
 */
export function sessionCardFromJson(value: unknown): SessionCard | undefined {
  if (!isRecord(value)) return;
  const purpose = line(value.purpose, CARD_LIMITS.purpose);
  if (!purpose) return;
  const waitingOn = line(value.waiting_on, CARD_LIMITS.waiting_on);
  const next = line(value.next, CARD_LIMITS.next);
  const done = lines(value.done, CARD_LIMITS.done_item, CARD_LIMITS.done_items);
  const replies = lines(value.replies, CARD_LIMITS.reply, CARD_LIMITS.replies);
  const progress = steps(value.steps);
  const drawing = diagram(value.diagram);
  const caption = drawing
    ? line(value.diagram_caption, CARD_LIMITS.diagram_caption)
    : undefined;
  return {
    purpose,
    needs: value.needs === "you" ? "you" : "nothing",
    ...(waitingOn ? { waiting_on: waitingOn } : {}),
    ...(done.length ? { done } : {}),
    ...(next ? { next } : {}),
    ...(replies.length ? { replies } : {}),
    ...(progress ? { steps: progress } : {}),
    ...(drawing ? { diagram: drawing } : {}),
    ...(caption ? { diagram_caption: caption } : {}),
  };
}

/** The last valid card block in a message's text. */
export function parseSessionCard(text: string): SessionCard | undefined {
  let card: SessionCard | undefined;
  for (const match of text.matchAll(CARD_BLOCK)) {
    try {
      card = sessionCardFromJson(JSON.parse(match[1])) ?? card;
    } catch {
      // Not JSON: an earlier valid block stays.
    }
  }
  return card;
}

/** A message's text without its card blocks. */
export function stripSessionCards(text: string): string {
  return text.replace(CARD_BLOCK, "").replace(/\n{3,}/g, "\n\n");
}

/** The start of an answer, for a session that wrote no card. */
export function answerExcerpt(text: string): string | undefined {
  // The closing rule and spoken-briefing line say nothing new.
  const body = stripSessionCards(text).replace(
    /\n-{3,}\s*\n\s*🔊[\s\S]*$/u,
    "",
  );
  return line(body.replace(/[#*`>]/g, ""), CARD_LIMITS.excerpt);
}

function assistantText(record: Record<string, unknown>): string {
  if (record.type !== "assistant" || record.isSidechain === true) return "";
  return isRecord(record.message)
    ? textFromContent(record.message.content)
    : "";
}

/**
 * The card a session wrote by running the `session-card` command: a shell
 * command shows as one folded line in the session's terminal, where a block
 * in its message takes many. The command does nothing with the card; it is
 * read here, from the call the transcript records.
 */
const CARD_COMMAND = /^\s*session-card(?:\s|$)/;

export function sessionCardFromCommand(
  command: string,
): SessionCard | undefined {
  if (!CARD_COMMAND.test(command)) return;
  const start = command.indexOf("{");
  const end = command.lastIndexOf("}");
  if (start < 0 || end < start) return;
  try {
    return sessionCardFromJson(JSON.parse(command.slice(start, end + 1)));
  } catch {
    // Not JSON: no card.
  }
}

function commandCard(record: Record<string, unknown>): SessionCard | undefined {
  if (
    record.type !== "assistant" ||
    record.isSidechain === true ||
    !isRecord(record.message) ||
    !Array.isArray(record.message.content)
  )
    return;
  let card: SessionCard | undefined;
  for (const part of record.message.content as unknown[]) {
    if (
      isRecord(part) &&
      part.type === "tool_use" &&
      part.name === "Bash" &&
      isRecord(part.input) &&
      typeof part.input.command === "string"
    )
      card = sessionCardFromCommand(part.input.command) ?? card;
  }
  return card;
}

const SCREEN_LINES = 80;
const SCREEN_COLUMNS = 400;

/** A screen's text as bounded lines, the bottom ones kept. */
export function screenLines(text: string): string[] {
  return text
    .split("\n")
    .slice(-SCREEN_LINES)
    .map((row) => row.slice(0, SCREEN_COLUMNS));
}

export type TranscriptCard = Pick<
  SessionCardEntry,
  "card" | "written_at" | "excerpt"
> & {
  /** The title Claude Code gave the session, as its terminal shows it. */
  session_title?: string;
};

/** A card that no longer waits on the user: its request and replies go. */
function settledCard(card: SessionCard): SessionCard {
  const settled: SessionCard = { ...card, needs: "nothing" };
  delete settled.waiting_on;
  delete settled.replies;
  return settled;
}

/** Whether a record is something the user sent in the main conversation. */
function isUserPrompt(record: Record<string, unknown>): boolean {
  if (
    record.type !== "user" ||
    record.isSidechain === true ||
    record.isMeta === true ||
    !isRecord(record.message)
  )
    return false;
  // A tool's result is a user record too; textFromContent leaves it out.
  return textFromContent(record.message.content).trim() !== "";
}

function sessionTitle(records: Record<string, unknown>[]): string | undefined {
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index];
    if (record.type === "custom-title" || record.type === "ai-title") {
      const title = line(record.customTitle ?? record.aiTitle, 200);
      if (title) return title;
    }
  }
}

/**
 * The newest card in a Claude transcript's records (main conversation
 * only), the start of its last answer, and the session's title. A card
 * the user has answered since no longer waits on them: what it asked for
 * and the replies it suggested are left out.
 */
export function sessionCardFromRecords(
  records: Record<string, unknown>[],
): TranscriptCard {
  const found: TranscriptCard = {};
  let answered = false;
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index];
    if (isUserPrompt(record)) {
      answered = true;
      continue;
    }
    const text = assistantText(record);
    if (text && found.excerpt === undefined)
      found.excerpt = answerExcerpt(text) ?? "";
    const card =
      commandCard(record) ?? (text ? parseSessionCard(text) : undefined);
    if (!card) continue;
    found.card = answered ? settledCard(card) : card;
    if (typeof record.timestamp === "string")
      found.written_at = record.timestamp;
    break;
  }
  if (!found.excerpt) delete found.excerpt;
  const title = sessionTitle(records);
  if (title) found.session_title = title;
  return found;
}

/** The complete JSON lines of a transcript's tail; a cut first line is skipped. */
export function tailRecords(
  text: string,
  cutAtStart: boolean,
): Record<string, unknown>[] {
  const lines = text.split("\n");
  if (cutAtStart) lines.shift();
  const records: Record<string, unknown>[] = [];
  for (const row of lines) {
    if (!row) continue;
    try {
      const record: unknown = JSON.parse(row);
      if (isRecord(record)) records.push(record);
    } catch {
      // A line still being written.
    }
  }
  return records;
}

const TAIL_BYTES = 1024 * 1024;
const DEEP_TAIL_BYTES = 8 * 1024 * 1024;

export type SessionCardFile = { path: string; mtimeMs: number; size?: number };

/**
 * Reads cards from local Claude transcripts by their tail, so a long
 * session costs no more than a short one. A transcript is read again only
 * when it changed, and a session's last card stays when later output
 * pushed it out of reach.
 */
export function createSessionCardReader(
  readTail: (
    path: string,
    bytes: number,
  ) => Promise<{ text: string; cut: boolean }> = readLocalTail,
) {
  const known = new Map<
    string,
    {
      mtimeMs: number;
      size: number | undefined;
      value: TranscriptCard;
      /** The tail read did not reach the transcript's start. */
      cut: boolean;
      /** The deeper look found no card: a new one can only be in the tail. */
      deepLooked?: boolean;
    }
  >();
  /**
   * `shallow` reads the tail only: enough to tell which session a
   * transcript belongs to, without the deeper look for a card.
   */
  return async function read(
    file: SessionCardFile,
    options: { shallow?: boolean } = {},
  ): Promise<TranscriptCard> {
    const cached = known.get(file.path);
    const fresh =
      !!cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size;
    let value: TranscriptCard;
    let cut: boolean;
    if (fresh) ({ value, cut } = cached);
    else {
      const tail = await readTail(file.path, TAIL_BYTES);
      value = sessionCardFromRecords(tailRecords(tail.text, tail.cut));
      cut = tail.cut;
    }
    // A session with no card in its tail gets one deeper look, once: a card
    // written after it lands in the tail, and one shown before is kept below.
    let deepLooked = cached?.deepLooked;
    const deepen =
      !options.shallow &&
      !value.card &&
      cut &&
      !deepLooked &&
      !cached?.value.card;
    if (fresh && !deepen) return value;
    if (deepen) {
      const tail = await readTail(file.path, DEEP_TAIL_BYTES);
      const deep = sessionCardFromRecords(tailRecords(tail.text, tail.cut));
      value = {
        ...deep,
        ...(value.excerpt ? { excerpt: value.excerpt } : {}),
        ...(value.session_title ? { session_title: value.session_title } : {}),
      };
      deepLooked = !value.card;
    }
    if (!value.card && cached?.value.card)
      value = {
        ...value,
        // A megabyte of later output without a card: what it asked is past.
        card: settledCard(cached.value.card),
        ...(cached.value.written_at
          ? { written_at: cached.value.written_at }
          : {}),
      };
    if (known.size > 500) known.clear();
    known.set(file.path, {
      mtimeMs: file.mtimeMs,
      size: file.size,
      value,
      cut,
      ...(deepLooked ? { deepLooked } : {}),
    });
    return value;
  };
}

async function readLocalTail(path: string, bytes: number) {
  const file = Bun.file(path);
  const start = Math.max(0, file.size - bytes);
  return { text: await file.slice(start).text(), cut: start > 0 };
}
