// The "From Hub" group of the session pickers (hub-session-sync specification 5.4.2; flow 534 AC9),
// against the real Hub application in this process with two people on it. Sessions reach the Hub
// through the real uploader; no Hub answer is invented. The stand-ins are named where they are used:
// a transport that fails before the Hub, and one that does not answer.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { origin } from "../../hub/session-sync/hub-harness.test-support";
import { createSession, listSessions, loadArchive, persistHistory } from "../store";
import type { CheckoutGitState } from "./git-state";
import type { HubSyncFetch } from "./hub-client";
import { shareHubSession, type HubSessionRow } from "./hub-library";
import {
  HUB_PICKER_PAGE_ROWS,
  describeRepositoryMismatch,
  hubPickerGroupLine,
  hubPickerRowOf,
  loadHubPickerGroup,
  restoreFromPicker,
  type HubPickerGroup,
  type LoadHubPickerGroupInput,
  type RestoreFromPickerInput,
} from "./hub-picker";
import type { RepositoryMismatchQuestion } from "./restore";
import { FIXTURE_TOKEN_ENV, addGuest, syncWire, syncWorld, turns, until, workspace, type LocalSession, type SyncGuest, type SyncWorld, type Workspace } from "./sender.test-support";
import { ensureInstallationId } from "./state";
import { uploadSession } from "./uploader";

const NOW = "2026-12-08T12:00:00.000Z";
const RECORDED_REPOSITORY = "git.example.test/team/recorded-repo";
const OTHER_REPOSITORY = "git.example.test/team/other-repo";

let w: SyncWorld;
let guest: SyncGuest;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-picker-");
  guest = await addGuest(w);
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

/** One installation: its own data directory and its own checkout path. */
function installation(): Workspace {
  const ws = workspace("keryx-hub-picker-");
  workspaces.push(ws);
  return ws;
}

const direct: HubSyncFetch = (input, init) => w.h.app.fetch(new Request(input, init));

/** Sends one session through the real uploader, as the installation that owns `dataDir`. */
async function upload(local: LocalSession, dataDir: string, git?: CheckoutGitState): Promise<string> {
  const outcome = await uploadSession({
    sessionDir: local.dir, dataDir,
    binding: { url: origin, projectId: w.projectId },
    token: () => w.token.value,
    installationId: ensureInstallationId(dataDir),
    machineLabel: "origin-machine",
    ...(git !== undefined ? { git } : {}),
    fetch: direct,
    now: () => new Date(w.h.now()),
  });
  if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);
  return outcome.hubSessionId;
}

/** A session written by `ws` and uploaded from it. */
async function uploaded(ws: Workspace, title: string, git?: CheckoutGitState): Promise<{ local: LocalSession; hubSessionId: string }> {
  const local = ws.session({ title });
  local.write(turns(4, title));
  return { local, hubSessionId: await upload(local, ws.dataDir, git) };
}

function loadInput(ws: Workspace, overrides: Partial<LoadHubPickerGroupInput> = {}): LoadHubPickerGroupInput {
  return {
    cwd: ws.cwd,
    dataDir: ws.dataDir,
    resolveBinding: async (projectPath) => (projectPath === ws.cwd ? w.binding("manual") : undefined),
    env: w.env(),
    fetch: direct,
    ...overrides,
  };
}

function restoreInput(ws: Workspace, hubSessionId: string, overrides: Partial<RestoreFromPickerInput> = {}): RestoreFromPickerInput {
  return {
    ...loadInput(ws),
    hubSessionId,
    now: () => new Date(NOW),
    collectGitState: async () => undefined,
    confirmRepositoryMismatch: async () => false,
    ...overrides,
  };
}

const idsIn = (group: HubPickerGroup): string[] => (group.kind === "rows" ? group.rows.map((row) => row.hubSessionId) : []);

function unavailable(group: HubPickerGroup): Extract<HubPickerGroup, { kind: "unavailable" }> {
  if (group.kind !== "unavailable") throw new Error(`expected an unavailable group, got ${group.kind}`);
  return group;
}

/** One line a person can read, holding no token. */
function expectOneActionableLine(message: string): void {
  expect(message.length).toBeGreaterThan(20);
  expect(message).not.toContain("\n");
  expect(message).not.toContain(w.token.value);
  expect(message).not.toContain(guest.token.value);
}

const sessionsOf = (ws: Workspace): string[] => listSessions(ws.cwd, ws.dataDir).map((summary) => summary.id);

describe("loadHubPickerGroup: what the group holds", () => {
  test("the rows are the sessions the caller may see: a private session of another person is absent, a shared one is present", async () => {
    const writer = installation();
    const hidden = await uploaded(writer, "picker private session");
    const shared = await uploaded(writer, "picker shared session");
    await shareHubSession({ binding: w.binding("manual"), env: w.env(), fetch: direct }, shared.hubSessionId, "project");

    const reader = installation();
    const seenByOwner = await loadHubPickerGroup(loadInput(reader));
    const seenByGuest = await loadHubPickerGroup(loadInput(reader, { env: guest.env() }));

    expect(idsIn(seenByOwner)).toEqual(expect.arrayContaining([hidden.hubSessionId, shared.hubSessionId]));
    expect(idsIn(seenByGuest)).toContain(shared.hubSessionId);
    expect(idsIn(seenByGuest)).not.toContain(hidden.hubSessionId);

    // A row says what it is: title, owner, origin machine, synced time and visibility.
    if (seenByOwner.kind !== "rows" || seenByGuest.kind !== "rows") throw new Error("expected rows");
    const ownRow = seenByOwner.rows.find((row) => row.hubSessionId === hidden.hubSessionId);
    const sharedRow = seenByGuest.rows.find((row) => row.hubSessionId === shared.hubSessionId);
    expect(ownRow?.title).toBe("picker private session");
    expect(ownRow?.label).toContain("picker private session");
    expect(ownRow?.label).toContain("origin-machine");
    expect(ownRow?.label).toContain("private");
    expect(ownRow?.label).toMatch(/synced \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(sharedRow?.label).toContain("shared with the project");
    expect(seenByOwner.truncated).toBe(false);
    // The owner's label is the one the Hub wrote for the first person, and the second person reads it too.
    const owner = ownRow?.detail.split(" · ")[0] ?? "";
    expect(owner.length).toBeGreaterThan(0);
    expect(sharedRow?.detail.split(" · ")[0]).toBe(owner);
  });

  test("a session of this installation that is still local is left out; once its local directory is gone it is a Hub row", async () => {
    const home = installation();
    const mine = await uploaded(home, "picker own session");

    // Still local: offered as the local session, not as a Hub row.
    const whileLocal = await loadHubPickerGroup(loadInput(home));
    expect(idsIn(whileLocal)).not.toContain(mine.hubSessionId);
    // Another installation has no such local session: for it the same session is a Hub row.
    expect(idsIn(await loadHubPickerGroup(loadInput(installation())))).toContain(mine.hubSessionId);

    rmSync(mine.local.dir, { recursive: true, force: true });
    expect(sessionsOf(home)).not.toContain(mine.local.id);

    expect(idsIn(await loadHubPickerGroup(loadInput(home)))).toContain(mine.hubSessionId);
  });

  test("a session another installation uploaded is a Hub row even when a local session here has the same id", async () => {
    const mine = await uploaded(installation(), "picker same local id elsewhere");
    const reader = installation();

    // The reader states a local session with the id the other installation gave its own: a different session.
    const group = await loadHubPickerGroup(loadInput(reader, { localSessionIds: [mine.local.id] }));

    expect(idsIn(group)).toContain(mine.hubSessionId);
  });

  test("the local session ids a caller passes are the ones used, and the checkout is not listed again", async () => {
    const home = installation();
    const mine = await uploaded(home, "picker ids from the caller");

    // The caller's list is taken as it stands: without the session it is a Hub row, though its directory is here.
    expect(sessionsOf(home)).toContain(mine.local.id);
    expect(idsIn(await loadHubPickerGroup(loadInput(home, { localSessionIds: [] })))).toContain(mine.hubSessionId);

    // And with the session it is left out, though its directory is gone.
    rmSync(mine.local.dir, { recursive: true, force: true });
    expect(sessionsOf(home)).not.toContain(mine.local.id);
    expect(idsIn(await loadHubPickerGroup(loadInput(home, { localSessionIds: new Set([mine.local.id]) })))).not.toContain(mine.hubSessionId);
  });

  test("a Hub that holds no session for the project answers `empty`, and one whose only sessions are local says how many", async () => {
    const fresh = await syncWorld("hub-picker-empty-");
    try {
      const ws = installation();
      const input: LoadHubPickerGroupInput = {
        cwd: ws.cwd, dataDir: ws.dataDir, env: fresh.env(),
        resolveBinding: async () => fresh.binding("manual"),
        fetch: (request, init) => fresh.h.app.fetch(new Request(request, init)),
      };
      const empty = await loadHubPickerGroup(input);
      expect(empty).toEqual({ kind: "empty", shownAsLocal: 0 });
      expect(hubPickerGroupLine(empty)).toBe("no sessions on the Hub");

      const local = ws.session({ title: "only local" });
      local.write(turns(2));
      const outcome = await uploadSession({
        sessionDir: local.dir, dataDir: ws.dataDir, binding: { url: origin, projectId: fresh.projectId }, token: () => fresh.token.value,
        installationId: ensureInstallationId(ws.dataDir), machineLabel: "origin-machine", fetch: input.fetch as HubSyncFetch, now: () => new Date(fresh.h.now()),
      });
      expect(outcome.kind).toBe("synced");
      const onlyLocal = await loadHubPickerGroup(input);
      expect(onlyLocal).toEqual({ kind: "empty", shownAsLocal: 1 });
      expect(hubPickerGroupLine(onlyLocal)).toContain("no other sessions on the Hub");
    } finally {
      fresh.h.close();
    }
  });
});

/** A Hub that never answers: a request ends only when its own signal does, the way a cancelled fetch fails. */
const silent: HubSyncFetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
  const signal = init?.signal ?? undefined;
  if (signal?.aborted === true) reject(signal.reason);
  else signal?.addEventListener("abort", () => { reject(signal.reason); }, { once: true });
});

/** The silent Hub, saying when it was first asked and keeping the signal of each request. */
function silentHub(): { fetch: HubSyncFetch; asked: Promise<void>; signals: AbortSignal[] } {
  const signals: AbortSignal[] = [];
  let tell = (): void => {};
  const asked = new Promise<void>((resolve) => { tell = resolve; });
  const fetch: HubSyncFetch = (input, init) => {
    if (init.signal != null) signals.push(init.signal);
    tell();
    return silent(input, init);
  };
  return { fetch, asked, signals };
}

/** A bound that never ends: a wait that ended under it was not ended by a timeout. */
const never = (): AbortSignal => new AbortController().signal;

describe("loadHubPickerGroup: one bounded page", () => {
  let many: SyncWorld;
  const titles = ["paged 0", "paged 1", "paged 2", "paged 3", "paged 4"];
  const viaMany: HubSyncFetch = (input, init) => many.h.app.fetch(new Request(input, init));

  beforeAll(async () => {
    many = await syncWorld("hub-picker-paged-");
    const writer = workspace("keryx-hub-picker-paged-");
    try {
      for (const title of titles) {
        const local = writer.session({ title });
        local.write(turns(2, title));
        const outcome = await uploadSession({
          sessionDir: local.dir, dataDir: writer.dataDir, binding: { url: origin, projectId: many.projectId }, token: () => many.token.value,
          installationId: ensureInstallationId(writer.dataDir), machineLabel: "origin-machine", fetch: viaMany, now: () => new Date(many.h.now()),
        });
        if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);
      }
    } finally {
      writer.cleanup();
    }
  });
  afterAll(() => many?.h.close());

  /** The listing requests a load made, in order. */
  function counted(base: HubSyncFetch): { fetch: HubSyncFetch; urls: string[] } {
    const urls: string[] = [];
    return { urls, fetch: (input, init) => { urls.push(String(input)); return base(input, init); } };
  }
  const inputFor = (overrides: Partial<LoadHubPickerGroupInput>): LoadHubPickerGroupInput => {
    const reader = installation();
    return { cwd: reader.cwd, dataDir: reader.dataDir, env: many.env(), resolveBinding: async () => many.binding("manual"), fetch: viaMany, ...overrides };
  };

  test("one request, for the rows a picker shows; a Hub that holds more is said so", async () => {
    const wire = counted(viaMany);
    const whole = await loadHubPickerGroup(inputFor({ fetch: wire.fetch }));

    expect(wire.urls).toHaveLength(1);
    expect(new URL(wire.urls[0] ?? "").searchParams.get("limit")).toBe(String(HUB_PICKER_PAGE_ROWS));
    if (whole.kind !== "rows") throw new Error(`expected rows, got ${JSON.stringify(whole)}`);
    expect(whole.rows.map((row) => row.title).sort()).toEqual(titles);
    expect(whole.truncated).toBe(false);

    const cut = counted(viaMany);
    const first = await loadHubPickerGroup(inputFor({ fetch: cut.fetch, pageRows: 2 }));

    expect(cut.urls).toHaveLength(1);
    expect(new URL(cut.urls[0] ?? "").searchParams.get("limit")).toBe("2");
    if (first.kind !== "rows") throw new Error(`expected rows, got ${JSON.stringify(first)}`);
    expect(first.rows).toHaveLength(2);
    expect(first.truncated).toBe(true);
  });

  test("a first page that holds only sessions listed as local, with more on the Hub, is not called an empty Hub", async () => {
    const fresh = await syncWorld("hub-picker-own-page-");
    try {
      const home = installation();
      const viaFresh: HubSyncFetch = (input, init) => fresh.h.app.fetch(new Request(input, init));
      for (const title of ["own first", "own second"]) {
        const local = home.session({ title });
        local.write(turns(2, title));
        const outcome = await uploadSession({
          sessionDir: local.dir, dataDir: home.dataDir, binding: { url: origin, projectId: fresh.projectId }, token: () => fresh.token.value,
          installationId: ensureInstallationId(home.dataDir), machineLabel: "origin-machine", fetch: viaFresh, now: () => new Date(fresh.h.now()),
        });
        expect(outcome.kind).toBe("synced");
      }

      const group = await loadHubPickerGroup({ cwd: home.cwd, dataDir: home.dataDir, env: fresh.env(), resolveBinding: async () => fresh.binding("manual"), fetch: viaFresh, pageRows: 1 });

      expect(group).toEqual({ kind: "rows", rows: [], truncated: true });
    } finally {
      fresh.h.close();
    }
  });
});

describe("the caller's signal ends the wait and the restore", () => {
  test("an aborted signal ends the wait for the list, without the bounded wait ending", async () => {
    const caller = new AbortController();
    const hub = silentHub();

    // The bound never ends and the Hub never answers: only the caller's signal can end this wait.
    const pending = loadHubPickerGroup(loadInput(installation(), { fetch: hub.fetch, waitSignal: never, signal: caller.signal }));
    await hub.asked;
    caller.abort();

    expect(unavailable(await pending).reason).toBe("cancelled");
    // The request that was waiting is stopped with it.
    expect(hub.signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  test("a signal that is already aborted asks nothing of the Hub", async () => {
    const wire = syncWire(w.h);
    const group = await loadHubPickerGroup(loadInput(installation(), { fetch: wire.fetch, signal: AbortSignal.abort() }));
    expect(unavailable(group).reason).toBe("cancelled");
    expect(wire.log).toEqual([]);
  });

  test("an aborted signal ends a restore that waits for the Hub, and nothing is kept", async () => {
    const reader = installation();
    const caller = new AbortController();
    const hub = silentHub();

    // No request times out and the Hub never answers: only the caller's signal can end this restore.
    const pending = restoreFromPicker(restoreInput(reader, randomUUID(), { fetch: hub.fetch, timeoutSignal: never, signal: caller.signal }));
    await hub.asked;
    caller.abort();

    expect(await pending).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(hub.signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(existsSync(reader.dataDir)).toBe(false);
  });

  test("a restore whose signal is already aborted asks nothing of the Hub and keeps nothing", async () => {
    const source = await uploaded(installation(), "picker stopped before it began");
    const reader = installation();
    const wire = syncWire(w.h);

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { fetch: wire.fetch, signal: AbortSignal.abort() }));

    expect(result).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(wire.log).toEqual([]);
    expect(sessionsOf(reader)).toEqual([]);
  });

  test("a restore whose signal is aborted after the download writes no session", async () => {
    const source = await uploaded(installation(), "picker stopped before the write");
    const reader = installation();
    const caller = new AbortController();

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      signal: caller.signal,
      // The git state is read after the download and before the write: the caller stops here.
      collectGitState: async () => { caller.abort(); return undefined; },
    }));

    expect(result).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(sessionsOf(reader)).toEqual([]);
  });

  test("a restore stopped while the git state is read answers at once, hands the stop to the collector and writes no session", async () => {
    const source = await uploaded(installation(), "picker stopped while git runs");
    const reader = installation();
    const caller = new AbortController();
    const handed: (AbortSignal | undefined)[] = [];
    let tellReading = (): void => {};
    const reading = new Promise<void>((resolve) => { tellReading = resolve; });

    const pending = restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      signal: caller.signal,
      // The stand-in for a git that hangs: it never answers, whatever the signal does.
      collectGitState: (_projectPath, signal) => {
        handed.push(signal);
        tellReading();
        return new Promise<never>(() => {});
      },
    }));
    await reading;
    caller.abort();

    expect(await pending).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(handed).toEqual([caller.signal]);
    expect(sessionsOf(reader)).toEqual([]);
  });

  test("a collector that fails after the stop surfaces nothing: the restore was already answered as cancelled", async () => {
    const source = await uploaded(installation(), "picker git fails after the stop");
    const reader = installation();
    const caller = new AbortController();
    let fail = (): void => {};
    let tellReading = (): void => {};
    const reading = new Promise<void>((resolve) => { tellReading = resolve; });
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", note);
    try {
      const pending = restoreFromPicker(restoreInput(reader, source.hubSessionId, {
        signal: caller.signal,
        collectGitState: () => new Promise<never>((_resolve, reject) => {
          fail = () => { reject(new Error("git ended late")); };
          tellReading();
        }),
      }));
      await reading;
      caller.abort();
      const result = await pending;
      fail();
      for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });

      expect(result).toMatchObject({ kind: "refused", reason: "cancelled" });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("a stop that arrives once the session is written does not unsay it: the session exists and is answered as opened", async () => {
    const source = await uploaded(installation(), "picker stopped after the write began");
    const reader = installation();
    const caller = new AbortController();

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      signal: caller.signal,
      // The stop lands after the last point it is looked at: the session's directory and summary are written.
      store: {
        createSession: (options) => { const created = createSession(options); caller.abort(); return created; },
        persistHistory,
      },
    }));

    if (result.kind !== "opened") throw new Error(`expected an opened session, got ${JSON.stringify(result)}`);
    expect(caller.signal.aborted).toBe(true);
    expect(sessionsOf(reader)).toEqual([result.sessionId]);
  });

  test("a model check that has not answered when the caller stops does not hold the restore: it is cancelled and nothing is kept", async () => {
    const source = await uploaded(installation(), "picker stopped during the model check");
    const reader = installation();
    const caller = new AbortController();

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      signal: caller.signal,
      isModelConfigured: () => { caller.abort(); return new Promise<boolean>(() => {}); },
    }));

    expect(result).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(sessionsOf(reader)).toEqual([]);
  });

  test("a stop that lands after the repository was compared and the history read still keeps the session from being created", async () => {
    const source = await uploaded(installation(), "picker stopped before the write");
    const reader = installation();
    const caller = new AbortController();

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      signal: caller.signal,
      // The clock is read for the session's record, after the download and the git state and before the write.
      now: () => { caller.abort(); return new Date(NOW); },
    }));

    expect(result).toMatchObject({ kind: "refused", reason: "cancelled" });
    expect(sessionsOf(reader)).toEqual([]);
  });
});

describe("loadHubPickerGroup: the group cannot be loaded", () => {
  test("a checkout that is not connected: `not-connected`, and nothing is asked of the Hub", async () => {
    const ws = installation();
    const wire = syncWire(w.h);
    const group = unavailable(await loadHubPickerGroup(loadInput(ws, { resolveBinding: async () => undefined, fetch: wire.fetch })));
    expect(group.reason).toBe("not-connected");
    expect(group.message).toContain("keryx hub connect");
    expectOneActionableLine(group.message);
    expect(wire.log).toEqual([]);
  });

  test("a binding that cannot be read: `binding-unreadable`, and what the resolver threw is not repeated", async () => {
    const group = unavailable(
      await loadHubPickerGroup(loadInput(installation(), { resolveBinding: async () => { throw new Error("EACCES /private/place/binding.json"); } })),
    );
    expect(group.reason).toBe("binding-unreadable");
    expect(group.message).not.toContain("EACCES");
    expectOneActionableLine(group.message);
  });

  test("no token in the environment: `token-missing`, naming the variable and making no request", async () => {
    const wire = syncWire(w.h);
    const group = unavailable(await loadHubPickerGroup(loadInput(installation(), { env: {}, fetch: wire.fetch })));
    expect(group.reason).toBe("token-missing");
    expect(group.message).toContain(FIXTURE_TOKEN_ENV);
    expectOneActionableLine(group.message);
    expect(wire.log).toEqual([]);
  });

  test("a token the Hub refuses: `token-rejected`, and the token is not in the line", async () => {
    const refusedToken = "obviously-fake-token-for-the-picker-test";
    const group = unavailable(await loadHubPickerGroup(loadInput(installation(), { env: { [FIXTURE_TOKEN_ENV]: refusedToken } })));
    expect(group.reason).toBe("token-rejected");
    expect(group.message).not.toContain(refusedToken);
    expectOneActionableLine(group.message);
  });

  test("a Hub that cannot be reached (the transport fails before it): `hub-unreachable`", async () => {
    const wire = syncWire(w.h);
    wire.faults.push({ when: () => true, kind: "before", times: 5 });
    const group = unavailable(await loadHubPickerGroup(loadInput(installation(), { fetch: wire.fetch })));
    expect(group.reason).toBe("hub-unreachable");
    expectOneActionableLine(group.message);
  });

  /** A load whose only request is held until `release`, with the wait ended while it is held. */
  function heldLoad(ws: Workspace, wire: ReturnType<typeof syncWire>): { pending: Promise<HubPickerGroup>; waits: number[]; release: () => void } {
    const wait = new AbortController();
    let release = (): void => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    // The stand-in for a Hub that takes too long: the request is held, and the wait ends while it is.
    wire.hooks.push(async () => {
      wait.abort();
      await held;
    });
    const waits: number[] = [];
    const pending = loadHubPickerGroup(loadInput(ws, {
      fetch: wire.fetch,
      waitMs: 1234,
      waitSignal: (milliseconds) => {
        waits.push(milliseconds);
        return wait.signal;
      },
    }));
    return { pending, waits, release };
  }

  test("a Hub that does not answer within the bounded wait: `no-answer`; the request is cancelled, and what comes back later is dropped", async () => {
    const ws = installation();
    const wire = syncWire(w.h);
    const load = heldLoad(ws, wire);
    const group = unavailable(await load.pending);

    expect(group.reason).toBe("no-answer");
    expectOneActionableLine(group.message);
    expect(load.waits).toEqual([1234]);
    // Nothing answered yet: the group was decided by the wait alone.
    expect(wire.log.map((exchange) => exchange.status)).toEqual([undefined]);

    // The request ended with the wait.
    expect(wire.log[0]?.signal?.aborted).toBe(true);

    // The held request is let through now: something does come back, and nobody is left to take it.
    load.release();
    await until(() => wire.log[0]?.status !== undefined, "the late answer of the Hub");
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });

    expect(wire.log).toHaveLength(1);
    // Nothing was written for it.
    expect(existsSync(ws.dataDir)).toBe(false);
  });

  test("a request that fails after the wait ended surfaces nothing", async () => {
    const ws = installation();
    const wire = syncWire(w.h);
    // The Hub processes the request and the reply is lost: the listing fails once it is let through.
    wire.faults.push({ when: () => true, kind: "after", times: 1 });
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", note);
    try {
      const load = heldLoad(ws, wire);
      const group = unavailable(await load.pending);
      expect(group.reason).toBe("no-answer");

      load.release();
      await until(() => wire.log[0]?.status !== undefined, "the late answer of the Hub");
      for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });

      expect(unhandled).toEqual([]);
      expect(existsSync(ws.dataDir)).toBe(false);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("an error that is not the Hub's is answered as `failed`, never thrown", async () => {
    const group = unavailable(await loadHubPickerGroup(loadInput(installation(), { waitSignal: () => { throw new RangeError("a defect with /a/local/path in it"); } })));
    expect(group.reason).toBe("failed");
    expect(group.message).not.toContain("/a/local/path");
    expectOneActionableLine(group.message);
  });
});

describe("a row label is built from values another machine wrote", () => {
  const row = (overrides: Partial<HubSessionRow>): HubSessionRow => ({
    id: "hub-session-1", title: "A title", ownerLabel: "Owner", ownerId: "owner-1", visibility: "private", machineLabel: "laptop", projectPath: "/work/repo",
    installationId: "installation-1", localSessionId: "local-1", syncedAt: "2026-12-08T09:30:11.000Z",
    git: { remote: "", branch: "", head: "", dirty: false }, generation: 0, lineCount: 4, fromThisInstallation: false,
    ...overrides,
  });

  test("control characters, escape sequences and line breaks are stripped from every part", () => {
    const hostile = hubPickerRowOf(row({
      title: "Deploy\u001b[2J\u001b[31m notes\r\nFrom Hub\u0007\u202e",
      ownerLabel: "Eve\u0000\u001b]0;owned\u0007",
      machineLabel: "box\n2. fake row",
      syncedAt: "2026-12-08T09:30\u001b[0m:11.000Z",
    }));
    for (const text of [hostile.title, hostile.detail, hostile.label]) {
      // No control or format character, no line or paragraph separator.
      expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    }
    expect(hostile.title).toBe("Deploy [2J [31m notes From Hub");
    expect(hostile.detail).toContain("box 2. fake row");
    expect(hostile.hubSessionId).toBe("hub-session-1");
  });

  test("an over-long machine label, owner label and title are cut", () => {
    const long = hubPickerRowOf(row({ title: "t".repeat(500), ownerLabel: "o".repeat(500), machineLabel: "m".repeat(500) }));
    expect(Array.from(long.title).length).toBeLessThanOrEqual(60);
    expect(long.title.endsWith("…")).toBe(true);
    expect(long.detail).not.toContain("m".repeat(41));
    expect(long.detail).not.toContain("o".repeat(41));
    expect(Array.from(long.label).length).toBeLessThan(220);
  });

  test("a visibility the client does not know is shown as private, and an empty title has a name", () => {
    const odd = hubPickerRowOf(row({ title: " \u0000 ", visibility: "everyone\u001b[31m" as HubSessionRow["visibility"] }));
    expect(odd.title).toBe("Untitled session");
    expect(odd.detail.endsWith("private")).toBe(true);
  });

  test("the question about another repository names both, as one clean line", () => {
    const both = describeRepositoryMismatch({ recorded: `${RECORDED_REPOSITORY}\u001b[2J\nyes`, current: OTHER_REPOSITORY });
    expect(both).toContain(RECORDED_REPOSITORY);
    expect(both).toContain(OTHER_REPOSITORY);
    expect(both).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(describeRepositoryMismatch({ recorded: RECORDED_REPOSITORY, current: undefined })).toContain("not a checkout of a known repository");
  });
});

describe("restoreFromPicker", () => {
  test("restores the chosen Hub session as a new local session of the checkout and returns it", async () => {
    const writer = installation();
    const source = await uploaded(writer, "picker restore me");
    const reader = installation();
    const wire = syncWire(w.h);

    const result = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { fetch: wire.fetch }));

    if (result.kind !== "opened") throw new Error(`expected an opened session, got ${JSON.stringify(result)}`);
    expect(result.sessionId).not.toBe(source.local.id);
    expect(sessionsOf(reader)).toEqual([result.sessionId]);
    expect(result.sessionDir.startsWith(path.join(reader.dataDir, "sessions") + path.sep)).toBe(true);
    expect(existsSync(path.join(result.sessionDir, "summary.json"))).toBe(true);
    expect(result.title).toBe("picker restore me");
    expect(loadArchive(reader.cwd, result.sessionId, reader.dataDir).map((line) => line.content)).toEqual(turns(4, "picker restore me").map((line) => line.content));
    // The restore only read the Hub.
    expect(wire.mutations()).toEqual([]);
  });

  test("the recorded model is asked about once and, when this machine cannot run it, the opened session names it and starts without it", async () => {
    const writer = installation();
    const source = await uploaded(writer, "picker other model");
    const reader = installation();
    const asked: unknown[] = [];

    const unavailable = await restoreFromPicker(restoreInput(reader, source.hubSessionId, {
      fetch: syncWire(w.h).fetch,
      isModelConfigured: (recorded) => { asked.push(recorded); return false; },
    }));
    const adopted = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { fetch: syncWire(w.h).fetch, isModelConfigured: () => true }));
    const notAsked = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { fetch: syncWire(w.h).fetch }));

    const recorded = { provider: "fixture-provider", model: "fixture-model" };
    expect(asked).toEqual([recorded]);
    if (unavailable.kind !== "opened" || adopted.kind !== "opened" || notAsked.kind !== "opened") throw new Error("expected three opened sessions");
    expect(unavailable.modelUnavailable).toEqual(recorded);
    expect("modelUnavailable" in adopted || "modelUnavailable" in notAsked).toBe(false);
    const stored = (id: string): unknown => {
      const found = listSessions(reader.cwd, reader.dataDir).find((session) => session.id === id);
      return { provider: found?.provider, model: found?.model };
    };
    expect(stored(unavailable.sessionId)).toEqual({ provider: undefined, model: undefined });
    expect(stored(adopted.sessionId)).toEqual(recorded);
    expect(stored(notAsked.sessionId)).toEqual(recorded);
  });

  test("another repository: the question names both and is asked before any session exists; declined creates nothing, confirmed opens", async () => {
    const writer = installation();
    const source = await uploaded(writer, "picker other repository", { remote: RECORDED_REPOSITORY, branch: "trunk", head: "a".repeat(40), dirty: false });
    const reader = installation();
    const asked: { question: RepositoryMismatchQuestion; sessionsThen: string[]; dataDirThen: boolean }[] = [];
    const answer = (reply: boolean) => async (question: RepositoryMismatchQuestion): Promise<boolean> => {
      asked.push({ question, sessionsThen: sessionsOf(reader), dataDirThen: existsSync(reader.dataDir) });
      return reply;
    };
    const elsewhere = async (): Promise<CheckoutGitState> => ({ remote: OTHER_REPOSITORY, branch: "main", head: "b".repeat(40), dirty: false });

    const declined = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { collectGitState: elsewhere, confirmRepositoryMismatch: answer(false) }));

    expect(declined).toEqual({ kind: "declined" });
    expect(asked).toEqual([{ question: { recorded: RECORDED_REPOSITORY, current: OTHER_REPOSITORY }, sessionsThen: [], dataDirThen: false }]);
    expect(sessionsOf(reader)).toEqual([]);
    expect(existsSync(reader.dataDir)).toBe(false);

    const confirmed = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { collectGitState: elsewhere, confirmRepositoryMismatch: answer(true) }));

    if (confirmed.kind !== "opened") throw new Error(`expected an opened session, got ${JSON.stringify(confirmed)}`);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.sessionsThen).toEqual([]);
    expect(sessionsOf(reader)).toEqual([confirmed.sessionId]);
  });

  test("a restore the Hub refuses returns the reason and creates nothing", async () => {
    const reader = installation();
    const result = await restoreFromPicker(restoreInput(reader, randomUUID()));
    expect(result).toMatchObject({ kind: "refused", reason: "not-found" });
    if (result.kind !== "refused") throw new Error("expected a refusal");
    expectOneActionableLine(result.message);
    expect(existsSync(reader.dataDir)).toBe(false);

    // A session another person keeps private is refused with the same words.
    const hidden = await uploaded(installation(), "picker hidden from the guest");
    const asGuest = await restoreFromPicker(restoreInput(reader, hidden.hubSessionId, { env: guest.env() }));
    expect(asGuest).toEqual(result);
    expect(existsSync(reader.dataDir)).toBe(false);
  });

  test("a checkout that is not connected, and a defect inside the restore, are refusals and never a throw", async () => {
    const reader = installation();
    const source = await uploaded(installation(), "picker defect");

    const notConnected = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { resolveBinding: async () => undefined }));
    expect(notConnected).toMatchObject({ kind: "refused", reason: "not-connected" });

    const defect = await restoreFromPicker(restoreInput(reader, source.hubSessionId, { collectGitState: async () => { throw new Error("git exploded in /a/local/path"); } }));
    expect(defect).toMatchObject({ kind: "refused", reason: "failed" });
    if (defect.kind !== "refused") throw new Error("expected a refusal");
    expect(defect.message).not.toContain("/a/local/path");
    expectOneActionableLine(defect.message);
    expect(existsSync(reader.dataDir) ? readdirSync(reader.dataDir) : []).toEqual([]);
  });
});
