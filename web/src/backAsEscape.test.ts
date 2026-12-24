import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";

// The module keeps one CloseWatcher and installs a window listener; keep its
// DOM and module mocks out of the shared test runner.
if (process.env.ROAMGATE_BACK_AS_ESCAPE_DOM_TEST !== "1") {
  test("Back as Esc in an isolated runtime", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, ROAMGATE_BACK_AS_ESCAPE_DOM_TEST: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(code).toBe(0);
  }, 15_000);
} else {
  await registerDomTests();
}

async function registerDomTests() {
  const browser = new Window({ url: "http://localhost/" });
  for (const [key, value] of Object.entries({
    window: browser,
    document: browser.document,
    HTMLElement: browser.HTMLElement,
    KeyboardEvent: browser.KeyboardEvent,
  }))
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
    });
  afterAll(() => browser.happyDOM.abort());

  // Fake CloseWatcher: the test plays the browser's Back by closing the newest.
  class FakeWatcher {
    destroyed = false;
    listeners: (() => void)[] = [];
    constructor() {
      watchers.push(this);
    }
    addEventListener(_type: "close", listener: () => void) {
      this.listeners.push(listener);
    }
    destroy() {
      this.destroyed = true;
    }
    close() {
      // A closed watcher is spent, like a destroyed one.
      this.destroyed = true;
      for (const listener of this.listeners) listener();
    }
  }
  let watchers: FakeWatcher[] = [];
  Object.defineProperty(globalThis, "CloseWatcher", {
    value: FakeWatcher,
    configurable: true,
  });
  const live = () => watchers.filter((watcher) => !watcher.destroyed);

  let layers = 0;
  const layerListeners = new Set<() => void>();
  mock.module("./systemBack", () => ({
    systemBackLayerCount: () => layers,
    subscribeSystemBackLayers: (listener: () => void) => {
      layerListeners.add(listener);
      return () => layerListeners.delete(listener);
    },
  }));
  const setLayers = async (count: number) => {
    layers = count;
    for (const listener of layerListeners) listener();
    await flush();
  };
  let coarse = true;
  mock.module("./layoutPreferences", () => ({
    isTouchFirst: () => coarse,
    subscribeLayout: () => () => {},
  }));
  // Watcher changes settle in a microtask.
  const flush = () => Promise.resolve();

  const { registerBackAsEscape } = await import("./backAsEscape");

  let releases: (() => void)[] = [];
  beforeEach(async () => {
    for (const release of releases) release();
    await flush();
    releases = [];
    watchers = [];
    coarse = true;
    layers = 0;
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.innerHTML = "";
  });
  const register = async (onEscape: () => void) => {
    releases.push(registerBackAsEscape(onEscape));
    await flush();
  };

  test("Back sends Esc to the newest terminal and stays armed", async () => {
    const sent: string[] = [];
    await register(() => sent.push("first"));
    await register(() => sent.push("second"));
    expect(live()).toHaveLength(1);

    live()[0]!.close();
    expect(sent).toEqual(["second"]);
    expect(live()).toHaveLength(1);
    live()[0]!.close();
    expect(sent).toEqual(["second", "second"]);
  });

  test("a mouse-first screen keeps Back as Back", async () => {
    coarse = false;
    await register(() => {});
    expect(live()).toHaveLength(0);
  });

  test("open system Back layers own Back until they close", async () => {
    await register(() => {});
    expect(live()).toHaveLength(1);
    await setLayers(1);
    expect(live()).toHaveLength(0);
    await setLayers(0);
    expect(live()).toHaveLength(1);
  });

  test("releasing the last terminal disarms Back", async () => {
    await register(() => {});
    releases.pop()!();
    await flush();
    expect(live()).toHaveLength(0);
  });

  test("a focused text field gets the Esc instead of the terminal", async () => {
    const sent: string[] = [];
    await register(() => sent.push("terminal"));
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const keys: string[] = [];
    input.addEventListener("keydown", (event) =>
      keys.push((event as KeyboardEvent).key),
    );

    live()[0]!.close();
    expect(keys).toEqual(["Escape"]);
    expect(sent).toEqual([]);
  });

  test("a focused button still sends Esc to the terminal", async () => {
    const sent: string[] = [];
    await register(() => sent.push("terminal"));
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    live()[0]!.close();
    expect(sent).toEqual(["terminal"]);
  });

  test("an open popup gets the Esc instead of the terminal behind it", async () => {
    const sent: string[] = [];
    await register(() => sent.push("terminal"));
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    const keys: string[] = [];
    document.addEventListener("keydown", (event) =>
      keys.push((event as KeyboardEvent).key),
    );

    live()[0]!.close();
    expect(keys).toEqual(["Escape"]);
    expect(sent).toEqual([]);
  });

  test("the close after a real Esc key is not sent twice", async () => {
    const sent: string[] = [];
    await register(() => sent.push("terminal"));
    const event = new KeyboardEvent("keydown", { key: "Escape" });
    Object.defineProperty(event, "isTrusted", { value: true });
    window.dispatchEvent(event);

    live()[0]!.close();
    expect(sent).toEqual([]);
    expect(live()).toHaveLength(1);
  });
}
