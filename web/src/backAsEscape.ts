import { useEffect, useEffectEvent } from "react";
import { isEditableElement } from "./editableElement";
import { isTouchFirst, subscribeLayout } from "./layoutPreferences";
import { subscribeSystemBackLayers, systemBackLayerCount } from "./systemBack";

/**
 * On a touch screen, Back acts as Esc. Android turns the Esc key of many
 * tablet keyboards into Back before the page sees a key event, so Esc would
 * otherwise leave Roamgate instead of reaching the terminal. A CloseWatcher
 * catches Back (button, gesture or that Esc key) while a terminal asks for it
 * and no system Back layer is open; open layers keep closing on Back.
 *
 * Esc goes to the focused text field or an open popup, as a real Esc key
 * would, and to the active terminal otherwise. A trusted Esc keydown
 * already did its job, so the close request Chrome raises right after an
 * unhandled one is ignored.
 */
type Watcher = {
  addEventListener(type: "close", listener: () => void): void;
  destroy(): void;
};
type WatcherConstructor = new () => Watcher;

const REAL_ESCAPE_WINDOW_MS = 300;

const handlers: (() => void)[] = [];
let watcher: Watcher | null = null;
let lastRealEscape = Number.NEGATIVE_INFINITY;
let syncScheduled = false;
let installed = false;

function watcherConstructor(): WatcherConstructor | undefined {
  return (globalThis as { CloseWatcher?: WatcherConstructor }).CloseWatcher;
}

// Registrations in one React commit (switching panes) settle once, so the
// armed watcher survives instead of being destroyed and rebuilt.
function scheduleSync() {
  if (syncScheduled) return;
  syncScheduled = true;
  queueMicrotask(sync);
}

function sync() {
  syncScheduled = false;
  const Constructor = watcherConstructor();
  if (
    !Constructor ||
    handlers.length === 0 ||
    systemBackLayerCount() > 0 ||
    !isTouchFirst()
  ) {
    watcher?.destroy();
    watcher = null;
    return;
  }
  if (watcher) return;
  const next = new Constructor();
  next.addEventListener("close", () => {
    if (watcher !== next) return;
    watcher = null;
    if (performance.now() - lastRealEscape > REAL_ESCAPE_WINDOW_MS)
      deliverEscape();
    // A closed watcher is spent; arm a fresh one for the next Back.
    sync();
  });
  watcher = next;
}

// Popups that close on Esc. Desktop-layout popups are not system Back layers,
// so on a tablet Back must reach them before the terminal behind them.
const OPEN_POPUP_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], .modal-backdrop, .popup-overlay-backdrop, .pane-jump-backdrop, .context-menu';

function escapeTarget(): HTMLElement | null {
  const active = document.activeElement;
  const focused =
    active instanceof HTMLElement && !active.closest(".xterm") ? active : null;
  if (focused && isEditableElement(focused)) return focused;
  if (document.querySelector(OPEN_POPUP_SELECTOR))
    return focused ?? document.body;
  return null;
}

function deliverEscape() {
  const target = escapeTarget();
  if (target) {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    return;
  }
  handlers[handlers.length - 1]?.();
}

// Subscribing to the layout initializes it, so wait for the first terminal.
function install() {
  if (installed) return;
  installed = true;
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted && event.key === "Escape")
        lastRealEscape = performance.now();
    },
    true,
  );
  subscribeSystemBackLayers(scheduleSync);
  subscribeLayout(scheduleSync);
}

/** Asks Back to send Esc through `onEscape`; the newest request wins. */
export function registerBackAsEscape(onEscape: () => void) {
  install();
  // A fresh entry, so registering one function twice releases only one.
  const handler = () => onEscape();
  handlers.push(handler);
  scheduleSync();
  return () => {
    const index = handlers.indexOf(handler);
    if (index >= 0) handlers.splice(index, 1);
    scheduleSync();
  };
}

export function useBackAsEscape(enabled: boolean, onEscape: () => void) {
  const handleEscape = useEffectEvent(onEscape);
  useEffect(() => {
    if (!enabled) return;
    return registerBackAsEscape(() => handleEscape());
  }, [enabled]);
}
