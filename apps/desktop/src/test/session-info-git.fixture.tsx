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
const { useCheckoutStatus } = await import("../session/useCheckoutStatus");
const { GitStatus } = await import("../session/GitStatus");
const { projectTarget } = await import("../shell/projectConfig");
const { notifyWorktreeChanged } = await import("../panels/useWorktreeRefresh");
function Fixture({ host, busy, sessionId, visible }: { host?: string; busy: boolean; sessionId: string; visible: boolean }) {
  const state = { ...shownView(initialState), busy, sessionId };
  const checkout = useCheckoutStatus(projectTarget({ path: cwd, host }), cwd, visible);
  return <ToastProvider>
    <GitStatus {...checkout} />
    <SessionInfoPanel git={checkout.git} gitRefreshing={checkout.refreshing} permissions={[]} asks={[]} onShowSubagent={() => {}} state={state} cwd={cwd} host={host} projectName="Checkout" />
  </ToastProvider>;
}
async function show(host: string | undefined, busy = true, sessionId = "sid", visible = true) {
  await React.act(async () => root.render(<Fixture host={host} busy={busy} sessionId={sessionId} visible={visible} />));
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
  const remoteHead = "c".repeat(40);
  await answer(2, { ...git, commit: remoteHead, branch: null, upstream: null, worktree: null, changed: 1 });
  assert.match(environment().textContent!, /detached/i);
  assert.match(environment().textContent!, /1 changed file/);
  assert.doesNotMatch(environment().textContent!, /origin\/fix\/parser/);
  await answer(0, { ...git, commit: "d".repeat(40), worktree: "stale-local" });
  assert.equal(element.querySelector(".git-name")?.textContent, remoteHead.slice(0, 9), "the late local scan must keep the SSH HEAD visible");
  const remoteCopy = environment().querySelector<HTMLButtonElement>('button[aria-label="Copy commit SHA"]')!;
  assert.ok(remoteCopy);
  await React.act(async () => remoteCopy.click());
  assert.equal(copied, remoteHead, "Info must still copy the complete SHA of the current SSH checkout");
  await show("second", false);
  await show("second", true, "another");
  await show("second", false, "another");
  assert.equal(reads.length, 3, "switching sessions or busy edges do not start Git scans");
  await React.act(async () => { notifyWorktreeChanged("/other"); });
  assert.equal(reads.length, 3);
  await React.act(async () => { notifyWorktreeChanged(cwd); });
  assert.equal(reads.length, 4, "a turn finishing in any session refreshes this checkout");
  assert.equal(remoteCopy.disabled, true, "a worktree change immediately disables copying the previous HEAD");
  assert.equal(element.querySelector(".git-name")?.textContent, remoteHead.slice(0, 9));
  copied = "";
  await React.act(async () => remoteCopy.click());
  assert.equal(copied, "", "the previous commit cannot reach the clipboard while the new read is pending");
  await React.act(async () => { notifyWorktreeChanged(cwd); window.dispatchEvent(new Event("focus")); });
  await show("second", false, "another", false);
  await show("second", false, "another", true);
  assert.equal(reads.length, 4, "a burst of signals and reappearance do not overlap a scan");
  const newHead = "a".repeat(40);
  await answer(3, { ...git, commit: "b".repeat(40), branch: "obsolete-scan" });
  assert.equal(reads.length, 5, "a newer worktree update gets exactly one trailing scan");
  assert.doesNotMatch(environment().textContent!, /obsolete-scan/);
  await answer(4, { ...git, branch: null, commit: newHead });
  assert.equal(element.querySelector(".git-name")?.textContent, newHead.slice(0, 9));
  const updated = environment().querySelector<HTMLButtonElement>('button[aria-label="Copy commit SHA"]')!;
  assert.equal(updated.disabled, false);
  await React.act(async () => updated.click());
  assert.equal(copied, newHead, "a background commit updates Info and footer together");
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  assert.equal(updated.disabled, true, "returning to the window waits for a fresh HEAD before copying");
  await answer(5, { ...git, commit: "a".repeat(39) + "!" });
  assert.equal(environment().querySelector('button[aria-label="Copy commit SHA"]'), null, "malformed data cannot reach the clipboard");
  await React.act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await answer(6, null);
  assert.match(environment().textContent!, /Not a git checkout/);
  assert.equal(environment().querySelector('button[aria-label="Copy commit SHA"]'), null);
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
