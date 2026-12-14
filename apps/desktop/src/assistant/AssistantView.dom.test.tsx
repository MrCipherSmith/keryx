import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantStatusView } from "../platform/assistant";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AssistantView: typeof import("./AssistantView").AssistantView;

const status: AssistantStatusView = {
  running: true,
  pid: 4242,
  telegram: { lastError: { kind: "timeout", host: "api.telegram.org" } },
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
  AssistantView = (await import("./AssistantView")).AssistantView;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

const LONG = 3_600_000; // no poll fires inside a test unless one asks for it
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
async function mount(load: () => Promise<AssistantStatusView>, pollMs = LONG) {
  await React.act(async () => { root.render(<AssistantView load={load} pollMs={pollMs} />); });
  await React.act(async () => { await Promise.resolve(); });
}

test("renders the process, Telegram error, sessions with sources and the pending list", async () => {
  await mount(async () => status);
  const text = host.textContent ?? "";
  expect(text).toContain("Running, pid 4242");
  expect(text).toContain("Last delivery failed: timeout at api.telegram.org");
  expect(text).toContain("Sources covered: claude, codex");
  const sessions = Array.from(host.querySelectorAll('ul[aria-label="Live sessions"] li'));
  expect(sessions).toHaveLength(2);
  expect(sessions[0]!.textContent).toContain("Fix login");
  expect(sessions[0]!.textContent).toContain("/dev/alpha");
  expect(sessions[0]!.textContent).toContain("claude");
  expect(sessions[0]!.textContent).toContain("2 pending");
  const pending = Array.from(host.querySelectorAll('ul[aria-label="Pending requests"] li'));
  expect(pending).toHaveLength(1);
  for (const part of ["permission", "tool", "Bash", "/dev/alpha", "waiting"]) expect(pending[0]!.textContent).toContain(part);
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
  expect(retry).toBeDefined();
  await React.act(async () => { retry!.click(); });
  await React.act(async () => { await Promise.resolve(); });
  expect(calls).toBe(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("Fix login");
});

test("Refresh reads again and the view polls on its interval", async () => {
  let calls = 0;
  await mount(async () => { calls += 1; return status; }, 20);
  const first = calls;
  expect(first).toBeGreaterThanOrEqual(1);
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
  expect(calls).toBeGreaterThan(first);
  const before = calls;
  await React.act(async () => { button("Refresh")!.click(); });
  expect(calls).toBeGreaterThan(before);
});

test("the view is read-only: no form fields and no action beyond Refresh and Retry", async () => {
  await mount(async () => status);
  expect(host.querySelectorAll("input, textarea, select, form")).toHaveLength(0);
  const labels = Array.from(host.querySelectorAll("button")).map((b) => b.textContent?.trim());
  expect(labels).toEqual(["Refresh"]);
  expect(host.textContent).toContain("Read-only");
});
