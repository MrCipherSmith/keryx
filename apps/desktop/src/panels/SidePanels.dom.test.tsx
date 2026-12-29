import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { BrowserEvent, BrowserTab, PickedElement, PtyTab } from "../platform/panels";

// The host side and xterm are replaced: this checks the panel's wiring, not the PTY. bun's module
// mocks hold for the whole test run, so every export other files import is stubbed too.
const calls: Array<[string, ...unknown[]]> = [];
let tabs: PtyTab[] = [];
let nextId = 1;
// The host sends browser events to every listener in the window.
const browserListeners = new Set<(e: BrowserEvent) => void>();
const browserEvent = (e: object) => {
  for (const listener of browserListeners) listener({ sessionId: null, ...e } as BrowserEvent);
};
let waitForBrowserList: (() => Promise<void>) | null = null;
let pickedElement: PickedElement | null = null;
let openGate: Promise<void> | null = null;
const browserTabs = new Map<string, BrowserTab[]>();
// The engine the next browser panel starts on, and Chrome's sign-in the host offers for a page.
let engineNow = "webkit";
let hintOffer: unknown = null;
// The user's Chrome: what connecting answers, and the panel's handler for its status changes.
let chromeConnect: () => Promise<unknown> = async () => ({ connected: true, version: "Chrome/159.0.8154.59", tabs: 0 });
let userChromeEvent: ((s: unknown) => void) | null = null;
const tab = (id: number, running = true): PtyTab => ({ id, title: "zsh", owner: "user", cwd: "/p", running, exitCode: null });

mock.module("../platform/panels", () => ({
  ptyList: async () => (calls.push(["list"]), tabs),
  ptyOpen: async (cwd: string) => {
    calls.push(["open", cwd]);
    const t = tab(nextId++);
    tabs = [...tabs, t];
    return t;
  },
  ptyOpenRun: async (cwd: string, argv: string[], title: string, _cols: number, _rows: number, sessionId: string | null = null) => {
    calls.push(["openrun", cwd, argv, title, sessionId]);
    const t = { ...tab(nextId++), title };
    tabs = [...tabs, t];
    return t;
  },
  ptyOpenCommand: async (cwd: string, command: string, title: string) => {
    calls.push(["opencommand", cwd, command, title]);
    const t = { ...tab(nextId++), title };
    tabs = [...tabs, t];
    return t;
  },
  ptyTail: async () => ({ text: "", truncated: false }),
  onPtyExit: async () => () => {},
  ptyWrite: async (id: number, data: string) => void calls.push(["write", id, data]),
  ptyClose: async (id: number) => void calls.push(["close", id]),
  ptyResize: async () => {},
  ptyAttach: async () => tab(0),
  onAgentTerminal: async () => () => {},
  onBrowserEvent: async (h: (e: BrowserEvent) => void) => {
    browserListeners.add(h);
    return () => void browserListeners.delete(h);
  },
  browserEngine: async () => engineNow,
  onConsent: async () => () => {},
  onConsentClosed: async () => () => {},
  browserConsentAnswer: async () => {},
  browserList: async (sessionId?: string | null) => {
    await waitForBrowserList?.();
    return sessionId ? browserTabs.get(sessionId) ?? [] : [];
  },
  browserOpen: async (cwd: string, url: string, sessionId?: string | null) => {
    calls.push(sessionId ? ["bopen", cwd, url, sessionId] : ["bopen", cwd, url]);
    if (openGate) await openGate;
    const t = { id: 9, url: "http://localhost:3000/", title: "", loading: true, active: true };
    if (sessionId) browserTabs.set(sessionId, [t]);
    return t;
  },
  browserNavigate: async (id: number, url: string, sessionId?: string | null) =>
    void calls.push(sessionId ? ["bnav", id, url, sessionId] : ["bnav", id, url]),
  browserGo: async (id: number, action: string) => void calls.push(["bgo", id, action]),
  browserClose: async () => {},
  browserSelect: async () => {},
  browserLayout: async (bounds: unknown, visible: boolean, sessionId?: string | null) => void calls.push(["layout", bounds, visible, sessionId]),
  browserFrames: async () => {},
  browserFrame: async () => new ArrayBuffer(0),
  browserInput: async () => {},
  browserDialogAnswer: async (id: number, accept: boolean, text?: string, sessionId?: string | null) =>
    void calls.push(sessionId ? ["answer", id, accept, text, sessionId] : ["answer", id, accept, text]),
  browserSelectPick: async (id: number, index: number | null) => void calls.push(["pick", id, index]),
  browserShowDownload: async (path: string, sessionId?: string | null) =>
    void calls.push(sessionId ? ["reveal", path, sessionId] : ["reveal", path]),
  browserRunStop: async (run: number) => void calls.push(["stop", run]),
  browserResize: async (id: number, size: [number, number] | null, sessionId?: string | null) => void calls.push(["size", id, size, sessionId]),
  browserRecording: async () => new ArrayBuffer(0),
  browserShowRecording: async () => {},
  browserPickerSet: async (id: number, value: string | null) => void calls.push(["picked", id, value]),
  userChromeStatus: async () => ({ connected: false, version: null, tabs: 0 }),
  userChromeConnect: async () => (calls.push(["chrome-connect"]), chromeConnect()),
  userChromeDisconnect: async () => void calls.push(["chrome-disconnect"]),
  userChromeOpenSettings: async () => void calls.push(["chrome-settings"]),
  onUserChrome: async (h: (s: unknown) => void) => ((userChromeEvent = h), () => {}),
  browserPick: async (id: number, sessionId?: string | null) => {
    calls.push(["pick-element", id, sessionId]);
    return pickedElement;
  },
  browserPickCancel: async () => {},
  isPicked: (r: unknown) => typeof r === "object" && r !== null,
  cookieProfiles: async () => [],
  cookieScan: async () => [],
  cookieImport: async (profile: string, domains: string[]) => (calls.push(["import", profile, domains]), { imported: 3, skipped: 0 }),
  cookieHint: async (url: string) => (calls.push(["hint", url]), hintOffer),
  browserEngineRetry: async (sessionId?: string | null) => (calls.push(["retry", sessionId ?? null]), "chromium"),
  panelMcpServers: async () => [],
  discardPanelMcpScope: async () => {},
  closePanelSession: async () => {},
}));
mock.module("./TermView", () => ({
  TermView: ({ id, active }: { id: number; active: boolean }) => {
    const React = require("react") as typeof import("react");
    return React.createElement("div", { "data-term": id, hidden: !active });
  },
}));

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let TerminalPanel: typeof import("./TerminalPanel").TerminalPanel;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let bus: typeof import("./panelBus");
let browser: typeof import("./BrowserPanel");
let useBrowserActivity: typeof import("./browserActivity").useBrowserActivity;

function StandaloneBrowser(props: Omit<Parameters<typeof browser.BrowserPanel>[0], "activity">) {
  const activity = useBrowserActivity(props.cwd, props.sessionId ?? null);
  return createElement(browser.BrowserPanel, { ...props, activity });
}

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  TerminalPanel = (await import("./TerminalPanel")).TerminalPanel;
  ToastProvider = (await import("../components/Toasts")).ToastProvider;
  bus = await import("./panelBus");
  browser = await import("./BrowserPanel");
  ({ useBrowserActivity } = await import("./browserActivity"));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

test("the panel opens a first tab in the project; each Run opens a tab of its own and types into none", async () => {
  await act(() => root.render(createElement(ToastProvider, null, createElement(TerminalPanel, { cwd: "/proj" }))));
  await flush();
  expect(calls).toContainEqual(["open", "/proj"]);
  expect(host.querySelectorAll("[data-term]").length).toBe(1);

  await act(async () => bus.runInTerminal("bun test"));
  await flush();
  expect(calls).toContainEqual(["opencommand", "/proj", "bun test", "bun test"]);
  expect(host.querySelector('[data-term="2"]')!.hasAttribute("hidden")).toBe(false);

  // A second Run is a second tab, also while the first one still runs.
  await act(async () => bus.runInTerminal("ls"));
  await flush();
  expect(calls).toContainEqual(["opencommand", "/proj", "ls", "ls"]);
  expect(host.querySelectorAll("[data-term]").length).toBe(3);
  expect(calls.some((c) => c[0] === "write")).toBe(false);

  // TP-002: New terminal opens a shell tab of its own and makes it the active one; the run tabs stay, hidden.
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!.click());
  await flush();
  expect(calls.filter((c) => c[0] === "open")).toEqual([["open", "/proj"], ["open", "/proj"]]);
  expect(host.querySelectorAll("[data-term]").length).toBe(4);
  expect(host.querySelector('[data-term="4"]')!.hasAttribute("hidden")).toBe(false);
  for (const id of [1, 2, 3]) expect(host.querySelector(`[data-term="${id}"]`)!.hasAttribute("hidden")).toBe(true);

  // Closing the active tab closes its PTY and activates the last remaining one.
  await act(async () => host.querySelectorAll<HTMLButtonElement>('button[aria-label="Close zsh"]')[1]!.click());
  await flush();
  expect(calls).toContainEqual(["close", 4]);
  expect(host.querySelector('[data-term="3"]')!.hasAttribute("hidden")).toBe(false);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close ls"]')!.click());
  await flush();
  expect(calls).toContainEqual(["close", 3]);
  expect(host.querySelectorAll("[data-term]").length).toBe(2);
  expect(host.querySelector('[data-term="2"]')!.hasAttribute("hidden")).toBe(false);
});

test("reopening the panel reattaches to running tabs instead of starting a shell", async () => {
  await act(() => root.render(createElement("div")));
  calls.length = 0;
  tabs = [tab(7)];
  await act(() => root.render(createElement(ToastProvider, null, createElement(TerminalPanel, { cwd: "/proj" }))));
  await flush();
  expect(calls.some((c) => c[0] === "open")).toBe(false);
  expect(host.querySelector('[data-term="7"]')).not.toBeNull();
});

test("Terminal restores the originating session's selection and keeps project tabs shared", async () => {
  await act(() => root.render(null));
  tabs = [{ ...tab(71), title: "Project setup" }, { ...tab(72), title: "A", sessionId: "a" }, { ...tab(73), title: "B", sessionId: "b" }];
  const render = (sessionId: string) => act(() => root.render(createElement(ToastProvider, null,
    createElement(TerminalPanel, { cwd: "/proj", sessionId }))));
  const labels = () => Array.from(host.querySelectorAll('[role="tab"]'), (node) => node.textContent);
  const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  await render("a");
  expect(labels()).toEqual(["Project setup", "A"]);
  await render("b");
  expect(labels()).toEqual(["Project setup", "B"]);
  const background = { ...tab(74), title: "Background A", sessionId: "a" };
  await act(() => bus.showTerminalTab(background));
  expect(selected()).toBe("B");
  await render("a");
  expect(selected()).toBe("Background A");
});

test("the browser opens a tab from the address bar, then navigates that tab", async () => {
  await act(() => root.render(createElement("div")));
  calls.length = 0;
  await act(() => root.render(createElement(StandaloneBrowser, { cwd: "/proj", visible: true })));
  await flush();
  const addr = host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
  const form = host.querySelector<HTMLFormElement>("form.browser-bar")!;
  const type = async (v: string) => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(addr, v);
      addr.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => form.requestSubmit());
    await flush();
  };
  await type("localhost:3000");
  expect(calls).toContainEqual(["bopen", "/proj", "localhost:3000"]);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("localhost:3000");
  await type("localhost:3000/about");
  expect(calls).toContainEqual(["bnav", 9, "localhost:3000/about"]);
});

async function renderBrowser() {
  await act(() => root.render(createElement("div")));
  calls.length = 0;
  await act(() => root.render(createElement(StandaloneBrowser, { cwd: "/proj", visible: true })));
  await flush();
  return {
    addr: host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!,
    form: host.querySelector<HTMLFormElement>("form.browser-bar")!,
  };
}

async function typeInto(addr: HTMLInputElement, v: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(addr, v);
    addr.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("session changes ignore off-session events and late opens, then restore the original tab", async () => {
  const render = async (sessionId: string) => {
    await act(() => root.render(createElement(StandaloneBrowser, { cwd: "/proj", visible: true, sessionId })));
    await flush();
  };
  await act(() => root.render(createElement("div")));
  let release = () => {};
  openGate = new Promise<void>((r) => (release = r));
  try {
    await render("a");
    await typeInto(host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!, "localhost:3000");
    await act(() => host.querySelector<HTMLFormElement>("form.browser-bar")!.requestSubmit());
    expect(calls).toContainEqual(["bopen", "/proj", "localhost:3000", "a"]);

    const oldHandlers = [...browserListeners];
    await render("b");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!.value).toBe("");
    expect(calls.filter((c) => c[0] === "layout").at(-1)).toEqual(["layout", null, false, "b"]);
    await act(() => {
      release();
      const update: BrowserEvent = { kind: "tab", sessionId: "a", tab: { id: 9, url: "http://localhost:3000/", title: "A", loading: false, active: true } };
      for (const handler of oldHandlers) handler(update);
      browserEvent(update);
      browserEvent({ ...update, sessionId: null });
    });
    await flush();
    expect(host.querySelector('[role="tab"]')).toBeNull();

    await render("a");
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("localhost:3000");
  } finally {
    await act(async () => release());
    openGate = null;
    browserTabs.clear();
  }
});

const browserTab = (id: number, title: string): BrowserTab => ({ id, title, url: "http://localhost:3000/", loading: false, active: true });

async function mountBrowserSidePanel() {
  await act(() => root.render(null));
  calls.length = 0;
  const { SidePanel } = await import("./SidePanel");
  const { setPrefs, getPrefs } = await import("../lib/prefs");
  const { setSessionSideMeta, getSessionSideMeta } = await import("./sideSlots");
  const previousMeta = getSessionSideMeta();
  const previousGroup = getPrefs().sidePanel;
  await act(() => {
    setPrefs({ sidePanel: null });
    root.render(createElement(SidePanel, { cwd: "/proj", minWidth: 200, maxWidth: 500 }));
  });
  return {
    setGroup: (group: ReturnType<typeof getPrefs>["sidePanel"]) => act(() => setPrefs({ sidePanel: group })),
    showSession: (sessionId: string) => act(() => setSessionSideMeta({ ...previousMeta, sessionId })),
    cleanup: () => act(() => {
      root.render(null);
      setPrefs({ sidePanel: previousGroup });
      setSessionSideMeta(previousMeta);
      browserTabs.clear();
    }),
    getGroup: () => getPrefs().sidePanel,
  };
}

test("SidePanel uses the bound browser scope while sending element picks to the ACP composer", async () => {
  const { bindPanelSessionScope } = await import("./panelSessionScope");
  const { picksOf, clearPicks } = await import("./elementPicks");
  const raw = "raw-acp-id";
  const scope = "new:browser-registration";
  bindPanelSessionScope(raw, scope);
  const side = await mountBrowserSidePanel();
  const t = browserTab(21, "Agent tab");
  browserTabs.set(scope, [t]);
  pickedElement = {
    url: t.url, title: t.title, tag: "button", selector: "#save", role: "button", name: "Save", text: "Save",
    attributes: {}, html: "<button>Save</button>", styles: {}, components: [],
    rect: { x: 0, y: 0, width: 20, height: 10 }, viewport: { width: 800, height: 500, scale: 1 },
  };
  try {
    await side.showSession(raw);
    await act(async () => browserEvent({ kind: "show", id: t.id, sessionId: scope }));
    expect(side.getGroup()).toBe("browser");
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Agent tab");
    await act(async () => button("Pick an element")?.click());
    expect(calls).toContainEqual(["pick-element", t.id, scope]);
    expect(picksOf("/proj", raw).map((p) => p.selector)).toEqual(["#save"]);
    expect(picksOf("/proj", scope)).toEqual([]);
    await act(() => button("New browser tab")?.click());
    await typeInto(host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!, "localhost:4000");
    await act(() => host.querySelector<HTMLFormElement>("form.browser-bar")?.requestSubmit());
    expect(calls).toContainEqual(["bopen", "/proj", "localhost:4000", scope]);
  } finally {
    clearPicks("/proj", undefined, raw);
    clearPicks("/proj", undefined, scope);
    pickedElement = null;
    await side.cleanup();
  }
});

test("pending dialogs and download progress stay with the owning browser scope", async () => {
  const side = await mountBrowserSidePanel();
  const a = "browser-a";
  const b = "browser-b";
  // Even coincident tab IDs must not mix state from different scopes.
  const t = browserTab(31, "Browser tab");
  browserTabs.set(a, [t]);
  browserTabs.set(b, [t]);
  const dialog = { kind: "dialog", id: t.id, dialog: "confirm", message: "Confirm for A?", defaultPrompt: "", sessionId: a };
  const path = "/downloads/report-a.pdf";
  const download = { kind: "download", id: t.id, file: "report-a.pdf", state: "started", path: null, sessionId: a };
  try {
    await side.showSession(a);
    await side.setGroup("browser");
    await act(async () => browserEvent(download));
    expect(host.textContent).toContain("Downloading report-a.pdf");
    await side.showSession(b);
    await act(async () => {
      browserEvent(dialog);
      browserEvent({ ...download, state: "completed", path });
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("report-a.pdf");
    await side.setGroup("session");
    await act(async () => browserEvent({ kind: "show", id: t.id, sessionId: a }));
    expect(side.getGroup()).toBe("session");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("report-a.pdf");

    await side.showSession(a);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await side.setGroup("browser");
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Confirm for A?");
    expect(host.textContent).toContain("Saved report-a.pdf to Downloads.");
    await act(() => button("OK")?.click());
    await act(() => button("Show in Finder")?.click());
    expect(calls).toContainEqual(["answer", t.id, true, undefined, a]);
    expect(calls).toContainEqual(["reveal", path, a]);

    await act(() => button("Dismiss download")?.click());
    await side.showSession(b);
    await act(async () => {
      browserEvent(dialog);
      browserEvent({ kind: "dialogClosed", id: t.id, sessionId: a });
    });
    await side.showSession(a);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("report-a.pdf");
  } finally {
    await side.cleanup();
  }
});

test("the agent's test shows its step and a Stop in the bar's place, on its own tab only", async () => {
  const side = await mountBrowserSidePanel();
  const sessionId = "tested";
  browserTabs.set(sessionId, [browserTab(51, "Tested"), { ...browserTab(52, "Other"), active: false }]);
  const step = { kind: "runStep", id: 51, run: 7, step: 1, of: 3, title: "click button \"Save\"", sessionId };
  try {
    await side.showSession(sessionId);
    // Begun while the browser is not on screen.
    await act(async () => browserEvent(step));
    await side.setGroup("browser");
    const strip = () => host.querySelector('[aria-label="Browser test"]');
    expect(strip()?.textContent).toContain("Step 1 of 3");
    expect(host.querySelector("form.browser-bar")).toBeNull();
    await act(async () => browserEvent({ ...step, step: 2, title: "expect: text \"Saved\"" }));
    expect(strip()?.textContent).toContain("Step 2 of 3expect: text \"Saved\"");
    await act(() => button("Stop")?.click());
    expect(calls).toContainEqual(["stop", 7]);
    expect(button("Stopping…")?.disabled).toBe(true);
    await act(() => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === "Other")?.click());
    expect(strip()).toBeNull();
    await act(async () => browserEvent({ kind: "runEnded", id: 51, run: 7, sessionId }));
    await act(() => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === "Tested")?.click());
    expect(strip()).toBeNull();
    expect(host.querySelector("form.browser-bar")).not.toBeNull();
  } finally {
    await side.cleanup();
  }
});

test("the page size menu gives the tab a size and the panel's again, on Chromium only", async () => {
  const side = await mountBrowserSidePanel();
  const sessionId = "sized";
  const t = browserTab(61, "Sized");
  browserTabs.set(sessionId, [t]);
  const item = (text: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((i) => i.textContent?.includes(text));
  try {
    await side.showSession(sessionId);
    await side.setGroup("browser");
    await act(async () => browserEvent({ kind: "engine", engine: "webkit" }));
    expect(host.querySelector('[aria-label^="Page size"]')).toBeNull();
    await act(async () => browserEvent({ kind: "engine", engine: "chromium" }));
    await act(() => button("Page size: the panel's")?.click());
    await act(() => item("Phone")?.click());
    expect(calls).toContainEqual(["size", 61, [390, 844], sessionId]);
    await act(async () => browserEvent({ kind: "tab", tab: { ...t, size: [390, 844] }, sessionId }));
    await act(() => button("Page size: 390 × 844")?.click());
    expect(item("Phone")?.getAttribute("aria-checked")).toBe("true");
    await act(() => item("Fit the panel")?.click());
    expect(calls).toContainEqual(["size", 61, null, sessionId]);
  } finally {
    await side.cleanup();
  }
});

test("restoring tabs is not an empty browser and cannot open a tab on Enter", async () => {
  await act(() => root.render(null));
  calls.length = 0;
  const sessionId = "slow-browser";
  browserTabs.set(sessionId, [browserTab(41, "Restored tab")]);
  let release = () => {};
  const listing = new Promise<void>((resolve) => { release = resolve; });
  waitForBrowserList = () => listing;
  try {
    await act(() => root.render(createElement(StandaloneBrowser, { cwd: "/proj", visible: true, sessionId })));
    const addr = host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const form = host.querySelector<HTMLFormElement>("form.browser-bar")!;
    await typeInto(addr, "localhost:4000");
    await act(() => form.requestSubmit());
    expect(calls.some(([command]) => command === "bopen")).toBe(false);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Restoring browser tabs");
    expect(host.textContent).not.toContain("Type a local dev server address");
    expect(addr.disabled).toBe(true);
    await act(async () => release());
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Restored tab");
    expect(addr.disabled).toBe(false);
    await typeInto(addr, "localhost:4000");
    await act(() => form.requestSubmit());
    expect(calls).toContainEqual(["bnav", 41, "localhost:4000", sessionId]);
  } finally {
    await act(async () => release());
    waitForBrowserList = null;
    browserTabs.clear();
  }
});

test("a click into the address bar selects the whole address, and the page's events never replace a draft", async () => {
  const { addr, form } = await renderBrowser();
  await typeInto(addr, "localhost:3000");
  await act(async () => form.requestSubmit());
  await flush();
  expect(addr.value).toBe("http://localhost:3000/");

  // The click's release would put the caret at the click point; the whole address stays selected.
  await act(async () => {
    addr.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    addr.focus();
    addr.setSelectionRange(5, 5);
    addr.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  });
  expect([addr.selectionStart, addr.selectionEnd]).toEqual([0, addr.value.length]);

  await typeInto(addr, "github.com/login");
  await act(async () => browserEvent({ kind: "tab", tab: { id: 9, url: "http://localhost:3000/next", title: "Next", loading: false, active: true } }));
  await flush();
  expect(addr.value).toBe("github.com/login");
});

test("Enter hands the bar back to the page, and a second Enter while the tab opens opens no second tab", async () => {
  let release = () => {};
  openGate = new Promise<void>((r) => (release = r));
  const { addr, form } = await renderBrowser();
  await act(async () => addr.focus());
  await typeInto(addr, "github.com/login");
  await act(async () => form.requestSubmit());
  await flush();
  expect(document.activeElement).not.toBe(addr);
  // While the tab opens the bar keeps showing what was typed.
  expect(addr.value).toBe("github.com/login");
  await act(async () => form.requestSubmit());
  await flush();
  expect(calls.filter((c) => c[0] === "bopen")).toEqual([["bopen", "/proj", "github.com/login"]]);
  openGate = null;
  await act(async () => release());
  await flush();
  expect(addr.value).toBe("http://localhost:3000/");
});

test("browser tab labels and updates", () => {
  const t = { id: 1, url: "http://localhost:5173/x", title: "", loading: false, active: false };
  expect(browser.tabLabel(t)).toBe("localhost:5173");
  expect(browser.tabLabel({ ...t, title: " App " })).toBe("App");
  const list = browser.applyBrowserTab([t], { ...t, title: "Loaded" });
  expect(list).toHaveLength(1);
  expect(list[0]!.title).toBe("Loaded");
  expect(browser.applyBrowserTab(list, { ...t, id: 2 })).toHaveLength(2);
});

test("only named sites are asked about a Chrome sign-in, and only loopback pages are a remote's own", () => {
  expect(browser.hintSite("https://github.com/login")).toBe("github.com");
  expect(browser.hintSite("https://Gist.GitHub.com/x")).toBe("gist.github.com");
  for (const local of ["http://localhost:5173/", "http://app.localhost/", "http://127.0.0.1:3000/", "http://[::1]:8080/", "http://192.168.1.4/", "http://dev.test/", "about:blank", "nonsense"]) {
    expect(browser.hintSite(local)).toBeNull();
  }
  expect(browser.isLoopback("http://localhost:5173/")).toBe(true);
  expect(browser.isLoopback("http://127.0.0.1:3000/")).toBe(true);
  expect(browser.isLoopback("http://[::1]:3000/")).toBe(true);
  expect(browser.isLoopback("https://github.com/")).toBe(false);
});

const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text) || b.getAttribute("aria-label") === text);
const page = (url: string) => ({ kind: "tab", tab: { id: 9, url, title: "", loading: false, active: true } });
// Past the panel's short wait before it asks the host about a page.
const settle = () => act(() => new Promise((r) => setTimeout(r, 450)));

test("Chrome's sign-in for a page's site is offered once it loads, copied on request, and not offered again once declined", async () => {
  engineNow = "chromium";
  hintOffer = { profile: "Default", profileName: "Personal", domains: ["github.com"], missing: 1 };
  try {
    await renderBrowser();
    await act(async () => browserEvent(page("https://github.com/login")));
    await settle();
    expect(calls).toContainEqual(["hint", "https://github.com/login"]);
    expect(host.querySelector(".browser-note")!.textContent).toContain("Chrome (Personal) is signed in to github.com");

    await act(async () => button("Use Chrome's sign-in")!.click());
    await flush();
    expect(calls).toContainEqual(["import", "Default", ["github.com"]]);
    expect(calls).toContainEqual(["bgo", 9, "reload"]);
    expect(host.querySelector(".browser-note")!.textContent).toContain("Copied Chrome's sign-in to github.com (Personal): 3 cookies");
    await act(async () => button("Dismiss")!.click());
    expect(host.querySelector(".browser-note")).toBeNull();

    // A local page is never asked about.
    calls.length = 0;
    await act(async () => browserEvent(page("http://localhost:5173/")));
    await settle();
    expect(calls.some((c) => c[0] === "hint")).toBe(false);

    // Declined: the site is not asked about again for the rest of the run.
    await act(async () => browserEvent(page("https://github.com/")));
    await settle();
    await act(async () => button("Not now for github.com")!.click());
    expect(host.querySelector(".browser-note")).toBeNull();
    calls.length = 0;
    await act(async () => browserEvent(page("http://localhost:5173/")));
    await act(async () => browserEvent(page("https://github.com/login")));
    await settle();
    expect(calls.some((c) => c[0] === "hint")).toBe(false);
  } finally {
    engineNow = "webkit";
    hintOffer = null;
  }
});

test("when Chrome cannot start the panel says why, also after a session switch, and Try Chrome again decides the engine anew", async () => {
  await renderBrowser();
  await act(async () => browserEvent({ kind: "engine", engine: "webkit", reason: "Chrome could not start: No Chrome is installed" }));
  await flush();
  expect(host.querySelector(".browser-note")!.textContent).toContain("Chrome could not start: No Chrome is installed");
  // The engine is the project's: another session's panel (a new incarnation) still says why.
  await act(() => root.render(createElement(StandaloneBrowser, { cwd: "/proj", visible: true, sessionId: "engine-other" })));
  await flush();
  expect(host.querySelector(".browser-note")!.textContent).toContain("Chrome could not start: No Chrome is installed");
  await act(async () => button("Try Chrome again")!.click());
  await flush();
  expect(calls).toContainEqual(["retry", "engine-other"]);
  expect(host.querySelector(".browser-note")).toBeNull();
});

test("a page's prompt is asked in the app under its tab's site; a select's menu and the cursor come from the host", async () => {
  engineNow = "chromium";
  try {
    await renderBrowser();
    await act(async () => browserEvent(page("https://example.com/form")));
    await flush();

    await act(async () => browserEvent({ kind: "dialog", id: 9, dialog: "prompt", message: "Your name?", defaultPrompt: "Ann" }));
    await flush();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h2")!.textContent).toBe("example.com says");
    expect(dialog.textContent).toContain("Your name?");
    expect(dialog.querySelector<HTMLInputElement>("input")!.value).toBe("Ann");
    await act(async () => button("OK")!.click());
    await flush();
    expect(calls).toContainEqual(["answer", 9, true, "Ann"]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => browserEvent({ kind: "select", id: 9, options: [{ label: "One", disabled: false, group: "" }, { label: "Two", disabled: false, group: "" }], selected: 0 }));
    await flush();
    const options = [...host.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["One", "Two"]);
    await act(async () => options[1]!.click());
    await flush();
    expect(calls).toContainEqual(["pick", 9, 1]);
    expect(host.querySelector('[role="listbox"]')).toBeNull();

    await act(async () => browserEvent({ kind: "cursor", id: 9, cursor: "pointer" }));
    await flush();
    expect(host.querySelector<HTMLCanvasElement>("canvas")!.style.cursor).toBe("pointer");
  } finally {
    engineNow = "webkit";
  }
});

test("a page's color picker is drawn by the app and its value goes back to the tab", async () => {
  engineNow = "chromium";
  try {
    await renderBrowser();
    await act(async () => browserEvent(page("https://example.com/theme")));
    await flush();
    await act(async () => browserEvent({ kind: "picker", id: 9, input: "color", value: "#336699", min: "", max: "", step: "" }));
    await flush();
    const field = host.querySelector<HTMLInputElement>('[aria-label="Choose a value for the page"] input')!;
    expect([field.type, field.value]).toEqual(["color", "#336699"]);
    calls.length = 0;
    await act(async () => button("OK")!.click());
    await flush();
    expect(calls).toContainEqual(["picked", 9, "#336699"]);
    expect(host.querySelector(".chrome-picker")).toBeNull();
  } finally {
    engineNow = "webkit";
  }
});

test("the user's Chrome is connected from the panel, and a refusal says how to turn remote debugging on", async () => {
  await renderBrowser();
  await act(async () => button("Let the agent use your Chrome")!.click());
  await flush();
  expect(calls).toContainEqual(["chrome-connect"]);
  expect(host.querySelector(".browser-note")!.textContent).toContain("The agent can now work in your own Chrome");
  expect(host.querySelector('button[aria-label="Stop letting the agent use your Chrome"]')!.getAttribute("aria-pressed")).toBe("true");

  // Chrome quits or drops the connection: the panel hears it.
  await act(async () => userChromeEvent!({ connected: false, version: null, tabs: 0 }));
  await flush();
  expect(host.querySelector('button[aria-label="Let the agent use your Chrome"]')!.getAttribute("aria-pressed")).toBe("false");

  // Remote debugging is off in Chrome: the refusal, and a way to the setting.
  chromeConnect = async () => {
    throw new Error("Chrome is not open to the agent yet.");
  };
  try {
    calls.length = 0;
    await act(async () => button("Let the agent use your Chrome")!.click());
    await flush();
    expect(host.querySelector(".browser-note")!.textContent).toContain("Chrome is not open to the agent yet.");
    await act(async () => button("Open Chrome's setting")!.click());
    await flush();
    expect(calls).toContainEqual(["chrome-settings"]);
  } finally {
    chromeConnect = async () => ({ connected: true, version: "Chrome/159.0.8154.59", tabs: 0 });
  }
});

test("the context menu lists what is under the pointer: a link's actions, the selection's, then the page's", () => {
  const labels = (at: { link: string | null; selection: boolean; editable: boolean }) => browser.contextMenuItems(at).map((i) => i.label);
  expect(labels({ link: null, selection: false, editable: false })).toEqual(["Back", "Forward", "Reload", "Pick element for the chat"]);
  expect(labels({ link: "https://example.com/", selection: true, editable: false }).slice(0, 4)).toEqual([
    "Open link in new tab",
    "Open link in Chrome",
    "Copy link address",
    "Copy",
  ]);
  expect(labels({ link: null, selection: true, editable: true }).slice(0, 2)).toEqual(["Cut", "Copy"]);
  // Nothing to cut without a selection.
  expect(labels({ link: null, selection: false, editable: true })).not.toContain("Cut");
});

test("the page's context menu runs its action on the tab, and a finished download can be shown in the Finder", async () => {
  engineNow = "chromium";
  try {
    await renderBrowser();
    await act(async () => browserEvent(page("https://example.com/docs")));
    await flush();
    await act(async () => browserEvent({ kind: "contextMenu", id: 9, link: null, selection: false, editable: false }));
    await flush();
    const items = [...host.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(items.map((o) => o.textContent)).toEqual(["Back", "Forward", "Reload", "Pick element for the chat"]);
    calls.length = 0;
    await act(async () => items[2]!.click());
    await flush();
    expect(calls).toContainEqual(["bgo", 9, "reload"]);
    expect(host.querySelector('[role="listbox"]')).toBeNull();

    await act(async () => browserEvent({ kind: "download", id: 9, file: "report.pdf", state: "started", path: null }));
    await flush();
    expect(host.querySelector(".browser-note")!.textContent).toContain("Downloading report.pdf");
    await act(async () => browserEvent({ kind: "download", id: 9, file: "report.pdf", state: "completed", path: "/Users/me/Downloads/report.pdf" }));
    await flush();
    expect(host.querySelector(".browser-note")!.textContent).toContain("Saved report.pdf to Downloads.");
    await act(async () => button("Show in Finder")!.click());
    await flush();
    expect(calls).toContainEqual(["reveal", "/Users/me/Downloads/report.pdf"]);
  } finally {
    engineNow = "webkit";
  }
});

test("a tab the app opens (/delegate) is added and focused, the panel opens on Terminal, and closing it is announced", async () => {
  await act(() => root.render(createElement("div")));
  calls.length = 0;
  tabs = [tab(20)];
  const prefs = await import("../lib/prefs");
  prefs.setPrefs({ sidePanel: null });
  await act(() => root.render(createElement(ToastProvider, null, createElement(TerminalPanel, { cwd: "/proj" }))));
  await flush();
  const closed: number[] = [];
  const off = bus.onTabClosed((id) => closed.push(id));
  const run: PtyTab = { id: 21, title: "Claude · fix the build", owner: "user", cwd: "/proj", running: true, exitCode: null };
  await act(async () => bus.showTerminalTab(run));
  await flush();
  expect(prefs.getPrefs().sidePanel).toBe("terminal");
  expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Claude · fix the build");
  expect(host.querySelector('[data-term="21"]')!.hasAttribute("hidden")).toBe(false);
  expect(host.querySelector('[data-term="20"]')!.hasAttribute("hidden")).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close Claude · fix the build"]')!.click());
  await flush();
  expect(closed).toEqual([21]);
  off();
});

test("a tab requested before the terminal panel listens is delivered when it does", async () => {
  await act(() => root.render(createElement("div")));
  const run: PtyTab = { id: 30, title: "Codex · x", owner: "user", cwd: "/p", running: true, exitCode: null };
  bus.showTerminalTab(run);
  const got: number[] = [];
  const off = bus.onShowTab((t) => got.push(t.id));
  expect(got).toEqual([30]);
  off();
});
