import { describe, expect, test } from "bun:test";
import {
  HUB_SESSION_PULL,
  HUB_SESSIONS,
  HubSessions,
  supportsHubSessions,
  visibleHubRows,
  type HubConnection,
  type HubRepositoryQuestion,
  type HubSessionRow,
  type HubSessionsState,
} from "./hubSessions";

const row = (id: string, over: Partial<HubSessionRow> = {}): HubSessionRow => ({
  id,
  title: `Session ${id}`,
  ownerLabel: "Owner",
  visibility: "private",
  machineLabel: "owner-laptop",
  projectPath: "/work/repo",
  syncedAt: "2026-12-08T12:00:00.000Z",
  git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
  lineCount: 4,
  fromThisInstallation: false,
  ...over,
});

interface Sent {
  method: string;
  params: Record<string, unknown>;
  /** The wait the caller gave the request; undefined for none. */
  timeoutMs: number | undefined;
  answer(value: unknown): void;
  fail(error: Error): void;
}

/** A keryx connection whose requests the test answers by hand, in any order. */
function connection(extensions: readonly string[] = [HUB_SESSIONS, HUB_SESSION_PULL]): { connection: HubConnection; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    connection: {
      extensions,
      request: <T,>(method: string, params?: unknown, timeoutMs?: number) =>
        new Promise<T>((resolve, reject) => {
          sent.push({ method, params: params as Record<string, unknown>, timeoutMs, answer: (value) => resolve(value as T), fail: reject });
        }),
    },
  };
}

interface World {
  hub: HubSessions;
  states: HubSessionsState[];
  questions: { question: HubRepositoryQuestion; row: HubSessionRow; answer(yes: boolean): void }[];
  opened: string[];
  /** The waits the holder started: the test is their clock. */
  timers: Timer[];
}

interface Timer {
  ms: number;
  run(): void;
  stopped: boolean;
}

function world(): World {
  const questions: World["questions"] = [];
  const opened: string[] = [];
  const timers: Timer[] = [];
  const hub = new HubSessions({
    opened: async (sessionId) => { opened.push(sessionId); },
    later: (run, ms) => {
      const timer: Timer = { ms, run, stopped: false };
      timers.push(timer);
      return () => { timer.stopped = true; };
    },
  });
  const states: HubSessionsState[] = [];
  hub.subscribe(() => {
    // Each question the holder puts up is kept once, with the way to answer it.
    const asked = hub.state.question;
    if (asked !== null && states.at(-1)?.question !== asked) questions.push({ ...asked, answer: (yes) => hub.answer(yes) });
    states.push(hub.state);
  });
  return { hub, states, questions, opened, timers };
}

/** Lets the promise chains of the holder run to their next wait. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 5; turn += 1) await Promise.resolve(); };

/** A loaded holder with the given rows. */
async function loaded(rows: HubSessionRow[]): Promise<World & { sent: Sent[] }> {
  const w = world();
  const c = connection();
  const done = w.hub.load(c.connection, "/work/here");
  c.sent[0]!.answer({ sessions: rows });
  await done;
  return { ...w, sent: c.sent };
}

describe("supportsHubSessions", () => {
  test("needs both requests", () => {
    expect(supportsHubSessions([HUB_SESSIONS, HUB_SESSION_PULL, "_keryx/info"])).toBe(true);
    expect(supportsHubSessions([HUB_SESSIONS])).toBe(false);
    expect(supportsHubSessions([HUB_SESSION_PULL])).toBe(false);
    expect(supportsHubSessions([])).toBe(false);
  });
});

describe("visibleHubRows", () => {
  test("a session of this installation whose local session is in the list is left out; every other row stays", () => {
    const rows = [
      row("mine-here", { fromThisInstallation: true, localSessionId: "local-1" }),
      row("mine-gone", { fromThisInstallation: true, localSessionId: "local-trashed" }),
      row("other-same-id", { localSessionId: "local-1" }),
      row("other"),
    ];
    expect(visibleHubRows(rows, new Set(["local-1", "local-2"])).map((r) => r.id)).toEqual(["mine-gone", "other-same-id", "other"]);
  });
});

describe("load", () => {
  test("starts hidden; a connection that does not advertise the requests stays hidden and is asked nothing", async () => {
    const w = world();
    expect(w.hub.state).toEqual({ status: "hidden", rows: [], reason: null, truncated: false, skipped: 0, restoringId: null, overdueIds: [], restoredIds: [], refusal: null, question: null });
    const c = connection([HUB_SESSIONS]);
    await w.hub.load(c.connection, "/work/here");
    expect(w.hub.state.status).toBe("hidden");
    expect(c.sent).toEqual([]);
    await w.hub.load(null, "/work/here");
    expect(w.hub.state.status).toBe("hidden");
  });

  test("loading, then the rows; the request names the project", async () => {
    const w = world();
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    expect(w.hub.state).toMatchObject({ status: "loading", rows: [], reason: null });
    expect(c.sent.map((s) => [s.method, s.params])).toEqual([[HUB_SESSIONS, { cwd: "/work/here" }]]);
    c.sent[0]!.answer({ sessions: [row("a"), row("b", { visibility: "project" })] });
    await done;
    expect(w.hub.state.status).toBe("loaded");
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(w.states.map((s) => s.status)).toEqual(["loading", "loaded"]);
  });

  test("no sessions is empty", async () => {
    const w = await loaded([]);
    expect(w.hub.state).toMatchObject({ status: "empty", rows: [], reason: null });
  });

  test("unavailable keeps keryx's line, without the backticks that mark a command", async () => {
    const w = world();
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ unavailable: { reason: "token-missing", message: "No Hub token found. Set it with `keryx hub token`." } });
    await done;
    expect(w.hub.state).toMatchObject({ status: "unavailable", rows: [], reason: "No Hub token found. Set it with keryx hub token." });
  });

  test("a project that is not connected to a Team Hub is hidden, not unavailable, and is not asked again when shown again", async () => {
    const w = world();
    const c = connection();
    const done = w.hub.show(c.connection, "/work/here");
    c.sent[0]!.answer({ unavailable: { reason: "not-connected", message: "This checkout is not connected to a Team Hub. Connect it with `keryx hub connect`." } });
    await done;
    expect(w.hub.state).toMatchObject({ status: "hidden", rows: [], reason: null });
    await w.hub.show(c.connection, "/work/here");
    expect(c.sent).toHaveLength(1);
  });

  test("recheck asks again only for a project found not connected, one request at a time, and draws only a changed answer", async () => {
    const notConnected = { unavailable: { reason: "not-connected", message: "Not connected." } };
    const w = world();
    const c = connection();
    // Nothing held, a list being read, and a list that is shown: nothing is asked.
    await w.hub.recheck();
    const done = w.hub.load(c.connection, "/work/here");
    await w.hub.recheck();
    expect(c.sent).toHaveLength(1);
    c.sent[0]!.answer(notConnected);
    await done;

    const before = w.states.length;
    const first = w.hub.recheck();
    void w.hub.recheck();
    expect(c.sent.map((s) => s.params)).toEqual([{ cwd: "/work/here" }, { cwd: "/work/here" }]);
    c.sent[1]!.answer(notConnected);
    await first;
    // The same answer, and a request that failed, change nothing on screen.
    const failed = w.hub.recheck();
    c.sent[2]!.fail(new Error("keryx is not running"));
    await failed;
    expect(w.states).toHaveLength(before);
    expect(w.hub.state.status).toBe("hidden");

    const connected = w.hub.recheck();
    c.sent[3]!.answer({ sessions: [row("a")] });
    await connected;
    expect(w.hub.state).toMatchObject({ status: "loaded", rows: [{ id: "a" }] });
    await w.hub.recheck();
    expect(c.sent).toHaveLength(4);

    // An answer for the project before is dropped.
    const other = connection();
    const loading = w.hub.load(other.connection, "/work/one");
    other.sent[0]!.answer(notConnected);
    await loading;
    const late = w.hub.recheck();
    const next = w.hub.load(other.connection, "/work/two");
    other.sent[1]!.answer({ sessions: [row("late")] });
    await late;
    expect(w.hub.state.status).toBe("loading");
    other.sent[2]!.answer({ sessions: [] });
    await next;
    expect(w.hub.state.status).toBe("empty");
  });

  test("the answer says when the Hub holds more than it lists; without the field it does not", async () => {
    const w = world();
    const c = connection();
    let done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")], truncated: true });
    await done;
    expect(w.hub.state).toMatchObject({ status: "loaded", truncated: true, skipped: 0 });
    done = w.hub.load(c.connection, "/work/here");
    expect(w.hub.state.truncated).toBe(false);
    c.sent[1]!.answer({ sessions: [row("a")] });
    await done;
    expect(w.hub.state.truncated).toBe(false);
  });

  test("text another machine wrote is shown on one line, without control or format characters, and bounded; the id is kept as it came", async () => {
    const override = "\u202e";
    const w = await loaded([row("a\u200bb", {
      title: `Fix ${override}gnp.exe\nsecond line`,
      ownerLabel: `Owner${override}`,
      machineLabel: "lap\ttop",
      projectPath: `/work/${override}repo`,
      git: { remote: `git.example.test/${override}team`, branch: `tr${override}unk`, head: "a".repeat(40), dirty: false },
    }), row("long", { title: "x".repeat(500) }), row("blank", { title: "\u202e", ownerLabel: " ", machineLabel: "\u0000" })]);
    const [first, long, blank] = w.hub.state.rows;
    expect(first).toMatchObject({
      id: "a\u200bb", title: "Fix gnp.exe second line", ownerLabel: "Owner", machineLabel: "lap top", projectPath: "/work/ repo",
      git: { remote: "git.example.test/ team", branch: "tr unk" },
    });
    expect(Array.from(long!.title)).toHaveLength(200);
    expect(long!.title.endsWith("…")).toBe(true);
    expect(blank).toMatchObject({ title: "Untitled session", ownerLabel: "unknown owner", machineLabel: "unknown machine" });

    const pulled = w.hub.pull(first!);
    w.sent[1]!.answer({ confirm: { recorded: `git.example.test/${override}team/repo`, current: `git.example.test/other\u0007` } });
    await settle();
    expect(w.hub.state.question?.question).toEqual({ recorded: "git.example.test/ team/repo", current: "git.example.test/other" });
    w.hub.answer(false);
    await pulled;
    const refused = w.hub.pull(first!);
    w.sent[2]!.answer({ refused: { reason: "not-found", message: `Not ${override}found` } });
    await refused;
    expect(w.hub.state.refusal?.message).toBe("Not found");
  });

  test("a request that fails, and an answer in no known form, are unavailable with a line that says so", async () => {
    const w = world();
    const c = connection();
    let done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.fail(new Error("keryx is not running"));
    await done;
    expect(w.hub.state).toMatchObject({ status: "unavailable", reason: "Could not read the sessions on the Hub: keryx is not running" });

    done = w.hub.load(c.connection, "/work/here");
    expect(w.hub.state.status).toBe("loading");
    c.sent[1]!.answer({ rows: [] });
    await done;
    expect(w.hub.state).toMatchObject({ status: "unavailable", reason: "Could not read the sessions on the Hub: keryx answered in a form this app does not know." });
  });

  test("rows that are not in the wire shape are left out; the rest are kept", async () => {
    const w = await loaded([row("ok"), { id: "no-title" } as unknown as HubSessionRow, null as unknown as HubSessionRow, row("", {})]);
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["ok"]);
    expect(w.hub.state.status).toBe("loaded");
    // The rows that were left out are counted, so the group can say the list is not whole.
    expect(w.hub.state.skipped).toBe(3);
  });

  test("a late answer is dropped after the project changed", async () => {
    const w = world();
    const first = connection();
    const firstDone = w.hub.load(first.connection, "/work/one");
    const secondDone = w.hub.load(first.connection, "/work/two");
    expect(first.sent.map((s) => s.params)).toEqual([{ cwd: "/work/one" }, { cwd: "/work/two" }]);
    first.sent[1]!.answer({ sessions: [row("of-two")] });
    await secondDone;
    first.sent[0]!.answer({ sessions: [row("of-one"), row("of-one-too")] });
    await firstDone;
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["of-two"]);
  });

  test("a late answer is dropped after the connection changed, to one that advertises nothing too", async () => {
    const w = world();
    const old = connection();
    const oldDone = w.hub.load(old.connection, "/work/here");
    await w.hub.load(connection([]).connection, "/work/here");
    expect(w.hub.state.status).toBe("hidden");
    old.sent[0]!.answer({ sessions: [row("late")] });
    await oldDone;
    expect(w.hub.state).toMatchObject({ status: "hidden", rows: [] });

    const failing = connection();
    const failingDone = w.hub.load(failing.connection, "/work/here");
    const next = connection();
    const nextDone = w.hub.load(next.connection, "/work/here");
    failing.sent[0]!.fail(new Error("the old connection closed"));
    await failingDone;
    expect(w.hub.state.status).toBe("loading");
    next.sent[0]!.answer({ sessions: [] });
    await nextDone;
    expect(w.hub.state.status).toBe("empty");
  });

  test("show reads the list once for a connection and a project, keeps it when asked again, and reads for another project", async () => {
    const w = world();
    const c = connection();
    const done = w.hub.show(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    // The same connection given as another object, as a view drawn again gives it.
    await w.hub.show({ extensions: c.connection.extensions, request: c.connection.request }, "/work/here");
    expect(c.sent).toHaveLength(1);
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["a"]);

    const other = w.hub.show(c.connection, "/work/elsewhere");
    expect(c.sent.map((s) => s.params)).toEqual([{ cwd: "/work/here" }, { cwd: "/work/elsewhere" }]);
    c.sent[1]!.answer({ sessions: [] });
    await other;
    const next = connection();
    const again = w.hub.show(next.connection, "/work/elsewhere");
    expect(next.sent).toHaveLength(1);
    next.sent[0]!.answer({ sessions: [] });
    await again;
  });

  test("the owner points the store and the group says when it is on screen: the Hub is asked only while it is, once per target, and again on reload", async () => {
    const w = world();
    const c = connection();
    w.hub.point(c.connection, "/work/here");
    // Pointed at, and not on screen: nothing is asked.
    expect(c.sent).toEqual([]);
    expect(w.hub.state.status).toBe("hidden");

    const leave = w.hub.present();
    expect(c.sent.map((s) => s.params)).toEqual([{ cwd: "/work/here" }]);
    c.sent[0]!.answer({ sessions: [row("a")] });
    await settle();
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["a"]);

    // Off screen and on again, and the same target named again: the list held is kept.
    leave();
    w.hub.point({ extensions: c.connection.extensions, request: c.connection.request }, "/work/here");
    const leaveAgain = w.hub.present();
    expect(c.sent).toHaveLength(1);
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["a"]);

    // Another project while the group is on screen: read at once.
    w.hub.point(c.connection, "/work/elsewhere");
    expect(c.sent.map((s) => s.params)).toEqual([{ cwd: "/work/here" }, { cwd: "/work/elsewhere" }]);
    expect(w.hub.state).toMatchObject({ status: "loading", rows: [] });
    c.sent[1]!.answer({ sessions: [] });
    await settle();

    const again = w.hub.reload();
    expect(c.sent.map((s) => s.params).at(-1)).toEqual({ cwd: "/work/elsewhere" });
    c.sent[2]!.answer({ sessions: [row("b")] });
    await again;
    expect(w.hub.state.rows.map((r) => r.id)).toEqual(["b"]);

    // Another project while the group is off screen: what was listed is void, and nothing is asked until it is shown.
    leaveAgain();
    leaveAgain();
    w.hub.point(c.connection, "/work/third");
    expect(c.sent).toHaveLength(3);
    expect(w.hub.state).toMatchObject({ status: "hidden", rows: [] });
    w.hub.present();
    expect(c.sent.map((s) => s.params).at(-1)).toEqual({ cwd: "/work/third" });

    // No connection: hidden, and a question that waited is a no.
    w.hub.point(null, "");
    expect(w.hub.state.status).toBe("hidden");
    await w.hub.reload();
    expect(c.sent).toHaveLength(4);
  });

  test("a new load forgets the refusal of the list before it", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
    await pulled;
    expect(w.hub.state.refusal).not.toBeNull();
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    expect(w.hub.state).toMatchObject({ status: "loading", refusal: null });
    c.sent[0]!.answer({ sessions: [] });
    await done;
  });
});

describe("pull", () => {
  test("restored: the row is busy while the request runs, then the caller is asked to open the new session", async () => {
    const w = await loaded([row("a"), row("b")]);
    const pulled = w.hub.pull(row("a"));
    expect(w.hub.state.restoringId).toBe("a");
    expect([w.sent[1]!.method, w.sent[1]!.params]).toEqual([HUB_SESSION_PULL, { cwd: "/work/here", hubSessionId: "a" }]);
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual(["new-local"]);
    expect(w.hub.state).toMatchObject({ status: "loaded", restoringId: null, refusal: null });
    expect(w.questions).toEqual([]);
  });

  test("the row stays busy until the caller has opened the session", async () => {
    const c = connection();
    let release: () => void = () => undefined;
    const hub = new HubSessions({ opened: () => new Promise<void>((resolve) => { release = resolve; }) });
    const done = hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    const pulled = hub.pull(row("a"));
    c.sent[1]!.answer({ sessionId: "new-local" });
    await settle();
    expect(hub.state.restoringId).toBe("a");
    release();
    await pulled;
    expect(hub.state.restoringId).toBeNull();
  });

  test("a second pull while one runs sends nothing", async () => {
    const w = await loaded([row("a"), row("b")]);
    const first = w.hub.pull(row("a"));
    await w.hub.pull(row("b"));
    expect(w.sent).toHaveLength(2);
    expect(w.hub.state.restoringId).toBe("a");
    w.sent[1]!.answer({ sessionId: "new-local" });
    await first;
  });

  test("a row that was restored is not pulled again: choosing it shows the session it became, also after the list is read again", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    await w.hub.pull(row("a"));
    expect(w.sent).toHaveLength(2);
    expect(w.opened).toEqual(["new-local", "new-local"]);

    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    await w.hub.pull(row("a"));
    expect(c.sent).toHaveLength(1);
    expect(w.opened).toEqual(["new-local", "new-local", "new-local"]);
  });

  test("a restore answered after the list was read again opens nothing then, and the row shows that session instead of pulling a second copy", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    // The first restore is still on its way: the row does not start another.
    await w.hub.pull(row("a"));
    expect(c.sent).toHaveLength(1);
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual([]);
    await w.hub.pull(row("a"));
    expect(c.sent).toHaveLength(1);
    expect(w.opened).toEqual(["new-local"]);
  });

  test("a restored row whose Hub copy has changed since is pulled again, and that version is then the one remembered", async () => {
    const w = await loaded([row("a"), row("b")]);
    expect(w.hub.state.restoredIds).toEqual([]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.hub.state.restoredIds).toEqual(["a"]);

    // The list read again: the Hub copy was synced later.
    const later = row("a", { syncedAt: "2026-12-08T15:30:00.000Z", lineCount: 9 });
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [later, row("b")] });
    await done;
    expect(w.hub.state.restoredIds).toEqual([]);
    const again = w.hub.pull(later);
    expect(c.sent.slice(1).map((s) => [s.method, s.params])).toEqual([[HUB_SESSION_PULL, { cwd: "/work/here", hubSessionId: "a" }]]);
    c.sent[1]!.answer({ sessionId: "newer-local" });
    await again;
    expect(w.opened).toEqual(["new-local", "newer-local"]);
    expect(w.hub.state.restoredIds).toEqual(["a"]);

    // Unchanged since that restore: the newer copy is opened, nothing is pulled.
    await w.hub.pull(later);
    expect(c.sent).toHaveLength(2);
    expect(w.opened).toEqual(["new-local", "newer-local", "newer-local"]);
  });

  test("more lines at the same synced time is a changed Hub copy too", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    const longer = row("a", { lineCount: 5 });
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [longer] });
    await done;
    expect(w.hub.state.restoredIds).toEqual([]);
    const again = w.hub.pull(longer);
    expect(c.sent).toHaveLength(2);
    c.sent[1]!.answer({ sessionId: "newer-local" });
    await again;
    expect(w.opened).toEqual(["new-local", "newer-local"]);
  });

  test("a pull keryx has not answered within the wait is still awaited: the row is free for others, choosing it sends nothing, and the late answer opens the session", async () => {
    const w = await loaded([row("a"), row("b")]);
    const pulled = w.hub.pull(row("a"));
    // The request itself has no deadline: one that had would lose the answer that comes after it.
    expect(w.sent[1]!.timeoutMs).toBeUndefined();
    expect(w.timers.map((t) => t.ms)).toEqual([180_000]);
    w.timers[0]!.run();
    expect(w.hub.state).toMatchObject({ restoringId: null, overdueIds: ["a"], refusal: null });

    await w.hub.pull(row("a"));
    expect(w.sent).toHaveLength(2);
    expect(w.hub.state.overdueIds).toEqual(["a"]);

    w.sent[1]!.answer({ sessionId: "late-local" });
    await pulled;
    expect(w.opened).toEqual(["late-local"]);
    expect(w.hub.state).toMatchObject({ restoringId: null, overdueIds: [], restoredIds: ["a"], refusal: null });
    expect(w.timers[0]!.stopped).toBe(true);
  });

  test("a late refusal is shown at its row, and leaves the row that is being restored meanwhile busy", async () => {
    const w = await loaded([row("a"), row("b")]);
    const slow = w.hub.pull(row("a"));
    w.timers[0]!.run();
    const other = w.hub.pull(row("b"));
    expect(w.sent[2]!.params).toEqual({ cwd: "/work/here", hubSessionId: "b" });
    expect(w.hub.state).toMatchObject({ restoringId: "b", overdueIds: ["a"] });

    w.sent[1]!.answer({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
    await slow;
    expect(w.hub.state).toMatchObject({
      restoringId: "b", overdueIds: [],
      refusal: { rowId: "a", reason: "not-found", message: "Session not found or not shared with you." },
    });
    w.sent[2]!.answer({ sessionId: "b-local" });
    await other;
    expect(w.opened).toEqual(["b-local"]);
    expect(w.hub.state.restoringId).toBeNull();
  });

  test("an answered pull calls its wait off, and a wait that ends after the list was read again marks nothing", async () => {
    const w = await loaded([row("a")]);
    const answered = w.hub.pull(row("a"));
    w.sent[1]!.answer({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
    await answered;
    expect(w.timers[0]!.stopped).toBe(true);

    const pulled = w.hub.pull(row("a"));
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    w.timers[1]!.run();
    expect(w.hub.state).toMatchObject({ restoringId: null, overdueIds: [] });
    w.sent[2]!.fail(new Error("the old connection closed"));
    await pulled;
  });

  test("a row whose restore is still on its way after the list was read again says so when chosen, until that restore ends", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    expect(w.hub.state.overdueIds).toEqual([]);
    await w.hub.pull(row("a"));
    expect(c.sent).toHaveLength(1);
    expect(w.hub.state).toMatchObject({ restoringId: null, overdueIds: ["a"] });
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual([]);
    expect(w.hub.state).toMatchObject({ overdueIds: [], restoredIds: ["a"] });
  });

  test("a restored session that can no longer be opened says so, and the next choice restores it anew", async () => {
    const c = connection();
    const opened: string[] = [];
    let gone = false;
    const hub = new HubSessions({ opened: async (sessionId) => { if (gone) throw new Error("no such session"); opened.push(sessionId); } });
    const done = hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    const first = hub.pull(row("a"));
    c.sent[1]!.answer({ sessionId: "new-local" });
    await first;
    gone = true;
    await hub.pull(row("a"));
    expect(c.sent).toHaveLength(2);
    expect(hub.state.refusal).toEqual({ rowId: "a", reason: "open-failed", message: "The restored session could not be opened; choose it again to restore it anew: no such session" });
    gone = false;
    const second = hub.pull(row("a"));
    expect(c.sent).toHaveLength(3);
    c.sent[2]!.answer({ sessionId: "newer-local" });
    await second;
    expect(opened).toEqual(["new-local", "newer-local"]);
  });

  test("confirm, yes: the person is asked with both repositories and the pull is sent again, confirmed", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" } });
    await settle();
    expect(w.questions).toHaveLength(1);
    expect(w.questions[0]!.question).toEqual({ recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" });
    expect(w.questions[0]!.row.id).toBe("a");
    expect(w.sent).toHaveLength(2);
    expect(w.hub.state.restoringId).toBe("a");
    w.questions[0]!.answer(true);
    expect(w.hub.state.question).toBeNull();
    await settle();
    // The yes names the two repositories the person was shown, and nothing else.
    expect(w.sent[2]!.params).toEqual({
      cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" },
    });
    expect((w.sent[2]!.params as { confirmRepositoryMismatch: unknown }).confirmRepositoryMismatch).toEqual(w.questions[0]!.question);
    w.sent[2]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual(["new-local"]);
    expect(w.hub.state).toMatchObject({ restoringId: null, refusal: null });
  });

  test("confirm, no: nothing is sent again, nothing is opened and no refusal is kept", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } });
    await settle();
    expect(w.questions[0]!.question).toEqual({ recorded: "git.example.test/team/repo", current: null });
    w.questions[0]!.answer(false);
    await pulled;
    expect(w.sent).toHaveLength(2);
    expect(w.opened).toEqual([]);
    expect(w.hub.state).toMatchObject({ status: "loaded", restoringId: null, refusal: null });
  });

  test("two restores that both ask: the first question stays on screen, the second is asked after it, and both restores end", async () => {
    const w = await loaded([row("a"), row("b")]);
    const slow = w.hub.pull(row("a"));
    // Past its wait, a's restore lets b start while it is still awaited.
    w.timers[0]!.run();
    const other = w.hub.pull(row("b"));
    w.sent[2]!.answer({ confirm: { recorded: "git.example.test/team/b", current: null } });
    await settle();
    expect(w.hub.state.question?.row.id).toBe("b");
    w.sent[1]!.answer({ confirm: { recorded: "git.example.test/team/a", current: null } });
    await settle();
    // The question the person is reading did not change under them.
    expect(w.hub.state.question).toMatchObject({ row: { id: "b" }, question: { recorded: "git.example.test/team/b" } });

    w.hub.answer(false);
    await other;
    expect(w.hub.state.question).toMatchObject({ row: { id: "a" }, question: { recorded: "git.example.test/team/a" } });
    expect(w.hub.state.restoringId).toBeNull();
    w.hub.answer(true);
    await settle();
    expect(w.sent[3]!.params).toEqual({ cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/team/a", current: null } });
    w.sent[3]!.answer({ sessionId: "a-local" });
    await slow;
    expect(w.opened).toEqual(["a-local"]);
    expect(w.hub.state).toMatchObject({ question: null, restoringId: null, overdueIds: [] });

    // Neither row is left as still restoring: b, which was declined, takes a new pull.
    const again = w.hub.pull(row("b"));
    expect(w.sent[4]!.params).toEqual({ cwd: "/work/here", hubSessionId: "b" });
    w.sent[4]!.answer({ sessionId: "b-local" });
    await again;
  });

  test("a list read again answers every question that waits with a no", async () => {
    const w = await loaded([row("a"), row("b")]);
    const slow = w.hub.pull(row("a"));
    w.timers[0]!.run();
    const other = w.hub.pull(row("b"));
    w.sent[1]!.answer({ confirm: { recorded: "git.example.test/team/a", current: null } });
    w.sent[2]!.answer({ confirm: { recorded: "git.example.test/team/b", current: null } });
    await settle();
    const c = connection();
    const done = w.hub.load(c.connection, "/work/here");
    expect(w.hub.state.question).toBeNull();
    await Promise.all([slow, other]);
    expect(w.sent).toHaveLength(3);
    c.sent[0]!.answer({ sessions: [row("a"), row("b")] });
    await done;
    w.hub.answer(true);
    expect(w.opened).toEqual([]);
    // Both rows are free again.
    void w.hub.pull(row("a"));
    expect(c.sent[1]!.params).toEqual({ cwd: "/work/here", hubSessionId: "a" });
  });

  test("keryx asking about the same repositories again after a yes to them is a refusal, not a second question", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ confirm: { recorded: "one", current: "two" } });
    await settle();
    w.questions[0]!.answer(true);
    await settle();
    w.sent[2]!.answer({ confirm: { recorded: "one", current: "two" } });
    await pulled;
    expect(w.questions).toHaveLength(1);
    expect(w.sent).toHaveLength(3);
    expect(w.opened).toEqual([]);
    expect(w.hub.state.refusal).toEqual({
      rowId: "a", reason: "invalid-answer", message: "Could not restore the session: keryx did not take the answer for the repositories it asked about.",
    });
  });

  test("SEC-W15-001: other repositories after a yes are a new question, and each yes carries only the pair it answered", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" } });
    await settle();
    w.questions[0]!.answer(true);
    await settle();
    expect(w.sent[2]!.params).toEqual({
      cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" },
    });
    // The checkout names another repository by now: keryx asks about that one instead of restoring into it.
    w.sent[2]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: "git.example.test/third/place" } });
    await settle();
    expect(w.opened).toEqual([]);
    expect(w.questions).toHaveLength(2);
    expect(w.questions[1]!.question).toEqual({ recorded: "git.example.test/team/repo", current: "git.example.test/third/place" });
    expect(w.hub.state.restoringId).toBe("a");
    w.questions[1]!.answer(true);
    await settle();
    expect(w.sent[3]!.params).toEqual({
      cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: "git.example.test/third/place" },
    });
    w.sent[3]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual(["new-local"]);
    expect(w.hub.state).toMatchObject({ restoringId: null, refusal: null, question: null });
  });

  test("SEC-W15-001: a No to the second question sends nothing more", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ confirm: { recorded: "one", current: null } });
    await settle();
    w.questions[0]!.answer(true);
    await settle();
    w.sent[2]!.answer({ confirm: { recorded: "one", current: "two" } });
    await settle();
    w.questions[1]!.answer(false);
    await pulled;
    expect(w.sent).toHaveLength(3);
    expect(w.opened).toEqual([]);
    expect(w.hub.state).toMatchObject({ restoringId: null, refusal: null, question: null });
  });

  test("SEC-W15-001: a repository name the window cannot show as written is sent as shown, so keryx does not take the yes and nothing is restored", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    const written = { recorded: "git.example.test/\u202eteam/repo", current: null };
    w.sent[1]!.answer({ confirm: written });
    await settle();
    expect(w.questions[0]!.question).toEqual({ recorded: "git.example.test/ team/repo", current: null });
    w.questions[0]!.answer(true);
    await settle();
    // What goes back is what the person read, not the name with the hidden character.
    expect(w.sent[2]!.params).toEqual({ cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/ team/repo", current: null } });
    w.sent[2]!.answer({ confirm: written });
    await pulled;
    expect(w.questions).toHaveLength(1);
    expect(w.opened).toEqual([]);
    expect(w.hub.state.refusal).toMatchObject({ rowId: "a", reason: "invalid-answer" });
  });

  test("refused: the reason is kept for the row, and choosing again tries again and clears it", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    w.sent[1]!.answer({ refused: { reason: "upload-in-progress", message: "This session is still being uploaded. Run `keryx sessions sync` there." } });
    await pulled;
    expect(w.hub.state).toMatchObject({
      restoringId: null,
      refusal: { rowId: "a", reason: "upload-in-progress", message: "This session is still being uploaded. Run keryx sessions sync there." },
    });
    expect(w.opened).toEqual([]);

    const again = w.hub.pull(row("a"));
    expect(w.hub.state).toMatchObject({ restoringId: "a", refusal: null });
    w.sent[2]!.answer({ sessionId: "new-local" });
    await again;
    expect(w.opened).toEqual(["new-local"]);
  });

  test("a request that fails, and an answer in no known form, are kept as the reason", async () => {
    const w = await loaded([row("a")]);
    let pulled = w.hub.pull(row("a"));
    w.sent[1]!.fail(new Error("request timed out"));
    await pulled;
    expect(w.hub.state.refusal).toEqual({ rowId: "a", reason: "request-failed", message: "Could not restore the session: request timed out" });
    pulled = w.hub.pull(row("a"));
    w.sent[2]!.answer({ ok: true });
    await pulled;
    expect(w.hub.state.refusal).toEqual({ rowId: "a", reason: "invalid-answer", message: "Could not restore the session: keryx answered in a form this app does not know." });
    expect(w.opened).toEqual([]);
  });

  test("a session that was restored but could not be opened says so", async () => {
    const c = connection();
    const hub = new HubSessions({ opened: async () => { throw new Error("could not load"); } });
    const done = hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [row("a")] });
    await done;
    const pulled = hub.pull(row("a"));
    c.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(hub.state.refusal).toEqual({ rowId: "a", reason: "open-failed", message: "The session was restored, but it could not be opened: could not load" });
    expect(hub.state.restoringId).toBeNull();
  });

  test("an answer that arrives after the project or connection changed opens nothing and writes nothing", async () => {
    const w = await loaded([row("a")]);
    const pulled = w.hub.pull(row("a"));
    const next = connection();
    const reloaded = w.hub.load(next.connection, "/work/elsewhere");
    expect(w.hub.state.restoringId).toBeNull();
    w.sent[1]!.answer({ sessionId: "new-local" });
    await pulled;
    expect(w.opened).toEqual([]);
    expect(w.hub.state).toMatchObject({ status: "loading", restoringId: null, refusal: null });
    next.sent[0]!.answer({ sessions: [] });
    await reloaded;

    // The same for a question that is answered after the change: no second request on the old connection.
    const again = await loaded([row("a")]);
    const asked = again.hub.pull(row("a"));
    again.sent[1]!.answer({ confirm: { recorded: "one", current: "two" } });
    await settle();
    await again.hub.load(null, "/work/here");
    expect(again.hub.state.question).toBeNull();
    again.questions[0]!.answer(true);
    await asked;
    expect(again.sent).toHaveLength(2);
    expect(again.opened).toEqual([]);
    expect(again.hub.state).toMatchObject({ status: "hidden", restoringId: null, refusal: null });
  });

  test("nothing is pulled while the group is hidden", async () => {
    const w = world();
    await w.hub.pull(row("a"));
    expect(w.hub.state.restoringId).toBeNull();
    expect(w.opened).toEqual([]);
  });

  test("an unsubscribed listener hears nothing more", async () => {
    const hub = new HubSessions({ opened: async () => undefined });
    let heard = 0;
    const off = hub.subscribe(() => { heard += 1; });
    await hub.load(null, "/work/here");
    const before = heard;
    off();
    const c = connection();
    const done = hub.load(c.connection, "/work/here");
    c.sent[0]!.answer({ sessions: [] });
    await done;
    expect(heard).toBe(before);
  });
});
