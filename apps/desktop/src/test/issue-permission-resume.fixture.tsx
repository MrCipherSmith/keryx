import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { ToastProvider } = await import("../components/Toasts");
const { SessionView } = await import("../session/SessionView");
const { useAcpSession } = await import("../session/useAcpSession");

const cwd = "/fixture/issue";
const sessionId = "linked-issue";
const unrelatedId = "another-session";
const launchId = "verified-issue-launch";
const command = ["printf 'a\\n'", ...Array.from({ length: 100 }, (_, i) => `printf 'line ${i}\\n'`), "printf 'last line\\n'"].join("\n");
let starts = 0;
const loads: string[] = [];
const turns: Array<{ id: number; sessionId: string; meta: unknown }> = [];
const answers: Array<{ id: string; result: unknown }> = [];
const inbound = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));
const ask = (owner: string, id: string) => inbound({
  method: "session/request_permission", id,
  params: {
    sessionId: owner,
    toolCall: { toolCallId: "shell-1", title: "Inspect the saved Flow", kind: "execute", rawInput: { command } },
    options: [
      { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    ],
  },
});

mockWindows("issue-permission-resume");
mockIPC(async (cmd, args) => {
  if (cmd === "acp_start") {
    starts++;
    return { keryxPath: "/fixture/keryx" };
  }
  if (cmd === "version_check") return { ok: true };
  if (cmd !== "acp_send") return null;
  const { method, params, id, result } = JSON.parse(String((args as { message: string }).message));
  if (method === "session/prompt") {
    turns.push({ id, sessionId: params.sessionId, meta: params._meta?.keryx });
  } else if (!method && id != null) {
    answers.push({ id, result });
  } else if (id != null) {
    if (method === "session/load") loads.push(params.sessionId);
    const answer = method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, issuePreparation: true } } }
      : method === "session/list" ? { sessions: [{ sessionId: unrelatedId, cwd, title: "Other session", _meta: { keryx: { messageCount: 0 } } }] }
      : method === "session/load" && starts > 1 && params.sessionId === sessionId ? { _meta: { keryx: { pendingIssuePreparation: true } } } : {};
    await inbound({ id, result: answer });
  }
  return null;
}, { shouldMockEvents: true });

function Workspace() {
  const s = useAcpSession(cwd, "ssh-fixture");
  const [view, setView] = React.useState("issue");
  return <ToastProvider>
    <nav>
      <button type="button" onClick={() => void s.openIssueSession(sessionId, { launchId, text: "Prepare this Flow." }).then(() => setView("session"))}>Prepare Flow</button>
      <button type="button" onClick={() => setView("pull-request")}>Pull requests</button>
      <button type="button" onClick={() => { void s.loadSession(sessionId).then(() => setView("session")); }}>Return to issue session</button>
    </nav>
    <main>
      <div hidden={view !== "session"}><SessionView s={s} cwd={cwd} projectName="Issue checkout" host="ssh-fixture"
        onGoFlows={() => {}} onGoSettings={() => {}} onProviders={() => {}} narrow={false} visible={view === "session"} /></div>
      <data className="pending-permissions" value={s.permissions.length}>{s.permissions.length}</data>
    </main>
    <output>{s.state.phase}:{s.state.sessionId}:{s.state.busy ? "busy" : "idle"}</output>
  </ToastProvider>;
}

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await React.act(async () => { await new Promise(r => setTimeout(r, 10)); });
  assert.ok(check(), `Window is ${output()}, loaded ${loads.join(", ")}, ${starts} ACP starts, ${turns.length} prompts, ${answers.length} answers. ${host.querySelector('[role="alert"]')?.textContent ?? ""}`);
}
const button = (label: string, area: ParentNode = host) => [...area.querySelectorAll("button")].find(b => b.textContent?.trim().startsWith(label));
// The approval card is docked in the session view; a hidden view draws none.
const card = () => [...document.querySelectorAll<HTMLElement>("[data-permission-card]")].find(el => !el.closest("[hidden]")) ?? null;
const pendingPermissions = () => Number(host.querySelector(".pending-permissions")?.textContent);
const output = () => host.querySelector("output")?.textContent;

try {
  await React.act(async () => root.render(<Workspace />));
  await waitFor(() => output() === `ready:${unrelatedId}:idle`);
  await React.act(async () => button("Prepare Flow")!.click());
  await waitFor(() => turns.length === 1);
  assert.deepEqual(turns[0]?.meta, { issueLaunchId: launchId });
  await React.act(async () => button("Pull requests")!.click());
  await React.act(async () => { await ask(sessionId, "wire:1"); });
  // Asked while another view is shown: the request waits for the session view, unanswered.
  assert.equal(pendingPermissions(), 1);
  assert.equal(card(), null);
  await React.act(async () => { await emit("acp://exit", { code: 255, stderrTail: "SSH disconnected" }); });
  assert.equal(pendingPermissions(), 0);
  assert.deepEqual(answers, []);

  await React.act(async () => button("Return to issue session")!.click());
  await waitFor(() => Boolean(button("Reconnect")));
  await React.act(async () => button("Reconnect")!.click());
  await waitFor(() => Boolean(button("Resume preparation")));
  assert.equal(loads.at(-1), sessionId);
  assert.equal(card(), null);
  assert.equal(turns.length, 1);
  const resume = button("Resume preparation")!;
  await React.act(async () => { resume.click(); resume.click(); });
  await waitFor(() => turns.length === 2);
  assert.deepEqual(turns[1]?.meta, { resumeIssuePreparation: true });
  assert.equal(turns[1]?.sessionId, sessionId);

  // The unrelated session is not held on this connection, even while an issue turn is live.
  await React.act(async () => { await ask(unrelatedId, "orphan"); });
  await waitFor(() => answers.length === 1);
  assert.deepEqual(answers[0], { id: "orphan", result: { outcome: { outcome: "cancelled" } } });
  assert.equal(card(), null);
  await React.act(async () => { await ask(sessionId, "wire:1"); });
  const shown = card()!;
  const details = shown.querySelector<HTMLElement>('[aria-label="Request details"]');
  assert.equal(details?.tabIndex, 0);
  assert.ok(details?.textContent?.includes("last line"));
  assert.ok(button("Reject", shown));
  const allow = button("Allow once", shown)!;
  await React.act(async () => { allow.click(); allow.click(); });
  await waitFor(() => answers.length === 2);
  assert.deepEqual(answers[1], { id: "wire:1", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await React.act(async () => { await inbound({
    id: turns[1]!.id, result: { stopReason: "end_turn", _meta: { keryx: { pendingIssuePreparation: false } } },
  }); });
  await waitFor(() => output() === `ready:${sessionId}:idle`);
  assert.equal(card(), null);
  assert.equal(button("Resume preparation"), undefined);
  assert.equal(turns.length, 2);
  assert.equal(answers.length, 2);
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
