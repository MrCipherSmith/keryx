// A session that is synced and shared live, with the real clients on both sides (hub-session-sync
// phase 6b, package AC-32): the sync uploader stores the session on a Hub, the live share of the same
// session names that stored copy, and after the share ends the transcript is read in the library.
//
// One Hub application in this process answers on a loopback port. Nothing here builds a sync request or
// a live-shell update by hand: the uploader makes the Hub mint the stored id and writes the sync state,
// and the share reads that state through `storedCopyOf`, the reader the shells wire in. The web reader
// is the Hub's own routes called with a signed-in person's cookie.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { syncedSessionArchivePath, syncedSessionPath, syncedSessionsPath, type SessionLine, type SyncedSession } from "../../hub/session-sync/contract";
import { createSyncHarness, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import { cookieCall, onlineMachine, type Web } from "../../hub/session-sync/library-harness.test-support";
import { allowCheckout, saveEnrollment } from "../../lib/hub-machine/config";
import { LiveShellShare, type LiveShellShareState } from "../../lib/hub-machine/live-shell-share";
import type { LiveShellDetail, LiveShellSummary } from "../../remote-control/live-shell";
import { canonicalLine } from "./canonical";
import { ISOLATED_GIT_OPTIONS, isolatedGitEnvironment } from "./fixture.test-support";
import { turns, workspace, type Workspace } from "./sender.test-support";
import { ensureInstallationId, readSessionSyncState } from "./state";
import { storedCopyOf } from "./stored-copy";
import { serializeSessionForUpload } from "./upload-serializer";
import { uploadSession } from "./uploader";

const TIMEOUT_MS = 30_000;
const WAIT_MS = 10_000;
const POLL_MS = 20;
/** The checkout id the online machine's inventory publishes. */
const CHECKOUT_ID = "checkout";

type Machine = Awaited<ReturnType<typeof onlineMachine>>;

let h: SyncHarness;
let machine: Machine;
let local: Workspace;
let configRoot: string;
let projectId: string;
let ownerToken: string;
let ownerWeb: Web;
let memberWeb: Web;

beforeAll(async () => {
  h = createSyncHarness({
    prefix: "hub-live-share-sync-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
  });
  const owner = await h.signIn();
  const member = await h.signIn({ sub: "person-b", email: "member@example.com" });
  ownerWeb = cookieCall(h, owner);
  memberWeb = cookieCall(h, member);
  const project = await ownerWeb("/hub/v1/projects", "POST", { name: "Live share with sync" });
  expect(project.status).toBeLessThan(300);
  projectId = ((await project.json()) as { id: string }).id;
  ownerToken = (await h.createValue(owner, { name: "owner laptop" })).value;
  machine = await onlineMachine(h, ownerWeb, projectId);
  local = workspace("keryx-live-share-sync-");
  configRoot = mkdtempSync(path.join(tmpdir(), "keryx-live-share-sync-config-"));
});
afterAll(() => {
  h?.close();
  local?.cleanup();
  if (configRoot !== undefined) rmSync(configRoot, { recursive: true, force: true });
});

/** Reads the Hub until `done` holds; the wait is bounded and fails with the last value read. */
async function eventually<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}; last read: ${JSON.stringify(value)}`);
    await Bun.sleep(POLL_MS);
  }
}

async function liveShells(web: Web): Promise<LiveShellSummary[]> {
  const response = await web(`/hub/v2/projects/${projectId}/live-shells`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { shells: LiveShellSummary[] }).shells;
}

type Answer<T> = { status: number; body: T & { error?: { code: string } } };
async function read<T>(web: Web, route: string): Promise<Answer<T>> {
  const response = await web(route);
  return { status: response.status, body: (await response.json()) as Answer<T>["body"] };
}

test("AC-32 joined: a session the sync client uploaded and the live share shared is named on the live shell and stays readable in the library after the share ends", async () => {
  // The session, written by the real store, and its upload by the real sync client over HTTP.
  const session = local.session({ title: "Shared and synced" });
  const history = turns(4, "joined");
  session.write(history);
  const outcome = await uploadSession({
    sessionDir: session.dir, dataDir: local.dataDir,
    binding: { url: machine.origin, projectId },
    token: () => ownerToken,
    installationId: ensureInstallationId(local.dataDir),
    machineLabel: "owner laptop",
  });
  expect(outcome).toMatchObject({ kind: "synced", linesSent: history.length });
  const state = readSessionSyncState(session.dir);
  expect(state).toBeDefined();
  // Proven by the expectation above.
  const hubSessionId = state!.hubSessionId;
  expect(outcome).toMatchObject({ hubSessionId });
  expect(storedCopyOf(session.dir)).toEqual({ hubUrl: machine.origin, hubProjectId: projectId, hubSessionId });

  // The same checkout, enrolled as the machine the Hub knows, shares the session live.
  const configDir = path.join(configRoot, "config");
  mkdirSync(configDir, { mode: 0o700 });
  // Neither the machine's nor the user's git configuration is read: a template directory there would put its hooks into the fixture.
  expect(Bun.spawnSync(["git", ...ISOLATED_GIT_OPTIONS, "-C", local.cwd, "init", "-q"], { env: isolatedGitEnvironment() }).exitCode).toBe(0);
  saveEnrollment(configDir, { hubUrl: machine.origin, machineId: machine.machineId, secret: machine.secret });
  allowCheckout(configDir, { projectId, checkoutId: CHECKOUT_ID, cwd: local.cwd, profileId: "native" });
  const states: LiveShellShareState[] = [];
  const share = LiveShellShare.open(local.cwd, {
    sessionId: () => session.id,
    history: () => history,
    isBusy: () => false,
    turnId: () => undefined,
    submit: () => false,
    stop: () => false,
    notice: () => {},
    storedCopy: () => storedCopyOf(session.dir),
    onState: (next) => { states.push(next); },
  }, { configDir, pollMs: POLL_MS });
  try {
    share.start();

    // The owner of the stored session sees which stored session the live shell is.
    const named = await eventually("the stored copy on the owner's live list", () => liveShells(ownerWeb),
      (shells) => shells.length === 1 && shells[0]?.syncedSessionId !== undefined);
    expect(named.map((shell) => shell.syncedSessionId)).toEqual([hubSessionId]);
    // Proven by the length the wait required.
    const shellId = named[0]!.id;
    const detail = await read<LiveShellDetail>(ownerWeb, `/hub/v2/projects/${projectId}/live-shells/${shellId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.shell.syncedSessionId).toBe(hubSessionId);
    expect(detail.body.messages.map((message) => message.text)).toEqual(history.map((message) => message.content));

    // Another member sees the live shell but not the pointer: the upload is private by default.
    const forMember = await liveShells(memberWeb);
    expect(forMember.map((shell) => shell.id)).toEqual([shellId]);
    expect(forMember.some((shell) => Object.hasOwn(shell, "syncedSessionId"))).toBe(false);

    // The share ends while its machine is still online: the shell leaves the live list because it ended.
    await share.close();
    expect(states).toEqual(["shared", "off"]);
    expect(await liveShells(ownerWeb)).toEqual([]);
  } finally {
    await share.close();
    // The machine goes offline here, while the Hub is still open to record it.
    machine.close();
  }

  // The share is over. The owner reads the whole transcript in the library, line for line what is on disk.
  const listed = await read<{ sessions: SyncedSession[] }>(ownerWeb, syncedSessionsPath(projectId));
  expect(listed.body.sessions.map((entry) => entry.id)).toContain(hubSessionId);
  const stored = await read<{ session: SyncedSession }>(ownerWeb, syncedSessionPath(projectId, hubSessionId));
  expect(stored.status).toBe(200);
  expect(stored.body.session).toMatchObject({ id: hubSessionId, visibility: "private", uploadComplete: true });
  const archive = await read<{ lines: { seq: number; line: SessionLine }[] }>(ownerWeb, syncedSessionArchivePath(projectId, hubSessionId));
  expect(archive.status).toBe(200);
  expect(archive.body.lines.map((entry) => canonicalLine(entry.line))).toEqual(serializeSessionForUpload(session.dir).archive.canonical);
  expect(archive.body.lines).toHaveLength(history.length);

  // The member is refused as for an identifier that does not exist.
  const memberListed = await read<{ sessions: SyncedSession[] }>(memberWeb, syncedSessionsPath(projectId));
  expect(memberListed.body.sessions.map((entry) => entry.id)).not.toContain(hubSessionId);
  for (const route of [syncedSessionPath(projectId, hubSessionId), syncedSessionArchivePath(projectId, hubSessionId)]) {
    const refused = await read<Record<string, never>>(memberWeb, route);
    expect({ route, status: refused.status, code: refused.body.error?.code }).toEqual({ route, status: 404, code: "not-found" });
  }
}, TIMEOUT_MS);
