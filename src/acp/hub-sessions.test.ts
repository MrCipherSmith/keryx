// `_keryx/hub_sessions` and `_keryx/hub_session_pull` against the real Hub application in this process, with two
// people on it (flow 534, AC10). Sessions are written by the real store and sent by the real uploader; faults are
// put around the transport only, and no Hub answer is invented. The handlers are the ones the agent server puts
// into its dispatch table; that the table holds them is proven in shell-profile.test.ts.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { origin } from "../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { listSessions, resolveProjectRoot, sessionDir } from "../session";
import type { SessionRecordedModel } from "../session/store";
import type { CheckoutGitState } from "../session/sync/git-state";
import { modelUnavailableLine } from "../session/sync/restore";
import { shareHubSession } from "../session/sync/hub-library";
import type { SessionSyncBinding } from "../session/sync/sender";
import {
  FIXTURE_TOKEN_ENV,
  addGuest,
  hubLines,
  syncWire,
  syncWorld,
  turns,
  until,
  workspace,
  type SyncGuest,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "../session/sync/sender.test-support";
import { ensureInstallationId } from "../session/sync/state";
import { serializeSessionForUpload } from "../session/sync/upload-serializer";
import { uploadSession } from "../session/sync/uploader";
import { prefixDigest } from "../session/sync/canonical";
import {
  createHubSessionsHandlers,
  HUB_SESSION_ID_MAX_LENGTH,
  HUB_SESSION_PULL_DEADLINE_MS,
  HUB_SESSION_REPOSITORY_MAX_LENGTH,
  HUB_SESSIONS_LIST_DEADLINE_MS,
  HUB_SESSIONS_LIST_MAX_PAGES,
  type AcpHubSessionsHost,
} from "./hub-sessions";
import { AcpError, JSON_RPC_ERROR_CODES } from "./jsonrpc";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";

const NOW = "2026-12-08T12:00:00.000Z";
const REPO = "git.example.test/team/repo";
const OTHER_REPO = "git.example.test/other/thing";
const ORIGIN_GIT: CheckoutGitState = { remote: REPO, branch: "trunk", head: "a".repeat(40), dirty: false };
const LIST = KERYX_ACP_EXTENSION_METHODS.hubSessions;
const PULL = KERYX_ACP_EXTENSION_METHODS.hubSessionPull;

let w: SyncWorld;
let guest: SyncGuest;
const workspaces: Workspace[] = [];
/** Every answer and every refusal any call gave, as text. */
const answered: string[] = [];

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("acp-hub-sessions-");
  guest = await addGuest(w);
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});
afterEach(() => {
  // No token value in anything a request answered, whoever asked and however it ended.
  const all = answered.splice(0).join("\n");
  for (const secret of [w.token.value, guest.token.value, w.h.config.operatorToken]) expect(all).not.toContain(secret);
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

function space(): Workspace {
  const ws = workspace("keryx-acp-hub-sessions-");
  workspaces.push(ws);
  return ws;
}

interface Caller {
  wire: Wire;
  list(params: unknown, id?: number): Promise<unknown>;
  pull(params: unknown, id?: number): Promise<unknown>;
  /** What the server calls for a cancelled request, and when the connection ends. */
  cancel(id: number): boolean;
  close(): void;
}

/** The two requests as the server serves them for `ws`, whose checkout is connected to the project. */
function caller(ws: Workspace, env: Record<string, string | undefined>, overrides: Partial<AcpHubSessionsHost> = {}): Caller {
  const wire = syncWire(w.h);
  const bound = resolveProjectRoot(ws.cwd);
  const { requests, cancel, close } = createHubSessionsHandlers({
    requireInitialized: () => undefined,
    dataDir: ws.dataDir,
    env,
    fetch: wire.fetch,
    now: () => new Date(NOW),
    resolveBinding: async (projectPath): Promise<SessionSyncBinding | undefined> => (projectPath === bound ? w.binding("manual") : undefined),
    // The repository the sessions were recorded in, so a pull asks nothing unless a test says otherwise.
    collectGitState: async () => ORIGIN_GIT,
    ...overrides,
  });
  const call = (method: string) => async (params: unknown, id?: number): Promise<unknown> => {
    try {
      const handler = requests[method];
      if (handler === undefined) throw new Error(`no handler for ${method}`);
      const answer = await (id === undefined ? handler(params) : handler(params, { id }));
      answered.push(JSON.stringify(answer));
      return answer;
    } catch (error) {
      answered.push(error instanceof AcpError ? JSON.stringify({ message: error.message, data: error.data }) : String(error));
      throw error;
    }
  };
  return { wire, list: call(LIST), pull: call(PULL), cancel, close };
}

const asOwner = (ws: Workspace, overrides?: Partial<AcpHubSessionsHost>): Caller => caller(ws, w.env(), overrides);
const asGuest = (ws: Workspace, overrides?: Partial<AcpHubSessionsHost>): Caller => caller(ws, guest.env(), overrides);

/** A session of the owner, written by the real store and sent by the real uploader: private on the Hub, as every upload is. */
async function publish(ws: Workspace, title: string, git: CheckoutGitState = ORIGIN_GIT): Promise<{ hubId: string; localId: string }> {
  const local = ws.session({ title });
  local.write(turns(4, title));
  const outcome = await uploadSession({
    sessionDir: local.dir, dataDir: ws.dataDir,
    binding: { url: origin, projectId: w.projectId },
    token: () => w.token.value,
    installationId: ensureInstallationId(ws.dataDir),
    machineLabel: "owner-laptop",
    git,
    fetch: (input, init) => w.h.app.fetch(new Request(input, init)),
    now: () => new Date(w.h.now()),
  });
  if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);
  return { hubId: outcome.hubSessionId, localId: local.id };
}

const shareWithProject = (hubId: string): Promise<unknown> =>
  shareHubSession({ binding: w.binding("manual"), env: w.env(), fetch: (input, init) => w.h.app.fetch(new Request(input, init)) }, hubId, "project");

type Row = Record<string, unknown>;
const rowsOf = (answer: unknown): Row[] => (answer as { sessions: Row[] }).sessions;
const localIds = (ws: Workspace): string[] => listSessions(ws.cwd, ws.dataDir).map((summary) => summary.id);

async function invalidParamsOf(work: Promise<unknown>): Promise<AcpError> {
  let thrown: unknown;
  try {
    await work;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AcpError);
  expect((thrown as AcpError).code).toBe(JSON_RPC_ERROR_CODES.invalidParams);
  return thrown as AcpError;
}

describe("_keryx/hub_sessions", () => {
  test("the list holds only the sessions the caller may see, each row in the stated shape", async () => {
    const wsA = space();
    const wsB = space();
    const mine = await publish(wsA, "owner-private-title");
    const shared = await publish(wsA, "owner-shared-title");
    await shareWithProject(shared.hubId);

    const ownerRows = rowsOf(await asOwner(wsA).list({ cwd: wsA.cwd }));
    const ownerRow = ownerRows.find((row) => row["id"] === mine.hubId);
    expect(ownerRow).toEqual({
      id: mine.hubId,
      title: "owner-private-title",
      ownerLabel: expect.any(String),
      visibility: "private",
      machineLabel: "owner-laptop",
      projectPath: wsA.cwd,
      syncedAt: expect.any(String),
      git: ORIGIN_GIT,
      lineCount: 4,
      fromThisInstallation: true,
      localSessionId: mine.localId,
    });
    expect(String(ownerRow?.["ownerLabel"]).length).toBeGreaterThan(0);
    expect(ownerRows.find((row) => row["id"] === shared.hubId)).toMatchObject({ visibility: "project", fromThisInstallation: true, localSessionId: shared.localId });

    // The second person: only the shared one, and it is not from their installation, so it names no local session.
    const guestAnswer = await asGuest(wsB).list({ cwd: wsB.cwd });
    const guestRows = rowsOf(guestAnswer);
    expect(guestRows.map((row) => row["id"])).toContain(shared.hubId);
    expect(guestRows.map((row) => row["id"])).not.toContain(mine.hubId);
    expect(JSON.stringify(guestAnswer)).not.toContain("owner-private-title");
    const guestRow = guestRows.find((row) => row["id"] === shared.hubId);
    expect(guestRow).toMatchObject({ title: "owner-shared-title", visibility: "project", fromThisInstallation: false });
    expect(Object.keys(guestRow ?? {})).not.toContain("localSessionId");
    expect(Object.keys(guestAnswer as object)).toEqual(["sessions"]);
  });

  test("a checkout that is not connected answers unavailable with that reason, and asks the Hub nothing", async () => {
    const ws = space();
    const client = asOwner(ws, { resolveBinding: async () => undefined });
    expect(await client.list({ cwd: ws.cwd })).toEqual({ unavailable: { reason: "not-connected", message: expect.stringContaining("not connected to a Team Hub") } });
    expect(client.wire.log).toEqual([]);
  });

  test("a missing token answers unavailable, naming the variable and nothing else of it", async () => {
    const ws = space();
    const client = caller(ws, {});
    const answer = (await client.list({ cwd: ws.cwd })) as { unavailable: { reason: string; message: string } };
    expect(answer.unavailable.reason).toBe("token-missing");
    expect(answer.unavailable.message).toContain(FIXTURE_TOKEN_ENV);
    expect(client.wire.log).toEqual([]);
  });

  test("a Hub that does not answer is unavailable as unreachable, not a thrown error", async () => {
    const ws = space();
    const client = asOwner(ws);
    client.wire.faults.push({ when: () => true, kind: "before", times: 5 });
    expect(await client.list({ cwd: ws.cwd })).toEqual({ unavailable: { reason: "hub-unreachable", message: expect.stringContaining("did not answer") } });
    expect(client.wire.log.length).toBeGreaterThan(0);
  });

  test("a binding that cannot be read is unavailable, and a token the Hub rejects is unavailable as rejected", async () => {
    const ws = space();
    const unreadable = asOwner(ws, { resolveBinding: async () => { throw new Error("EACCES /somewhere/private"); } });
    const first = (await unreadable.list({ cwd: ws.cwd })) as { unavailable: { reason: string; message: string } };
    expect(first.unavailable.reason).toBe("binding-unreadable");
    expect(first.unavailable.message).not.toContain("/somewhere/private");

    const rejected = caller(ws, { [FIXTURE_TOKEN_ENV]: "khp_" + "n0tAT0k3n".repeat(4) });
    expect(await rejected.list({ cwd: ws.cwd })).toMatchObject({ unavailable: { reason: "token-rejected" } });
  });

  test("malformed parameters are invalid-params and reach neither the binding nor the Hub", async () => {
    const ws = space();
    let resolved = 0;
    const client = asOwner(ws, { resolveBinding: async () => { resolved += 1; return w.binding("manual"); } });
    for (const params of [undefined, null, [], "cwd", {}, { cwd: 7 }, { cwd: "" }, { cwd: "relative/path" }, { cwd: `/${"a".repeat(5000)}` }, { cwd: "/tmp/with\u0000nul" }]) {
      const error = await invalidParamsOf(client.list(params));
      expect(error.message).toContain(LIST);
    }
    expect(resolved).toBe(0);
    expect(client.wire.log).toEqual([]);
    // Unknown keys are ignored.
    expect(await client.list({ cwd: ws.cwd, somethingElse: true })).toHaveProperty("sessions");
  });

  test("a request before initialize is refused by the host's own check", async () => {
    const ws = space();
    const refusal = new AcpError(JSON_RPC_ERROR_CODES.invalidRequest, "call initialize first");
    const client = asOwner(ws, { requireInitialized: () => { throw refusal; } });
    await expect(client.list({ cwd: ws.cwd })).rejects.toBe(refusal);
    await expect(client.pull({ cwd: ws.cwd, hubSessionId: randomUUID() })).rejects.toBe(refusal);
    expect(client.wire.log).toEqual([]);
  });
});

describe("_keryx/hub_session_pull", () => {
  test("a pull creates a session in the store of cwd and returns its id; its digests equal the Hub's", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId, localId } = await publish(wsA, "pull-me");
    await shareWithProject(hubId);

    const client = asGuest(wsB);
    const answer = (await client.pull({ cwd: wsB.cwd, hubSessionId: hubId })) as { sessionId: string };
    expect(Object.keys(answer)).toEqual(["sessionId"]);
    expect(answer.sessionId).not.toBe(localId);
    expect(localIds(wsB)).toEqual([answer.sessionId]);
    expect(localIds(wsA)).toEqual([localId]);

    const copy = await hubLines(w, hubId);
    const again = serializeSessionForUpload(sessionDir(wsB.cwd, answer.sessionId, wsB.dataDir));
    expect(prefixDigest(again.archive.canonical)).toBe(copy.session.prefixDigest);
    expect(again.context.digest).toBe(copy.session.contextDigest);
    // The Hub was only read.
    expect(client.wire.mutations()).toEqual([]);
  });

  test("a repository mismatch answers confirm with both repositories and creates nothing; the same request confirmed restores", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "other-repository");
    await shareWithProject(hubId);
    const elsewhere = { collectGitState: async (): Promise<CheckoutGitState> => ({ ...ORIGIN_GIT, remote: OTHER_REPO }) };

    const first = asGuest(wsB, elsewhere);
    const asked = await first.pull({ cwd: wsB.cwd, hubSessionId: hubId });
    expect(asked).toEqual({ confirm: { recorded: REPO, current: OTHER_REPO } });
    expect(localIds(wsB)).toEqual([]);
    // Asked on the session record alone (review PERF-W6-001): the history is not read until the yes.
    expect(first.wire.log.map((exchange) => exchange.route)).toEqual([hubId]);
    // `false` is not a confirmation either.
    expect(await asGuest(wsB, elsewhere).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch: false })).toEqual(asked);
    expect(localIds(wsB)).toEqual([]);

    const confirmed = (await asGuest(wsB, elsewhere).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch: true })) as { sessionId: string };
    expect(localIds(wsB)).toEqual([confirmed.sessionId]);
    const summary = listSessions(wsB.cwd, wsB.dataDir)[0];
    expect(summary?.restoredFrom?.repositoryMismatch).toEqual({ recorded: REPO, current: OTHER_REPO, confirmedAt: NOW });
  });

  test("a session recorded with a model this server cannot run: the server's check is asked, and the answer names the pair with its line", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "far-model");
    await shareWithProject(hubId);
    const asked: SessionRecordedModel[] = [];

    const answer = (await asGuest(wsB, { isModelConfigured: (recorded) => { asked.push(recorded); return false; } }).pull({ cwd: wsB.cwd, hubSessionId: hubId })) as {
      sessionId: string; modelUnavailable?: { provider: string; model: string; message: string };
    };

    expect(asked).toHaveLength(1);
    expect(answer.modelUnavailable).toEqual({ ...asked[0]!, message: modelUnavailableLine(asked[0]!) });
    expect(listSessions(wsB.cwd, wsB.dataDir)[0]?.model).toBeUndefined();
    const wsC = space();
    const kept = (await asGuest(wsC, { isModelConfigured: () => true }).pull({ cwd: wsC.cwd, hubSessionId: hubId })) as Record<string, unknown>;
    expect(Object.keys(kept)).toEqual(["sessionId"]);
  });

  // Review SEC-W15-001: the yes is tied to the repositories the person was shown.
  test("a confirmation that names the repositories restores only while they are the ones found; otherwise the request asks again", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "tied-confirmation");
    await shareWithProject(hubId);
    const elsewhere = { collectGitState: async (): Promise<CheckoutGitState> => ({ ...ORIGIN_GIT, remote: OTHER_REPO }) };
    const pull = (host: Partial<AcpHubSessionsHost>, confirmRepositoryMismatch: unknown): Promise<unknown> =>
      asGuest(wsB, host).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch });
    const asked = { confirm: { recorded: REPO, current: OTHER_REPO } };

    // A yes to another recorded repository, or to another checkout, is not a yes to this question.
    expect(await pull(elsewhere, { recorded: "git.example.test/someone/else", current: OTHER_REPO })).toEqual(asked);
    expect(await pull(elsewhere, { recorded: REPO, current: "git.example.test/someone/else" })).toEqual(asked);
    expect(await pull(elsewhere, { recorded: REPO, current: null })).toEqual(asked);
    expect(await pull(elsewhere, { recorded: REPO })).toEqual(asked);
    // The checkout changed between the question and the yes: the new question is asked.
    expect(await pull({ collectGitState: async () => undefined }, asked.confirm)).toEqual({ confirm: { recorded: REPO, current: null } });
    expect(localIds(wsB)).toEqual([]);

    const confirmed = (await pull(elsewhere, asked.confirm)) as { sessionId: string };
    expect(localIds(wsB)).toEqual([confirmed.sessionId]);
    expect(listSessions(wsB.cwd, wsB.dataDir)[0]?.restoredFrom?.repositoryMismatch).toEqual({ recorded: REPO, current: OTHER_REPO, confirmedAt: NOW });
  });

  test("a confirmation for a checkout with no known repository is the answer's own values, current null", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "tied-confirmation-no-repository");
    await shareWithProject(hubId);
    const nowhere = { collectGitState: async () => undefined };
    const asked = (await asGuest(wsB, nowhere).pull({ cwd: wsB.cwd, hubSessionId: hubId })) as { confirm: { recorded: string; current: null } };
    const confirmed = (await asGuest(wsB, nowhere).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch: asked.confirm })) as { sessionId: string };
    expect(localIds(wsB)).toEqual([confirmed.sessionId]);
  });

  test("a checkout with no known repository is asked about with current null", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "no-repository-here");
    await shareWithProject(hubId);
    const asked = await asGuest(wsB, { collectGitState: async () => undefined }).pull({ cwd: wsB.cwd, hubSessionId: hubId });
    expect(asked).toEqual({ confirm: { recorded: REPO, current: null } });
    expect(localIds(wsB)).toEqual([]);
  });

  test("another person's private session is refused in words that do not say whether it exists", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "private-title-nobody-else-reads");

    const hidden = (await asGuest(wsB).pull({ cwd: wsB.cwd, hubSessionId: hubId })) as { refused: { reason: string; message: string } };
    expect(hidden).toEqual({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
    const nonexistent = await asGuest(wsB).pull({ cwd: wsB.cwd, hubSessionId: randomUUID() });
    expect(nonexistent).toEqual(hidden);
    expect(localIds(wsB)).toEqual([]);
  });

  test("not connected, token missing and a Hub that does not answer are each refused with their reason, never thrown", async () => {
    const ws = space();
    const hubSessionId = randomUUID();
    expect(await asOwner(ws, { resolveBinding: async () => undefined }).pull({ cwd: ws.cwd, hubSessionId })).toMatchObject({ refused: { reason: "not-connected" } });
    const noToken = (await caller(ws, {}).pull({ cwd: ws.cwd, hubSessionId })) as { refused: { reason: string; message: string } };
    expect(noToken.refused.reason).toBe("token-missing");
    expect(noToken.refused.message).toContain(FIXTURE_TOKEN_ENV);
    const silent = asOwner(ws);
    silent.wire.faults.push({ when: () => true, kind: "before", times: 5 });
    expect(await silent.pull({ cwd: ws.cwd, hubSessionId })).toMatchObject({ refused: { reason: "hub-unreachable" } });
    expect(localIds(ws)).toEqual([]);
  });

  test("malformed parameters are invalid-params and nothing is asked of the Hub", async () => {
    const ws = space();
    const client = asOwner(ws);
    const id = randomUUID();
    const bad: unknown[] = [
      undefined, [], {}, { cwd: ws.cwd }, { hubSessionId: id }, { cwd: "relative", hubSessionId: id }, { cwd: ws.cwd, hubSessionId: "" }, { cwd: ws.cwd, hubSessionId: 12 },
      { cwd: ws.cwd, hubSessionId: "x".repeat(HUB_SESSION_ID_MAX_LENGTH + 1) }, { cwd: ws.cwd, hubSessionId: "../other" }, { cwd: ws.cwd, hubSessionId: "a b" },
      { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: "yes" }, { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: 1 },
      { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: null }, { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: [REPO] },
      { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: {} }, { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: { recorded: 1 } },
      { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: { recorded: REPO, current: 1 } },
      { cwd: ws.cwd, hubSessionId: id, confirmRepositoryMismatch: { recorded: "x".repeat(HUB_SESSION_REPOSITORY_MAX_LENGTH + 1) } },
    ];
    for (const params of bad) {
      const error = await invalidParamsOf(client.pull(params));
      expect(error.message).toContain(PULL);
    }
    expect(client.wire.log).toEqual([]);
    expect(localIds(ws)).toEqual([]);
  });
});

describe("one deadline for a request, and a request the client gave up", () => {
  /** A deadline the test ends itself, and the lengths it was asked for. */
  function deadline() {
    const asked: number[] = [];
    const controller = new AbortController();
    return {
      asked,
      host: { deadlineSignal: (milliseconds: number): AbortSignal => { asked.push(milliseconds); return controller.signal; } },
      pass: (): void => { controller.abort(new DOMException("The operation timed out.", "TimeoutError")); },
    };
  }
  const silentHub = (client: Caller): void => { client.wire.faults.push({ when: () => true, kind: "hold", times: 50 }); };
  const seconds = (milliseconds: number): string => `${milliseconds / 1000} seconds`;

  test("the list reads a bounded number of pages, all under the one deadline of the request", async () => {
    const ws = space();
    const limit = deadline();
    const signals: (AbortSignal | undefined)[] = [];
    // A stand-in for a Hub with no last page: every answer names a next one.
    const endless: AcpHubSessionsHost["fetch"] = async (_input, init) => {
      signals.push(init.signal ?? undefined);
      return new Response(JSON.stringify({ sessions: [], nextCursor: `cursor-${signals.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const answer = await asOwner(ws, { ...limit.host, fetch: endless }).list({ cwd: ws.cwd });
    // Review LOGIC-W8-001: a list cut at the page bound says so; a whole list carries no such mark (every other test).
    expect(answer).toEqual({ sessions: [], truncated: true });
    expect(signals).toHaveLength(HUB_SESSIONS_LIST_MAX_PAGES);
    expect(limit.asked).toEqual([HUB_SESSIONS_LIST_DEADLINE_MS]);
    expect(signals.every((signal) => signal !== undefined && !signal.aborted)).toBe(true);
    limit.pass();
    expect(signals.every((signal) => signal?.aborted === true)).toBe(true);
  });

  test("a Hub that stays silent: the list ends at the deadline as unavailable, and its request is stopped", async () => {
    const ws = space();
    const limit = deadline();
    const client = asOwner(ws, limit.host);
    silentHub(client);
    const answer = client.list({ cwd: ws.cwd });
    await until(() => client.wire.log.length === 1, "the first page to be asked for");
    limit.pass();
    expect(await answer).toEqual({ unavailable: { reason: "hub-unreachable", message: expect.stringContaining(seconds(HUB_SESSIONS_LIST_DEADLINE_MS)) } });
    expect(client.wire.log).toHaveLength(1);
    expect(client.wire.log[0]?.signal?.aborted).toBe(true);
  });

  test("a transport that ignores its signal does not hold the list past the deadline", async () => {
    const ws = space();
    const limit = deadline();
    let asked = 0;
    const deaf: AcpHubSessionsHost["fetch"] = () => { asked += 1; return new Promise<Response>(() => {}); };
    const answer = asOwner(ws, { ...limit.host, fetch: deaf }).list({ cwd: ws.cwd });
    await until(() => asked === 1, "the first page to be asked for");
    limit.pass();
    expect(await answer).toMatchObject({ unavailable: { reason: "hub-unreachable" } });
    expect(asked).toBe(1);
  });

  test("a cancelled list answers unavailable as cancelled and stops its request; an id that is not running cancels nothing", async () => {
    const ws = space();
    const client = asOwner(ws);
    silentHub(client);
    const answer = client.list({ cwd: ws.cwd }, 41);
    await until(() => client.wire.log.length === 1, "the first page to be asked for");
    expect(client.cancel(7)).toBe(false);
    expect(client.cancel(41)).toBe(true);
    expect(await answer).toEqual({ unavailable: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
    expect(client.wire.log).toHaveLength(1);
    expect(client.wire.log[0]?.signal?.aborted).toBe(true);
    // The request has answered: there is nothing left to cancel under its id.
    expect(client.cancel(41)).toBe(false);
  });

  test("a restore the Hub does not answer ends at its own deadline as refused, with nothing created and nothing asked afterwards", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "slow-restore");
    await shareWithProject(hubId);
    const limit = deadline();
    const client = asGuest(wsB, limit.host);
    silentHub(client);
    const answer = client.pull({ cwd: wsB.cwd, hubSessionId: hubId });
    await until(() => client.wire.log.length === 1, "the restore to ask the Hub");
    limit.pass();
    expect(await answer).toEqual({ refused: { reason: "hub-unreachable", message: expect.stringContaining(seconds(HUB_SESSION_PULL_DEADLINE_MS)) } });
    expect(limit.asked).toEqual([HUB_SESSION_PULL_DEADLINE_MS]);
    expect(client.wire.log).toHaveLength(1);
    expect(localIds(wsB)).toEqual([]);
  });

  test("a cancelled restore is refused as cancelled and creates nothing", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "cancelled-restore");
    await shareWithProject(hubId);
    const client = asGuest(wsB);
    silentHub(client);
    const answer = client.pull({ cwd: wsB.cwd, hubSessionId: hubId }, 9);
    await until(() => client.wire.log.length === 1, "the restore to ask the Hub");
    expect(client.cancel(9)).toBe(true);
    expect(await answer).toEqual({ refused: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
    expect(client.wire.log).toHaveLength(1);
    expect(localIds(wsB)).toEqual([]);
  });

  test("the end of the connection stops every request still running, and one that arrives afterwards asks the Hub nothing", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "connection-ends");
    await shareWithProject(hubId);
    const client = asGuest(wsB);
    silentHub(client);
    const list = client.list({ cwd: wsB.cwd }, 1);
    const pull = client.pull({ cwd: wsB.cwd, hubSessionId: hubId }, 2);
    await until(() => client.wire.log.length === 2, "both requests to ask the Hub");
    client.close();
    expect(await list).toMatchObject({ unavailable: { reason: "cancelled" } });
    expect(await pull).toMatchObject({ refused: { reason: "cancelled" } });
    expect(await client.list({ cwd: wsB.cwd }, 3)).toMatchObject({ unavailable: { reason: "cancelled" } });
    expect(client.wire.log).toHaveLength(2);
    expect(localIds(wsB)).toEqual([]);
  });

  // Review HL-W15-001: the Hub requests stop with the scope; the git queries and the write that follow them do not by themselves.
  test.each(["cancelled", "the connection ended"] as const)("a restore that is %s after its last Hub answer writes no session", async (how) => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, `stopped-after-download-${how}`);
    await shareWithProject(hubId);
    let reached!: () => void;
    const atGit = new Promise<void>((resolve) => { reached = resolve; });
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    // The checkout is asked for its git state once everything was downloaded and checked.
    const client = asGuest(wsB, { collectGitState: async () => { reached(); await held; return ORIGIN_GIT; } });
    const answer = client.pull({ cwd: wsB.cwd, hubSessionId: hubId }, 4);
    await atGit;
    const asked = client.wire.log.length;
    if (how === "cancelled") expect(client.cancel(4)).toBe(true);
    else client.close();
    letGo();
    expect(await answer).toEqual({ refused: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
    expect(localIds(wsB)).toEqual([]);
    expect(client.wire.log).toHaveLength(asked);
  });

  test("a restore whose deadline passes after its last Hub answer is still written: the deadline bounds the talk with the Hub only", async () => {
    const wsA = space();
    const wsB = space();
    const { hubId } = await publish(wsA, "deadline-after-download");
    await shareWithProject(hubId);
    const limit = deadline();
    const client = asGuest(wsB, { ...limit.host, collectGitState: async () => { limit.pass(); return ORIGIN_GIT; } });
    const answer = (await client.pull({ cwd: wsB.cwd, hubSessionId: hubId })) as { sessionId: string };
    expect(localIds(wsB)).toEqual([answer.sessionId]);
  });
});
