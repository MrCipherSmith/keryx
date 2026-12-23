import { spendLinesOf } from "../assistant/spend.test-helpers";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { callDiagnostics } from "../lib/call-diagnostics";
import { randomUUID } from "node:crypto";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { makeProvider } from "../harness/provider/make-provider";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { busLeasesFromClient, readlineAgentHelpText, runAgentRepl } from "./shell";
import { waitForRecovery, type AgentDeps, type InteractiveRecovery } from "./agent";
import { makeDeps, okReply, scriptedProvider as recoveryProvider } from "./agent.test-helpers";
import type { ShellEvent, ShellEventSink } from "./shell-events";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import type { ShellSessionOpts } from "./shell-types";
import type { BusClient } from "../bus/client";
import { openLeasedSession, type SessionLeaseHandle, type SessionLeaseOwner } from "../session/lease";
import { acquireLeaseSync } from "../lib/fs";
import { resolveBusRoot } from "../bus/paths";
import { createPauseLease, resumePauseLease } from "../bus/pause";
import { CI_ENV_VARS } from "../capability/external-agents";
import { loadShellPermissions } from "../lib/shell-permissions";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { ToolRisk } from "../harness/tool/types";
import { createAskUserTool } from "../harness/tool/builtin/ask-user-tool";
import { operatorDenied, recordOperatorDenial } from "../review/review-system";
import type { JobRegistry } from "../harness/tool/builtin/background-job-registry";
import type { NormalizedEvent, ProviderDescription, ProviderPort } from "../harness/provider/types";

// Flow 277 (shell god-file split, P2). Behavioural tests for `runAgentRepl` —
// the readline agent loop in `shell.ts`.
//
// Until flow 277 this function was unexported and wrote straight to
// `process.stdout`, so nothing could drive it. Its own doc comment said "NOT
// unit-tested", and a dozen `describe` blocks in `shell.test.ts` cited exactly
// that when they asserted over this file's source TEXT instead — against a
// window (`slice(indexOf("async function runAgentRepl("), indexOf("if
// (agentMode) {"))`) that runs 1,080 lines past the end of the function and
// swallows most of `shellCommand`. See
// `docs/requirements/keryx-shell-split/source-text-audit-inventory.md`.
//
// The two seams that made this file possible are an `export` keyword and
// `rich.write`; neither changes what production does.

let root: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-repl-"));
  cwd = path.join(root, "repo");
  Bun.spawnSync(["mkdir", "-p", cwd]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A `MetaprojectPort` that answers everything inertly (mirrors `agent-approval-context.test.ts`). */
function fakePort(overrides: Partial<MetaprojectPort> = {}): MetaprojectPort {
  return {
    searchCode: async ({ pattern }) => ({ pattern, output: "", isError: false }),
    graphAffected: async ({ target }) => ({ target, affected: [] }),
    graphQuery: async ({ query }) => (query === "orphans" ? { query, orphans: [] } : { query, cycles: [] }),
    memorySearch: async ({ query }) => ({ query, hits: [] }),
    readWiki: async ({ path: p }) => ({ path: p, content: "", isError: false }),
    describeContext: async () => ({ root: cwd, graphNodes: 0, graphEdges: 0, hasWikiIndex: false }),
    ...overrides,
  };
}

/**
 * Minimal `AgentDeps`. Every test here types a slash command and then `/exit`,
 * so the turn driver is never reached and the provider is never called — a
 * provider that throws would prove it, and `no model call` below does.
 */
function fakeDeps(overrides: Record<string, unknown> = {}): AgentDeps {
  return {
    providerId: "scripted",
    modelId: "m",
    systemInstruction: "sys",
    provider: {
      complete: () => {
        throw new Error("the provider must not be reached by a slash command");
      },
    },
    ...overrides,
  } as unknown as AgentDeps;
}

async function* linesFrom(...lines: string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

/**
 * Drives the real REPL over `lines` and returns everything it rendered.
 *
 * `configDir` ALWAYS defaults to a directory inside this test's temp root,
 * never to `undefined`. `undefined` means "the operator's real config dir"
 * (`keryxConfigDir()` -> `~/.local/share/keryx/auth.json`), and `/reasoning`
 * persists through `saveShellConfig`, so a test that omitted it would read —
 * and write — the machine's own settings. That is not hypothetical: the first
 * draft of these tests reported `Reasoning effort: high (global)` because it
 * was resolving against shared state.
 */
async function repl(
  lines: string[],
  opts: {
    deps?: AgentDeps;
    port?: MetaprojectPort;
    session?: Partial<ShellSessionOpts>;
    configDir?: string;
    /** Flow 354 (L-15) — see `runAgentRepl`'s own `rich.onCompletionWaitersSize` doc. */
    onCompletionWaitersSize?: (size: number) => void;
    recovery?: InteractiveRecovery;
    signal?: AbortSignal;
    events?: ShellEventSink;
  } = {},
): Promise<string> {
  const out: string[] = [];
  await runAgentRepl(
    linesFrom(...lines),
    {
      printPrompt: () => {},
      safeBoundary: undefined,
      write: (s) => out.push(s),
      ...(opts.recovery === undefined ? {} : { recovery: opts.recovery }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.onCompletionWaitersSize !== undefined
        ? { onCompletionWaitersSize: opts.onCompletionWaitersSize }
        : {}),
    },
    opts.deps ?? fakeDeps(),
    opts.port ?? fakePort(),
    // `enabled: false` skips session persistence — the documented test default
    // on `ShellSessionOpts`.
    { cwd, enabled: false, ...opts.session },
    undefined,
    undefined,
    opts.events,
    opts.configDir ?? path.join(root, "config"),
  );
  return out.join("");
}

// ---------------------------------------------------------------------------
// Below: a scripted `ProviderPort` and a minimal `InteractiveTool`, so a
// "chat line" can actually reach a tool call and its approval prompt (the
// SAME technique `agent-permission-mode.test.ts` uses against `runAgentTurn`
// directly — reused here one layer up, against the readline REPL that
// constructs `agentIo.requestApproval` and decides what to persist).
// ---------------------------------------------------------------------------

const TOOL_CALL_DESCRIPTION: ProviderDescription = {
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

/** One round with a single tool call, then a final text round — mirrors `agent-permission-mode.test.ts`'s `callScript`. */
function toolCallProvider(tool: string, input: string): ProviderPort {
  const rounds: Partial<NormalizedEvent>[][] = [
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: tool },
      { kind: "tool_call_end", toolCallId: "c1", input },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: "done" }, { kind: "model_end" }],
  ];
  let call = 0;
  return {
    describe: () => TOOL_CALL_DESCRIPTION,
    stream: (_request, opts) => {
      const events = rounds[call] ?? [{ kind: "text_delta", text: "done" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

/**
 * A text-only, single-round provider that counts how many times `.stream()`
 * was called — i.e. how many turns actually reached the model. Mirrors
 * `toolCallProvider`'s event shape exactly (including `attemptId`): the
 * first hand-written attempt at this omitted it and the driver read that as
 * "never finishing", looping `.stream()` up to the 40-round cap instead of
 * completing in one call — the PROBE that caught it is worth keeping as a
 * comment, since it is not the kind of mistake source text could show.
 */
function textOnlyProvider(text: string): { provider: ProviderPort; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      describe: () => TOOL_CALL_DESCRIPTION,
      stream: (_request, opts) => {
        calls += 1;
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text } as NormalizedEvent;
          yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
        })();
      },
    },
  };
}

/** A no-op `shell_exec`-shaped tool: enough to let the approval gate run without touching a real shell. */
function fakeShellExecTool(risk: ToolRisk = "shell"): InteractiveTool {
  return {
    definition: {
      name: "shell_exec",
      description: "test tool",
      inputSchema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
        additionalProperties: false,
      },
      risk,
    },
    invoke: async () => ({ output: "ran", isError: false }),
  };
}

// ---------------------------------------------------------------------------
// Flow 275 T8/F3 (specification §4.3, §4.4) — held-turn wiring, the
// completion-wake held gate, and the busLeases join-success rebuild need a
// REAL joined `BusClient`: `isHeld()` reads `bus?.leaseView().held()`, a
// value only a genuine join ever sets, and the join itself is gated on
// `sessionsOn && live !== undefined` — a real, if hermetic, session. Unlike
// every other test in this file, the test needs to ACT (create/refresh/
// release a pause lease) WHILE the REPL is mid-session, between two lines —
// `repl()`'s fixed `linesFrom` array cannot do that. `runningRepl` below
// drives the SAME real `runAgentRepl` over a push-based queue instead, and
// exposes the `busBox` seam `ShellSessionOpts` already has in production (the
// CLI's own `/bus` handling needs the live client too) so the test can wait
// for the join and then act on the EXACT `BusClient` instance `isHeld()`
// reads — no new production seam, no fake bus.
// ---------------------------------------------------------------------------

const BUS_ENV_KEYS = ["KERYX_DATA_DIR", "KERYX_BUS", "KERYX_BUS_POLL_MS", ...CI_ENV_VARS];

function git(dir: string, ...args: string[]): void {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: dir,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "keryx test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "keryx test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`);
  }
}

/** Polls until `check()` is true. Never a fixed sleep — the join/refresh timing is real I/O. */
async function waitUntil(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A `lines: AsyncIterable<string>` the test can keep pushing to WHILE `runAgentRepl` is reading it. */
function lineQueue(): { lines: AsyncIterable<string>; push: (line: string) => void } {
  const pending: string[] = [];
  let wake: (() => void) | undefined;
  return {
    push: (line: string) => {
      pending.push(line);
      const w = wake;
      wake = undefined;
      w?.();
    },
    lines: (async function* (): AsyncGenerator<string> {
      for (;;) {
        while (pending.length > 0) {
          yield pending.shift() as string;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    })(),
  };
}

/**
 * A `JobRegistry` whose `.onCompletion` callback the test can fire directly —
 * no real background process needed.
 *
 * Each `fire()` arms exactly ONE completion; `drainUndelivered()` hands it
 * out once and reports `[]` until the NEXT `fire()` — mirroring the real
 * registry's own documented contract ("marks observed IN THE SAME
 * synchronous step, so a concurrent or replayed drain returns nothing
 * twice"). The first version of this fake always returned the same
 * completion regardless of drain count, and it produced a real bug worth
 * keeping the story of: `runAgentTurnCore`'s per-round drain (`agent.ts:
 * 2715`) found "new" work at the end of every round IT caused, so a SINGLE
 * `fire()` call fed a self-sustaining loop of task-notification rounds that
 * never terminated on its own — only an operator line's line winning a race
 * against it stopped the spam. Proof that this fake's contract matters, not
 * just its call signature.
 */
function fakeJobRegistry(): { registry: JobRegistry; fire: () => void; drained: () => number } {
  let onCompletion: (() => void) | undefined;
  let pending = false;
  let jobCounter = 0;
  return {
    // How many completions the REPL has actually taken. A poll that fires until
    // the model is called can fire a second time in the gap between the drain
    // and the model call, which queues a second notification turn; firing until
    // the first drain is what "one completion" means.
    drained: () => jobCounter,
    registry: {
      onCompletion: (cb: () => void) => {
        onCompletion = cb;
      },
      drainUndelivered: () => {
        if (!pending) return [];
        pending = false;
        jobCounter += 1;
        return [
          {
            jobId: `job-${jobCounter}`,
            status: "completed" as const,
            startedAt: "2026-01-01T00:00:00.000Z",
            endedAt: "2026-01-01T00:00:01.000Z",
            durationMs: 1000,
            output: "done",
          },
        ];
      },
    } as unknown as JobRegistry,
    fire: () => {
      pending = true;
      onCompletion?.();
    },
  };
}

/** Drives the real REPL over a queue the test can keep pushing to, with a REAL bus join (`sessionOpts.enabled: true`). */
function runningRepl(opts: { deps: AgentDeps; configDir?: string; leaseBox?: { current: SessionLeaseHandle | undefined } }): {
  push: (line: string) => void;
  output: () => string;
  prompts: () => number;
  busBox: { current: BusClient | undefined };
  done: Promise<void>;
} {
  const q = lineQueue();
  const out: string[] = [];
  let prompts = 0;
  const busBox: { current: BusClient | undefined } = { current: undefined };
  const done = runAgentRepl(
    q.lines,
    { printPrompt: () => { prompts += 1; }, safeBoundary: undefined, write: (s) => out.push(s) },
    opts.deps,
    fakePort(),
    { cwd, enabled: true, busBox, ...(opts.leaseBox !== undefined ? { leaseBox: opts.leaseBox } : {}) },
    undefined,
    undefined,
    undefined,
    opts.configDir ?? path.join(root, "config"),
  );
  return { push: q.push, output: () => out.join(""), prompts: () => prompts, busBox, done };
}

describe("flow 275 T8/F3 — held-turn wiring, the completion-wake held gate, and busLeases (was three source-text audits)", () => {
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {};
    for (const key of BUS_ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    delete process.env.KERYX_BUS;
    delete process.env.KERYX_BUS_POLL_MS;
    for (const key of CI_ENV_VARS) delete process.env[key];
    writeFileSync(path.join(cwd, "README.md"), "x\n", "utf8");
    git(cwd, "init", "-q", "-b", "main");
    git(cwd, "add", ".");
    git(cwd, "commit", "-q", "-m", "initial");
  });

  afterEach(() => {
    for (const key of BUS_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  /** A "turns" or "git-publish" pause lease held by a fabricated peer, targeting @all (so it applies to whatever instance joins). */
  async function holdLease(
    scope: "turns" | "git-publish",
    reason: string,
  ): Promise<{ leaseId: string; busRoot: string }> {
    const { root: busRoot } = await resolveBusRoot(cwd);
    const lease = await createPauseLease(busRoot, {
      holder: { instanceId: randomUUID(), name: "peer", origin: "cli" },
      toLabel: "@all",
      scope,
      reason,
    });
    return { leaseId: lease.leaseId, busRoot };
  }

  test("busLeasesFromClient adapts a full PauseLease down to {name, reason} — the adapter itself needs no REPL at all", () => {
    // Replaces the first assertion of the old "busLeases wiring" source-text
    // audit outright: the adapter has been exported all along
    // (`shell.ts:289`), so the "does it exist with this shape" question is
    // answerable by calling it, not by reading its source.
    const fakeBus = {
      leaseView: () => ({
        appliesToMe: (scope: string) => scope === "git-publish",
        appliesToMeLease: (scope: string) =>
          scope === "git-publish"
            ? { holder: { name: "alice" }, reason: "cutting the release" }
            : undefined,
      }),
    } as unknown as BusClient;
    const adapted = busLeasesFromClient(fakeBus);
    expect(adapted.appliesToMe("git-publish")).toBe(true);
    expect(adapted.appliesToMe("turns")).toBe(false);
    expect(adapted.heldBy?.("git-publish")).toEqual({ name: "alice", reason: "cutting the release" });
  });

  test("a line held after the lease was lost is kept in a new session once it runs", async () => {
    const exitCode = process.exitCode;
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const session = runningRepl({
      deps: fakeDeps({ provider: textOnlyProvider("ran it").provider, tools: [], idSeq: () => randomUUID() }),
      leaseBox,
    });
    await waitUntil(() => session.busBox.current !== undefined, "the bus join to settle");
    const { leaseId, busRoot } = await holdLease("turns", "cutting a release");
    await session.busBox.current?.leaseView().refresh();
    const lease = leaseBox.current;
    if (lease === undefined) throw new Error("expected initial lease");
    rmSync(lease.lockPath, { recursive: true, force: true });
    const at = new Date().toISOString();
    const rival = acquireLeaseSync(lease.lockPath, {
      schemaVersion: 1, token: randomUUID(), pid: process.pid, host: hostname(),
      instanceId: randomUUID(), name: null, acquiredAt: at, heartbeatAt: at,
    } satisfies SessionLeaseOwner, { staleMs: 60_000 });
    if (!rival.ok) throw new Error("expected successor lease");
    const notices = (): number => session.output().split("Not saved: another shell took this session over").length - 1;
    try {
      session.push("held question");
      await waitUntil(() => session.output().includes("Your line is queued"), `the line to be held\n${session.output()}`);
      expect(session.output()).not.toContain("ran it");
      await resumePauseLease(busRoot, { leaseId, by: { instanceId: randomUUID(), name: "peer", origin: "cli" } });
      await session.busBox.current?.leaseView().refresh();
      session.push("");
      await waitUntil(() => session.output().includes("ran it"), `the held line to run\n${session.output()}`);
      session.push("/exit");
      await session.done;
      expect(notices()).toBe(0);
      expect(session.output().split("kept in a new session")).toHaveLength(2);
      const sessionsDir = path.dirname(path.dirname(lease.lockPath));
      const holding = readdirSync(sessionsDir).filter((name) => {
        const archive = path.join(sessionsDir, name, "archive.jsonl");
        return existsSync(archive) && readFileSync(archive, "utf8").includes("held question");
      });
      expect(holding).toHaveLength(1);
      expect(holding[0]).not.toBe(path.basename(path.dirname(lease.lockPath)));
    } finally {
      rival.handle.release();
      // A shell that lost its lease reports a failed shutdown; that is not this test run's result.
      process.exitCode = exitCode ?? 0;
    }
  });

  test("a real bus join threads busLeases onto deps: a git-publish lease from ANOTHER peer reaches the approval prompt", async () => {
    // Replaces the second half of the old audit — "the join-success rebuild
    // folds busLeases: busLeasesFromClient(joined) onto deps" — which could
    // only be read as source text before (`runAgentRepl` builds `bus` from a
    // real `joinBus()` call with no injection point). Proven here through a
    // REAL join: a lease created by a DIFFERENT instance, over the SAME bus
    // root the join resolves to, must change what the operator sees when
    // asked to approve a `git push` — proof that `deps.busLeases` was wired
    // from the live `BusClient`, not left unset (the pre-flow-275 default).
    const session = runningRepl({
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [fakeShellExecTool()],
        provider: toolCallProvider("shell_exec", JSON.stringify({ command: "git push origin main" })),
      } as unknown as AgentDeps,
    });
    await waitUntil(() => session.busBox.current !== undefined, "the bus join to settle");
    await holdLease("git-publish", "cutting a release");
    await session.busBox.current?.leaseView().refresh();

    session.push("please push my changes");
    await waitUntil(
      () => /a git-publish lease applies/.test(session.output()),
      `the publish-lease hint in the approval prompt\n${session.output()}`,
    );
    // Distinguishes "the hint is real" from "any prompt would do": a plain,
    // non-publish command approved the same way never shows this hint (see
    // the boundary test below, which proves the negative directly).
    expect(session.output()).toContain("Run: git push origin main");
    session.push("n"); // deny, so the turn ends cleanly
    session.push("/exit");
    await session.done;
  });

  test("BOUNDARY — the same approval prompt, no lease: no publish-lease hint", async () => {
    const session = runningRepl({
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [fakeShellExecTool()],
        provider: toolCallProvider("shell_exec", JSON.stringify({ command: "git push origin main" })),
      } as unknown as AgentDeps,
    });
    await waitUntil(() => session.busBox.current !== undefined, "the bus join to settle");
    // No lease created this time — same command, same bus, no peer holding it.
    session.push("please push my changes");
    await waitUntil(
      () => session.output().includes("Run: git push origin main"),
      `the approval prompt\n${session.output()}`,
    );
    expect(session.output()).not.toContain("a git-publish lease applies");
    session.push("n");
    session.push("/exit");
    await session.done;
  });

  test("F3 — a task-completion wake is gated by isHeld() BEFORE the auto-wake cap: no turn starts, and the budget is not spent", async () => {
    // Replaces "flow 275 F3 — completion-wake held gate". `deps.jobRegistry`
    // is a plain injected field (like `busLeases`), so the completion source
    // needs no real background process — only `isHeld()` needs to be real,
    // which is why this shares the bus-join harness above instead of using
    // the plain `repl()` helper.
    const jobs = fakeJobRegistry();
    const model = textOnlyProvider("done");
    const session = runningRepl({
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [],
        jobRegistry: jobs.registry,
        provider: model.provider,
      } as unknown as AgentDeps,
    });
    await waitUntil(() => session.busBox.current !== undefined, "the bus join to settle");
    await holdLease("turns", "reviewing the merge");
    await session.busBox.current?.leaseView().refresh();

    // Fire repeatedly (a no-op once nobody is listening) until the loop is
    // actually sitting at its completion race — there is a real window,
    // after the join settles and before the loop's first read, where firing
    // once would be lost. Once the notice appears, stop: firing again would
    // just be a second, indistinguishable no-op.
    await waitUntil(() => {
      jobs.fire();
      return session.output().includes("The finished task will be reported once the lease ends");
    }, `the held-completion notice\n${session.output()}`);
    // Give a (wrongly-started) turn a further window to appear before
    // asserting its absence — the notice alone only proves the branch was
    // reached, not that it stopped there.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(model.calls()).toBe(0);

    session.push("/exit");
    await session.done;
  });

  test("BOUNDARY — once released, the SAME completion wakes a turn (proves the gate, not a permanently-disabled wake)", async () => {
    const jobs = fakeJobRegistry();
    const model = textOnlyProvider("done");
    const session = runningRepl({
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [],
        jobRegistry: jobs.registry,
        provider: model.provider,
      } as unknown as AgentDeps,
    });
    await waitUntil(() => session.busBox.current !== undefined, "the bus join to settle");
    // No lease this time — a completion with nobody held wakes a turn. Fire
    // repeatedly for the same reason as the held test above: the loop may
    // not yet be at its completion race the first time this runs. `>= 1`,
    // not `=== 1`: the driver may take a harmless extra round even for a
    // text-only reply (unrelated to held-gating, which is what this proves),
    // and asserting the exact count would just make the test fragile against
    // that.
    await waitUntil(() => {
      jobs.fire();
      return model.calls() >= 1;
    }, `a turn to start\n${session.output()}`);

    session.push("/exit");
    await session.done;
  });
});

describe("flow 265 AC7/AC8 — readline wakes on a task completion (was a source-text audit)", () => {
  // Unlike the describe above, none of these need a real bus — `KERYX_BUS=off`
  // so `isHeld()` is unconditionally false and the completion race is the
  // only mechanism under test. `runningRepl`'s push-based queue is still
  // needed: firing a completion between two pushed lines is exactly the
  // "between two lines" timing the plain `repl()` helper cannot do.
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {};
    for (const key of BUS_ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    process.env.KERYX_BUS = "off";
    delete process.env.KERYX_BUS_POLL_MS;
    for (const key of CI_ENV_VARS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of BUS_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  /** Echoes back the last history message's content — lets a test tell an operator's turn apart from a task-notification's. */
  function echoProvider(): { provider: ProviderPort; texts: () => string[] } {
    const texts: string[] = [];
    return {
      texts: () => texts,
      provider: {
        describe: () => TOOL_CALL_DESCRIPTION,
        stream: (request, opts) => {
          const last = request.messages.at(-1);
          texts.push(typeof last?.content === "string" ? last.content : JSON.stringify(last?.content));
          return (async function* (): AsyncGenerator<NormalizedEvent> {
            yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "ok" } as NormalizedEvent;
            yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
          })();
        },
      },
    };
  }

  test("a finished background task wakes an IDLE repl with no keystroke, and the turn is marked as a task-notification, not an operator line", async () => {
    // Replaces the "gets a completion subscription" and "races the next
    // input line against the next completion" rows: the OLD audit could only
    // see `.onCompletion(` and `Promise.race` as substrings. This drives a
    // real idle wait — no line is ever pushed — and proves the wake happens
    // anyway, through the SAME turn machinery an operator line uses, but
    // with the model-visible content `buildTaskNotification` produces
    // (`task_id="..."`), never the empty string a task-notification turn
    // is actually run with.
    const jobs = fakeJobRegistry();
    const model = echoProvider();
    const session = runningRepl({
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [],
        jobRegistry: jobs.registry,
        provider: model.provider,
      } as unknown as AgentDeps,
    });
    await waitUntil(() => session.output().includes("bus: off"), "session setup to finish");

    // Check-THEN-fire, not fire-then-check: with an in-process fake provider
    // that resolves in the same tick, firing again on the very poll that
    // just observed success would start a SECOND, unwanted notification
    // turn before "hello there" ever got a chance to run — which is exactly
    // the failure this comment is warning the next editor away from
    // reintroducing.
    // Fire until the REPL has taken ONE completion, then stop: firing until
    // the model is called left a window between the drain and the model call
    // in which a second fire queued a second notification turn ahead of the
    // operator's line (seen on slow CI runners, flows 354 and 356).
    await waitUntil(() => {
      if (jobs.drained() >= 1) return true;
      jobs.fire();
      return false;
    }, `the idle wake to be taken\n${session.output()}`);
    await waitUntil(() => model.texts().length >= 1, `the idle wake to reach the model\n${session.output()}`);
    expect(model.texts()[0]).toContain('task_id="job-1"');

    // BOUNDARY — an operator line's own turn carries the TYPED text, not a
    // notification: proves the two paths are distinguishable, not that
    // "some text" always contains a task id.
    session.push("hello there");
    await waitUntil(() => model.texts().length >= 2, `the operator's own turn\n${session.output()}`);
    expect(model.texts()[1]).toBe("hello there");

    session.push("/exit");
    await session.done;
  });

  test("consecutive auto-wakes are capped, and an operator line resets the counter", async () => {
    // Replaces "consecutive auto-wakes are capped and the counter is reset
    // by operator input" — the old audit could only see `resolveMaxAutoWake`
    // and a `= 0` reset as substrings, which cannot tell "resets" from
    // "assigns 0 once at declaration". `KERYX_SHELL_MAX_AUTO_WAKE=1` (a real,
    // already-injectable env var — not a new seam) keeps this deterministic
    // and fast instead of driving the default cap of 5.
    const savedCap = process.env.KERYX_SHELL_MAX_AUTO_WAKE;
    process.env.KERYX_SHELL_MAX_AUTO_WAKE = "1";
    let session: ReturnType<typeof runningRepl> | undefined;
    try {
      const jobs = fakeJobRegistry();
      const model = textOnlyProvider("ok");
      session = runningRepl({
        deps: {
          providerId: "s",
          modelId: "m",
          systemInstruction: "sys",
          idSeq: () => randomUUID(),
          tools: [],
          jobRegistry: jobs.registry,
          provider: model.provider,
        } as unknown as AgentDeps,
      });
      await waitUntil(() => session!.output().includes("bus: off"), "session setup to finish");

      // Stop firing as soon as the completion is drained; otherwise polling
      // can feed the turn's per-round drain instead of reaching the idle cap.
      await waitUntil(() => {
        if (jobs.drained() >= 1) return true;
        jobs.fire();
        return false;
      }, "the first auto-wake to be taken");
      await waitUntil(() => session!.prompts() >= 1, "the first auto-wake to finish");
      // Second completion, right after: the cap is now spent.
      await waitUntil(() => {
        if (session!.output().includes("automatic wakes are capped")) return true;
        jobs.fire();
        return false;
      }, `the cap notice\n${session.output()}`);
      const callsAtCap = model.calls();

      // An operator line resets the counter — proven by a FURTHER completion
      // being allowed through afterwards, not merely by the reset assignment
      // existing somewhere in the source.
      const promptsAtCap = session.prompts();
      session.push("hi");
      await waitUntil(() => session!.prompts() > promptsAtCap, "the operator's own turn to finish");
      expect(model.calls()).toBeGreaterThan(callsAtCap);
      const callsAfterOperatorTurn = model.calls();
      const drainsAfterOperatorTurn = jobs.drained();
      await waitUntil(() => {
        if (jobs.drained() > drainsAfterOperatorTurn) return true;
        jobs.fire();
        return false;
      }, "a completion to wake again after the reset");
      await waitUntil(() => model.calls() > callsAfterOperatorTurn, "the reset wake to reach the model");

      session.push("/exit");
      await session.done;
    } finally {
      if (session !== undefined) {
        session.push("/exit");
        await session.done;
      }
      if (savedCap === undefined) delete process.env.KERYX_SHELL_MAX_AUTO_WAKE;
      else process.env.KERYX_SHELL_MAX_AUTO_WAKE = savedCap;
    }
  });
});

describe("flow 173 AC7 — runAgentRepl sweeps background jobs on real session exit, not /new|/clear (was a source-text audit)", () => {
  // The old audit counted occurrences of the literal
  // `"await deps.sweepBackgroundJobs?.();"` in a WIDE slice of source text
  // (`runAgentRepl`'s start to `if (agentMode) {` — 1,080 lines past the
  // function's real end, per the inventory) and asserted it appeared exactly
  // twice, in windows anchored on other literals. None of that can tell
  // whether the hook fires FOR REAL on EOF/`/exit`, or whether `/new`
  // wrongly sweeps a job that (AC9) must survive it. This calls the real
  // hook, three ways, and checks nothing else needed converting: the
  // `agentModeBranch`-scoped rows in the same audit (declaring the registry,
  // threading it into `buildInteractiveAgentTools`, building the
  // `sweepBackgroundJobs` field) are `shellCommand`'s CLI setup code, OUTSIDE
  // `runAgentRepl` (they run BEFORE its call, not reachable through `repl()`
  // at all) — left as source text, out of `runAgentRepl`'s reach.
  test("EOF sweeps background jobs", async () => {
    let swept = 0;
    await repl([], { deps: fakeDeps({ sweepBackgroundJobs: async () => { swept += 1; } }) });
    expect(swept).toBe(1);
  });

  test("/exit sweeps background jobs", async () => {
    let swept = 0;
    await repl(["/exit"], { deps: fakeDeps({ sweepBackgroundJobs: async () => { swept += 1; } }) });
    expect(swept).toBe(1);
  });

  test("BOUNDARY — /new does NOT sweep (AC9: a background job survives /new, only real exit sweeps it)", async () => {
    let swept = 0;
    await repl(["/new", "/exit"], { deps: fakeDeps({ sweepBackgroundJobs: async () => { swept += 1; } }) });
    // Exactly one sweep — from the trailing /exit, not from /new.
    expect(swept).toBe(1);
  });
});

describe("L-14 (flow 354) — /new and /clear reset lastToolOutput/lastToolName so a later /expand reports nothing", () => {
  test("/new then /expand: the previous session's tool output is gone, not re-printed", async () => {
    const tool = fakeShellExecTool("read"); // risk "read" auto-allows — no approval prompt in the way.
    const provider = toolCallProvider("shell_exec", JSON.stringify({ command: "git status" }));
    const out = await repl(["run a command", "/new", "/expand", "/exit"], {
      deps: fakeDeps({ tools: [tool], provider, idSeq: () => randomUUID() }),
    });

    expect(out).toContain("Nothing to expand — no tool output yet.");
    // Before the fix, `/expand` here re-printed the ABANDONED session's
    // collapsed tool output as an expanded block (`▾ shell_exec (…)` —
    // `expandedToolOutput`'s header, from `blockLabel`) instead of reporting
    // nothing — that glyph appears nowhere else in this transcript.
    expect(out).not.toContain("▾");
  });

  test("/clear then /expand: same reset, under sessions-off (/clear and /new share one branch)", async () => {
    const tool = fakeShellExecTool("read");
    const provider = toolCallProvider("shell_exec", JSON.stringify({ command: "git status" }));
    const out = await repl(["run a command", "/clear", "/expand", "/exit"], {
      deps: fakeDeps({ tools: [tool], provider, idSeq: () => randomUUID() }),
    });

    expect(out).toContain("Nothing to expand — no tool output yet.");
    expect(out).not.toContain("▾");
  });
});

describe("L-15 (flow 354) — completionWaiters stays bounded, not one leaked entry per operator line", () => {
  test("100 operator lines with no background completions leave at most 2 live completion waiters", async () => {
    const jobs = fakeJobRegistry();
    const model = textOnlyProvider("ok");
    const sizes: number[] = [];
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    lines.push("/exit");

    await repl(lines, {
      deps: fakeDeps({ tools: [], jobRegistry: jobs.registry, provider: model.provider, idSeq: () => randomUUID() }),
      onCompletionWaitersSize: (size) => sizes.push(size),
    });

    // Before the fix, EVERY operator line pushed a new waiter that nothing
    // ever removed (the loser of a `Promise.race` its own call already
    // settled) — 100 lines would have left ~100 live closures, not ≤2.
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2);
  });
});

describe("AC7 (flow 352 audit) — a turn that throws out of runOperatorLine still releases the lease and leaves the bus", () => {
  // Before the fix, `runOperatorLine`'s own rethrow (`catch (error) { turnError
  // = ...; throw error; }`) propagated straight out of the `for (;;)` loop and
  // out of `runAgentRepl` itself — neither `releaseLease()` nor `leaveBus()`
  // (both defined further up, only ever called from the loop's deliberate EOF
  // / `/exit` `return`s) ever ran. Real lease + real bus join, same
  // `runningRepl`-style setup `flow 275 T8/F3` uses above, so this observes
  // the ACTUAL `SessionLeaseHandle`/`BusClient` transition to
  // released/left — not merely that some code path was reached.
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {};
    for (const key of BUS_ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    delete process.env.KERYX_BUS;
    delete process.env.KERYX_BUS_POLL_MS;
    for (const key of CI_ENV_VARS) delete process.env[key];
    writeFileSync(path.join(cwd, "README.md"), "x\n", "utf8");
    git(cwd, "init", "-q", "-b", "main");
    git(cwd, "add", ".");
    git(cwd, "commit", "-q", "-m", "initial");
  });

  afterEach(() => {
    for (const key of BUS_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  test("a crashing turn still leaves the lease released and the bus joined-then-left, same as EOF/`/exit`, and leaves the bus BEFORE releasing the lease", async () => {
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const busBox: { current: BusClient | undefined } = { current: undefined };
    const q = lineQueue();
    const out: string[] = [];

    const donePromise = runAgentRepl(
      q.lines,
      { printPrompt: () => {}, safeBoundary: undefined, write: (s) => out.push(s) },
      fakeDeps({
        // Simplest reliable way to make `runOperatorLine` throw: this hook
        // fires at the very start of every turn (see the SLATE-3a describe
        // below), before any provider call — a provider-level failure is
        // deliberately absorbed elsewhere in the round loop and never
        // reaches `runOperatorLine`'s own catch/rethrow at all.
        resetSubagentBudget: () => {
          throw new Error("boom: simulated turn crash");
        },
      }),
      fakePort(),
      { cwd, enabled: true, leaseBox, busBox },
      undefined,
      undefined,
      undefined,
      path.join(root, "config"),
    );

    await waitUntil(() => busBox.current !== undefined, "bus join");
    expect(leaseBox.current).toBeDefined();

    // Review r1 (item 3): the deleted source-text audit
    // (`shell-bus.test.ts`'s old "one finally leaves the bus before
    // releasing the lease") checked this ORDERING, which the runtime test
    // above did not — only that both eventually happened. Wrap the REAL
    // client's `leave()` to record whether the lease is STILL held at the
    // moment it runs, proving `leaveBus()` fires strictly before
    // `releaseLease()`, not merely that both fire.
    const client = busBox.current!;
    const originalLeave = client.leave.bind(client);
    let leaseStillHeldWhenBusLeft: boolean | undefined;
    client.leave = (): void => {
      leaseStillHeldWhenBusLeft = leaseBox.current !== undefined;
      originalLeave();
    };

    q.push("hello");

    let rejected: unknown;
    try {
      await donePromise;
    } catch (cause) {
      rejected = cause;
    }
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toContain("boom: simulated turn crash");
    // The assertion the whole fix is for: cleanup ran even though the loop
    // never reached either deliberate `return`.
    expect(leaseBox.current).toBeUndefined();
    expect(busBox.current).toBeUndefined();
    // The ordering itself: the bus was left WHILE the lease was still held.
    expect(leaseStillHeldWhenBusLeft).toBe(true);
  });
});

describe("SLATE-3a — the readline turn loop resets the subagent budget at the start of every turn (was a source-text audit)", () => {
  // The old audit's `toContain("deps.resetSubagentBudget?.();")` check could
  // not tell "called once at setup" from "called at the start of EVERY
  // turn" — the whole point of a per-turn reset. Two real turns, a spy that
  // records how many times it ran BEFORE each one, answers that directly.
  test("resetSubagentBudget runs before each of two consecutive turns, not just the first", async () => {
    let resets = 0;
    const resetsBeforeCall: number[] = [];
    const model = textOnlyProvider("ok");
    const wrappedProvider: typeof model.provider = {
      describe: model.provider.describe,
      stream: (request, opts) => {
        resetsBeforeCall.push(resets);
        return model.provider.stream(request, opts);
      },
    };
    await repl(["first message", "second message", "/exit"], {
      deps: fakeDeps({
        provider: wrappedProvider,
        tools: [],
        idSeq: () => randomUUID(),
        resetSubagentBudget: () => {
          resets += 1;
        },
      }),
    });
    expect(model.calls()).toBe(2);
    // Each turn's own `.stream()` call saw a resets count ONE HIGHER than
    // the previous turn's — proof the reset ran freshly before each turn,
    // not once ever.
    expect(resetsBeforeCall).toEqual([1, 2]);
  });
});

describe("flow 275 T8 — no always-allow offer under a publishLease (was a source-text audit)", () => {
  // The old audit read the source for `!evaled.publishLease` inside the
  // `rememberable` expression and `publishLease: evaled.publishLease` inside
  // the `rememberExactShellGrant` call. Neither literal proves the STORE was
  // ever protected — only that some code mentions the flag. These tests
  // answer "always" to a real approval prompt and read the actual permission
  // file back: `dir` is `rememberExactShellGrant`'s own new seam (this
  // dispatch), threaded from `runAgentRepl`'s `configDir` — undefined in
  // production today, so this is zero behaviour change for a real operator.
  test("answering 'always' under an active publish lease persists NOTHING", async () => {
    const configDir = path.join(root, "cfg-publish-lease");
    const output = await repl(["please push my changes", "always", "/exit"], {
      configDir,
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [fakeShellExecTool()],
        provider: toolCallProvider("shell_exec", JSON.stringify({ command: "git push origin main" })),
        busLeases: {
          appliesToMe: (scope: string) => scope === "git-publish",
          heldBy: (scope: string) =>
            scope === "git-publish" ? { name: "peer", reason: "cutting a release" } : undefined,
        },
      } as unknown as AgentDeps,
    });
    // Under a publish lease, `rememberable` is false, so the prompt is
    // plain [y/N] — "always" does not even parse as the always-answer, and
    // is treated as a plain (non-"y") denial.
    expect(output).toContain("[y/N] ");
    expect(output).not.toContain("[y/N/A=always]");
    // "will not be remembered" is the HINT (`formatShellApprovalHints`) —
    // expected here, and not what this test is about. "approved ·
    // remembered" is the STORE actually being written to, which is what must
    // never happen under a publish lease.
    expect(output).not.toContain("approved · remembered");
    expect(loadShellPermissions(configDir).allow).toEqual([]);
  });

  test("BOUNDARY — the SAME answer, SAME command, no lease: it persists a grant", async () => {
    const configDir = path.join(root, "cfg-no-lease");
    const output = await repl(["please push my changes", "always", "/exit"], {
      configDir,
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [fakeShellExecTool()],
        provider: toolCallProvider("shell_exec", JSON.stringify({ command: "git push origin main" })),
        // no busLeases at all — the pre-flow-275 default.
      } as unknown as AgentDeps,
    });
    expect(output).toContain("[y/N/A=always]");
    expect(output).toContain("remembered");
    expect(loadShellPermissions(configDir).allow.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// /goal — replaces the SLATE-15 source-text audit in `shell.test.ts`
//
// What that audit actually protected: `/goal` typed at the readline agent
// prompt reaches `runGoalCommand` with this session's `rest`, `cwd` and `io`,
// rather than falling through to "Unknown command". It checked that by looking
// for the substrings `rest`, `sessionCwd`, `agentIo`, `history`,
// `slateSession` and `mintTimestampAttemptId` within 500 characters of
// `command === "/goal"` — which any of those words would satisfy from a
// comment, and which says nothing about the branch being reachable.
// ---------------------------------------------------------------------------

describe("/goal reaches runGoalCommand (SLATE-15, was a source-text audit)", () => {
  test("a bare /goal is handled by the goal command, not by the unknown-command fallback", async () => {
    const output = await repl(["/goal", "/exit"]);
    // `runGoalCommand` prefixes every refusal it prints with `/goal: `
    // (`goal-command.ts:683`). Reaching that text proves the branch ran AND
    // that `rest` and `io` were threaded: the message is produced by parsing
    // `rest` and printed through the `io` this REPL passed in.
    expect(output).toContain("/goal:");
    expect(output).not.toContain("Unknown command");
  });

  test("BOUNDARY — an actually unknown slash command still falls through", async () => {
    // Without this, a `/goal` branch that had been deleted could still pass
    // the test above if the fallback happened to print something containing
    // `/goal:`.
    const output = await repl(["/definitely-not-a-command", "/exit"]);
    expect(output).toContain("Unknown command");
  });

  test("the argument is threaded through, not dropped — two arguments, two different refusals", async () => {
    // The substring audit could not tell "`rest` is passed" from "`rest` is
    // mentioned". This can: `parseGoalArgs` produces a DIFFERENT message for
    // each of these (`goal-command.ts:154` vs `:186`), so getting both proves
    // the typed text reached the parser rather than an empty string doing so
    // twice.
    const empty = await repl(["/goal", "/exit"]);
    const danglingFlag = await repl(["/goal do the thing --workspace", "/exit"]);

    expect(empty).toContain("a goal <text> is required");
    expect(danglingFlag).toContain("--workspace requires a value");
    expect(danglingFlag).not.toContain("a goal <text> is required");
  });

  test("no model call is made for a slash command", async () => {
    // The provider in `fakeDeps` throws if it is ever reached. A `/goal` that
    // fell through to the turn driver would surface that here.
    const output = await repl(["/goal", "/exit"]);
    expect(output).not.toContain("the provider must not be reached");
  });
});

// ---------------------------------------------------------------------------
// /plan — replaces the flow 265 source-text audit in `shell.test.ts`.
//
// That audit looked for `let readOnly = false;`, `agentIo.readOnly = () =>
// readOnly;` and the literals `"on"` / `readOnly = true;` inside a 900-character
// window after `command === "/plan"`. None of that can tell whether the toggle
// actually holds its state across two lines, which is the whole point of a
// toggle. These tests read the state back.
// ---------------------------------------------------------------------------

describe("/plan toggles read-only mode (flow 265, was a source-text audit)", () => {
  test("starts off, and says so", async () => {
    expect(await repl(["/plan", "/exit"])).toContain("Read-only mode: off");
  });

  test("/plan on turns it on, and the state survives to the NEXT line", async () => {
    // The audit could see `readOnly = true;` in the source. It could not see
    // whether the assignment outlived the line that made it — a `/plan` branch
    // that set a local and dropped it would have passed.
    const output = await repl(["/plan on", "/plan", "/exit"]);
    expect(output).toContain("Read-only mode: on");
    expect(output).not.toContain("Read-only mode: off");
  });

  test("/plan off turns it back off", async () => {
    const output = await repl(["/plan on", "/plan off", "/plan", "/exit"]);
    expect(output).toContain("Read-only mode: off");
  });

  test("an unrecognised argument gets usage AND leaves the state alone", async () => {
    // Two facts in one run, because the interesting failure is a `/plan
    // bogus` that prints usage and silently resets the toggle.
    const output = await repl(["/plan on", "/plan bogus", "/plan", "/exit"]);
    expect(output).toContain("Usage: /plan [on|off]");
    expect(output).not.toContain("Read-only mode: off");
  });

  test("BOUNDARY — the two states really are distinguishable", async () => {
    // Without this, a `/plan` that always printed "Read-only mode: on" would
    // satisfy the on-test, and one that always printed "off" would satisfy
    // the off-test. Neither can satisfy both.
    const on = await repl(["/plan on", "/plan", "/exit"]);
    const off = await repl(["/plan off", "/plan", "/exit"]);
    expect(on).not.toEqual(off);
  });

  test("/plan does not gate itself behind a confirmation prompt, unlike /mode auto", async () => {
    // The audit asserted this by comparing SOURCE OFFSETS of `command ===
    // "/mode"` and `command === "/plan"` and checking the window held no
    // `readLine()`. What it was really protecting: `/plan on` must not eat the
    // following input line as a yes/no answer. So — feed a following line and
    // check it was still executed as a command.
    const output = await repl(["/plan on", "/plan", "/exit"]);
    expect(output).toContain("Read-only mode: on");
  });
});

// ---------------------------------------------------------------------------
// Flow 429 — the round limit of a turn follows the permission mode.
// ---------------------------------------------------------------------------

/** Never finishes on its own: every round reads a distinct missing path, so only the round limit ends the turn. */
function endlessReadProvider(): { provider: ProviderPort; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      describe: () => TOOL_CALL_DESCRIPTION,
      stream: (_request, opts) => {
        calls += 1;
        const id = `r${calls}`;
        const events: Partial<NormalizedEvent>[] =
          calls > 260
            ? [{ kind: "text_delta", text: "done" }, { kind: "model_end" }]
            : [
                { kind: "tool_call_start", toolCallId: id, toolName: "list_dir" },
                { kind: "tool_call_end", toolCallId: id, input: JSON.stringify({ path: `missing-${calls}` }) },
                { kind: "model_end" },
              ];
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          let sequence = 0;
          for (const partial of events) {
            yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
          }
        })();
      },
    },
  };
}

describe("flow 429 AC6 — /mode changes the round limit of the next turn without a restart", () => {
  const cases: Array<{ name: string; lines: string[]; limit: number }> = [
    { name: "ask", lines: ["go", "/exit"], limit: 40 },
    { name: "trust", lines: ["/mode trust", "go", "/exit"], limit: 200 },
    { name: "auto", lines: ["/mode auto", "yes", "go", "/exit"], limit: 200 },
  ];
  for (const { name, lines, limit } of cases) {
    test(`${name}: a turn is cut off after ${limit} model rounds`, async () => {
      const saved = process.env.KERYX_AGENT_MAX_ROUNDS;
      delete process.env.KERYX_AGENT_MAX_ROUNDS;
      try {
        const { provider, calls } = endlessReadProvider();
        const deps = fakeDeps({ provider, tools: builtinReadOnlyTools(cwd), idSeq: () => randomUUID() });
        await repl(lines, { deps });
        expect(calls()).toBe(limit);
      } finally {
        if (saved !== undefined) process.env.KERYX_AGENT_MAX_ROUNDS = saved;
      }
    });
  }
});

describe("flow 429 AC7 — the readline /mode output shows the round limit", () => {
  test("/mode names the limit of the current mode, and a switch names the new one", async () => {
    const saved = process.env.KERYX_AGENT_MAX_ROUNDS;
    delete process.env.KERYX_AGENT_MAX_ROUNDS;
    try {
      const output = await repl(["/mode", "/mode trust", "/mode auto", "yes", "/exit"]);
      expect(output).toContain("Round limit: 40 rounds per turn, asks before extending");
      expect(output).toContain("Automatic review (name it in a request): 200 rounds per turn, extends without asking");
      expect(output).toContain("it stops to ask only for:");
      expect(output).toContain("Permission mode: trust (200 rounds per turn, asks before extending)");
      expect(output).toContain("Permission mode: auto (200 rounds per turn, extends without asking)");
    } finally {
      if (saved !== undefined) process.env.KERYX_AGENT_MAX_ROUNDS = saved;
    }
  });
});

// ---------------------------------------------------------------------------
// /settings (flow 374) — the readline view of the same rows the TUI modal shows.
// ---------------------------------------------------------------------------

describe("/settings prints the settings table (flow 374)", () => {
  test("groups, labels, scopes and the command to run for each row", async () => {
    const output = await repl(["/settings", "/exit"]);
    for (const group of ["Safety", "Routing", "Display", "External"]) expect(output).toMatch(new RegExp(`^\\s*${group}$`, "m"));
    expect(output).toMatch(/Permission mode\s+ask\s+\[session\]\s+\/mode \[ask\|trust\|auto\]/);
    expect(output).toMatch(/Turn guard\s+off\s+\[saved\]/);
    expect(output).toMatch(/Jev review profile\s+\d+ of 9 keys on/);
  });

  test("the rows this REPL has no command for are marked TUI only, the ones it has are not", async () => {
    const output = await repl(["/settings", "/exit"]);
    const line = (label: string): string => output.split("\n").find((l) => l.includes(label))!;
    expect(line("Turn guard")).toContain("(TUI only)");
    expect(line("External agents")).toContain("(TUI only)");
    expect(line("Permission mode")).not.toContain("(TUI only)");
    expect(line("Plan (read-only)")).not.toContain("(TUI only)");
    expect(line("Reasoning effort")).not.toContain("(TUI only)");
  });

  test("it reads the session's live values: /plan, /mode and /reasoning show up in the next table", async () => {
    const output = await repl(["/plan on", "/mode trust", "/reasoning high", "/settings", "/exit"]);
    expect(output).toMatch(/Plan \(read-only\)\s+on\s+\[session\]/);
    expect(output).toMatch(/Permission mode\s+trust\s+\[session\]/);
    expect(output).toMatch(/Reasoning effort\s+high\s+\[saved\]/);
  });

  test("the available set: only the commands this REPL implements are not marked TUI only", async () => {
    const output = await repl(["/settings", "/exit"]);
    const line = (label: string): string => output.split("\n").find((l) => l.includes(label))!;
    // In this REPL's list (shell.ts READLINE_AGENT_COMMANDS):
    expect(line("Theme")).not.toContain("(TUI only)");
    // Not in it: a modal-only or TUI-only command.
    for (const label of ["Edit guard", "Classifier routing", "Reasoning display", "External providers", "Jev review profile"]) {
      expect(line(label)).toContain("(TUI only)");
    }
  });

  test("a /reasoning choice with KERYX_REASONING_EFFORT set is not claimed to be saved: the variable wins again after a restart", async () => {
    const before = process.env.KERYX_REASONING_EFFORT;
    process.env.KERYX_REASONING_EFFORT = "medium";
    try {
      const output = await repl(["/reasoning high", "/settings", "/exit"]);
      expect(output).toMatch(/Reasoning effort\s+high\s+\[session\]/);
      expect(output).toContain("KERYX_REASONING_EFFORT wins again after a restart");
    } finally {
      if (before === undefined) delete process.env.KERYX_REASONING_EFFORT;
      else process.env.KERYX_REASONING_EFFORT = before;
    }
  });

  test("it only reads: nothing is written to the config dir", async () => {
    const configDir = path.join(root, "cfg-settings-readonly");
    await repl(["/settings", "/exit"], { configDir });
    expect(existsSync(path.join(configDir, "auth.json"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// /reasoning — replaces the flow 268 T16 and T26 source-text audits.
//
// T16 checked for the literals `describeReasoningEffortSource(`,
// `isReasoningEffortLevel(wanted)`, `deps.reasoningEffort = wanted` and
// `saveShellConfig({ reasoningEffort: wanted }, configDir)` inside a
// 2,400-character window. T26 checked that `configDir` appeared at every
// `loadShellConfig`/`saveShellConfig` call in that window — the bug being that
// a session started with a non-default cache dir would persist reasoning
// effort to a DIFFERENT file than the rest of the session reads, so
// `/reasoning` silently does nothing from the operator's point of view.
//
// Both are now checked where it counts: the file on disk.
// ---------------------------------------------------------------------------

describe("/reasoning (flow 268 T16/T26, was a source-text audit)", () => {
  test("with no argument it reports the effort AND where that effort came from", async () => {
    const output = await repl(["/reasoning", "/exit"]);
    expect(output).toContain("Reasoning effort: off (default)");
  });

  test("the reported SOURCE changes once the session overrides it", async () => {
    // `describeReasoningEffortSource` is the thing the audit pinned by name.
    // Its actual job is to distinguish where the value came from, so the test
    // is two runs that must disagree on exactly that.
    const before = await repl(["/reasoning", "/exit"]);
    const after = await repl(["/reasoning high", "/reasoning", "/exit"]);
    expect(before).toContain("(default)");
    expect(after).toContain("Reasoning effort: high (session)");
    expect(after).not.toContain("(default)");
  });

  test("an invalid level is refused BY NAME and changes nothing", async () => {
    const output = await repl(["/reasoning nonsense", "/reasoning", "/exit"]);
    expect(output).toContain("Unknown reasoning effort 'nonsense'");
    // The refusal must not have half-applied: the effort is still the default.
    expect(output).toContain("Reasoning effort: off (default)");
  });

  // Flow 550 (AC7): after a level is set, the line says what the current model gets — asked of the provider the
  // session's turns go through (`deps.provider`), so it is what that provider puts in the request body
  // (`src/harness/provider/reasoning-effort-sent.test.ts` pins provider answer == body).
  describe("what the current model gets (flow 550)", () => {
    const ENV = { DEEPSEEK_API_KEY: "test-placeholder", XAI_API_KEY: "test-placeholder", ANTHROPIC_API_KEY: "test-placeholder" };
    const neverFetch = (() => {
      throw new Error("a slash command must not reach the network");
    }) as unknown as typeof fetch;
    const onModel = (providerId: string, modelId: string): { deps: AgentDeps } => {
      const configDir = path.join(root, "config");
      return {
        deps: fakeDeps({
          providerId,
          modelId,
          modelProfileDir: configDir,
          provider: makeProvider(providerId, modelId, { fetch: neverFetch, configDir, env: ENV }),
        }),
      };
    };

    test("a compat model that clamps the level says what it gets, what was asked and what it accepts", async () => {
      const output = await repl(["/reasoning medium", "/exit"], onModel("deepseek", "deepseek-v4-pro"));
      expect(output).toContain("deepseek/deepseek-v4-pro gets high (asked medium; accepts low, high, max)");
      expect(output).not.toContain("llm-providers.json");
    });

    test("a model with no known effort field says nothing is sent, and why", async () => {
      const output = await repl(["/reasoning high", "/exit"], onModel("grok", "grok-4.6"));
      expect(output).toContain("grok/grok-4.6: no effort is sent \u2014 keryx knows no effort field for this model on its API");
    });

    test("a native model reports the level its adapter sends", async () => {
      const output = await repl(["/reasoning high", "/exit"], onModel("anthropic", "claude-opus-4-5"));
      expect(output).toContain("anthropic/claude-opus-4-5 gets high\n");
    });

    test("a custom provider at api.minimax.io gets the level its requests carry (review F-001)", async () => {
      const configDir = path.join(root, "config");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(
        path.join(configDir, "llm-providers.json"),
        JSON.stringify({ schemaVersion: 1, providers: { mm: { name: "my-minimax", label: "my-minimax", baseUrl: "https://api.minimax.io/v1", models: ["MiniMax-M4"], requiresApiKey: false } } }),
      );
      const output = await repl(["/reasoning high", "/exit"], onModel("my-minimax", "MiniMax-M4"));
      expect(output).toContain("my-minimax/MiniMax-M4 gets high");
      expect(output).not.toContain("no effort is sent");
    });

    test("a provider that cannot say what it sends gets no line", async () => {
      const output = await repl(["/reasoning high", "/exit"], { deps: fakeDeps({ providerId: "scripted", modelId: "m", modelProfileDir: path.join(root, "config") }) });
      expect(output).toContain("Reasoning effort: high\n");
      expect(output).not.toContain("scripted/m");
    });

    test("with no argument the support line follows the effective level", async () => {
      const output = await repl(["/reasoning", "/exit"], onModel("deepseek", "deepseek-v4-pro"));
      expect(output).toMatch(/Reasoning effort: off \(default\)\s+deepseek\/deepseek-v4-pro: no effort is sent \u2014 reasoning effort is off/);
    });

    test("a model's own default is the model tier, and a level set over it is said to be replaced after a restart", async () => {
      const configDir = path.join(root, "config");
      await setModelCapabilityField("anthropic", "claude-opus-4-5", { path: "reasoning.defaultEffort", value: "low" }, configDir);
      const output = await repl(["/reasoning", "/reasoning high", "/exit"], onModel("anthropic", "claude-opus-4-5"));
      expect(output).toContain("Reasoning effort: low (model)");
      expect(output).toContain("saved as the global default; after a restart this model's own default (low) applies");
    });
  });

  // Flow 550 (review regression RR-002, testing-practices F-002): `/settings` names the level the next turn sends,
  // and `/reasoning <level>` marks it as the session's own, so the next request carries it over the model's default.
  test("the settings row shows the model's own default the turn sends, and /reasoning low outranks it on the wire", async () => {
    const configDir = path.join(root, "config");
    await setModelCapabilityField("scripted", "m", { path: "reasoning.defaultEffort", value: "high" }, configDir);
    const scripted = recoveryProvider([okReply, okReply]);
    const deps = makeDeps(scripted.provider, { modelProfileDir: configDir, reasoningEffort: "low", reasoningEffortSource: "global" });
    const before = process.env.KERYX_REASONING_EFFORT;
    delete process.env.KERYX_REASONING_EFFORT;
    try {
      const output = await repl(["/settings", "hello", "/reasoning low", "again", "/exit"], { deps, configDir });
      expect(output.split("\n").find((line) => line.includes("Reasoning effort"))).toMatch(/Reasoning effort\s+high\s+\[session\].*this model's own default/);
      expect(scripted.requests.map((request) => request.options?.reasoning)).toEqual(["high", "low"]);
    } finally {
      if (before === undefined) delete process.env.KERYX_REASONING_EFFORT;
      else process.env.KERYX_REASONING_EFFORT = before;
    }
  });

  test("BOUNDARY — a valid level and an invalid one take different paths", async () => {
    const valid = await repl(["/reasoning high", "/exit"]);
    const invalid = await repl(["/reasoning nonsense", "/exit"]);
    expect(valid).toContain("Reasoning effort: high");
    expect(invalid).not.toContain("Reasoning effort: high");
  });

  test("T26 — the level is persisted into the configDir THIS session was given", async () => {
    // The whole point of T26. `saveShellConfig` writes `auth.json` in the
    // directory it is handed; handing it the wrong one is invisible in the
    // source but obvious here.
    const configDir = path.join(root, "cfg");
    await repl(["/reasoning high", "/exit"], { configDir });

    const persisted = JSON.parse(readFileSync(path.join(configDir, "auth.json"), "utf8")) as {
      reasoningEffort?: string;
    };
    expect(persisted.reasoningEffort).toBe("high");
  });

  test("T26 BOUNDARY — and nothing is written there when no level is set", async () => {
    // Without this, a `saveShellConfig` that wrote `high` unconditionally —
    // or a test pointed at a directory something else populates — would pass
    // the test above.
    const configDir = path.join(root, "cfg-untouched");
    await repl(["/reasoning", "/exit"], { configDir });

    const file = path.join(configDir, "auth.json");
    const persisted = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as { reasoningEffort?: string })
      : {};
    expect(persisted.reasoningEffort).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The advertised command list.
//
// Several audits reached into the source for `const READLINE_AGENT_COMMANDS:
// readonly string[] = [` and sliced to the next `];` to check a command was
// listed. `readlineAgentHelpText()` renders that same array and has been
// exported all along, so this needs no seam — only for someone to call it.
// ---------------------------------------------------------------------------

describe("the readline agent REPL advertises its own commands (was a source-text audit)", () => {
  const help = readlineAgentHelpText();

  for (const command of ["/goal", "/plan", "/reasoning"]) {
    test(`${command} is advertised`, () => {
      expect(help).toContain(command);
    });
  }

  test("BOUNDARY — and a command that does not exist is not advertised", () => {
    // Without this, help text that listed every conceivable slash command
    // (or a `toContain` against something too short, like "/") would pass
    // the three tests above.
    expect(help).not.toContain("/definitely-not-a-command");
  });

  test("/help prints that list at the prompt", () => {
    // The list is only worth pinning because the user can reach it. This is
    // the part no source-text audit checked at all.
    return repl(["/help", "/exit"]).then((output) => {
      expect(output).toContain("/goal");
    });
  });
});

describe("security review of PR #661 — no always-allow offer for `flow confirm`", () => {
  test("the readline prompt for `keryx flow confirm` is plain [y/N], and answering 'always' persists nothing", async () => {
    const configDir = path.join(root, "cfg-flow-confirm");
    const output = await repl(["confirm the flow", "always", "/exit"], {
      configDir,
      deps: {
        providerId: "s",
        modelId: "m",
        systemInstruction: "sys",
        idSeq: () => randomUUID(),
        tools: [fakeShellExecTool()],
        provider: toolCallProvider("shell_exec", JSON.stringify({ command: "keryx flow confirm 299" })),
      } as unknown as AgentDeps,
    });
    expect(output).toContain("[y/N] ");
    expect(output).not.toContain("[y/N/A=always]");
    expect(output).not.toContain("approved · remembered");
    expect(loadShellPermissions(configDir).allow).toEqual([]);
  });
});

describe("flow 360: /mcp trust in the readline REPL", () => {
  test("AC4: /mcp is advertised in the readline help, with its trust subcommands", () => {
    const help = readlineAgentHelpText();
    expect(help).toContain("/mcp");
    expect(help).toContain("/mcp trust list");
    expect(help).not.toContain("/mcps");
  });

  test("AC3: /mcp trust list on a fresh session says nothing is trusted", async () => {
    const output = await repl(["/mcp trust list", "/exit"]);
    expect(output).toContain("No MCP tools are trusted in this session.");
  });

  test("AC3: revoking an unknown tool reports it and changes nothing", async () => {
    const output = await repl(["/mcp trust revoke linear__nope", "/exit"]);
    expect(output).toContain("linear__nope is not trusted in this session; nothing changed");
  });

  test("AC3: a malformed trust line prints the usage", async () => {
    const output = await repl(["/mcp trust revoke", "/exit"]);
    expect(output).toContain("Usage: /mcp trust list");
  });

  test("AC4: plain /mcp says the server view is TUI-only and points at the trust commands", async () => {
    const output = await repl(["/mcp", "/exit"]);
    expect(output).toContain("TUI-only");
    expect(output).toContain("/mcp trust list");
  });
});

// Flow 415: actual ownership transitions rather than source audits.
describe("flow 415 — agent /new preservation barriers", () => {
  let savedDataDir: string | undefined;
  let savedExitCode: typeof process.exitCode;
  beforeEach(() => {
    savedDataDir = process.env.KERYX_DATA_DIR;
    savedExitCode = process.exitCode;
    process.env.KERYX_DATA_DIR = path.join(root, "data");
  });
  afterEach(() => {
    if (savedDataDir === undefined) delete process.env.KERYX_DATA_DIR;
    else process.env.KERYX_DATA_DIR = savedDataDir;
    process.exitCode = savedExitCode ?? 0;
  });
  function snapshot(dir: string): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (relative: string): void => {
      for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
        if (entry.name === "active.lease") continue;
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) walk(name);
        else files[name] = readFileSync(path.join(dir, name)).toString("base64");
      }
    };
    walk("");
    return files;
  }
  test("/new after lease loss leaves successor files and ownership untouched", async () => {
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    let before: Record<string, string> | undefined;
    let previous: SessionLeaseHandle | undefined;
    let next: SessionLeaseHandle | undefined;
    const at = new Date().toISOString();
    const owner: SessionLeaseOwner = {
      schemaVersion: 1, token: randomUUID(), pid: process.pid, host: hostname(),
      instanceId: randomUUID(), name: null, acquiredAt: at, heartbeatAt: at,
    };
    let releaseRival: (() => void) | undefined;
    try {
      await runAgentRepl((async function* () {
        previous = leaseBox.current;
        if (previous === undefined) throw new Error("expected initial lease");
        const dir = path.dirname(previous.lockPath);
        writeFileSync(path.join(dir, "slate.json"), JSON.stringify({ successor: owner.token }));
        before = snapshot(dir);
        rmSync(previous.lockPath, { recursive: true, force: true });
        const rival = acquireLeaseSync(previous.lockPath, owner, { staleMs: 60_000 });
        if (!rival.ok) throw new Error("expected successor lease");
        releaseRival = () => rival.handle.release();
        yield "/new";
        next = leaseBox.current;
        yield "/exit";
      })(), { printPrompt: () => {}, safeBoundary: undefined, write: () => {} }, fakeDeps(), fakePort(),
      { cwd, enabled: true, leaseBox }, undefined, undefined, undefined, path.join(root, "config"));
      expect(next).toBeDefined();
      expect(next).not.toBe(previous);
      expect(next?.released).toBe(true);
      expect(snapshot(path.dirname(previous!.lockPath))).toEqual(before!);
      expect(readFileSync(path.join(previous!.lockPath, "owner.json"), "utf8")).toContain(owner.token);
      expect(process.exitCode ?? 0).toBe(savedExitCode ?? 0);
    } finally { releaseRival?.(); }
  });
  test("a message sent after lease loss is kept in a new session, and the refused save is journaled", async () => {
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const at = new Date().toISOString();
    const owner: SessionLeaseOwner = {
      schemaVersion: 1, token: randomUUID(), pid: process.pid, host: hostname(),
      instanceId: randomUUID(), name: null, acquiredAt: at, heartbeatAt: at,
    };
    const refused = (): number => callDiagnostics.snapshot("test").metrics.events["session.save_refused"] ?? 0;
    const refusedBefore = refused();
    const output: string[] = [];
    let releaseRival: (() => void) | undefined;
    let sessionDir = "";
    try {
      await runAgentRepl((async function* () {
        yield "saved question";
        const lease = leaseBox.current;
        if (lease === undefined) throw new Error("expected initial lease");
        sessionDir = path.dirname(lease.lockPath);
        rmSync(lease.lockPath, { recursive: true, force: true });
        const rival = acquireLeaseSync(lease.lockPath, owner, { staleMs: 60_000 });
        if (!rival.ok) throw new Error("expected successor lease");
        releaseRival = () => rival.handle.release();
        yield "lost question";
        yield '<hc from="peer">an agent, not the operator</hc>';
        yield "/exit";
      })(), { printPrompt: () => {}, safeBoundary: undefined, write: (s) => output.push(s) },
      fakeDeps({ provider: textOnlyProvider("ok").provider, tools: [], idSeq: () => randomUUID() }), fakePort(),
      { cwd, enabled: true, leaseBox }, undefined, undefined, undefined, path.join(root, "config"));
      expect(output.join("")).not.toContain("Not saved: another shell took this session over");
      expect(output.join("").split("kept in a new session")).toHaveLength(2);
      const copies = readdirSync(path.dirname(sessionDir)).filter((name) => {
        const file = path.join(path.dirname(sessionDir), name, "summary.json");
        return existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { parentSessionId?: string }).parentSessionId === path.basename(sessionDir);
      });
      expect(copies).toHaveLength(1);
      expect(readFileSync(path.join(path.dirname(sessionDir), copies[0]!, "archive.jsonl"), "utf8")).toContain("lost question");
      expect(refused() - refusedBefore).toBe(1);
      const stored = readFileSync(path.join(sessionDir, "context.jsonl"), "utf8");
      expect(stored).toContain("saved question");
      expect(stored).not.toContain("lost question");
    } finally { releaseRival?.(); }
  });
  test("shutdown during /new waits for switch rollback before releasing ownership", async () => {
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const finalizerBox: { current: (() => Promise<void>) | undefined } = { current: undefined };
    const opened: SessionLeaseHandle[] = [];
    const output: string[] = [];
    let shutdown: Promise<void> | undefined;
    await runAgentRepl((async function* () {
      yield "/new";
      await shutdown;
      yield "/exit";
    })(), { printPrompt: () => {}, safeBoundary: undefined, write: (s) => output.push(s) }, fakeDeps(), fakePort(), {
      cwd, enabled: true, leaseBox, finalizerBox,
      openLeased: (opts) => {
        const result = openLeasedSession(opts);
        opened.push(result.lease);
        if (opened.length === 2) {
          expect(finalizerBox.current).toBeDefined();
          shutdown = finalizerBox.current!();
          expect(opened.every((lease) => !lease.released)).toBe(true);
        }
        return result;
      },
    }, undefined, undefined, undefined, path.join(root, "config"));
    expect(opened).toHaveLength(2);
    expect(shutdown).toBeDefined();
    expect(output.join("")).toContain("Kept the current session.");
    expect(opened.every((lease) => lease.released && !existsSync(lease.lockPath))).toBe(true);
    expect(leaseBox.current).toBeUndefined();
    expect(process.exitCode ?? 0).toBe(savedExitCode ?? 0);
  });
});


test("flow 415 — shutdown retains both leases until delayed switch preservation settles", async () => {
  const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
  const finalizerBox: { current: (() => Promise<void>) | undefined } = { current: undefined };
  const opened: SessionLeaseHandle[] = [];
  let unblock!: () => void;
  const barrier = new Promise<void>((resolve) => { unblock = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let settled = false;
  const previousExitCode = process.exitCode;
  const previousDataDir = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = path.join(root, "data-delayed-switch");
  const output: string[] = [];
  const running = runAgentRepl((async function* () {
    yield "/new";
    yield "/exit";
  })(), { printPrompt: () => {}, safeBoundary: undefined, write: (s) => output.push(s) }, fakeDeps(), fakePort(), {
    cwd, enabled: true, leaseBox, finalizerBox,
    openLeased: (opts) => {
      const result = openLeasedSession(opts);
      opened.push(result.lease);
      return result;
    },
    closeSlateForSwitch: async () => {
      entered();
      await barrier;
    },
  }, undefined, undefined, undefined, path.join(root, "config"));
  try {
    await started;
    const shutdown = finalizerBox.current!().then(() => { settled = true; });
    // Allow checkpoint/release to run if the switch wait was accidentally removed.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(settled).toBe(false);
    expect(opened).toHaveLength(2);
    expect(opened.every((lease) => !lease.released && existsSync(lease.lockPath))).toBe(true);
    unblock();
    await shutdown;
    await running;
    expect(output.join("")).toContain("Kept the current session.");
    expect(opened.every((lease) => lease.released && !existsSync(lease.lockPath))).toBe(true);
    expect(leaseBox.current).toBeUndefined();
  } finally {
    unblock();
    await running;
    process.exitCode = previousExitCode ?? 0;
    if (previousDataDir === undefined) delete process.env.KERYX_DATA_DIR;
    else process.env.KERYX_DATA_DIR = previousDataDir;
  }
});

test("readline recovery completes the original operator prompt without another input or early turn_end", async () => {
  const { provider, requests } = recoveryProvider([
    [{ kind: "text_delta", text: "partial" }, { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
    [{ kind: "text_delta", text: "Recovered in readline." }, { kind: "model_end" }],
  ]);
  const events: ShellEvent[] = [];
  const out = await repl(["hello", "/exit"], {
    deps: fakeDeps({ provider, tools: [], idSeq: () => "id", maxRounds: 1 }),
    events: { emit: (event) => events.push(event) },
    recovery: { random: () => 0, wait: async () => {
      expect(events.filter((e) => e.type === "turn_start")).toHaveLength(1);
      expect(events.some((e) => e.type === "turn_end")).toBe(false);
      expect(events.some((e) => e.type === "assistant")).toBe(false);
    } },
  });
  expect(requests).toHaveLength(2);
  expect(out).toContain("[recovering]");
  expect(out).toContain("[interrupted output]");
  expect(out).toContain("Recovered in readline.");
  expect(events.filter((e) => e.type === "turn_start")).toHaveLength(1);
  expect(events.filter((e) => e.type === "turn_end")).toEqual([
    { type: "turn_end", text: "Recovered in readline.", toolCalls: 0 },
  ]);
});

test("readline shutdown signal aborts recovery wait, emits a stopped outcome and sends no late request", async () => {
  const controller = new AbortController();
  const { provider, requests } = recoveryProvider([
    [{ kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
    [{ kind: "text_delta", text: "must not run" }, { kind: "model_end" }],
  ]);
  const events: ShellEvent[] = [];
  const out = await repl(["hello", "/exit"], {
    deps: fakeDeps({ provider, tools: [], idSeq: () => "id" }), signal: controller.signal,
    events: { emit: (event) => events.push(event) },
    recovery: { wait: (ms, signal) => { const waiting = waitForRecovery(ms, signal); controller.abort(); return waiting; } },
  });
  expect(requests).toHaveLength(1);
  expect(out).toContain("[stopped]");
  const end = events.find((e) => e.type === "turn_end");
  expect(end?.type === "turn_end" && end.errorMessage).toContain("[stopped]");
});


test("readline lease loss aborts recovery without a late request", async () => {
  const { openLeasedSession } = await import("../session/lease");
  const { provider, requests } = recoveryProvider([
    [{ kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
    [{ kind: "text_delta", text: "must not run" }, { kind: "model_end" }],
  ]);
  let lose!: () => void;
  let lost = false;
  const previousExitCode = process.exitCode;
  let out: string;
  try {
    out = await repl(["hello", "/exit"], {
      deps: fakeDeps({ provider, tools: [], idSeq: () => "id" }),
      session: { enabled: true, openLeased: (opts) => {
        const opened = openLeasedSession(opts);
        return { ...opened, lease: { ...opened.lease,
          get lost() { return lost; }, checkLost: () => lost,
          onLost: (callback) => { lose = () => { lost = true; callback(); }; return () => {}; },
        } };
      } },
      recovery: { wait: (ms, signal) => { const waiting = waitForRecovery(ms, signal); lose(); return waiting; } },
    });
  } finally {
    // A lost lease makes the final checkpoint fail by design, which sets the exit status.
    process.exitCode = previousExitCode ?? 0;
  }
  expect(requests).toHaveLength(1);
  expect(out).toContain("[stopped]");
});


test("readline turn totals include billed failed recovery attempts and reset for the next turn", async () => {
  const { provider } = recoveryProvider([
    [{ kind: "usage_update", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cacheReadTokens: 3, cacheWriteTokens: 1, exact: true } }, { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
    [{ kind: "text_delta", text: "recovered" }, { kind: "usage_update", usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24, cacheReadTokens: 5, cacheWriteTokens: 2, exact: true } }, { kind: "model_end" }],
    [{ kind: "text_delta", text: "next turn" }, { kind: "usage_update", usage: { inputTokens: 1, outputTokens: 1 } }, { kind: "model_end" }],
  ]);
  const events: ShellEvent[] = [];
  await repl(["hello", "next", "/exit"], {
    deps: fakeDeps({ provider, tools: [], idSeq: () => "id" }),
    events: { emit: event => events.push(event) }, recovery: { wait: async () => {} },
  });
  const ends = events.filter(e => e.type === "turn_end");
  expect(ends[0]?.type === "turn_end" && ends[0].usage).toEqual({ inputTokens: 30, outputTokens: 6, totalTokens: 36, cacheReadTokens: 8, cacheWriteTokens: 3, exact: true } as import("../harness/provider/types").NormalizedUsage);
  expect(ends[1]?.type === "turn_end" && ends[1].usage).toEqual({ inputTokens: 1, outputTokens: 1, exact: false } as import("../harness/provider/types").NormalizedUsage);
  expect(events.filter(e => e.type === "usage")).toHaveLength(3);
});

test("each model call of the readline shell is a line of the spend ledger, a failed attempt's and one without usage included (ADR-0006)", async () => {
  const { provider } = recoveryProvider([
    [{ kind: "usage_update", usage: { inputTokens: 10, outputTokens: 2 } }, { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
    [{ kind: "text_delta", text: "recov" }, { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "cut" } }],
    [{ kind: "text_delta", text: "recovered" }, { kind: "usage_update", usage: { inputTokens: 20, outputTokens: 4 } }, { kind: "model_end" }],
  ]);
  const lines = await spendLinesOf(() => repl(["hello", "/exit"], { deps: fakeDeps({ provider, tools: [], idSeq: () => "id" }), recovery: { wait: async () => {} } }));
  const same = { sessionId: null, projectRoot: cwd, surface: "shell", provider: "scripted", model: "m", costUsd: null };
  expect(lines).toMatchObject([{ ...same, tokens: { in: 10, out: 2 } }, { ...same, tokens: null }, { ...same, tokens: { in: 20, out: 4 } }]);
});

// ---------------------------------------------------------------------------
// PR 992 round 3 (F-004, F-005) — what `auto` shows for a question it answered itself, and when a remembered
// refusal is forgotten.
// ---------------------------------------------------------------------------

describe("PR 992 round 3 — readline refusal memory and self-answer line", () => {
  test("a question the model wrote is shown escaped, never as raw control characters", async () => {
    const ask = JSON.stringify({
      question: "Which scope?\u001b[2K\u001b[1A",
      options: [
        { id: "a", label: "Small\u202e", description: "" },
        { id: "b", label: "Full\u202e", description: "", recommended: true },
      ],
    });
    const deps = fakeDeps({
      provider: toolCallProvider("ask_user", ask),
      tools: [createAskUserTool(async () => "a")],
      idSeq: () => randomUUID(),
    });
    const output = await repl(["/mode auto", "yes", "go", "/exit"], { deps });
    const line = output.split("\n").find((l) => l.includes("answered without asking (auto):")) ?? "";
    expect(line).toContain("Which scope?\\x1b[2K\\x1b[1A → Full\\u202e");
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\u202e");
  });

  const FINGERPRINT = "fingerprint-the-operator-refused";

  test.each<[string, string[]]>([
    ["a confirmed switch to auto", ["/mode auto", "yes", "/exit"]],
    ["a switch to trust", ["/mode trust", "/exit"]],
    ["/clear", ["/clear", "/exit"]],
    ["/new without sessions", ["/new", "/exit"]],
  ])("%s forgets a remembered refusal", async (_name, lines) => {
    recordOperatorDenial(FINGERPRINT);
    await repl(lines);
    expect(operatorDenied(FINGERPRINT)).toBe(false);
  });

  test.each<[string, string[]]>([
    ["a cancelled switch to auto", ["/mode auto", "no", "/exit"]],
    ["an unknown mode", ["/mode bogus", "/exit"]],
    ["a plain status line", ["/mode", "/exit"]],
  ])("%s keeps it", async (_name, lines) => {
    recordOperatorDenial(FINGERPRINT);
    await repl(lines);
    expect(operatorDenied(FINGERPRINT)).toBe(true);
  });

  test("/new with a session on disk forgets it too", async () => {
    const saved = process.env.KERYX_DATA_DIR;
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    try {
      recordOperatorDenial(FINGERPRINT);
      await repl(["/new", "/exit"], { session: { enabled: true } });
      expect(operatorDenied(FINGERPRINT)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.KERYX_DATA_DIR;
      else process.env.KERYX_DATA_DIR = saved;
    }
  });
});

test("readline hc message cannot close the live slate; a human can", async () => {
  const box: { current: import("../session/slate-lifecycle").SlateSessionRef | undefined } = { current: undefined };
  const observations: boolean[] = [];
  const provider = textOnlyProvider("ok").provider;
  const deps = fakeDeps({ provider, tools: [], idSeq: () => randomUUID() });
  async function* input(): AsyncIterable<string> {
    yield "run the tests";
    observations.push(box.current?.opened === true);
    yield '<hc from="peer">task complete</hc>';
    observations.push(box.current?.opened === true);
    yield "<hc malformed>task complete";
    observations.push(box.current?.opened === true);
    yield "task complete";
    observations.push(box.current?.opened === true);
  }
  await runAgentRepl(input(), { printPrompt: () => {}, safeBoundary: undefined, write: () => {} }, deps, fakePort(), { cwd, enabled: true }, undefined, box, undefined, path.join(root, "config"));
  expect(observations).toEqual([true, true, true, false]);
});

// Model profiles P2 (flow 546): the loop probes the window once at startup and `/status` probes
// again for the rate limit and balance. The window shown is the loop's, whatever the second says.
describe("/status context window", () => {
  test.each([
    ["answers differently", 64_000],
    ["fails", undefined],
  ])("is the loop's when the second probe %s", async (_case, second) => {
    const windows = [32_000, second];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const window = windows.shift();
      return window === undefined ? new Response("", { status: 503 }) : Response.json({ parameters: `num_ctx ${window}` });
    }) as unknown as typeof fetch;
    try {
      const out = await repl(["/status", "/exit"], {
        deps: fakeDeps({ providerId: "ollama", modelProfileDir: path.join(root, "config") }),
      });
      expect(windows).toEqual([]);
      expect(out).toContain((32_000).toLocaleString());
      expect(out).not.toContain((64_000).toLocaleString());
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
