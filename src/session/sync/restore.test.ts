// `restoreHubSession` against the real Hub application in this process
// (hub-session-sync specification 5.4; flow 534 AC4 and AC8 at module level).
//
// No Hub answer is invented. A fault is put around the transport only: a request
// the Hub never sees, an answer altered on its way back, a session changed on the
// Hub between two requests of one restore.

import { WITHHELD_MODEL_FIELD } from "./upload-serializer";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SessionLine, SyncedSessionGit } from "../../hub/session-sync/contract";
import { origin } from "../../hub/session-sync/hub-harness.test-support";
import { createSession, listSessions, loadArchive, loadContext, persistHistory, titleFromPrompt } from "../store";
import { EMPTY_PREFIX_DIGEST } from "./canonical";
import type { CheckoutGitState } from "./git-state";
import { HubSyncClient, type HubSyncFetch } from "./hub-client";
import {
  compareRepository,
  modelUnavailableLine,
  restoreHubSession,
  type RepositoryMismatchQuestion,
  type RestoreHubSessionInput,
  type RestoreHubSessionResult,
  type RestoreRefusalReason,
} from "./restore";
import type { SessionSyncBinding } from "./sender";
import { FIXTURE_TOKEN_ENV, addGuest, syncWire, syncWorld, workspace, type SyncGuest, type SyncWorld, type Wire, type Workspace } from "./sender.test-support";

const NOW = "2026-12-08T12:00:00.000Z";
const INSTALLATION = "installation-restore-origin";
const RECORDED_GIT: SyncedSessionGit = { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: true };
const SAME_REPOSITORY: CheckoutGitState = { remote: "git.example.test/team/repo", branch: "feature", head: "b".repeat(40), dirty: false };
const OTHER_REPOSITORY: CheckoutGitState = { remote: "git.example.test/team/other", branch: "main", head: "c".repeat(40), dirty: false };

const LINES: SessionLine[] = [
  { role: "user", content: "show me the deploy log", ts: "2026-12-06T10:00:00.000Z", kind: "message" },
  { role: "assistant", content: "", ts: "2026-12-06T10:00:01.000Z", kind: "message", toolCalls: [{ id: "call_logs", name: "shell_exec", arguments: '{"command":"cat deploy.log"}' }] },
  { role: "tool", content: "deploy log preview", ts: "2026-12-06T10:00:02.000Z", kind: "message", toolCallId: "call_logs", outputWithheld: true },
  { role: "assistant", content: "the deploy log shows no errors", ts: "2026-12-06T10:00:03.000Z", kind: "message" },
];
const CONTEXT: SessionLine[] = [
  { role: "user", content: "[Compacted] the operator asked for the deploy log", ts: "2026-12-06T10:00:04.000Z", kind: "message", provenance: "harness", injected: true },
  { role: "assistant", content: "the deploy log shows no errors", ts: "2026-12-06T10:00:03.000Z", kind: "message" },
];

let w: SyncWorld;
let guest: SyncGuest;
const workspaces: Workspace[] = [];
/** Every message a refusal carried in the test that just ran. */
const messages: string[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-restore-");
  guest = await addGuest(w);
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
  // The token value appears in no message, whatever the refusal.
  for (const message of messages.splice(0)) {
    expect(message).not.toContain(w.token.value);
    expect(message).not.toContain(guest.token.value);
    expect(message.length).toBeGreaterThan(10);
  }
});

const contents = (lines: readonly { content?: unknown }[]): unknown[] => lines.map((line) => line.content);
const direct: HubSyncFetch = (input, init) => w.h.app.fetch(new Request(input, init));
const ownerClient = (): HubSyncClient => new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: direct });

type Seed = { lines?: SessionLine[]; context?: SessionLine[] | null; git?: SyncedSessionGit; more?: boolean; title?: string; provider?: string; model?: string };

/** A session of the first person on the Hub, written the way an upload writes it. */
async function seed(options: Seed = {}): Promise<string> {
  const client = ownerClient();
  const lines = options.lines ?? LINES;
  const { session } = await client.createSession({
    installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "origin-machine", projectPath: "/work/origin-repo",
    meta: {
      title: options.title ?? "Deploy log review", provider: options.provider ?? "fixture-provider", model: options.model ?? "fixture-model",
      createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
      messageCounts: { context: 2, archive: lines.length }, compactionCount: 1,
      git: options.git ?? RECORDED_GIT,
    },
  });
  const context = options.context === undefined ? CONTEXT : options.context;
  await client.append(session.id, {
    operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_PREFIX_DIGEST, lines,
    ...(context !== null ? { context: { contextVersion: 1, lines: context } } : {}),
    ...(options.more === true ? { more: true } : {}),
  });
  return session.id;
}

type Bench = {
  ws: Workspace;
  source: string;
  target: string;
  wire: Wire;
  bindings: Map<string, SessionSyncBinding>;
  questions: RepositoryMismatchQuestion[];
  gitAsked: string[];
  /** What the person answers to the repository question. */
  answer: boolean;
  /** The git state of the target checkout. */
  git: CheckoutGitState | undefined;
  run(hubSessionId: string, overrides?: Partial<RestoreHubSessionInput>): Promise<RestoreHubSessionResult>;
  /** Session directories under this installation's data directory, of any checkout. */
  sessionDirs(): string[];
};

/** One installation with a source checkout and a second checkout, both connected to the project unless a test says otherwise. */
function bench(): Bench {
  const ws = workspace("keryx-hub-restore-");
  workspaces.push(ws);
  const made: Bench = {
    ws, source: ws.cwd, target: ws.checkout("target"), wire: syncWire(w.h), bindings: new Map(), questions: [], gitAsked: [], answer: false, git: SAME_REPOSITORY,
    run: (hubSessionId, overrides = {}) =>
      restoreHubSession({
        hubSessionId,
        sourceCwd: made.source,
        dataDir: ws.dataDir,
        resolveBinding: async (projectPath) => made.bindings.get(projectPath),
        env: w.env(),
        fetch: made.wire.fetch,
        now: () => new Date(NOW),
        collectGitState: async (projectPath) => {
          made.gitAsked.push(projectPath);
          return made.git;
        },
        confirmRepositoryMismatch: async (question) => {
          made.questions.push(question);
          return made.answer;
        },
        ...overrides,
      }),
    sessionDirs: () => {
      const root = path.join(ws.dataDir, "sessions");
      if (!existsSync(root)) return [];
      return readdirSync(root).flatMap((key) => readdirSync(path.join(root, key)).filter((name) => !name.startsWith(".")).map((name) => path.join(root, key, name)));
    },
  };
  made.bindings.set(made.source, w.binding("manual"));
  made.bindings.set(made.target, w.binding("off"));
  return made;
}

/** The refusal of a restore; its message is kept for the token check. */
function refusal(result: RestoreHubSessionResult): { reason: RestoreRefusalReason; message: string } {
  if (result.kind !== "refused") throw new Error(`expected a refusal, got a restored session ${result.session.id}`);
  messages.push(result.message);
  return { reason: result.reason, message: result.message };
}

function restored(result: RestoreHubSessionResult): Extract<RestoreHubSessionResult, { kind: "restored" }> {
  if (result.kind !== "restored") throw new Error(`expected a restored session, got ${result.reason}: ${result.message}`);
  return result;
}

/** Nothing was asked of the Hub and nothing was created. */
function expectUntouched(b: Bench): void {
  expect(b.wire.log).toEqual([]);
  expect(b.sessionDirs()).toEqual([]);
  expect(b.questions).toEqual([]);
}

// ── A restore that completes ────────────────────────────────────────────────

describe("a session on the Hub becomes a new local session", () => {
  test("the new session has its own identifier, the Hub's title, provider and model, the lines marked restored, and a record of where it came from", async () => {
    const id = await seed();
    const b = bench();

    const result = restored(await b.run(id));

    expect(result.session.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(result.session).toMatchObject({ title: "Deploy log review", provider: "fixture-provider", model: "fixture-model", messageCount: 2, archiveMessageCount: 4 });
    expect(result.session.projectPath).toBe(b.source);
    expect(result.hubSession).toEqual({ id, generation: 0, seq: 4 });
    expect({ context: result.contextLines, archive: result.archiveLines, withheld: result.withheldOutputs }).toEqual({ context: 2, archive: 4, withheld: 1 });
    expect(result.session.restoredFrom).toEqual({
      hubUrl: origin, hubSessionId: id, generation: 0, seq: 4,
      originMachineLabel: "origin-machine", originProjectPath: "/work/origin-repo",
      git: RECORDED_GIT, restoredAt: NOW, withheldOutputs: 1, notePending: true,
    });
    expect(result.comparison).toEqual({
      repository: { recorded: "git.example.test/team/repo", current: "git.example.test/team/repo" },
      branch: { recorded: "trunk", current: "feature" },
      commit: { recorded: "a".repeat(40), current: "b".repeat(40) },
      uncommittedChanges: { recorded: true, current: false },
      repositoryDiffers: false,
    });

    // On disk, read back through the store.
    const [listed] = listSessions(b.source, b.ws.dataDir);
    expect(listed).toEqual(result.session);
    expect(b.sessionDirs()).toEqual([result.sessionDir]);
    const archive = loadArchive(b.source, result.session.id, b.ws.dataDir);
    const context = loadContext(b.source, result.session.id, b.ws.dataDir);
    expect(contents(archive)).toEqual(contents(LINES));
    expect(contents(context)).toEqual(contents(CONTEXT));
    expect([...archive, ...context].every((line) => line.restored === true)).toBe(true);
    expect(archive.map((line): unknown => line.ts)).toEqual(LINES.map((line) => line.ts));
    expect(archive.map((line) => line.outputWithheld)).toEqual([undefined, undefined, true, undefined]);
    expect(archive[1]?.toolCalls).toEqual([{ id: "call_logs", name: "shell_exec", arguments: '{"command":"cat deploy.log"}' }]);
    expect(context[0]).toMatchObject({ provenance: "harness", injected: true });
    for (const line of [...archive, ...context]) {
      expect(Object.keys(line).filter((key) => key === "spillPath" || key === "reasoning" || key === "slateFrame")).toEqual([]);
    }

    // The Hub was only read, and the repository question was not asked.
    expect(b.wire.mutations()).toEqual([]);
    expect(b.questions).toEqual([]);
    expect(b.gitAsked).toEqual([b.source]);
  });

  test("control and format characters in the Hub's title, provider, model, machine label, project path and git strings are not stored, and each is bounded", async () => {
    const dirt = "\u001b[2J‮";
    const dirty = (text: string): string => `${text}${dirt}tail`;
    const { session } = await ownerClient().createSession({
      installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: dirty("origin-machine"), projectPath: dirty("/work/origin-repo"),
      meta: {
        title: `${dirty("Deploy log review")} ${"T".repeat(400)}`, provider: dirty("fixture-provider"), model: dirty("fixture-model"),
        createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
        messageCounts: { context: 2, archive: LINES.length }, compactionCount: 1,
        git: { remote: dirty("git.example.test/team/repo"), branch: dirty("trunk"), head: dirty("a".repeat(40)), dirty: true },
      },
    });
    await ownerClient().append(session.id, {
      operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_PREFIX_DIGEST, lines: LINES,
      context: { contextVersion: 1, lines: CONTEXT },
    });
    // The Hub holds the strings as they were sent.
    expect(((await ownerClient().getSession(session.id)) as { title: string }).title).toContain(dirt);
    const b = bench();
    b.git = undefined;
    b.answer = true;

    const result = restored(await b.run(session.id));

    const [stored] = listSessions(b.source, b.ws.dataDir);
    expect(stored).toEqual(result.session);
    const summaryStrings = [
      stored?.title, stored?.provider, stored?.model,
      stored?.restoredFrom?.originMachineLabel, stored?.restoredFrom?.originProjectPath,
      stored?.restoredFrom?.git.remote, stored?.restoredFrom?.git.branch, stored?.restoredFrom?.git.head,
      stored?.restoredFrom?.repositoryMismatch?.recorded,
    ];
    for (const value of summaryStrings) {
      expect(typeof value).toBe("string");
      expect(value).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    }
    expect(stored).toMatchObject({ provider: "fixture-provider [2J tail", model: "fixture-model [2J tail" });
    expect(stored?.restoredFrom).toMatchObject({ originMachineLabel: "origin-machine [2J tail", originProjectPath: "/work/origin-repo [2J tail" });
    expect(stored?.restoredFrom?.git).toEqual({ remote: "git.example.test/team/repo [2J tail", branch: "trunk [2J tail", head: `${"a".repeat(40)} [2J tail`, dirty: true });
    expect(stored?.title.startsWith("Deploy log review [2J tail TTT")).toBe(true);
    expect(Array.from(stored?.title ?? "").length).toBeLessThanOrEqual(200);
    expect(stored?.title.endsWith("…")).toBe(true);
    // The person was asked about the repository as it is stored, and the comparison holds the same strings.
    expect(b.questions).toEqual([{ recorded: "git.example.test/team/repo [2J tail", current: undefined }]);
    expect(result.comparison.repository.recorded).toBe("git.example.test/team/repo [2J tail");
    // The history is what the Hub holds, line for line: only the summary is cleaned.
    expect(contents(loadArchive(b.source, result.session.id, b.ws.dataDir))).toEqual(contents(LINES));
    expect(contents(loadContext(b.source, result.session.id, b.ws.dataDir))).toEqual(contents(CONTEXT));
  });

  test("a session with no title on the Hub is named after its first restored line, without that line's control characters", async () => {
    const lines: SessionLine[] = [
      { role: "user", content: "show\u001b[2J me‮ the deploy log", ts: "2026-12-06T10:00:00.000Z", kind: "message" },
      { role: "assistant", content: "it shows no errors", ts: "2026-12-06T10:00:01.000Z", kind: "message" },
    ];
    const id = await seed({ title: "", lines, context: null });
    const b = bench();

    const result = restored(await b.run(id));

    expect(result.session.title).toBe("show [2J me the deploy log");
    expect(listSessions(b.source, b.ws.dataDir)[0]?.title).toBe("show [2J me the deploy log");
    // The line itself is kept as the Hub holds it.
    expect(loadContext(b.source, result.session.id, b.ws.dataDir)[0]?.content).toBe(lines[0]?.content as string);
  });

  // A Hub title the store reads as "no title yet" would be replaced by the store's own derivation from the first line.
  // The first line is longer than a title, so the two derivations differ: the restore keeps 60 characters of
  // it, the store 58. Only a title the restore chose itself, and the store kept, has the 60.
  test.each(["New session", "Untitled session", "[delegate x"])(
    "a Hub title the store would replace (%p) is not handed to it: the session is named after its first line as the restore cuts it, without that line's control characters",
    async (title) => {
      const first = `x\u001b[2J\u001b]0;owned\u0007‮ tail ${"y".repeat(60)}`;
      const lines: SessionLine[] = [
        { role: "user", content: first, ts: "2026-12-06T10:00:00.000Z", kind: "message" },
        { role: "assistant", content: "ok", ts: "2026-12-06T10:00:01.000Z", kind: "message" },
      ];
      const id = await seed({ title, lines, context: null });
      const b = bench();

      const result = restored(await b.run(id));

      const stored = listSessions(b.source, b.ws.dataDir)[0]?.title ?? "";
      expect(stored).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
      expect(stored).toBe(`x [2J ]0;owned tail ${"y".repeat(39)}…`);
      expect(Array.from(stored)).toHaveLength(60);
      // What the store would have put in its place, had it been handed the Hub's title.
      expect(titleFromPrompt(first)).toBe(`x [2J ]0;owned tail ${"y".repeat(37)}…`);
      expect(result.session.title).toBe(stored);
      // A later save keeps it: the store has no reason to derive a title of its own.
      const history = { context: loadContext(b.source, result.session.id, b.ws.dataDir), archive: loadArchive(b.source, result.session.id, b.ws.dataDir) };
      persistHistory({ summary: result.session, dir: result.sessionDir }, history.context, { archive: history.archive });
      expect(listSessions(b.source, b.ws.dataDir)[0]?.title).toBe(stored);
    },
  );

  test.each(["New session", "Untitled session"])(
    "a first line that reads as a title the store would replace (%p) does not name the session either: it gets a title of its own, which the store keeps",
    async (first) => {
      const lines: SessionLine[] = [
        { role: "user", content: first, ts: "2026-12-06T10:00:00.000Z", kind: "message" },
        { role: "assistant", content: "ok", ts: "2026-12-06T10:00:01.000Z", kind: "message" },
      ];
      const id = await seed({ title: "", lines, context: null });
      const b = bench();

      const result = restored(await b.run(id));

      expect(result.session.title).toBe("Restored session");
      expect(listSessions(b.source, b.ws.dataDir)[0]?.title).toBe("Restored session");
      const history = { context: loadContext(b.source, result.session.id, b.ws.dataDir), archive: loadArchive(b.source, result.session.id, b.ws.dataDir) };
      persistHistory({ summary: result.session, dir: result.sessionDir }, history.context, { archive: history.archive });
      expect(listSessions(b.source, b.ws.dataDir)[0]?.title).toBe("Restored session");
    },
  );

  test("a session with no title on the Hub and a first line of control characters only gets a title of its own, which the store keeps", async () => {
    const lines: SessionLine[] = [
      { role: "user", content: "\u001b\u009b\u0008\u0008‮", ts: "2026-12-06T10:00:00.000Z", kind: "message" },
      { role: "assistant", content: "ok", ts: "2026-12-06T10:00:01.000Z", kind: "message" },
    ];
    const id = await seed({ title: "", lines, context: null });
    const b = bench();

    const result = restored(await b.run(id));

    const stored = listSessions(b.source, b.ws.dataDir)[0]?.title ?? "";
    expect(stored).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(stored).toBe("Restored session");
    expect(result.session.title).toBe(stored);
  });

  test("with a target checkout the session is created there and nowhere else, and a second restore makes another session", async () => {
    const id = await seed();
    const b = bench();

    const first = restored(await b.run(id, { targetCwd: b.target }));
    const second = restored(await b.run(id, { targetCwd: b.target }));

    expect(first.session.projectPath).toBe(b.target);
    expect(second.session.id).not.toBe(first.session.id);
    expect(listSessions(b.target, b.ws.dataDir).map((summary) => summary.id).sort()).toEqual([first.session.id, second.session.id].sort());
    expect(listSessions(b.source, b.ws.dataDir)).toEqual([]);
    expect(b.gitAsked).toEqual([b.target, b.target]);
  });

  test("a session with no line at all restores as an empty session", async () => {
    const id = await seed({ lines: [], context: null });
    const b = bench();

    const result = restored(await b.run(id));

    expect({ context: result.contextLines, archive: result.archiveLines, withheld: result.withheldOutputs }).toEqual({ context: 0, archive: 0, withheld: 0 });
    expect(loadArchive(b.source, result.session.id, b.ws.dataDir)).toEqual([]);
  });
});

// ── AC4: the checkout's connection ──────────────────────────────────────────

describe("refused before anything is asked of the Hub (AC4)", () => {
  test("the checkout the command runs in is not connected", async () => {
    const id = await seed();
    const b = bench();
    b.bindings.delete(b.source);

    const { reason, message } = refusal(await b.run(id, { targetCwd: b.target }));

    expect(reason).toBe("not-connected");
    expect(message).toContain("keryx hub connect");
    expectUntouched(b);
  });

  test("the target checkout is not connected", async () => {
    const id = await seed();
    const b = bench();
    b.bindings.delete(b.target);

    expect(refusal(await b.run(id, { targetCwd: b.target })).reason).toBe("not-connected");
    expectUntouched(b);
  });

  test("the binding of either checkout cannot be read", async () => {
    const id = await seed();
    for (const broken of ["source", "target"] as const) {
      const b = bench();
      const unreadable = b[broken];
      const result = await b.run(id, {
        targetCwd: b.target,
        resolveBinding: async (projectPath) => {
          if (projectPath === unreadable) throw new Error(`SECRET-BINDING-TEXT at ${projectPath}`);
          return b.bindings.get(projectPath);
        },
      });

      const { reason, message } = refusal(result);
      expect(reason).toBe("binding-unreadable");
      expect(message).not.toContain("SECRET-BINDING-TEXT");
      expectUntouched(b);
    }
  });

  test("the target checkout is connected to another project of the same Hub", async () => {
    const id = await seed();
    const b = bench();
    b.bindings.set(b.target, { ...w.binding("manual"), projectId: "another-project" });

    const { reason, message } = refusal(await b.run(id, { targetCwd: b.target }));

    expect(reason).toBe("different-project");
    expect(message).toContain("another Hub project");
    expectUntouched(b);
  });

  test("the target checkout is connected to another Hub address", async () => {
    const id = await seed();
    const b = bench();
    b.bindings.set(b.target, { ...w.binding("manual"), url: "https://other-hub.example.test" });

    expect(refusal(await b.run(id, { targetCwd: b.target })).reason).toBe("different-project");
    expectUntouched(b);
  });

  test("a trailing slash in the Hub address is the same address", async () => {
    const id = await seed();
    const b = bench();
    b.bindings.set(b.target, { ...w.binding("manual"), url: `${origin}/` });

    expect(restored(await b.run(id, { targetCwd: b.target })).session.projectPath).toBe(b.target);
  });

  test("no token in the variable the binding names", async () => {
    const id = await seed();
    const b = bench();

    const { reason, message } = refusal(await b.run(id, { env: {} }));

    expect(reason).toBe("token-missing");
    expect(message).toContain(FIXTURE_TOKEN_ENV);
    expectUntouched(b);
  });
});

// ── AC4: the repository ─────────────────────────────────────────────────────

describe("the recorded repository and the target checkout's (AC4)", () => {
  test("another repository: the question names both, and a refusal leaves nothing behind", async () => {
    const id = await seed();
    const b = bench();
    b.git = OTHER_REPOSITORY;
    b.answer = false;

    const { reason, message } = refusal(await b.run(id, { targetCwd: b.target }));

    expect(reason).toBe("repository-mismatch-declined");
    expect(b.questions).toEqual([{ recorded: "git.example.test/team/repo", current: "git.example.test/team/other" }]);
    expect(message).toContain("git.example.test/team/repo");
    expect(b.sessionDirs()).toEqual([]);
    expect(b.wire.mutations()).toEqual([]);
    // Asked on the session record alone: a no costs one small request, not the whole history.
    expect(b.wire.log.map((exchange) => exchange.route)).toEqual([id]);
  });

  test("another repository, confirmed: the history is read after the yes, once", async () => {
    const id = await seed();
    const b = bench();
    b.git = OTHER_REPOSITORY;
    b.answer = true;
    let routesAtQuestion: string[] | undefined;

    restored(await b.run(id, {
      targetCwd: b.target,
      confirmRepositoryMismatch: async (question) => {
        b.questions.push(question);
        routesAtQuestion = b.wire.log.map((exchange) => exchange.route);
        return true;
      },
    }));

    expect(routesAtQuestion).toEqual([id]);
    expect(b.wire.log.map((exchange) => exchange.route)).toEqual([id, "context", "archive", id]);
  });

  test("another repository, confirmed, and the session changes while it is read: refused after the yes, nothing kept", async () => {
    const id = await seed();
    const b = bench();
    b.git = OTHER_REPOSITORY;
    b.answer = true;
    b.wire.hooks.push(async (exchange) => {
      if (exchange.route !== "archive") return;
      const session = await ownerClient().getSession(id);
      await ownerClient().append(id, {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: session.generation, expectedNextSeq: session.nextSeq,
        expectedPrefixDigest: session.prefixDigest, lines: [{ role: "user", content: "a turn after the yes" }],
      });
    });

    const { reason } = refusal(await b.run(id, { targetCwd: b.target }));

    expect(b.questions).toHaveLength(1);
    expect(reason).toBe("changed-during-download");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("another repository, confirmed: the session is created and the summary records both repositories and the time", async () => {
    const id = await seed();
    const b = bench();
    b.git = OTHER_REPOSITORY;
    b.answer = true;

    const result = restored(await b.run(id, { targetCwd: b.target }));

    expect(b.questions).toHaveLength(1);
    expect(result.comparison.repositoryDiffers).toBe(true);
    expect(result.session.restoredFrom?.repositoryMismatch).toEqual({ recorded: "git.example.test/team/repo", current: "git.example.test/team/other", confirmedAt: NOW });
    expect(listSessions(b.target, b.ws.dataDir)[0]?.restoredFrom?.repositoryMismatch).toEqual(result.session.restoredFrom?.repositoryMismatch);
  });

  test("a target checkout with no repository at all is another repository", async () => {
    const id = await seed();
    for (const state of [undefined, { dirty: false }] as const) {
      const b = bench();
      b.git = state;
      b.answer = true;

      const result = restored(await b.run(id));

      expect(b.questions).toEqual([{ recorded: "git.example.test/team/repo", current: undefined }]);
      expect(result.session.restoredFrom?.repositoryMismatch).toEqual({ recorded: "git.example.test/team/repo", current: "", confirmedAt: NOW });
    }
  });

  test("the same repository on another branch and commit is not asked about and records no mismatch", async () => {
    const id = await seed();
    const b = bench();
    b.answer = false;

    const result = restored(await b.run(id));

    expect(b.questions).toEqual([]);
    expect(Object.keys(result.session.restoredFrom ?? {})).not.toContain("repositoryMismatch");
  });

  test("a recorded repository that is unknown is not asked about, whatever the target is", async () => {
    const id = await seed({ git: { remote: "", branch: "", head: "", dirty: false } });
    const b = bench();
    b.git = OTHER_REPOSITORY;
    b.answer = false;

    const result = restored(await b.run(id));

    expect(b.questions).toEqual([]);
    expect(result.comparison.repository).toEqual({ recorded: undefined, current: "git.example.test/team/other" });
    expect(result.comparison.repositoryDiffers).toBe(false);
    expect(Object.keys(result.session.restoredFrom ?? {})).not.toContain("repositoryMismatch");
  });
});

describe("compareRepository", () => {
  test("empty recorded values are unknown, and only a known recorded remote can differ", () => {
    const unknown: SyncedSessionGit = { remote: "", branch: "", head: "", dirty: false };

    expect(compareRepository(unknown, undefined)).toEqual({
      repository: { recorded: undefined, current: undefined },
      branch: { recorded: undefined, current: undefined },
      commit: { recorded: undefined, current: undefined },
      uncommittedChanges: { recorded: false, current: undefined },
      repositoryDiffers: false,
    });
    expect(compareRepository(unknown, OTHER_REPOSITORY).repositoryDiffers).toBe(false);
    expect(compareRepository(RECORDED_GIT, SAME_REPOSITORY).repositoryDiffers).toBe(false);
    expect(compareRepository(RECORDED_GIT, OTHER_REPOSITORY).repositoryDiffers).toBe(true);
    expect(compareRepository(RECORDED_GIT, undefined).repositoryDiffers).toBe(true);
    expect(compareRepository(RECORDED_GIT, { dirty: true })).toMatchObject({
      repository: { recorded: "git.example.test/team/repo", current: undefined },
      uncommittedChanges: { recorded: true, current: true },
      repositoryDiffers: true,
    });
    // The path of a remote keeps its case: another case is another repository.
    expect(compareRepository(RECORDED_GIT, { remote: "git.example.test/Team/Repo", dirty: false }).repositoryDiffers).toBe(true);
  });
});

// ── AC8: a restore that cannot complete ─────────────────────────────────────

describe("a restore that cannot complete leaves no local session and says why (AC8)", () => {
  test("the upload of the session is still in progress", async () => {
    const id = await seed({ more: true });
    const b = bench();

    const { reason } = refusal(await b.run(id));

    expect(reason).toBe("upload-in-progress");
    // Decided on the session record alone: no history was downloaded.
    expect(b.wire.log.map((exchange) => exchange.route)).toEqual([id]);
    expect(b.sessionDirs()).toEqual([]);
  });

  test("lines are appended while the archive is being read", async () => {
    const id = await seed();
    const b = bench();
    let appended = false;
    b.wire.hooks.push(async (exchange) => {
      if (exchange.route !== "archive" || appended) return;
      appended = true;
      const session = await ownerClient().getSession(id);
      await ownerClient().append(id, {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: session.generation, expectedNextSeq: session.nextSeq,
        expectedPrefixDigest: session.prefixDigest, lines: [{ role: "user", content: "one more turn" }],
      });
    });

    expect(refusal(await b.run(id)).reason).toBe("changed-during-download");
    expect(appended).toBe(true);
    expect(b.sessionDirs()).toEqual([]);
  });

  test("the session is replaced by a new generation while it is being read", async () => {
    const id = await seed();
    const b = bench();
    let replaced = false;
    b.wire.hooks.push(async (exchange) => {
      if (exchange.route !== "archive" || replaced) return;
      replaced = true;
      const session = await ownerClient().getSession(id);
      const { id: _id, projectId: _project, ownerId: _owner, ownerLabel: _label, visibility: _visibility, origin: _origin, createdOnHubAt: _created, syncedAt: _synced,
        generation: _generation, nextSeq: _nextSeq, prefixDigest: _prefix, contextVersion, contextDigest: _context, uploadComplete: _complete, ...meta } = session;
      await ownerClient().replace(id, {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, lines: LINES.slice(0, 2),
        context: { contextVersion: contextVersion + 1, lines: LINES.slice(0, 2) }, meta,
      });
    });

    expect(refusal(await b.run(id)).reason).toBe("changed-during-download");
    expect(replaced).toBe(true);
    expect((await ownerClient().getSession(id)).generation).toBe(1);
    expect(b.sessionDirs()).toEqual([]);
  });

  test("the session changes after the last page was read and before the second look at its record", async () => {
    const id = await seed();
    const b = bench();
    let looks = 0;
    b.wire.hooks.push(async (exchange) => {
      if (exchange.route !== id) return;
      looks += 1;
      if (looks !== 2) return;
      const session = await ownerClient().getSession(id);
      await ownerClient().append(id, {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: session.generation, expectedNextSeq: session.nextSeq,
        expectedPrefixDigest: session.prefixDigest, lines: [{ role: "user", content: "a late turn" }],
      });
    });

    expect(refusal(await b.run(id)).reason).toBe("changed-during-download");
    expect(looks).toBe(2);
    expect(b.wire.log.map((exchange) => exchange.route)).toEqual([id, "context", "archive", id]);
    expect(b.sessionDirs()).toEqual([]);
  });

  // The second look compares four fields of the record with the first. Each is changed alone here, in the
  // answer on its way back, so the refusal is owed to that one field: the Hub itself cannot change one of them only.
  test.each([
    ["the generation", (record: Record<string, unknown>) => { record.generation = (record.generation as number) + 1; }],
    ["the number of archive lines", (record: Record<string, unknown>) => { record.nextSeq = (record.nextSeq as number) + 1; }],
    ["the archive digest", (record: Record<string, unknown>) => { record.prefixDigest = record.contextDigest; }],
    ["the context digest", (record: Record<string, unknown>) => { record.contextDigest = record.prefixDigest; }],
  ] as const)("at the second look only %s of the record differs", async (_name, change) => {
    const id = await seed();
    const b = bench();
    let looks = 0;
    let changed = 0;
    const fetch: HubSyncFetch = async (input, init) => {
      const response = await b.wire.fetch(input, init);
      if (!response.ok || !new URL(input).pathname.endsWith(`/${id}`)) return response;
      looks += 1;
      if (looks !== 2) return response;
      const body = (await response.json()) as { session: Record<string, unknown> };
      const before = { ...body.session };
      change(body.session);
      changed = Object.keys(body.session).filter((key) => body.session[key] !== before[key]).length;
      return Response.json(body, { status: response.status });
    };

    expect(refusal(await b.run(id, { fetch })).reason).toBe("changed-during-download");
    expect(looks).toBe(2);
    expect(changed).toBe(1);
    expect(b.sessionDirs()).toEqual([]);
  });

  /** The wire, with the JSON of one route's answer edited on its way back. */
  const altered = (wire: Wire, route: string, edit: (body: Record<string, unknown>) => void): HubSyncFetch => async (input, init) => {
    const response = await wire.fetch(input, init);
    if (!response.ok || !new URL(input).pathname.endsWith(`/${route}`)) return response;
    const body = (await response.json()) as Record<string, unknown>;
    edit(body);
    return Response.json(body, { status: response.status });
  };

  test("an archive line altered on its way does not match the digest the Hub states", async () => {
    const id = await seed();
    const b = bench();
    const fetch = altered(b.wire, "archive", (body) => {
      const lines = body.lines as { line: { content: string } }[];
      lines[1]!.line.content = "an altered line";
    });

    const { reason, message } = refusal(await b.run(id, { fetch }));

    expect(reason).toBe("digest-mismatch");
    expect(message).toContain("archive");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("an archive line dropped on its way does not match either", async () => {
    const id = await seed();
    const b = bench();
    const fetch = altered(b.wire, "archive", (body) => {
      (body.lines as unknown[]).pop();
    });

    // The page is in order, no longer than the record states and the record did not change: only the digest tells.
    const { reason, message } = refusal(await b.run(id, { fetch }));

    expect(reason).toBe("digest-mismatch");
    expect(message).toContain("archive");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("a context line altered on its way does not match the digest the Hub states", async () => {
    const id = await seed();
    const b = bench();
    const fetch = altered(b.wire, "context", (body) => {
      (body.lines as { content: string }[])[0]!.content = "an altered context line";
    });

    const { reason, message } = refusal(await b.run(id, { fetch }));

    expect(reason).toBe("digest-mismatch");
    expect(message).toContain("context");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("the session was deleted from the Hub", async () => {
    const id = await seed();
    await ownerClient().deleteSession(id);
    const b = bench();

    expect(refusal(await b.run(id)).reason).toBe("session-deleted");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("an unknown session, and a private session of another person, answer the same not-found", async () => {
    const id = await seed();
    const unknown = bench();
    const stranger = bench();

    const missing = refusal(await unknown.run("no-such-session"));
    const hidden = refusal(await stranger.run(id, { env: guest.env() }));

    expect(missing.reason).toBe("not-found");
    expect(hidden).toEqual(missing);
    expect(hidden.message).not.toContain(id);
    expect([...unknown.sessionDirs(), ...stranger.sessionDirs()]).toEqual([]);
  });

  test("a session shared with the project can be restored by the second person", async () => {
    const id = await seed();
    await ownerClient().setVisibility(id, "project");
    const b = bench();

    expect(restored(await b.run(id, { env: guest.env() })).hubSession.id).toBe(id);
  });

  test("the Hub does not answer: at the first request, in the middle of the download, at the second look", async () => {
    const id = await seed();
    const silentAt: ReadonlyArray<readonly [string, (route: string, seen: number) => boolean]> = [
      ["first request", () => true],
      ["context", (route) => route === "context"],
      ["archive", (route) => route === "archive"],
      ["second look", (route, seen) => route === id && seen === 2],
    ];
    for (const [name, silent] of silentAt) {
      const b = bench();
      let looks = 0;
      b.wire.faults.push({
        kind: "before", times: 1,
        when: (exchange) => {
          if (exchange.route === id) looks += 1;
          return silent(exchange.route, looks);
        },
      });

      const { reason } = refusal(await b.run(id));

      expect({ name, reason }).toEqual({ name, reason: "hub-unreachable" });
      expect(b.sessionDirs()).toEqual([]);
    }
  });

  test("a line that is not a valid uploaded line refuses the restore and names the line", async () => {
    const id = await seed({ lines: [{ role: "user", content: "fine" }, { role: "wizard", content: "SECRET-LINE-TEXT" }], context: [{ role: "user", content: "fine" }] });
    const b = bench();

    const { reason, message } = refusal(await b.run(id));

    expect(reason).toBe("invalid-line");
    expect(message).toContain("archive line 1");
    expect(message).not.toContain("SECRET-LINE-TEXT");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("an invalid line of the context refuses the restore too", async () => {
    const id = await seed({ context: [{ role: "user", content: 12 }] });
    const b = bench();

    const { reason, message } = refusal(await b.run(id));

    expect(reason).toBe("invalid-line");
    expect(message).toContain("context line 0");
    expect(b.sessionDirs()).toEqual([]);
  });

  test("a write that fails removes the half-made session directory", async () => {
    const id = await seed();
    const made: string[] = [];
    const failing: ReadonlyArray<readonly [string, NonNullable<RestoreHubSessionInput["store"]>]> = [
      ["persistHistory", {
        createSession: (options) => {
          const handle = createSession(options);
          made.push(handle.dir);
          return handle;
        },
        persistHistory: () => {
          throw new Error("SECRET-DISK-TEXT: no space left on device");
        },
      }],
      ["createSession", {
        createSession: (options) => {
          // The directory exists and the summary is written before the failure, as when a later file cannot be written.
          made.push(createSession(options).dir);
          throw new Error("SECRET-DISK-TEXT: no space left on device");
        },
        persistHistory,
      }],
    ];
    for (const [name, store] of failing) {
      const b = bench();

      const { reason, message } = refusal(await b.run(id, { store }));

      expect({ name, reason }).toEqual({ name, reason: "write-failed" });
      expect(message).not.toContain("SECRET-DISK-TEXT");
      expect(made).toHaveLength(name === "persistHistory" ? 1 : 2);
      expect(existsSync(made.at(-1)!)).toBe(false);
      expect(b.sessionDirs()).toEqual([]);
      expect(listSessions(b.source, b.ws.dataDir)).toEqual([]);
    }
  });
});

// ── A recorded model this machine cannot run ────────────────────────────────

describe("the recorded model and this machine", () => {
  test("a model that is not configured here is left out: the session has no provider and no model, and the result and the origin record name the one it was recorded with", async () => {
    const id = await seed();
    const b = bench();
    const asked: unknown[] = [];

    const result = restored(await b.run(id, { isModelConfigured: (recorded) => { asked.push(recorded); return false; } }));

    const recorded = { provider: "fixture-provider", model: "fixture-model" };
    expect(asked).toEqual([recorded]);
    expect(result.modelUnavailable).toEqual(recorded);
    expect(result.session.provider).toBeUndefined();
    expect(result.session.model).toBeUndefined();
    expect(result.session.restoredFrom?.modelUnavailable).toEqual(recorded);
    // Read back from disk, the same: the next start has no model to adopt and one to name.
    const [listed] = listSessions(b.source, b.ws.dataDir);
    expect(listed).toEqual(result.session);
    expect(modelUnavailableLine(recorded)).toBe(
      "The model this session was recorded with (fixture-provider / fixture-model) is not configured on this machine, so the session starts on this machine's default model.",
    );
  });

  test("a model that is configured here, an asynchronous yes, and a check that throws all keep the recorded model and record nothing", async () => {
    const id = await seed();
    const checks: RestoreHubSessionInput["isModelConfigured"][] = [
      () => true,
      async () => true,
      () => { throw new Error("the configuration could not be read"); },
      undefined,
    ];
    for (const isModelConfigured of checks) {
      const b = bench();
      const result = restored(await b.run(id, isModelConfigured !== undefined ? { isModelConfigured } : {}));
      expect(result.session).toMatchObject({ provider: "fixture-provider", model: "fixture-model" });
      expect(result.modelUnavailable).toBeUndefined();
      expect(result.session.restoredFrom?.modelUnavailable).toBeUndefined();
    }
  });

  test("the placeholder of a withheld value is no recorded model: nothing is adopted, nothing is asked, and no line names it", async () => {
    const pairs = [
      { provider: WITHHELD_MODEL_FIELD, model: WITHHELD_MODEL_FIELD },
      { provider: "fixture-provider", model: WITHHELD_MODEL_FIELD },
      { provider: WITHHELD_MODEL_FIELD, model: "fixture-model" },
    ];
    for (const pair of pairs) {
      const id = await seed(pair);
      const b = bench();
      let asked = 0;

      const result = restored(await b.run(id, { isModelConfigured: () => { asked += 1; return false; } }));

      expect({ pair, asked }).toEqual({ pair, asked: 0 });
      expect(result.modelUnavailable).toBeUndefined();
      expect(result.session.provider).toBeUndefined();
      expect(result.session.model).toBeUndefined();
      expect(result.session.restoredFrom?.modelUnavailable).toBeUndefined();
      expect(JSON.stringify(listSessions(b.source, b.ws.dataDir))).not.toContain(WITHHELD_MODEL_FIELD);
    }
  });

  test("a refused restore does not ask about the model", async () => {
    const b = bench();
    b.bindings.delete(b.source);
    let asked = 0;

    refusal(await b.run("no-such-session", { isModelConfigured: () => { asked += 1; return false; } }));

    expect(asked).toBe(0);
  });

  test("the line names what was recorded when only one of the two is known", () => {
    expect(modelUnavailableLine({ provider: "", model: "fixture-model" })).toContain("(fixture-model)");
    expect(modelUnavailableLine({ provider: "fixture-provider", model: "" })).toContain("(fixture-provider)");
  });
});
