import { withoutGithubCredentials } from "./github-cli";
// The autonomous review runner: `keryx review run --autonomous`.
//
// It starts `keryx shell --print` in the review-autonomous profile as a child with no stdin and
// output in files, watches the child's events file, and decides how the run ended. It never talks
// to the child: a floor ask is denied on end-of-input, a question is answered by the safe default
// (`autonomous-answers`), and the runner's whole job is to keep the clock, the budget, the lock and
// the record.

import { execFile, spawn as nodeSpawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { invocationArgv, resolveKeryxInvocation } from "../trigger/schedule";
import { ARBITER_LOG_NAME, ENV_ARBITER_LOG, copyArbiterLogToPackage } from "./arbiter-log";
import { ENV_AUTONOMOUS_ANSWERS_FILE, readAutoAnswers } from "./autonomous-answers";
import {
  AUTONOMOUS_PROFILE,
  autonomousScopeFile,
  buildAutonomousPrompt,
  buildAutonomousShellArgv,
  exitCodeFor,
  parseAutonomousTarget,
  type AutonomousStatus,
  type AutonomousTarget,
} from "./autonomous-profile";
import { mergeRunUsage, type ReviewRunUsage } from "./run-usage";
import { ReviewerActivityRecorder } from "./reviewer-activity";
import type { DeskReviewerSession } from "./desk-run-types";
import { createEventTail, type Progress } from "./autonomous-progress";
import { countFindings, knownFindingList, validateSummary, writeSummary, type AutonomousSummary } from "./autonomous-summary";
import { reviewsRoot } from "./package-location";
import { ENV_REVIEW_SYSTEM } from "./review-system";
import { createRequestBudget, REVIEW_REQUEST_BUDGET, timeLimitReason, tokenThresholdReason } from "./request-budget";
import type { ManagedReviewManifest, ReviewPackageStatus } from "./types";

export interface ChildSpec {
  /** Arguments after `keryx`. */
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly runDir: string;
  readonly eventsFile: string;
  readonly answersFile: string;
  readonly logFile: string;
  /** Always `ignore`: the run has no terminal and nobody to type into one. */
  readonly stdin: "ignore";
}

export interface ChildHandle {
  readonly pid?: number | undefined;
  readonly exited: Promise<number>;
  kill(signal?: "SIGTERM" | "SIGKILL"): void;
}

export type SpawnChild = (spec: ChildSpec) => ChildHandle;

export interface AutonomousRunOptions {
  readonly deskOptions?: import("./desk-run-options").DeskReviewOptions;
  readonly cwd: string;
  readonly ref: string;
  /** Immutable PR base for a Desktop attempt. The detached checkout supplies the fixed head. */
  readonly fixedBase?: string;
  readonly operatorRunId?: string;
  readonly resumePackage?: string;
  readonly guidance?: string;
  readonly isWaitingForOperator?: () => boolean;
  /** Flow 457: an already parsed target (a local range); default: `ref` parsed as a pull request URL. */
  readonly target?: AutonomousTarget | undefined;
  readonly budgetMinutes?: number | undefined;
  readonly budgetTokens?: number | undefined;
  /** Where the run's own files go. Default: `.metaproject/data/review-autonomous/<owner>-<repo>-pr<N>`. */
  readonly out?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly stallMs?: number | undefined;
  readonly pollMs?: number | undefined;
  /** How long a budget stop waits for a tool call in flight before it kills the child. */
  readonly budgetGraceMs?: number | undefined;
  /** How long a SIGTERM gets before SIGKILL. */
  readonly killGraceMs?: number | undefined;
  readonly spawn?: SpawnChild | undefined;
  readonly command?: { readonly execPath: string; readonly script: string } | undefined;
  readonly resolveHead?: ((target: AutonomousTarget, cwd: string) => Promise<string | null>) | undefined;
  readonly onProgress?: ((progress: RunProgress) => void) | undefined;
  /** Aborting it stops the run at the next poll: the child is ended and the package kept. */
  readonly signal?: AbortSignal | undefined;
}

export interface RunProgress {
  readonly state: "running" | AutonomousStatus;
  readonly reviewerSessions?: DeskReviewerSession[];
  readonly ref: string;
  readonly phase: string;
  readonly rounds: number;
  readonly tokens: number;
  readonly usage?: ReviewRunUsage;
  readonly startedAt: string;
  readonly pid: number;
  readonly packageId?: string;
  readonly lastAnswer?: { readonly question: string; readonly answer: string; readonly basis: string };
  readonly exitCode?: number;
  readonly reason?: string;
  /** The coordinator's provider keeps failing and the shell is retrying: attempts so far, since its last good request. */
  readonly recovering?: { readonly attempt: number; readonly since: string };
}

export interface AutonomousRunResult {
  readonly exitCode: number;
  readonly status: AutonomousStatus;
  readonly summary: AutonomousSummary;
  readonly runDir: string;
  readonly reused: boolean;
}

export class AutonomousRunLockedError extends Error {
  constructor(
    readonly pid: number,
    readonly startedAt: string,
    readonly runDir: string,
  ) {
    super(`an autonomous review of this pull request is already running (pid ${pid}, started ${startedAt}); stop it or wait: ${runDir}`);
    this.name = "AutonomousRunLockedError";
  }
}

interface RunState {
  head: string | null;
  fixedBase?: string;
  attempts: number;
  packageId: string | null;
  tokens: number;
  usage?: ReviewRunUsage;
  rounds: number;
}

export function autonomousRunDir(cwd: string, target: AutonomousTarget): string {
  const slug = target.kind === "pr" ? `${target.repository.replace("/", "-")}-pr${target.number}` : `range-${target.base.replace(/[^\w.-]/g, "-")}`;
  return path.join(cwd, ".metaproject", "data", "review-autonomous", slug);
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writeJson(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireLock(runDir: string): () => void {
  const file = path.join(runDir, "lock.json");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: "wx" });
      return () => rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const held = readJson<{ pid?: number; startedAt?: string }>(file);
      if (held?.pid !== undefined && pidAlive(held.pid)) throw new AutonomousRunLockedError(held.pid, held.startedAt ?? "unknown", runDir);
      rmSync(file, { force: true });
    }
  }
  throw new AutonomousRunLockedError(0, "unknown", runDir);
}

interface FoundPackage {
  readonly id: string;
  readonly status: ReviewPackageStatus;
  readonly dir: string;
}

function sameTarget(manifest: ManagedReviewManifest, target: AutonomousTarget): boolean {
  const ref = manifest.target?.ref;
  if (typeof ref !== "string") return false;
  if (ref === target.ref) return true;
  if (target.kind === "range") return false;
  try {
    const other = parseAutonomousTarget(ref);
    return other.repository === target.repository && other.number === target.number;
  } catch {
    return false;
  }
}

function listPackages(cwd: string, target: AutonomousTarget): FoundPackage[] {
  const root = reviewsRoot(cwd);
  if (!existsSync(root)) return [];
  const found: Array<FoundPackage & { at: number }> = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const manifest = readJson<ManagedReviewManifest>(path.join(dir, "manifest.json"));
    if (manifest === undefined || !sameTarget(manifest, target)) continue;
    const stamp = Date.parse(manifest.updatedAt ?? manifest.createdAt ?? "");
    found.push({ id: manifest.reviewId ?? entry.name, status: manifest.status, dir, at: Number.isNaN(stamp) ? 0 : stamp });
  }
  return found.sort((a, b) => b.at - a.at);
}

export async function resolveHeadWithGh(target: AutonomousTarget, cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    // A local range has no pull request: its head is the commit `head` (or HEAD) names in this clone.
    const [command, args] = target.kind === "range" ? ["git", ["rev-parse", "--verify", "--end-of-options", `${target.head ?? "HEAD"}^{commit}`]] : ["gh", ["pr", "view", target.ref, "--json", "headRefOid", "--jq", ".headRefOid"]];
    execFile(command as string, args as string[], { cwd, timeout: 30_000 }, (error, stdout) => {
      const head = error === null ? stdout.trim() : "";
      resolve(/^[0-9a-f]{7,64}$/i.test(head) ? head : null);
    });
  });
}

/** Git populates these variables in hook processes. They may redirect a child
 * at the caller's index or gitdir even when its cwd is an isolated checkout. */
export function privateGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
}

export function defaultSpawn(command?: { readonly execPath: string; readonly script: string }, childGuard?: string): SpawnChild {
  return (spec) => {
    const execPath = command?.execPath ?? process.execPath;
    const script = command?.script ?? process.argv[1] ?? "";
    const argv = invocationArgv(resolveKeryxInvocation(script, execPath));
    const group = Boolean(childGuard) && process.platform !== "win32";
    const log = openSync(spec.logFile, "a");
    // The detached coordinator and its watchdog share a process group. EOF on
    // the worker's pipe stops that group even after the PID guard was released.
    // Only the watchdog reads the pipe; the coordinator starts with no stdin.
    const start = group
      ? ["/bin/sh", "-c", `
          exec 3<&0
          trap '' HUP INT TERM
          (
            while IFS= read -r lease; do :; done
            kill -KILL 0
          ) <&3 &
          trap - HUP INT TERM
          while [ ! -f "$1" ]; do sleep 0.05; done
          shift
          exec "$@" 3<&- </dev/null
        `,
          "review-child", childGuard!, ...argv, ...spec.argv]
      : [...argv, ...spec.argv];
    const child = nodeSpawn(start[0]!, start.slice(1), {
      cwd: spec.cwd,
      detached: group,
      env: childGuard ? withoutGithubCredentials({ ...privateGitEnv(), ...spec.env }) : { ...process.env, ...spec.env },
      stdio: [group ? "pipe" : "ignore", log, log],
    });
    closeSync(log);
    // The worker never writes to the watchdog and owns the only write end.
    child.stdin?.on("error", () => { /* The guarded process may exit before its worker. */ });
    let closed = false;
    const exited = new Promise<number>((resolve) => {
      child.on("error", () => resolve(127));
      child.on("close", (code, signal) => {
        closed = true;
        // Closing the lease lets the watchdog reap any remaining group
        // members without signaling a process group ID after close.
        child.stdin?.destroy();
        resolve(code ?? (signal === null ? 1 : 128));
      });
    });
    return {
      pid: child.pid,
      exited,
      kill(signal = "SIGTERM") {
        if (closed) return;
        if (group && child.pid) {
          try { process.kill(-child.pid, signal); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
        } else child.kill(signal);
      },
    };
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const fileSize = (file: string): number => (existsSync(file) ? statSync(file).size : 0);

export async function runAutonomousReview(options: AutonomousRunOptions): Promise<AutonomousRunResult> {
  const target = options.target ?? parseAutonomousTarget(options.ref);
  const runDir = options.out === undefined ? autonomousRunDir(options.cwd, target) : path.resolve(options.cwd, options.out);
  mkdirSync(runDir, { recursive: true });
  const release = acquireLock(runDir);
  let stopChild: (() => Promise<void>) | undefined;
  try {
    return await runLocked(options, target, runDir, stop => { stopChild = stop; });
  } finally {
    try { await stopChild?.(); } finally { release(); }
  }
}

async function runLocked(options: AutonomousRunOptions, target: AutonomousTarget, runDir: string,
  ownChild: (stop: () => Promise<void>) => void): Promise<AutonomousRunResult> {
  const { cwd } = options;
  const head = await (options.resolveHead ?? resolveHeadWithGh)(target, cwd);
  const stateFile = path.join(runDir, "run.json");
  const summaryFile = path.join(runDir, "summary.json");
  const prior = readJson<RunState>(stateFile);
  const sameHead = head !== null && prior !== undefined && prior.head === head && prior.fixedBase === options.fixedBase;

  if (sameHead) {
    const previous = readJson<AutonomousSummary>(summaryFile);
    if (previous !== undefined && validateSummary(previous).length === 0 && previous.status === "complete") {
      return { exitCode: exitCodeFor("complete"), status: "complete", summary: previous, runDir, reused: true };
    }
  } else if (prior !== undefined && existsSync(summaryFile)) {
    renameSync(summaryFile, path.join(runDir, `summary.${(prior.head ?? "previous").slice(0, 8)}.json`));
  }
  const arbiterLog = path.join(runDir, ARBITER_LOG_NAME);
  if (!sameHead && existsSync(arbiterLog)) {
    // a new head is a new review: the old head's decisions stay beside it, not in this run's log
    renameSync(arbiterLog, path.join(runDir, `arbiter.${(prior?.head ?? "previous").slice(0, 8)}.log`));
  }

  const state: RunState = sameHead
    ? { ...prior, head, attempts: prior.attempts + 1 }
    : { head, ...(options.fixedBase ? { fixedBase: options.fixedBase } : {}), attempts: 1, packageId: null, tokens: 0, rounds: 0 };

  const before = new Set(listPackages(cwd, target).map((p) => p.id));
  let resumePackage = options.resumePackage;
  if (sameHead && state.packageId !== null) {
    const known = listPackages(cwd, target).find((p) => p.id === state.packageId);
    if (known !== undefined && known.status !== "closed") resumePackage = known.id;
  }

  const eventsFile = path.join(runDir, "events.ndjson");
  const answersFile = path.join(runDir, "answers.ndjson");
  const logFile = path.join(runDir, "child.log");
  const recorder = options.fixedBase ? new ReviewerActivityRecorder() : undefined;
  const observe = recorder && ((event: Record<string, unknown>) => recorder.observe(event));
  let eventStart = sameHead ? fileSize(eventsFile) : 0;
  if (eventStart > 0) {
    // A killed writer may have left an incomplete line. Keep its bytes and start the next event on a fresh line.
    const fd = openSync(eventsFile, "r");
    try {
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, eventStart - 1);
      if (last[0] !== 10) {
        writeFileSync(eventsFile, "\n", { flag: "a" });
        eventStart++;
      }
    } finally { closeSync(fd); }
    if (observe) createEventTail(eventsFile, observe).poll();
  } else {
    writeFileSync(eventsFile, "");
  }
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const budgetMs = options.budgetMinutes === undefined ? undefined : options.budgetMinutes * 60_000;
  const budget = createRequestBudget(tmpdir(), options.budgetTokens, budgetMs === undefined ? undefined : startedAtMs + budgetMs);
  if (budget) ownChild(async () => { budget.close(); });

  const spec: ChildSpec = {
    argv: buildAutonomousShellArgv({
      prompt: buildAutonomousPrompt({ ...(options.deskOptions ? { deskOptions: options.deskOptions } : {}), desktopOperator: !!options.operatorRunId, fixedBase: options.fixedBase, ref: target.ref, resumePackage, ...(options.guidance && { guidance: options.guidance }), head, scopeFile: autonomousScopeFile(runDir, cwd), ...(target.kind === "range" ? { base: target.base } : {}) }),
      eventsFile,
      provider: options.provider,
      model: options.model,
    }),
    env: { KERYX_DESK_OPERATOR_RUN: options.operatorRunId ?? "", [ENV_REVIEW_SYSTEM]: AUTONOMOUS_PROFILE.reviewSystem, [ENV_AUTONOMOUS_ANSWERS_FILE]: answersFile, [ENV_ARBITER_LOG]: arbiterLog,
      [REVIEW_REQUEST_BUDGET]: budget?.file ?? "" },
    cwd,
    runDir,
    eventsFile,
    answersFile,
    logFile,
    stdin: "ignore",
  };

  const pollMs = options.pollMs ?? 1000;
  const stallMs = options.stallMs ?? AUTONOMOUS_PROFILE.stallMinutes * 60_000;
  const graceMs = options.budgetGraceMs ?? 30_000;
  const killGraceMs = options.killGraceMs ?? 5000;

  const child = (options.spawn ?? defaultSpawn(options.command))(spec);
  let exitCode: number | undefined;
  void child.exited.then(
    (code) => {
      exitCode = code;
    },
    () => {
      exitCode = 1;
    },
  );
  const terminate = async (): Promise<void> => {
    if (exitCode !== undefined) return;
    child.kill("SIGTERM");
    await Promise.race([child.exited.catch(() => undefined), sleep(killGraceMs)]);
    if (exitCode === undefined) {
      child.kill("SIGKILL");
      await child.exited.catch(() => undefined);
    }
  };
  ownChild(async () => {
    try { await terminate(); }
    finally { budget?.close(); }
  });

  // RunState already contains usage before this invocation.
  const tail = createEventTail(eventsFile, observe, eventStart);
  let progress: Progress = tail.poll();
  let lastGrowth = Date.now();
  let lastSeen = -1;
  let stalled = false;
  let stopped = false;
  let budgetReason: string | undefined;
  let budgetHitAt = 0;
  let lastProgressJson = "";
  let awaitingOperator = false;

  const currentPackage = (): FoundPackage | undefined => {
    const all = listPackages(cwd, target);
    return all.find((p) => p.id === resumePackage) ?? all.find((p) => !before.has(p.id));
  };

  const usageSnapshot = (): { usage?: ReviewRunUsage } => {
    if (!progress.usage) return state.usage ? { usage: state.usage } : {};
    const priorUsage = state.usage ?? (state.tokens > 0
      ? { total: { totalTokens: state.tokens }, coordinator: {}, reviewers: [], partial: true } : undefined);
    return { usage: mergeRunUsage(priorUsage, progress.usage) };
  };

  function reachedBudget(now: number, final = false): string | undefined {
    if (budgetMs !== undefined && now - startedAtMs >= budgetMs) return timeLimitReason(options.budgetMinutes!);
    if (options.budgetTokens !== undefined) {
      let used = progress.tokens;
      if (final && budget && used < options.budgetTokens) {
        try { used = Math.max(used, budget.reportedTokens()); }
        catch { /* The durable event stream remains usable if the live gate was lost. */ }
      }
      if (used >= options.budgetTokens) return tokenThresholdReason(options.budgetTokens, used);
    }
  }

  const publish = (stateName: RunProgress["state"], extra: { exitCode?: number; reason?: string } = {}): void => {
    const answers = readAutoAnswers(answersFile);
    const last = answers[answers.length - 1];
    const pkg = currentPackage();
    const reviewerSessions = recorder?.sessions();
    const snapshot: RunProgress = {
      ...(reviewerSessions?.length ? { reviewerSessions } : {}),
      state: stateName,
      ref: target.ref,
      phase: awaitingOperator && stateName === "running" ? "Awaiting your answer" : progress.phase,
      rounds: state.rounds + progress.rounds,
      tokens: state.tokens + progress.tokens,
      ...usageSnapshot(),
      startedAt,
      pid: process.pid,
      ...(pkg === undefined ? {} : { packageId: pkg.id }),
      ...(last === undefined ? {} : { lastAnswer: { question: last.question, answer: last.answer, basis: last.basis } }),
      ...(progress.recovering === undefined || stateName !== "running" ? {} : { recovering: progress.recovering }),
      ...extra,
    };
    const json = JSON.stringify(snapshot);
    if (json === lastProgressJson) return;
    try {
      writeJson(path.join(runDir, "progress.json"), { ...snapshot, updatedAt: new Date().toISOString() });
    } catch {
      // progress is an observation
    }
    try {
      options.onProgress?.(snapshot);
      lastProgressJson = json;
    } catch {
      // A busy downstream checkpoint must not unwind the child monitor.
      // Without advancing the published cursor the next poll retries it.
    }
  };

  publish("running");
  while (exitCode === undefined) {
    await Promise.race([child.exited.catch(() => undefined), sleep(pollMs)]);
    progress = tail.poll();
    const seen = tail.bytesSeen() + fileSize(answersFile);
    const now = Date.now();
    // A reviewer can wait inside spawn_subagent while other reviewers continue using tools.
    if (options.isWaitingForOperator) {
      try { awaitingOperator = options.isWaitingForOperator(); }
      catch { /* A busy Desktop store retries on the next poll. The wall-clock budget stays in force. */ }
    } else awaitingOperator = false;
    if (awaitingOperator || seen !== lastSeen) {
      lastSeen = seen;
      lastGrowth = now;
    }
    publish("running");
    if (exitCode !== undefined) break;
    if (options.signal?.aborted === true) {
      stopped = true;
      await terminate();
      break;
    }
    if (now - lastGrowth >= stallMs) {
      stalled = true;
      await terminate();
      break;
    }
    if (budgetReason === undefined) {
      budgetReason = reachedBudget(now);
      if (budgetReason !== undefined) budgetHitAt = now;
    }
    if (budgetReason !== undefined && (progress.openCalls === 0 || now - budgetHitAt >= graceMs)) {
      await terminate();
      break;
    }
  }
  progress = tail.poll();
  // The child can close immediately after its last receipt or an admission
  // refusal, without waiting for the parent's next poll.
  budgetReason ??= reachedBudget(Date.now(), true);

  const found = currentPackage();
  const answers = readAutoAnswers(answersFile);
  const lastAnswer = answers[answers.length - 1];
  const stallMinutes = Math.round((stallMs / 60_000) * 1000) / 1000;

  let status: AutonomousStatus;
  let reason: string;
  if (found?.status === "closed") {
    status = "complete";
    reason = `package ${found.id} closed`;
  } else if (stopped || options.signal?.aborted) {
    status = "incomplete";
    reason = `stopped by the operator; last phase: ${progress.phase}${found === undefined ? "" : `; package ${found.id} kept at ${found.status}`}`;
  } else if (stalled) {
    status = "stalled";
    reason = `no event for ${stallMinutes} minutes; last phase: ${progress.phase}`;
  } else if (budgetReason !== undefined) {
    status = "budget";
    reason = budgetReason;
  } else if (progress.floorRefusals.length > 0) {
    status = "floor";
    const first = progress.floorRefusals[0]!;
    const refused = `a floor refused ${progress.floorRefusals.length} call(s) nobody could approve (first at ${first.phase})`;
    reason = progress.endedOnLoopGuard
      ? `the loop guard stopped a repeated call at ${progress.phase} after ${refused} and the package was not closed`
      : `${refused} and the package was not closed`;
  } else if (found === undefined) {
    status = "incomplete";
    reason = `the shell ended (exit ${exitCode ?? 1}) before a review package was opened`;
  } else {
    status = "incomplete";
    reason = `the shell ended (exit ${exitCode ?? 1}) with package ${found.id} at ${found.status}`;
  }

  const finishedAtMs = Date.now();
  const findings = found === undefined ? undefined : readJson<unknown>(path.join(found.dir, "findings.json"));
  const summary: AutonomousSummary = {
    schemaVersion: 1,
    profile: "review-autonomous",
    target: { kind: target.kind, ref: target.ref, repository: target.repository, number: target.number, head },
    status,
    exitCode: exitCodeFor(status),
    reason,
    phase: progress.phase,
    startedAt,
    finishedAt: new Date(finishedAtMs).toISOString(),
    durationSeconds: Math.round((finishedAtMs - startedAtMs) / 1000),
    attempts: state.attempts,
    rounds: state.rounds + progress.rounds,
    tokens: state.tokens + progress.tokens,
    ...usageSnapshot(),
    package: found === undefined ? null : { id: found.id, status: found.status, path: path.relative(cwd, found.dir) },
    findings: countFindings(findings),
    findingsKnown: knownFindingList(findings),
    floorRefusals: progress.floorRefusals.length,
    autoAnswers: {
      count: answers.length,
      ...(lastAnswer === undefined ? {} : { last: { question: lastAnswer.question, answer: lastAnswer.answer, basis: lastAnswer.basis } }),
    },
  };

  writeSummary(runDir, summary);
  // the arbiter's record belongs with the review it helped decide, whatever way the run ended
  if (found !== undefined) copyArbiterLogToPackage(arbiterLog, found.dir);
  writeJson(stateFile, {
    head,
    attempts: state.attempts,
    ...(options.fixedBase ? { fixedBase: options.fixedBase } : {}),
    packageId: found?.id ?? state.packageId,
    tokens: summary.tokens,
    ...(summary.usage ? { usage: summary.usage } : {}),
    rounds: summary.rounds,
  } satisfies RunState);
  publish(status, { exitCode: summary.exitCode, reason });
  return { exitCode: summary.exitCode, status, summary, runDir, reused: false };
}
