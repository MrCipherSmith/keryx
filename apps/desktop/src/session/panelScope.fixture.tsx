// The side panel's session scope as the real `useAcpSession` hook owns it, with keryx and the host faked over
// Tauri's IPC mocks. Run as its own process (PanelScope.dom.test.tsx), so the mocks cannot leak into other test
// files. One script:
//   session/new registers the panel tools under a `new:<uuid>` scope and binds it to the id keryx returns; a
//   create keryx refuses, or answers without an id, discards that registration, and an accepted one does not;
//   session/load and a child's terminal carry the bound scope (a session never bound carries its own id); a
//   session moved to the Trash has the host close what its scope owns, and its element picks are dropped.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "../test/dom";

registerDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { CHILD_RESUME_COMMAND } = await import("../acp/types");
const { panelSessionScope } = await import("../panels/panelSessionScope");
const { addPick, picksOf } = await import("../panels/elementPicks");

type Json = Record<string, unknown>;
const CWD = "/fixture/panel-scope";
/** Host commands of the panel the window invoked, in order. */
const invoked: Array<{ cmd: string; args: Json }> = [];
const HOST = new Set(["panel_mcp_entry", "panel_mcp_discard", "panel_session_close", "pty_open_run"]);
/** Every session/new and session/load the window sent. */
const news: Json[] = [];
const loads: Json[] = [];
/** How keryx answers the next session/new. */
let nextNew: "ok" | "reject" | "noid" = "ok";
let nextSession = 1;
let starts = 0;
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));

mockWindows("panel-scope");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Json;
    if (HOST.has(cmd)) {
      invoked.push({ cmd, args: a });
      // The entry says which scope it was minted for, so a request that carries it can be read back.
      if (cmd === "panel_mcp_entry") return { name: "keryx-panels", command: "/fixture/app", args: ["--panel-mcp"], env: [{ name: "SCOPE", value: a.sessionId }] };
      if (cmd === "pty_open_run") return { id: 7, title: a.title, owner: "user", cwd: a.cwd, running: true, exitCode: null, sessionId: a.sessionId };
      return null;
    }
    if (cmd === "acp_start") {
      starts += 1;
      return { keryxPath: "/fixture/keryx" };
    }
    if (cmd === "version_check") return { ok: true };
    if (cmd !== "acp_send") return null;
    const { method, params, id } = JSON.parse(String(a.message)) as { method?: string; params: Json; id?: number };
    if (method === undefined || id === undefined) return null;
    if (method === "session/new") {
      news.push(params);
      if (nextNew === "reject") {
        await send({ id, error: { code: -32603, message: "keryx refused the session" } });
        return null;
      }
      await send({ id, result: nextNew === "noid" ? {} : { sessionId: `s${nextSession++}` } });
      return null;
    }
    if (method === "session/load") loads.push(params);
    const answer =
      method === "initialize"
        ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, extensions: [] } } }
        : method === "session/list" ? { sessions: [] }
        : method === CHILD_RESUME_COMMAND ? { argv: ["claude", "--resume", "child-1"], cwd: CWD }
        : {};
    await send({ id, result: answer });
    return null;
  },
  { shouldMockEvents: true },
);

const { useAcpSession } = await import("./useAcpSession");

let session!: ReturnType<typeof useAcpSession>;
function Workspace() {
  session = useAcpSession(CWD);
  return null;
}

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const settle = () => React.act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 500 && !check(); i++) await settle();
  assert.ok(check(), `never reached: ${what}`);
}
const calls = (cmd: string) => invoked.filter((c) => c.cmd === cmd).map((c) => c.args);
const entryScopes = () => calls("panel_mcp_entry").map((a) => String(a.sessionId));
const discarded = () => calls("panel_mcp_discard").map((a) => String(a.sessionId));
/** The scope the panel entry in a session/new or session/load request was minted for. */
const scopeIn = (params: Json | undefined) => ((params?.mcpServers as Array<{ env: Array<{ value: unknown }> }> | undefined)?.[0]?.env[0]?.value) ?? null;
async function create(): Promise<{ id: string | null; scope: string }> {
  const before = entryScopes().length;
  let id: string | null = null;
  await React.act(async () => { id = await session.newSession(); });
  const scope = entryScopes()[before];
  assert.ok(scope, "session/new registered the panel tools");
  return { id, scope };
}

async function script(): Promise<void> {
  // The first session (the project has none): a `new:` scope, sent with session/new and bound to keryx's id.
  const first = session.state.sessionId!;
  const [scope1] = entryScopes();
  assert.match(scope1 ?? "", /^new:/);
  assert.equal(scopeIn(news[0]), scope1);
  assert.equal(panelSessionScope(first), scope1);

  // keryx refuses the create: its registration is discarded, and the shown session stays.
  nextNew = "reject";
  const refused = await create();
  assert.equal(refused.id, null);
  assert.match(refused.scope, /^new:/);
  assert.notEqual(refused.scope, scope1);
  await waitFor(() => discarded().includes(refused.scope), "the refused registration discarded");
  assert.equal(session.state.sessionId, first);

  // keryx answers without an id: the same.
  nextNew = "noid";
  const noId = await create();
  assert.equal(noId.id, null);
  await waitFor(() => discarded().includes(noId.scope), "the id-less registration discarded");

  // An accepted create keeps its registration, bound to the new id.
  nextNew = "ok";
  const second = await create();
  assert.equal(second.id, "s2");
  assert.equal(scopeIn(news.at(-1)), second.scope);
  assert.equal(panelSessionScope("s2"), second.scope);
  await settle();
  assert.deepEqual(discarded(), [refused.scope, noId.scope]);

  // A child's terminal opens under the session's bound scope.
  await React.act(async () => { await session.continueChildInTerminal("s2", "run-1", "Child"); });
  assert.deepEqual(calls("pty_open_run").map((a) => a.sessionId), [second.scope]);

  // A new connection loads the shown session with its bound scope; a session never bound carries its own id.
  const startsBefore = starts;
  const loadsBefore = loads.length;
  await React.act(async () => session.restart());
  await waitFor(() => starts > startsBefore && loads.length > loadsBefore && session.state.phase === "ready", "the shown session loaded again");
  const reloaded = loads.slice(loadsBefore).find((p) => p.sessionId === "s2");
  assert.equal(scopeIn(reloaded), second.scope);
  await React.act(async () => { await session.loadSession("s9"); });
  assert.equal(scopeIn(loads.find((p) => p.sessionId === "s9")), "s9");

  // The first session moved to the Trash: the host closes what its scope owns, and its picks are dropped.
  addPick(CWD, {
    url: "http://localhost:3000/", title: "App", tag: "button", selector: "#save", role: "button", name: "Save", text: "Save",
    attributes: { id: "save" }, html: "<button id=\"save\">Save</button>", styles: {}, components: [],
    rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 100, height: 100, scale: 2 },
  }, first);
  assert.equal(picksOf(CWD, first).length, 1);
  let trashed = false;
  await React.act(async () => { trashed = await session.trashSession(first); });
  assert.equal(trashed, true);
  await waitFor(() => calls("panel_session_close").length > 0, "the trashed session's panel scope closed");
  assert.deepEqual(calls("panel_session_close").map((a) => a.sessionId), [scope1]);
  assert.equal(picksOf(CWD, first).length, 0);
}

let mounted = true;
async function unmount(): Promise<void> {
  if (!mounted) return;
  mounted = false;
  await React.act(async () => root.unmount());
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

try {
  await React.act(async () => root.render(<Workspace />));
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId !== null, "the first session");
  await script();
} finally {
  await unmount();
  clearMocks();
  await unregisterDom();
}
