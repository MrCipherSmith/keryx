// The external child channel through the server (keryx-external-child-channel
// §3, §7.3): what a client sees when a session with children is loaded again
// (AC24), and the client's own `_keryx/child_send` and `_keryx/child_log`
// requests (AC25). Each test is an in-process `keryx acp --profile shell`
// connection whose child is a scripted fake process; no vendor CLI is started.

import path from "node:path";
import { describe, expect, test } from "bun:test";
import { BRIEF, claudeSessionOf, claudeTurn, gate, report, scriptedSpawn, testConfig, type ScriptedSpawn } from "./child-channel.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, driveTurn, shellHarness, textRound, toolRound, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const T = 60_000;
const managedStart = { task: "notes", brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } };
const MANAGING = { _meta: { keryx: { managedChildren: true } } };

type Fleet = Frame & { params?: { sessionId?: string; event?: Record<string, unknown> } };
const fleetEvent = (f: Frame): Record<string, unknown> | undefined => (f as Fleet).params?.event;
const isManagedUpsert = (f: Frame): boolean =>
  f.method === KERYX_ACP_EXTENSION_METHODS.subagent && fleetEvent(f)?.["kind"] === "upsert" && fleetEvent(f)?.["managed"] === true;
const isWakeFinished = (f: Frame): boolean =>
  f.method === KERYX_ACP_EXTENSION_METHODS.childWake && (f.params as Record<string, unknown> | undefined)?.["finished"] === true;

function channelDeps(spawn: ScriptedSpawn) {
  return { spawn, env: { PATH: process.env.PATH ?? "" }, gate: async () => ({ ok: true as const, config: testConfig({ isolation: "shared" }) }) };
}

/** Polls until `ready()` holds, for a state no frame announces (a process the child's turn started). */
async function until(ready: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await Bun.sleep(10);
  }
}

/** Plain-text rounds to spare: a wake turn takes one whenever a child's message reaches an idle session. */
const spare = (n: number): Round[] => Array.from({ length: n }, (_unused, i) => textRound(`noted ${i}`));

/**
 * A first connection that starts one managed child, lets its first turn end (NEEDS_CONTEXT, so the child is left
 * idle with a session to resume) and the wake turn for it finish, then closes. Returns what a later connection needs
 * to load the same session.
 */
async function sessionWithOneIdleChild(): Promise<{ sessionId: string; runId: string; projectDir: string; dataDir: string }> {
  const hold = gate();
  const spawn = scriptedSpawn((call) => claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report("NEEDS_CONTEXT")), { hold: hold.promise }));
  const h = shellHarness({
    storedMode: "trust",
    clientCapabilities: MANAGING,
    rounds: [toolRound("c1", "spawn_subagent", managedStart), textRound("started"), ...spare(4)],
    serverOptions: { childChannelDeps: channelDeps(spawn) },
  });
  await h.initialize();
  const { sessionId } = await h.newSession();
  await driveTurn(h, sessionId, "start a child");
  hold.open();
  const idle = await h.waitFor((f) => isManagedUpsert(f) && fleetEvent(f)?.["status"] === "idle");
  const runId = fleetEvent(idle)!["id"] as string;
  await h.waitFor(isWakeFinished);
  await h.end();
  return { sessionId, runId, projectDir: h.projectDir, dataDir: path.join(h.projectDir, "data") };
}

/** Loads `sessionId` on `h`, a connection over the first one's data directory. */
async function load(h: ShellHarness, sessionId: string, projectDir: string): Promise<Frame> {
  await h.initialize();
  const id = h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: projectDir, mcpServers: [] });
  return h.waitFor((f) => f.id === id);
}

describe("a loaded session's children, through the server (§3)", () => {
  test("AC24 session/load on a new connection that declares managedChildren upserts the session's children, and child_list names them", async () => {
    const first = await sessionWithOneIdleChild();
    const spawn = scriptedSpawn(() => ({}));
    const h = shellHarness({
      storedMode: "trust",
      clientCapabilities: MANAGING,
      rounds: [toolRound("l1", "child_list", {}), textRound("listed"), ...spare(2)],
      serverOptions: { dataDir: first.dataDir, childChannelDeps: channelDeps(spawn) },
    });
    expect((await load(h, first.sessionId, first.projectDir)).error).toBeUndefined();

    // Restored from `registry.json`: the same child, by the same id, idle after its one turn.
    const upsert = await h.waitFor((f) => isManagedUpsert(f) && fleetEvent(f)?.["id"] === first.runId);
    expect((upsert as Fleet).params?.sessionId).toBe(first.sessionId);
    expect(fleetEvent(upsert)).toMatchObject({ kind: "upsert", id: first.runId, managed: true, name: "claude-1", agentId: "claude-cli", tier: "gated", status: "idle", turns: 1, queued: 0 });

    // The parent's own tool lists it.
    await driveTurn(h, first.sessionId, "which children do I have?");
    const closing = callsOf(h.frames, "child_list").updates.at(-1);
    const listed = JSON.stringify(closing?.rawOutput ?? closing ?? "");
    expect(listed).toContain("claude-1");
    expect(listed).toContain("idle");

    // So does the client's log request, from the same `events.jsonl`.
    const logId = h.request(KERYX_ACP_EXTENSION_METHODS.childLog, { sessionId: first.sessionId, runId: first.runId, limit: 1000 });
    const log = await h.waitFor((f) => f.id === logId);
    expect((log.result?.["entries"] as unknown[]).length).toBeGreaterThan(0);
    // Restoring a child starts nothing.
    expect(spawn.calls.length).toBe(0);
    await h.end();
  }, T);

  test("AC24 without managedChildren nothing of the session's children is restored to the client", async () => {
    const first = await sessionWithOneIdleChild();
    const spawn = scriptedSpawn(() => ({}));
    const h = shellHarness({
      storedMode: "trust",
      rounds: [textRound("hello"), ...spare(2)],
      serverOptions: { dataDir: first.dataDir, childChannelDeps: channelDeps(spawn) },
    });
    expect((await load(h, first.sessionId, first.projectDir)).error).toBeUndefined();
    // A whole turn later, so a restore that had been started would have reached the client by now.
    await driveTurn(h, first.sessionId, "hi");
    expect(h.frames.filter((f) => f.method === KERYX_ACP_EXTENSION_METHODS.subagent && fleetEvent(f)?.["id"] === first.runId)).toEqual([]);
    expect(h.frames.filter((f) => f.method === KERYX_ACP_EXTENSION_METHODS.childWake)).toEqual([]);
    expect(h.frames.filter(isManagedUpsert)).toEqual([]);
    expect(spawn.calls.length).toBe(0);
    await h.end();
  }, T);
});

describe("the client's child requests, through the server (§7.3)", () => {
  type LogEntry = { seq: number; kind: string; text: string };
  type LogPage = { entries: LogEntry[]; more: boolean };

  /** A connection with one child whose turn `n` (from 0) ends when `holds[n]` opens, idle after its first turn. */
  async function connectionWithIdleChild(reports: readonly string[]) {
    const holds = reports.map(() => gate());
    const spawn = scriptedSpawn((call, n) => {
      const hold = holds[n];
      return claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report(reports[n] ?? "DONE", { summary: `turn ${n + 1}` })), hold !== undefined ? { hold: hold.promise } : {});
    });
    const h = shellHarness({
      storedMode: "trust",
      clientCapabilities: MANAGING,
      rounds: [toolRound("c1", "spawn_subagent", managedStart), textRound("started"), ...spare(12)],
      serverOptions: { childChannelDeps: channelDeps(spawn) },
    });
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    holds[0]!.open();
    const idle = await h.waitFor((f) => isManagedUpsert(f) && fleetEvent(f)?.["status"] === "idle" && fleetEvent(f)?.["turns"] === 1);
    const runId = fleetEvent(idle)!["id"] as string;
    // The wake turn for the first envelope is over, so the child's turn loop ended long ago.
    await h.waitFor(isWakeFinished);
    const request = async (method: string, params: Record<string, unknown>): Promise<Frame> => {
      const id = h.request(method, { sessionId, runId, ...params });
      return h.waitFor((f) => f.id === id);
    };
    const idleAfter = (turns: number) =>
      h.waitFor((f) => isManagedUpsert(f) && fleetEvent(f)?.["status"] === "idle" && fleetEvent(f)?.["turns"] === turns && fleetEvent(f)?.["queued"] === 0);
    return { h, spawn, holds, sessionId, runId, request, idleAfter };
  }

  test("AC25 _keryx/child_send to an idle child answers started with the turn, and to a busy one queued with its position; both messages reach the child in order", async () => {
    const c = await connectionWithIdleChild(["NEEDS_CONTEXT", "IN_PROGRESS", "DONE"]);

    const started = await c.request(KERYX_ACP_EXTENSION_METHODS.childSend, { text: "use alpha" });
    expect(started.error).toBeUndefined();
    expect(started.result).toEqual({ started: true, turn: 2 });

    // Turn 2 is held, so the child is busy: the next message waits.
    await until(() => c.spawn.calls.length === 2);
    const queued = await c.request(KERYX_ACP_EXTENSION_METHODS.childSend, { text: "then beta" });
    expect(queued.error).toBeUndefined();
    expect(queued.result).toEqual({ queued: true, position: 1 });
    const waiting = await c.h.waitFor((f) => isManagedUpsert(f) && fleetEvent(f)?.["queued"] === 1);
    expect(fleetEvent(waiting)).toMatchObject({ id: c.runId, turns: 2, status: "running" });
    expect(c.spawn.calls.length).toBe(2);

    c.holds[1]!.open();
    c.holds[2]!.open();
    await c.idleAfter(3);
    expect(c.spawn.calls.length).toBe(3);

    // The operator's words took the channel's path: recorded as `continue` messages of origin `operator`, in order.
    const log = (await c.request(KERYX_ACP_EXTENSION_METHODS.childLog, { limit: 1000 })).result as unknown as LogPage;
    const sent = log.entries.filter((e) => e.text.startsWith("message sent (") && e.text.includes("operator")).map((e) => e.text);
    expect(sent).toEqual(["message sent (continue, operator): use alpha", "message sent (continue, operator): then beta"]);

    const stopped = await c.request(KERYX_ACP_EXTENSION_METHODS.childStop, {});
    expect(stopped.result).toEqual({ state: "stopped" });
    await c.h.end();
  }, T);

  test("AC25 _keryx/child_log pages the record from its end with limit and before, oldest first, and says whether more is left", async () => {
    const c = await connectionWithIdleChild(["NEEDS_CONTEXT", "DONE"]);
    expect((await c.request(KERYX_ACP_EXTENSION_METHODS.childSend, { text: "go on" })).result).toEqual({ started: true, turn: 2 });
    c.holds[1]!.open();
    await c.idleAfter(2);

    const page = async (params: Record<string, unknown>): Promise<LogPage> => {
      const reply = await c.request(KERYX_ACP_EXTENSION_METHODS.childLog, params);
      expect(reply.error).toBeUndefined();
      return reply.result as unknown as LogPage;
    };
    const all = await page({ limit: 1000 });
    expect(all.more).toBe(false);
    expect(all.entries.length).toBeGreaterThanOrEqual(5);
    const seqs = all.entries.map((e) => e.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(all.entries[0]!.text).toBe(`started with the brief: ${BRIEF.title}`);
    for (const entry of all.entries) {
      expect(typeof entry.kind).toBe("string");
      expect(typeof entry.text).toBe("string");
    }

    // The newest two, and that older ones are left.
    const last = await page({ limit: 2 });
    expect(last.entries).toEqual(all.entries.slice(-2));
    expect(last.more).toBe(true);

    // The two before those: `before` is the oldest `seq` already shown.
    const earlier = await page({ before: last.entries[0]!.seq, limit: 2 });
    expect(earlier.entries).toEqual(all.entries.slice(-4, -2));
    expect(earlier.more).toBe(true);

    // Down to the first entry: nothing is left before it.
    const rest = await page({ before: earlier.entries[0]!.seq, limit: 1000 });
    expect(rest.entries).toEqual(all.entries.slice(0, -4));
    expect(rest.more).toBe(false);
    expect((await page({ before: all.entries[0]!.seq, limit: 5 })).entries).toEqual([]);

    // Without a limit the page is the default size; a `before` or `limit` that is not a whole number is ignored.
    expect(await page({})).toEqual(all);
    expect(await page({ before: "x", limit: 0 })).toEqual(all);

    const unknown = await c.request(KERYX_ACP_EXTENSION_METHODS.childLog, { runId: "no-such-run" });
    expect(unknown.result).toMatchObject({ refused: "unknown-child" });
    await c.h.end();
  }, T);
});
