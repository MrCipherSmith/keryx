import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantStatusView } from "../platform/assistant";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AssistantStatus: typeof import("./AssistantStatus").AssistantStatus;

const status: AssistantStatusView = {
  running: true,
  pid: 4242,
  telegram: { lastError: { kind: "proxy-blocked", host: "api.telegram.org" } },
  sourcesCovered: ["claude", "codex"],
  sessions: [
    { sessionId: "s1", name: "Fix login", project: "/dev/alpha", source: "claude", pendingCount: 2 },
    { sessionId: "s2", name: "Docs pass", project: "/dev/beta", source: "codex", pendingCount: 0 },
  ],
  pending: [
    { id: "p1", sessionId: "s1", project: "/dev/alpha", class: "permission", kind: "tool", tool: "Bash", raisedAt: new Date(Date.now() - 120_000).toISOString(), status: "waiting" },
  ],
};

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AssistantStatus = (await import("./AssistantStatus")).AssistantStatus;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  restoreTimers();
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

const LONG = 3_600_000; // no poll fires inside a test unless one asks for it
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
/** Polls `done` until it holds, one real 5 ms step at a time, and fails after `timeoutMs` instead of hanging. */
async function waitFor(done: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}
/**
 * The view's poll timer, held by the test: a tick runs when the test says so, so a check that nothing happens needs no
 * real delay. `install` replaces window.setInterval for the view mounted next; `restore` puts the real one back.
 */
let realSetInterval: typeof window.setInterval | null = null;
let realClearInterval: typeof window.clearInterval | null = null;
let timers = new Map<number, () => void>();
function installManualTimers() {
  realSetInterval ??= window.setInterval;
  realClearInterval ??= window.clearInterval;
  timers = new Map();
  let next = 1;
  window.setInterval = ((callback: () => void) => { timers.set(next, callback); return next++; }) as typeof window.setInterval;
  window.clearInterval = ((id: number) => { timers.delete(id); }) as typeof window.clearInterval;
}
function restoreTimers() {
  if (realSetInterval) window.setInterval = realSetInterval;
  if (realClearInterval) window.clearInterval = realClearInterval;
}
/** One poll interval passes. */
const tick = () => React.act(async () => { for (const callback of [...timers.values()]) callback(); await Promise.resolve(); });
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
beforeEach(() => { restoreTimers(); setVisibility("visible"); });
async function mount(load: () => Promise<AssistantStatusView>, pollMs = LONG, visible = true) {
  await React.act(async () => { root.render(<AssistantStatus load={load} pollMs={pollMs} visible={visible} />); });
  await React.act(async () => { await Promise.resolve(); });
}

test("renders the process, Telegram error, sessions with sources and the pending list", async () => {
  await mount(async () => status);
  const text = host.textContent ?? "";
  expect(text).toContain("Running, pid 4242");
  expect(text).toContain("Last delivery failed: proxy-blocked at api.telegram.org");
  expect(text).toContain("Sources covered: claude, codex");
  const sessions = Array.from(host.querySelectorAll('ul[aria-label="Live sessions"] li'));
  expect(sessions).toHaveLength(2);
  expect(sessions[0]!.textContent).toContain("Fix login");
  expect(sessions[0]!.textContent).toContain("/dev/alpha");
  expect(sessions[0]!.textContent).toContain("claude");
  expect(sessions[0]!.textContent).toContain("2 pending");
  const pending = Array.from(host.querySelectorAll('ul[aria-label="Pending requests"] li'));
  expect(pending).toHaveLength(1);
  // The row names the request id and the session (by its name), like the Shell's pending line.
  for (const part of ["p1", "Fix login", "permission", "tool", "Bash", "/dev/alpha", "waiting"]) expect(pending[0]!.textContent).toContain(part);
  expect(pending[0]!.querySelector("time")).not.toBeNull();
});

test("a stopped assistant without Telegram shows the empty state", async () => {
  await mount(async () => ({ running: false, pid: null, telegram: "not-configured", sourcesCovered: [], sessions: [], pending: [] }));
  const text = host.textContent ?? "";
  expect(text).toContain("Stopped");
  expect(text).toContain("Not configured");
  expect(text).toContain("No sessions seen.");
  expect(text).toContain("Nothing is waiting for an answer.");
  expect(host.querySelector('ul[aria-label="Live sessions"]')).toBeNull();
});

test("a failed read shows an error with Retry, and Retry loads the status", async () => {
  let calls = 0;
  await mount(async () => {
    calls += 1;
    if (calls === 1) throw new Error("The assistant status reader failed.");
    return status;
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("The assistant status reader failed.");
  expect(host.textContent).not.toContain("Sessions");
  const retry = button("Retry");
  expect(retry).not.toBeUndefined();
  await React.act(async () => { retry!.click(); });
  await React.act(async () => { await Promise.resolve(); });
  expect(calls).toBe(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("Fix login");
});

test("Refresh reads again and the view polls on its interval", async () => {
  let calls = 0;
  installManualTimers();
  await mount(async () => { calls += 1; return status; }, 20);
  const first = calls;
  expect(first).toBeGreaterThan(0);
  await tick();
  expect(calls).toBe(first + 1);
  const before = calls;
  await React.act(async () => { button("Refresh")!.click(); });
  expect(calls).toBeGreaterThan(before);
});

test("a poll tick is skipped while the previous read is still in flight", async () => {
  let calls = 0;
  let release: (view: AssistantStatusView) => void = () => {};
  installManualTimers();
  await mount(() => { calls += 1; return new Promise<AssistantStatusView>((resolve) => { release = resolve; }); }, 10);
  // Several ticks fire while the first read is pending.
  await tick();
  await tick();
  await tick();
  expect(calls).toBe(1);
  await React.act(async () => { release(status); });
  await tick();
  expect(calls).toBe(2);
});

test("polling pauses while the window is hidden and refreshes once when it becomes visible", async () => {
  let calls = 0;
  setVisibility("hidden");
  installManualTimers();
  await mount(async () => { calls += 1; return status; }, 10);
  const afterMount = calls;
  // The poll is under the fake: without this a view that stopped using the timer would pass the check below.
  expect(timers.size).toBe(1);
  await tick();
  await tick();
  expect(calls).toBe(afterMount);
  setVisibility("visible");
  await React.act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => calls > afterMount);
});

test("a rejection that is a plain string (as Tauri rejects) shows that text", async () => {
  await mount(async () => { throw "The assistant status reader timed out; retry."; });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("The assistant status reader timed out; retry.");
});

test("a configured Telegram without a failure reads Configured, with or without a lastError key", async () => {
  for (const telegram of ["configured", {}] as const) {
    await mount(async () => ({ ...status, telegram }));
    const text = host.textContent ?? "";
    expect(text).toContain("Configured");
    expect(text).not.toContain("Last delivery failed");
    await React.act(() => root.render(null));
  }
});

test("an invalid configuration reads Configuration invalid, not a delivery failure", async () => {
  await mount(async () => ({ ...status, telegram: { lastError: { kind: "config-invalid", host: "api.telegram.org" } } }));
  const text = host.textContent ?? "";
  expect(text).toContain("Configuration invalid: config-invalid at api.telegram.org");
  expect(text).not.toContain("Last delivery failed");
});

test("a running assistant whose pid is unknown shows Running without a pid", async () => {
  await mount(async () => ({ ...status, pid: null }));
  const text = host.textContent ?? "";
  expect(text).toContain("Running");
  expect(text).not.toContain("pid");
});

test("the side section only reads: no form fields, no action beyond Refresh and Retry, and no read-only phase note", async () => {
  await mount(async () => status);
  expect(host.querySelectorAll("input, textarea, select, form")).toHaveLength(0);
  const labels = Array.from(host.querySelectorAll("button")).map((b) => b.textContent?.trim());
  expect(labels).toEqual(["Refresh"]);
  expect(host.textContent).not.toContain("Read-only");
  expect(host.textContent).not.toContain("later phase");
});

test("a hidden (retained) view does not poll, and showing it again reads once", async () => {
  let calls = 0;
  const load = async () => { calls += 1; return status; };
  installManualTimers();
  await mount(load, 10, false);
  const afterMount = calls;
  expect(timers.size).toBe(1);
  await tick();
  await tick();
  expect(calls).toBe(afterMount);
  await React.act(() => root.render(null));
  // No poll can fire (LONG): only the view being shown again reads.
  await mount(load, LONG, false);
  const hidden = calls;
  await mount(load, LONG, true);
  await waitFor(() => calls === hidden + 1);
});

test("r1 F-039: the section names the background daemon and points to Settings -> Assistant", async () => {
  await mount(async () => ({ ...status, running: false, pid: null }));
  const heading = host.querySelector("#assistant-state")!;
  expect(heading.textContent).toBe("Background assistant");
  expect(host.textContent).toContain("Daemon (Telegram, inbox)");
  expect(host.textContent).toContain("Settings → Assistant");
  expect(button("Open Assistant settings")).toBeUndefined();
});

test("r1 F-039: with a way to Settings, the section offers it and the button opens it", async () => {
  let opened = 0;
  await React.act(async () => { root.render(<AssistantStatus load={async () => status} pollMs={LONG} onOpenSettings={() => { opened += 1; }} />); });
  await React.act(async () => { await Promise.resolve(); });
  await React.act(async () => { button("Open Assistant settings")!.click(); });
  expect(opened).toBe(1);
});

test("r1 F-040: the 320px column keeps a row's badge beside its text", () => {
  const css = readFileSync(new URL("../styles/assistant.css", import.meta.url), "utf8");
  const row = /\.assistant-side \.settings-row\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(row).toMatch(/flex-wrap:\s*nowrap/);
  const text = /\.assistant-side \.settings-row-text\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(text).toMatch(/flex:\s*1 1 0/);
});
