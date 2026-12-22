// The desktop session's Hub share names the session's stored copy (hub-session-sync phase 6b): the
// in-process agent server shares a session it holds, the real sync client uploads that same session
// from its directory, and the Hub then hands the stored id to the reader allowed to see it. One Hub
// application in this process on a loopback port; everything about the Hub is read through the routes
// the web application calls, with a signed-in person's cookie.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { syncedSessionArchivePath, type SessionLine } from "../hub/session-sync/contract";
import { createSyncHarness, type SyncHarness } from "../hub/session-sync/hub-harness.test-support";
import { cookieCall, onlineMachine, type Web } from "../hub/session-sync/library-harness.test-support";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import type { LiveShellSummary } from "../remote-control/live-shell";
import { sessionDir } from "../session/paths";
import { ensureInstallationId, readSessionSyncState } from "../session/sync/state";
import { uploadSession } from "../session/sync/uploader";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { KERYX_HUB_SHARE_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, shellHarness, textRound, updateOf, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const WAIT_MS = 10_000;
const POLL_MS = 20;
/** The checkout id the online machine's inventory publishes. */
const CHECKOUT_ID = "checkout";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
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

const stateIs = (wanted: string) => (frame: Frame): boolean =>
  isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === wanted;

async function command(h: ShellHarness, sessionId: string, args: string): Promise<Frame> {
  const id = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "remote-control", args });
  return h.waitFor((frame) => frame.id === id && frame.method === undefined);
}

test("a shared desktop session is named by its stored copy once the session is uploaded, to the reader allowed to see it", async () => {
  const hub: SyncHarness = createSyncHarness({
    prefix: "hub-acp-share-stored-copy-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
  });
  closers.push(() => { hub.close(); });
  const owner = await hub.signIn();
  const member = await hub.signIn({ sub: "person-b", email: "member@example.com" });
  const ownerWeb: Web = cookieCall(hub, owner);
  const memberWeb: Web = cookieCall(hub, member);
  const project = await ownerWeb("/hub/v1/projects", "POST", { name: "Desktop share with sync" });
  expect(project.status).toBeLessThan(300);
  const projectId = ((await project.json()) as { id: string }).id;
  const ownerToken = (await hub.createValue(owner, { name: "owner laptop" })).value;
  const machine = await onlineMachine(hub, ownerWeb, projectId);
  closers.push(() => { machine.close(); });

  const configRoot = mkdtempSync(path.join(tmpdir(), "keryx-acp-share-stored-copy-"));
  closers.push(() => { rmSync(configRoot, { recursive: true, force: true }); });
  const configDir = path.join(configRoot, "config");
  mkdirSync(configDir, { mode: 0o700 });
  const h = shellHarness({ rounds: [textRound("the answer")], storedMode: "ask", serverOptions: { shellConfigDir: configDir, hubSharePollMsTestOnly: POLL_MS } });
  closers.push(() => h.end());
  expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
  saveEnrollment(configDir, { hubUrl: machine.origin, machineId: machine.machineId, secret: machine.secret });
  allowCheckout(configDir, { projectId, checkoutId: CHECKOUT_ID, cwd: h.projectDir, profileId: "native" });

  await h.initialize();
  const { sessionId } = await h.newSession();
  const promptId = h.prompt(sessionId, "the question");
  expect((await h.waitFor((frame) => frame.id === promptId && frame.method === undefined)).result).toEqual({ stopReason: "end_turn" });

  const live = async (web: Web): Promise<LiveShellSummary[]> => {
    const response = await web(`/hub/v2/projects/${projectId}/live-shells`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { shells: LiveShellSummary[] }).shells;
  };

  // Shared first, with nothing stored: the live shell names no stored session.
  await command(h, sessionId, "hub on");
  await h.waitFor(stateIs("shared"));
  const before = await eventually("the shared desktop session on the live list", () => live(ownerWeb), (shells) => shells.length === 1);
  expect(before.some((shell) => Object.hasOwn(shell, "syncedSessionId"))).toBe(false);

  // The real sync client uploads the session the agent server holds, from that session's own directory.
  const dataDir = path.join(h.projectDir, "data");
  const dir = sessionDir(h.projectDir, sessionId, dataDir);
  const outcome = await uploadSession({
    sessionDir: dir, dataDir,
    binding: { url: machine.origin, projectId },
    token: () => ownerToken,
    installationId: ensureInstallationId(dataDir),
    machineLabel: "owner laptop",
  });
  expect(outcome).toMatchObject({ kind: "synced" });
  const hubSessionId = readSessionSyncState(dir)?.hubSessionId;
  expect(hubSessionId).toBeDefined();

  // The share reads the session's directory on its next polls: the owner now sees which stored session it is.
  const named = await eventually("the stored copy on the owner's live list", () => live(ownerWeb),
    (shells) => shells.some((shell) => shell.syncedSessionId !== undefined));
  expect(named.map((shell) => shell.syncedSessionId)).toEqual([hubSessionId]);
  expect(named.map((shell) => shell.id)).toEqual(before.map((shell) => shell.id));
  // The upload is private by default: another member sees the live shell without the pointer.
  const forMember = await live(memberWeb);
  expect(forMember.map((shell) => shell.id)).toEqual(before.map((shell) => shell.id));
  expect(forMember.some((shell) => Object.hasOwn(shell, "syncedSessionId"))).toBe(false);

  await command(h, sessionId, "hub off");
  await h.waitFor(stateIs("off"));
  await eventually("an empty live list", () => live(ownerWeb), (shells) => shells.length === 0);

  // After the share the turn is still in the library for its owner, and not there for the member.
  // Proven defined above.
  const archivePath = syncedSessionArchivePath(projectId, hubSessionId!);
  const archive = await ownerWeb(archivePath);
  expect(archive.status).toBe(200);
  const contents = ((await archive.json()) as { lines: { line: SessionLine }[] }).lines.map((entry) => entry.line.content);
  expect(contents).toContain("the question");
  expect(contents).toContain("the answer");
  expect((await memberWeb(archivePath)).status).toBe(404);
}, TIMEOUT_MS);
