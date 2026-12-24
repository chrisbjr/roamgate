import { ChevronRight, PanelRightClose, PanelRightOpen } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { activeTerminalInput } from "../../activeTerminalInput";
import {
  roamgateLocalStorage,
  subscribeLocalStorage,
} from "../../browserStorage";
import { shortcutMatches, shortcutTitle } from "../../shortcutPreferences";
import { CONFIG_MENU_ID } from "../ConfigMenu";

// Personal build (`chris` branch): on desktop the top bar's contents live in
// a right action rail. Styles are in styles/personal.css.

type RailMode = "icons" | "labels" | "hidden";
const MODE_KEY = "personal.rail";

const loadMode = (): RailMode => {
  const saved = roamgateLocalStorage.getItem(MODE_KEY);
  return saved === "labels" || saved === "hidden" ? saved : "icons";
};

// A copy of App.tsx's isEditableElement (not exported), so the rail
// shortcut works wherever Zen's does.
function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".xterm")) return false;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return true;
  if (target.closest(".file-preview-code .cm-editor")) return false;
  return target.isContentEditable;
}

/**
 * Phones keep the original top bar. Desktop renders the same element and
 * children as a full-height rail at the right edge: icons only, with labels
 * in a panel that overlays the panes (so the terminal never resizes), or
 * hidden. A button at the tab bar's right end hides and shows it.
 */
export function ActionRail({
  mobile,
  zen,
  children,
}: {
  mobile: boolean;
  zen: boolean;
  children: ReactNode;
}) {
  const [mode, setMode] = useState(loadMode);
  const railRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const hidden = mode === "hidden";

  useEffect(() => {
    if (loadMode() !== mode) roamgateLocalStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(
    () =>
      subscribeLocalStorage((key) => {
        if (key === null || key === MODE_KEY) setMode(loadMode());
      }),
    [],
  );

  // personal.css derives the rail's width (--rail-w) from this.
  useLayoutEffect(() => {
    if (mobile) return;
    const root = document.documentElement;
    root.dataset.rail = zen ? "hidden" : mode;
    return () => {
      delete root.dataset.rail;
    };
  }, [mobile, zen, mode]);

  useEffect(() => {
    if (mobile) return;
    // The same guards as App.tsx's global shortcuts: nothing fires while
    // composing, typing, or with Preferences (which records shortcuts), a
    // dialog, popover or menu open.
    const onKey = (event: KeyboardEvent) => {
      if (
        !shortcutMatches(event, "rail.toggle") ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        isEditableElement(event.target) ||
        document.querySelector(
          ".configuration-page, .modal-backdrop, .agent-tasks-backdrop, .command-popover, .context-menu, .task-inbox-popover",
        ) ||
        document.getElementById(CONFIG_MENU_ID)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat)
        setMode((current) => (current === "hidden" ? "icons" : "hidden"));
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [mobile]);

  // Focus inside the rail reveals it (personal.css), so hiding it or
  // entering Zen hands focus to the terminal, as the terminal.focus shortcut
  // does; otherwise the focused control would pin the rail over the panes.
  useEffect(() => {
    const active = document.activeElement;
    if (
      mobile ||
      !(hidden || zen) ||
      !(active instanceof HTMLElement) ||
      !railRef.current?.contains(active)
    )
      return;
    activeTerminalInput(document)?.focus({ preventScroll: true });
    if (document.activeElement === active) active.blur();
  }, [mobile, hidden, zen]);

  // Expanded: a click anywhere but the toggle collapses the labels, and so
  // does Escape inside the rail. A native listener, because the portaled
  // Inspector and Annotations buttons are DOM (not React) descendants.
  useEffect(() => {
    const rail = railRef.current;
    if (mobile || mode !== "labels" || !rail) return;
    const onClick = (event: MouseEvent) => {
      if (!toggleRef.current?.contains(event.target as Node)) setMode("icons");
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMode("icons");
    };
    window.addEventListener("click", onClick, { capture: true });
    rail.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("click", onClick, { capture: true });
      rail.removeEventListener("keydown", onEscape);
    };
  }, [mobile, mode]);

  // One <header> on both layouts (the phone's original top bar), so
  // crossing the breakpoint keeps the controls and an open menu mounted.
  return (
    <>
      <header
        ref={railRef}
        id={mobile ? undefined : "action-rail"}
        className={
          mobile
            ? "topbar"
            : mode === "icons"
              ? "action-rail"
              : `action-rail is-${mode}`
        }
        aria-label={mobile ? undefined : "Actions rail"}
      >
        {children}
        {mobile ? null : (
          <>
            <div className="action-rail-slot" ref={slotRef} />
            <button
              ref={toggleRef}
              type="button"
              className="action-rail-toggle"
              aria-expanded={mode === "labels"}
              aria-controls="action-rail"
              title={mode === "labels" ? "Hide labels" : "Show labels"}
              onClick={() =>
                setMode((current) =>
                  current === "labels" ? "icons" : "labels",
                )
              }
            >
              <ChevronRight size={15} aria-hidden="true" />
              <span>Labels</span>
            </button>
          </>
        )}
      </header>
      {mobile ? null : (
        <button
          type="button"
          className="action-rail-switch"
          aria-label={hidden ? "Show rail" : "Hide rail"}
          title={shortcutTitle(
            hidden ? "Show rail" : "Hide rail",
            "rail.toggle",
          )}
          onClick={() => setMode(hidden ? "icons" : "hidden")}
        >
          {hidden ? (
            <PanelRightOpen size={15} aria-hidden="true" />
          ) : (
            <PanelRightClose size={15} aria-hidden="true" />
          )}
        </button>
      )}
    </>
  );
}

// The rail's slot element. Its ref callback (not a one-off DOM query)
// publishes it, so slots follow a slot that remounts.
let slot: HTMLDivElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const slotRef = (element: HTMLDivElement | null) => {
  slot = element;
  for (const listener of listeners) listener();
};

/**
 * Renders a div with `className` inside the desktop action rail, for
 * controls owned by components outside it (the tab bar's Inspector and
 * Annotations buttons).
 */
export function ActionRailSlot({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const target = useSyncExternalStore(subscribe, () => slot);
  return (
    target && createPortal(<div className={className}>{children}</div>, target)
  );
}
