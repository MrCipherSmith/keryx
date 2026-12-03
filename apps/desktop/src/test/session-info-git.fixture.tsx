import assert from "node:assert/strict";
import type { GitInfo } from "../platform/commands";
import { registerDom, unregisterDom } from "./dom";

// The backend resolves its host only once, so exercise the native seam in an isolated process.
registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const reads: { target: unknown; resolve: (git: GitInfo | null) => void }[] = [];
mockIPC((command, args) => {
  if (command === "git_info") return new Promise<GitInfo | null>(resolve => {
    reads.push({ target: (args as Record<string, unknown>).cwd, resolve });
  });
  return null;
});
const { backend } = await import("../platform/backend");
assert.equal((await backend()).kind, "tauri");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ToastProvider } = await import("../components/Toasts");
const { SessionInfoPanel } = await import("../session/SessionInfoPanel");
const { shownView, initialState } = await import("../session/reducer");
const element = document.createElement("div");
document.body.append(element);
const root = createRoot(element);
let copied = "";
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => { copied = s; } } });
const cwd = "/work/checkout";
const full = "0123456789abcdef".repeat(4);
const git: GitInfo = { branch: "fix/parser", commit: full, worktree: "parser-wt", upstream: "origin/fix/parser", ahead: 2, behind: 1, changed: 0 };
const environment = () => element.querySelector('[aria-label="Environment"]')!;
async function show(host: string | undefined, busy = true) {
  const state = { ...shownView(initialState), sessionId: "sid", busy };
  await React.act(async () => root.render(<ToastProvider><SessionInfoPanel permissions={[]} asks={[]} onShowSubagent={() => {}} state={state} cwd={cwd} host={host} projectName="Checkout" /></ToastProvider>));
}
async function answer(n: number, data: GitInfo | null) {
  await React.act(async () => { reads[n]!.resolve(data); });
}
try {
  await show(undefined);
  assert.deepEqual(reads.map(r => r.target), [cwd], "read the checkout even when Info opens during a turn");
  await show("first");
  assert.equal(reads[1]?.target, "ssh:first:/work/checkout");
  await answer(1, git);
  assert.match(environment().textContent!, /parser-wt/);
  assert.match(environment().textContent!, /origin\/fix\/parser/);
  const copy = environment().querySelector<HTMLButtonElement>('button[aria-label="Copy commit SHA"]')!;
  assert.ok(copy);
  assert.equal(copy.closest(".info-row")?.querySelector(".info-val")?.textContent, full.slice(0, 9));
  await React.act(async () => copy.click());
  assert.equal(copied, full);

  await show("second");
  assert.equal(reads[2]?.target, "ssh:second:/work/checkout");
  assert.doesNotMatch(environment().textContent!, /parser-wt/);
  await answer(0, { ...git, worktree: "stale-local" });
  assert.doesNotMatch(environment().textContent!, /stale-local/);
  await answer(2, { ...git, branch: null, upstream: null, worktree: null, changed: 1 });
  assert.match(environment().textContent!, /detached/i);
  assert.match(environment().textContent!, /1 changed file/);
  assert.doesNotMatch(environment().textContent!, /origin\/fix\/parser/);
  await show("second", false);
  await answer(3, null);
  assert.match(environment().textContent!, /Not a git checkout/);
  assert.equal(environment().querySelector('button[aria-label="Copy commit SHA"]'), null);
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
