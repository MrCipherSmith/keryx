// `restoreHubSession` and the identifier the Hub states for a session (hub-session-sync specification 5.4).
//
// The identifier in the Hub's answer is asked for again and stored in the new session's origin record. The real
// Hub application of this process makes identifiers of its own, so the answer is altered on its way back, as in
// restore.test.ts. The transport of these tests also answers a request for the altered identifier with the
// session it stands for: a restore that took the identifier would then complete, and leave a session behind.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { SessionLine } from "../../hub/session-sync/contract";
import { origin } from "../../hub/session-sync/hub-harness.test-support";
import { EMPTY_PREFIX_DIGEST } from "./canonical";
import { HubSyncClient, type HubSyncFetch } from "./hub-client";
import { restoreHubSession, type RestoreHubSessionResult } from "./restore";
import { syncWire, syncWorld, workspace, type SyncWorld, type Wire, type Workspace } from "./sender.test-support";

const INSTALLATION = "installation-restore-id";
const LINES: SessionLine[] = [
  { role: "user", content: "show me the deploy log", ts: "2026-12-06T10:00:00.000Z", kind: "message" },
  { role: "assistant", content: "the deploy log shows no errors", ts: "2026-12-06T10:00:01.000Z", kind: "message" },
];

let w: SyncWorld;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-restore-id-");
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

/** A complete session on the Hub, written the way an upload writes it. */
async function seed(): Promise<string> {
  const client = new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: (input, init) => w.h.app.fetch(new Request(input, init)) });
  const { session } = await client.createSession({
    installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "origin-machine", projectPath: "/work/origin-repo",
    meta: {
      title: "Deploy log review", provider: "fixture-provider", model: "fixture-model",
      createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
      messageCounts: { context: LINES.length, archive: LINES.length }, compactionCount: 0,
      git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
    },
  });
  await client.append(session.id, {
    operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_PREFIX_DIGEST, lines: LINES,
    context: { contextVersion: 1, lines: LINES },
  });
  return session.id;
}

/**
 * The wire with the session record's `id` stated as `stated` in every answer that holds one, and a request
 * that names `stated` answered as a request for `real`.
 */
function statingAnotherId(wire: Wire, real: string, stated: string): HubSyncFetch {
  return async (input, init) => {
    const response = await wire.fetch(input.split(encodeURIComponent(stated)).join(real).split(stated).join(real), init);
    if (!response.ok) return response;
    const body = (await response.json()) as { session?: { id?: unknown } };
    if (body.session !== undefined) body.session.id = stated;
    return Response.json(body, { status: response.status });
  };
}

interface Attempt {
  result: RestoreHubSessionResult;
  wire: Wire;
  /** Session directories under the installation's data directory, of any checkout. */
  sessionDirs: string[];
}

async function restoreWith(real: string, stated: string): Promise<Attempt> {
  const ws = workspace("keryx-hub-restore-id-");
  workspaces.push(ws);
  const wire = syncWire(w.h);
  const result = await restoreHubSession({
    hubSessionId: real,
    sourceCwd: ws.cwd,
    dataDir: ws.dataDir,
    resolveBinding: async () => w.binding("manual"),
    env: w.env(),
    fetch: statingAnotherId(wire, real, stated),
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    collectGitState: async () => ({ remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false }),
    confirmRepositoryMismatch: async () => false,
  });
  const root = path.join(ws.dataDir, "sessions");
  const sessionDirs = existsSync(root) ? readdirSync(root).flatMap((key) => readdirSync(path.join(root, key)).filter((name) => !name.startsWith("."))) : [];
  return { result, wire, sessionDirs };
}

test("the transport of these tests lets a restore complete under an identifier the Hub did not ask for", async () => {
  const id = await seed();
  const stated = `${id}-as-stated`;

  const { result, sessionDirs } = await restoreWith(id, stated);

  // So a refusal below is the restore's own, not a request the Hub could not answer.
  if (result.kind !== "restored") throw new Error(`expected a restored session, got ${result.reason}: ${result.message}`);
  expect(result.hubSession.id).toBe(stated);
  expect(sessionDirs).toEqual([result.session.id]);
});

test.each([
  ["a space", (id: string) => `${id} and more`],
  ["a line break", (id: string) => `${id}\nand more`],
  ["a terminal escape", (id: string) => `${id}\u001b[2J`],
  ["a character outside ASCII", (id: string) => `${id}‮`],
] as const)("a session record whose identifier holds %s is refused, nothing more is asked and no session is written", async (_what, alter) => {
  const id = await seed();

  const { result, wire, sessionDirs } = await restoreWith(id, alter(id));

  if (result.kind !== "refused") throw new Error(`expected a refusal, got a restored session ${result.session.id}`);
  expect(result.reason).toBe("invalid-response");
  // The record was read once; the identifier in it was not asked for.
  expect(wire.log.map((exchange) => exchange.route)).toEqual([id]);
  expect(sessionDirs).toEqual([]);
});
