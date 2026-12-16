import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { SETUP_SCENARIOS, setupScenario, type SetupScenario, type SetupStep } from "../../../../src/commands/setup-scenarios";
import type { PtyTab } from "../platform/panels";
import { registerDom, unregisterDom } from "../test/dom";
import { setupRunArgv } from "./setupRun";
import type { RunProjectCommand } from "./useProjectRunner";

// The host side is replaced, as in RunButton.dom.test.tsx and SidePanels.dom.test.tsx: bun's module mocks
// hold for the whole test run, so every export other files import is stubbed too. `isTauri()` is the real
// one, driven by `window.__TAURI_INTERNALS__` (see setTauri): a module mock of ../platform/backend would
// replace invoke and listen for every other test file as well.
const calls: Array<[string, ...unknown[]]> = [];
let tabs: PtyTab[] = [];
let nextId = 1;
const exitHandlers = new Set<(e: { id: number; code: number | null }) => void>();
/** When set, ptyOpenRun fires this exit before resolving, while the reply still says the tab is running. */
let exitBeforeReply: { code: number | null } | null = null;
const tab = (id: number, title = "zsh", cwd = "/proj"): PtyTab => ({ id, title, owner: "user", cwd, running: true, exitCode: null });

mock.module("../platform/panels", () => ({
  ptyList: async () => tabs,
  ptyOpen: async (cwd: string) => {
    calls.push(["open", cwd]);
    const t = tab(nextId++, "zsh", cwd);
    tabs = [...tabs, t];
    return t;
  },
  ptyOpenRun: async (cwd: string, argv: readonly string[], title: string, cols: number, rows: number) => {
    calls.push(["openrun", cwd, [...argv], title, cols, rows]);
    const t = tab(nextId++, title, cwd);
    if (exitBeforeReply) {
      const code = exitBeforeReply.code;
      // List already shows the exited tab; the IPC reply still claims it is running.
      tabs = [...tabs, { ...t, running: false, exitCode: code }];
      for (const handler of [...exitHandlers]) handler({ id: t.id, code });
      return t;
    }
    tabs = [...tabs, t];
    return t;
  },
  ptyOpenCommand: async (cwd: string, command: string, title: string, cols: number, rows: number) => {
    calls.push(["opencommand", cwd, command, title, cols, rows]);
    const t = tab(nextId++, title, cwd);
    tabs = [...tabs, t];
    return t;
  },
  ptyTail: async () => ({ text: "", truncated: false }),
  onPtyExit: async (handler: (e: { id: number; code: number | null }) => void) => {
    exitHandlers.add(handler);
    return () => void exitHandlers.delete(handler);
  },
  ptyWrite: async (id: number, data: string) => void calls.push(["write", id, data]),
  ptyClose: async (id: number) => void calls.push(["close", id]),
  ptyResize: async () => {},
  ptyAttach: async () => tab(0),
  onAgentTerminal: async () => () => {},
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
  browserPick: async () => null,
  browserPickCancel: async () => {},
  isPicked: (r: unknown) => typeof r === "object" && r !== null,
  cookieProfiles: async () => [],
  cookieScan: async () => [],
  cookieImport: async () => ({ imported: 0, skipped: 0 }),
  panelMcpServers: async () => [],
  discardPanelMcpScope: async () => {},
  closePanelSession: async () => {},
}));

const CWD = "/proj";
const KERYX = "/Applications/Keryx.app/Contents/MacOS/keryx";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ProjectMenu: typeof import("./ProjectMenu").ProjectMenu;
let runner: typeof import("./useProjectRunner");
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let offShown: () => void = () => {};
/** Tabs the runner asked the terminal panel to show. */
const shown: PtyTab[] = [];

function setTauri(on: boolean) {
  if (on) window.__TAURI_INTERNALS__ = {};
  else delete window.__TAURI_INTERNALS__;
}

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ProjectMenu = (await import("./ProjectMenu")).ProjectMenu;
  runner = await import("./useProjectRunner");
  ToastProvider = (await import("../components/Toasts")).ToastProvider;
  const bus = await import("../panels/panelBus");
  offShown = bus.onShowTab((t) => void shown.push(t));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  offShown();
  setTauri(false);
  await act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await act(() => root.render(null));
  calls.length = 0;
  tabs = [];
  nextId = 1;
  exitBeforeReply = null;
  exitHandlers.clear();
  shown.length = 0;
  setTauri(true);
});

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function scenario(id: string): SetupScenario {
  const found = setupScenario(id);
  if (!found) throw new Error(`no setup scenario "${id}"`);
  return found;
}

const requiredCount = (s: SetupScenario) => s.steps.filter((st: SetupStep) => st.required).length;

/** The menu with spies for its callbacks. */
async function mountMenu(run: RunProjectCommand, runSetup: (scenario: SetupScenario) => void) {
  await act(async () =>
    root.render(createElement(ToastProvider, null, createElement(ProjectMenu, { run, runSetup, onEnrich: () => {} }))),
  );
}

/** The menu wired as the app wires it: the real project runner and setup runner. */
function Harness({ keryxPath }: { keryxPath: string | null }) {
  const run = runner.useProjectRunner(CWD, keryxPath);
  const runSetup = runner.useSetupRunner(CWD, keryxPath);
  return createElement(ProjectMenu, { run, runSetup: (s: SetupScenario) => void runSetup(s), onEnrich: () => {} });
}

async function mountHarness(keryxPath: string | null) {
  await act(async () => root.render(createElement(ToastProvider, null, createElement(Harness, { keryxPath }))));
  await flush();
}

const noRun: RunProjectCommand = async () => true;

async function openMenu() {
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
}

function openedMenu(): Element {
  const menu = document.querySelector('[role="menu"]');
  if (!menu) throw new Error("the Run menu is not open");
  return menu;
}

const isEntry = (el: Element) => el.matches('[role^="menuitem"]');
const entryLabel = (el: Element) => el.querySelector(".menu-label")?.textContent ?? "";

/** Headers as `# <label>`, entries as their label, separators left out. */
function menuOutline(): string[] {
  return Array.from(openedMenu().children).flatMap((el) => {
    if (el.classList.contains("menu-header")) return [`# ${el.textContent ?? ""}`];
    return isEntry(el) ? [entryLabel(el)] : [];
  });
}

/** The entry labelled `label` under the header `section`. */
function menuEntry(section: string, label: string): HTMLButtonElement {
  let current = "";
  for (const el of Array.from(openedMenu().children)) {
    if (el.classList.contains("menu-header")) current = el.textContent ?? "";
    else if (current === section && isEntry(el) && entryLabel(el) === label) return el as HTMLButtonElement;
  }
  throw new Error(`no "${label}" entry under ${section}`);
}

async function choose(section: string, label: string) {
  await openMenu();
  await act(async () => menuEntry(section, label).click());
  await flush();
}

const toastTitles = (level: "ok" | "error") =>
  Array.from(host.querySelectorAll(`.toast.toast-${level} .toast-title`)).map((t) => t.textContent ?? "");

const openRuns = () => calls.filter((c) => c[0] === "openrun");

function lastTab(): PtyTab {
  const last = tabs[tabs.length - 1];
  if (!last) throw new Error("no terminal tab was opened");
  return last;
}

async function exitTab(id: number, code: number | null) {
  await act(async () => {
    for (const handler of [...exitHandlers]) handler({ id, code });
  });
}

// --- the menu -------------------------------------------------------------------------------------------

test("AC1, AC8: the Run menu lists Setup (Init, Refresh, Repair) first, then Project, Check and Wiki", async () => {
  await mountMenu(noRun, () => {});
  await openMenu();
  expect(menuOutline()).toEqual([
    "# Setup", "Init", "Refresh", "Repair",
    "# Project", "Init", "Update", "Graph build", "Sync",
    "# Check", "Status", "Doctor", "Standard doctor", "Review doctor",
    "# Wiki", "Wiki status", "Wiki collect", "Wiki index", "Wiki validate", "Wiki freshness", "Wiki refresh", "Wiki enrich…",
  ]);
});

test("AC1: each Setup entry shows its scenario title and its number of required steps", async () => {
  await mountMenu(noRun, () => {});
  await openMenu();
  const expected: Array<[string, string, number]> = [
    ["init", "From scratch", 4],
    ["refresh", "After a pull", 6],
    ["repair", "Partial or stale", 11],
  ];
  for (const [id, title, steps] of expected) {
    const s = scenario(id);
    expect(requiredCount(s)).toBe(steps);
    const description = menuEntry("Setup", s.tab).querySelector(".menu-desc")?.textContent ?? "";
    expect(description).toContain(title);
    expect(description).toMatch(new RegExp(`\\b${steps} steps\\b`));
  }
  expect(SETUP_SCENARIOS.map((s: SetupScenario) => s.tab)).toEqual(["Init", "Refresh", "Repair"]);
});

test("AC2: clicking Refresh calls runSetup with the refresh scenario and runs no project command", async () => {
  const runs: Array<readonly string[]> = [];
  const setups: SetupScenario[] = [];
  await mountMenu(async (args) => (runs.push(args), true), (s) => void setups.push(s));
  await choose("Setup", "Refresh");
  expect(setups).toEqual([scenario("refresh")]);
  await choose("Setup", "Init");
  await choose("Setup", "Repair");
  expect(setups.map((s) => s.id)).toEqual(["refresh", "init", "repair"]);
  expect(runs).toEqual([]);
});

test("AC8: Graph build, Sync, Status, Doctor, Standard doctor and Review doctor run their keryx commands", async () => {
  const runs: string[][] = [];
  const setups: SetupScenario[] = [];
  await mountMenu(async (args) => (runs.push([...args]), true), (s) => void setups.push(s));
  const picks: Array<[string, string]> = [
    ["Project", "Graph build"],
    ["Project", "Sync"],
    ["Check", "Status"],
    ["Check", "Doctor"],
    ["Check", "Standard doctor"],
    ["Check", "Review doctor"],
  ];
  for (const [section, label] of picks) await choose(section, label);
  expect(runs).toEqual([["gdgraph", "build"], ["sync", "--apply"], ["status"], ["doctor"], ["standard", "doctor"], ["review", "doctor", "--exit-zero"]]);
  expect(setups).toEqual([]);
});

// --- the setup runner -----------------------------------------------------------------------------------

test("AC3: Refresh opens one tab, Setup · Refresh, running /bin/sh -c <script> keryx-setup <the window's keryx>", async () => {
  await mountHarness(KERYX);
  await choose("Setup", "Refresh");
  expect(openRuns()).toEqual([["openrun", CWD, setupRunArgv(scenario("refresh"), KERYX), "Setup · Refresh", 100, 30]]);
  expect(shown.map((t) => t.title)).toEqual(["Setup · Refresh"]);
  expect(calls.filter((c) => c[0] === "opencommand" || c[0] === "write")).toEqual([]);
});

test("AC3: Init and Repair each open their own tab, titled Setup · Init and Setup · Repair", async () => {
  await mountHarness(KERYX);
  await choose("Setup", "Init");
  await choose("Setup", "Repair");
  expect(openRuns()).toEqual([
    ["openrun", CWD, setupRunArgv(scenario("init"), KERYX), "Setup · Init", 100, 30],
    ["openrun", CWD, setupRunArgv(scenario("repair"), KERYX), "Setup · Repair", 100, 30],
  ]);
  expect(shown.map((t) => t.title)).toEqual(["Setup · Init", "Setup · Repair"]);
});

test("AC4: a Setup run that exits non-zero is reported as Setup · <Tab> failed, one that exits 0 as finished", async () => {
  await mountHarness(KERYX);
  await choose("Setup", "Refresh");
  await exitTab(lastTab().id, 3);
  expect(toastTitles("error")).toEqual(["Setup · Refresh failed"]);

  await choose("Setup", "Repair");
  await exitTab(lastTab().id, 0);
  expect(toastTitles("ok")).toEqual(["Setup · Repair finished"]);
  expect(toastTitles("error")).toEqual(["Setup · Refresh failed"]);
});

test("AC7: in browser dev mode a Setup entry opens no tab and shows the project commands' error toast", async () => {
  setTauri(false);
  await mountHarness(KERYX);
  await choose("Setup", "Refresh");
  expect(openRuns()).toEqual([]);
  expect(shown).toEqual([]);
  expect(toastTitles("error")).toEqual(["Needs the Keryx app"]);
  // The same toast as a project command in the same state.
  await choose("Project", "Init");
  expect(toastTitles("error")).toEqual(["Needs the Keryx app", "Needs the Keryx app"]);
  expect(openRuns()).toEqual([]);
});

test("AC7: before the window's keryx has started a Setup entry opens no tab and shows the project commands' error toast", async () => {
  await mountHarness(null);
  await choose("Setup", "Repair");
  expect(openRuns()).toEqual([]);
  expect(shown).toEqual([]);
  expect(toastTitles("error")).toEqual(["keryx has not started"]);
  await choose("Project", "Init");
  expect(toastTitles("error")).toEqual(["keryx has not started", "keryx has not started"]);
  expect(openRuns()).toEqual([]);
});

test("AC14: Setup · Init still toasts when the process exits before the tab-open reply", async () => {
  exitBeforeReply = { code: 2 };
  await mountHarness(KERYX);
  await choose("Setup", "Init");
  await flush();
  expect(openRuns()).toHaveLength(1);
  expect(toastTitles("error")).toEqual(["Setup · Init failed"]);
});

test("AC14: a Project entry still toasts when the process exits before the tab-open reply", async () => {
  exitBeforeReply = { code: 1 };
  await mountHarness(KERYX);
  await choose("Project", "Init");
  await flush();
  expect(openRuns()).toEqual([["openrun", CWD, [KERYX, "init"], "keryx init", 100, 30]]);
  expect(toastTitles("error")).toEqual(["keryx init failed"]);
});

test("AC8: Graph build opens keryx gdgraph build and toasts finished on exit 0", async () => {
  await mountHarness(KERYX);
  await choose("Project", "Graph build");
  expect(openRuns()).toEqual([["openrun", CWD, [KERYX, "gdgraph", "build"], "keryx gdgraph build", 100, 30]]);
  await exitTab(lastTab().id, 0);
  expect(toastTitles("ok")).toEqual(["keryx gdgraph build finished"]);
});

test("AC14: useProjectRunner passes onExit the exit code", async () => {
  const codes: Array<number | null> = [];
  function OnExitHarness() {
    const run = runner.useProjectRunner(CWD, KERYX);
    return createElement("button", {
      type: "button",
      onClick: () => void run(["status"], "keryx status", (code) => void codes.push(code)),
    }, "go");
  }
  await act(async () => root.render(createElement(ToastProvider, null, createElement(OnExitHarness))));
  await flush();
  await act(async () => host.querySelector("button")!.click());
  await flush();
  await exitTab(lastTab().id, 7);
  expect(codes).toEqual([7]);
  expect(toastTitles("error")).toEqual(["keryx status failed"]);
});
