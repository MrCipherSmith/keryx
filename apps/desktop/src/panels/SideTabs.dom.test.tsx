import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { PtyTab } from "../platform/panels";
import type { Subagent } from "../session/activity";
import type { Item, SessionMark } from "../session/reducer";

// One right-hand panel with Terminal, Browser, Changes, Activity and Info tabs. The host side is replaced as in
// SidePanels.dom.test.tsx (bun's module mocks hold for the whole run, so every export is stubbed).
const tab = (id: number): PtyTab => ({ id, title: "zsh", owner: "user", cwd: "/p", running: true, exitCode: null });
/** Who listens for the agent's terminal tool (`panel://terminal`), to send them one. */
const agentTerminal = new Set<(t: PtyTab) => void>();
mock.module("../platform/panels", () => ({
  ptyList: async () => [],
  ptyOpen: async () => tab(1),
  ptyOpenRun: async () => tab(1),
  ptyOpenCommand: async () => tab(1),
  ptyTail: async () => ({ text: "", truncated: false }),
  onPtyExit: async () => () => {},
  ptyWrite: async () => {},
  ptyClose: async () => {},
  ptyResize: async () => {},
  ptyAttach: async () => tab(0),
  onAgentTerminal: async (h: (t: PtyTab) => void) => (agentTerminal.add(h), () => void agentTerminal.delete(h)),
  onBrowserEvent: async () => () => {},
  browserEngine: async () => "webkit",
  onConsent: async () => () => {},
  onConsentClosed: async () => () => {},
  browserConsentAnswer: async () => {},
  browserList: async () => [],
  browserOpen: async () => ({ id: 9, url: "http://localhost:3000/", title: "", loading: true, active: true }),
  browserNavigate: async () => {},
  browserGo: async () => {},
  browserClose: async () => {},
  browserSelect: async () => {},
  browserLayout: async () => {},
  browserFrames: async () => {},
  browserFrame: async () => new ArrayBuffer(0),
  browserInput: async () => {},
  browserDialogAnswer: async () => {},
  browserSelectPick: async () => {},
  browserShowDownload: async () => {},
  browserPickerSet: async () => {},
  userChromeStatus: async () => ({ connected: false, version: null, tabs: 0 }),
  userChromeConnect: async () => ({ connected: false, version: null, tabs: 0 }),
  userChromeDisconnect: async () => {},
  userChromeOpenSettings: async () => {},
  onUserChrome: async () => () => {},
  browserPick: async () => null,
  browserPickCancel: async () => {},
  isPicked: (r: unknown) => typeof r === "object" && r !== null,
  cookieProfiles: async () => [],
  cookieScan: async () => [],
  cookieImport: async () => ({ imported: 0, skipped: 0 }),
  cookieHint: async () => null,
  browserEngineRetry: async () => "webkit",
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
let React: typeof import("react");
let SessionView: typeof import("../session/SessionView").SessionView;
let prefs: typeof import("../lib/prefs");
let reducer: typeof import("../session/reducer");
let shell: typeof import("../shell/AppShell");
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let delegateBus: typeof import("../session/delegateBus");
let sideSlots: typeof import("./sideSlots");
let sideGroups: typeof import("./sideGroups");

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  SessionView = (await import("../session/SessionView")).SessionView;
  prefs = await import("../lib/prefs");
  reducer = await import("../session/reducer");
  shell = await import("../shell/AppShell");
  ToastProvider = (await import("../components/Toasts")).ToastProvider;
  delegateBus = await import("../session/delegateBus");
  sideSlots = await import("./sideSlots");
  sideGroups = await import("./sideGroups");
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await act(() => root.render(null));
  prefs.setPrefs({ sidePanel: null, sidePanelSub: { session: "overview", code: "changes", github: "pulls" }, sessionSidebar: false });
  sideSlots.setChangedFiles(0);
  sideSlots.setCodeBranch(null);
});

const click = (el: Element) => act(async () => void (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
/** A group's button on the strip, by group name; its accessible name may go on with a count ("Session, 2 running"). */
const groupBtn = (label: string) =>
  Array.from(document.querySelectorAll(".side-group-rail [aria-label]")).find((b) => {
    const name = b.getAttribute("aria-label")!;
    return name === label || name.startsWith(`${label}, `);
  })!;
const setGroup = (t: import("../lib/prefs").SideGroup | null, sub?: Record<string, string>) =>
  act(() => void prefs.setPrefs(t ? { sidePanel: t, ...(sub ? { sidePanelSub: { ...prefs.getPrefs().sidePanelSub, ...sub } } : {}) } : { sidePanel: null }));
const subTab = (label: string) => Array.from(document.querySelectorAll('.side-group-tabs [role="tab"]')).find((b) => b.textContent!.trim().startsWith(label))!;

const AGENT: Subagent = {
  id: "a1", label: "reviewer", status: "running", parentToolCallId: "call-7", detail: null, model: undefined, runtime: undefined,
  entries: [{ kind: "task", text: "Review the diff" }],
} as unknown as Subagent;
const ITEMS: Item[] = [
  { kind: "tool", id: 2, toolCallId: "call-7", title: "spawn_subagent", toolKind: "other", status: "in_progress", content: [], autoApproved: false, startedAt: 1, endedAt: null },
];

async function mount(over: { view?: "session" | "settings" | "flows"; onView?: (v: import("../shell/AppShell").View) => void; sessionId?: string | null; title?: string; usage?: import("../session/reducer").Usage; parentTurn?: number; subagents?: Subagent[]; items?: Item[]; host?: string; extensions?: string[]; note?: string; sessionSync?: import("../session/sessionSync").SessionSyncView; hubStore?: import("../session/hubSessions").HubSessions; sessions?: ReturnType<typeof import("../session/reducer").shownView>["sessions"]; marks?: Record<string, SessionMark>; loadSession?: (id: string) => Promise<boolean> } = {}) {
  const state = { ...reducer.shownView(reducer.initialState), phase: "ready" as const, sessionId: over.sessionId === undefined ? "s1" : over.sessionId, title: over.title ?? null, usage: over.usage ?? null, held: true, sessions: over.sessions ?? [], parentTurn: over.parentTurn ?? 0, items: over.items ?? [], subagents: over.subagents ?? [],
    ...(over.note ? { hubShare: { state: "off" as const, pending: false, note: over.note } } : {}),
    ...(over.sessionSync ? { sessionSync: over.sessionSync } : {}) };
  const s = new Proxy(
    { state, permissions: [], asks: [], extensions: over.extensions ?? [] as string[], ...(over.hubStore ? { hubSessions: { store: over.hubStore } } : {}), rpc: async () => ({}), fatal: null, marks: over.marks ?? {}, loadSession: over.loadSession, canOrganize: true, focusDelegateTerminal: () => false, refreshTasks: async () => {} },
    { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => {}) },
  );
  await act(() =>
    root.render(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(shell.AppShell, {
          cwd: "/p", recents: [], projects: ["/p"], live: [], view: over.view ?? "session", title: "Session",
          status: { tone: "ok", label: "Ready" }, flowsActive: 0, activity: "idle",
          onView: over.onView ?? (() => {}), onRemoveProject: () => {}, onOpenFolder: () => {}, onSwitchProject: () => {},
          onNewWindow: () => {}, onCloseProject: () => {}, onPalette: () => {},
          children: React.createElement(SessionView, {
            s: s as never, cwd: "/p", projectName: "p", ...(over.host ? { host: over.host } : {}), visible: (over.view ?? "session") === "session", sidePanelVisible: over.view !== "settings", onGoFlows: () => {}, onGoSettings: () => {}, narrow: false, onProviders: () => {},
          }),
        }),
      ),
    ),
  );
}

test("the side group strip lists Session, Code, Terminal and Browser (no GitHub in Stage 3)", async () => {
  await mount();
  expect(Array.from(document.querySelectorAll(".side-group-rail [aria-label]")).map((b) => b.getAttribute("aria-label"))).toEqual([
    "Session",
    "Code",
    "Terminal",
    "Browser",
  ]);
  await setGroup("terminal");
  expect(document.querySelectorAll(".activity-panel")).toHaveLength(0);
  expect(document.querySelector('.side-group-rail [aria-label="Terminal"]')!.getAttribute("aria-pressed")).toBe("true");
});

test("switching Session sub-tabs shows Agents and Overview in the same panel", async () => {
  await mount({ subagents: [AGENT] });
  await setGroup("browser");
  await click(groupBtn("Session"));
  expect(prefs.getPrefs().sidePanel).toBe("session");
  await setGroup("session", { session: "agents" });
  expect(document.querySelector(".side-panel .activity-panel")).not.toBeNull();
  expect(subTab("Agents")!.getAttribute("aria-selected")).toBe("true");
  // The chosen tab points at the pane that holds its content, and that pane is named by the tab.
  const agentsPane = document.getElementById(subTab("Agents").getAttribute("aria-controls")!)!;
  expect(agentsPane.getAttribute("data-slot")).toBe("session:agents");
  expect(agentsPane.getAttribute("role")).toBe("tabpanel");
  expect(agentsPane.getAttribute("aria-labelledby")).toBe(subTab("Agents").id);
  expect(groupBtn("Session").querySelector(".side-group-count")!.textContent).toBe("1");
  await click(subTab("Overview"));
  expect(prefs.getPrefs().sidePanelSub.session).toBe("overview");
  expect(document.querySelector(".side-panel .info-panel")).not.toBeNull();
  expect(document.getElementById(subTab("Overview").getAttribute("aria-controls")!)?.getAttribute("data-slot")).toBe("session:overview");
  expect(document.querySelector(".activity-panel")).toBeNull();
  await click(groupBtn("Terminal"));
  expect(document.querySelector(".info-panel")).toBeNull();
});

test("a group's count is part of its button's accessible name; the badge itself is hidden from screen readers (AC8)", async () => {
  await mount({ subagents: [AGENT, { ...AGENT, id: "a2", label: "tester" }] });
  const session = groupBtn("Session");
  expect(session.getAttribute("aria-label")).toBe("Session, 2 running");
  expect(session.querySelector(".side-group-count")!.textContent).toBe("2");
  expect(session.querySelector(".side-group-count")!.getAttribute("aria-hidden")).toBe("true");
  // The session view publishes git.changed through the same store; set it directly, as there is no git here.
  await act(() => sideSlots.setChangedFiles(5));
  expect(groupBtn("Code").getAttribute("aria-label")).toBe("Code, 5 changed files");
  expect(groupBtn("Terminal").getAttribute("aria-label")).toBe("Terminal");
});

test("the Code header names the branch the footer's git read found", async () => {
  await mount();
  await setGroup("code", { code: "changes" });
  const head = () => document.querySelector(".side-panel .side-group-head")!;
  expect(head().textContent).toBe("Code");
  // SessionView publishes gitHeadName(checkout.git) here; there is no git in this test, so publish it directly.
  await act(() => sideSlots.setCodeBranch("fix/parser"));
  expect(head().querySelector(".side-group-meta")?.textContent).toBe("fix/parser");
  await act(() => sideSlots.setCodeBranch(null));
  expect(head().querySelector(".side-group-meta")).toBeNull();
});

const TASKS = ["_keryx/tasks/list", "_keryx/tasks/output"];

test("a remembered Session · Tasks survives a mount where the session's extensions arrive late", async () => {
  await setGroup("session", { session: "tasks" });
  // The session starts with no extensions: Tasks is not offered yet, so the panel shows Overview for now.
  await mount({ extensions: [] });
  expect(subTab("Tasks")).toBeUndefined();
  expect(subTab("Overview")!.getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector(".side-panel .info-panel")).not.toBeNull();
  expect(prefs.getPrefs().sidePanelSub.session).toBe("tasks");
  // The extensions arrive: the remembered sub-tab comes back, in the panel and in the session view's portal alike.
  await mount({ extensions: TASKS });
  expect(subTab("Tasks")!.getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector('.side-panel .activity-panel[aria-label="Tasks"]')).not.toBeNull();
  expect(document.querySelector(".info-panel")).toBeNull();
  expect(prefs.getPrefs().sidePanelSub.session).toBe("tasks");
});

/** Waits for a lazily loaded pane (Terminal, Browser, Files) to render. */
async function until<T extends Element>(find: () => T | null): Promise<T | null> {
  for (let i = 0; i < 50 && !find(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  return find();
}

test("Files keeps its search across groups: Code · Files, Terminal, Code · Files; Changes alone never starts it", async () => {
  await mount();
  await setGroup("code", { code: "changes" });
  const filesPanel = () => document.querySelector<HTMLElement>('.side-panel [data-testid="files-panel"]');
  expect(filesPanel()).toBeNull();
  await click(subTab("Files"));
  expect(prefs.getPrefs().sidePanelSub.code).toBe("files");
  const files = (await until(filesPanel))!;
  const search = files.querySelector<HTMLInputElement>('input[aria-label="Search files"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "parser");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(search.value).toBe("parser");
  await click(groupBtn("Terminal"));
  expect(prefs.getPrefs().sidePanel).toBe("terminal");
  expect(files.isConnected).toBe(true);
  expect(files.closest<HTMLElement>(".side-pane")!.hidden).toBe(true);
  await click(groupBtn("Code"));
  expect(filesPanel()).toBe(files);
  expect(files.closest<HTMLElement>(".side-pane")!.hidden).toBe(false);
  expect(search.value).toBe("parser");
  expect(document.getElementById(subTab("Files").getAttribute("aria-controls")!)).toBe(files.closest(".side-pane"));
});

test("there is no separate Activity or info column or resize handle any more", async () => {
  await mount();
  await setGroup("session", { session: "agents" });
  const view = document.querySelector(".session-view")!;
  expect(view.className).not.toContain("with-activity");
  expect(view.className).not.toContain("with-info");
  expect(document.querySelectorAll('[role="separator"]')).toHaveLength(1); // the side panel's own
});

test("Session group and collapsed sessions are accessible without title-bar panel toggles", async () => {
  await mount({ subagents: [AGENT] });
  expect(document.querySelector('.titlebar-right [aria-label="Activity"]')).toBeNull();
  expect(document.querySelector('.titlebar-right [aria-label="Session info"]')).toBeNull();
  expect(document.querySelector('.titlebar-right [aria-label="Terminal"]')).toBeNull();
  expect(document.querySelector(".session-topbar")).toBeNull();
  await click(groupBtn("Session"));
  expect(prefs.getPrefs().sidePanel).toBe("session");
  expect(groupBtn("Session").getAttribute("aria-pressed")).toBe("true");
  await click(groupBtn("Session"));
  expect(prefs.getPrefs().sidePanel).toBeNull();
  await click(document.querySelector('.titlebar-left [aria-label="Show sessions"]')!);
  expect(prefs.getPrefs().sessionSidebar).toBe(true);
});

test("Show subagent on a tool card opens Session · Agents on that subagent, even from the Browser group", async () => {
  await mount({ subagents: [AGENT], items: ITEMS });
  await setGroup("browser");
  await click(document.querySelector(".tool-link")!);
  expect(prefs.getPrefs().sidePanel).toBe("session");
  expect(prefs.getPrefs().sidePanelSub.session).toBe("agents");
  expect(document.querySelector('.side-panel [data-subagent-detail="a1"]')).not.toBeNull();
});

test("a failure in Overview opens the matching subagent detail in Agents", async () => {
  await mount({ parentTurn: 2, subagents: [
    { ...AGENT, status: "failed", turn: 1, detail: "Earlier failure" },
    { ...AGENT, id: "a2", status: "failed", turn: 2, detail: "Provider timed out", task: "Review the release checklist" },
  ] });
  await setGroup("session", { session: "overview" });
  const attention = document.querySelector('.side-panel [aria-label="Attention"]')!;
  expect(attention.textContent).toContain("Provider timed out");
  expect(attention.textContent).not.toContain("Earlier failure");
  const row = attention.querySelector<HTMLButtonElement>("button")!;
  expect(document.getElementById(row.getAttribute("aria-labelledby")!)?.textContent).toBe("reviewer failed");
  expect(document.getElementById(row.getAttribute("aria-describedby")!)?.textContent).toBe("Provider timed out");
  expect(row.tabIndex).toBe(0);
  row.focus();
  expect(document.activeElement).toBe(row);
  // Native buttons send a click with detail 0 on keyboard activation.
  await act(() => row.click());
  expect(document.activeElement?.textContent?.trim()).toBe("All subagents");
  expect(subTab("Agents")!.getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector('.side-panel [data-subagent-detail="a2"]')?.textContent).toContain("Review the release checklist");
});

test("a delegate run's Open terminal button brings the side panel to Terminal", async () => {
  const ext = { ...AGENT, id: "ext:1", runtime: "external", parentToolCallId: undefined, detail: "delegated" } as Subagent;
  await mount({ subagents: [ext] });
  await act(() => delegateBus.setDelegateApi({ isOpen: () => true, focus: () => (prefs.setPrefs({ sidePanel: "terminal" }), true) }));
  await setGroup("session", { session: "agents" });
  await click(document.querySelector('[data-subagent="ext:1"]')!);
  await click(document.querySelector('[data-open-terminal="ext:1"]')!);
  expect(prefs.getPrefs().sidePanel).toBe("terminal");
  expect(groupBtn("Terminal").getAttribute("aria-pressed")).toBe("true");
  delegateBus.setDelegateApi(null);
});

test("opening a held session's archived delegate terminal selects its owner before reveal", async () => {
  const agent: Subagent = { ...AGENT, id: "archive:1", runtime: "external", status: "done" };
  const sessions = [
    { sessionId: "a", cwd: "/p", title: "Alpha" },
    { sessionId: "b", cwd: "/p", title: "Beta" },
  ];
  const mark = { busy: false, waiting: false, held: true, lostReason: null, title: null, running: 0, subagents: [] };
  const marks = { a: { ...mark, subagents: [agent] }, b: mark };
  const selected: string[] = [];
  let finishSwitch = (_ok: boolean) => {};
  const switchSession = new Promise<boolean>((resolve) => { finishSwitch = resolve; });
  const loadSession = (id: string) => { selected.push(id); return switchSession; };
  const draw = (sessionId: string) => mount({ sessionId, sessions, marks, loadSession });
  const bus = await import("./panelBus");
  const delegateTab = { ...tab(70), title: "Alpha delegate", sessionId: "a" };
  await act(() => prefs.setPrefs({ sessionSidebar: true }));
  await draw("b");
  await act(() => delegateBus.setDelegateApi({
    isOpen: (id) => id === agent.id,
    focus: (id) => {
      if (id !== agent.id) return false;
      bus.showTerminalTab(delegateTab);
      return true;
    },
  }));
  try {
    await act(() => bus.showTerminalTab(delegateTab)); // Background announcement stays silent.
    expect(prefs.getPrefs().sidePanel).toBeNull();
    await click(host.querySelector('[aria-label="More for Alpha"]') as HTMLElement);
    const entry = Array.from(host.querySelectorAll('[role="menu"] button')).find((el) => el.textContent?.includes("Subagent archive"));
    expect(Boolean(entry)).toBe(true);
    if (!entry) return;
    await click(entry);
    expect(selected).toEqual([]); // Browsing a held archive need not switch the session.
    const button = document.querySelector('[data-open-terminal="archive:1"]');
    expect(button).not.toBeNull();
    if (!button) return;
    await click(button);
    expect(selected).toEqual(["a"]);
    expect(prefs.getPrefs().sidePanel).toBeNull();
    await act(async () => finishSwitch(true)); // The load can resolve before React commits the switch.
    expect(prefs.getPrefs().sidePanel).toBeNull();
    await draw("a");
    expect(prefs.getPrefs().sidePanel).toBe("terminal");
    const focusedTab = await until(() => document.querySelector('.term-panel [role="tab"][aria-selected="true"]'));
    expect(focusedTab?.textContent).toBe("Alpha delegate");
    expect(Boolean(document.querySelector(".subagent-archive"))).toBe(false);
  } finally {
    await act(() => delegateBus.setDelegateApi(null));
  }
});

test("toggling Session opens the panel on it and closes the panel when it is open", async () => {
  await mount();
  await act(() => sideGroups.toggleSideGroup("session"));
  expect(prefs.getPrefs().sidePanel).toBe("session");
  expect(groupBtn("Session").getAttribute("aria-pressed")).toBe("true");
  await act(() => sideGroups.toggleSideGroup("session"));
  expect(prefs.getPrefs().sidePanel).toBeNull();
});

test("the old infoPanel preference opens Session · Overview; activityWidth is dropped", () => {
  const p = prefs.parsePrefs(JSON.stringify({ infoPanel: true, activityWidth: 500 }));
  expect(p.sidePanel).toBe("session");
  expect(p.sidePanelSub.session).toBe("overview");
  expect("activityWidth" in p).toBe(false);
  expect(prefs.parsePrefs(JSON.stringify({ infoPanel: true, sidePanel: "browser" })).sidePanel).toBe("browser");
  expect(prefs.parsePrefs(JSON.stringify({ sidePanel: "nonsense" })).sidePanel).toBeNull();
});

test("keyboard resizing moves both workspace separators in the arrow direction and respects their limits", async () => {
  await mount();
  await act(() => prefs.setPrefs({ sessionSidebar: true, sessionSidebarWidth: 200, sidePanelWidth: 320 }));
  await setGroup("session", { session: "overview" });
  for (const [label, grow, shrink] of [
    ["Resize sessions sidebar", "ArrowRight", "ArrowLeft"],
    ["Resize side panel", "ArrowLeft", "ArrowRight"],
  ] as const) {
    const handle = host.querySelector<HTMLElement>(`[role="separator"][aria-label="${label}"]`)!;
    const value = () => Number(handle.getAttribute("aria-valuenow"));
    const min = Number(handle.getAttribute("aria-valuemin"));
    const max = Number(handle.getAttribute("aria-valuemax"));
    const key = (k: string) => act(() => { handle.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });
    expect(handle.tabIndex).toBe(0);
    expect(document.getElementById(handle.getAttribute("aria-controls")!)).toBe(handle.parentElement);
    handle.focus();
    await key("Home");
    expect(value()).toBe(min);
    await key(grow);
    expect(value()).toBe(Math.min(max, min + 32));
    await key("End");
    expect(value()).toBe(max);
    await key(shrink);
    expect(value()).toBe(Math.max(min, max - 32));
    expect(document.activeElement).toBe(handle);
  }
});

test("Settings hides the side panel without replacing its session portals", async () => {
  await mount();
  for (const [group, sub, slotName] of [
    ["code", { code: "changes" }, "code:changes"],
    ["session", { session: "agents" }, "session:agents"],
    ["session", { session: "overview" }, "session:overview"],
  ] as const) {
    await setGroup(group, sub);
    const slot = host.querySelector(`[data-slot="${slotName}"]`);
    expect(slot).not.toBeNull();
    await mount({ view: "settings" });
    expect(host.querySelector(".side-group-rail")).toBeNull();
    expect(host.querySelector<HTMLElement>(".side-panel")?.hidden).toBe(true);
    expect(host.querySelector(`[data-slot="${slotName}"]`)).toBe(slot);
    await mount();
    expect(host.querySelector(`[data-slot="${slotName}"]`)).toBe(slot);
  }
});

test("on Flows the Session header names the shown session and offers Open in Sessions; without a session the group is an empty screen (AC6)", async () => {
  const views: string[] = [];
  const meta = () => document.querySelector(".side-panel .side-group-head .side-group-meta");
  const openInSessions = () =>
    Array.from(document.querySelectorAll(".side-panel .side-group-head button")).find((b) => b.textContent?.trim() === "Open in Sessions");
  await setGroup("session", { session: "overview" });
  await mount({ title: "Fix the parser", onView: (v) => views.push(v) });
  expect(meta()?.textContent).toBe("Fix the parser");
  expect(openInSessions()).toBeUndefined();
  await mount({ view: "flows", title: "Fix the parser", onView: (v) => views.push(v) });
  expect(meta()?.textContent).toContain("Fix the parser");
  await click(openInSessions()!);
  expect(views).toEqual(["session"]);
  expect(document.querySelector(".side-panel .empty-state")).toBeNull();

  // No session: every Session sub-tab is the same empty screen, with no sub-tab row and none of the session's panes.
  const empty = () => document.querySelector(".side-panel .side-body .empty-state");
  const goToSessions = () => Array.from(empty()?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === "Go to Sessions");
  await mount({ view: "flows", sessionId: null, extensions: [...TASKS, "_keryx/command"], onView: (v) => views.push(v) });
  expect(meta()?.textContent).toBe("No session");
  expect(openInSessions()).toBeUndefined();
  for (const sub of ["overview", "agents", "tasks", "schedules"] as const) {
    await setGroup("session", { session: sub });
    expect(empty()?.querySelector("h3")?.textContent).toBe("No session");
    expect(empty()?.textContent).toContain("Open a session to see this.");
    expect(document.querySelector(".side-panel .side-group-tabs")).toBeNull();
    expect(document.querySelector('.side-panel [data-slot^="session:"]')).toBeNull();
    expect(document.querySelector(".side-panel .info-panel")).toBeNull();
    expect(document.querySelector(".side-panel .activity-panel")).toBeNull();
  }
  // The remembered sub-tab is left alone, and the empty screen leads to Sessions.
  expect(prefs.getPrefs().sidePanelSub.session).toBe("schedules");
  await click(goToSessions()!);
  expect(views).toEqual(["session", "session"]);
  // On Sessions itself there is nowhere to go: the same empty screen, without the action.
  await mount({ sessionId: null });
  expect(empty()?.querySelector("h3")?.textContent).toBe("No session");
  expect(goToSessions()).toBeUndefined();
});

test("the agent's terminal opens the Terminal group from a closed panel, Details opens Session · Overview, and the title bar has no panel toggles (AC7)", async () => {
  await mount({ usage: { used: 80, size: 100, call: null, turn: null, session: null } });
  for (const label of ["Session info", "Info", "Activity", "Terminal", "Browser"]) {
    expect(document.querySelector(`.titlebar [aria-label="${label}"]`)).toBeNull();
  }
  expect(prefs.getPrefs().sidePanel).toBeNull();
  expect(agentTerminal.size).toBeGreaterThan(0);
  await act(async () => agentTerminal.forEach((h) => h({ ...tab(4), sessionId: "other" })));
  expect(prefs.getPrefs().sidePanel).toBeNull();
  await act(async () => agentTerminal.forEach((h) => h({ ...tab(5), sessionId: "s1" })));
  expect(prefs.getPrefs().sidePanel).toBe("terminal");
  expect(groupBtn("Terminal").getAttribute("aria-pressed")).toBe("true");
  // The context meter's Details, from another group and another Session sub-tab.
  await setGroup("code", { session: "agents" });
  await click(document.querySelector(".context-meter")!);
  await click(Array.from(document.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes("Details"))!);
  expect(prefs.getPrefs().sidePanel).toBe("session");
  expect(prefs.getPrefs().sidePanelSub.session).toBe("overview");
  expect(subTab("Overview").getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector(".side-panel .info-panel")).not.toBeNull();
});

test("the Code count shows the changed files and keeps its value on Flows until the next read (AC8)", async () => {
  await mount();
  // SessionView publishes git.changed through this store; there is no git here, so publish five directly.
  await act(() => sideSlots.setChangedFiles(5));
  const code = () => groupBtn("Code");
  expect(code().querySelector(".side-group-count")?.textContent).toBe("5");
  expect(code().getAttribute("aria-label")).toBe("Code, 5 changed files");
  // On Flows with the panel closed nothing reads the checkout; the strip keeps the last value.
  await mount({ view: "flows" });
  expect(prefs.getPrefs().sidePanel).toBeNull();
  expect(code().querySelector(".side-group-count")?.textContent).toBe("5");
  expect(code().getAttribute("aria-label")).toBe("Code, 5 changed files");
});

const HUB = ["_keryx/command", "_keryx/hub_share"];
const hubSwitch = () => document.querySelector('.titlebar-right [aria-label="Share session to Team Hub"], [aria-label="Share session to Team Hub"]');

test("the Team Hub switch and its notice are drawn for a local conversation, and not for one running on a remote host", async () => {
  await mount({ extensions: HUB, note: "Not enrolled" });
  expect(hubSwitch()).not.toBeNull();
  expect(document.querySelector(".hub-share-state")?.textContent).toBe("Off");
  expect(document.body.textContent).toContain("Not enrolled");
  await mount({ extensions: HUB, note: "Not enrolled", host: "ssh-box" });
  expect(document.querySelector('[aria-label="Remote conversation"]')).not.toBeNull();
  expect(hubSwitch()).toBeNull();
  expect(document.querySelector(".hub-share")).toBeNull();
  expect(document.body.textContent).not.toContain("Not enrolled");
});

test("the Team Hub switch is not drawn for a keryx without the extension, nor for one that lists the share without the command request", async () => {
  await mount({ extensions: ["_keryx/command"] });
  // The session view is there: the missing switch is not a view that drew nothing.
  expect(document.querySelector('[aria-label="Conversation"]')).not.toBeNull();
  expect(document.querySelector('[aria-label="Show sessions"]')).not.toBeNull();
  expect(hubSwitch()).toBeNull();
  await mount({ extensions: ["_keryx/hub_share"] });
  expect(document.querySelector('[aria-label="Conversation"]')).not.toBeNull();
  expect(hubSwitch()).toBeNull();
});

test("FRONTEND-W13-001: a restore from the Hub asks its repository question with the session sidebar off screen, and the answer goes on with the restore", async () => {
  const { HubSessions, HUB_SESSIONS, HUB_SESSION_PULL } = await import("../session/hubSessions");
  const sent: { method: string; params: unknown; answer(value: unknown): void }[] = [];
  const opened: string[] = [];
  const store = new HubSessions({ opened: async (sessionId) => { opened.push(sessionId); }, later: () => () => {} });
  const request = <T,>(method: string, params?: unknown) => new Promise<T>((resolve) => { sent.push({ method, params, answer: (value) => resolve(value as T) }); });
  const hubRow = {
    id: "h1", title: "Recorded elsewhere", ownerLabel: "Owner", visibility: "private" as const, machineLabel: "laptop", projectPath: "/work/repo",
    syncedAt: "2026-03-10T12:00:00.000Z", git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false }, lineCount: 4, fromThisInstallation: false,
  };
  const listed = store.load({ extensions: [HUB_SESSIONS, HUB_SESSION_PULL], request }, "/p");
  sent[0]!.answer({ sessions: [hubRow] });
  await listed;
  // Chosen in the floating sidebar, which the pointer then left: the sidebar is off screen when keryx asks.
  let pulled: Promise<void> = Promise.resolve();
  await act(async () => { pulled = store.pull(hubRow); });
  await mount({ hubStore: store });
  expect(document.querySelector(".session-sidebar")).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => { sent[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } }); });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Restore into another repository?");
  expect(dialog?.textContent).toContain("Recorded elsewhere");
  expect(dialog?.textContent).toContain("git.example.test/team/repo");
  expect(document.querySelector(".session-sidebar")).toBeNull();
  await click(Array.from(dialog!.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Restore here")!);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(sent[2]!.params).toEqual({ cwd: "/p", hubSessionId: "h1", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: null } });
  await act(async () => { sent[2]!.answer({ sessionId: "restored-local" }); await pulled; });
  expect(opened).toEqual(["restored-local"]);
});

test("a remote host's window draws the From Hub group, so a row pulled there gets its question and the answer goes on with the restore", async () => {
  const { HubSessions, HUB_SESSIONS, HUB_SESSION_PULL } = await import("../session/hubSessions");
  const sent: { method: string; params: unknown; answer(value: unknown): void }[] = [];
  const opened: string[] = [];
  const store = new HubSessions({ opened: async (sessionId) => { opened.push(sessionId); }, later: () => () => {} });
  const request = <T,>(method: string, params?: unknown) => new Promise<T>((resolve) => { sent.push({ method, params, answer: (value) => resolve(value as T) }); });
  store.point({ extensions: [HUB_SESSIONS, HUB_SESSION_PULL], request }, "/p");
  await act(() => void prefs.setPrefs({ sessionSidebar: true }));
  await mount({ hubStore: store, host: "ssh-box" });
  expect(document.querySelector('[aria-label="Remote conversation"]')).not.toBeNull();
  // The sidebar's group asked for the list of this window's project.
  expect(sent.map((s) => [s.method, s.params])).toEqual([[HUB_SESSIONS, { cwd: "/p" }]]);
  await act(async () => {
    sent[0]!.answer({ sessions: [{
      id: "h1", title: "Recorded elsewhere", ownerLabel: "Owner", visibility: "private", machineLabel: "laptop", projectPath: "/work/repo",
      syncedAt: "2026-03-10T12:00:00.000Z", git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false }, lineCount: 4, fromThisInstallation: false,
    }] });
  });
  const hubRowButton = document.querySelector<HTMLButtonElement>(".hub-session-item");
  expect(hubRowButton?.textContent).toContain("Recorded elsewhere");
  await click(hubRowButton!);
  expect(sent[1]!.params).toEqual({ cwd: "/p", hubSessionId: "h1" });
  await act(async () => { sent[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } }); });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Restore into another repository?");
  expect(dialog?.textContent).toContain("Recorded elsewhere");
  await click(Array.from(dialog!.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Restore here")!);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(sent[2]!.params).toEqual({ cwd: "/p", hubSessionId: "h1", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: null } });
  await act(async () => { sent[2]!.answer({ sessionId: "restored-on-host" }); });
  expect(opened).toEqual(["restored-on-host"]);
  expect(document.querySelector('.hub-session-item[aria-busy="true"]')).toBeNull();
});

test("the session sync state is drawn in the title bar beside the Team Hub switch for a local conversation, and not for a remote host or a keryx without the extension", async () => {
  const sessionSync = { state: "failing" as const, reason: "not-found", message: "Session sync: failing (not-found): The Hub does not know this session." };
  const SYNC = [...HUB, "_keryx/session_sync"];
  await mount({ extensions: SYNC, sessionSync });
  const status = document.querySelector<HTMLElement>(".session-sync-state");
  expect(status?.textContent).toBe("Hub sync failing");
  expect(status?.getAttribute("role")).toBe("status");
  expect(status?.title).toBe("failing (not-found): The Hub does not know this session.");
  // No tab stop on a span: the reason is written out under the title bar instead.
  expect(status?.hasAttribute("tabindex")).toBe(false);
  const notice = () => document.querySelector(".session-sync-notice");
  expect(notice()?.textContent).toContain("Hub sync failing: failing (not-found): The Hub does not know this session.");
  expect(notice()?.getAttribute("role")).toBe("status");
  // Dismissed, it stays away while keryx says the same thing, and comes back when keryx says something else.
  await click(notice()!.querySelector('[aria-label="Dismiss"]')!);
  expect(notice()).toBeNull();
  await mount({ extensions: SYNC, sessionSync });
  expect(notice()).toBeNull();
  await mount({ extensions: SYNC, sessionSync: { state: "blocked", reason: "token-missing", message: null } });
  expect(notice()?.textContent).toContain("Hub sync blocked: token-missing");
  await mount({ extensions: SYNC, sessionSync: { state: "retrying", reason: "transport", message: null } });
  expect(notice()).toBeNull();
  expect(document.querySelector(".session-sync-state")?.textContent).toBe("Hub sync retrying");
  await mount({ extensions: SYNC, sessionSync });
  // Beside the share control: the same parent, right after it.
  const share = document.querySelector(".hub-share");
  expect(share).not.toBeNull();
  expect(status?.previousElementSibling).toBe(share);
  await mount({ extensions: SYNC });
  expect(document.querySelector(".session-sync-state")).toBeNull();
  await mount({ extensions: SYNC, sessionSync, host: "ssh-box" });
  expect(document.querySelector(".session-sync-state")).toBeNull();
  expect(notice()).toBeNull();
  await mount({ extensions: HUB, sessionSync });
  expect(document.querySelector(".session-sync-state")).toBeNull();
});
