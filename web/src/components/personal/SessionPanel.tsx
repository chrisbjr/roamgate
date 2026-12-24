import { ArrowUpRight, X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type SessionCardQuestion,
  sessionCardQuestion,
} from "../../sessionCardPrompt";
import { useSystemBack } from "../../systemBack";
import { sendTerminalComposerText } from "../../terminalComposerSend";
import { useConnectionClient } from "../../useConnectionClient";
import { agentPromptWarning } from "../agentSession";
import {
  SESSION_CARD_STATE_LABEL,
  type SessionCardRow,
  clampSessionPanelWidth,
  refreshSessionCard,
  sessionCardAge,
  sessionPanel,
  useSessionPanelView,
  useSessionPanelWidth,
} from "../../sessionCards";
import { store, useStoreSelector } from "../../store";
import type { Pane } from "../../types";
import { workspaceDisplayName } from "../../workspaceTreeBadges";
import { MermaidDiagram } from "../MermaidDiagram";
import { type SessionRow, useSessionRows } from "./sessionRows";
import "./SessionPanel.css";

// Personal build (`chris` branch): the session panel. Each agent session
// shows as a card it wrote about itself: what it is for, where it stands,
// and what it needs. "This session" follows the pane in front of the user;
// "All sessions" lists every agent, the ones that need the user first.

/**
 * The question a waiting session shows, answered by a tap. The keys go
 * only when the session still shows the question the card does: its screen
 * is read again first, and a changed one is shown and nothing sent.
 */
function SessionCardAnswers({
  pane,
  question,
  onOpen,
}: {
  pane: Pane;
  question: SessionCardQuestion;
  onOpen: () => void;
}) {
  const client = useConnectionClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const answer = async (input: string) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const entry = await refreshSessionCard(client, pane.pane_id);
      if (
        sessionCardQuestion(entry?.screen)?.signature !== question.signature
      ) {
        setNote("The question changed. Nothing was sent; look again.");
        return;
      }
      await store.sendText(pane.pane_id, input);
    } catch {
      setNote("The answer could not be sent.");
    } finally {
      // The choices stay off until the session's next screen is on the
      // card: a second tap must not answer a prompt the user has not seen.
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      await refreshSessionCard(client, pane.pane_id).catch(() => {});
      setBusy(false);
    }
  };
  return (
    <div className="session-card-question" role="group" aria-label="Question">
      {question.lines.length ? <pre>{question.lines.join("\n")}</pre> : null}
      {question.several ? (
        <button type="button" className="secondary-btn" onClick={onOpen}>
          Open session to answer
        </button>
      ) : (
        <div className="session-card-options">
          {question.options.map((option) => (
            <button
              key={`${option.key}:${option.label}`}
              type="button"
              className="secondary-btn"
              disabled={busy}
              onClick={() => void answer(option.input)}
            >
              {option.checked === undefined
                ? null
                : option.checked
                  ? "☑ "
                  : "☐ "}
              {option.label}
              {option.detail ? <small>{option.detail}</small> : null}
            </button>
          ))}
          {question.submit ? (
            <button
              type="button"
              className="secondary-btn"
              disabled={busy}
              onClick={() => void answer(question.submit!)}
            >
              Submit these answers
            </button>
          ) : null}
        </div>
      )}
      {note ? (
        <p className="session-card-note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A one-line reply typed into the session, as the chat's message box sends
 * it. An agent that is not waiting at its prompt gets the same warning and
 * second step as there.
 */
function SessionCardReply({
  pane,
  suggestions = [],
}: {
  pane: Pane;
  /** Replies the session suggests, the one it recommends first. */
  suggestions?: readonly string[];
}) {
  const client = useConnectionClient();
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [warned, setWarned] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const warning = agentPromptWarning(pane.agent, pane.agent_status);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    if (warning && !warned) {
      setWarned(true);
      return;
    }
    setSending(true);
    try {
      await sendTerminalComposerText(
        client,
        { paneId: pane.pane_id, agent: pane.agent },
        message,
        true,
      );
      setText("");
      setNote(null);
    } catch {
      setNote("The reply could not be sent.");
    } finally {
      setWarned(false);
      setSending(false);
    }
  };
  return (
    <form className="session-card-reply" onSubmit={(event) => void send(event)}>
      <input
        ref={inputRef}
        type="text"
        value={text}
        placeholder="Reply to this session"
        aria-label="Reply to this session"
        onChange={(event) => {
          setText(event.target.value);
          setWarned(false);
        }}
      />
      <button
        type="submit"
        className="secondary-btn"
        disabled={!text.trim() || sending}
      >
        {warned ? "Send anyway" : "Send"}
      </button>
      {suggestions.length ? (
        // A tap fills the box; nothing goes until Send.
        <div className="session-card-suggestions">
          <span>Suggested</span>
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion}
              type="button"
              className={`secondary-btn${index === 0 ? " is-recommended" : ""}`}
              title="Fill the reply box with this"
              onClick={() => {
                setText(suggestion);
                setWarned(false);
                inputRef.current?.focus();
              }}
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
      {note || (warned && warning) ? (
        <p className="session-card-note" role="status">
          {note || warning}
        </p>
      ) : null}
    </form>
  );
}

function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function SessionCardView({
  row,
  place,
  now,
  large = false,
  current = false,
  onOpen,
  children,
}: {
  row: SessionCardRow;
  /** Where the session runs: its workspace's name. */
  place?: string;
  now: number;
  large?: boolean;
  current?: boolean;
  onOpen?: () => void;
  /** The question the session asks, with its answers. */
  children?: ReactNode;
}) {
  const { entry, state } = row;
  const card = entry?.card;
  const age = sessionCardAge(row.changedAt, now);
  const steps = card?.steps;
  return (
    <article
      className={`session-card is-${state}${large ? " is-large" : ""}${
        current ? " is-current" : ""
      }`}
    >
      <header className="session-card-head">
        <span className="session-card-state">
          {SESSION_CARD_STATE_LABEL[state]}
        </span>
        {place ? <span className="session-card-place">{place}</span> : null}
        {age ? (
          <time className="session-card-age">
            {age === "now" ? age : `${age} ago`}
          </time>
        ) : null}
      </header>
      {card ? (
        <p className="session-card-purpose">{card.purpose}</p>
      ) : (
        <p className="session-card-purpose is-title">
          {entry?.title || "Untitled session"}
        </p>
      )}
      {card && entry?.title ? (
        <p className="session-card-title">{entry.title}</p>
      ) : null}
      {!card && entry?.excerpt ? (
        <p className="session-card-excerpt">{entry.excerpt}</p>
      ) : null}
      {state === "needs-you" && card?.waiting_on ? (
        <p className="session-card-waiting">{card.waiting_on}</p>
      ) : null}
      {children}
      {card?.done?.length || card?.next || steps ? (
        <dl className="session-card-facts">
          {card.done?.length ? (
            <>
              <dt>Done</dt>
              <dd>
                <ul>
                  {card.done.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          {steps ? (
            <>
              <dt>Step</dt>
              <dd className="session-card-steps">
                <progress value={steps.current} max={steps.total} />
                <span>
                  {steps.current} of {steps.total}
                  {steps.label ? ` · ${steps.label}` : ""}
                </span>
              </dd>
            </>
          ) : null}
          {card.next ? (
            <>
              <dt>Next</dt>
              <dd>{card.next}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {card?.diagram ? (
        <figure className="session-card-diagram">
          <MermaidDiagram code={card.diagram} fitToWidth />
          {card.diagram_caption ? (
            <figcaption>{card.diagram_caption}</figcaption>
          ) : null}
        </figure>
      ) : null}
      {onOpen ? (
        <button type="button" className="session-card-open" onClick={onOpen}>
          Open session
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      ) : null}
    </article>
  );
}

export function SessionPanel({
  mobile,
  activePaneId,
}: {
  mobile: boolean;
  /** The pane in front of the user. */
  activePaneId: string | null;
}) {
  const view = useSessionPanelView();
  const width = useSessionPanelWidth();
  const rows = useSessionRows();
  const workspaces = useStoreSelector((s) => s.workspaces);
  const now = useNow();
  // On a phone the panel covers the screen; Back closes it.
  useSystemBack(true, () => sessionPanel.setOpen(false), "panel");

  // SessionPanel.css sizes the panel and moves the rail's switch clear of it.
  useLayoutEffect(() => {
    if (mobile) return;
    const root = document.documentElement;
    root.dataset.sessionPanel = "open";
    // A dragged width replaces the stylesheet's own.
    if (width !== null)
      root.style.setProperty(
        "--session-panel-w",
        `${clampSessionPanelWidth(width, window.innerWidth)}px`,
      );
    return () => {
      delete root.dataset.sessionPanel;
      root.style.removeProperty("--session-panel-w");
    };
  }, [mobile, width]);

  // The left edge drags the panel wider or narrower; the arrow keys do the
  // same, and a double click gives the width back to the stylesheet.
  const onResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const right = handle.parentElement?.getBoundingClientRect().right ?? 0;
    handle.setPointerCapture(event.pointerId);
    const onMove = (move: globalThis.PointerEvent) =>
      sessionPanel.setWidth(
        clampSessionPanelWidth(right - move.clientX, window.innerWidth),
      );
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  };
  const onResizeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
    if (!step) return;
    event.preventDefault();
    const current =
      event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
    sessionPanel.setWidth(
      clampSessionPanelWidth(current + step, window.innerWidth),
    );
  };

  // A waiting session's menu moves without any change of state: its entry
  // is read again every two seconds while the page is in view.
  const client = useConnectionClient();
  const watched = rows
    .filter((row) => row.entry?.screen)
    .map((row) => row.pane.pane_id)
    .join("|");
  useEffect(() => {
    if (!watched) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      for (const paneId of watched.split("|"))
        void refreshSessionCard(client, paneId).catch(() => {});
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [client, watched]);

  const place = (pane: Pane) => {
    const workspace = workspaces.find(
      (candidate) => candidate.workspace_id === pane.workspace_id,
    );
    return workspace ? workspaceDisplayName(workspace) : undefined;
  };
  const openSession = (pane: Pane) => {
    void store.focusPane(pane.pane_id);
    if (mobile) sessionPanel.setOpen(false);
  };
  // A session asking a question gets its answers; one at its prompt gets a
  // reply box; one still working gets neither.
  const controls = (row: SessionRow) =>
    row.question ? (
      <SessionCardAnswers
        pane={row.pane}
        question={row.question}
        onOpen={() => openSession(row.pane)}
      />
    ) : row.state === "working" ? null : (
      <SessionCardReply
        pane={row.pane}
        suggestions={
          row.state === "needs-you" ? row.entry?.card?.replies : undefined
        }
      />
    );
  const currentRow = rows.find((row) => row.pane.pane_id === activePaneId);
  // In "This session" the answers or reply box stay pinned under the card,
  // where a long card cannot scroll them out of reach.
  const pinned = view === "this" && currentRow ? controls(currentRow) : null;
  const othersWaiting = rows.filter(
    (row) => row.state === "needs-you" && row.pane.pane_id !== activePaneId,
  ).length;

  return (
    <aside
      className={`session-panel${mobile ? " is-mobile" : ""}`}
      aria-label="Sessions"
    >
      {mobile ? null : (
        <div
          className="session-panel-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sessions panel"
          title="Drag to resize · double-click to reset"
          tabIndex={0}
          onPointerDown={onResizeStart}
          onKeyDown={onResizeKey}
          onDoubleClick={() => sessionPanel.setWidth(null)}
        />
      )}
      <header className="session-panel-head">
        <div className="session-panel-views" role="tablist">
          {(["this", "all"] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={view === name}
              className={view === name ? "is-current" : ""}
              onClick={() => sessionPanel.setView(name)}
            >
              {name === "this"
                ? "This session"
                : `All sessions (${rows.length})`}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="session-panel-close"
          aria-label="Close sessions"
          title="Close"
          onClick={() => sessionPanel.setOpen(false)}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="session-panel-body">
        {view === "this" ? (
          <>
            {othersWaiting ? (
              <button
                type="button"
                className="session-panel-others"
                onClick={() => sessionPanel.setView("all")}
              >
                {othersWaiting} other{othersWaiting === 1 ? "" : "s"} need
                {othersWaiting === 1 ? "s" : ""} you
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            ) : null}
            {currentRow ? (
              <SessionCardView
                key={currentRow.pane.pane_id}
                row={currentRow}
                place={place(currentRow.pane)}
                now={now}
                large
              />
            ) : (
              <p className="session-panel-empty">
                The pane in front of you has no agent session.
              </p>
            )}
          </>
        ) : rows.length ? (
          rows.map((row) => (
            <SessionCardView
              key={row.pane.pane_id}
              row={row}
              place={place(row.pane)}
              now={now}
              current={row.pane.pane_id === activePaneId}
              onOpen={() => openSession(row.pane)}
            >
              {controls(row)}
            </SessionCardView>
          ))
        ) : (
          <p className="session-panel-empty">No agent sessions are open.</p>
        )}
      </div>
      {pinned ? (
        <div className="session-panel-foot" key={currentRow?.pane.pane_id}>
          {pinned}
        </div>
      ) : null}
    </aside>
  );
}
