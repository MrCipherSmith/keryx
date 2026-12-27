// Restore from end to end (hub-session-sync specification 5.4; flow 534 AC1):
// one installation uploads a session through the real uploader to the real Hub
// application in this process, a second installation with its own data
// directory and another checkout path restores it through the session store.
//
// No Hub answer is invented, and the Hub is read back through its own routes.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { NormalizedMessage } from "../../harness/provider/types";
import type { ContextResponse, SessionLine, SyncedSession } from "../../hub/session-sync/contract";
import { origin } from "../../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { redactSensitiveText } from "../../security/redact";
import { listSessions, loadArchive, loadContext, persistHistory } from "../store";
import { EMPTY_CONTEXT_DIGEST, EMPTY_PREFIX_DIGEST, canonicalLine, prefixDigest } from "./canonical";
import { buildSyncFixtureSession } from "./fixture.test-support";
import { collectCheckoutGitState, type CheckoutGitState } from "./git-state";
import { HubSyncClient, type HubSyncFetch } from "./hub-client";
import { restoreHubSession, type RestoreHubSessionInput, type RestoreHubSessionResult } from "./restore";
import { syncWire, syncWorld, turns, workspace, type SyncWorld, type Wire, type Workspace } from "./sender.test-support";
import { ensureInstallationId, readInstallationId } from "./state";
import { serializeSessionForUpload } from "./upload-serializer";
import { uploadSession } from "./uploader";

const NOW = "2026-12-08T12:00:00.000Z";

let w: SyncWorld;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("hub-restore-int-");
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

const contents = (lines: readonly { content?: unknown }[]): unknown[] => lines.map((line) => line.content);
const direct: HubSyncFetch = (input, init) => w.h.app.fetch(new Request(input, init));
const client = (): HubSyncClient => new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: direct });

/** A second installation: its own data directory and its own checkout path. */
function installation(): Workspace {
  const ws = workspace("keryx-restore-int-");
  workspaces.push(ws);
  return ws;
}

/** Sends one session through the real uploader, as an installation whose checkout is connected to the project. */
async function upload(sessionDir: string, dataDir: string, git?: CheckoutGitState): Promise<string> {
  const outcome = await uploadSession({
    sessionDir, dataDir,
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

type HubCopy = { session: SyncedSession; lines: SessionLine[]; context: ContextResponse };

/** The Hub's record of a session, its archive over all pages, and its context. */
async function hubCopy(hubSessionId: string): Promise<HubCopy> {
  const reader = client();
  const session = await reader.getSession(hubSessionId);
  const lines: SessionLine[] = [];
  for (let fromSeq = 0; ; ) {
    const page = await reader.readArchive(hubSessionId, { fromSeq, limit: 3 });
    lines.push(...page.lines.map((entry) => entry.line));
    fromSeq = page.nextSeq;
    if (!page.hasMore) break;
  }
  return { session, lines, context: await reader.readContext(hubSessionId) };
}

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

function restoreInto(ws: Workspace, hubSessionId: string, wire: Wire, overrides: Partial<RestoreHubSessionInput> = {}): Promise<RestoreHubSessionResult> {
  return restoreHubSession({
    hubSessionId,
    sourceCwd: ws.cwd,
    dataDir: ws.dataDir,
    resolveBinding: async (projectPath) => (projectPath === ws.cwd ? w.binding("manual") : undefined),
    env: w.env(),
    fetch: wire.fetch,
    now: () => new Date(NOW),
    collectGitState: async () => undefined,
    confirmRepositoryMismatch: async () => false,
    ...overrides,
  });
}

function restored(result: RestoreHubSessionResult): Extract<RestoreHubSessionResult, { kind: "restored" }> {
  if (result.kind !== "restored") throw new Error(`expected a restored session, got ${result.reason}: ${result.message}`);
  return result;
}

describe("two installations and one Hub (AC1)", () => {
  test("a session uploaded by the first installation is restored by the second as a new session that serializes to the Hub's digests, with nothing of the origin machine beside it", async () => {
    const fixture = await buildSyncFixtureSession({ withGitRepo: true });
    try {
      // Installation 1: the fixture session, uploaded by the real uploader with the checkout's real git state.
      const git = await collectCheckoutGitState(fixture.cwd);
      if (git === undefined) throw new Error("the fixture checkout has no git state");
      const hubSessionId = await upload(fixture.sessionDir, fixture.dataDir, git);
      const hubBefore = await hubCopy(hubSessionId);
      const originBefore = filesUnder(fixture.sessionDir);
      expect(hubBefore.lines.length).toBeGreaterThan(3);
      expect(hubBefore.lines.filter((line) => line.outputWithheld === true)).toHaveLength(1);
      expect(originBefore.size).toBeGreaterThan(5);

      // Installation 2: another data directory, another checkout path, the same repository checked out there.
      const second = installation();
      expect(second.dataDir).not.toBe(fixture.dataDir);
      expect(second.cwd).not.toBe(fixture.cwd);
      const wire = syncWire(w.h);
      const questions: unknown[] = [];
      const result = restored(
        await restoreInto(second, hubSessionId, wire, {
          collectGitState: async () => ({ remote: "git.example.test/Fixture-Org/Fixture-Repo", branch: "trunk", head: "d".repeat(40), dirty: true }),
          confirmRepositoryMismatch: async (question) => {
            questions.push(question);
            return false;
          },
        }),
      );

      // A new local session with a new identifier, in the target checkout.
      expect(result.session.id).not.toBe(fixture.sessionId);
      expect(listSessions(second.cwd, second.dataDir).map((summary) => summary.id)).toEqual([result.session.id]);
      expect(result.session.projectPath).toBe(second.cwd);
      expect(result.sessionDir.startsWith(path.join(second.dataDir, "sessions") + path.sep)).toBe(true);
      expect(questions).toEqual([]);

      // The restored session, read by the upload serializer, has the Hub's two digests.
      const again = serializeSessionForUpload(result.sessionDir);
      expect(again.context.digest).toBe(hubBefore.session.contextDigest);
      expect(prefixDigest(again.archive.canonical)).toBe(hubBefore.session.prefixDigest);
      expect(again.archive.canonical).toEqual(hubBefore.lines.map(canonicalLine));
      expect(again.context.lines.map(canonicalLine)).toEqual(hubBefore.context.lines.map(canonicalLine));
      expect(again.context.digest).not.toBe(EMPTY_CONTEXT_DIGEST);
      expect(prefixDigest(again.archive.canonical)).not.toBe(EMPTY_PREFIX_DIGEST);
      expect({ skipped: again.skippedLines, withheld: again.withheldLines }).toEqual({ skipped: 0, withheld: 0 });
      expect(result.archiveLines).toBe(hubBefore.lines.length);
      expect(result.contextLines).toBe(hubBefore.context.lines.length);
      expect(result.withheldOutputs).toBe(1);

      // Only the store's own files: no slate, no rewind data, no tool output, no sync state, no lease.
      const names = [...filesUnder(result.sessionDir).keys()].map((name) => name.split(path.sep).join("/").replace(/^(preservation\/generations\/)[0-9a-f]{64}(\.json)$/, "$1<generation>$2"));
      expect(names.sort()).toEqual(STORE_FILES);
      expect(readdirSync(result.sessionDir).sort()).toEqual(STORE_ENTRIES);
      // And nothing else of session sync in the second installation: no outbox, no lock, no installation identifier.
      expect(existsSync(path.join(second.dataDir, "sync"))).toBe(false);
      expect(readInstallationId(second.dataDir)).toBeUndefined();
      expect(readdirSync(second.dataDir)).toEqual(["sessions"]);

      // The summary records where the session came from.
      expect(result.session.restoredFrom).toMatchObject({
        hubUrl: origin, hubSessionId, generation: hubBefore.session.generation, seq: hubBefore.session.nextSeq,
        originMachineLabel: "origin-machine", originProjectPath: fixture.cwd, restoredAt: NOW, withheldOutputs: 1, notePending: true,
        git: { remote: "git.example.test/Fixture-Org/Fixture-Repo", branch: "trunk", head: git.head, dirty: false },
      });
      expect(result.hubSession).toEqual({ id: hubSessionId, generation: hubBefore.session.generation, seq: hubBefore.session.nextSeq });
      expect(result.session).toMatchObject({ title: hubBefore.session.title, provider: "fixture-provider", model: "fixture-model" });
      expect(Object.keys(result.session)).not.toContain("parentSessionId");
      expect(Object.keys(result.session)).not.toContain("remote");

      // The restore only read: the Hub's record, archive and context are what they were.
      expect(wire.log.length).toBeGreaterThan(3);
      expect(wire.mutations()).toEqual([]);
      expect(await hubCopy(hubSessionId)).toEqual(hubBefore);
      // And every file of the original local session is byte for byte what it was.
      expect(filesUnder(fixture.sessionDir)).toEqual(originBefore);

      // Nothing the fixture forbids reached the restored session's files.
      const restoredBytes = [...filesUnder(result.sessionDir).entries()].map(([name, bytes]) => `${name}\n${bytes}`).join("\n");
      expect(restoredBytes).toContain("The key is rotated and the deploy log shows no errors.");
      expect(fixture.forbidden.length).toBeGreaterThan(20);
      expect(fixture.forbidden.filter((value) => restoredBytes.includes(value))).toEqual([]);
      for (const absent of ["tool-output", "slate.json", "rewind", '"reasoning"', '"spillPath"', '"slateFrame"', fixture.dataDir]) {
        expect({ absent, found: restoredBytes.includes(absent) }).toEqual({ absent, found: false });
      }

      // The lines as the store loads them: all restored, the spilled one marked, none with a path or reasoning.
      const archive = loadArchive(second.cwd, result.session.id, second.dataDir);
      expect(archive.every((line) => line.restored === true)).toBe(true);
      expect(archive.filter((line) => line.outputWithheld === true).map((line) => line.toolCallId)).toEqual(["call_logs"]);
      expect(archive.some((line) => line.spillPath !== undefined || line.reasoning !== undefined || line.slateFrame === true)).toBe(false);
      expect(archive.filter((line) => (line.toolCalls?.length ?? 0) > 0)).toHaveLength(3);
    } finally {
      await fixture.cleanup();
    }
  });

  test("the store's second redaction leaves a line at the serializer's fixed point as it is, so the digests hold for text one pass does not settle", async () => {
    // Inputs on which one redaction pass is not the last word (a second pass changes its output).
    const hunter = "hunter2".repeat(2);
    const opaque = ["K9dQnR2zVbT8", "pXeYfWmC1oLa", "HsJtUvBgNq3r", "DcZk0AI"].join("");
    const unsettled = [
      `078-05-1120client_secret: ${hunter}`,
      "078-05-1120customer: Jane Smithson",
      "/token/![x](https://evil.example.test/p.png)",
      `Bearer ${opaque}=https://user:${hunter}@host.example.test/path`,
    ];
    // The store redacts once on write, so at least one of these is stored short of the fixed point.
    expect(unsettled.some((text) => redactSensitiveText(redactSensitiveText(text)) !== redactSensitiveText(text))).toBe(true);

    const first = installation();
    const local = first.session();
    const history: NormalizedMessage[] = unsettled.flatMap((text, index) => [
      { role: "user" as const, content: text },
      { role: "assistant" as const, content: "", toolCalls: [{ id: `call_${index}`, name: "shell_exec", arguments: JSON.stringify({ command: text }) }] },
      { role: "tool" as const, content: text, toolCallId: `call_${index}` },
    ]);
    local.write(history);
    const hubSessionId = await upload(local.dir, first.dataDir);
    const hub = await hubCopy(hubSessionId);

    const second = installation();
    const result = restored(await restoreInto(second, hubSessionId, syncWire(w.h)));

    // What the store wrote is what the Hub holds, text for text.
    const archive = loadArchive(second.cwd, result.session.id, second.dataDir);
    expect(contents(archive)).toEqual(contents(hub.lines));
    expect(archive.map((line) => line.toolCalls?.[0]?.arguments)).toEqual(hub.lines.map((line) => (line.toolCalls as { arguments: string }[] | undefined)?.[0]?.arguments));
    const again = serializeSessionForUpload(result.sessionDir);
    expect(prefixDigest(again.archive.canonical)).toBe(hub.session.prefixDigest);
    expect(again.context.digest).toBe(hub.session.contextDigest);
  });
});

describe("a restored session is uploaded as a new Hub session (AC6)", () => {
  test("it gets its own id and origin, its record names the session it came from, and the first session is untouched", async () => {
    const first = installation();
    const local = first.session({ title: "Restore me" });
    local.write(turns(5, "origin turn"), turns(5, "origin turn").slice(-2));
    const originId = await upload(local.dir, first.dataDir);
    const originBefore = await hubCopy(originId);

    const second = installation();
    const result = restored(await restoreInto(second, originId, syncWire(w.h)));
    expect(result.hubSession).toEqual({ id: originId, generation: originBefore.session.generation, seq: originBefore.session.nextSeq });
    const restoredId = await upload(result.sessionDir, second.dataDir);

    // A second Hub session, with its own id and the restoring installation as origin.
    expect(restoredId).not.toBe(originId);
    const restoredCopy = await hubCopy(restoredId);
    expect(restoredCopy.session.origin.installationId).toBe(ensureInstallationId(second.dataDir));
    expect(restoredCopy.session.origin.installationId).not.toBe(ensureInstallationId(first.dataDir));
    expect(restoredCopy.session.restoredFrom).toEqual({ hubSessionId: originId, generation: originBefore.session.generation, seq: originBefore.session.nextSeq });
    expect(restoredCopy.lines.map(canonicalLine)).toEqual(originBefore.lines.map(canonicalLine));
    // Only the three fields: nothing of the origin record leaves the restoring machine.
    expect(Object.keys(restoredCopy.session.restoredFrom ?? {}).sort()).toEqual(["generation", "hubSessionId", "seq"]);

    // The session it was restored from: record, archive and context are what they were.
    expect(await hubCopy(originId)).toEqual(originBefore);
    expect("restoredFrom" in originBefore.session).toBe(false);

    // One more local turn, uploaded again: the reference is still there (the Hub replaces `meta` as a whole).
    const handle = { summary: result.session, dir: result.sessionDir };
    const archive = [...loadArchive(second.cwd, result.session.id, second.dataDir), ...turns(2, "after restore")];
    const context = [...loadContext(second.cwd, result.session.id, second.dataDir), ...turns(2, "after restore")];
    persistHistory(handle, context, { archive });
    expect(await upload(result.sessionDir, second.dataDir)).toBe(restoredId);
    const again = await hubCopy(restoredId);
    expect(again.lines.length).toBe(originBefore.lines.length + 2);
    expect(again.session.restoredFrom).toEqual({ hubSessionId: originId, generation: originBefore.session.generation, seq: originBefore.session.nextSeq });
    expect(await hubCopy(originId)).toEqual(originBefore);
  });
});

describe("the shape of the download", () => {
  test("a session with several archive pages is restored whole and in order", async () => {
    const first = installation();
    const local = first.session({ title: "Seven turns" });
    const history = turns(7, "paged turn");
    local.write(history, history.slice(-2));
    const hubSessionId = await upload(local.dir, first.dataDir);
    const hub = await hubCopy(hubSessionId);

    const second = installation();
    const wire = syncWire(w.h);
    const result = restored(await restoreInto(second, hubSessionId, wire, { archivePageLimit: 3 }));

    expect(wire.log.filter((exchange) => exchange.route === "archive")).toHaveLength(3);
    expect(wire.log.map((exchange) => exchange.route)).toEqual([hubSessionId, "context", "archive", "archive", "archive", hubSessionId]);
    expect({ archive: result.archiveLines, context: result.contextLines }).toEqual({ archive: 7, context: 2 });
    expect(loadArchive(second.cwd, result.session.id, second.dataDir).map((line) => line.content)).toEqual(history.map((line) => line.content));
    expect(loadContext(second.cwd, result.session.id, second.dataDir).map((line) => line.content)).toEqual(["paged turn 5", "paged turn 6"]);
    const again = serializeSessionForUpload(result.sessionDir);
    expect(prefixDigest(again.archive.canonical)).toBe(hub.session.prefixDigest);
    expect(again.context.digest).toBe(hub.session.contextDigest);
  });

  test("a session with no context upload restores its archive as the context", async () => {
    const reader = client();
    const lines: SessionLine[] = turns(3, "archive only").map((line) => ({ ...line, kind: "message" }));
    const { session } = await reader.createSession({
      installationId: "installation-no-context", localSessionId: `local-${randomUUID()}`, machineLabel: "origin-machine", projectPath: "/work/origin-repo",
      meta: {
        title: "No context yet", provider: "fixture-provider", model: "fixture-model", createdAt: NOW, updatedAt: NOW,
        messageCounts: { context: 0, archive: 3 }, compactionCount: 0, git: { remote: "", branch: "", head: "", dirty: false },
      },
    });
    await reader.append(session.id, {
      operationId: randomUUID(), installationId: "installation-no-context", expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_PREFIX_DIGEST, lines,
    });

    const second = installation();
    const wire = syncWire(w.h);
    const result = restored(await restoreInto(second, session.id, wire));

    // The Hub really answered that it has no context: the case is the one plan.md names.
    expect(wire.log.find((exchange) => exchange.route === "context")?.status).toBe(404);
    expect({ archive: result.archiveLines, context: result.contextLines }).toEqual({ archive: 3, context: 3 });
    expect(contents(loadContext(second.cwd, result.session.id, second.dataDir))).toEqual(contents(lines));
    expect(contents(loadArchive(second.cwd, result.session.id, second.dataDir))).toEqual(contents(lines));
    expect(prefixDigest(serializeSessionForUpload(result.sessionDir).archive.canonical)).toBe((await reader.getSession(session.id)).prefixDigest);
  });
});

/**
 * What the session store itself writes into a session directory, and nothing else: the summary,
 * the three history files, and the history checkpoint `persistHistory` commits them through
 * (`preservation/`, one generation named by its hash).
 */
const STORE_FILES: string[] = [
  "archive.jsonl",
  "context.jsonl",
  "preservation/CURRENT",
  "preservation/HISTORY",
  "preservation/SUMMARY",
  "preservation/generations/<generation>.json",
  "summary.json",
  "transcript.jsonl",
];
const STORE_ENTRIES: string[] = ["archive.jsonl", "context.jsonl", "preservation", "summary.json", "transcript.jsonl"];
