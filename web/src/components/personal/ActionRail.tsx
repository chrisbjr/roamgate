import { ChevronRight, PanelRightClose, PanelRightOpen } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { roamgateLocalStorage } from "../../browserStorage";
import { shortcutMatches, shortcutTitle } from "../../shortcutPreferences";

// Personal build (`chris` branch): on desktop the top bar's contents live in
// a right action rail. Styles are in styles/personal.css.

type RailMode = "icons" | "labels" | "hidden";
const MODE_KEY = "personal.rail";
// Open layers that own Escape; the rail only collapses when none was open.
const ESCAPE_OWNERS =
  '.modal-backdrop, .context-menu, [role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]';

const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  !target.closest(".xterm") &&
  !!target.closest("input, textarea, select, [contenteditable]");

/**
 * Phones keep the original top bar. Desktop renders the same element and
 * children as a full-height rail at the right edge: icons only, with labels
 * in a panel that overlays the panes (so the terminal never resizes), or
 * hidden. A button at the tab bar's right end hides and shows it.
 */
export function ActionRail({
  mobile,
  children,
}: {
  mobile: boolean;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<RailMode>(() => {
    const saved = roamgateLocalStorage.getItem(MODE_KEY);
    return saved === "labels" || saved === "hidden" ? saved : "icons";
  });
  const toggleRef = useRef<HTMLButtonElement>(null);
  const hidden = mode === "hidden";

  useEffect(() => {
    roamgateLocalStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  // The hide shortcut works in every state, like the other global ones.
  useEffect(() => {
    if (mobile) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        typing(event.target) ||
        !shortcutMatches(event, "rail.toggle")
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

  // Expanded: a click anywhere but the toggle collapses the labels, and so
  // does an Escape nothing else handled. Escape in the terminal or a text
  // field stays theirs and leaves the rail open.
  useEffect(() => {
    if (mobile || mode !== "labels") return;
    const collapse = () => setMode("icons");
    let owned = false;
    const onClick = (event: MouseEvent) => {
      if (!toggleRef.current?.contains(event.target as Node)) collapse();
    };
    const onEscapeStart = () => {
      owned = !!document.querySelector(ESCAPE_OWNERS);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !owned &&
        !event.defaultPrevented &&
        !(event.target instanceof Element && event.target.closest(".xterm")) &&
        !typing(event.target)
      )
        collapse();
    };
    window.addEventListener("click", onClick, { capture: true });
    window.addEventListener("keydown", onEscapeStart, { capture: true });
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("keydown", onEscapeStart, { capture: true });
      window.removeEventListener("keydown", onEscape);
    };
  }, [mobile, mode]);

  // One <header> on both layouts (the phone's original top bar), so
  // crossing the breakpoint keeps the controls and an open menu mounted.
  return (
    <>
      <header
        id={mobile ? undefined : "action-rail"}
        className={mobile ? "topbar" : `action-rail is-${mode}`}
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
