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

async function run(ws: Workspace, args: string[], prepare: (wire: Wire) => void = () => {}): Promise<{ code: number; out: string[]; wire: Wire }> {
  const wire = syncWire(w.h);
  prepare(wire);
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

// The shell is another process: its turn can start after the command asked and before the command reads the files
// (the upload reads them after its first request).
test("a turn that starts after the command asked and before it read the files stops the upload: nothing of the session is sent and the entry is as it was", async () => {
  const ws = workspace("keryx-sessions-sync-turn-open-");
  workspaces.push(ws);
  const local = ws.session();
  local.write(turns(2));
  enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);

  let started = false;
  const during = await run(ws, [], (wire) => {
    wire.hooks.push(async () => {
      if (started) return;
      started = true;
      // While the first request is under way the shell starts the next turn and checkpoints it half-way.
      markSessionTurnOpen(local.dir);
      local.write(turns(3));
    });
  });
  expect(started).toBe(true);
  expect(during.code).toBe(1);
  expect(during.wire.log).toHaveLength(1);
  expect(during.wire.log[0]?.body).toBeUndefined();
  expect(during.out).toEqual([expect.stringContaining("A turn of this session is running.")]);
  expect(readOutboxEntry(local.dir, ws.dataDir)).toMatchObject({ attempts: 0 });
  expect(readSessionSyncState(local.dir)).toBeUndefined();

  clearSessionTurnOpen(local.dir);
  const after = await run(ws, []);
  expect(after.code).toBe(0);
  expect(after.out[0]).toContain("sent 3 lines");
  await expectHubEqualsLocal(w, local);
});

test("a turn that starts and settles while the command is between its question and its read is not sent from that read either", async () => {
  const ws = workspace("keryx-sessions-sync-turn-open-");
  workspaces.push(ws);
  const local = ws.session();
  local.write(turns(1));
  enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);

  let wrote = false;
  const during = await run(ws, [], (wire) => {
    wire.hooks.push(async () => {
      if (wrote) return;
      wrote = true;
      // A whole turn: the mark is written, the files change, the mark is gone again before the next request.
      markSessionTurnOpen(local.dir);
      local.write(turns(2));
      clearSessionTurnOpen(local.dir);
    });
  });
  expect(during.code).toBe(1);
  expect(during.wire.log).toHaveLength(1);
  expect(during.out).toEqual([expect.stringContaining("A turn of this session is running.")]);
  expect(readOutboxEntry(local.dir, ws.dataDir)).toMatchObject({ attempts: 0 });
  expect(readSessionSyncState(local.dir)).toBeUndefined();

  const after = await run(ws, []);
  expect(after.code).toBe(0);
  expect(after.out[0]).toContain("sent 2 lines");
  await expectHubEqualsLocal(w, local);
});
