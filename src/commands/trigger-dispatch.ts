// Flow 290 T8/T9 (AC1-AC8), hardened in T13 (AC13-AC15): a `flow-next`
// trigger entry with a `dispatch` block DISPATCHES a keryx agent to work the
// flow's next ready task, with no TTY and nobody present, and records what
// happened.
//
// ADAPTER zone (`src/commands/**`): it composes the agent driver
// (`./agent`), the flow service, git, the unattended sandbox and the trigger
// core. The decisions that need no I/O — the unattended floor, the dispatch
// config, the spend ceiling — live in `../trigger/*` (core).
//
// Shape of one dispatch, in order — every refusal happens before any model call:
//
//   1. per-flow dispatch lock (`timeoutMs: 0`) — a second dispatch on the SAME
//      flow refuses (`dispatch-locked`). The project's MAINTENANCE lock is not
//      held across the agent run: the agent's own `keryx gdgraph build` must be
//      able to take it.
//   2. flow checks: `in-progress`, AC frozen, `flow next` is `ready`, no open
//      attempt, no lane in a `task-prs` flow (`task-has-lane`: the task closes
//      on a merge no run can make), attempt count under the cap.
//   3. containment (AC13): `trust` refuses (`sandbox-unavailable`) unless the
//      hardened unattended sandbox can be built here — no launcher, a launcher
//      that cannot create namespaces, a non-Linux host, or an operator opt-out
//      (`KERYX_DANGEROUSLY_DISABLE_SANDBOX=1`, `KERYX_SANDBOX_SHELL=off`) all
//      refuse. `ask` is read-only by construction (every `shell_exec` and
//      `apply_patch` is an approval request, and every approval request is
//      denied), so it may run without a sandbox; its shell runner then refuses
//      every command outright as well.
//   4. the provider (AC14): one that is not known to report token usage is
//      refused (`provider-usage-unknown`); at run time a response that arrives
//      without usage stops the run and is charged the whole reservation.
//   5. spend reservation (AC14) under the project-wide spend lock, written to
//      the ledger before the first model call. Everything after this point
//      returns a result carrying the run id, so the run's own record closes it.
//   6. a throwaway worktree on `trigger/<flow>-<task>`, after recovering a
//      stale registration a killed run left behind (AC15).
//   7. `task attempt --outcome started` with the run id — BEFORE the model.
//   8. one in-process agent turn (`runAgentTurn`) with `unattended: true`, the
//      entry's own permission mode, an approver that denies and records, the
//      unattended floor, a restricted roster, `shell_exec` inside the hardened
//      sandbox, a wall-clock limit and a spend stop.
//   9. commit whatever changed; the health gate runs INSIDE the same sandbox.
//  10. exactly ONE closing fact: `task done` (normal end + commit + health
//      gate) or `task attempt --outcome failed|blocked` with the reason.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir, rm, symlink } from "node:fs/promises";
import { worktreeAgentBlock } from "../worktree/agent-lines";
import { createWorktree } from "../worktree/create";
import { METAPROJECT_DIR, NOT_BOUND } from "../worktree/metaproject";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildAgentSystemInstruction, generateControlNonce, resolveAgentMaxOutputTokens, runAgentTurn, type AgentDeps, type AgentIO } from "./agent";
import { resolveAgentMaxRounds } from "./round-limit";
import { buildShellHookRuntime } from "./agent-hooks";
import { applyPatchTool } from "../harness/tool/builtin/apply-patch-tool";
import { builtinReadOnlyTools, type InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { makeCommandRunner, shellExecTool, type CommandRunner } from "../harness/tool/builtin/shell-exec-tool";
import { makeProvider } from "../harness/provider/make-provider";
import { FakeProvider } from "../harness/provider/fake-provider";
import { wrapProvider } from "../lib/wrap-provider";
import type { NormalizedEvent, NormalizedMessage, NormalizedUsage, ProviderPort } from "../harness/provider/types";
import { planUnattendedSandbox, type UnattendedSandboxInput, type UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import { ensureScratchParent } from "./unattended-scratch";
import { providerByName, resolveProviderModelParamsByName } from "./providers";
import { providerTypeOf } from "../lib/provider-accounts";
import {
  cachedRoutingProviders,
  resolveUnattendedRouting,
  routedUnattendedProvider,
  type UnattendedRoutingDeps,
} from "../harness/routing/unattended-adapter";
import { withFileLock } from "../lib/fs";
import { ensureLocksDir, keryxLocksDir } from "../lib/maintenance-lock";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { envWithSavedApiKeys, loadShellConfig } from "../lib/shell-config";
import { spendFromTokens } from "../review/caps";
import { closedFlowNextText, hasLaneToLand } from "../flow/service";
import type { FlowService, FlowTask } from "../flow/types";
import type { TriggerDispatch, TriggerEntry } from "../trigger/config";
import type {
  DispatchRefusalCode,
  TriggerDispatchRecord,
  TriggerRunCost,
  TriggerRunOutcomeKind,
  UnattendedDenial,
} from "../trigger/record";
import { NETWORK_ON_WARNING } from "../trigger/describe";
import { evaluateTriggerBudget, reserveTriggerSpend } from "../trigger/run";
import { isUnattendedExcludedTool, unattendedRefusal } from "../trigger/unattended";
import type { RoutingDecision } from "../harness/routing/decision";

const execFileAsync = promisify(execFile);

/** What `./trigger.ts` records and prints for one dispatch. */
export interface DispatchResult {
  readonly outcome: TriggerRunOutcomeKind;
  readonly detail: string;
  readonly cost: TriggerRunCost;
  readonly dispatch: TriggerDispatchRecord;
  /** Non-zero only when the dispatched work itself did not succeed (AC2's "the action failed"). */
  readonly exitCode: 0 | 1;
}

export interface HealthGateResult {
  readonly pass: boolean;
  readonly detail: string;
}

export interface DispatchDeps extends UnattendedRoutingDeps {
  readonly service: FlowService;
  /** Build the provider for the entry. Default: `makeProvider` with saved API keys; a missing credential or unknown usage reporting is refused. */
  readonly makeProvider?: (dispatch: TriggerDispatch) => ProviderPort | { readonly error: string; readonly code?: DispatchRefusalCode };
  /** Default: `keryx health run` then `keryx health gate`, inside the run's sandbox. */
  readonly healthGate?: (worktree: string, sandbox: UnattendedSandboxPlan) => Promise<HealthGateResult>;
  /** Arm the wall-clock limit; returns a disarm function. Default: `setTimeout`. */
  readonly armTimeout?: (ms: number, fire: () => void) => () => void;
  /** Where worktrees are created. Default: `<tmpdir>/keryx-trigger-worktrees`. */
  readonly worktreeParent?: string;
  readonly runId?: () => string;
  readonly now?: () => Date;
  /** Build the unattended sandbox. Default: `planUnattendedSandbox` against this host. */
  readonly planSandbox?: (input: UnattendedSandboxInput) => UnattendedSandboxPlan;
  /**
   * Review r1 (item 1, MAJOR regression): extra tools appended to the
   * unattended roster (AC5). Test-only — every real caller omits it. Lets a
   * test drive `runAgentTurn`'s `caughtToolErrors` (AC4/L-12's own defensive
   * boundary) through the REAL `dispatchLocked` wiring, with a tool whose
   * `invoke()` throws, rather than reaching for a tool in the fixed roster
   * (`buildUnattendedRoster`), which is deliberately defensive and never
   * throws in practice.
   */
  readonly extraTools?: readonly InteractiveTool[];
}

// Flow 300 T5: the two posture strings moved to `../trigger/describe.ts`, where
// the CLI's and the TUI's trigger descriptors both read them. Re-exported so
// every existing importer of this module keeps working unchanged.
export { NETWORK_ON_WARNING, UNATTENDED_ROSTER_DESCRIPTION } from "../trigger/describe";

/**
 * The unattended tool roster (AC5). `shell_exec` runs through `runner` — the
 * hardened sandbox — never through the interactive spawn path.
 */
export function buildUnattendedRoster(
  worktree: string,
  runner: CommandRunner = async () => ({
    output: "shell_exec is unavailable in this unattended run",
    isError: true,
  }),
): InteractiveTool[] {
  const tools = [...builtinReadOnlyTools(worktree), shellExecTool(worktree, runner), applyPatchTool(worktree)];
  const excluded = tools.filter((tool) => isUnattendedExcludedTool(tool.definition.name));
  if (excluded.length > 0) {
    throw new Error(`unattended roster must not offer: ${excluded.map((t) => t.definition.name).join(", ")}`);
  }
  return tools;
}

/** Per-flow dispatch lock — beside the maintenance lock in the self-ignoring `.metaproject/data/.locks/`. */
export function dispatchLockPath(projectRoot: string, flow: string): string {
  return path.join(keryxLocksDir(projectRoot), `dispatch-${flow.replace(/[^A-Za-z0-9._-]/g, "_")}.lock`);
}

/**
 * How many attempts a task has had. Its log holds one entry when an attempt starts and another when it ends, and
 * `attempts.count` counts entries, so one run counted twice against `dispatch.maxAttempts`. An attempt is a `started`
 * entry together with the entry that closes it, or a closing entry recorded on its own.
 */
function attemptsOf(task: Pick<FlowTask, "attempts">): number {
  const log = task.attempts?.log;
  if (!Array.isArray(log) || log.length === 0) return task.attempts?.count ?? 0;
  let attempts = 0;
  let open = false;
  for (const entry of log) {
    if (entry.outcome === "started") {
      attempts += 1;
      open = true;
    } else {
      if (!open) attempts += 1;
      open = false;
    }
  }
  return attempts;
}

export function triggerBranchName(flow: string, task: string): string {
  return `trigger/${flow}-${task}`.replace(/[^A-Za-z0-9/._-]/g, "-");
}

async function git(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

async function branchExists(root: string, branch: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

function refusal(
  runId: string,
  flow: string,
  code: DispatchRefusalCode,
  detail: string,
  task?: FlowTask,
): DispatchResult {
  return {
    outcome: "dispatch-refused",
    detail,
    cost: { recorded: false, reason: "the dispatch was refused before any model call" },
    dispatch: { runId, flow, ...(task !== undefined ? { task: task.id } : {}), refusal: code },
    exitCode: 0,
  };
}

/**
 * Whether `provider`'s adapter is known to report token usage on every
 * response (AC14). The built-in Anthropic, OpenAI and Gemini adapters emit it;
 * an OpenAI-compatible gateway does only when its registry entry declares
 * `streamUsage` (it must be sent `stream_options.include_usage`, which a
 * non-conformant gateway may reject — so it is enabled per provider, where
 * confirmed, and never guessed here). Anything else is refused: a run whose
 * cost cannot be counted cannot be held to a ceiling.
 */
export function providerReportsUsage(provider: string, dir?: string): boolean {
  // An account (`anthropic-2`, `grok-2`) reports usage exactly as its type does.
  const type = providerTypeOf(provider, dir);
  if (type === "anthropic" || type === "openai" || type === "gemini") return true;
  return providerByName(provider, dir)?.streamUsage === true;
}

/** The one provider construction every dispatch path shares; `dir` is the config dir an account id is resolved in (the user dir when omitted). */
function buildDispatchProvider(dispatch: Pick<TriggerDispatch, "provider" | "model" | "baseUrl">, dir?: string): ProviderPort {
  return makeProvider(dispatch.provider, dispatch.model, {
    fetch: globalThis.fetch,
    env: envWithSavedApiKeys(process.env, dir),
    ...(dir !== undefined ? { configDir: dir } : {}),
    ...(dispatch.baseUrl !== undefined ? { baseUrl: dispatch.baseUrl } : {}),
  });
}

/** `provider !== "fake"` and construction fell back to the offline `FakeProvider` — the one credential problem both `defaultMakeProvider` and `providerHasUsableCredential` report. */
function credentialProblem(providerName: string, provider: ProviderPort): string | undefined {
  if (provider instanceof FakeProvider && providerName !== "fake") {
    return (
      `provider "${providerName}" has no usable credential in this environment (it would fall back to the ` +
      "offline fake provider) — refusing to start an unattended run that could do nothing but look successful."
    );
  }
  return undefined;
}

/**
 * Whether `provider`/`model` has a usable credential in this environment — the SAME
 * construction `defaultMakeProvider` uses at run time, minus the usage-reporting gate
 * (a caller that wants both, like `defaultMakeProvider` itself, checks
 * `providerReportsUsage` separately, so the two problems are never reported twice for
 * one refusal). Exported so `draftSchedule` (`src/trigger/schedules.ts`, core, flow
 * 302) can inject it as its `checkCredential`, and a draft's refusal agrees with what a
 * real dispatch would do — core may not import this module itself (RULE 1: a core
 * owner never imports an adapter).
 */
export function providerHasUsableCredential(
  dispatch: Pick<TriggerDispatch, "provider" | "model" | "baseUrl">,
  dir?: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const provider = buildDispatchProvider(dispatch, dir);
  const reason = credentialProblem(dispatch.provider, provider);
  return reason === undefined ? { ok: true } : { ok: false, reason };
}

function routingDecisionFailure(decision: Exclude<RoutingDecision, { readonly status: "selected" }>): string {
  const reason = decision.status === "blocked" ? decision.reason : decision.status;
  return `routing refused the explicit unattended provider/model pin: ${reason} (decision ${decision.decisionId})`;
}

/**
 * Provider construction for a SCHEDULE (`agent-task`, the digest summary): fails closed on a missing
 * credential only. A provider that does not report token usage is allowed — the run's cost is then
 * reported as "cost unknown" (owner decision 2026-11-18: cost is reported, never a gate).
 */
export function makeScheduleProvider(dispatch: TriggerDispatch, dir?: string): ProviderPort | { error: string; code?: DispatchRefusalCode } {
  const provider = buildDispatchProvider(dispatch, dir);
  const reason = credentialProblem(dispatch.provider, provider);
  if (reason !== undefined) return { error: reason };
  return provider;
}

/**
 * Default provider construction for a `flow-next` dispatch: fails closed on a
 * missing credential and on unknown usage reporting. `dir` is the config dir an
 * account id is resolved in, for the usage rule and the credential alike
 * (`DispatchDeps.routingConfigDir` on the dispatch path); the user dir when omitted.
 */
export function defaultMakeProvider(dispatch: TriggerDispatch, dir?: string): ProviderPort | { error: string; code?: DispatchRefusalCode } {
  if (!providerReportsUsage(dispatch.provider, dir)) {
    return {
      code: "provider-usage-unknown",
      error:
        `provider "${dispatch.provider}" is not known to report token usage on every response, so this run's cost ` +
        "could not be counted against its ceiling — refusing. Use anthropic, openai, gemini, or an OpenAI-compatible " +
        "provider whose registry entry sets streamUsage.",
    };
  }
  const provider = buildDispatchProvider(dispatch, dir);
  const reason = credentialProblem(dispatch.provider, provider);
  if (reason !== undefined) return { error: reason };
  return provider;
}

/**
 * Wrap a provider so a response that completes WITHOUT a usage event is
 * caught (AC14): the run is stopped and charged its whole reservation, because
 * a response whose tokens were never reported cannot be priced.
 */
export function guardUsage(inner: ProviderPort, onMissing: () => void): ProviderPort {
  return wrapProvider(inner, {
    stream: (request, opts) =>
      (async function* (): AsyncGenerator<NormalizedEvent> {
        let sawUsage = false;
        let errored = false;
        let ended = false;
        try {
          for await (const event of inner.stream(request, opts)) {
            if (event.kind === "usage_update" && event.usage !== undefined) sawUsage = true;
            if (event.kind === "provider_error") errored = true;
            if (event.kind === "model_end") ended = true;
            yield event;
          }
        } finally {
          if (ended && !sawUsage && !errored) onMissing();
        }
      })(),
  });
}

/** The package root (the nearest ancestor holding a package.json) of `file`, or its directory. */
function packageRoot(file: string): string {
  let dir = statSafeIsDir(file) ? file : path.dirname(file);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return statSafeIsDir(file) ? file : path.dirname(file);
}

function statSafeIsDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Flow 301 (AC12): where flow-next's throwaway worktrees live, mirroring
 * `agentTaskScratchParent` in `./trigger-agent-task.ts` (same per-uid-or-runtime-dir
 * shape, a different keryx-owned name so the two never collide).
 */
export function triggerDispatchScratchParent(env: Record<string, string | undefined> = process.env): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const runtime = env["XDG_RUNTIME_DIR"];
  if (runtime !== undefined && runtime.length > 0 && path.isAbsolute(runtime)) return path.join(runtime, "keryx-trigger-worktrees");
  return path.join(tmpdir(), `keryx-trigger-worktrees-${uid}`);
}

/** How to invoke this keryx from inside the sandbox, and which roots that needs readable. */
export function keryxInvocation(): { readonly argv: readonly string[]; readonly roots: readonly string[] } {
  const script = process.argv[1];
  const roots = new Set<string>([packageRoot(realOr(import.meta.dir))]);
  const exec = realOr(process.execPath);
  roots.add(path.dirname(exec));
  if (script !== undefined && /\.(?:[cm]?[jt]s)$/.test(script) && existsSync(script)) {
    const resolved = realOr(script);
    roots.add(packageRoot(resolved));
    // R1-01: this argv runs `keryx health run`/`gate` INSIDE the sandboxed
    // WORKTREE — attacker-controlled if the worktree is a PR/branch checkout
    // — so a `bun <cli.ts>` spawn here must not auto-load that worktree's
    // own `.env`/`bunfig.toml`. See `src/lib/safe-exec.ts`.
    return { argv: [exec, ...SAFE_BUN_SPAWN_ARGS, resolved], roots: [...roots] };
  }
  // A compiled keryx binary IS the executable.
  return { argv: [exec], roots: [...roots] };
}

/** Default health gate: `keryx health run`, then `keryx health gate`, both INSIDE the run's sandbox (AC13). */
export async function sandboxedHealthGate(
  worktree: string,
  sandbox: UnattendedSandboxPlan,
  run: (argv: readonly string[], env: Record<string, string>, cwd: string) => Promise<{ code: number; out: string }> = runArgv,
): Promise<HealthGateResult> {
  if (!sandbox.ok) {
    return { pass: false, detail: `health gate not run: no sandbox to run the worktree's code in (${sandbox.reason})` };
  }
  const invocation = keryxInvocation();
  // Both steps run the WORKTREE's code (tests, lint and type configs the agent
  // may have written) — so both run inside the sandbox, with its environment.
  await run(sandbox.wrap([...invocation.argv, "health", "run"]), sandbox.env, worktree);
  const gate = await run(sandbox.wrap([...invocation.argv, "health", "gate"]), sandbox.env, worktree);
  const tail = gate.out.trim().split("\n").slice(0, 6).join(" | ");
  return { pass: gate.code === 0, detail: `keryx health gate (sandboxed) exit ${gate.code}: ${tail}` };
}

async function runArgv(
  argv: readonly string[],
  env: Record<string, string>,
  cwd: string,
): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(argv[0]!, argv.slice(1), { cwd, env, maxBuffer: 16 * 1024 * 1024 });
    return { code: 0, out: `${stdout}${stderr}` };
  } catch (error) {
    const e = error as { code?: unknown; stdout?: string; stderr?: string };
    return { code: typeof e.code === "number" ? e.code : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function buildTaskPrompt(flowId: string, flowTitle: string, flowDir: string | undefined, task: FlowTask): string {
  const pkg = flowDir !== undefined ? `\nThe flow package is at \`${flowDir}\` (description.md, context.md, acceptance-criteria.md, plan.md) — read it first.` : "";
  return [
    `You are working UNATTENDED — nobody is present to answer questions or approve actions.`,
    `Flow ${flowId} ("${flowTitle}"), task ${task.id} (${task.kind}): ${task.title}.${pkg}`,
    "Do this one task in the current directory, which is a throwaway git worktree on its own branch.",
    "Make the change, run the focused tests for what you touched, and stop when the task is done.",
    "Commands run in a sandbox with no network and no credentials.",
    "Do NOT commit, push, merge or tag, and do NOT run `keryx flow` commands that change flow state — the dispatcher",
    "records the outcome itself. Anything that would need an approval will be refused; work around it or stop and say why.",
  ].join("\n");
}

function usageTokens(usage: NormalizedUsage): { input: number; output: number } {
  const input = Number.isFinite(usage.inputTokens) ? (usage.inputTokens as number) : 0;
  let output = Number.isFinite(usage.outputTokens) ? (usage.outputTokens as number) : 0;
  if (input === 0 && output === 0 && Number.isFinite(usage.totalTokens)) output = usage.totalTokens as number;
  return { input, output };
}

/** The sandboxed `shell_exec` runner: the hardened plan, or a refusal of every command when there is none. */
function unattendedRunner(worktree: string, plan: UnattendedSandboxPlan): CommandRunner {
  if (!plan.ok) {
    return async () => ({
      output: `shell_exec refused: this unattended run has no sandbox (${plan.reason})`,
      isError: true,
    });
  }
  return makeCommandRunner(
    worktree,
    async (command) => ({
      ok: true,
      plan: { spawnArgs: plan.wrap(["/bin/sh", "-c", command]), env: plan.env, netClose: async () => {} },
    }),
    // Flow 301 (F5c): this run has no terminal to hang up on, and every reason to
    // want a sandboxed process tree fully gone on abort/timeout — opts in to the
    // process-group kill `makeCommandRunner` otherwise leaves off by default.
    { processGroup: true },
  );
}

/**
 * AC15: a killed run leaves its worktree registered to the trigger branch,
 * and `git worktree add` then fails on that branch forever. Prune dead
 * registrations; remove a LIVE one only when it is ours (under the worktree
 * parent this dispatcher uses). A branch checked out anywhere else — an
 * operator's own worktree — is never touched: that is a conflict to report.
 */
export async function recoverStaleWorktree(
  projectRoot: string,
  branch: string,
  parent: string,
): Promise<{ readonly ok: true; readonly recovered: string | undefined } | { readonly ok: false; readonly reason: string }> {
  await git(projectRoot, ["worktree", "prune"]).catch(() => "");
  let listing: string;
  try {
    listing = await git(projectRoot, ["worktree", "list", "--porcelain"]);
  } catch {
    return { ok: true, recovered: undefined };
  }
  const parentReal = realOr(parent);
  for (const block of listing.split(/\n\n+/)) {
    const wt = /^worktree (.+)$/m.exec(block)?.[1];
    const ref = /^branch (.+)$/m.exec(block)?.[1];
    if (wt === undefined || ref !== `refs/heads/${branch}`) continue;
    const wtReal = realOr(wt);
    if (!wtReal.startsWith(`${parentReal}${path.sep}`)) {
      return {
        ok: false,
        reason: `branch ${branch} is checked out in ${wt}, which this dispatcher did not create — not touching it; free the branch first.`,
      };
    }
    await git(projectRoot, ["worktree", "remove", "--force", wt]).catch(async () => {
      await rm(wt, { recursive: true, force: true }).catch(() => {});
      await git(projectRoot, ["worktree", "prune"]).catch(() => "");
    });
    await rm(`${wt}-home`, { recursive: true, force: true }).catch(() => {});
    return { ok: true, recovered: wt };
  }
  return { ok: true, recovered: undefined };
}

/**
 * Flow 295 (C4): the spend meter both unattended dispatches (`flow-next` and
 * `agent-task`) price their tokens with.
 *
 * With a `reservedUsd` (a `flow-next` dispatch) it GATES: it stops the run (`abort`) once the priced
 * cost reaches the reservation, and a response without usage is charged the whole reservation,
 * because it cannot be priced (AC14 of flow 290).
 *
 * With `reservedUsd` undefined (a schedule, owner decision 2026-11-18) it only MEASURES: it never
 * aborts, and a response without usage, or a run with no rates, reports "cost unknown" instead of
 * a number.
 */
export interface SpendMeter {
  readonly tokens: { input: number; output: number };
  priced(): number;
  cost(): TriggerRunCost;
  onUsage(usage: NormalizedUsage): void;
  markUsageMissing(): void;
  readonly state: { spendStopped: boolean; usageMissing: boolean };
}

export function createSpendMeter(dispatch: Pick<TriggerDispatch, "rates">, reservedUsd: number | undefined, abort: () => void): SpendMeter {
  const tokens = { input: 0, output: 0 };
  const state = { spendStopped: false, usageMissing: false };
  const rates = dispatch.rates;
  const priced = (): number =>
    state.usageMissing && reservedUsd !== undefined
      ? reservedUsd
      : rates === undefined
        ? 0
        : spendFromTokens({
            inputTokens: tokens.input,
            outputTokens: tokens.output,
            inputRatePerMillion: rates.inputUsdPerMTok,
            outputRatePerMillion: rates.outputUsdPerMTok,
          });
  const cost = (): TriggerRunCost => {
    if (reservedUsd === undefined && (state.usageMissing || rates === undefined)) {
      return {
        recorded: false,
        reason: state.usageMissing ? "cost unknown: the provider does not report token usage" : "cost unknown: no rates were given for this schedule",
        tokens: { input: tokens.input, output: tokens.output },
      };
    }
    return { recorded: true, usd: priced(), tokens: { input: tokens.input, output: tokens.output } };
  };
  return {
    tokens,
    state,
    priced,
    cost,
    onUsage: (usage) => {
      const t = usageTokens(usage);
      tokens.input += t.input;
      tokens.output += t.output;
      if (reservedUsd !== undefined && !state.spendStopped && priced() >= reservedUsd) {
        state.spendStopped = true;
        abort();
      }
    },
    markUsageMissing: () => {
      state.usageMissing = true;
      if (reservedUsd !== undefined) abort();
    },
  };
}

/**
 * Flow 295 (C4): the approver of every unattended run. Nobody is present, so
 * each approval request is DENIED and recorded with the floors that applied.
 */
export function deniedUnattendedApproval(
  permissionMode: TriggerDispatch["permissionMode"],
  denials: UnattendedDenial[],
): NonNullable<AgentIO["requestApproval"]> {
  const approver: NonNullable<AgentIO["requestApproval"]> = async (tool, _input, meta) => {
    const floors = [
      meta?.credentials === true ? "touches credential files" : undefined,
      meta?.publishLease === true ? "a publish lease applies" : undefined,
      meta?.destructive === true ? "destructive" : undefined,
      meta?.untrustedOrigin === true ? "follows untrusted content" : undefined,
    ].filter((x): x is string => x !== undefined);
    denials.push({
      tool,
      reason:
        `approval required under permission mode "${permissionMode}"` +
        (floors.length > 0 ? ` (${floors.join(", ")})` : "") +
        " — unattended, so denied",
    });
    return false;
  };
  // Nobody is behind this `false`, so it is not the operator refusing anything.
  return Object.assign(approver, { attended: false });
}

/** Run one dispatch for `entry` (a `flow-next` with a `dispatch` block). */
export async function runFlowNextDispatch(
  projectRoot: string,
  entry: TriggerEntry,
  flow: string,
  dispatch: TriggerDispatch,
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const runId = deps.runId?.() ?? `trg-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await ensureLocksDir(projectRoot);
  try {
    return await withFileLock(
      dispatchLockPath(projectRoot, flow),
      async () => {
        await dispatchLockHoldSeam();
        return dispatchLocked(projectRoot, entry, flow, dispatch, deps, runId);
      },
      { timeoutMs: 0 },
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Timed out waiting for lock:")) {
      return refusal(
        runId,
        flow,
        "dispatch-locked",
        `another dispatch is already working flow ${flow} — refusing rather than starting a second agent on it. Retry on the next fire.`,
      );
    }
    throw error;
  }
}

/** TEST SEAM, never set in production: hold the per-flow dispatch lock until a file exists (same shape as the maintenance-lock seam). */
async function dispatchLockHoldSeam(): Promise<void> {
  const release = process.env["KERYX_DISPATCH_LOCK_HOLD_UNTIL"];
  if (release === undefined || release.length === 0) return;
  const { writeFile, stat } = await import("node:fs/promises");
  await writeFile(`${release}.acquired`, `${process.pid}\n`, "utf8");
  for (;;) {
    try {
      await stat(release);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

async function dispatchLocked(
  projectRoot: string,
  entry: TriggerEntry,
  flow: string,
  dispatch: TriggerDispatch,
  deps: DispatchDeps,
  runId: string,
): Promise<DispatchResult> {
  const service = deps.service;
  const now = deps.now ?? (() => new Date());
  const triggerName = entry.name;

  // --- 2. flow checks (AC3) — all before any model call -----------------------
  const state = await service.get({ cwd: projectRoot, id: flow });
  if (state.status !== "in-progress") {
    return refusal(runId, flow, "flow-not-in-progress", `flow ${flow} is "${state.status}", not "in-progress" — an unattended run only works a started flow.`);
  }
  if (state.acChecksum === null) {
    return refusal(runId, flow, "flow-not-frozen", `flow ${flow}'s acceptance criteria are not frozen — an unattended run never works a flow whose criteria an operator has not fixed.`);
  }
  const decision = await service.next({ cwd: projectRoot, id: flow });
  // Closed between the two reads.
  if (decision.kind === "closed") {
    return refusal(runId, flow, "flow-not-in-progress", closedFlowNextText(flow));
  }
  if (decision.kind === "none") {
    return refusal(runId, flow, "nothing-ready", `flow ${flow} has no undone task — nothing to dispatch.`);
  }
  if (decision.kind === "blocked") {
    const waiting = decision.blocked.map((b) => `${b.task.id} (waiting on ${b.waitingOn.join(", ")})`).join("; ");
    return refusal(runId, flow, "blocked", `flow ${flow} has work but nothing startable — blocked: ${waiting}.`);
  }
  const task = decision.task;
  if (decision.resume.kind === "unresolved") {
    return refusal(
      runId,
      flow,
      "open-attempt",
      `task ${task.id} carries an open attempt (${decision.resume.reason}) — someone may be working it, or its work half-landed. ` +
        "Resolve it (`keryx flow task attempt … --outcome failed|blocked` or `task done`) before an unattended run touches it.",
      task,
    );
  }
  // Refused here, not at `task done`: there the run is already paid for, and its passing work would read as failed.
  if (hasLaneToLand(state, task)) {
    return refusal(
      runId,
      flow,
      "task-has-lane",
      `task ${task.id} has a lane (${task.lane?.pr ?? task.lane?.branch}) and closes once that pull request is merged into the flow branch — ` +
        `an unattended run cannot merge it. Finish the lane, then \`keryx flow task done ${flow} ${task.id}\`.`,
      task,
    );
  }
  const attemptsSoFar = attemptsOf(task);
  if (attemptsSoFar >= dispatch.maxAttempts) {
    return refusal(
      runId,
      flow,
      "attempt-cap",
      `task ${task.id} already has ${attemptsSoFar} attempt(s), at the cap of ${dispatch.maxAttempts} (dispatch.maxAttempts) — not dispatching it again unattended.`,
      task,
    );
  }

  // Flow 457 (security review B1): a review task takes the same path as every other task below: containment,
  // spend reservation and attempt record first. It is NOT handed to the autonomous review runner, which would run
  // in the real project root, with no budget and no attempt. An unattended agent cannot dispatch reviewers, so a
  // review task ends blocked here, as before flow 457.

  // --- 3. containment (AC13, and flow 301 AC12) — decided before anything is written --
  // Flow 301 (AC12): every run's worktree lives under one 0700 parent, and that parent
  // is hidden inside the sandbox below — the same protection `agentTaskScratchParent`/
  // `ensureScratchParent` already give scheduled `agent-task` runs. Before this, a
  // shared `TMPDIR` outside `/tmp` left one run's worktree visible (read-only, via
  // `--ro-bind / /`) to another's sandbox.
  const branch = triggerBranchName(flow, task.id);
  const parent = deps.worktreeParent ?? triggerDispatchScratchParent();
  // The 0700/owned/non-symlink check runs only for the DEFAULT (computed) parent — an
  // explicit `deps.worktreeParent` is a trusted test/caller seam, not attacker-reachable
  // input, and every existing caller of that seam (tests) manages its own directory.
  if (deps.worktreeParent === undefined) {
    const parentSafe = await ensureScratchParent(parent);
    if (!parentSafe.ok) {
      return {
        outcome: "failed",
        detail: `dispatch for flow ${flow} not started: ${parentSafe.reason}`,
        cost: { recorded: false, reason: "no model was called — the worktree parent was not safe" },
        dispatch: { runId, flow, task: task.id },
        exitCode: 1,
      };
    }
  }
  // The sandbox below is planned before the worktree exists, and it can only canonicalize paths that exist. Its
  // rules then name the worktree as spelled here, while the kernel checks the real path: on macOS `$TMPDIR` is
  // `/var/folders/…`, a link to `/private/var/folders/…`, so every write in the worktree, the agent's commands and
  // the health gate alike, was refused. The parent exists from here on, so the worktree is named under its real path.
  await mkdir(parent, { recursive: true });
  const worktree = path.join(realOr(parent), `${flow}-${task.id}-${runId}`.replace(/[^A-Za-z0-9._-]/g, "-"));
  const scratchHome = `${worktree}-home`;
  const invocation = keryxInvocation();
  const gitCommon = await git(projectRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => "");
  const sandbox = (deps.planSandbox ?? planUnattendedSandbox)({
    worktree,
    scratchHome,
    network: dispatch.network,
    readOnly: [
      ...(gitCommon.length > 0 ? [gitCommon] : []),
      ...invocation.roots,
      path.join(projectRoot, "node_modules"),
    ],
    hide: [parent],
    env: process.env,
    home: homedir(),
    ...(typeof process.getuid === "function" ? { uid: process.getuid() } : {}),
  });
  if (!sandbox.ok && dispatch.permissionMode === "trust") {
    return refusal(
      runId,
      flow,
      "sandbox-unavailable",
      `permissionMode "trust" runs commands, and it never does so uncontained — refusing: ${sandbox.reason}. ` +
        'Fix the sandbox, or use permissionMode "ask" (read-only: every command and patch is denied).',
      task,
    );
  }
  const sandboxNote = sandbox.ok
    ? `hardened ${sandbox.label} sandbox, network ${dispatch.network ? `ON — ${NETWORK_ON_WARNING}` : "off"}`
    : `none (${sandbox.reason}) — "ask" mode, every shell_exec refused`;

  // --- 4. provider (AC14) ------------------------------------------------------
  const makeDispatchProvider = deps.makeProvider ?? ((entry: TriggerDispatch) => defaultMakeProvider(entry, deps.routingConfigDir));
  const built = makeDispatchProvider(dispatch);
  if ("error" in built) {
    if (built.code !== undefined) return refusal(runId, flow, built.code, built.error, task);
    return {
      outcome: "failed",
      detail: `dispatch for task ${task.id} not started: ${built.error}`,
      cost: { recorded: false, reason: "no model was called — the provider could not be built" },
      dispatch: { runId, flow, task: task.id },
      exitCode: 1,
    };
  }

  const baselineProvider: ProviderPort = built;
  const routingTools = [...buildUnattendedRoster(worktree, unattendedRunner(worktree, sandbox)), ...(deps.extraTools ?? [])];
  const providerFor = cachedRoutingProviders(dispatch, baselineProvider, makeDispatchProvider);
  const flowDir = (await service.list({ cwd: projectRoot })).find((candidate) => candidate.id === state.id)?.dir;
  const taskPrompt = buildTaskPrompt(state.id, state.title, flowDir, task);
  const currentBudget = await evaluateTriggerBudget(projectRoot, "flow-next", {}, dispatch.ceilingUsd === undefined ? undefined : { name: triggerName, ceilingUsd: dispatch.ceilingUsd });
  if (!currentBudget.allowed) {
    return {
      outcome: "budget-refused",
      detail: currentBudget.reason,
      cost: { recorded: false, reason: "run was refused on the spend ceiling before any model call" },
      dispatch: { runId, flow, task: task.id },
      exitCode: 0,
    };
  }
  const routingShellConfig = loadShellConfig(deps.routingConfigDir);
  const routingModelParams = resolveProviderModelParamsByName(dispatch.provider, routingShellConfig, deps.routingConfigDir);
  const routingRuntime = {
    maxOutputTokens: resolveAgentMaxOutputTokens({
      env: process.env,
      providerMaxOutputTokens: routingModelParams.maxOutputTokens,
      globalMaxOutputTokens: routingShellConfig.maxOutputTokens,
    }),
    modelParams: routingModelParams,
    systemInstruction: buildAgentSystemInstruction(undefined, {
      providerId: dispatch.provider,
      modelId: dispatch.model,
      toolNames: routingTools.map((tool) => tool.definition.name),
    }),
  };
  const routing = await resolveUnattendedRouting(
    projectRoot,
    dispatch,
    `unattended:${runId}:flow-next`,
    providerFor,
    taskPrompt,
    routingTools.map((tool) => tool.definition),
    currentBudget.remainingUsd,
    routingRuntime,
    deps,
  );
  const routingDecision = routing.receipt?.decision;
  if (routingDecision !== undefined && routingDecision.status !== "selected") {
    return refusal(runId, flow, "routing-blocked", routingDecisionFailure(routingDecision), task);
  }

  // --- 5. spend reservation (AC14) — the last refusal point ---------------------
  const reservation = await reserveTriggerSpend(projectRoot, {
    runId,
    trigger: triggerName,
    firedBy: entry.fire,
    action: entry.action,
    perTrigger: dispatch.ceilingUsd === undefined ? undefined : { name: triggerName, ceilingUsd: dispatch.ceilingUsd },
    now,
    // Flow 297 (AC2): the reservation itself is attributable to the flow it
    // is working, not only the closing record that resolves it.
    dispatch: { flow, task: task.id },
  });
  if (!reservation.reserved) {
    return {
      outcome: "budget-refused",
      detail: reservation.reason,
      cost: { recorded: false, reason: "run was refused on the spend ceiling before any model call" },
      dispatch: { runId, flow, task: task.id },
      exitCode: 0,
    };
  }
  const reservedUsd = reservation.usd;

  // From here on every path returns a result carrying `runId`, whose record
  // closes the reservation; a throw is turned into such a result below.
  const controller = new AbortController();
  const meter = createSpendMeter(dispatch, reservedUsd, () => controller.abort());
  const costNow = (): TriggerRunCost => meter.cost();
  try {
    return await runReserved();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      outcome: "failed",
      detail: `dispatch for task ${task.id} failed after its spend was reserved: ${message}`,
      cost: costNow(),
      dispatch: { runId, flow, task: task.id, branch },
      exitCode: 1,
    };
  }

  async function runReserved(): Promise<DispatchResult> {
    // --- 6. worktree, after recovering a stale registration (AC15) -------------
    await mkdir(parent, { recursive: true });
    const recovery = await recoverStaleWorktree(projectRoot, branch, parent);
    if (!recovery.ok) {
      return { ...refusal(runId, flow, "worktree-conflict", recovery.reason, task), cost: costNow() };
    }
    let preparedBy: Awaited<ReturnType<typeof createWorktree>>["prepare"] | undefined;
    try {
      // Created and prepared through `src/worktree` (spec §8): an existing branch is
      // reused as before, a new one starts from HEAD (not `origin/main`).
      const created = await createWorktree({
        cwd: projectRoot,
        name: path.basename(worktree),
        branch,
        path: worktree,
        base: "HEAD",
        existingBranch: await branchExists(projectRoot, branch),
        // `metaproject`: the run works by the project's Metaproject like any other worktree. In a
        // project that keeps it out of git the step copies the main checkout's in, and the commit
        // below leaves that copy out (`copiedMetaproject`).
        // No `indexes`: the dispatcher commits everything the run left in the tree, and a
        // derived index must never ride into that commit in a project that does not ignore it.
        // No `env` either: an unattended run never gets the owner's git-ignored `.env*` files.
        only: ["metaproject", "deps", "ports"],
      });
      preparedBy = created.prepare;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        outcome: "failed",
        detail: `dispatch for task ${task.id} not started: could not create the worktree on ${branch} (${message.trim()})`,
        cost: { recorded: false, reason: "no model was called — the worktree could not be created" },
        dispatch: { runId, flow, task: task.id, branch },
        exitCode: 1,
      };
    }
    await mkdir(scratchHome, { recursive: true });
    const recoveredNote = recovery.recovered !== undefined ? `; recovered a stale worktree at ${recovery.recovered}` : "";
    const startTip = await git(worktree, ["rev-parse", "HEAD"]);
    // The top-level Metaproject entries this worktree holds as a copy of the main checkout's
    // (the project does not track its Metaproject). They are the owner's working state, not the
    // run's work, so they never enter the trigger commit: not in a project that does not ignore
    // `.metaproject`, and not where a copied file replaced a tracked one.
    const copiedMetaproject = preparedBy?.metaproject?.state === "copied"
      ? preparedBy.metaproject.entries.map((name) => `${METAPROJECT_DIR}/${name}`)
      : [];
    // A failed prepare step never stops the run (the worktree is usable); name it for the operator.
    for (const line of preparedBy?.errors ?? []) console.error(`worktree prepare: ${line}`);
    // A JS project's health gate needs its dependencies. `prepare` provides them when the
    // project configures a dependency directory; otherwise fall back to the main checkout's.
    const mainModules = path.join(projectRoot, "node_modules");
    const wtModules = path.join(worktree, "node_modules");
    // A failed or timed-out dependency step may leave a partial directory in this fresh worktree;
    // drop it so the cheap symlink fallback below applies.
    if ((preparedBy?.errors ?? []).some((line) => line.startsWith("deps:"))) {
      await rm(wtModules, { recursive: true, force: true }).catch(() => {});
    }
    if (existsSync(mainModules) && !existsSync(wtModules)) {
      await symlink(mainModules, wtModules, "dir").catch(() => {});
    }

    // --- 7. attempt started, BEFORE the model (AC2) ----------------------------
    let attemptNumber = attemptsSoFar + 1;
    try {
      const after = await service.taskAttempt({
        cwd: projectRoot,
        id: flow,
        taskId: task.id,
        outcome: "started",
        detail: `trigger ${triggerName} run ${runId} on branch ${branch}`,
      });
      const updated = after.tasks.find((t) => t.id === task.id);
      attemptNumber = updated === undefined ? attemptNumber : attemptsOf(updated);
    } catch (error) {
      await cleanup();
      if (await flowIsClosed(service, projectRoot, flow)) {
        return {
          ...refusal(runId, flow, "flow-not-in-progress", `flow ${flow} was closed before task ${task.id} started; nothing was written to it.`, task),
          cost: costNow(),
        };
      }
      throw error;
    }

    const denials: UnattendedDenial[] = [];
    let timedOut = false;
    let providerError: string | undefined;
    // A policy hook that refused the prompt: the model was never called, so the run must not read as "changed nothing".
    let promptRefused: string | undefined;
    let terminal: string | undefined;
    let finishReason: string | undefined;
    let crashed: string | undefined;
    const disarm = (deps.armTimeout ?? defaultArmTimeout)(dispatch.maxSeconds * 1000, () => {
      timedOut = true;
      controller.abort();
    });
    const provider = guardUsage(
      routedUnattendedProvider(
        projectRoot,
        deps.routingConfigDir,
        dispatch,
        reservedUsd,
        baselineProvider,
        providerFor,
        routing,
        (usage) => usage === undefined ? meter.markUsageMissing() : meter.onUsage(usage),
      ),
      () => meter.markUsageMissing(),
    );

    try {
      const tools = routingTools;
      // Flow 306 (W6 T9, AC9): every unattended entry point builds its hook
      // runtime with `interactive: false` and the `unattended-untrusted`
      // profile — no mode/approver can lift a hook `ask` here; it fails
      // closed to `deny` exactly like `decide()`'s own headless posture
      // (`tightenOutcome`, `../harness/hooks/compose.ts`).
      const shellHooks = buildShellHookRuntime({
        projectRoot: worktree,
        sessionId: flow,
        runId,
        interactive: false,
        profileId: "unattended-untrusted",
        // R700-01/D9: hooks are read from the worktree (that is what
        // actually runs), but trust is looked up under the MAIN project
        // root — the one the operator actually ran `keryx hooks trust` in.
        // A per-run worktree path would never match anything they trusted.
        trustRoot: projectRoot,
      });
      for (const line of shellHooks?.notices ?? []) console.error(line);
      const agentDeps: AgentDeps = {
        provider,
        providerId: dispatch.provider,
        modelId: dispatch.model,
        tools,
        controlNonce: generateControlNonce(),
        systemInstruction: routingRuntime.systemInstruction,
        idSeq: () => randomUUID(),
        unattended: true,
        maxOutputTokens: routing.maxOutputTokens,
        modelParams: routing.modelParams,
        // An unattended run keeps the `ask` limit whatever its entry's mode: the larger limits (trust 200, auto 200) are for an operator at the keyboard.
        maxRounds: resolveAgentMaxRounds(process.env, "ask"),
        // Nor does it get trust mode's plan follow-through nudges: nobody is there to stop them.
        planFollowThrough: false,
        hardDeny: unattendedRefusal,
        ...(shellHooks !== undefined ? { hooks: shellHooks } : {}),
      };
      const io: AgentIO = {
        write: () => {},
        onSystem: (text) => {
          if (/\[error\]/.test(text)) providerError ??= text.replace(/\s+/g, " ").trim().slice(0, 400);
          if (/\[blocked\]/.test(text)) promptRefused ??= text.replace(/\s+/g, " ").trim().slice(0, 400);
        },
        onUsage: (usage) => {
          if (routing.execution === undefined) meter.onUsage(usage);
        },
        // AC4: the ONLY permission mode is the entry's. Never the project's
        // stored default, never a saved shell allowlist — this io consults neither.
        permissionMode: () => dispatch.permissionMode,
        readOnly: () => false,
        requestApproval: deniedUnattendedApproval(dispatch.permissionMode, denials),
        onAutoApproved: () => {},
        onUnattendedDenial: (tool, reason) => {
          denials.push({ tool, reason });
        },
        onTerminalState: (terminalState) => {
          terminal = terminalState.reason;
          if (terminalState.reason === "ask_user_unanswerable") {
            denials.push({ tool: "ask_user", reason: "nobody is present to answer — the turn stopped" });
          }
        },
      };
      const history: NormalizedMessage[] = [];
      // Spec 5.3: the agent starts knowing its absolute worktree root and index path.
      const worktreeBlock = await worktreeAgentBlock(worktree);
      const result = await runAgentTurn(io, agentDeps, history, worktreeBlock.length === 0 ? taskPrompt : `${taskPrompt}\n\n${worktreeBlock}`, {
        signal: controller.signal,
        automaticReview: false,
      });
      finishReason = result.finishReason;
      if (result.caughtToolErrors !== undefined && result.caughtToolErrors.length > 0) {
        // Review r1 (item 1, MAJOR regression): before AC4 (flow 354, L-12)
        // hardened `runAgentTurn`'s sequential tool loop, a throwing tool
        // made this call reject, which the `catch` below turned into
        // `crashed` — a run whose tool crashed is now recorded "completed"
        // unless read explicitly here. Same `crashed`/`why` classification,
        // same "failed" outcome, now driven by the result field instead of a
        // rejection.
        crashed = result.caughtToolErrors.map((e) => `${e.toolName}: ${e.message}`).join("; ");
      }
    } catch (error) {
      crashed = error instanceof Error ? error.message : String(error);
    } finally {
      disarm();
    }

    const cost = costNow();
    const { spendStopped, usageMissing } = meter.state;
    const normal =
      crashed === undefined &&
      providerError === undefined &&
      promptRefused === undefined &&
      !timedOut &&
      !spendStopped &&
      !usageMissing &&
      finishReason === undefined &&
      terminal === undefined;

    // --- 9. commit whatever changed, then the health gate (sandboxed) ---------
    let committed = false;
    let head = startTip;
    let commitNote = "";
    try {
      // The dispatcher's own git runs OUTSIDE the sandbox, over content the
      // agent wrote. A repository whose hooks live in the tree
      // (`core.hooksPath=.githooks`, husky) would run agent-edited hook scripts
      // here with the operator's full rights — so this commit runs no hooks.
      const noHooks = ["-c", "core.hooksPath=/dev/null"];
      await git(worktree, [...noHooks, "add", "-A", "--", ".", ":(exclude)node_modules"]);
      // Unstaged after the add, not excluded from it: `git add` exits non-zero when one of its pathspecs names an
      // ignored path, and a project that ignores `.metaproject` is the usual case. Two kinds never enter the commit:
      // - keryx's own working state (`.metaproject/data`, `runtime`, `reports`, …), which keryx's hooks write during
      //   the run. Committed, it made a run in which the model did nothing look like one that changed something;
      // - the Metaproject entries copied from the main checkout.
      // `literal`: an entry name is a directory listing's, never a pattern.
      const notTheRunsWork = [...[...NOT_BOUND].map((entry) => `${METAPROJECT_DIR}/${entry}`), ...copiedMetaproject];
      await git(worktree, ["reset", "-q", "--", ...notTheRunsWork.map((entry) => `:(literal)${entry}`)]);
      if (copiedMetaproject.length > 0) {
        // A tracked file under a copied entry that still differs was left out with the copy.
        // The worktree is removed after the run, so say it rather than lose it silently.
        const leftOut = (await git(worktree, ["diff", "--name-only", "--", ...copiedMetaproject.map((entry) => `:(literal)${entry}`)]))
          .split("\n").filter((line) => line.length > 0);
        if (leftOut.length > 0) {
          console.error(
            `trigger commit: ${leftOut.length} tracked Metaproject file(s) differ in the worktree and are not committed ` +
            `(its Metaproject is a copy of the main checkout's): ${leftOut.slice(0, 5).join(", ")}${leftOut.length > 5 ? ", …" : ""}`,
          );
        }
      }
      const staged = await git(worktree, ["diff", "--cached", "--name-only"]);
      if (staged.length > 0) {
        await git(
          worktree,
          [
            ...noHooks,
            "commit",
            "--no-verify",
            "-q",
            "-m",
            `${normal ? "trigger" : "wip(trigger)"}(${flow}): ${task.id} ${task.title}\n\ntask: ${task.id}\ntrigger-run: ${runId}`,
          ],
          // The dispatcher's own commit must not kick off a graph rebuild in the
          // worktree through the shared post-commit hook.
          { KERYX_GDGRAPH_HOOK_REBUILD: "0" },
        );
      }
      head = await git(worktree, ["rev-parse", "HEAD"]);
      committed = head !== startTip;
    } catch (error) {
      commitNote = ` (commit failed: ${(error instanceof Error ? error.message : String(error)).trim().slice(0, 300)})`;
    }

    let gate: HealthGateResult | undefined;
    if (normal && committed) {
      gate = await (deps.healthGate ?? sandboxedHealthGate)(worktree, sandbox).catch((error: unknown) => ({
        pass: false,
        detail: `health gate could not run: ${error instanceof Error ? error.message : String(error)}`,
      }));
    }

    // --- 10. exactly one closing fact (AC2) ----------------------------------
    const why = closingReason({ crashed, providerError, promptRefused, timedOut, spendStopped, usageMissing, finishReason, terminal, committed, gate, dispatch, commitNote });
    const done = normal && committed && gate?.pass === true;
    let closing: "done" | "failed" | "blocked";
    let closingNote = "";
    let attemptStillOpen = false;
    try {
      if (done) {
        await service.taskDone({
          cwd: projectRoot,
          id: flow,
          taskId: task.id,
          disposition: "completed",
          runLink: { runId, sessionId: runId, attempt: attemptNumber, at: now().toISOString() },
          evidenceRefs: [`branch:${branch}`, `commit:${head}`],
        });
        closing = "done";
      } else {
        closing = terminal === "ask_user_unanswerable" || (denials.length > 0 && !committed) ? "blocked" : "failed";
        await service.taskAttempt({
          cwd: projectRoot,
          id: flow,
          taskId: task.id,
          outcome: closing,
          detail: `trigger ${triggerName} run ${runId}: ${why}`,
        });
      }
    } catch (error) {
      // `task done` refused (a gate), or the attempt write itself failed. Try
      // once to close the attempt as failed; if even that throws, the cost
      // below is still returned and recorded (review item 5).
      closingNote = ` (closing ${done ? "as done" : "the attempt"} failed: ${error instanceof Error ? error.message : String(error)})`;
      closing = "failed";
      await service
        .taskAttempt({
          cwd: projectRoot,
          id: flow,
          taskId: task.id,
          outcome: "failed",
          detail: `trigger ${triggerName} run ${runId}: ${why}${closingNote}`,
        })
        .catch((second: unknown) => {
          attemptStillOpen = true;
          closingNote += `; the fallback attempt record also failed (${second instanceof Error ? second.message : String(second)}) — the attempt stays open`;
        });
    }

    await cleanup();

    const runNote = `[sandbox: ${sandboxNote}; ${denials.length} denial(s); $${cost.recorded ? cost.usd.toFixed(4) : "?"} of $${reservedUsd.toFixed(4)} reserved${recoveredNote}]`;
    // Flow 565: a closed flow refuses every task write, so both writes above failed and the flow file is as the close left it.
    if (attemptStillOpen && (await flowIsClosed(service, projectRoot, flow))) {
      const work = done
        ? `The work passed its checks and is committed on ${branch} (${head.slice(0, 8)}).`
        : `The run did not finish the task: ${why}${committed ? `; what it changed is committed on ${branch} (${head.slice(0, 8)})` : ""}.`;
      return {
        outcome: "flow-closed",
        detail:
          `flow ${flow} was closed while this run was working on task ${task.id}; nothing was written to the flow, and attempt ${attemptNumber} stays open. ` +
          `${work} If the flow is reopened, end that attempt before the task is dispatched again. ${runNote}`,
        cost,
        dispatch: { runId, flow, task: task.id, attempt: attemptNumber, branch, ...(denials.length > 0 ? { denials } : {}) },
        exitCode: done ? 0 : 1,
      };
    }

    const summary =
      closing === "done"
        ? `task ${task.id} done on ${branch} (${head.slice(0, 8)}); ${gate?.detail ?? ""}`
        : `task ${task.id} attempt ${attemptNumber} ${closing}: ${why}${closingNote}`;
    return {
      outcome: closing === "done" ? "ok" : "failed",
      detail: `${summary} ${runNote}`,
      cost,
      dispatch: {
        runId,
        flow,
        task: task.id,
        attempt: attemptNumber,
        branch,
        closing,
        ...(denials.length > 0 ? { denials } : {}),
      },
      exitCode: closing === "done" ? 0 : 1,
    };
  }

  async function cleanup(): Promise<void> {
    await removeWorktree(projectRoot, worktree);
    await rm(scratchHome, { recursive: true, force: true }).catch(() => {});
  }
}

/** Whether the operator closed the flow meanwhile. A flow that cannot be read is not reported as closed: the caller keeps the error it has. */
async function flowIsClosed(service: FlowService, projectRoot: string, flow: string): Promise<boolean> {
  try {
    return (await service.get({ cwd: projectRoot, id: flow })).status === "closed";
  } catch {
    return false;
  }
}

function closingReason(input: {
  crashed: string | undefined;
  providerError: string | undefined;
  promptRefused: string | undefined;
  timedOut: boolean;
  spendStopped: boolean;
  usageMissing: boolean;
  finishReason: string | undefined;
  terminal: string | undefined;
  committed: boolean;
  gate: HealthGateResult | undefined;
  dispatch: TriggerDispatch;
  commitNote: string;
}): string {
  // A stop the dispatcher itself caused comes first: aborting a metered turn also
  // leaves its last response unpriced, which is a consequence, not the cause.
  if (input.timedOut) return `timed out after ${input.dispatch.maxSeconds}s (dispatch.maxSeconds)`;
  if (input.spendStopped) return "spend cap reached — the run was stopped at its remaining allowance";
  if (input.usageMissing) {
    return "the provider sent a response without token usage — it cannot be priced, so the run was stopped and charged its whole reservation";
  }
  if (input.crashed !== undefined) return `the agent run threw: ${input.crashed}`;
  if (input.providerError !== undefined) return `provider error: ${input.providerError}`;
  if (input.promptRefused !== undefined) return `the prompt never reached the model: ${input.promptRefused}`;
  if (input.terminal !== undefined) return `the turn stopped unattended (${input.terminal})`;
  if (input.finishReason !== undefined) return `the turn was cut short (${input.finishReason})`;
  if (!input.committed) return `the run changed nothing on the trigger branch${input.commitNote}`;
  if (input.gate !== undefined && !input.gate.pass) return `health gate failed — ${input.gate.detail}`;
  return "ended without meeting the done conditions";
}

function defaultArmTimeout(ms: number, fire: () => void): () => void {
  const timer = setTimeout(fire, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

async function removeWorktree(projectRoot: string, worktree: string): Promise<void> {
  try {
    await git(projectRoot, ["worktree", "remove", "--force", worktree]);
  } catch {
    await rm(worktree, { recursive: true, force: true }).catch(() => {});
    await git(projectRoot, ["worktree", "prune"]).catch(() => "");
  }
}
