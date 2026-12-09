// `keryx sessions sync` and a session a shell has mid-turn (hub-session-sync 5.2
// item 1, AC-29: a mid-turn checkpoint is never uploaded). The shell saves the
// session's files during a turn; the command must not read them then, queued or
// named by id, and must leave the entry for the completed turn.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { clearSessionTurnOpen, markSessionTurnOpen } from "../lib/session-turn-mark";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { shortSessionId } from "../session";
import { enqueueOutboxEntry, readOutboxEntry } from "../session/sync/outbox";
import {
  expectHubEqualsLocal,
  patchSummary,
  syncWire,
  syncWorld,
  turns,
  workspace,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "../session/sync/sender.test-support";
import { readSessionSyncState } from "../session/sync/state";
import { sessionsSyncCommand } from "./sessions-sync";

let w: SyncWorld;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("sessions-sync-turn-open-");
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

async function run(ws: Workspace, args: string[]): Promise<{ code: number; out: string[]; wire: Wire }> {
  const wire = syncWire(w.h);
  const out: string[] = [];
  const code = await sessionsSyncCommand(args, {
    cwd: ws.cwd,
    dataDir: ws.dataDir,
    env: w.env(),
    fetch: wire.fetch,
    now: () => new Date(w.h.now()),
    random: () => 0,
    collectGitState: async () => undefined,
    machineLabel: "fixture-laptop",
    resolveBinding: async (projectPath) => (projectPath === ws.cwd ? w.binding("manual") : undefined),
    write: (line) => { out.push(line); },
    writeError: () => {},
  });
  return { code, out, wire };
}

test("a queued session whose next turn is running is not read: no request, the entry stays, and it is sent once the turn has settled", async () => {
  const ws = workspace("keryx-sessions-sync-turn-open-");
  workspaces.push(ws);
  const local = ws.session();
  local.write(turns(2));
  enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);
  // The shell starts the next turn and checkpoints it half-way: the files now end inside a turn.
  markSessionTurnOpen(local.dir);
  local.write(turns(3));

  const during = await run(ws, []);
  expect(during.code).toBe(1);
  expect(during.wire.log).toEqual([]);
  expect(during.out).toEqual([expect.stringContaining("A turn of this session is running.")]);
  expect(during.out[0]).toStartWith(shortSessionId(local.id));
  expect(readOutboxEntry(local.dir, ws.dataDir)).toMatchObject({ attempts: 0 });
  expect(readSessionSyncState(local.dir)).toBeUndefined();

  const json = await run(ws, ["--json"]);
  expect((JSON.parse(json.out.join("\n")) as { results: unknown[] }).results).toEqual([
    expect.objectContaining({ sessionId: local.id, outcome: "failed", code: "busy", retryable: true, queued: true }),
  ]);
  expect(json.wire.log).toEqual([]);

  // The turn settles: the shell clears its mark, and the same command sends the whole history.
  clearSessionTurnOpen(local.dir);
  const after = await run(ws, []);
  expect(after.code).toBe(0);
  expect(after.out[0]).toContain("sent 3 lines");
  await expectHubEqualsLocal(w, local);
  expect(readOutboxEntry(local.dir, ws.dataDir)).toBeUndefined();
});

test("a session named by id is held back the same way while its turn runs", async () => {
  const ws = workspace("keryx-sessions-sync-turn-open-");
  workspaces.push(ws);
  const local = ws.session();
  local.write(turns(1));
  patchSummary(local.dir, { runMode: "interactive" });
  markSessionTurnOpen(local.dir);

  const during = await run(ws, [local.id]);
  expect(during.code).toBe(1);
  expect(during.wire.log).toEqual([]);
  expect(during.out[0]).toContain("A turn of this session is running.");
  expect(readSessionSyncState(local.dir)).toBeUndefined();

  clearSessionTurnOpen(local.dir);
  const after = await run(ws, [local.id]);
  expect(after.code).toBe(0);
  await expectHubEqualsLocal(w, local);
});
