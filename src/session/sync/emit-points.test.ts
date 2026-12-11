// Where the interactive surfaces emit the session-sync signal (flow 526, AC1-AC3).
//
// The readline shell and the agent server are driven for real: `runAgentRepl`
// over injected lines with a scripted provider, and `runAcpServer` in-process
// through the server harness.
//
// The full-screen shell is NOT covered here. `launchTuiAgentShell` has no
// headless seam for a settled turn, and a test that reads its source text is a
// source-text audit, which `src/shell-source-audits.test.ts` admits only with a
// row in the audit inventory. Its three emit points in `src/tui/tui-shell.ts`
// (one `turn-completed`, two `session-finalized`, surface `shell-tui`) are run
// by no test: `signal.test.ts` names that surface, but calls the emitter itself.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ACP_AGENT_METHODS } from "../../acp/protocol";
import { shellHarness, driveTurn, textRound } from "../../acp/shell-profile.test-helpers";
import type { AgentDeps } from "../../commands/agent";
import { runAgentRepl } from "../../commands/shell";
import { CI_ENV_VARS } from "../../capability/external-agents";
import type { JobRegistry } from "../../harness/tool/builtin/background-job-registry";
import type { NormalizedEvent, ProviderDescription, ProviderPort } from "../../harness/provider/types";
import type { MetaprojectPort } from "../../harness/tool/metaproject-port";
import type { SessionLeaseHandle } from "../lease";
import { subscribeSessionSync, type SessionSyncSignal } from "./signal";

const cleanups: (() => void)[] = [];

/** Records every signal until the test ends; the subscriber list is module state. */
function record(): SessionSyncSignal[] {
  const seen: SessionSyncSignal[] = [];
  cleanups.push(subscribeSessionSync((signal) => { seen.push(signal); }));
  return seen;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

/** One text round per call. `midStream` runs after the first delta, before the round ends. */
function textProvider(midStream: () => void = () => {}): { provider: ProviderPort; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      describe: () => DESCRIPTION,
      stream: (_request, opts) => {
        calls += 1;
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "partial " } as NormalizedEvent;
          midStream();
          yield { sequence: 1, attemptId: opts.attemptId, kind: "text_delta", text: "answer" } as NormalizedEvent;
          yield { sequence: 2, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
        })();
      },
    },
  };
}

describe("readline shell (runAgentRepl)", () => {
  const ENV_KEYS = ["KERYX_DATA_DIR", "KERYX_BUS", "KERYX_BUS_POLL_MS", ...CI_ENV_VARS];
  let root: string;
  let cwd: string;
  let savedEnv: Record<string, string | undefined>;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "keryx-sync-emit-"));
    cwd = path.join(root, "repo");
    mkdirSync(cwd, { recursive: true });
    savedEnv = {};
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    savedExitCode = process.exitCode;
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    process.env.KERYX_BUS = "off";
    delete process.env.KERYX_BUS_POLL_MS;
    for (const key of CI_ENV_VARS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    process.exitCode = savedExitCode ?? 0;
    rmSync(root, { recursive: true, force: true });
  });

  function port(): MetaprojectPort {
    return {
      searchCode: async ({ pattern }) => ({ pattern, output: "", isError: false }),
      graphAffected: async ({ target }) => ({ target, affected: [] }),
      graphQuery: async ({ query }) => (query === "orphans" ? { query, orphans: [] } : { query, cycles: [] }),
      memorySearch: async ({ query }) => ({ query, hits: [] }),
      readWiki: async ({ path: p }) => ({ path: p, content: "", isError: false }),
      describeContext: async () => ({ root: cwd, graphNodes: 0, graphEdges: 0, hasWikiIndex: false }),
    };
  }

  function deps(provider: ProviderPort, overrides: Record<string, unknown> = {}): AgentDeps {
    return { providerId: "scripted", modelId: "m", systemInstruction: "sys", provider, tools: [], idSeq: () => randomUUID(), ...overrides } as unknown as AgentDeps;
  }

  /** Drives the real REPL; `interactive` is passed only when given, as a production caller would. */
  function run(
    lines: AsyncIterable<string>,
    agentDeps: AgentDeps,
    opts: { interactive?: boolean; leaseBox?: { current: SessionLeaseHandle | undefined }; enabled?: boolean; closeSlateForSwitch?: () => Promise<void> } = {},
  ): Promise<void> {
    return runAgentRepl(
      lines,
      { printPrompt: () => {}, safeBoundary: undefined, write: () => {}, ...(opts.interactive === undefined ? {} : { interactive: opts.interactive }) },
      agentDeps,
      port(),
      {
        cwd,
        enabled: opts.enabled ?? true,
        ...(opts.leaseBox === undefined ? {} : { leaseBox: opts.leaseBox }),
        ...(opts.closeSlateForSwitch === undefined ? {} : { closeSlateForSwitch: opts.closeSlateForSwitch }),
      },
      undefined,
      undefined,
      undefined,
      path.join(root, "config"),
    );
  }

  async function* linesFrom(...lines: string[]): AsyncIterable<string> {
    for (const line of lines) yield line;
  }

  const sessionDirOf = (lease: SessionLeaseHandle | undefined): string => {
    if (lease === undefined) throw new Error("the REPL holds no session lease");
    return path.dirname(lease.lockPath);
  };

  test("one turn-completed per settled turn, then one session-finalized at /exit, naming the session", async () => {
    const seen = record();
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const model = textProvider();
    let dir = "";
    const afterEachTurn: number[] = [];

    await run((async function* () {
      dir = sessionDirOf(leaseBox.current);
      yield "first question";
      afterEachTurn.push(seen.length);
      yield "second question";
      afterEachTurn.push(seen.length);
      yield "/exit";
    })(), deps(model.provider), { interactive: true, leaseBox });

    expect(model.calls()).toBe(2);
    expect(afterEachTurn).toEqual([1, 2]);
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
    const id = path.basename(dir);
    for (const signal of seen) {
      expect(signal.sessionId).toBe(id);
      expect(signal.sessionDir).toBe(dir);
      expect(signal.surface).toBe("shell-readline");
      expect(signal.runKind).toBe("interactive");
      expect(signal.projectPath.length).toBeGreaterThan(0);
    }
    // The settled turn was already on disk when its signal fired.
    expect(readFileSync(path.join(dir, "archive.jsonl"), "utf8")).toContain("second question");
  });

  test("end of input without /exit also finalizes the session once", async () => {
    const seen = record();
    await run(linesFrom("only question"), deps(textProvider().provider), { interactive: true });
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized"]);
  });

  test("a REPL not declared interactive reports every event as unattended", async () => {
    const seen = record();
    await run(linesFrom("question", "/exit"), deps(textProvider().provider));
    expect(seen.map((signal) => [signal.type, signal.runKind])).toEqual([
      ["turn-completed", "unattended"],
      ["session-finalized", "unattended"],
    ]);
  });

  test("interactive: false is unattended as well", async () => {
    const seen = record();
    await run(linesFrom("question", "/exit"), deps(textProvider().provider), { interactive: false });
    expect(seen.map((signal) => signal.runKind)).toEqual(["unattended", "unattended"]);
  });

  test("no turn-completed while the turn is still streaming, though the store already holds a mid-turn checkpoint", async () => {
    const seen = record();
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const midTurn: { signals: number; checkpointHasPrompt: boolean }[] = [];
    const model = textProvider(() => {
      const archive = readFileSync(path.join(sessionDirOf(leaseBox.current), "archive.jsonl"), "utf8");
      midTurn.push({ signals: seen.length, checkpointHasPrompt: archive.includes("streamed question") });
    });

    await run(linesFrom("streamed question", "/exit"), deps(model.provider), { interactive: true, leaseBox });

    // The store was written during the turn (a history-change checkpoint), and no signal had fired.
    expect(midTurn).toEqual([{ signals: 0, checkpointHasPrompt: true }]);
    expect(seen.filter((signal) => signal.type === "turn-completed")).toHaveLength(1);
  });

  test("a throwing subscriber and a never-settling one neither fail nor hang the turn", async () => {
    const order: string[] = [];
    cleanups.push(subscribeSessionSync(() => { order.push("throwing"); throw new Error("subscriber failed"); }));
    cleanups.push(subscribeSessionSync(() => { order.push("hanging"); return new Promise<void>(() => {}); }));
    const seen = record();
    const model = textProvider();

    await run(linesFrom("first", "second", "/exit"), deps(model.provider), { interactive: true });

    // The REPL finished both turns and its shutdown; the subscriber after the two bad ones got every event.
    expect(model.calls()).toBe(2);
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
    expect(order).toEqual(["throwing", "hanging", "throwing", "hanging", "throwing", "hanging"]);
    expect(process.exitCode ?? 0).toBe(savedExitCode ?? 0);
  });

  test("/new finalizes the outgoing session, and later events name the new one", async () => {
    const seen = record();
    await run(linesFrom("before the switch", "/new", "after the switch", "/exit"), deps(textProvider().provider), { interactive: true });

    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized", "turn-completed", "session-finalized"]);
    const [firstTurn, firstEnd, secondTurn, secondEnd] = seen;
    expect(firstEnd?.sessionId).toBe(firstTurn?.sessionId ?? "missing");
    expect(secondEnd?.sessionId).toBe(secondTurn?.sessionId ?? "missing");
    expect(secondTurn?.sessionId).not.toBe(firstTurn?.sessionId);
    expect(existsSync(secondTurn?.sessionDir ?? "")).toBe(true);
  });

  test("a /new that is refused while the outgoing session closes does not finalize the session it keeps", async () => {
    const seen = record();
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const atSwitch: { signals: number; dir: string }[] = [];
    let closes = 0;

    await run(linesFrom("before the switch", "/new", "after the refused switch", "/exit"), deps(textProvider().provider), {
      interactive: true,
      leaseBox,
      closeSlateForSwitch: async () => {
        closes += 1;
        atSwitch.push({ signals: seen.length, dir: sessionDirOf(leaseBox.current) });
        throw new Error("the slate could not be closed");
      },
    });

    expect(closes).toBe(1);
    // The session stayed: both turns and the one finalizer name it, and nothing finalized it at the refused switch.
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
    expect(atSwitch).toEqual([{ signals: 1, dir: seen[0]?.sessionDir ?? "missing" }]);
    expect(new Set(seen.map((signal) => signal.sessionId)).size).toBe(1);
  });

  test("a slash command is not a turn: only the finalizer signals", async () => {
    const seen = record();
    await run(linesFrom("/help", "/exit"), deps(textProvider().provider), { interactive: true });
    expect(seen.map((signal) => signal.type)).toEqual(["session-finalized"]);
  });

  test("with sessions off nothing is emitted", async () => {
    const seen = record();
    const model = textProvider();
    await run(linesFrom("question", "/exit"), deps(model.provider), { interactive: true, enabled: false });
    expect(model.calls()).toBe(1);
    expect(seen).toEqual([]);
  });

  test("a task-notification wake that settles a turn emits turn-completed too", async () => {
    const seen = record();
    let onCompletion: (() => void) | undefined;
    let pending = false;
    let drained = 0;
    const jobRegistry = {
      onCompletion: (cb: () => void) => { onCompletion = cb; },
      drainUndelivered: () => {
        if (!pending) return [];
        pending = false;
        drained += 1;
        return [{ jobId: `job-${drained}`, status: "completed" as const, startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000, output: "done" }];
      },
    } as unknown as JobRegistry;
    const model = textProvider();
    const queue: string[] = [];
    let wake: (() => void) | undefined;
    const lines = (async function* (): AsyncGenerator<string> {
      for (;;) {
        while (queue.length > 0) yield queue.shift() as string;
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    })();
    const waitUntil = async (check: () => boolean, what: string): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    const done = run(lines, deps(model.provider, { jobRegistry }), { interactive: true });
    // No line is typed: fire until the idle REPL has taken one completion.
    await waitUntil(() => {
      if (drained >= 1) return true;
      pending = true;
      onCompletion?.();
      return false;
    }, "the idle wake to be taken");
    await waitUntil(() => seen.length >= 1, "the wake's turn to settle");
    expect(model.calls()).toBe(1);
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed"]);

    queue.push("/exit");
    wake?.();
    await done;
    expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized"]);
  });
});

describe("agent server", () => {
  test("shell profile: turn-completed after a prompt and session-finalized when the connection ends, surface desktop", async () => {
    const seen = record();
    const h = shellHarness({ rounds: [textRound("first answer"), textRound("second answer")] });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      expect(seen).toEqual([]);

      const first = await driveTurn(h, sessionId, "first question");
      expect(first.reply.error).toBeUndefined();
      expect(seen.map((signal) => signal.type)).toEqual(["turn-completed"]);

      await driveTurn(h, sessionId, "second question");
      expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed"]);

      await h.end();
      expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
      for (const signal of seen) {
        expect(signal.sessionId).toBe(sessionId);
        expect(path.basename(signal.sessionDir)).toBe(sessionId);
        expect(signal.sessionDir.startsWith(path.join(h.projectDir, "data"))).toBe(true);
        expect(signal.surface).toBe("desktop");
        expect(signal.runKind).toBe("interactive");
      }
      expect(readFileSync(path.join(seen[0]?.sessionDir ?? "", "archive.jsonl"), "utf8")).toContain("second question");
    } finally {
      await h.end();
      rmSync(h.projectDir, { recursive: true, force: true });
    }
  });

  test("shell profile: a throwing and a never-settling subscriber do not fail the prompt", async () => {
    cleanups.push(subscribeSessionSync(() => { throw new Error("subscriber failed"); }));
    cleanups.push(subscribeSessionSync(() => new Promise<void>(() => {})));
    const seen = record();
    const h = shellHarness({ rounds: [textRound("answer")] });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { reply } = await driveTurn(h, sessionId, "question");
      expect(reply.error).toBeUndefined();
      expect(reply.result?.["stopReason"]).toBe("end_turn");
      await h.end();
      expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized"]);
    } finally {
      await h.end();
      rmSync(h.projectDir, { recursive: true, force: true });
    }
  });

  test("shell profile: a session whose open failed is given back without session-finalized", async () => {
    const seen = record();
    // The open fails once the session exists: the first identifier asked for after its directory was made.
    let sessionsRoot = "";
    let failed = false;
    const idSeq = (): string => {
      if (!failed && sessionsRoot.length > 0 && existsSync(sessionsRoot)) {
        failed = true;
        throw new Error("fixture: the open fails here");
      }
      return randomUUID();
    };
    const h = shellHarness({ serverOptions: { idSeq } });
    sessionsRoot = path.join(h.projectDir, "data", "sessions");
    try {
      await h.initialize();
      const id = h.request(ACP_AGENT_METHODS.sessionNew, { cwd: h.projectDir, mcpServers: [] });
      const reply = await h.waitFor((f) => f.id === id);

      // The open was refused after the session had been created and leased.
      expect(failed).toBe(true);
      expect(reply.result).toBeUndefined();
      expect(reply.error).toBeDefined();
      const created = readdirSync(sessionsRoot).flatMap((key) => readdirSync(path.join(sessionsRoot, key)));
      expect(created.filter((name) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(name))).toHaveLength(1);
      await h.end();
      expect(seen).toEqual([]);
    } finally {
      await h.end();
      rmSync(h.projectDir, { recursive: true, force: true });
    }
  });

  test("editor profile: a prompt and the end of the connection emit nothing", async () => {
    const seen = record();
    const h = shellHarness({ profile: "editor", rounds: [textRound("answer")] });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { reply } = await driveTurn(h, sessionId, "question");
      expect(reply.error).toBeUndefined();
      // The turn ran to its end: the empty list below is not the silence of a prompt that never completed.
      expect(reply.result?.["stopReason"]).toBe("end_turn");
      await h.end();
      expect(seen).toEqual([]);
    } finally {
      await h.end();
      rmSync(h.projectDir, { recursive: true, force: true });
    }
  });
});
