// `keryx sessions list --hub | pull | share | forget` against the real Hub application in this process,
// with two people on it. Faults are put around the transport only; the binding is a fixed one for the
// test's checkout. Every command is called through its exported function and, once each, through
// `sessionsCommand`, so the dispatch in sessions.ts is proven to reach the module.
//
// Isolation: every test has its own data directory and checkouts under a temp root; the tests that go
// through `sessionsCommand` point `KERYX_DATA_DIR` at such a directory.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { origin } from "../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { createSession, listSessions, sessionDir, shortSessionId } from "../session";
import type { CheckoutGitState } from "../session/sync/git-state";
import type { SessionRecordedModel } from "../session/store";
import { modelUnavailableLine } from "../session/sync/restore";
import { enqueueOutboxEntry, readOutboxEntry } from "../session/sync/outbox";
import type { SessionSyncBinding } from "../session/sync/sender";
import {
  FIXTURE_TOKEN_ENV,
  addGuest,
  hubLines,
  patchSummary,
  syncWire,
  syncWorld,
  turns,
  workspace,
  type LocalSession,
  type SyncGuest,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "../session/sync/sender.test-support";
import { ensureInstallationId, readSessionSyncState } from "../session/sync/state";
import { serializeSessionForUpload } from "../session/sync/upload-serializer";
import { uploadSession, type UploadSessionInput } from "../session/sync/uploader";
import { prefixDigest } from "../session/sync/canonical";
import { sessionsCommand } from "./sessions";
import {
  sessionsForgetCommand,
  sessionsListHubCommand,
  sessionsPullCommand,
  sessionsShareCommand,
  type SessionsHubDeps,
} from "./sessions-hub";
import { sessionsSyncCommand } from "./sessions-sync";

type Command = (args: string[], deps: SessionsHubDeps) => Promise<number>;
type Run = { code: number; out: string[]; err: string[]; text: string; errText: string; wire: Wire };
type Published = { local: LocalSession; hubId: string };

const NOW = "2026-12-08T12:00:00.000Z";
const REPO = "git.example.test/team/repo";
const OTHER_REPO = "git.example.test/other/thing";
const ORIGIN_GIT: CheckoutGitState = { remote: REPO, branch: "trunk", head: "a".repeat(40), dirty: true };

let w: SyncWorld;
let guest: SyncGuest;
const workspaces: Workspace[] = [];
/** Everything any run printed, with the secrets that must not be in it. */
const printed: string[] = [];
const secrets = new Set<string>();

function space(): Workspace {
  const ws = workspace("keryx-sessions-hub-");
  workspaces.push(ws);
  return ws;
}

/** The checkouts of these tests are all bound to the Hub project of `world`, unless `elsewhere` binds one to another. */
function resolver(world: SyncWorld, bound: readonly string[], elsewhere: readonly string[] = []) {
  return async (projectPath: string): Promise<SessionSyncBinding | undefined> => {
    if (bound.includes(projectPath)) return world.binding("manual");
    if (elsewhere.includes(projectPath)) return { ...world.binding("manual"), projectId: "another-project-id" };
    return undefined;
  };
}

/** Runs `command` in `ws.cwd`, the checkout bound to the Hub, as the person whose token is in `env`. */
async function run(
  command: Command,
  ws: Workspace,
  env: Record<string, string | undefined>,
  args: string[],
  overrides: SessionsHubDeps = {},
  world: SyncWorld = w,
): Promise<Run> {
  const wire = syncWire(world.h);
  const out: string[] = [];
  const err: string[] = [];
  secrets.add(world.token.value);
  secrets.add(world.h.config.operatorToken);
  secrets.add(guest.token.value);
  const code = await command(args, {
    cwd: ws.cwd,
    dataDir: ws.dataDir,
    env,
    fetch: wire.fetch,
    now: () => new Date(NOW),
    // The same repository the sessions were recorded in, so a pull asks nothing unless a test says otherwise.
    collectGitState: async () => ({ ...ORIGIN_GIT, dirty: false }),
    resolveBinding: resolver(world, [ws.cwd]),
    isTerminal: false,
    write: (line) => { out.push(line); },
    writeError: (line) => { err.push(line); },
    ...overrides,
  });
  printed.push(...out, ...err);
  return { code, out, err, text: out.join("\n"), errText: err.join("\n"), wire };
}

const asOwner = (command: Command, ws: Workspace, args: string[], overrides?: SessionsHubDeps): Promise<Run> => run(command, ws, w.env(), args, overrides);
const asGuest = (command: Command, ws: Workspace, args: string[], overrides?: SessionsHubDeps): Promise<Run> => run(command, ws, guest.env(), args, overrides);

/** A session of the owner, written by the real store and sent by the real sync command: private on the Hub, as every upload is. */
async function publish(ws: Workspace, title: string, git: CheckoutGitState | undefined = ORIGIN_GIT, machineLabel = "owner-laptop"): Promise<Published> {
  const local = ws.session({ title });
  local.write(turns(4));
  patchSummary(local.dir, { runMode: "interactive" });
  const code = await sessionsSyncCommand([local.id], {
    cwd: ws.cwd, dataDir: ws.dataDir, env: w.env(), fetch: syncWire(w.h).fetch, now: () => new Date(w.h.now()), random: () => 0,
    collectGitState: async () => git, machineLabel, resolveBinding: resolver(w, [ws.cwd]), write: () => undefined, writeError: () => undefined,
  });
  expect(code).toBe(0);
  return { local, hubId: readSessionSyncState(local.dir)!.hubSessionId };
}

type ListJson = { schemaVersion: number; project: string; hub: { url: string; projectId: string }; sessions: Record<string, unknown>[]; truncated: boolean };
const listJson = (result: Run): ListJson => JSON.parse(result.text) as ListJson;
const hubIdsOf = (result: Run): string[] => listJson(result).sessions.map((row) => row.id as string);

/** Every file under `root`, by its path relative to it, with its bytes. */
function filesUnder(root: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name);
      files.set(path.relative(root, file), readFileSync(file).toString("latin1"));
    }
  }
  return files;
}

/** The files that differ between two snapshots: changed, added or removed. */
function changedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort();
}

/** The local sessions a checkout holds, with their directories. */
const localSessionsOf = (ws: Workspace, cwd: string = ws.cwd) => listSessions(cwd, ws.dataDir).map((summary) => ({ summary, dir: sessionDir(cwd, summary.id, ws.dataDir) }));

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("sessions-hub-");
  guest = await addGuest(w);
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});
afterEach(() => {
  // No token value in anything a command printed, on either stream, in either format, nor in a sync file.
  const all = printed.splice(0).join("\n");
  for (const secret of secrets) expect(all).not.toContain(secret);
  for (const ws of workspaces.splice(0)) {
    for (const secret of secrets) expect(ws.syncFilesText()).not.toContain(secret);
    ws.cleanup();
  }
});

describe("two people on one project (AC5)", () => {
  test("a private session is invisible and unreadable to the second person; shared with the project it is listed and restored; private again it is gone", async () => {
    const wsA = space();
    const wsB = space();
    const { local, hubId } = await publish(wsA, "alpha-secret-title");

    // Private: absent from the second person's list, the pull is refused, and the words do not say whether it exists.
    const hidden = await asGuest(sessionsListHubCommand, wsB, ["--hub", "--json"]);
    expect(hidden.code).toBe(0);
    expect(hubIdsOf(hidden)).not.toContain(hubId);
    expect(hidden.text).not.toContain("alpha-secret-title");
    const refused = await asGuest(sessionsPullCommand, wsB, [hubId]);
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual([]);
    expect(refused.err).toHaveLength(1);
    expect(refused.errText).toContain("not found or not shared with you");
    expect(refused.errText).not.toContain("alpha-secret-title");
    const nonexistent = await asGuest(sessionsPullCommand, wsB, [randomUUID()]);
    expect(nonexistent.err).toEqual(refused.err);
    expect(localSessionsOf(wsB)).toEqual([]);
    // The owner sees it, private.
    const ownerView = listJson(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]));
    expect(ownerView.sessions.find((row) => row.id === hubId)).toMatchObject({ title: "alpha-secret-title", visibility: "private", fromThisInstallation: true });

    // The second person cannot change what they cannot see.
    const guestShare = await asGuest(sessionsShareCommand, wsB, [hubId, "--project"]);
    expect(guestShare.code).toBe(1);
    expect(guestShare.errText).toContain("not found or not shared with you");

    // The owner shares it, by the local session's own identifier.
    const shared = await asOwner(sessionsShareCommand, wsA, [local.id.slice(0, 8), "--project"]);
    expect(shared.code).toBe(0);
    expect(shared.text).toContain(hubId);
    expect(shared.text).toContain("shared with the project");
    expect(shared.text).toContain("everyone with access to this project");
    expect(shared.text).toContain("agents and shared tokens included");

    // Listed for the second person, who restores it as a new local session of their own.
    const seen = listJson(await asGuest(sessionsListHubCommand, wsB, ["--hub", "--json"]));
    const row = seen.sessions.find((entry) => entry.id === hubId);
    expect(row).toMatchObject({ title: "alpha-secret-title", visibility: "project", machineLabel: "owner-laptop", fromThisInstallation: false, ownerId: w.person.principalId });
    expect(row).toMatchObject({ ownerLabel: expect.stringMatching(/\S/) });
    const pulled = await asGuest(sessionsPullCommand, wsB, [hubId]);
    expect(pulled.code).toBe(0);
    const [restored] = localSessionsOf(wsB);
    expect(localSessionsOf(wsB)).toHaveLength(1);
    expect(restored!.summary.id).not.toBe(local.id);
    expect(pulled.text).toContain(restored!.summary.id);
    expect(pulled.text).toContain("alpha-secret-title");
    // The restored session's context and archive equal the Hub's by digest.
    const copy = await hubLines(w, hubId);
    const again = serializeSessionForUpload(restored!.dir);
    expect(again.context.digest).toBe(copy.session.contextDigest);
    expect(prefixDigest(again.archive.canonical)).toBe(copy.session.prefixDigest);

    // Only the owner decides: the second person's attempt is refused as not the owner, and nothing changed.
    const notOwner = await asGuest(sessionsShareCommand, wsB, [hubId, "--private"]);
    expect(notOwner.code).toBe(1);
    expect(notOwner.errText).toContain("Only the owner");
    expect(hubIdsOf(await asGuest(sessionsListHubCommand, wsB, ["--hub", "--json"]))).toContain(hubId);

    // Private again: gone for the second person, and the pull is refused as before.
    const hiddenAgain = await asOwner(sessionsShareCommand, wsA, [hubId, "--private"]);
    expect(hiddenAgain.code).toBe(0);
    expect(hiddenAgain.text).toContain("private");
    expect(hubIdsOf(await asGuest(sessionsListHubCommand, wsB, ["--hub", "--json"]))).not.toContain(hubId);
    const refusedAgain = await asGuest(sessionsPullCommand, wsB, [hubId]);
    expect(refusedAgain.code).toBe(1);
    expect(refusedAgain.errText).toContain("not found or not shared with you");
    expect(localSessionsOf(wsB)).toHaveLength(1);
  });

  test("share takes exactly one of --project and --private, and an id; --json prints the new visibility", async () => {
    const wsA = space();
    const { hubId } = await publish(wsA, "visibility-json");
    const usage = "Usage: keryx sessions share <id> --project | --private [--json]";
    for (const args of [[], [hubId], ["--project"], [hubId, "--project", "--private"], [hubId, "extra", "--project"]]) {
      const result = await asOwner(sessionsShareCommand, wsA, args);
      expect(result.code).toBe(1);
      expect(result.err).toEqual([usage]);
      expect(result.out).toEqual([]);
      expect(result.wire.log).toEqual([]);
    }
    await expect(asOwner(sessionsShareCommand, wsA, [hubId, "--project", "--force"])).rejects.toThrow(/--force/);
    const json = await asOwner(sessionsShareCommand, wsA, [hubId, "--project", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.text)).toEqual({ schemaVersion: 1, hubSessionId: hubId, title: "visibility-json", visibility: "project" });
    expect(Object.keys(JSON.parse(json.text) as object)).toEqual(["schemaVersion", "hubSessionId", "title", "visibility"]);
  });
});

describe("pull: the target checkout and the repository (AC4, command half)", () => {
  /** A session of the owner recorded in `REPO`, shared with the project. */
  async function sharedFromRepo(title: string): Promise<string> {
    const { hubId } = await publish(space(), title);
    expect((await asOwner(sessionsShareCommand, space(), [hubId, "--project"])).code).toBe(0);
    return hubId;
  }

  test("--into a checkout connected to another Hub project, or not connected, or not there: refused, nothing downloaded, nothing created", async () => {
    const hubId = await sharedFromRepo("into-refusals");
    const wsB = space();
    const elsewhere = wsB.checkout("other-project");
    const unbound = wsB.checkout("unbound");
    const overrides = { resolveBinding: resolver(w, [wsB.cwd], [elsewhere]) };

    const other = await asGuest(sessionsPullCommand, wsB, [hubId, "--into", elsewhere], overrides);
    expect(other.code).toBe(1);
    expect(other.err).toHaveLength(1);
    expect(other.errText).toContain("another Hub project");
    expect(other.wire.log).toEqual([]);

    const notConnected = await asGuest(sessionsPullCommand, wsB, [hubId, `--into=${unbound}`], overrides);
    expect(notConnected.code).toBe(1);
    expect(notConnected.errText).toContain("not connected");
    expect(notConnected.wire.log).toEqual([]);

    const missing = await asGuest(sessionsPullCommand, wsB, [hubId, "--into", path.join(wsB.root, "no-such-directory")], overrides);
    expect(missing.code).toBe(1);
    expect(missing.errText).toContain("no-such-directory");
    expect(missing.wire.log).toEqual([]);

    const noValue = await asGuest(sessionsPullCommand, wsB, [hubId, "--into"], overrides);
    expect(noValue.code).toBe(1);
    expect(noValue.err).toEqual(["Usage: keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]"]);

    for (const checkout of [wsB.cwd, elsewhere, unbound]) expect(localSessionsOf(wsB, checkout)).toEqual([]);
  });

  test("--into another checkout of the same project creates the session there, and the hint says where to continue it", async () => {
    const hubId = await sharedFromRepo("into-success");
    const wsB = space();
    const second = wsB.checkout("second-checkout");
    const result = await asGuest(sessionsPullCommand, wsB, [hubId, "--into", second], { resolveBinding: resolver(w, [wsB.cwd, second]) });
    expect(result.code).toBe(0);
    expect(localSessionsOf(wsB)).toEqual([]);
    const [created] = localSessionsOf(wsB, second);
    expect(created!.summary.projectPath).toBe(second);
    expect(result.text).toContain(`keryx shell -r ${created!.summary.id.replace(/-/g, "").slice(-8)}`);
    expect(result.text).toContain(second);
  });

  test("a recorded repository that differs, with no terminal and no --yes: refused saying --yes confirms it, nothing created; with --yes restored and the confirmation recorded", async () => {
    const hubId = await sharedFromRepo("mismatch-yes");
    const wsB = space();
    const here = { collectGitState: async (): Promise<CheckoutGitState> => ({ remote: OTHER_REPO, branch: "main", head: "c".repeat(40), dirty: false }) };

    const refused = await asGuest(sessionsPullCommand, wsB, [hubId], here);
    expect(refused.code).toBe(1);
    expect(refused.err).toHaveLength(1);
    expect(refused.errText).toContain(REPO);
    expect(refused.errText).toContain(OTHER_REPO);
    expect(refused.errText).toContain("--yes");
    expect(localSessionsOf(wsB)).toEqual([]);

    const confirmed = await asGuest(sessionsPullCommand, wsB, [hubId, "--yes"], here);
    expect(confirmed.code).toBe(0);
    const [created] = localSessionsOf(wsB);
    expect(created!.summary.restoredFrom?.repositoryMismatch).toEqual({ recorded: REPO, current: OTHER_REPO, confirmedAt: NOW });
    // The person sees the comparison: both repositories, both branches, both commits, both uncommitted states.
    for (const word of [REPO, OTHER_REPO, "trunk", "main", "aaaaaaa", "ccccccc"]) expect(confirmed.text).toContain(word);
    expect(confirmed.text).toMatch(/uncommitted changes:\s+yes\s+->\s+no/);
  });

  test("on a terminal the question names both repositories; declining creates nothing, accepting restores", async () => {
    const hubId = await sharedFromRepo("mismatch-terminal");
    const wsB = space();
    const questions: string[] = [];
    const answers = [false, true];
    const overrides: SessionsHubDeps = {
      isTerminal: true,
      collectGitState: async () => ({ remote: OTHER_REPO, branch: "main", head: "c".repeat(40), dirty: false }),
      confirm: async (question) => {
        questions.push(question);
        return answers.shift() ?? false;
      },
    };

    const declined = await asGuest(sessionsPullCommand, wsB, [hubId], overrides);
    expect(declined.code).toBe(1);
    expect(declined.errText).toContain("Not restored");
    expect(localSessionsOf(wsB)).toEqual([]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(REPO);
    expect(questions[0]).toContain(OTHER_REPO);

    const accepted = await asGuest(sessionsPullCommand, wsB, [hubId], overrides);
    expect(accepted.code).toBe(0);
    expect(questions).toHaveLength(2);
    expect(localSessionsOf(wsB)[0]!.summary.restoredFrom?.repositoryMismatch).toMatchObject({ recorded: REPO, current: OTHER_REPO, confirmedAt: NOW });

    // The same repository asks nothing, with or without a terminal.
    const same = await asGuest(sessionsPullCommand, wsB, [hubId], { ...overrides, collectGitState: async () => ({ ...ORIGIN_GIT, branch: "feature", dirty: false }) });
    expect(same.code).toBe(0);
    expect(questions).toHaveLength(2);
    expect(same.text).toContain("feature");
  });
});

describe("pull: what is printed", () => {
  test("the new local session id, title, line counts, withheld outputs, comparison and the way to continue; --json says the same", async () => {
    const { hubId } = await publish(space(), "pull-output");
    await asOwner(sessionsShareCommand, space(), [hubId, "--project"]);
    const wsB = space();
    const result = await asGuest(sessionsPullCommand, wsB, [hubId], { collectGitState: async () => ({ ...ORIGIN_GIT, branch: "feature" }) });
    expect(result.code).toBe(0);
    expect(result.err).toEqual([]);
    const [created] = localSessionsOf(wsB);
    const id = created!.summary.id;
    const short = id.replace(/-/g, "").slice(-8);
    expect(result.text).toContain(id);
    expect(result.text).toContain("pull-output");
    expect(result.text).toMatch(/4 context lines/);
    expect(result.text).toMatch(/4 archive lines/);
    expect(result.text).toMatch(/0 tool outputs withheld/);
    expect(result.text).toContain("no slate and no rewind data");
    expect(result.text).toContain(`keryx shell -r ${short}`);
    // The id the hint names is one the shell resumes: a short id the store finds in this checkout.
    expect(localSessionsOf(wsB).filter((entry) => entry.summary.id.replace(/-/g, "").endsWith(short))).toHaveLength(1);

    const second = space();
    const asJson = await asGuest(sessionsPullCommand, second, [hubId, "--json"]);
    expect(asJson.code).toBe(0);
    const payload = JSON.parse(asJson.text) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual([
      "schemaVersion", "hubSessionId", "sessionId", "shortId", "title", "project", "contextLines", "archiveLines", "withheldOutputs",
      "repositoryMismatchConfirmed", "comparison", "resume",
    ]);
    const [other] = localSessionsOf(second);
    expect(payload).toMatchObject({
      schemaVersion: 1, hubSessionId: hubId, sessionId: other!.summary.id, title: "pull-output", project: second.cwd,
      contextLines: 4, archiveLines: 4, withheldOutputs: 0, repositoryMismatchConfirmed: false,
    });
    expect(payload.comparison).toEqual({
      repository: { recorded: REPO, current: REPO }, branch: { recorded: "trunk", current: "trunk" }, commit: { recorded: "a".repeat(40), current: "a".repeat(40) },
      uncommittedChanges: { recorded: true, current: false }, repositoryDiffers: false,
    });
    expect(payload.resume).toBe(`keryx shell -r ${other!.summary.id.replace(/-/g, "").slice(-8)}`);
  });

  test("a session recorded with a model this machine cannot run: the check is asked, the session has no model, and one line (and --json) names the pair", async () => {
    const { hubId } = await publish(space(), "pull-model");
    await asOwner(sessionsShareCommand, space(), [hubId, "--project"]);
    const asked: SessionRecordedModel[] = [];
    const isModelConfigured = (recorded: SessionRecordedModel): boolean => { asked.push(recorded); return false; };

    const wsB = space();
    const result = await asGuest(sessionsPullCommand, wsB, [hubId], { isModelConfigured });
    expect(result.code).toBe(0);
    expect(asked).toHaveLength(1);
    expect(result.text).toContain(modelUnavailableLine(asked[0]!));
    expect(localSessionsOf(wsB)[0]!.summary.model).toBeUndefined();

    const asJson = await asGuest(sessionsPullCommand, space(), [hubId, "--json"], { isModelConfigured });
    expect((JSON.parse(asJson.text) as Record<string, unknown>).modelUnavailable).toEqual(asked[0]);

    const configured = await asGuest(sessionsPullCommand, space(), [hubId], { isModelConfigured: () => true });
    expect(configured.text).not.toContain("is not configured on this machine");
  });

  test("a session that does not exist, and a Hub that does not answer: one line on stderr, exit 1, nothing created", async () => {
    const wsB = space();
    const down = await asGuest(sessionsPullCommand, wsB, ["x-1"], { fetch: async () => { throw new TypeError("connection refused"); } });
    expect(down.code).toBe(1);
    expect(down.err).toHaveLength(1);
    expect(down.errText).toContain("did not answer");
    expect(localSessionsOf(wsB)).toEqual([]);
    const usage = await asGuest(sessionsPullCommand, wsB, []);
    expect(usage.err).toEqual(["Usage: keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]"]);
    expect(usage.code).toBe(1);
    await expect(asGuest(sessionsPullCommand, wsB, ["x-1", "--force"])).rejects.toThrow(/--force/);
  });
});

describe("list --hub (AC7)", () => {
  // SEC-W17-001: every Hub-supplied cell is escaped for the terminal, the visibility cell too. The character is one the
  // terminal escape rewrites and that a terminal draws as nothing, so only the escape keeps it out of the row.
  test("an unknown visibility carrying an invisible character and a terminal sequence is shown as private, with nothing of it in the row", async () => {
    const wsA = space();
    const { hubId } = await publish(wsA, "visibility-escape-title");
    const INVISIBLE = "\u3164";
    // A value that is neither visibility and does not contain the word "private": the row can only say
    // "private" because the client reads an unknown visibility as private.
    const tampered: NonNullable<SessionsHubDeps["fetch"]> = async (input, init) => {
      const answer = await syncWire(w.h).fetch(input, init);
      const text = (await answer.text()).replaceAll('"visibility":"private"', `"visibility":"proj${INVISIBLE}ect\\u001b[31m"`);
      return new Response(text, { status: answer.status, headers: answer.headers });
    };
    const result = await asOwner(sessionsListHubCommand, wsA, ["--hub"], { fetch: tampered });
    expect(result.code).toBe(0);
    const row = result.out.find((line) => line.includes(hubId));
    expect(row).toBeDefined();
    expect(row).toContain("private");
    // Neither the value, nor its escaped form, nor any raw invisible or control character reaches the terminal.
    expect(row).not.toContain("proj");
    expect(row).not.toContain(INVISIBLE);
    // C0 controls but tab and line feed, DEL and the C1 controls.
    const controls = [...row!].filter((character) => {
      const code = character.codePointAt(0)!;
      return (code <= 0x1f && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
    });
    expect(controls).toEqual([]);
    expect(result.text).not.toContain(INVISIBLE);
    expect(result.text).not.toContain("\u001b");
  });

  test("one row per visible session with owner, visibility, machine, synced time and git state; the session of this installation is marked", async () => {
    const wsA = space();
    const { hubId } = await publish(wsA, "columns-title", ORIGIN_GIT, "owner-laptop");
    const result = await asOwner(sessionsListHubCommand, wsA, ["--hub"]);
    expect(result.code).toBe(0);
    const header = result.out.find((line) => line.includes("VISIBILITY"));
    expect(header).toBeDefined();
    for (const column of ["ID", "VISIBILITY", "OWNER", "MACHINE", "SYNCED", "GIT", "TITLE"]) expect(header).toContain(column);
    const rows = result.out.filter((line) => line.includes(hubId));
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.startsWith("* ")).toBe(true);
    for (const cell of ["private", "owner-laptop", "columns-title", "trunk@aaaaaaa+"]) expect(row).toContain(cell);
    expect(row).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(result.text).toContain("* written by this installation");
    expect(result.text).toContain("+ uncommitted changes");
    // Another installation's view of the same row carries no mark.
    const wsB = space();
    await asOwner(sessionsShareCommand, wsA, [hubId, "--project"]);
    const seen = await asGuest(sessionsListHubCommand, wsB, ["--hub"]);
    const theirRow = seen.out.find((line) => line.includes(hubId));
    expect(theirRow?.startsWith("  ")).toBe(true);
    expect(theirRow).toContain("project");
  });

  test("--json: schemaVersion, project, hub address and project, the sessions and truncated, in a fixed order; no token and no variable value", async () => {
    const wsA = space();
    const { hubId } = await publish(wsA, "json-shape");
    const result = await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]);
    expect(result.code).toBe(0);
    const payload = listJson(result);
    expect(Object.keys(payload)).toEqual(["schemaVersion", "project", "hub", "sessions", "truncated"]);
    expect(payload).toMatchObject({ schemaVersion: 1, project: wsA.cwd, hub: { projectId: w.projectId }, truncated: false });
    expect(Object.keys(payload.hub)).toEqual(["url", "projectId"]);
    const row = payload.sessions.find((entry) => entry.id === hubId)!;
    expect(Object.keys(row)).toEqual([
      "id", "title", "ownerLabel", "ownerId", "visibility", "machineLabel", "projectPath", "localSessionId", "syncedAt", "git", "generation", "lineCount", "fromThisInstallation",
    ]);
    expect(row.git).toEqual({ remote: REPO, branch: "trunk", head: "a".repeat(40), dirty: true });
    expect(result.text).not.toContain(FIXTURE_TOKEN_ENV);
    expect(listJson(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).toEqual(payload);
  });

  test("pages to the end, and says so when the list was cut at the page bound", async () => {
    const wsA = space();
    for (const title of ["page-1", "page-2", "page-3"]) await publish(wsA, title);
    const whole = await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"], { listPageSize: 1, listMaxPages: 1_000 });
    expect(listJson(whole).truncated).toBe(false);
    expect(listJson(whole).sessions.length).toBeGreaterThanOrEqual(3);
    const requests = whole.wire.log.filter((exchange) => exchange.method === "GET");
    expect(requests.length).toBe(listJson(whole).sessions.length);

    const cut = await asOwner(sessionsListHubCommand, wsA, ["--hub"], { listPageSize: 1, listMaxPages: 2 });
    expect(cut.code).toBe(0);
    expect(cut.text).toContain("The list was cut after 2 sessions");
    expect(cut.wire.log).toHaveLength(2);
    expect(listJson(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"], { listPageSize: 1, listMaxPages: 2 })).truncated).toBe(true);
  });

  test("text from the Hub is printed escaped: titles and machine labels with escape sequences", async () => {
    const wsA = space();
    await publish(wsA, "evil \u001b[2J‮title", ORIGIN_GIT, "lap\u001b[31mtop");
    const result = await asOwner(sessionsListHubCommand, wsA, ["--hub"]);
    expect(result.code).toBe(0);
    // eslint-disable-next-line no-control-regex -- the point is that no control character reaches the terminal
    expect(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮]/.test(result.text)).toBe(false);
    expect(result.text).toContain("evil ");
    expect(result.text).toContain("\\x1b");
    // And the same for the output of a pull.
    const { hubId } = await publish(wsA, "evil2 \u001b[2J‮title");
    await asOwner(sessionsShareCommand, wsA, [hubId, "--project"]);
    const pulled = await asGuest(sessionsPullCommand, space(), [hubId]);
    expect(pulled.code).toBe(0);
    // eslint-disable-next-line no-control-regex -- the point is that no control character reaches the terminal
    expect(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮]/.test(pulled.text)).toBe(false);
    expect(pulled.text).toContain("evil2 ");
  });

  test("an empty list says so and exits 0; --json carries an empty list; a flag that does not exist is refused", async () => {
    const empty = await syncWorld("sessions-hub-empty-");
    try {
      const wsA = space();
      const text = await run(sessionsListHubCommand, wsA, empty.env(), ["--hub"], {}, empty);
      expect(text.code).toBe(0);
      expect(text.out.join("\n")).toContain("No session stored on the Hub is visible to you for this project");
      const json = await run(sessionsListHubCommand, wsA, empty.env(), ["--hub", "--json"], {}, empty);
      expect(json.code).toBe(0);
      expect(listJson(json)).toMatchObject({ schemaVersion: 1, sessions: [], truncated: false });
    } finally {
      empty.h.close();
    }
    await expect(asOwner(sessionsListHubCommand, space(), ["--hub", "--force"])).rejects.toThrow(/--force/);
  });
});

describe("forget (AC7)", () => {
  test("without a terminal and without --yes it refuses and deletes nothing; declined on a terminal it deletes nothing", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "forget-asks");
    const refused = await asOwner(sessionsForgetCommand, wsA, [hubId]);
    expect(refused.code).toBe(1);
    expect(refused.err).toHaveLength(1);
    expect(refused.errText).toContain("--yes");
    expect(refused.wire.mutations()).toEqual([]);

    const questions: string[] = [];
    const declined = await asOwner(sessionsForgetCommand, wsA, [local.id], { isTerminal: true, confirm: async (question) => { questions.push(question); return false; } });
    expect(declined.code).toBe(1);
    expect(declined.errText).toContain("Nothing was deleted");
    expect(declined.wire.mutations()).toEqual([]);
    expect(questions).toHaveLength(1);
    for (const words of ["Hub copy", "removed", "local session stays", "sync stops", "cannot be undone"]) expect(questions[0]).toContain(words);
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).toContain(hubId);
    expect(readSessionSyncState(local.dir)?.stopped).toBeUndefined();
  });

  test("confirmed: the Hub copy is deleted, the local files are untouched apart from the sync state, the stop is recorded and nothing is sent again", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "forget-deletes");
    const queued = enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, wsA.dataDir);
    expect(queued).toBeDefined();
    const before = filesUnder(local.dir);

    const result = await asOwner(sessionsForgetCommand, wsA, [local.id], { isTerminal: true, confirm: async () => true });
    expect(result.code).toBe(0);
    expect(result.text).toContain(hubId);
    expect(result.text).toContain("local session stays");
    expect(result.wire.mutations().map((exchange) => exchange.method)).toEqual(["DELETE"]);
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).not.toContain(hubId);

    // Every file of the session is byte-equal apart from its sync state, which now holds the stop.
    const changed = changedFiles(before, filesUnder(local.dir));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain("sync");
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId: hubId, stopped: { code: "session-deleted" } });
    expect(readOutboxEntry(local.dir, wsA.dataDir)).toBeUndefined();

    // A later turn queues the session again; the sync command stops at the recorded stop without a request.
    local.write(turns(6));
    enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, wsA.dataDir);
    const wire = syncWire(w.h);
    const out: string[] = [];
    const code = await sessionsSyncCommand([], {
      cwd: wsA.cwd, dataDir: wsA.dataDir, env: w.env(), fetch: wire.fetch, now: () => new Date(w.h.now()), random: () => 0,
      collectGitState: async () => undefined, machineLabel: "owner-laptop", resolveBinding: resolver(w, [wsA.cwd]), write: (line) => { out.push(line); }, writeError: () => undefined,
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("stopped (session-deleted)");
    expect(wire.log).toEqual([]);
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).not.toContain(hubId);
  });

  test("by Hub identifier with --yes, then again: the second says it was already deleted and exits 0; --json carries the outcome", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "forget-twice");
    const first = await asOwner(sessionsForgetCommand, wsA, [hubId, "--yes", "--json"]);
    expect(first.code).toBe(0);
    expect(JSON.parse(first.text)).toEqual({
      schemaVersion: 1, hubSessionId: hubId, outcome: "deleted", localSessions: [{ id: local.id, stopped: true }],
    });
    const second = await asOwner(sessionsForgetCommand, wsA, [hubId, "--yes"]);
    expect(second.code).toBe(0);
    expect(second.text).toContain("already deleted");
    const secondJson = await asOwner(sessionsForgetCommand, wsA, [local.id, "--yes", "--json"]);
    expect(secondJson.code).toBe(0);
    expect(JSON.parse(secondJson.text)).toMatchObject({ schemaVersion: 1, hubSessionId: hubId, outcome: "already-deleted" });
  });

  test("the second person cannot delete a shared session; the Hub copy and the owner's local state stay", async () => {
    const wsA = space();
    const wsB = space();
    const { local, hubId } = await publish(wsA, "forget-not-owner");
    await asOwner(sessionsShareCommand, wsA, [hubId, "--project"]);
    const refused = await asGuest(sessionsForgetCommand, wsB, [hubId, "--yes"]);
    expect(refused.code).toBe(1);
    expect(refused.errText).toContain("Only the owner");
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).toContain(hubId);
    expect(readSessionSyncState(local.dir)?.stopped).toBeUndefined();
  });

  test("usage and an id that names a local session which was never synced", async () => {
    const wsA = space();
    const never = wsA.session({ title: "never synced" });
    never.write(turns(2));
    const usage = await asOwner(sessionsForgetCommand, wsA, []);
    expect(usage.code).toBe(1);
    expect(usage.err).toEqual(["Usage: keryx sessions forget <id> [--yes] [--json]"]);
    const unsynced = await asOwner(sessionsForgetCommand, wsA, [never.id, "--yes"]);
    expect(unsynced.code).toBe(1);
    expect(unsynced.errText).toContain("has not been copied to the Hub");
    expect(unsynced.wire.mutations()).toEqual([]);
    await expect(asOwner(sessionsForgetCommand, wsA, ["x", "--force"])).rejects.toThrow(/--force/);
  });
});

describe("forget and an upload of the same session", () => {
  const uploadOf = (ws: Workspace, local: LocalSession, fetch: UploadSessionInput["fetch"]) =>
    uploadSession({
      sessionDir: local.dir, dataDir: ws.dataDir, binding: { url: origin, projectId: w.projectId }, token: () => w.token.value,
      installationId: ensureInstallationId(ws.dataDir), machineLabel: "owner-laptop", git: ORIGIN_GIT, now: () => new Date(w.h.now()),
      ...(fetch !== undefined ? { fetch } : {}),
    });

  test("a forget that lands while an upload is between the Hub's answer and its own state write is refused with nothing deleted; afterwards the stop it records survives", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "forget-races-upload");
    local.write(turns(7));

    // The upload's last request was accepted by the Hub and its receipt is not yet handled: the forget runs here.
    const direct = syncWire(w.h);
    let raced: Run | undefined;
    const racing: UploadSessionInput["fetch"] = async (input, init) => {
      const response = await direct.fetch(input, init);
      if (raced === undefined && init.method === "POST" && new URL(input).pathname.endsWith("/append") && response.status === 200) {
        raced = await asOwner(sessionsForgetCommand, wsA, [hubId, "--yes", "--json"]);
      }
      return response;
    };
    const upload = await uploadOf(wsA, local, racing);
    expect(raced).toBeDefined();
    expect(upload.kind).toBe("synced");

    // What the command told the person is what the disk says once the upload has returned.
    const stopAfterUpload = readSessionSyncState(local.dir)?.stopped?.code;
    expect(stopAfterUpload).toBeUndefined();
    // It refused, in words and under --json, and asked the Hub to delete nothing.
    expect(raced!.code).toBe(1);
    expect(raced!.err).toHaveLength(1);
    expect(raced!.errText).toContain("being uploaded");
    expect(raced!.errText).toContain("Nothing was deleted");
    expect(JSON.parse(raced!.text)).toEqual({ schemaVersion: 1, refusal: { reason: "upload-in-progress", message: raced!.errText } });
    expect(raced!.wire.mutations()).toEqual([]);
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).toContain(hubId);

    // With no upload running the same command deletes and records the stop, and a later upload leaves it there.
    const again = await asOwner(sessionsForgetCommand, wsA, [hubId, "--yes", "--json"]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.text)).toEqual({ schemaVersion: 1, hubSessionId: hubId, outcome: "deleted", localSessions: [{ id: local.id, stopped: true }] });
    local.write(turns(9));
    const later = syncWire(w.h);
    expect(await uploadOf(wsA, local, later.fetch)).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect(later.log).toEqual([]);
    expect(readSessionSyncState(local.dir)?.stopped?.code).toBe("session-deleted");
  });

  test("an upload that starts while a forget is deleting the Hub copy does not run, and the stop is on disk when the forget returns", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "upload-races-forget");
    local.write(turns(7));
    let during: Awaited<ReturnType<typeof uploadOf>> | undefined;
    const uploads = syncWire(w.h);
    const wire = syncWire(w.h);
    wire.hooks.push(async (exchange) => {
      if (exchange.method === "DELETE") during = await uploadOf(wsA, local, uploads.fetch);
    });
    const result = await asOwner(sessionsForgetCommand, wsA, [hubId, "--yes"], { fetch: wire.fetch });
    expect(result.code).toBe(0);
    expect(during).toMatchObject({ kind: "failed", code: "busy" });
    expect(uploads.log).toEqual([]);
    expect(readSessionSyncState(local.dir)?.stopped?.code).toBe("session-deleted");
    expect(await uploadOf(wsA, local, uploads.fetch)).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect(uploads.log).toEqual([]);
  });
});

describe("the short identifier the local listing prints", () => {
  test("share, pull and forget take it and reach the Hub session of that local session", async () => {
    const wsA = space();
    const { local, hubId } = await publish(wsA, "by-short-id");
    const short = shortSessionId(local.id);
    expect(local.id.startsWith(short)).toBe(false);

    const shared = await asOwner(sessionsShareCommand, wsA, [short, "--project", "--json"]);
    expect(shared.code).toBe(0);
    expect(JSON.parse(shared.text)).toMatchObject({ hubSessionId: hubId, visibility: "project" });

    const pulled = await asOwner(sessionsPullCommand, wsA, [short, "--json"]);
    expect(pulled.code).toBe(0);
    expect(JSON.parse(pulled.text)).toMatchObject({ hubSessionId: hubId, title: "by-short-id" });
    expect(localSessionsOf(wsA)).toHaveLength(2);

    const forgotten = await asOwner(sessionsForgetCommand, wsA, [short, "--yes", "--json"]);
    expect(forgotten.code).toBe(0);
    expect(JSON.parse(forgotten.text)).toEqual({ schemaVersion: 1, hubSessionId: hubId, outcome: "deleted", localSessions: [{ id: local.id, stopped: true }] });
    expect(hubIdsOf(await asOwner(sessionsListHubCommand, wsA, ["--hub", "--json"]))).not.toContain(hubId);
  });

  test("a short identifier two local sessions share is refused by each command naming both, and the Hub is asked nothing", async () => {
    const wsA = space();
    const ids = ["aaaaaaaa-0000-4000-8000-0000deadbeef", "bbbbbbbb-0000-4000-8000-1111deadbeef"];
    for (const id of ids) createSession({ cwd: wsA.cwd, dataDir: wsA.dataDir, provider: "fixture-provider", model: "fixture-model", id });
    const attempts: [Command, string[]][] = [
      [sessionsShareCommand, ["deadbeef", "--project"]],
      [sessionsPullCommand, ["deadbeef"]],
      [sessionsForgetCommand, ["deadbeef", "--yes"]],
    ];
    for (const [command, args] of attempts) {
      const refused = await asOwner(command, wsA, args);
      expect(refused.code).toBe(1);
      expect(refused.out).toEqual([]);
      expect(refused.err).toHaveLength(1);
      for (const id of ids) expect(refused.errText).toContain(id);
      expect(refused.wire.log).toEqual([]);
    }
    expect(localSessionsOf(wsA)).toHaveLength(2);
  });
});

describe("when a command cannot reach the Hub as this person (AC7)", () => {
  const commands: [string, Command, (hubId: string) => string[]][] = [
    ["list --hub", sessionsListHubCommand, () => ["--hub"]],
    ["pull", sessionsPullCommand, (hubId) => [hubId]],
    ["share", sessionsShareCommand, (hubId) => [hubId, "--project"]],
    ["forget", sessionsForgetCommand, (hubId) => [hubId, "--yes"]],
  ];

  test.each(commands)("%s: not connected, an unreadable binding, no token, a refused token and a Hub that does not answer each exit 1 with one line on stderr", async (_name, command, argsFor) => {
    const wsB = space();
    const args = argsFor(randomUUID());
    const only = (result: Run, words: string): void => {
      expect(result.code).toBe(1);
      expect(result.out).toEqual([]);
      expect(result.err).toHaveLength(1);
      expect(result.errText).toContain(words);
    };

    const notConnected = await asGuest(command, wsB, args, { resolveBinding: async () => undefined });
    only(notConnected, "not connected");
    expect(notConnected.errText).toContain("keryx hub connect");
    expect(notConnected.wire.log).toEqual([]);

    const unreadable = await asGuest(command, wsB, args, { resolveBinding: async () => { throw new Error(`cannot read ${wsB.root}/secret-path`); } });
    only(unreadable, "cannot be read");
    expect(unreadable.errText).not.toContain("secret-path");
    expect(unreadable.wire.log).toEqual([]);

    for (const env of [{}, { [FIXTURE_TOKEN_ENV]: "" }]) {
      const noToken = await run(command, wsB, env, args);
      only(noToken, FIXTURE_TOKEN_ENV);
      expect(noToken.wire.log).toEqual([]);
    }

    const refusedToken = await run(command, wsB, { [FIXTURE_TOKEN_ENV]: "fixture-refused-token-value" }, args);
    only(refusedToken, "did not accept the token");
    expect(refusedToken.errText).not.toContain("fixture-refused-token-value");

    const down = await asGuest(command, wsB, args, { fetch: async () => { throw new TypeError("connection refused"); } });
    only(down, "did not answer");

    // Under --json the refusal is data on stdout as well, and the line on stderr stays.
    const asJson = await asGuest(command, wsB, [...args, "--json"], { resolveBinding: async () => undefined });
    expect(asJson.code).toBe(1);
    expect(asJson.err).toHaveLength(1);
    expect(JSON.parse(asJson.text)).toMatchObject({ schemaVersion: 1, refusal: { reason: "not-connected" } });
  });
});

describe("through `keryx sessions`", () => {
  /** Runs `sessionsCommand` in a checkout that was never connected to a Hub, capturing what it prints. */
  async function viaDispatch(args: string[]): Promise<{ log: string; error: string; exitCode: number }> {
    const ws = space();
    const previous = { dataDir: process.env.KERYX_DATA_DIR, cwd: process.cwd(), log: console.log, error: console.error };
    const logged: string[] = [];
    const errored: string[] = [];
    process.env.KERYX_DATA_DIR = ws.dataDir;
    process.chdir(ws.cwd);
    console.log = (...values: unknown[]) => { logged.push(values.map(String).join(" ")); };
    console.error = (...values: unknown[]) => { errored.push(values.map(String).join(" ")); };
    try {
      process.exitCode = 0;
      await sessionsCommand(args);
      return { log: logged.join("\n"), error: errored.join("\n"), exitCode: Number(process.exitCode ?? 0) };
    } finally {
      console.log = previous.log;
      console.error = previous.error;
      process.chdir(previous.cwd);
      if (previous.dataDir === undefined) delete process.env.KERYX_DATA_DIR;
      else process.env.KERYX_DATA_DIR = previous.dataDir;
      process.exitCode = 0;
    }
  }

  test.each([
    ["list --hub", ["list", "--hub"]],
    ["pull", ["pull", "hub-session-1"]],
    ["share", ["share", "hub-session-1", "--project"]],
    ["forget", ["forget", "hub-session-1", "--yes"]],
  ])("%s is dispatched to the module: a checkout that is not connected exits 1 and says so on stderr", async (_name, args) => {
    const result = await viaDispatch(args);
    expect(result.exitCode).toBe(1);
    expect(result.error).toContain("not connected to a Team Hub");
    expect(result.log).toBe("");
  });

  test("`list` without --hub is the local listing, unchanged", async () => {
    const result = await viaDispatch(["list"]);
    expect(result.exitCode).toBe(0);
    expect(result.log).toContain("No sessions for project");
  });

  test("the help names every new subcommand", async () => {
    const result = await viaDispatch(["--help"]);
    for (const usage of ["sessions list --hub", "sessions pull", "sessions share", "sessions forget"]) expect(result.log).toContain(usage);
    expect(result.log).toContain("--into");
    expect(result.log).toContain("--yes");
  });
});
