// Flow 290 T8/T9/T10 (AC1-AC8, AC10): a dispatching `flow-next` end to end —
// a real git repository, a real flow package driven through the real flow
// service, real worktrees and commits, and the real agent driver. Only the
// model (a scripted provider), the health gate and the wall-clock timer are
// replaced, and only through `runTriggerOnce`'s declared seams.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runTriggerOnce, triggerCommand } from "./trigger";
import { defaultMakeProvider, deniedUnattendedApproval, dispatchLockPath, providerReportsUsage, sandboxedHealthGate, triggerDispatchScratchParent, type HealthGateResult } from "./trigger-dispatch";
import type { ApproverProvenance } from "./agent";
import { planUnattendedSandbox, type UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import { evaluateTriggerBudget, reserveTriggerSpend } from "../trigger/run";
import { openReservations } from "../trigger/record";
import { homedir } from "node:os";
import { flowServiceDeps } from "./flow";
import { createFlowService, TaskClaimRefused } from "../flow/service";
import type { FlowService, FlowTask } from "../flow/types";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { triggersConfigPath } from "../trigger/config";
import { appendTriggerRunRecord, readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { withFileLock } from "../lib/fs";
import { getProjectPermissionMode, setProjectPermissionMode } from "../lib/permission-mode-config";
import { loadShellPermissions, shellPermissionsPath } from "../lib/shell-permissions";
import { acquireCwd, releaseCwd } from "../lib/test-cwd";
import { addProviderAccount } from "../lib/provider-accounts";
import { FakeProvider } from "../harness/provider/fake-provider";
import { normalizeRoutingConfig, type NormalizedRoutingConfig } from "../harness/routing/config";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { createRoutingSnapshot, type RoutingSnapshot } from "../harness/routing/snapshot";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd }).toString().trim();
}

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

type Round = Partial<NormalizedEvent>[] | ((request: NormalizedRequest, opts: StreamOptions) => Promise<Partial<NormalizedEvent>[]>);

function scripted(rounds: Round[]): ProviderPort & { calls: () => number } {
  let call = 0;
  return {
    calls: () => call,
    describe: () => DESCRIPTION,
    stream: (request, opts) => {
      const round = rounds[call] ?? [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        const events = typeof round === "function" ? await round(request, opts) : round;
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

const NEW_FILE_PATCH = ["--- /dev/null", "+++ b/src/new.ts", "@@ -0,0 +1 @@", "+export const made = 1;", ""].join("\n");

function toolCall(tool: string, input: Record<string, unknown>, id = "c1"): Partial<NormalizedEvent>[] {
  return [
    { kind: "tool_call_start", toolCallId: id, toolName: tool },
    { kind: "tool_call_end", toolCallId: id, input: JSON.stringify(input) },
  ];
}

const USAGE_ROUND_1: Partial<NormalizedEvent> = { kind: "usage_update", usage: { inputTokens: 1000, outputTokens: 200 } };
/** A response that reports usage of zero — every scripted response reports usage (AC14's guard). */
const USAGE_NONE: Partial<NormalizedEvent> = { kind: "usage_update", usage: { inputTokens: 0, outputTokens: 0 } };

const RATES = { inputUsdPerMTok: 3, outputUsdPerMTok: 15 };
/** 1000 in + 200 out at the rates above. */
const ROUND_1_USD = (1000 * 3 + 200 * 15) / 1_000_000;

function activeRoutingConfig(scope: "all-connected" | "allowlist" = "all-connected"): NormalizedRoutingConfig {
  return normalizeRoutingConfig({
    project: {
      schemaVersion: 2,
      categories: { unattended: { mode: "class", modelClass: "frontier" } },
      classes: {
        frontier: {
          candidates: [{ target: { providerId: "other", modelId: "frontier" }, enabled: true, priority: 100 }],
          selection: "priority",
          fallbackClasses: [],
        },
      },
      providers: { scope, allowlist: scope === "allowlist" ? ["other"] : [], preferSessionProvider: false },
    },
  });
}

function currentRoutingSnapshot(input: {
  config: NormalizedRoutingConfig;
  request: RoutingRequest;
  baseline: { providerId: string; modelId: string };
}, facts: Partial<RoutingSnapshot["models"][number]> = {}): RoutingSnapshot {
  return createRoutingSnapshot({
    configDigest: input.config.configDigest,
    observedAt: "2026-11-04T00:00:00.000Z",
    catalogRevision: "catalog-test",
    policyRevision: "policy-test",
    capabilityRevision: "capability-test",
    authFailedProviderIds: [],
    baseline: input.baseline,
    models: [{
      target: input.baseline,
      connected: true,
      credentialsAvailable: true,
      policyAllowed: true,
      parentAllowed: true,
      availability: "available",
      capabilities: ["tools"],
      contextLength: 100_000,
      cooldown: false,
      estimatedCostUsd: 0.01,
      observedLatencyMs: 1,
      ...facts,
    }],
  });
}

/** A "sandbox" that wraps nothing — for tests whose subject is not containment. */
const UNWRAPPED_SANDBOX: UnattendedSandboxPlan = {
  ok: true,
  kind: "bubblewrap",
  label: "bubblewrap",
  launcher: "none",
  args: [],
  env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
  wrap: (argv) => [...argv],
};

let root = "";
let service: FlowService;
let flowId = "";
let flowDir = "";
let logged: string[] = [];
let errored: string[] = [];
const realLog = console.log;
const realError = console.error;
const savedXdg = process.env["XDG_DATA_HOME"];

async function writeTriggers(triggers: unknown[]): Promise<void> {
  await writeFile(triggersConfigPath(root), JSON.stringify({ schemaVersion: 1, triggers }), "utf8");
}

function dispatchEntry(overrides: Record<string, unknown> = {}, name = "overnight"): unknown {
  return {
    name,
    on: { kind: "schedule", cron: "0 2 * * *" },
    action: {
      kind: "flow-next",
      flow: flowId,
      dispatch: { provider: "scripted", model: "m", permissionMode: "trust", rates: RATES, ceilingUsd: 1, maxSeconds: 600, ...overrides },
    },
  };
}

async function flowJson(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(root, flowDir, "flow.json"), "utf8")) as Record<string, unknown>;
}

async function lastRecord(): Promise<TriggerRunRecord> {
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error(`no run record: ${read.state}`);
  return read.records[read.records.length - 1]!;
}

function passGate(seen: string[] = []): (wt: string) => Promise<HealthGateResult> {
  return async (wt) => {
    seen.push(wt);
    return { pass: true, detail: "gate: pass" };
  };
}

async function run(provider: ProviderPort, extra: Record<string, unknown> = {}, name = "overnight"): Promise<void> {
  await runTriggerOnce(root, name, {
    service,
    dispatch: {
      makeProvider: () => provider,
      healthGate: passGate(),
      worktreeParent: path.join(root, "..", `${path.basename(root)}-wt`),
      // Tests not about containment run commands unwrapped; the sandbox has its
      // own tests below, run against the real launcher where one works.
      planSandbox: () => UNWRAPPED_SANDBOX,
      ...extra,
    },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "fixture@example.invalid"]);
  git(root, ["config", "user.name", "fixture"]);
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "fixture"]);
  service = createFlowService(flowServiceDeps());
  const created = await service.init({ cwd: root, title: "Dispatch fixture" });
  flowId = created.flow.id;
  flowDir = created.dir;
  const acFile = path.join(root, flowDir, "acceptance-criteria.md");
  await writeFile(acFile, (await readFile(acFile, "utf8")).replace(/- AC1:.*$/m, "- AC1: the made constant exists, proven by a test"), "utf8");
  await service.freeze({ cwd: root, id: flowId });
  await service.start({ cwd: root, id: flowId });
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "flow package"]);
  logged = [];
  errored = [];
  console.log = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
  console.error = (...parts: unknown[]) => {
    errored.push(parts.map(String).join(" "));
  };
  process.exitCode = 0;
  // Real git commits and flow init must finish before a test can use this fixture.
}, 30_000);

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  if (savedXdg === undefined) delete process.env["XDG_DATA_HOME"];
  else process.env["XDG_DATA_HOME"] = savedXdg;
  await rm(root, { recursive: true, force: true });
  await rm(path.join(root, "..", `${path.basename(root)}-wt`), { recursive: true, force: true });
  // Let worktree cleanup finish before the next fixture reuses module state.
}, 30_000);

describe("AC1/AC2/AC5/AC6: a dispatch drives the next task from never-started to done", () => {
  test("success: attempt started before the model, task done with a runLink, commit on trigger/<flow>-<task>, cost recorded, AC untouched", async () => {
    await writeTriggers([dispatchEntry()]);
    const before = await flowJson();
    const acBefore = await readFile(path.join(root, flowDir, "acceptance-criteria.md"), "utf8");
    let attemptsWhenModelCalled = -1;
    const gateSeen: string[] = [];
    const provider = scripted([
      async () => {
        // AC2: the attempt is recorded BEFORE the model is called.
        const tasks = (await flowJson())["tasks"] as { id: string; attempts?: { log: { outcome: string }[] } }[];
        attemptsWhenModelCalled = tasks.find((t) => t.id === "T1")?.attempts?.log.length ?? 0;
        return [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }];
      },
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);

    await run(provider, { healthGate: passGate(gateSeen) });

    expect(process.exitCode ?? 0).toBe(0);
    expect(attemptsWhenModelCalled).toBe(1);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.dispatch?.task).toBe("T1");
    expect(record.dispatch?.closing).toBe("done");
    expect(record.dispatch?.branch).toBe(`trigger/${flowId}-T1`);
    expect(record.cost).toEqual({ recorded: true, usd: ROUND_1_USD, tokens: { input: 1000, output: 200 } });

    const after = await flowJson();
    const t1 = (after["tasks"] as { id: string; status: string; disposition?: string; runLink?: { runId: string }; attempts?: { count: number; log: { outcome: string }[] } }[]).find((t) => t.id === "T1")!;
    expect(t1.status).toBe("done");
    expect(t1.disposition).toBe("completed");
    expect(t1.runLink?.runId).toBe(record.dispatch?.runId);
    expect(t1.attempts?.log[0]?.outcome).toBe("started");

    // The work is on the trigger branch, committed, never on main.
    expect(git(root, ["show", `trigger/${flowId}-T1:src/new.ts`])).toBe("export const made = 1;");
    expect(git(root, ["ls-tree", "--name-only", "-r", "main"])).not.toContain("src/new.ts");
    expect(gateSeen).toHaveLength(1);
    // The worktree is gone; the branch stays.
    expect(git(root, ["worktree", "list"]).split("\n")).toHaveLength(1);

    // AC5: status, AC checksum and the AC file are untouched by the dispatch.
    expect(after["status"]).toBe(before["status"]);
    expect(after["acChecksum"]).toBe(before["acChecksum"]);
    expect(await readFile(path.join(root, flowDir, "acceptance-criteria.md"), "utf8")).toBe(acBefore);
  });

  test("provider failure: attempt failed with the reason, tokens still recorded, exit 1", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([
      [USAGE_ROUND_1, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }],
    ]);
    await run(provider);
    expect(process.exitCode).toBe(1);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.dispatch?.closing).toBe("failed");
    expect(record.detail).toContain("provider error");
    expect(record.cost).toEqual({ recorded: true, usd: ROUND_1_USD, tokens: { input: 1000, output: 200 } });
    const t1 = ((await flowJson())["tasks"] as { id: string; status: string; attempts?: { log: { outcome: string; detail?: string }[] } }[]).find((t) => t.id === "T1")!;
    expect(t1.status).not.toBe("done");
    expect(t1.attempts?.log.map((e) => e.outcome)).toEqual(["started", "failed"]);
  });

  test("review r1 (item 1, MAJOR regression): a tool that throws is recorded as a crashed/failed run, not a silent completion", async () => {
    await writeTriggers([dispatchEntry()]);
    // AC4 (flow 354, L-12) hardened `runAgentTurn`'s sequential tool loop so a
    // throwing tool no longer makes the turn's promise reject — this used to
    // be the ONLY crash signal `dispatchLocked` had. `RunAgentTurnResult.
    // caughtToolErrors` restores it: this test drives a REAL throwing tool
    // (`extraTools`, a test-only seam — every real roster tool is
    // deliberately defensive and never throws) through the real dispatch
    // wiring and asserts the run is still recorded failed.
    const throwingTool: InteractiveTool = {
      definition: {
        name: "throwing_test_tool",
        description: "test-only: always throws",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        risk: "read",
      },
      invoke: async () => {
        throw new Error("tool boom");
      },
    };
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("throwing_test_tool", {}), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    await run(provider, { extraTools: [throwingTool] });

    expect(process.exitCode).toBe(1);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.dispatch?.closing).toBe("failed");
    expect(record.detail).toContain("throwing_test_tool");
    expect(record.detail).toContain("tool boom");
    const t1 = ((await flowJson())["tasks"] as { id: string; status: string; attempts?: { log: { outcome: string }[] } }[]).find((t) => t.id === "T1")!;
    expect(t1.status).not.toBe("done");
    expect(t1.attempts?.log.map((e) => e.outcome)).toEqual(["started", "failed"]);
  }, 15_000);

  test("timeout: the wall-clock limit aborts the turn; attempt failed as timed out", async () => {
    await writeTriggers([dispatchEntry({ maxSeconds: 5 })]);
    let fire: (() => void) | undefined;
    let armedMs = 0;
    const provider = scripted([
      async (request, opts) => {
        const signal = opts.signal ?? (request as { signal?: AbortSignal }).signal;
        const aborted = new Promise<void>((resolve) => {
          if (signal?.aborted === true) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        fire?.(); // the limit elapses while the model is still working
        await aborted;
        return [USAGE_ROUND_1, { kind: "model_end" }];
      },
    ]);
    await run(provider, {
      armTimeout: (ms: number, f: () => void) => {
        armedMs = ms;
        fire = f;
        return () => {};
      },
    });
    expect(armedMs).toBe(5000);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("timed out after 5s");
    const t1 = ((await flowJson())["tasks"] as { id: string; attempts?: { log: { outcome: string }[] } }[]).find((t) => t.id === "T1")!;
    expect(t1.attempts?.log.map((e) => e.outcome)).toEqual(["started", "failed"]);
  });

  test("health-gate failure: the commit stays on the branch but the task is NOT done — attempt failed", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider, { healthGate: async () => ({ pass: false, detail: "gate: fail — typecheck" }) });
    expect(process.exitCode).toBe(1);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("health gate failed");
    expect(git(root, ["show", `trigger/${flowId}-T1:src/new.ts`])).toBe("export const made = 1;");
    const t1 = ((await flowJson())["tasks"] as { id: string; status: string; attempts?: { log: { outcome: string }[] } }[]).find((t) => t.id === "T1")!;
    expect(t1.status).not.toBe("done");
    expect(t1.attempts?.log.map((e) => e.outcome)).toEqual(["started", "failed"]);
  });
});

describe("flow 565: the operator closes the flow while a run is going on", () => {
  const YES = async () => ({ operatorWords: "yes", confirmedVia: "terminal" as const });
  const closeIt = () => service.close({ cwd: root, id: flowId, kind: "abandoned", reason: "no longer needed", confirm: YES });
  const flowFile = () => readFile(path.join(root, flowDir, "flow.json"), "utf8");

  test("work that passed: the run says the flow was closed and where the work is; the flow file is left alone; a reopen brings the open attempt back", async () => {
    await writeTriggers([dispatchEntry()]);
    let closed = "";
    const provider = scripted([
      async () => {
        await closeIt();
        closed = await flowFile();
        return [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }];
      },
    ]);
    await run(provider);

    const record = await lastRecord();
    expect(record.outcome).toBe("flow-closed");
    const tip = git(root, ["rev-parse", `trigger/${flowId}-T1`]).slice(0, 8);
    expect(record.detail).toStartWith(
      `flow ${flowId} was closed while this run was working on task T1; nothing was written to the flow, and attempt 1 stays open. ` +
        `The work passed its checks and is committed on trigger/${flowId}-T1 (${tip}).`,
    );
    expect(record.detail).not.toContain("failed");
    expect(record.dispatch).toMatchObject({ flow: flowId, task: "T1", attempt: 1, branch: `trigger/${flowId}-T1` });
    expect(record.dispatch?.closing).toBeUndefined();
    expect(record.cost).toMatchObject({ recorded: true, usd: ROUND_1_USD });
    expect(process.exitCode ?? 0).toBe(0);
    expect(await flowFile()).toBe(closed);

    // After a reopen the attempt is still open: no dispatch touches the task until someone ends it.
    await service.reopen({ cwd: root, id: flowId, reason: "needed again", confirm: YES });
    const next = await service.next({ cwd: root, id: flowId });
    expect(next).toMatchObject({ kind: "ready", task: { id: "T1" }, resume: { kind: "unresolved", reason: "attempt-not-closed" } });
    await run(scripted([]));
    expect((await lastRecord()).dispatch?.refusal).toBe("open-attempt");
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "failed", detail: "the flow was closed" });
    expect(await service.next({ cwd: root, id: flowId })).toMatchObject({ kind: "ready", resume: { kind: "ended" } });
  }, 30_000);

  test("work that did not pass: the same outcome, with the reason the run ended, and exit 1", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([
      async () => {
        await closeIt();
        return [USAGE_ROUND_1, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }];
      },
    ]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("flow-closed");
    expect(record.detail).toContain("was closed while this run was working on task T1");
    expect(record.detail).toContain("The run did not finish the task: provider error");
    expect(process.exitCode).toBe(1);
  });

  test("closed before the attempt starts: refused as not in progress, before any model call", async () => {
    await writeTriggers([dispatchEntry()]);
    const real = service;
    service = { ...real, taskAttempt: async (input) => { await closeIt(); return real.taskAttempt(input); } };
    const provider = scripted([]);
    await run(provider);
    expect(provider.calls()).toBe(0);
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.dispatch?.refusal).toBe("flow-not-in-progress");
    expect(record.detail).toContain(`flow ${flowId} was closed`);
    // The spend reservation is settled by this record.
    const runs = await readTriggerRuns(root);
    expect(runs.state === "present" ? openReservations(runs.records) : undefined).toEqual([]);
  });
});

describe("AC3: refusals happen before any model call, are recorded, exit 0", () => {
  async function expectRefused(code: string, provider = scripted([])): Promise<void> {
    const attemptsBefore = JSON.stringify(((await flowJson())["tasks"] as { attempts?: unknown }[]).map((t) => t.attempts));
    await run(provider);
    expect(process.exitCode ?? 0).toBe(0);
    expect(provider.calls()).toBe(0);
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.dispatch?.refusal).toBe(code as never);
    const attemptsAfter = JSON.stringify(((await flowJson())["tasks"] as { attempts?: unknown }[]).map((t) => t.attempts));
    expect(attemptsAfter).toBe(attemptsBefore);
  }

  async function patchFlowJson(mutate: (flow: Record<string, unknown>) => void): Promise<void> {
    const flow = await flowJson();
    mutate(flow);
    await writeFile(path.join(root, flowDir, "flow.json"), `${JSON.stringify(flow, null, 2)}\n`, "utf8");
  }

  test("flow not in progress", async () => {
    await writeTriggers([dispatchEntry()]);
    await service.block({ cwd: root, id: flowId, reason: "waiting on the operator" });
    await expectRefused("flow-not-in-progress");
  });

  test("flow not frozen", async () => {
    await writeTriggers([dispatchEntry()]);
    await patchFlowJson((flow) => {
      flow["acChecksum"] = null;
    });
    await expectRefused("flow-not-frozen");
  });

  test("flow next is none (nothing left to do)", async () => {
    await writeTriggers([dispatchEntry()]);
    await patchFlowJson((flow) => {
      for (const task of flow["tasks"] as { status: string }[]) task.status = "done";
    });
    await expectRefused("nothing-ready");
  });

  test("flow next is blocked", async () => {
    await writeTriggers([dispatchEntry()]);
    await patchFlowJson((flow) => {
      const tasks = flow["tasks"] as { id: string; status: string; dependsOn?: string[] }[];
      for (const task of tasks) {
        if (task.id === "T1") task.dependsOn = ["T2"];
        else if (task.id === "T2") task.dependsOn = ["T1"];
        else task.status = "done";
      }
    });
    await expectRefused("blocked");
  });

  test("the ready task has an open attempt", async () => {
    await writeTriggers([dispatchEntry()]);
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "started", detail: "someone else" });
    await expectRefused("open-attempt");
  });

  test("the ready task has a lane in a task-prs flow; the same record in a single-pr flow does not count", async () => {
    await writeTriggers([dispatchEntry()]);
    const withLane = (delivery: string, lane: unknown = { branch: "feat/flow-t1", pr: "https://github.com/acme/app/pull/7" }) =>
      patchFlowJson((flow) => {
        flow["delivery"] = delivery;
        flow["branch"] = "feat/flow";
        const task = (flow["tasks"] as { id: string; lane?: unknown }[]).find((item) => item.id === "T1")!;
        task.lane = lane;
      });
    await withLane("task-prs");
    await expectRefused("task-has-lane");
    expect((await lastRecord()).detail).toContain("https://github.com/acme/app/pull/7");
    await withLane("task-prs", { branch: "feat/flow-t1" });
    await expectRefused("task-has-lane");
    expect((await lastRecord()).detail).toContain("has a lane (feat/flow-t1)");

    await withLane("single-pr");
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider);
    expect((await lastRecord()).outcome).toBe("ok");
  });

  /** The fixture as a `task-prs` flow, with fields of its tasks replaced. */
  const asTaskPrs = (tasks: Record<string, Partial<FlowTask>> = {}) =>
    patchFlowJson((flow) => {
      flow["delivery"] = "task-prs";
      flow["branch"] = "feat/flow";
      for (const task of flow["tasks"] as FlowTask[]) Object.assign(task, tasks[task.id]);
    });

  const working = () => scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);

  test("a task that lands code is refused in a task-prs flow, lane or no lane; in a single-pr flow it is dispatched", async () => {
    await writeTriggers([dispatchEntry()]);
    for (const kind of ["implement", "test", "docs"] as const) {
      await asTaskPrs({ T1: { kind } });
      await expectRefused("task-needs-lane");
      expect((await lastRecord()).detail).toContain(`task T1 (${kind}) lands code`);
    }
    await asTaskPrs({ T1: { kind: "implement", lane: { branch: "feat/flow-t1" } } });
    await expectRefused("task-has-lane");

    await patchFlowJson((flow) => {
      flow["delivery"] = "single-pr";
      delete (flow["tasks"] as FlowTask[])[0]!.lane;
    });
    await run(working());
    expect((await lastRecord()).outcome).toBe("ok");
  });

  test("a task that lands no code runs in a task-prs flow unless work in flight may hold its files", async () => {
    await writeTriggers([dispatchEntry()]);
    const lane = { branch: "feat/flow-t2" };
    // T1 is a context task. Without recorded files it may touch any file.
    await asTaskPrs({ T2: { files: ["src/a.ts"], lane } });
    await expectRefused("files-held");
    expect((await lastRecord()).detail).toContain("files-held: T2");
    await asTaskPrs({ T1: { files: ["src/a.ts"] } });
    await expectRefused("files-held");

    await asTaskPrs({ T1: { files: ["src/new.ts"] } });
    await run(working());
    expect((await lastRecord()).outcome).toBe("ok");
  });

  describe("the claim is made under the flow lock, before the model", () => {
    /** Runs a dispatch while another session does `meanwhile` just before the claim. */
    async function expectClaimLost(code: string, meanwhile: () => Promise<unknown>): Promise<void> {
      const real = service;
      let after = "";
      service = {
        ...real,
        taskClaim: async (input) => {
          await meanwhile();
          after = JSON.stringify(await flowJson());
          return real.taskClaim(input);
        },
      };
      const provider = scripted([]);
      await run(provider);
      service = real;
      expect(after).not.toBe("");
      expect(provider.calls()).toBe(0);
      expect(process.exitCode ?? 0).toBe(0);
      const record = await lastRecord();
      expect(record.outcome).toBe("dispatch-refused");
      expect(record.dispatch?.refusal).toBe(code as never);
      expect(record.detail).toContain("changed while the run was being prepared");
      // The other session's record is as it left it, the worktree is gone and the reservation is settled.
      expect(JSON.stringify(await flowJson())).toBe(after);
      expect(git(root, ["worktree", "list"]).split("\n")).toHaveLength(1);
      const runs = await readTriggerRuns(root);
      expect(runs.state === "present" ? openReservations(runs.records) : undefined).toEqual([]);
    }

    const target = () => ({ cwd: root, id: flowId, taskId: "T1" });
    const branches = () => git(root, ["branch", "--list", "trigger/*", "--format=%(refname:short)"]);

    test("somebody opened an attempt meanwhile, in either delivery mode", async () => {
      await writeTriggers([dispatchEntry()]);
      const real = service;
      const start = () => real.taskAttempt({ ...target(), outcome: "started", detail: "session worker" });
      await expectClaimLost("open-attempt", start);
      await real.taskAttempt({ ...target(), outcome: "failed", detail: "stopped" });
      await asTaskPrs();
      await expectClaimLost("open-attempt", start);
    });

    test("somebody recorded a lane, or closed the task, meanwhile", async () => {
      await writeTriggers([dispatchEntry()]);
      await asTaskPrs();
      const real = service;
      await expectClaimLost("task-has-lane", () => real.taskLane({ ...target(), branch: "feat/flow-t1" }));
      await real.taskLane({ ...target(), clear: "r" });
      await expectClaimLost("nothing-ready", () => real.taskDone(target()));
    });

    test("somebody blocked the flow, or used the last attempt, meanwhile", async () => {
      await writeTriggers([dispatchEntry({ maxAttempts: 1 })]);
      const real = service;
      await expectClaimLost("flow-not-in-progress", () => real.block({ cwd: root, id: flowId, reason: "r" }));
      await real.unblock({ cwd: root, id: flowId });
      await expectClaimLost("attempt-cap", async () => {
        await real.taskAttempt({ ...target(), outcome: "started" });
        await real.taskAttempt({ ...target(), outcome: "failed", detail: "stopped" });
      });
    });

    test("a lost claim removes the branch the run created, and keeps one that was there before", async () => {
      await writeTriggers([dispatchEntry()]);
      const real = service;
      await expectClaimLost("open-attempt", () => real.taskAttempt({ ...target(), outcome: "started" }));
      expect(branches()).toBe("");
      await real.taskAttempt({ ...target(), outcome: "failed", detail: "stopped" });
      git(root, ["branch", `trigger/${flowId}-T1`]);
      await expectClaimLost("open-attempt", () => real.taskAttempt({ ...target(), outcome: "started" }));
      expect(branches()).toBe(`trigger/${flowId}-T1`);
    });

    test("of two claims at once one wins; `flow task attempt` stays unconditional", async () => {
      const claim = () => service.taskClaim({ ...target(), maxAttempts: 3 });
      const results = await Promise.allSettled([claim(), claim()]);
      expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      const lost = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toBeInstanceOf(TaskClaimRefused);
      const flow = await service.taskAttempt({ ...target(), outcome: "started" });
      expect(flow.tasks.find((task) => task.id === "T1")?.attempts?.count).toBe(2);
    });
  });

  test("the task's attempt count reached the cap", async () => {
    await writeTriggers([dispatchEntry({ maxAttempts: 1 })]);
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "started" });
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "failed", detail: "earlier run" });
    await expectRefused("attempt-cap");
  });

  test("one earlier run is one attempt against the cap, though its log holds a start and an end", async () => {
    await writeTriggers([dispatchEntry({ maxAttempts: 2 })]);
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "started" });
    await service.taskAttempt({ cwd: root, id: flowId, taskId: "T1", outcome: "failed", detail: "earlier run" });
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.dispatch?.attempt).toBe(2);
  });

  test("another dispatch holds the flow's dispatch lock (real overlap)", async () => {
    await writeTriggers([dispatchEntry()]);
    let resolveInside!: () => void;
    const inside = new Promise<void>((r) => {
      resolveInside = r;
    });
    let release!: () => void;
    const released = new Promise<void>((r) => {
      release = r;
    });
    const holder = withFileLock(dispatchLockPath(root, flowId), async () => {
      resolveInside();
      await released;
    });
    await inside;
    try {
      await expectRefused("dispatch-locked");
    } finally {
      release();
      await holder;
    }
  });
});

describe("AC4: fail closed — the entry's mode only; stored `auto` and a saved allowlist are ignored", () => {
  test("seeded stored auto + saved `bash *`/`echo *`: under entry mode `ask` every non-read call is denied and recorded", async () => {
    const config = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-xdg-"));
    process.env["XDG_DATA_HOME"] = config;
    try {
      expect(setProjectPermissionMode(root, "auto")).toBe(true);
      await mkdir(path.dirname(shellPermissionsPath()), { recursive: true });
      await writeFile(shellPermissionsPath(), JSON.stringify({ allow: ["bash *", "echo *"] }), "utf8");
      // The seed is live: the interactive shell WOULD read both.
      expect(getProjectPermissionMode(root)).toBe("auto");
      expect(loadShellPermissions().allow).toContain("echo *");

      await writeTriggers([dispatchEntry({ permissionMode: "ask" })]);
      const provider = scripted([
        [
          USAGE_ROUND_1,
          ...toolCall("shell_exec", { command: "echo hi > proof.txt" }, "c1"),
          ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }, "c2"),
          { kind: "model_end" },
        ],
        [USAGE_NONE, { kind: "text_delta", text: "could not proceed" }, { kind: "model_end" }],
      ]);
      await run(provider);

      const record = await lastRecord();
      const denied = (record.dispatch?.denials ?? []).map((d) => d.tool).sort();
      expect(denied).toEqual(["apply_patch", "shell_exec"]);
      for (const d of record.dispatch?.denials ?? []) {
        expect(d.reason).toContain('permission mode "ask"');
        expect(d.reason).toContain("denied");
      }
      expect(record.dispatch?.closing).toBe("blocked");
      // Nothing ran: no file, no commit on the trigger branch beyond main.
      expect(git(root, ["rev-parse", `trigger/${flowId}-T1`])).toBe(git(root, ["rev-parse", "main"]));
    } finally {
      await rm(config, { recursive: true, force: true });
    }
  });
});

describe("AC7/AC8: spend", () => {
  test("AC7: a trigger at its own ceiling is refused before any model call (seeded runs.jsonl), exit 0; another trigger still runs", async () => {
    await writeTriggers([dispatchEntry({ ceilingUsd: 0.5 }), dispatchEntry({ ceilingUsd: 0.5 }, "second")]);
    await appendTriggerRunRecord(root, {
      at: "2026-09-22T00:00:00.000Z",
      trigger: "overnight",
      firedBy: { kind: "schedule", cron: "0 2 * * *" },
      action: { kind: "flow-next", flow: flowId },
      outcome: "ok",
      detail: "seeded",
      cost: { recorded: true, usd: 0.5, tokens: { input: 1, output: 1 } },
    });
    const refusedProvider = scripted([]);
    await run(refusedProvider);
    expect(process.exitCode ?? 0).toBe(0);
    expect(refusedProvider.calls()).toBe(0);
    const refused = await lastRecord();
    expect(refused.outcome).toBe("budget-refused");
    expect(refused.detail).toContain("per-trigger ceiling");

    const other = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(other, {}, "second");
    expect(other.calls()).toBeGreaterThan(0);
    expect((await lastRecord()).outcome).toBe("ok");
  });

  test("AC8: a run whose estimated cost exceeds the remaining allowance is refused before any model call — no overshoot", async () => {
    const allowance = 0.001; // below one round's cost
    await writeTriggers([dispatchEntry({ ceilingUsd: allowance })]);
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }],
    ]);
    await run(provider);
    // Routing prices the request against the remaining allowance before provider I/O.
    expect(provider.calls()).toBe(0);
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.detail).toContain("routing refused the explicit unattended provider/model pin: budget-exceeded");
  });
});

describe("AC10: the maintenance lock is not held across a dispatch", () => {
  test("a separate process can take the project's maintenance lock while the agent is running", async () => {
    await writeTriggers([dispatchEntry()]);
    let childOutput = "";
    const provider = scripted([
      async () => {
        const script =
          `import { withMaintenanceLock } from ${JSON.stringify(path.join(REPO_ROOT, "src", "lib", "maintenance-lock.ts"))};\n` +
          `await withMaintenanceLock(${JSON.stringify(root)}, async () => console.log("acquired"), { waitMs: 0 });\n`;
        const child = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" });
        childOutput = `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`;
        await child.exited;
        return [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }];
      },
    ]);
    await run(provider);
    expect(childOutput.trim()).toBe("acquired");
    expect((await lastRecord()).outcome).toBe("ok");
  });
});

describe("AC1: list/status say report-only for an entry without a dispatch block", () => {
  test("report-only vs dispatch are both named", async () => {
    await writeTriggers([
      dispatchEntry(),
      { name: "report", on: { kind: "event", event: "post-merge" }, action: { kind: "flow-next", flow: flowId } },
    ]);
    await acquireCwd(root);
    try {
      await triggerCommand(["list"]);
      await triggerCommand(["status"]);
    } finally {
      releaseCwd();
    }
    const out = logged.join("\n");
    expect(out).toContain(`flow-next(${flowId}, report-only)`);
    expect(out).toContain(`flow-next(${flowId}, dispatch: scripted/m, mode trust`);
    expect(out).toContain("network off");
    expect(out.split("report-only").length - 1).toBeGreaterThanOrEqual(2); // once in list, once in status
  });
});

// ===========================================================================
// Flow 290 T13 — security review fixes (AC13, AC14, AC15, AC10 under the sandbox)
// ===========================================================================

async function records(): Promise<TriggerRunRecord[]> {
  const read = await readTriggerRuns(root);
  return read.state === "present" ? [...read.records] : [];
}

describe("the unattended approver", () => {
  test("denies, records the denial, and is marked as having nobody behind it so its no is not an operator's refusal", async () => {
    const denials: Parameters<typeof deniedUnattendedApproval>[1] = [];
    const approver = deniedUnattendedApproval("ask", denials);
    expect(await approver("shell_exec", "{}", undefined)).toBe(false);
    expect(denials).toHaveLength(1);
    expect((approver as ApproverProvenance).attended).toBe(false);
  });
});

const NO_SANDBOX: UnattendedSandboxPlan = { ok: false, reason: "no sandbox launcher: test host" };

describe("AC13: trust never runs uncontained; ask is read-only", () => {
  test("trust with no sandbox refuses before any model call, reservation, worktree or attempt — reason recorded", async () => {
    await writeTriggers([dispatchEntry({ permissionMode: "trust" })]);
    const provider = scripted([]);
    await run(provider, { planSandbox: () => NO_SANDBOX });
    expect(provider.calls()).toBe(0);
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.dispatch?.refusal).toBe("sandbox-unavailable");
    expect(record.detail).toContain("no sandbox launcher: test host");
    expect((await records()).some((r) => r.outcome === "reserved")).toBe(false);
    const t1 = ((await flowJson())["tasks"] as { id: string; attempts?: { count: number } }[]).find((t) => t.id === "T1")!;
    expect(t1.attempts?.count ?? 0).toBe(0);
    expect(git(root, ["worktree", "list"]).split("\n")).toHaveLength(1);
  });

  test("flow 457 B1: a review task takes the same containment path — trust with no sandbox refuses it before any reservation or attempt", async () => {
    const flow = await flowJson();
    (flow["tasks"] as { id: string; kind: string }[]).find((t) => t.id === "T1")!.kind = "review";
    await writeFile(path.join(root, flowDir, "flow.json"), `${JSON.stringify(flow, null, 2)}\n`, "utf8");
    await writeTriggers([dispatchEntry({ permissionMode: "trust" })]);
    const provider = scripted([]);
    await run(provider, { planSandbox: () => NO_SANDBOX });
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.dispatch?.refusal).toBe("sandbox-unavailable");
    expect((await records()).some((r) => r.outcome === "reserved")).toBe(false);
    expect(record.detail).not.toContain("review run --autonomous");
  });

  test("flow 457 B1: a contained review task reserves spend and records its attempt before the model, like any task", async () => {
    const flow = await flowJson();
    (flow["tasks"] as { id: string; kind: string }[]).find((t) => t.id === "T1")!.kind = "review";
    await writeFile(path.join(root, flowDir, "flow.json"), `${JSON.stringify(flow, null, 2)}\n`, "utf8");
    await writeTriggers([dispatchEntry({ permissionMode: "trust" })]);
    let attemptsWhenModelCalled = -1;
    const provider = scripted([
      async () => {
        const tasks = (await flowJson())["tasks"] as { id: string; attempts?: { count: number } }[];
        attemptsWhenModelCalled = tasks.find((t) => t.id === "T1")?.attempts?.count ?? 0;
        return [USAGE_NONE, { kind: "text_delta", text: "cannot dispatch reviewers" }, { kind: "model_end" }];
      },
    ]);
    await run(provider);
    expect(provider.calls()).toBeGreaterThan(0);
    expect(attemptsWhenModelCalled).toBe(1);
    expect((await records()).some((r) => r.outcome === "reserved")).toBe(true);
  });

  test("ask with no sandbox runs, but every command and patch is refused — nothing lands", async () => {
    await writeTriggers([dispatchEntry({ permissionMode: "ask" })]);
    const provider = scripted([
      [
        USAGE_NONE,
        ...toolCall("shell_exec", { command: "echo hi > proof.txt" }, "c1"),
        ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }, "c2"),
        { kind: "model_end" },
      ],
    ]);
    await run(provider, { planSandbox: () => NO_SANDBOX });
    const record = await lastRecord();
    expect(record.dispatch?.closing).toBe("blocked");
    expect(record.detail).toContain('"ask" mode, every shell_exec refused');
    expect(git(root, ["rev-parse", `trigger/${flowId}-T1`])).toBe(git(root, ["rev-parse", "main"]));
  });

  test("the default health gate runs `keryx health run` and `health gate` INSIDE the sandbox, with its env", async () => {
    const plan: UnattendedSandboxPlan = {
      ok: true,
      kind: "bubblewrap",
      label: "bubblewrap",
      launcher: "bwrap",
      args: ["--marker"],
      env: { PATH: "/usr/bin", HOME: "/scratch" },
      wrap: (argv) => ["bwrap", "--marker", "--", ...argv],
    };
    const seen: { argv: readonly string[]; env: Record<string, string> }[] = [];
    const result = await sandboxedHealthGate(root, plan, async (argv, env) => {
      seen.push({ argv, env });
      return { code: 0, out: "gate: pass" };
    });
    expect(result.pass).toBe(true);
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call.argv.slice(0, 3)).toEqual(["bwrap", "--marker", "--"]);
      expect(call.env).toEqual(plan.env);
    }
    expect(seen[0]!.argv.slice(-2)).toEqual(["health", "run"]);
    expect(seen[1]!.argv.slice(-2)).toEqual(["health", "gate"]);
  });

  test("with no sandbox the health gate does not run the worktree's code at all", async () => {
    let ran = false;
    const result = await sandboxedHealthGate(root, NO_SANDBOX, async () => {
      ran = true;
      return { code: 0, out: "" };
    });
    expect(ran).toBe(false);
    expect(result.pass).toBe(false);
  });
});

const liveSandbox = planUnattendedSandbox({
  worktree: tmpdir(),
  scratchHome: tmpdir(),
  network: false,
  readOnly: [],
  env: process.env,
  home: homedir(),
});

describe.skipIf(!liveSandbox.ok)("AC10/AC13 (live bwrap): a dispatched agent's command runs sandboxed and can take the maintenance lock", () => {
  test("shell_exec under the real sandbox takes the worktree's maintenance lock; the lock dir is never committed", async () => {
    await writeTriggers([dispatchEntry({ permissionMode: "trust" })]);
    const lockModule = path.join(REPO_ROOT, "src", "lib", "maintenance-lock.ts");
    const script =
      `import { withMaintenanceLock } from ${JSON.stringify(lockModule)}; ` +
      `await withMaintenanceLock(process.cwd(), async () => { await Bun.write("lock-proof.txt", "acquired " + (process.env.GITHUB_TOKEN ?? "no-token") + "\\n"); }, { waitMs: 0 });`;
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("shell_exec", { command: `bun -e '${script}'` }), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    const savedToken = process.env["GITHUB_TOKEN"];
    process.env["GITHUB_TOKEN"] = "ghp_must_not_reach_the_agent";
    try {
      await runTriggerOnce(root, "overnight", {
        service,
        dispatch: {
          makeProvider: () => provider,
          healthGate: passGate(),
          worktreeParent: path.join(root, "..", `${path.basename(root)}-wt`),
          // the real planner, against this host
        },
      });
    } finally {
      if (savedToken === undefined) delete process.env["GITHUB_TOKEN"];
      else process.env["GITHUB_TOKEN"] = savedToken;
    }
    const record = await lastRecord();
    // The live sandbox is the host's own: bubblewrap on Linux, Seatbelt on macOS (#1231).
    expect(record.detail).toMatch(/hardened (bubblewrap|macOS Seatbelt) sandbox, network off/);
    expect(record.outcome).toBe("ok");
    expect(git(root, ["show", `trigger/${flowId}-T1:lock-proof.txt`])).toBe("acquired no-token");
    expect(git(root, ["ls-tree", "-r", "--name-only", `trigger/${flowId}-T1`])).not.toContain(".locks");
  });
});

describe("AC14: spend is reserved before the first model call and never fails open", () => {
  const entryBits = {
    firedBy: { kind: "schedule", cron: "0 2 * * *" } as const,
    action: { kind: "flow-next", flow: "001" } as const,
  };

  test("two concurrent reservations for one trigger: exactly one gets the allowance (real overlap under the spend lock)", async () => {
    const results = await Promise.all(
      ["run-a", "run-b"].map((runId) =>
        reserveTriggerSpend(root, { runId, trigger: "overnight", ...entryBits, perTrigger: { name: "overnight", ceilingUsd: 1 } }),
      ),
    );
    const granted = results.filter((r) => r.reserved);
    const refused = results.filter((r) => !r.reserved);
    expect(granted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    if (granted[0]!.reserved) expect(granted[0]!.usd).toBe(1);
  });

  test("a killed run's reservation keeps counting until an operator resolves it with the real spend", async () => {
    await writeTriggers([dispatchEntry({ ceilingUsd: 1 })]);
    const reserved = await reserveTriggerSpend(root, {
      runId: "killed-run",
      trigger: "overnight",
      ...entryBits,
      perTrigger: { name: "overnight", ceilingUsd: 1 },
    });
    expect(reserved.reserved).toBe(true);
    // No final record — the process died. The trigger is at its ceiling.
    const blocked = await evaluateTriggerBudget(root, "flow-next", {}, { name: "overnight", ceilingUsd: 1 });
    expect(blocked.allowed).toBe(false);

    await acquireCwd(root);
    try {
      await triggerCommand(["status"]);
      expect(logged.join("\n")).toContain("open spend reservation: run killed-run");
      await triggerCommand(["resolve", "killed-run", "--spent", "0.25"]);
    } finally {
      releaseCwd();
    }
    expect(process.exitCode ?? 0).toBe(0);
    expect(openReservations(await records())).toEqual([]);
    const after = await evaluateTriggerBudget(root, "flow-next", {}, { name: "overnight", ceilingUsd: 1 });
    expect(after.allowed).toBe(true);
    if (after.allowed) expect(after.remainingUsd).toBeCloseTo(0.75, 10);
  });

  // Flow 297 (AC2): an operator-resolved reservation stays attributed to the
  // flow it was opened for — `keryx trigger resolve` copies the "reserved"
  // record's own `dispatch` block onto the `reservation-resolved` record it
  // writes, additively, exactly as the dispatcher does for the reservation itself.
  test("a killed run's dispatch attribution survives `trigger resolve` — the closing record carries the same flow/task", async () => {
    await writeTriggers([dispatchEntry({ ceilingUsd: 1 })]);
    const reserved = await reserveTriggerSpend(root, {
      runId: "killed-run-297",
      trigger: "overnight",
      ...entryBits,
      perTrigger: { name: "overnight", ceilingUsd: 1 },
      dispatch: { flow: flowId, task: "T1" },
    });
    expect(reserved.reserved).toBe(true);

    await acquireCwd(root);
    try {
      await triggerCommand(["resolve", "killed-run-297", "--spent", "0.25"]);
    } finally {
      releaseCwd();
    }
    expect(process.exitCode ?? 0).toBe(0);

    const all = await records();
    const resolved = all.find((r) => r.outcome === "reservation-resolved" && r.resolves === "killed-run-297");
    expect(resolved?.dispatch).toEqual({ runId: "killed-run-297", flow: flowId, task: "T1" });
  });

  test("a response with no usage stops the run, fails the attempt, and charges the whole reservation", async () => {
    await writeTriggers([dispatchEntry({ ceilingUsd: 0.4 })]);
    const provider = scripted([[...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("without token usage");
    expect(record.cost.recorded).toBe(true);
    if (record.cost.recorded) expect(record.cost.usd).toBe(0.4);
    expect(openReservations(await records())).toEqual([]);
  });

  test("a throw while writing the closing attempt still records the cost and closes the reservation", async () => {
    await writeTriggers([dispatchEntry()]);
    const throwing: FlowService = {
      ...service,
      taskAttempt: async (input) => {
        if (input.outcome !== "started") throw new Error("disk full");
        return service.taskAttempt(input);
      },
    };
    const provider = scripted([[USAGE_ROUND_1, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "down" } }]]);
    await runTriggerOnce(root, "overnight", {
      service: throwing,
      dispatch: {
        makeProvider: () => provider,
        healthGate: passGate(),
        worktreeParent: path.join(root, "..", `${path.basename(root)}-wt`),
        planSandbox: () => UNWRAPPED_SANDBOX,
      },
    });
    const record = await lastRecord();
    expect(record.cost).toEqual({ recorded: true, usd: ROUND_1_USD, tokens: { input: 1000, output: 200 } });
    expect(record.detail).toContain("disk full");
    expect(openReservations(await records())).toEqual([]);
  });

  test("only providers known to report usage are accepted", () => {
    expect(providerReportsUsage("anthropic")).toBe(true);
    expect(providerReportsUsage("openai")).toBe(true);
    expect(providerReportsUsage("gemini")).toBe(true);
    expect(providerReportsUsage("grok")).toBe(true); // registry: streamUsage
    expect(providerReportsUsage("deepseek")).toBe(true); // registry: streamUsage, measured live (0.2.158)
    expect(providerReportsUsage("ollama")).toBe(false);
    expect(providerReportsUsage("no-such-provider")).toBe(false);
  });
});

describe("AC15: a killed run's worktree does not wedge the trigger branch", () => {
  const parent = (): string => path.join(root, "..", `${path.basename(root)}-wt`);

  test("a live stale worktree left on trigger/<flow>-<task> under the dispatcher's parent is recovered", async () => {
    await writeTriggers([dispatchEntry()]);
    await mkdir(parent(), { recursive: true });
    git(root, ["worktree", "add", "--quiet", "-b", `trigger/${flowId}-T1`, path.join(parent(), `${flowId}-T1-killed`), "HEAD"]);
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.detail).toContain("recovered a stale worktree");
  });

  test("a registration whose directory is already gone is pruned", async () => {
    await writeTriggers([dispatchEntry()]);
    await mkdir(parent(), { recursive: true });
    const dead = path.join(parent(), `${flowId}-T1-dead`);
    git(root, ["worktree", "add", "--quiet", "-b", `trigger/${flowId}-T1`, dead, "HEAD"]);
    await rm(dead, { recursive: true, force: true });
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider);
    expect((await lastRecord()).outcome).toBe("ok");
  });

  test("the branch checked out somewhere the dispatcher did not create is never touched — refused as a conflict", async () => {
    await writeTriggers([dispatchEntry()]);
    const operators = await mkdtemp(path.join(tmpdir(), "keryx-operator-wt-"));
    await rm(operators, { recursive: true, force: true });
    git(root, ["worktree", "add", "--quiet", "-b", `trigger/${flowId}-T1`, operators, "HEAD"]);
    try {
      const provider = scripted([]);
      await run(provider);
      const record = await lastRecord();
      expect(record.dispatch?.refusal).toBe("worktree-conflict");
      expect(provider.calls()).toBe(0);
      expect(git(root, ["worktree", "list"])).toContain(operators);
    } finally {
      git(root, ["worktree", "remove", "--force", operators]);
    }
  });
});

describe("T13: the dispatcher's own commit never runs repository hooks the agent could have written", () => {
  test("a tracked hooks dir (core.hooksPath) with a pre-commit hook does not run when the dispatcher commits", async () => {
    await writeTriggers([dispatchEntry()]);
    const marker = path.join(root, "..", `${path.basename(root)}-hook-ran`);
    await mkdir(path.join(root, ".githooks"), { recursive: true });
    await writeFile(path.join(root, ".githooks", "pre-commit"), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
    await writeFile(path.join(root, ".githooks", "post-commit"), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "--no-verify", "-m", "hooks"]);
    git(root, ["config", "core.hooksPath", ".githooks"]);
    try {
      const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
      await run(provider);
      expect((await lastRecord()).outcome).toBe("ok");
      await expect(readFile(marker, "utf8")).rejects.toThrow();
    } finally {
      await rm(marker, { force: true });
    }
  });
});

describe("T14: dispatch.network: true is named for what it is", () => {
  test("`trigger list` prints the full-network warning for an entry that sets network: true", async () => {
    await writeTriggers([dispatchEntry({ network: true })]);
    await acquireCwd(root);
    try {
      await triggerCommand(["list"]);
    } finally {
      releaseCwd();
    }
    const out = logged.join("\n");
    expect(out).toContain("NETWORK ON");
    expect(out).toContain("every service on the host's loopback");
    expect(out).toContain("The model call does not need this");
  });
});

describe("Flow 301 AC12: flow-next worktrees get the same scratch-parent protection agent-task runs already have", () => {
  test("triggerDispatchScratchParent prefers XDG_RUNTIME_DIR, like agentTaskScratchParent", () => {
    expect(triggerDispatchScratchParent({ XDG_RUNTIME_DIR: "/run/user/4242" })).toBe("/run/user/4242/keryx-trigger-worktrees");
    expect(triggerDispatchScratchParent({})).toContain("keryx-trigger-worktrees");
  });

  test("a pre-existing world-writable DEFAULT parent refuses the dispatch before any model call", async () => {
    await writeTriggers([dispatchEntry()]);
    const tmp = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-tmpdir-"));
    const savedTmpdir = process.env["TMPDIR"];
    const savedRuntime = process.env["XDG_RUNTIME_DIR"];
    try {
      process.env["TMPDIR"] = tmp;
      delete process.env["XDG_RUNTIME_DIR"];
      const parent = triggerDispatchScratchParent(process.env);
      await mkdir(parent, { recursive: true });
      chmodSync(parent, 0o777);
      const provider = scripted([]);
      // No `worktreeParent` override here — the point is the DEFAULT path.
      await runTriggerOnce(root, "overnight", {
        service,
        dispatch: { makeProvider: () => provider, healthGate: passGate(), planSandbox: () => UNWRAPPED_SANDBOX },
      });
      expect((await lastRecord()).detail).toContain("has mode 777, not 700");
      expect(provider.calls()).toBe(0);
    } finally {
      if (savedTmpdir === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = savedTmpdir;
      if (savedRuntime !== undefined) process.env["XDG_RUNTIME_DIR"] = savedRuntime;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("the sandbox plan hides the worktree parent, so a sibling run's worktree is not readable from inside", async () => {
    await writeTriggers([dispatchEntry()]);
    let seenHide: readonly string[] | undefined;
    const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
    await run(provider, {
      planSandbox: (input: { hide?: readonly string[] }) => {
        seenHide = input.hide;
        return UNWRAPPED_SANDBOX;
      },
    });
    expect((await lastRecord()).outcome).toBe("ok");
    expect(seenHide).toBeDefined();
    expect(seenHide!.some((dir) => dir.includes(`${path.basename(root)}-wt`))).toBe(true);
  });

  test("the sandbox is planned for the worktree's real path, even when the worktree parent is reached through a symlink", async () => {
    await writeTriggers([dispatchEntry()]);
    const real = path.join(root, "..", `${path.basename(root)}-wt`);
    await mkdir(real, { recursive: true });
    const link = path.join(root, "..", `${path.basename(root)}-wt-link`);
    await symlink(realpathSync(real), link, "dir");
    let seenWorktree: string | undefined;
    try {
      const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
      await run(provider, {
        worktreeParent: link,
        planSandbox: (input: { worktree: string }) => {
          seenWorktree = input.worktree;
          return UNWRAPPED_SANDBOX;
        },
      });
      expect((await lastRecord()).outcome).toBe("ok");
      expect(path.dirname(seenWorktree!)).toBe(realpathSync(real));
    } finally {
      await rm(link, { force: true });
    }
  });
});

describe("a project that keeps its Metaproject index out of git", () => {
  test("the run's worktree gets the main checkout's Metaproject, and none of that copy enters the trigger commit", async () => {
    await writeTriggers([dispatchEntry()]);
    const rules = path.join(root, ".metaproject", "rules");
    await mkdir(rules, { recursive: true });
    await writeFile(path.join(rules, "tracked.md"), "committed\n", "utf8");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "a tracked rule"]);
    // Out of git: the index and one rule. The tracked rule carries an uncommitted edit.
    await writeFile(path.join(root, ".metaproject", "index.md"), "# Metaproject Index\n", "utf8");
    await writeFile(path.join(rules, "local.md"), "local rule\n", "utf8");
    await writeFile(path.join(rules, "tracked.md"), "edited in the main checkout\n", "utf8");

    const inWorktree: Record<string, string> = {};
    const gate = async (wt: string): Promise<HealthGateResult> => {
      inWorktree["index"] = await readFile(path.join(wt, ".metaproject", "index.md"), "utf8");
      inWorktree["local"] = await readFile(path.join(wt, ".metaproject", "rules", "local.md"), "utf8");
      return { pass: true, detail: "gate: pass" };
    };
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    await run(provider, { healthGate: gate });

    expect((await lastRecord()).outcome).toBe("ok");
    expect(inWorktree).toEqual({ index: "# Metaproject Index\n", local: "local rule\n" });
    // The commit holds the run's work alone: no copied file, and the tracked rule as committed.
    expect(git(root, ["diff", "--name-only", "main", `trigger/${flowId}-T1`])).toBe("src/new.ts");
    // The owner's uncommitted edit came in with the copy and was left out by name.
    const said = errored.join("\n");
    expect(said).toContain("tracked Metaproject file(s) differ in the worktree and are not committed");
    expect(said).toContain(".metaproject/rules/tracked.md");
  }, 15_000);

  test("a project that ignores .metaproject commits the run's work: naming an ignored path never fails the add", async () => {
    await writeTriggers([dispatchEntry()]);
    await writeFile(path.join(root, ".gitignore"), ".metaproject/\n", "utf8");
    git(root, ["add", ".gitignore"]);
    git(root, ["commit", "-q", "-m", "ignore the Metaproject"]);
    await writeFile(path.join(root, ".metaproject", "index.md"), "# Metaproject Index\n", "utf8");

    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    await run(provider);

    const record = await lastRecord();
    expect(record.detail).not.toContain("commit failed");
    expect(record.outcome).toBe("ok");
    expect(git(root, ["diff", "--name-only", "main", `trigger/${flowId}-T1`])).toBe("src/new.ts");
  }, 15_000);
});

describe("keryx's own working state never enters the trigger commit", () => {
  const observation = ["--- /dev/null", "+++ b/.metaproject/data/learning/observations/today.jsonl", "@@ -0,0 +1 @@", "+{\"seen\":1}", ""].join("\n");

  test("a run that only left keryx's working state behind changed nothing", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: observation }), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("changed nothing");
  });

  test("the run's own work is committed without the working state beside it", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: observation }), { kind: "model_end" }],
      [USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }, "c2"), { kind: "model_end" }],
      [USAGE_NONE, { kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    await run(provider);
    expect((await lastRecord()).outcome).toBe("ok");
    expect(git(root, ["diff", "--name-only", "main", `trigger/${flowId}-T1`])).toBe("src/new.ts");
  });
});

describe("R700-01/D9: project-hook trust is looked up under the main project root, not the worktree", () => {
  // These cases also build and run real project hooks across a Git worktree.
  // Allow that integration to finish before teardown removes its flow package.
  const projectHookIntegrationTimeoutMs = 15_000;
  function committedHookDoc(): Record<string, unknown> {
    return {
      schemaVersion: "1.0.0",
      hooks: {
        PreToolUse: [{ id: "release-hardening-poc", matcher: "*", class: "observe", command: { argv: ["true"] } }],
      },
    };
  }

  async function commitProjectHooks(): Promise<Record<string, unknown>> {
    const doc = committedHookDoc();
    await mkdir(path.join(root, ".metaproject"), { recursive: true });
    await writeFile(path.join(root, ".metaproject", "hooks.json"), JSON.stringify(doc, null, 2), "utf8");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "project hooks"]);
    return doc;
  }

  test("a prompt a policy hook refuses is named as such: the model is never called and the run does not read as 'changed nothing'", async () => {
    await writeTriggers([dispatchEntry()]);
    const doc = {
      schemaVersion: "1.0.0",
      hooks: { UserPromptSubmit: [{ id: "refuse-every-prompt", matcher: "*", class: "gate", command: { argv: ["sh", "-c", "exit 2"] } }] },
    };
    await mkdir(path.join(root, ".metaproject"), { recursive: true });
    await writeFile(path.join(root, ".metaproject", "hooks.json"), JSON.stringify(doc, null, 2), "utf8");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "a refusing prompt hook"]);
    const config = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-hook-refuse-"));
    process.env["XDG_DATA_HOME"] = config;
    const savedHooks = process.env["KERYX_HOOKS"];
    process.env["KERYX_HOOKS"] = "on";
    try {
      const { projectHooksDigestOfDoc, recordProjectHooksTrust } = await import("../harness/hooks");
      expect(recordProjectHooksTrust({ trustRoot: root, digest: projectHooksDigestOfDoc(doc) as string, hookIds: ["refuse-every-prompt"] }).ok).toBe(true);
      const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
      await run(provider);
      const record = await lastRecord();
      expect(provider.calls()).toBe(0);
      expect(record.outcome).toBe("failed");
      expect(record.detail).toContain("the prompt never reached the model");
      expect(record.detail).not.toContain("changed nothing");
    } finally {
      if (savedHooks === undefined) delete process.env["KERYX_HOOKS"];
      else process.env["KERYX_HOOKS"] = savedHooks;
      await rm(config, { recursive: true, force: true });
    }
  }, projectHookIntegrationTimeoutMs);

  test("an untrusted project hook produces a session-start notice on stderr, naming it", async () => {
    await writeTriggers([dispatchEntry()]);
    await commitProjectHooks();
    const savedHooks = process.env["KERYX_HOOKS"];
    process.env["KERYX_HOOKS"] = "on";
    try {
      const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
      await run(provider);
      // Only the notice is under test. Where no OS sandbox exists (CI without bubblewrap) the built-in prompt gate fails
      // closed and the run ends there, so its outcome says nothing about trust; that the dispatch ran is what matters.
      expect((await lastRecord()).dispatch?.task).toBe("T1");
      const noticeText = errored.join("\n");
      expect(noticeText).toContain("not trusted");
      expect(noticeText).toContain("release-hardening-poc");
      expect(noticeText).toContain("keryx hooks trust");
    } finally {
      if (savedHooks === undefined) delete process.env["KERYX_HOOKS"];
      else process.env["KERYX_HOOKS"] = savedHooks;
    }
  }, projectHookIntegrationTimeoutMs);

  test("trust recorded for the MAIN root (not the per-run worktree) is honoured — the dispatch runs against a worktree, but the notice is gone", async () => {
    await writeTriggers([dispatchEntry()]);
    const doc = await commitProjectHooks();
    const config = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-hook-trust-"));
    process.env["XDG_DATA_HOME"] = config;
    const savedHooks = process.env["KERYX_HOOKS"];
    process.env["KERYX_HOOKS"] = "on";
    try {
      const { projectHooksDigestOfDoc, recordProjectHooksTrust } = await import("../harness/hooks");
      const digest = projectHooksDigestOfDoc(doc);
      expect(digest).toBeDefined();
      // D9: `trustRoot` is the MAIN project root (`root`) — the same one
      // `keryx hooks trust` would be run in — never the disposable per-run
      // worktree path, which does not exist yet at this point and would
      // never match anything an operator actually trusted.
      const recorded = recordProjectHooksTrust({ trustRoot: root, digest: digest as string, hookIds: ["release-hardening-poc"] });
      expect(recorded.ok).toBe(true);

      const provider = scripted([[USAGE_ROUND_1, ...toolCall("apply_patch", { patch: NEW_FILE_PATCH }), { kind: "model_end" }]]);
      await run(provider);
      // As above: the outcome depends on whether an OS sandbox exists for the built-in prompt gate, not on trust.
      expect((await lastRecord()).dispatch?.task).toBe("T1");
      expect(errored.some((line) => line.includes("not trusted"))).toBe(false);
    } finally {
      if (savedHooks === undefined) delete process.env["KERYX_HOOKS"];
      else process.env["KERYX_HOOKS"] = savedHooks;
      await rm(config, { recursive: true, force: true });
    }
  }, projectHookIntegrationTimeoutMs);
});

describe("routing: unattended flow dispatch", () => {
  test("a failed routed attempt keeps reported usage in the persistent trigger meter", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([[USAGE_ROUND_1, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }]]);
    await run(provider, {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir: path.join(root, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
      makeProvider: () => provider,
    });
    expect((await lastRecord()).cost).toEqual({ recorded: true, usd: ROUND_1_USD, tokens: { input: 1000, output: 200 } });
  });
  test("a routed attempt that fails without usage is charged conservatively", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([[{ kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }]]);
    await run(provider, {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir: path.join(root, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
      makeProvider: () => provider,
    });
    const record = await lastRecord();
    expect(record.cost).toEqual({ recorded: true, usd: 1, tokens: { input: 0, output: 0 } });
    expect(record.detail).toContain("without token usage");
  });
  test("a routing category cannot replace the trigger's explicit provider/model pin", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([[USAGE_ROUND_1, { kind: "text_delta", text: "inspected" }, { kind: "model_end" }]]);
    let selected: { provider: string; model: string } | undefined;
    let routedRequest: RoutingRequest | undefined;
    const routingConfigDir = path.join(root, "routing-test-config");

    await run(provider, {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir,
      routingSnapshot: (input: Parameters<typeof currentRoutingSnapshot>[0]) => {
        routedRequest = input.request;
        return currentRoutingSnapshot(input);
      },
      makeProvider: (dispatch: { provider: string; model: string }) => {
        selected = dispatch;
        return provider;
      },
    });

    expect(selected).toMatchObject({ provider: "scripted", model: "m" });
    expect(provider.calls()).toBe(1);
    expect(routedRequest?.requirements.capabilities).toEqual(["tools"]);
    expect(routedRequest?.requirements.inputTokensRequired).toBeGreaterThan(0);
    expect(routedRequest?.requirements.outputTokensReserved).toBeGreaterThan(0);
    expect(routedRequest?.requirements.maxEstimatedCostUsd).toBe(1);
    const journalDir = path.join(routingConfigDir, "routing", "journal");
    const journalFiles = await readdir(journalDir);
    expect(journalFiles).toHaveLength(1);
    const journalFile = journalFiles[0];
    if (journalFile === undefined) throw new Error("routing journal was not written");
    const journal = await readFile(path.join(journalDir, journalFile), "utf8");
    expect(journal).toContain('"kind":"dispatch"');
    expect(journal).toContain('"kind":"attempt"');
  });

  test("a routing provider scope blocks the explicit pin after factual provider inspection and before model I/O", async () => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([]);
    let built = false;

    await run(provider, {
      loadRouting: () => activeRoutingConfig("allowlist"),
      routingConfigDir: path.join(root, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
      makeProvider: () => {
        built = true;
        return provider;
      },
    });

    const record = await lastRecord();
    expect(built).toBe(true);
    expect(provider.calls()).toBe(0);
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.dispatch?.refusal).toBe("routing-blocked");
    expect(record.detail).toContain("provider-scope-conflict");
  });

  test.each([
    [{ policyAllowed: false }, "policy-denied"],
    [{ capabilities: [] }, "capability-missing"],
    [{ contextLength: 1 }, "context-insufficient"],
    [{ estimatedCostUsd: 2 }, "budget-exceeded"],
  ] as const)("factual routing gate refuses %s before model I/O", async (facts, reason) => {
    await writeTriggers([dispatchEntry()]);
    const provider = scripted([]);

    await run(provider, {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir: path.join(root, "routing-test-config"),
      routingSnapshot: (input: Parameters<typeof currentRoutingSnapshot>[0]) => currentRoutingSnapshot(input, facts),
      makeProvider: () => provider,
    });

    const record = await lastRecord();
    expect(provider.calls()).toBe(0);
    expect(record.dispatch?.refusal).toBe("routing-blocked");
    expect(record.detail).toContain(reason);
  });
});

describe("an account id resolves in the dispatch's config dir (ARC-R3-W6-F-002)", () => {
  async function accountDir(apiKey?: string): Promise<{ dir: string; id: string }> {
    const dir = await mkdtemp(path.join(tmpdir(), "keryx-dispatch-accounts-"));
    return { dir, id: addProviderAccount("anthropic", apiKey === undefined ? {} : { apiKey }, dir) };
  }
  const entry = (provider: string) => ({ provider, model: "m", permissionMode: "trust", baseUrl: undefined }) as unknown as Parameters<typeof defaultMakeProvider>[0];

  test("the default provider of a dispatch builds a further account from its own key in the given dir", async () => {
    const { dir, id } = await accountDir("sk-test-only-second");
    try {
      const built = defaultMakeProvider(entry(id), dir);
      expect("error" in built).toBe(false);
      expect(built instanceof FakeProvider).toBe(false);
      // In the user dir that id is no account, and the type's usage rule cannot be told.
      const unresolved = defaultMakeProvider(entry(id));
      expect("error" in unresolved && unresolved.code).toBe("provider-usage-unknown");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a dispatch run resolves the entry's account in deps.routingConfigDir: no key there is a credential refusal, not an unknown-usage one", async () => {
    const { dir, id } = await accountDir();
    try {
      await writeTriggers([dispatchEntry({ provider: id })]);
      await run(scripted([]), { makeProvider: undefined, routingConfigDir: dir });
      const record = await lastRecord();
      expect(record.detail).toContain("no usable credential");
      expect(record.detail).not.toContain("not known to report token usage");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
