import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantStatusView, PendingView } from "../platform/assistant";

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
let timers = new Map<number, { callback: () => void; ms: number }>();
function installManualTimers() {
  realSetInterval ??= window.setInterval;
  realClearInterval ??= window.clearInterval;
  timers = new Map();
  let next = 1;
  window.setInterval = ((callback: () => void, ms?: number) => { timers.set(next, { callback, ms: ms ?? 0 }); return next++; }) as typeof window.setInterval;
  window.clearInterval = ((id: number) => { timers.delete(id); }) as typeof window.clearInterval;
}
function restoreTimers() {
  if (realSetInterval) window.setInterval = realSetInterval;
  if (realClearInterval) window.clearInterval = realClearInterval;
}
/** One poll interval passes: the status poll (`pollMs`), or the pending poll when `ms` is its interval. */
const tick = (ms?: number) => React.act(async () => { for (const t of [...timers.values()]) if (ms === undefined ? t.ms !== FAST : t.ms === ms) t.callback(); await Promise.resolve(); });
const FAST = 1500;
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
beforeEach(() => { restoreTimers(); setVisibility("visible"); });
async function mount(load: () => Promise<AssistantStatusView>, pollMs = LONG, visible = true, extra: Partial<React.ComponentProps<typeof AssistantStatus>> = {}) {
  await React.act(async () => { root.render(<AssistantStatus load={load} pollMs={pollMs} visible={visible} loadPending={async () => []} pendingPollMs={LONG} {...extra} />); });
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
  // An older keryx sends no summary: the card names the class, kind and tool, the project folder and the session by name.
  for (const part of ["permission", "tool", "Bash", "alpha", "Fix login"]) expect(pending[0]!.textContent).toContain(part);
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
  expect(timers.size).toBe(2);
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

test("a bot the remote hub uses reads as off, not as a failed delivery", async () => {
  await mount(async () => ({ ...status, telegram: { lastError: { kind: "same-bot", host: "api.telegram.org" } } }));
  const text = host.textContent ?? "";
  expect(text).toContain("Off: the remote hub uses this bot");
  expect(text).not.toContain("Last delivery failed");
});

test("a running assistant whose pid is unknown shows Running without a pid", async () => {
  await mount(async () => ({ ...status, pid: null }));
  const text = host.textContent ?? "";
  expect(text).toContain("Running");
  expect(text).not.toContain("pid");
});

test("a status without answerable requests has no form fields and no answer buttons", async () => {
  await mount(async () => status);
  expect(host.querySelectorAll("input, textarea, select, form")).toHaveLength(0);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  const labels = Array.from(host.querySelectorAll("button")).map((b) => b.textContent?.trim() ?? "");
  expect(labels).toHaveLength(2);
  expect(labels[0]).toBe("Refresh");
  expect(labels[1]).toContain("Bash");
});

test("a hidden (retained) view does not poll, and showing it again reads once", async () => {
  let calls = 0;
  const load = async () => { calls += 1; return status; };
  installManualTimers();
  await mount(load, 10, false);
  const afterMount = calls;
  expect(timers.size).toBe(2);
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

test("a banner's text wraps inside a long path, so an error cannot widen the 320px column", () => {
  const css = readFileSync(new URL("../styles/components.css", import.meta.url), "utf8");
  const text = /\.inline-banner > span\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(text).toMatch(/min-width:\s*0/);
  expect(text).toMatch(/overflow-wrap:\s*anywhere/);
});

// ---- pending requests: cards, dialog, answers, fast poll ---------------------------------------------------------

const raised = new Date(Date.now() - 120_000).toISOString();
const permission: PendingView = {
  id: "perm1", sessionId: "s1", project: "/dev/alpha", class: "permission", kind: "tool", tool: "Bash", raisedAt: raised, status: "waiting",
  sessionName: "Login work", requestKind: "permission", summary: "Run bun test in alpha", detail: "bun test --watch\nin /dev/alpha",
  verbs: ["allow", "deny"],
};
const question: PendingView = {
  id: "q1", sessionId: "s2", project: "/dev/beta/", class: "question", kind: "ask", tool: "AskUserQuestion", raisedAt: raised, status: "waiting",
  requestKind: "question", summary: "Which database?", detail: "Which database should the migration target?",
  verbs: ["answer", "deny"], allowFreeform: true,
  options: [
    { id: "pg", label: "Postgres", description: "The shared server", recommended: true },
    { id: "sqlite", label: "SQLite", description: "", recommended: false },
  ],
};
const withPending = (pending: PendingView[]): AssistantStatusView => ({ ...status, pending });
type Call = [string, string, string | undefined];
function recorder(fail?: string) {
  const calls: Call[] = [];
  const answer = async (id: string, decision: string, text?: string) => {
    calls.push([id, decision, text]);
    if (fail) throw new Error(fail);
    return {};
  };
  return { calls, answer };
}
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const card = (index = 0) => host.querySelectorAll<HTMLButtonElement>("button.assistant-pending-open")[index]!;
async function openCard(index = 0) {
  const el = card(index);
  el.focus();
  await React.act(async () => { el.click(); });
}
const settle = () => React.act(async () => { await Promise.resolve(); await Promise.resolve(); });

test("a pending card shows the project folder, the session, the kind, the excerpt and the age", async () => {
  await mount(async () => withPending([permission, question]));
  const cards = Array.from(host.querySelectorAll('ul[aria-label="Pending requests"] > li'));
  expect(cards).toHaveLength(2);
  const first = cards[0]!.textContent ?? "";
  for (const part of ["Permission", "alpha", "Login work", "Run bun test in alpha", "2 min"]) expect(first).toContain(part);
  expect(first).not.toContain("/dev/alpha");
  const second = cards[1]!.textContent ?? "";
  // A session without a name of its own is named by the status's session list, else by its id.
  for (const part of ["Question", "beta", "Docs pass", "Which database?"]) expect(second).toContain(part);
  expect(cards[0]!.querySelector("time")).not.toBeNull();
});

test("a request raised after outside text warns on its card and in its dialog; another one does not", async () => {
  const warning = "This call follows content from an untrusted source";
  await mount(async () => withPending([{ ...permission, untrustedOrigin: true }]));
  expect(host.querySelector('ul[aria-label="Pending requests"] > li')?.textContent).toContain(warning);
  await openCard();
  expect(dialog()?.textContent).toContain(warning);
});

test("a request raised without outside text shows no warning", async () => {
  await mount(async () => withPending([permission]));
  await openCard();
  expect(document.body.textContent).not.toContain("untrusted source");
});

test("clicking a card opens the dialog with the full text and moves focus inside; Escape closes and focus returns to the card", async () => {
  await mount(async () => withPending([permission]));
  expect(dialog()).toBeNull();
  await openCard();
  const d = dialog()!;
  expect(d.getAttribute("aria-modal")).toBe("true");
  expect(d.getAttribute("aria-labelledby")).not.toBe(null);
  expect(document.getElementById(d.getAttribute("aria-labelledby")!)?.textContent).toBe("Permission request");
  expect(d.querySelector("pre")?.textContent).toBe("bun test --watch\nin /dev/alpha");
  expect(d.contains(document.activeElement)).toBe(true);
  await React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(card());
});

test("Allow once and Reject on a permission call the answer with allow and deny, from the card and from the dialog", async () => {
  const { calls, answer } = recorder();
  await mount(async () => withPending([permission]), LONG, true, { answer, loadPending: async () => [permission] });
  await React.act(async () => { button("Allow once")!.click(); });
  await React.act(async () => { button("Reject")!.click(); });
  expect(calls).toEqual([["perm1", "allow", undefined], ["perm1", "deny", undefined]]);
  await openCard();
  const inDialog = (label: string) => Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
  await React.act(async () => { inDialog("Allow once").click(); });
  expect(calls[2]).toEqual(["perm1", "allow", undefined]);
  // A recorded answer closes the dialog.
  expect(dialog()).toBeNull();
});

test("a question: an option answers with its id, the recommended one is marked, Dismiss denies", async () => {
  const { calls, answer } = recorder();
  await mount(async () => withPending([question]), LONG, true, { answer, loadPending: async () => [question] });
  expect(host.querySelector(".assistant-pending-actions")).toBeNull();
  await openCard();
  const d = dialog()!;
  expect(d.textContent).toContain("Postgres (recommended)");
  expect(d.textContent).not.toContain("SQLite (recommended)");
  const option = Array.from(d.querySelectorAll("button")).find((b) => b.textContent?.startsWith("Postgres"))!;
  await React.act(async () => { option.click(); });
  expect(calls).toEqual([["q1", "answer", "pg"]]);
  await openCard();
  await React.act(async () => { Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Dismiss")!.click(); });
  expect(calls[1]).toEqual(["q1", "deny", undefined]);
});

test("free text goes to the answer as typed, and Send answer stays off while the field is empty", async () => {
  const { calls, answer } = recorder();
  await mount(async () => withPending([question]), LONG, true, { answer, loadPending: async () => [question] });
  await openCard();
  const send = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Send answer")!;
  expect(send.disabled).toBe(true);
  const field = dialog()!.querySelector("textarea")!;
  await React.act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(field, "Use DuckDB, please");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(send.disabled).toBe(false);
  await React.act(async () => { send.click(); });
  expect(calls).toEqual([["q1", "answer", "Use DuckDB, please"]]);
});

test("a question without freeform offers no text field", async () => {
  await mount(async () => withPending([{ ...question, allowFreeform: false }]));
  await openCard();
  expect(dialog()!.querySelector("textarea")).toBeNull();
});

test("the CLI's refusal shows inline in the dialog, the dialog stays open, and the list is read again", async () => {
  const { calls, answer } = recorder("already answered");
  let reads = 0;
  await mount(async () => withPending([permission]), LONG, true, { answer, loadPending: async () => { reads += 1; return [permission]; } });
  await openCard();
  await React.act(async () => { Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Reject")!.click(); });
  await settle();
  expect(calls).toHaveLength(1);
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe("already answered");
  expect(reads).toBe(1);
  // The buttons work again after the refusal.
  expect(Array.from(dialog()!.querySelectorAll("button")).every((b) => !b.disabled)).toBe(true);
});

test("a refusal of a quick answer shows on the card", async () => {
  const { answer } = recorder("no longer waiting");
  await mount(async () => withPending([permission]), LONG, true, { answer, loadPending: async () => [permission] });
  await React.act(async () => { button("Allow once")!.click(); });
  await settle();
  expect(host.querySelector('li [role="alert"]')?.textContent).toBe("no longer waiting");
});

test("while an answer is in flight the request's buttons are disabled and busy", async () => {
  let release: () => void = () => {};
  const answer = () => new Promise<unknown>((resolve) => { release = () => resolve({}); });
  await mount(async () => withPending([permission]), LONG, true, { answer, loadPending: async () => [permission] });
  await React.act(async () => { button("Allow once")!.click(); });
  for (const label of ["Allow once", "Reject"]) {
    expect(button(label)!.disabled).toBe(true);
    expect(button(label)!.getAttribute("aria-busy")).toBe("true");
  }
  await React.act(async () => { release(); });
  expect(button("Allow once")!.disabled).toBe(false);
});

test("without verbs (an older keryx) the card opens its dialog but offers no answer", async () => {
  const old: PendingView = { ...permission };
  delete old.verbs;
  await mount(async () => withPending([old]));
  expect(button("Allow once")).toBeUndefined();
  expect(button("Reject")).toBeUndefined();
  await openCard();
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector("pre")?.textContent).toContain("bun test");
  expect(Array.from(dialog()!.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["Close"]);
  await React.act(async () => { Array.from(dialog()!.querySelectorAll("button"))[0]!.click(); });
  expect(dialog()).toBeNull();
});

test("a request that leaves the list while its dialog is open turns the controls off", async () => {
  let list: PendingView[] = [permission];
  installManualTimers();
  await mount(async () => withPending(list), LONG, true, { loadPending: async () => list, pendingPollMs: FAST });
  await openCard();
  list = [];
  await tick(FAST);
  expect(dialog()!.textContent).toContain("no longer waiting");
  expect(Array.from(dialog()!.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["Close"]);
});

test("the fast pending poll replaces the pending list between status reads, and skips a tick while hidden or in flight", async () => {
  let statusReads = 0;
  let pendingReads = 0;
  let list: PendingView[] = [];
  installManualTimers();
  await mount(async () => { statusReads += 1; return withPending([]); }, 5000, true, { loadPending: async () => { pendingReads += 1; return list; }, pendingPollMs: FAST });
  expect(host.textContent).toContain("Nothing is waiting for an answer.");
  const reads = statusReads;
  list = [permission];
  await tick(FAST);
  expect(pendingReads).toBe(1);
  expect(statusReads).toBe(reads);
  expect(host.textContent).toContain("Run bun test in alpha");
  setVisibility("hidden");
  await tick(FAST);
  expect(pendingReads).toBe(1);
  setVisibility("visible");
  list = [];
  await tick(FAST);
  expect(host.textContent).toContain("Nothing is waiting for an answer.");
});

test("after an answer the list is read again at once, not at the next tick", async () => {
  const { answer } = recorder();
  let list: PendingView[] = [permission];
  let reads = 0;
  await mount(async () => withPending([permission]), LONG, true, { answer, loadPending: async () => { reads += 1; return list; } });
  list = [];
  await React.act(async () => { button("Allow once")!.click(); });
  await settle();
  expect(reads).toBe(1);
  expect(host.textContent).toContain("Nothing is waiting for an answer.");
});

test("AV-0.3: the panel reads again when the chat beside it hears something, and not while a read runs or the view is hidden", async () => {
  let calls = 0;
  const load = async () => { calls += 1; return status; };
  await mount(load, LONG, true, { refreshSignal: "1:false" });
  const first = calls;
  await mount(load, LONG, true, { refreshSignal: "1:false" });
  expect(calls).toBe(first);
  await mount(load, LONG, true, { refreshSignal: "2:true" });
  await React.act(async () => { await Promise.resolve(); });
  expect(calls).toBe(first + 1);
  await mount(load, LONG, false, { refreshSignal: "3:false" });
  expect(calls).toBe(first + 1);
});

test("P3: a chat the background process hosts shows its state and attached apps; without one there is no row", async () => {
  await mount(async () => ({ ...status, chatService: { state: "running", restarts: 1, lastExit: "SIGKILL", attached: 2 } }));
  expect(host.textContent).toContain("Runs in the background, also with Keryx closed. Open in 2 apps. Restarted 1 time, last exit: SIGKILL.");
  await React.act(() => root.render(null));
  await mount(async () => ({ ...status, chatService: null }));
  expect(host.textContent).not.toContain("Assistant chat");
});

test("with nothing waiting the pending poll reads every third tick, and a request brings every tick back", async () => {
  let reads = 0;
  let list: PendingView[] = [];
  installManualTimers();
  await mount(async () => withPending(list), LONG, true, { loadPending: async () => { reads += 1; return list; }, pendingPollMs: FAST });
  const ticks = async (count: number) => { const before = reads; for (let i = 0; i < count; i += 1) await tick(FAST); return reads - before; };
  expect(await ticks(4)).toBe(4);
  expect(await ticks(6)).toBe(2);
  list = [permission];
  expect(await ticks(3)).toBe(1);
  expect(host.textContent).toContain("Run bun test in alpha");
  expect(await ticks(3)).toBe(3);
});

test("a chat signal ends the idle pending poll", async () => {
  let reads = 0;
  installManualTimers();
  const extra = { loadPending: async () => { reads += 1; return []; }, pendingPollMs: FAST };
  await mount(async () => withPending([]), LONG, true, { ...extra, refreshSignal: 1 });
  for (let i = 0; i < 5; i += 1) await tick(FAST);
  expect(reads).toBe(4);
  await mount(async () => withPending([]), LONG, true, { ...extra, refreshSignal: 2 });
  await tick(FAST);
  expect(reads).toBe(5);
});

// ---- the sessions the assistant created ----

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const createdRow = (sessionId: string, name: string, projectPath: string, state: "waiting" | "working" | "idle" = "idle") =>
  ({ sessionId, name, projectPath, state, createdAt: minutesAgo(60), updatedAt: minutesAgo(5) });
const withCreated = (createdSessions: AssistantStatusView["createdSessions"]): AssistantStatusView => ({ ...status, createdSessions });
/** A host whose windows report `live` and `notViewed`; `change` is its event. */
function signalHost(live: { sessionId: string; status: string }[] = [], notViewed: string[] = []) {
  const handlers = new Set<() => void>();
  const state = { live, notViewed };
  return {
    state,
    change: () => React.act(async () => { for (const handler of handlers) handler(); await Promise.resolve(); await Promise.resolve(); }),
    channel: {
      live: async () => state.live as never,
      notViewed: async () => state.notViewed.map((sessionId) => ({ sessionId })),
      listen: async (handler: () => void) => { handlers.add(handler); return () => void handlers.delete(handler); },
    },
  };
}
const createdRows = (group: string) => Array.from(host.querySelectorAll(`ul[aria-label="Assistant sessions: ${group}"] li`));

test("the created sessions come in groups, each row with its state in words and its project; other live sessions stay apart", async () => {
  const signals = signalHost([{ sessionId: "c4", status: "background" }], ["c3"]);
  await mount(async () => ({ ...withCreated([
    createdRow("c1", "Fix login", "/dev/alpha", "waiting"), createdRow("c2", "Write docs", "/dev/beta", "working"),
    createdRow("c3", "Add tests", "/dev/alpha"), createdRow("c4", "Watch CI", "/dev/beta"), createdRow("s1", "Old work", "/dev/alpha"),
  ]), pending: [{ ...permission, sessionId: "c1" }] }), LONG, true, {
    onOpenSession: async () => {}, signalChannel: signals.channel,
  });
  await waitFor(() => createdRows("Needs you").length === 1 && createdRows("Working").length === 2);
  expect(createdRows("Needs you")[0]?.textContent).toContain("Fix loginalphaAsks for permission");
  expect(createdRows("Working").map((li) => li.getAttribute("data-status"))).toEqual(["working", "background"]);
  expect(createdRows("Recent").map((li) => li.querySelector(".created-session-state")?.textContent)).toEqual(["Finished, not viewed", "Idle"]);
  const others = Array.from(host.querySelectorAll('ul[aria-label="Live sessions"] li'));
  expect(others.map((li) => li.textContent).join()).toContain("Docs pass");
  expect(others).toHaveLength(1);
});

test("a change in a window shows at once, and a request already answered no longer waits", async () => {
  const signals = signalHost();
  await mount(async () => withCreated([createdRow("c1", "Fix login", "/dev/alpha", "waiting")]), LONG, true, { onOpenSession: async () => {}, signalChannel: signals.channel });
  expect(createdRows("Working")).toHaveLength(1);
  signals.state.live = [{ sessionId: "c1", status: "question" }];
  await signals.change();
  await waitFor(() => createdRows("Needs you").length === 1);
  expect(createdRows("Needs you")[0]?.textContent).toContain("Asks a question");
});

test("a click opens the session in its project; a refusal is said and the rows work again", async () => {
  const opened: string[][] = [];
  let refuse = true;
  await mount(async () => withCreated([createdRow("c1", "Fix login", "/dev/alpha"), createdRow("c2", "Write docs", "/dev/beta")]), LONG, true, {
    signalChannel: signalHost().channel,
    onOpenSession: async (project, id) => { opened.push([project, id]); if (refuse) throw new Error("the folder is gone"); },
  });
  const row = () => createdRows("Recent")[1]!.querySelector("button")!;
  await React.act(async () => { row().click(); });
  expect(opened).toEqual([["/dev/beta", "c2"]]);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open the session in beta: the folder is gone");
  expect(row().disabled).toBe(false);
  refuse = false;
  await React.act(async () => { row().click(); });
  expect(host.textContent).not.toContain("Could not open");
});

test("a long Recent list is cut until asked for; none says how to begin; an older keryx keeps the one list", async () => {
  const extra = { onOpenSession: async () => {}, signalChannel: signalHost().channel };
  await mount(async () => withCreated(Array.from({ length: 9 }, (_, n) => createdRow(`c${n}`, `Task ${n}`, "/dev/alpha"))), LONG, true, extra);
  expect(createdRows("Recent")).toHaveLength(6);
  await React.act(async () => { button("Show all 9")!.click(); });
  expect(createdRows("Recent")).toHaveLength(9);
  await React.act(async () => root.render(null));
  await mount(async () => withCreated([]), LONG, true, extra);
  expect(host.textContent).toContain("Ask the assistant to start work in a project");
  await React.act(async () => root.render(null));
  await mount(async () => status, LONG, true, extra);
  expect(host.textContent).not.toContain("Assistant sessions");
  expect(host.querySelectorAll('ul[aria-label="Live sessions"] li')).toHaveLength(2);
});
