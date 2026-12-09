// The "From Hub" state as the real `useAcpSession` hook owns it, with keryx faked over Tauri's IPC mocks. Run as its
// own process (HubSessionsHook.dom.test.tsx), so the mocks cannot leak into other test files. One script:
//   a restore answered while the group is off screen reads the session list and loads the session; one that keryx
//   cannot load says so at its row; a change of project, and a new connection, with a restore or a list request on
//   its way and the group off screen leave nothing of the one before: no session loaded, no row, no reason.
// Nothing waits on the wall clock: `settle` yields to the event loop with no delay, every other wait is for a state,
// and the wait of a restore is kept here and never run.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "../test/dom";

registerDom();

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const { HUB_SESSION_PULL, HUB_SESSIONS, hubSessionsTimeouts } = await import("./hubSessions");
/** The restores' waits that are running: started and not called off. */
const pullWaits = new Set<number>();
let waitHandle = 0;
globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (ms !== hubSessionsTimeouts.pullMs) return realSetTimeout(fn, ms, ...args);
  waitHandle -= 1;
  pullWaits.add(waitHandle);
  return waitHandle;
}) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((handle?: unknown) => {
  if (typeof handle === "number" && pullWaits.delete(handle)) return;
  realClearTimeout(handle as Parameters<typeof clearTimeout>[0]);
}) as typeof clearTimeout;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");

type Json = Record<string, unknown>;
interface Asked {
  id: number;
  params: Json;
}
/** The requests the script answers itself, in the order the window sent them. */
const lists: Asked[] = [];
const pulls: Asked[] = [];
/** Every `session/load` the window sent, and the sessions keryx refuses to load. */
const loads: string[] = [];
const unloadable = new Set<string>();
let sessionLists = 0;
let starts = 0;
let nextSession = 1;
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));
const reply = (id: number, result: object) => React.act(async () => { await send({ id, result }); });

mockWindows("hub-sessions");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Json;
    if (cmd === "acp_start") {
      starts += 1;
      return { keryxPath: "/fixture/keryx" };
    }
    if (cmd === "version_check") return { ok: true };
    if (cmd !== "acp_send") return null;
    const { method, params, id } = JSON.parse(String(a.message)) as { method?: string; params: Json; id?: number };
    if (method === undefined || id === undefined) return null;
    if (method === HUB_SESSIONS) {
      lists.push({ id, params });
      return null;
    }
    if (method === HUB_SESSION_PULL) {
      pulls.push({ id, params });
      return null;
    }
    if (method === "session/load") {
      const sessionId = String(params.sessionId);
      loads.push(sessionId);
      if (unloadable.has(sessionId)) {
        await send({ id, error: { code: -32603, message: "no such session" } });
        return null;
      }
    }
    if (method === "session/list") sessionLists += 1;
    const answer =
      method === "initialize"
        ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, extensions: [HUB_SESSIONS, HUB_SESSION_PULL] } } }
        : method === "session/list" ? { sessions: [] }
        : method === "session/new" ? { sessionId: `s${nextSession++}` }
        : {};
    await send({ id, result: answer });
    return null;
  },
  { shouldMockEvents: true },
);

const { useAcpSession } = await import("./useAcpSession");
const { HubSessionsGroup, useHubRows } = await import("./HubSessionsGroup");
const NO_LOCAL: ReadonlySet<string> = new Set();
/** As the sidebar mounts the group: with the Hub rows that are not local sessions. */
function Group({ hub }: { hub: ReturnType<typeof useAcpSession>["hubSessions"] }) {
  return <HubSessionsGroup hub={hub} rows={useHubRows(hub.store, NO_LOCAL)} searching={false} folded={false} onToggle={() => {}} />;
}

let session!: ReturnType<typeof useAcpSession>;
function Workspace({ cwd, sidebar }: { cwd: string; sidebar: boolean }) {
  session = useAcpSession(cwd);
  // As the sidebar mounts it; `sidebar` false is the sidebar hidden or in its Archived view.
  return <ul>{sidebar ? <Group hub={session.hubSessions} /> : null}</ul>;
}

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
let cwd = "/fixture/one";
let sidebar = true;
const render = () => React.act(async () => root.render(<Workspace cwd={cwd} sidebar={sidebar} />));
const showSidebar = (on: boolean) => { sidebar = on; return render(); };
const settle = () => React.act(async () => { await new Promise<void>((r) => realSetTimeout(r, 0)); });
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 500 && !check(); i++) await settle();
  assert.ok(check(), `never reached: ${what}`);
}
const titles = () => Array.from(host.querySelectorAll(".hub-session-item .session-item-title")).map((e) => e.textContent);
const rowButton = (title: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>(".hub-session-item")).find((b) => b.textContent?.includes(title)) ?? assert.fail(`no row ${title}`);
const note = () => host.querySelector(".hub-session-note")?.textContent ?? null;
const click = (element: HTMLElement) => React.act(async () => { element.click(); });
const store = () => session.hubSessions.store;

const row = (id: string): Json => ({
  id, title: `Title ${id}`, ownerLabel: "Owner", visibility: "private", machineLabel: "owner-laptop", projectPath: "/work/repo",
  syncedAt: "2026-03-10T12:00:00.000Z", git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
  lineCount: 4, fromThisInstallation: false,
});
/** The group's list request for `project`, answered with `rows`. */
let listsAnswered = 0;
async function listed(project: string, ids: string[]): Promise<void> {
  await waitFor(() => lists.length > listsAnswered, `the list request for ${project}`);
  const asked = lists.at(-1)!;
  listsAnswered = lists.length;
  assert.deepEqual(asked.params, { cwd: project });
  await reply(asked.id, { sessions: ids.map(row) });
  await waitFor(() => titles().length === ids.length, `the rows of ${project}`);
}
/** Chooses a row and returns the pull the window sent for it. */
async function choose(id: string): Promise<Asked> {
  const before = pulls.length;
  await click(rowButton(`Title ${id}`));
  await waitFor(() => pulls.length > before, `the pull of ${id}`);
  assert.equal(pulls[before]!.params.hubSessionId, id);
  return pulls[before]!;
}
/** The connection of the hook is ready again after `startsBefore` starts. */
const reconnected = (startsBefore: number) =>
  waitFor(() => starts > startsBefore && session.state.phase === "ready" && session.extensions.length > 0, "the next connection");
const HIDDEN = { status: "hidden", rows: [], reason: null, truncated: false, skipped: 0, restoringId: null, overdueIds: [], restoredIds: [], refusal: null, question: null };

async function script(): Promise<void> {
  await listed("/fixture/one", ["a", "b", "c"]);
  const owned = store();

  // Answered with the sidebar off screen: the session list is read again and the session is loaded and shown.
  let pull = await choose("a");
  await showSidebar(false);
  let listsBefore = sessionLists;
  await reply(pull.id, { sessionId: "restored-a" });
  await waitFor(() => session.state.sessionId === "restored-a", "the restored session shown");
  assert.ok(sessionLists > listsBefore, "the session list was read again");
  assert.deepEqual(loads, ["restored-a"]);
  assert.equal(store().state.restoringId, null);

  // Back on screen: the list the window holds, no second request for it.
  await showSidebar(true);
  assert.deepEqual(titles(), ["Title a", "Title b", "Title c"]);
  assert.equal(lists.length, 1);

  // A session keryx restored but cannot load: the row says so instead of ending in silence.
  unloadable.add("restored-b");
  pull = await choose("b");
  listsBefore = sessionLists;
  await reply(pull.id, { sessionId: "restored-b" });
  await waitFor(() => note() !== null, "the reason at the row");
  assert.equal(note(), "The session was restored, but it could not be opened: keryx could not load it. Open it from the session list.");
  assert.ok(sessionLists > listsBefore);
  assert.deepEqual(loads, ["restored-a", "restored-b"]);
  assert.equal(session.state.sessionId, "restored-a");

  // Another project while a restore is on its way and the group is off screen. The connection of the project
  // before ends with it, so that restore's answer is its failure: nothing of it is kept, and nothing is loaded.
  await choose("c");
  assert.equal(store().state.restoringId, "c");
  await showSidebar(false);
  let startsBefore = starts;
  cwd = "/fixture/two";
  await render();
  assert.equal(store(), owned, "one state for the window");
  assert.deepEqual(store().state, HIDDEN);
  await reconnected(startsBefore);
  await settle();
  assert.deepEqual(store().state, HIDDEN);
  assert.equal(loads.includes("restored-c"), false);
  assert.equal(lists.length, 1, "nothing is asked while the group is off screen");
  assert.equal(pullWaits.size, 0, "the wait of the restore ended with its connection");
  await showSidebar(true);
  await listed("/fixture/two", ["d"]);
  assert.deepEqual(titles(), ["Title d"]);
  assert.equal(host.querySelector('[aria-busy="true"]'), null);
  assert.equal(note(), null);

  // Another project while the list is being read again: the failure of that request is not drawn as this one's.
  await click(host.querySelector<HTMLElement>('[aria-label="Refresh the sessions from the Hub"]') ?? assert.fail("no Refresh"));
  await waitFor(() => lists.length === 3, "the list asked again");
  listsAnswered = lists.length;
  assert.equal(store().state.status, "loading");
  await showSidebar(false);
  startsBefore = starts;
  cwd = "/fixture/three";
  await render();
  assert.deepEqual(store().state, HIDDEN);
  await reconnected(startsBefore);
  await settle();
  assert.deepEqual(store().state, HIDDEN);
  await showSidebar(true);
  await listed("/fixture/three", ["e"]);

  // A new connection for the same project, a restore on its way, the group off screen: the same.
  await choose("e");
  await showSidebar(false);
  startsBefore = starts;
  const loadsBefore = loads.length;
  await React.act(async () => session.restart());
  await reconnected(startsBefore);
  await settle();
  assert.deepEqual(store().state, HIDDEN);
  assert.equal(loads.slice(loadsBefore).includes("restored-e"), false);
  assert.equal(pullWaits.size, 0);
  await showSidebar(true);
  await listed("/fixture/three", ["e"]);
  assert.equal(host.querySelector('[aria-busy="true"]'), null);
  assert.equal(note(), null);

  // The window closes with a restore on its way: nothing of it is left.
  await choose("e");
  assert.equal(pullWaits.size, 1);
  await unmount();
  assert.deepEqual(owned.state, HIDDEN);
  assert.equal(pullWaits.size, 0);
}

let mounted = true;
async function unmount(): Promise<void> {
  if (!mounted) return;
  mounted = false;
  await React.act(async () => root.unmount());
  await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
}

try {
  await render();
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId !== null, "the first session");
  await script();
} finally {
  await unmount();
  clearMocks();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  await unregisterDom();
}
