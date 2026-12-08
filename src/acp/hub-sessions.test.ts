// `_keryx/hub_sessions` and `_keryx/hub_session_pull` against the real Hub application in this process, with two
// people on it (flow 534, AC10). Sessions are written by the real store and sent by the real uploader; faults are
// put around the transport only, and no Hub answer is invented. The handlers are the ones the agent server puts
// into its dispatch table; that the table holds them is proven in shell-profile.test.ts.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { origin } from "../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { listSessions, resolveProjectRoot, sessionDir } from "../session";
import type { CheckoutGitState } from "../session/sync/git-state";
import { shareHubSession } from "../session/sync/hub-library";
import type { SessionSyncBinding } from "../session/sync/sender";
import {
  FIXTURE_TOKEN_ENV,
  addGuest,
  hubLines,
  syncWire,
  syncWorld,
  turns,
  workspace,
  type SyncGuest,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "../session/sync/sender.test-support";
import { ensureInstallationId } from "../session/sync/state";
import { serializeSessionForUpload } from "../session/sync/upload-serializer";
import { uploadSession } from "../session/sync/uploader";
import { createHubSessionsHandlers, HUB_SESSION_ID_MAX_LENGTH, type AcpHubSessionsHost } from "./hub-sessions";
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
  list(params: unknown): Promise<unknown>;
  pull(params: unknown): Promise<unknown>;
}

/** The two requests as the server serves them for `ws`, whose checkout is connected to the project. */
function caller(ws: Workspace, env: Record<string, string | undefined>, overrides: Partial<AcpHubSessionsHost> = {}): Caller {
  const wire = syncWire(w.h);
  const bound = resolveProjectRoot(ws.cwd);
  const { requests } = createHubSessionsHandlers({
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
  const call = (method: string) => async (params: unknown): Promise<unknown> => {
    try {
      const handler = requests[method];
      if (handler === undefined) throw new Error(`no handler for ${method}`);
      const answer = await handler(params);
      answered.push(JSON.stringify(answer));
      return answer;
    } catch (error) {
      answered.push(error instanceof AcpError ? JSON.stringify({ message: error.message, data: error.data }) : String(error));
      throw error;
    }
  };
  return { wire, list: call(LIST), pull: call(PULL) };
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
    expect(again.archive.prefixDigest).toBe(copy.session.prefixDigest);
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

    const asked = await asGuest(wsB, elsewhere).pull({ cwd: wsB.cwd, hubSessionId: hubId });
    expect(asked).toEqual({ confirm: { recorded: REPO, current: OTHER_REPO } });
    expect(localIds(wsB)).toEqual([]);
    // `false` is not a confirmation either.
    expect(await asGuest(wsB, elsewhere).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch: false })).toEqual(asked);
    expect(localIds(wsB)).toEqual([]);

    const confirmed = (await asGuest(wsB, elsewhere).pull({ cwd: wsB.cwd, hubSessionId: hubId, confirmRepositoryMismatch: true })) as { sessionId: string };
    expect(localIds(wsB)).toEqual([confirmed.sessionId]);
    const summary = listSessions(wsB.cwd, wsB.dataDir)[0];
    expect(summary?.restoredFrom?.repositoryMismatch).toEqual({ recorded: REPO, current: OTHER_REPO, confirmedAt: NOW });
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
    ];
    for (const params of bad) {
      const error = await invalidParamsOf(client.pull(params));
      expect(error.message).toContain(PULL);
    }
    expect(client.wire.log).toEqual([]);
    expect(localIds(ws)).toEqual([]);
  });
});
