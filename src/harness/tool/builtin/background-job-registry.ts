// Session-scoped TASK supervisor (flow 173 T2/T3; flow 263 turned it into the
// supervisor for EVERY `shell_exec`, not just `background:true` ones). Sibling
// of `shell-exec-tool.ts`.
//
// Every shell command is a supervised task here. A task starts in one of two
// PHASES: `foreground` (the caller — `shell_exec` — is waiting on it via
// `waitForExit`) or `background` (nobody is waiting; the model polls it with
// `shell_job_output`). A foreground task that outlives its caller's bounded
// wait is `promote()`d to background rather than killed, which is what makes a
// slow command a backgrounded task instead of a dead one. Ids are
// `task-<n>-<pid>`; the internal field names stay `jobId` for compatibility
// with the existing tool surface.
// The default spawner (`realSpawner`) reuses `shell-exec-tool.ts`'s
// `resolveShellEnv`/`resolveSandboxedSpawn` — the SAME env-resolution +
// OS-sandbox posture the synchronous path applies, including its fail-closed
// refusal when the sandbox launcher is unavailable (flow 173 review findings
// F-001/F-014: this module previously spawned bare, bypassing the sandbox
// entirely and never applying saved API keys).
//
// Process-group ownership (see this flow's journal.md "T3 test spike"): the
// default spawner passes `detached: true` to `Bun.spawn`, making the direct
// child a fresh process-group LEADER (POSIX `setsid` semantics, PGID === PID).
// Every kill path here signals `-pid` (the negative PID convention for "the
// whole process GROUP"), never a bare PID — this is what reaches a grandchild
// a `sh -c 'cmd &'` backgrounds and forgets about, closing the exact
// process-ownership bug class hit live by opencode/Codex (see context.md).

import { randomUUID } from "node:crypto";
import { TranscriptRecorder, type ShellTranscript } from "./shell-transcript";
import type { InteractiveTool, InteractiveToolResult } from "./interactive-tools";
import { parseEnvDurationMs } from "../../../lib/env-duration";
import { resolveShellEnv, resolveShellSpawn } from "../../process/shell-spawn";

/** One background process, abstracted so tests can inject a fake (no real subprocess). */
export interface BackgroundProcessHandle {
  pid: number;
  onOutput(cb: (chunk: string, stream: "stdout" | "stderr") => void): void;
  /**
   * Fires once the process has exited AND the output it wrote before exiting
   * has been delivered through `onOutput` — the registry settles the task
   * here, so a read right after `waitForExit` must see the whole transcript.
   */
  onExit(cb: (info: { exitCode: number }) => void): void;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

/**
 * Starts a detached background process for `command` in `cwd`. May return
 * synchronously (existing test fakes) or a `Promise` (the real spawner, which
 * must `await resolveShellEnv()`/`resolveSandboxedSpawn()` first — see this
 * module's header comment) — `JobRegistry.start()` awaits either.
 */
export type BackgroundSpawner = (
  command: string,
  cwd: string,
  taskToken?: string,
) => BackgroundProcessHandle | Promise<BackgroundProcessHandle>;

/**
 * Why a task was killed. Distinguishes a deliberate model/operator kill from
 * the registry's own safety rails (`idle`, `output-cap`) and from session
 * teardown (`session-exit`) — a plain "killed" status cannot tell an operator
 * whether their command failed or the supervisor gave up on it.
 */
export type KillReason = "model" | "operator" | "idle" | "output-cap" | "session-exit" | "hold-timeout" | "over-cap";

/** Public, session-visible snapshot of a tracked task. */
export interface JobOwner { kind: "run" | "inspection" | "session"; identity: string }
export interface BackgroundJobInfo {
  owner?: JobOwner;
  /** Trusted local infrastructure task; never admissible as user check evidence or model task control. */
  visibility?: "private";
  jobId: string;
  pid: number;
  command: string;
  /**
   * `completed`/`failed` split what flow 173 reported as a single `exited`:
   * exit code 0 is `completed`, any non-zero code is `failed`. A task with a
   * kill requested reports `killed` regardless of the code it died with.
   */
  status: "running" | "completed" | "failed" | "killed";
  /** `foreground` while a caller awaits it; `background` once nobody does. */
  phase: "foreground" | "background";
  /** Short human label for the TUI task list (e.g. "watch CI"). */
  description?: string;
  /** Effective idle timeout for THIS task in ms; `0` disables the idle rail. */
  idleTimeoutMs: number;
  /** Set only when `status` is `killed`. */
  killReason?: KillReason;
  /**
   * The agent has seen this task's TERMINAL status (flow 265): a delivered
   * completion notification, a `shell_job_output` that returned it finished, or
   * a `shell_job_kill` that ended it. Polling a task that is still RUNNING does
   * not count — nothing about its outcome was reported.
   *
   * This is what keeps delivery exactly-once: `drainUndelivered` returns only
   * tasks that are terminal and unobserved, and marks them observed in the same
   * step.
   */
  observed: boolean;
  /**
   * First {@link TASK_OUTPUT_HEAD_BYTES} of the transcript, kept from the
   * START and never shrunk — what `shell_exec` builds the synchronous-shaped
   * result of a short command from (the ring buffer keeps the tail instead,
   * and is already drained/shrunk by the time the awaiting caller returns).
   * Absent until the task produces output.
   */
  outputHead?: string;
  startedAt: string;
  endedAt?: string;
  exitCode?: number;
}

/** Default hard cap on concurrently RUNNING background jobs per session. */
export const MAX_CONCURRENT_BACKGROUND_JOBS = 3;

/** Env override for {@link MAX_CONCURRENT_BACKGROUND_JOBS}. */
export const ENV_MAX_BACKGROUND_JOBS = "KERYX_MAX_BACKGROUND_JOBS";

/**
 * Resolve the concurrency cap. Unset / empty / non-numeric / non-positive all
 * fall back to the default — mirrors `resolveShellTimeoutMs`'s
 * fallback-on-malformed pattern (a malformed override must never silently
 * mean "unlimited").
 */
export function resolveMaxConcurrentBackgroundJobs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[ENV_MAX_BACKGROUND_JOBS];
  if (raw === undefined || raw.trim().length === 0) {
    return MAX_CONCURRENT_BACKGROUND_JOBS;
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n) || n <= 0) {
    return MAX_CONCURRENT_BACKGROUND_JOBS;
  }
  return n;
}

/** A foreground task promoted past this multiple of the cap is refused (see `promote`). */
const PROMOTE_CEILING_FACTOR = 2;

/** SIGTERM→SIGKILL grace period for a background job kill (mirrors the sync path's 2s). */
export const BACKGROUND_KILL_GRACE_MS = 2_000;

/**
 * Output ring cap per job, separate from the sync path's 20KB `MAX_OUTPUT_BYTES`
 * (plan.md Risks: "Output buffering memory growth" — a chatty long-running job
 * like a build watcher must not accumulate an unbounded buffer). 2MB is large
 * enough for realistic long-session output while staying a bounded, documented
 * ceiling; a job that exceeds it is auto-killed rather than silently truncated
 * forever, mirroring Claude Code's own (much larger) output-cap auto-kill rail.
 */
export const MAX_BACKGROUND_OUTPUT_BYTES = 2 * 1024 * 1024;

/** How long `start()` buffers output before returning, so the caller sees early output immediately. */
const DEFAULT_INITIAL_BUFFER_MS = 500;

/**
 * Hard cap on total tracked jobs (running + terminated) per registry (flow
 * 173 review finding F-009). `MAX_CONCURRENT_BACKGROUND_JOBS` only bounds
 * RUNNING jobs — a finished job used to stay in the `jobs` Map (and its up-to
 * -2MB `outputBuffer`) forever, an unbounded memory leak over a long session.
 * Once tracked jobs exceed this, the OLDEST TERMINATED entries are evicted
 * (insertion order; a running job is never evicted — see
 * `evictOldestTerminatedIfOverCap`).
 */
export const MAX_TRACKED_JOBS = 50;

/**
 * Once a job's final `exit` event has been delivered (and therefore
 * presumably already read via `shell_job_output`), its `outputBuffer` is
 * shrunk to this many trailing characters rather than staying at its full,
 * possibly multi-megabyte size forever (flow 173 F-009, paired with the
 * MAX_TRACKED_JOBS eviction above).
 */
export const TERMINATED_OUTPUT_TAIL_BYTES = 4_000;

/**
 * How much of a task's transcript is kept from the START, separately from the
 * ring buffer and never shrunk (flow 263).
 *
 * `shell_exec` returns the synchronous-shaped result for a command that exits
 * within its yield, and that result is capped FROM THE START (the model must
 * see a compiler's first errors, not the last lines of a 30 KB dump). The ring
 * buffer cannot serve it: `shrinkTerminatedOutput` keeps the TAIL, and it runs
 * inside `onExit`, before the caller that was awaiting the task can read
 * anything. So the head is snapshotted as output arrives.
 *
 * Sized a little above the tool's own 20 KB cap so `shell_exec` can still tell
 * a truncated transcript from one that merely fills the cap exactly.
 */
export const TASK_OUTPUT_HEAD_BYTES = 24_000;

/**
 * Lifecycle/output events the TUI bridge subscribes to.
 *
 * The `phase` event is what makes a task VISIBLE in the TUI task list: the
 * store lists a task only once it is running in the background, so a
 * foreground task the caller is still awaiting never flickers into the list.
 * It fires at most ONCE per task — either right after `start` for a
 * background-phase start, or at `promote()` for a foreground one.
 */
export type BackgroundJobEvent =
  | { type: "start"; jobId: string; pid: number; command: string; startedAt: string; description?: string }
  | { type: "phase"; jobId: string; phase: "background" }
  | { type: "output"; jobId: string; chunk: string; stream: "stdout" | "stderr" }
  | {
      type: "exit";
      jobId: string;
      status: "completed" | "failed" | "killed";
      killReason?: KillReason;
      exitCode?: number;
      endedAt: string;
    };

/** Options for a single {@link JobRegistry.start}. */
export interface StartTaskOptions {
  /** Trusted local scope, never decoded from tool/Hub input. */
  owner?: JobOwner;
  /** Trusted local constructor callback for fixed argv/stdin operations. Never deserialize from tool or remote input. */
  localSpawn?: BackgroundSpawner;
  /** Local infrastructure classification, never decoded from tool input. */
  visibility?: "private";
  /** Defaults to `"background"`, preserving flow-173 semantics for direct callers. */
  phase?: "foreground" | "background";
  description?: string;
  /**
   * Per-task idle timeout in ms, stored AS GIVEN (clamping is the caller's
   * job — `shell_exec` applies {@link clampTaskIdleTimeoutMs} so the model
   * cannot disable the rail, while an internal caller may legitimately pass
   * `0` to disable it). Falls back to the registry-wide `idleMs`.
   */
  idleTimeoutMs?: number;
}

/**
 * What `drainUndelivered` hands the agent loop for one finished task (flow 265).
 *
 * Self-contained on purpose: the notification is rendered from this record
 * alone, so the builder never has to reach back into the registry for a task
 * that may have been evicted by the time the message is written.
 */
export interface TaskCompletion {
  jobId: string;
  status: "completed" | "failed" | "killed";
  killReason?: KillReason;
  exitCode?: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  /** Retained output: the ring's tail, falling back to the head snapshot. */
  output: string;
}

/**
 * Private tasks (`visibility: "private"`, trusted local infrastructure such as a native checkpoint) are invisible
 * to `get`, `list`, `readOutput`, `readOutputSince` and `kill` unless the caller opts in. Only the code that
 * started one, or a host sweep that must account for it, passes `includePrivate`; model tools, `/tasks` and every
 * remote task command never do, so a private id behaves exactly like an unknown one.
 */
export interface JobAccess { includePrivate?: boolean }

export interface JobRegistry {
  start(
    command: string,
    opts?: StartTaskOptions,
  ): Promise<{ ok: true; jobId: string; pid: number; output: string } | { ok: false; error: string }>;
  get(jobId: string, access?: JobAccess): BackgroundJobInfo | undefined;
  list(access?: JobAccess): BackgroundJobInfo[];
  /** Opaque tokens for live shell tasks, for session review lifecycle only. */
  activeTaskTokens?(): string[];
  readOutput(jobId: string, access?: JobAccess): { ok: true; output: string } | { ok: false; error: string };
  /**
   * Read from an EXPLICIT, absolute cursor instead of the registry's own
   * (flow 266, AC1). Two calls with the same `since` return the same bytes,
   * because nothing here advances shared state — which is what makes this the
   * one read a side worker may be given.
   *
   * `nextCursor` is where the caller should continue. `missed` is how many bytes
   * were dropped before `since` could be honoured (the ring truncated past it):
   * silently returning the oldest retained bytes instead would look like output
   * the caller had not seen yet.
   *
   * Never marks the task observed — the CALLER decides that, because only it
   * knows whether it is the main session or a side worker (D-16).
   */
  readOutputSince(
    jobId: string,
    since: number,
    access?: JobAccess,
  ):
    | { ok: true; output: string; nextCursor: number; missed: number; status: BackgroundJobInfo["status"] }
    | { ok: false; error: string };
  /**
   * Record that the agent has been told this task's outcome (flow 265's
   * `observed` flag), so flow 265's drain will not announce it a second time.
   * Separate from any read: a side worker reads without ever calling this.
   */
  markObserved(jobId: string): void;
  /**
   * Flow 393 AC11: the whole transcript of a task that is still in its FOREGROUND phase, with its
   * stdout and stderr tallied apart, handed over once and then released. `shell_exec` takes it when
   * the command exited inside its yield so an output over the inline cap can be saved instead of
   * cut. `undefined` for a task that was promoted or started in the background (it is not kept
   * for those: the ring buffer is their bound) and after the first take. Optional so a test
   * double need not implement it; `shell_exec` then falls back to the head snapshot.
   */
  takeTranscript?(jobId: string): ShellTranscript | undefined;
  /**
   * Wait up to `ms` for a task to finish. Never kills on timeout — the caller
   * decides what to do (`shell_exec` promotes the task to background).
   * `"unknown"` means this registry never tracked that id.
   */
  waitForExit(jobId: string, ms: number): Promise<"exited" | "timeout" | "unknown">;
  /**
   * Move a still-running foreground task to the background. Never kills. A full
   * concurrency cap does not refuse it — a task that is already running cannot
   * be un-started, so the cap is reported via `overCap` (naming the other running
   * background commands) — but past twice the cap the promotion IS refused
   * (`ok: false`), and the caller is expected to end the task.
   */
  promote(jobId: string): { ok: true; overCap?: string } | { ok: false; error: string };
  kill(jobId: string, reason?: KillReason, access?: JobAccess): Promise<{ ok: true } | { ok: false; error: string }>;
  sweepAll(): Promise<void>;
  /**
   * Every task that is terminal, was handed back as a handle (`background`
   * phase) and has not been observed — marked observed IN THE SAME synchronous
   * step, so a concurrent or replayed drain returns nothing twice (N5).
   *
   * A foreground task that exited inside its caller's yield is never returned:
   * that caller already got the result, so a notification would be a second
   * copy of something the agent read.
   */
  drainUndelivered(): TaskCompletion[];
  /**
   * Fires once per task reaching a terminal status, so an idle shell can wake
   * without polling. Returns an unsubscribe. This is the wake signal only —
   * WHAT gets delivered is decided by `drainUndelivered`, which is what keeps
   * "woken" and "delivered" from drifting apart.
   */
  onCompletion(listener: (jobId: string) => void): () => void;
}

/** Env override for the per-task idle timeout. */
export const ENV_SHELL_IDLE_MS = "KERYX_SHELL_IDLE_MS";

/**
 * Deprecated predecessor of {@link ENV_SHELL_IDLE_MS}: flow 263 replaced
 * `shell_exec`'s hard deadline with an idle timeout, so an operator who had
 * already tuned the old knob keeps their setting.
 *
 * Spelled out rather than imported from `shell-exec-tool.ts`: that module
 * imports THIS one (it is the registry's consumer), so importing the constant
 * back would close an import cycle.
 */
const ENV_SHELL_TIMEOUT_MS_FALLBACK = "KERYX_SHELL_TIMEOUT_MS";

/**
 * Default idle timeout: a task silent for two minutes is presumed stuck.
 * Unlike flow 173's total-runtime deadline, this measures time since the LAST
 * OUTPUT, so a long-but-chatty build is never killed for being slow.
 */
export const DEFAULT_SHELL_IDLE_MS = 120_000;

/** Lower bound for a model-supplied per-task idle timeout. */
export const MIN_TASK_IDLE_TIMEOUT_MS = 1_000;

/** Upper bound (30 min) for a model-supplied per-task idle timeout. */
export const MAX_TASK_IDLE_TIMEOUT_MS = 1_800_000;

/**
 * Largest delay a JS timer honours (2^31 - 1 ms, ~24.8 days). `setTimeout` treats
 * anything above it as 1 ms, so an env value past it would fire at once and kill
 * every command. Env millisecond values are CLAMPED to it — a very large value
 * means "as long as a timer can wait", never "immediately".
 */
/**
 * Tail of `promote()`'s over-cap refusal: true for a caller that leaves the job
 * running (the job stays foreground). A caller that ends the job itself
 * (`shell_exec`) strips exactly this tail rather than append a contradicting
 * sentence.
 */
export const PROMOTE_REFUSED_FOREGROUND_NOTE =
  "; it is still running in the foreground — wait for one of those to finish or kill it with shell_job_kill first";

export const MAX_TIMER_DELAY_MS = 2_147_483_647;

function parseEnvMs(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const n = parseEnvDurationMs(raw);
  // Malformed/negative is NOT "disabled" — the caller falls back to the
  // default, mirroring `resolveShellTimeoutMs`. An explicit `0` disables.
  if (n === undefined) return Number.NaN;
  return Math.min(n, MAX_TIMER_DELAY_MS);
}

/** {@link parseEnvMs} with a fallback for unset / malformed values; shared by the shell timeout and yield knobs. */
export function resolveEnvMs(raw: string | undefined, fallback: number): number {
  const n = parseEnvMs(raw);
  return n === undefined || Number.isNaN(n) ? fallback : n;
}

/**
 * Resolve the registry-wide idle timeout. Unset/empty {@link ENV_SHELL_IDLE_MS}
 * falls back to the deprecated `KERYX_SHELL_TIMEOUT_MS` under the same
 * fail-safe rules, then to {@link DEFAULT_SHELL_IDLE_MS}. A MALFORMED
 * `KERYX_SHELL_IDLE_MS` goes straight to the default — it does not fall
 * through to the deprecated variable, so a typo in the current knob can never
 * be silently answered by a stale one.
 */
export function resolveShellIdleMs(env: Record<string, string | undefined> = process.env): number {
  const idle = parseEnvMs(env[ENV_SHELL_IDLE_MS]);
  if (idle !== undefined) {
    return Number.isNaN(idle) ? DEFAULT_SHELL_IDLE_MS : idle;
  }
  const legacy = parseEnvMs(env[ENV_SHELL_TIMEOUT_MS_FALLBACK]);
  if (legacy !== undefined) {
    return Number.isNaN(legacy) ? DEFAULT_SHELL_IDLE_MS : legacy;
  }
  return DEFAULT_SHELL_IDLE_MS;
}

/**
 * Clamp a model-supplied per-task idle timeout into
 * [{@link MIN_TASK_IDLE_TIMEOUT_MS}, {@link MAX_TASK_IDLE_TIMEOUT_MS}].
 * Note the floor: the model cannot pass `0` to disable the idle rail on its
 * own task, only shorten or lengthen it within bounds.
 */
export function clampTaskIdleTimeoutMs(ms: number): number {
  if (!Number.isFinite(ms)) return MIN_TASK_IDLE_TIMEOUT_MS;
  return Math.min(MAX_TASK_IDLE_TIMEOUT_MS, Math.max(MIN_TASK_IDLE_TIMEOUT_MS, Math.trunc(ms)));
}

interface InternalJob {
  taskToken: string;
  info: BackgroundJobInfo;
  handle: BackgroundProcessHandle;
  outputBuffer: string;
  readCursor: number;
  /**
   * Bytes ever dropped from the FRONT of `outputBuffer`, by the ring's over-cap
   * truncation and by the shrink on exit (flow 266).
   *
   * `readCursor` is an index into the CURRENT buffer and is rebased whenever
   * bytes are dropped, so it cannot be handed out: a caller holding one across a
   * truncation would silently read the wrong slice. This counter turns it into
   * an absolute stream position — `dropped + index` — which is what
   * `readOutputSince` gives a caller with an explicit cursor, and what makes a
   * second reader safe.
   */
  droppedBytes: number;
  exited: boolean;
  /**
   * Flow 393 AC11: the whole transcript while the task is a foreground one. Dropped when the task
   * is promoted (a background task is bounded by the ring instead) and by `takeTranscript`.
   */
  recorder: TranscriptRecorder | undefined;
  /**
   * First {@link TASK_OUTPUT_HEAD_BYTES} of the transcript, mirrored into
   * `info.outputHead`. Append-only: never rebased by the ring's truncation and
   * never shrunk on exit, because it is what the synchronous-shaped result of
   * a short command is built from.
   */
  outputHead: string;
  /**
   * Set the moment a kill is requested for this task (flow 173 F-007). The
   * real `onExit` handler consults this to report status `"killed"` whenever
   * it is set, regardless of which signal (SIGTERM/SIGKILL) actually ended the
   * process and regardless of the exit CODE — the common case (SIGTERM alone
   * succeeds) previously fell through to a natural-exit status,
   * indistinguishable from a command that finished on its own.
   */
  killRequested: boolean;
  /**
   * Why the kill was requested, recorded at REQUEST time and applied to
   * `info.killReason` once the process actually dies — the reason is known by
   * the caller that asked, not by `onExit`, which only sees an exit code.
   */
  pendingKillReason?: KillReason;
  /**
   * At most one `phase` event is ever emitted per task (the TUI store uses it
   * as the "now list this task" signal, so a repeat would duplicate a row).
   */
  phaseEmitted: boolean;
  /**
   * Armed on start, reset on every output chunk, cleared on exit. Explicitly
   * `| undefined`: `clearIdleTimer` assigns `undefined` to disarm, which
   * `exactOptionalPropertyTypes` forbids for a bare optional property.
   */
  idleTimer?: ReturnType<typeof setTimeout> | undefined;
  resolveExited: () => void;
  exitedPromise: Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * The real default spawner: a detached `sh -c <command>` subprocess, spawned
 * through the SAME `resolveShellEnv`/`resolveSandboxedSpawn` pipeline
 * `shell-exec-tool.ts`'s synchronous path uses (flow 173 F-001/F-014) — same
 * saved-API-key env, same OS-sandbox posture, same fail-closed refusal when a
 * requested sandbox launcher is unavailable (thrown here as an `Error`;
 * `JobRegistry.start()` catches it and turns it into a normal `{ok:false}`
 * tool result, never an unhandled rejection).
 *
 * `detached: true` makes the (possibly sandbox-wrapped) direct child its own
 * process-group leader (see this module's header comment) — required for
 * {@link JobRegistry.kill}/`sweepAll` to be able to reach a grandchild the
 * direct child backgrounded and forgot about.
 */
function realSpawner(childEnv?: ChildEnv): BackgroundSpawner {
  return async (command, cwd, taskToken) => {
    const baseEnv = await resolveShellEnv();
    // Read at each spawn: what a supervisor binds to its children can change while it lives (the session's model).
    const bound = typeof childEnv === "function" ? childEnv() : childEnv;
    const resolved = await resolveShellSpawn(cwd, command, { ...baseEnv, ...bound, ...(taskToken ? { KERYX_REVIEW_TASK_TOKEN: taskToken } : {}) });
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }
    const { spawnArgs, env, netClose } = resolved.plan;

    const proc = Bun.spawn(spawnArgs, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env,
      detached: true,
    });

    let netClosed = false;
    const closeNetOnce = async (): Promise<void> => {
      if (netClosed) return;
      netClosed = true;
      await netClose();
    };

    return superviseSpawnedProcess(proc, {
      kill: (signal) => {
        try {
          // Negative PID: signal the whole process GROUP, not just this PID.
          process.kill(-proc.pid, signal);
        } catch {
          // already gone
        }
      },
      afterExit: closeNetOnce,
    });
  };
}

/**
 * How long the exit report waits for stdout/stderr to reach end-of-stream
 * after the process itself has exited.
 *
 * Process exit and pipe EOF are separate events with no ordering between them:
 * `proc.exited` can settle while the last chunk the process wrote is still
 * sitting in the pipe, unread (seen on Linux CI as `echo FINISHED` reporting
 * `completed` with an empty transcript). So the exit is held until both pumps
 * have drained. The wait has to be bounded, because a grandchild the command
 * backgrounded (`sh -c 'server &'`) inherits the write end and can keep the
 * pipe open indefinitely. The shell's own exit still settles the task; what
 * that grandchild writes later is appended as ordinary output.
 */
export const EXIT_OUTPUT_DRAIN_MS = 2_000;

/** The slice of a spawned subprocess {@link superviseSpawnedProcess} needs. */
export interface SpawnedProcessLike {
  pid: number;
  stdout?: ReadableStream<Uint8Array> | undefined;
  stderr?: ReadableStream<Uint8Array> | undefined;
  exited: Promise<number>;
}

/**
 * Turn a spawned subprocess into a {@link BackgroundProcessHandle} whose
 * `onExit` fires only AFTER every byte the process wrote has gone through
 * `onOutput` (or {@link EXIT_OUTPUT_DRAIN_MS} has passed — see there). A caller
 * that awaits the exit, as `waitForExit` does, can then read the complete
 * transcript immediately.
 *
 * Exported so the ordering can be tested against a stream that delivers its
 * last chunk after `exited` settles, which a real subprocess only does on a
 * loaded machine.
 */
export function superviseSpawnedProcess(
  proc: SpawnedProcessLike,
  opts: {
    kill: (signal: "SIGTERM" | "SIGKILL") => void;
    afterExit?: () => Promise<void>;
    drainMs?: number;
  },
): BackgroundProcessHandle {
  const drainMs = opts.drainMs ?? EXIT_OUTPUT_DRAIN_MS;
  let dataCb: ((chunk: string, stream: "stdout" | "stderr") => void) | undefined;
  let exitCb: ((info: { exitCode: number }) => void) | undefined;
  // The pumps start here, before the registry has had a chance to subscribe
  // (it does so after `await spawn()`), so anything that arrives first is held
  // and replayed on subscription instead of being dropped.
  const pendingChunks: { chunk: string; stream: "stdout" | "stderr" }[] = [];
  let pendingExit: { exitCode: number } | undefined;
  const emitData = (chunk: string, stream: "stdout" | "stderr"): void => {
    if (dataCb === undefined) pendingChunks.push({ chunk, stream });
    else dataCb(chunk, stream);
  };

  // F-017: one decoder PER STREAM. A single shared decoder across both
  // stdout/stderr pump loops retains streaming multi-byte state per call —
  // interleaved stdout/stderr chunks can then corrupt multi-byte UTF-8
  // (mirrors `shell-exec-tool.ts`'s own `readInto`, which already gets this
  // right with one decoder per `readInto` call).
  const outDecoder = new TextDecoder();
  const errDecoder = new TextDecoder();

  const pump = async (
    stream: ReadableStream<Uint8Array> | undefined,
    kind: "stdout" | "stderr",
    decoder: TextDecoder,
  ): Promise<void> => {
    if (stream === undefined) return;
    const reader = stream.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value !== undefined) emitData(decoder.decode(chunk.value, { stream: true }), kind);
      }
    } catch {
      // pipe torn down by a kill — nothing further to read
    } finally {
      reader.releaseLock();
    }
  };
  const drained = Promise.all([
    pump(proc.stdout, "stdout", outDecoder),
    pump(proc.stderr, "stderr", errDecoder),
  ]);
  void proc.exited.then(async (exitCode) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      drained,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, drainMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (exitCb === undefined) pendingExit = { exitCode };
    else exitCb({ exitCode });
    await opts.afterExit?.();
  });

  return {
    pid: proc.pid,
    onOutput: (cb) => {
      dataCb = cb;
      for (const { chunk, stream } of pendingChunks.splice(0)) cb(chunk, stream);
    },
    onExit: (cb) => {
      exitCb = cb;
      if (pendingExit !== undefined) cb(pendingExit);
    },
    kill: opts.kill,
  };
}

/** Environment a supervisor binds to its child processes: fixed, or read anew at each spawn. */
export type ChildEnv = Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>);

export function createJobRegistry(options?: {
  cwd?: string;
  /** Trusted context bound to this supervisor, passed only to its child processes. */
  childEnv?: ChildEnv;
  maxConcurrent?: number;
  spawn?: BackgroundSpawner;
  owner?: () => JobOwner | undefined;
  killGraceMs?: number;
  initialBufferMs?: number;
  onEvent?: (event: BackgroundJobEvent) => void;
  /** Override for {@link MAX_TRACKED_JOBS} (tests only; production uses the default). */
  maxTrackedJobs?: number;
  /** Registry-wide default idle timeout; `0` disables the idle rail. */
  idleMs?: number;
}): JobRegistry {
  const cwd = options?.cwd ?? process.cwd();
  const maxConcurrent = options?.maxConcurrent ?? resolveMaxConcurrentBackgroundJobs();
  const spawn = options?.spawn ?? realSpawner(options?.childEnv);
  const killGraceMs = options?.killGraceMs ?? BACKGROUND_KILL_GRACE_MS;
  const initialBufferMs = options?.initialBufferMs ?? DEFAULT_INITIAL_BUFFER_MS;
  const onEvent = options?.onEvent;
  const maxTrackedJobs = options?.maxTrackedJobs ?? MAX_TRACKED_JOBS;
  const idleMs = options?.idleMs ?? resolveShellIdleMs();

  /**
   * Flow 265: wake subscribers. Separate from `onEvent` (the TUI store feed) on
   * purpose — `onEvent` is a firehose of start/phase/output/exit, while this
   * fires exactly once per task reaching a terminal status, which is the only
   * thing a shell needs in order to decide whether to start a turn.
   */
  const completionListeners = new Set<(jobId: string) => void>();

  let nextId = 0;
  const jobs = new Map<string, InternalJob>();

  function runningJobs(): InternalJob[] {
    return [...jobs.values()].filter((j) => j.info.status === "running");
  }

  /**
   * The concurrency cap counts BACKGROUND-phase running tasks only. A
   * foreground task has a caller blocked on it, so it is bounded by that
   * caller's own wait — counting it would let a couple of ordinary
   * `shell_exec` calls refuse every long-running server the model tries to
   * start.
   */
  function backgroundRunningJobs(): InternalJob[] {
    return runningJobs().filter((j) => j.info.phase === "background");
  }

  function clearIdleTimer(job: InternalJob): void {
    if (job.idleTimer === undefined) return;
    clearTimeout(job.idleTimer);
    job.idleTimer = undefined;
  }

  /**
   * (Re)arm the per-task idle rail. Called on start and after every output
   * chunk, so the timeout measures SILENCE, not total runtime.
   */
  function armIdleTimer(job: InternalJob): void {
    clearIdleTimer(job);
    if (job.info.status !== "running") return;
    const timeout = job.info.idleTimeoutMs;
    if (timeout <= 0) return; // explicitly disabled
    const timer = setTimeout(() => {
      void requestKill(job, "idle");
    }, timeout);
    // A pending idle timer must never hold the process open on its own (a
    // default 120 s timer would otherwise keep a finished CLI run or test
    // worker alive). `unref` is Node/Bun-only and absent on an injected fake.
    (timer as { unref?: () => void }).unref?.();
    job.idleTimer = timer;
  }

  /** A private task is reachable only through an explicit {@link JobAccess} opt-in; otherwise it reads as unknown. */
  function reachable(job: InternalJob | undefined, access: JobAccess | undefined): InternalJob | undefined {
    return job !== undefined && (job.info.visibility !== "private" || access?.includePrivate === true) ? job : undefined;
  }

  /**
   * F-009: evict the OLDEST terminated (non-running) entries once total
   * tracked jobs exceed `maxTrackedJobs` — insertion order (`Map` preserves
   * it), never a running job. Called after adding a new job, so a session
   * that starts many short-lived jobs over time does not accumulate an
   * unbounded `jobs` Map.
   */
  function evictOldestTerminatedIfOverCap(): void {
    if (jobs.size <= maxTrackedJobs) return;
    for (const [id, job] of jobs) {
      if (jobs.size <= maxTrackedJobs) break;
      if (job.info.status === "running") continue;
      jobs.delete(id);
    }
  }

  /**
   * F-009: once a job's final `exit` event has been delivered, shrink its
   * `outputBuffer` to a small tail rather than letting a long, chatty job's
   * buffer (up to {@link MAX_BACKGROUND_OUTPUT_BYTES}) linger forever. Rebases
   * `readCursor` by the same amount dropped (mirrors the F-005 fix in
   * `appendOutput` below) so a caller that has not yet read everything still
   * sees a consistent, non-negative cursor rather than skipped/blanked output.
   */
  function shrinkTerminatedOutput(job: InternalJob): void {
    if (job.outputBuffer.length <= TERMINATED_OUTPUT_TAIL_BYTES) return;
    const dropped = job.outputBuffer.length - TERMINATED_OUTPUT_TAIL_BYTES;
    job.outputBuffer = job.outputBuffer.slice(dropped);
    job.readCursor = Math.max(0, job.readCursor - dropped);
    job.droppedBytes += dropped;
  }

  function appendOutput(job: InternalJob, chunk: string, stream: "stdout" | "stderr"): void {
    job.outputBuffer += chunk;
    job.recorder?.push(chunk, stream);
    if (job.outputHead.length < TASK_OUTPUT_HEAD_BYTES) {
      job.outputHead = (job.outputHead + chunk).slice(0, TASK_OUTPUT_HEAD_BYTES);
      job.info.outputHead = job.outputHead;
    }
    armIdleTimer(job); // any output proves the task is alive
    onEvent?.({ type: "output", jobId: job.info.jobId, chunk, stream });
    if (job.outputBuffer.length > MAX_BACKGROUND_OUTPUT_BYTES) {
      // Auto-kill rail (see MAX_BACKGROUND_OUTPUT_BYTES doc comment): an
      // unbounded buffer is a real memory-growth risk for a long-lived,
      // chatty job. Truncate what we keep and terminate the job; the caller
      // still gets everything up to the cap via readOutput.
      //
      // F-005: re-base `readCursor` by exactly what was dropped, not just the
      // buffer itself — otherwise a cursor that pointed past the new (shorter)
      // buffer silently skips or blanks output on the very next readOutput
      // call, right when a job is being force-killed.
      const dropped = job.outputBuffer.length - MAX_BACKGROUND_OUTPUT_BYTES;
      job.outputBuffer = job.outputBuffer.slice(dropped);
      job.readCursor = Math.max(0, job.readCursor - dropped);
      job.droppedBytes += dropped;

      // F-013: only issue ONE auto-kill per job. The status doesn't flip off
      // "running" until the kill actually lands, so without this guard every
      // subsequent over-cap chunk arriving during the SIGTERM grace window
      // would re-enter this branch and re-fire terminateJob. Shares the same
      // `killRequested` flag F-007 uses to disambiguate a killed job from a
      // naturally-exited one.
      void requestKill(job, "output-cap");
    }
  }

  /**
   * Single entry point for every kill path (model, operator, idle rail,
   * output-cap rail, session sweep). Idempotent: the FIRST reason wins and a
   * repeat request simply awaits the in-flight termination, which is what
   * keeps `exit` to exactly one event per task (F-013).
   */
  function requestKill(job: InternalJob, reason: KillReason): Promise<void> {
    if (job.info.status !== "running") return Promise.resolve();
    if (job.killRequested) return job.exitedPromise;
    job.killRequested = true;
    job.pendingKillReason = reason;
    return terminateJob(job, killGraceMs);
  }

  async function terminateJob(job: InternalJob, graceMs: number): Promise<void> {
    if (job.info.status !== "running") return;
    clearIdleTimer(job); // the task is on its way out; the rail must not fire too
    // F-007: mark BEFORE signaling — the real `onExit` handler consults this
    // to report "killed" (not "exited") whenever it is set, regardless of
    // which signal actually ended the process. This also doubles as the
    // F-013 re-entrancy guard in `appendOutput` above (both callers may set
    // it; `terminateJob` itself is idempotent via the `status !== "running"`
    // guard at the top of this function).
    job.killRequested = true;
    job.handle.kill("SIGTERM");
    const exited = await Promise.race([job.exitedPromise.then(() => true), sleep(graceMs).then(() => false)]);
    if (!exited && job.info.status === "running") {
      job.handle.kill("SIGKILL");
      // Status + the `exit` event are reported EXCLUSIVELY by the real
      // `onExit` handler once the process actually dies (see `start()`
      // below) — no speculative status write or duplicate `exit` event here
      // (F-007: the old code force-set status/emitted `exit` itself in this
      // branch, which could double-emit alongside the real `onExit` firing
      // moments later).
    }
  }

  return {
    async start(command, opts) {
      const phase = opts?.phase ?? "background";

      // The cap applies to background starts only, and counts only
      // background-phase running tasks (see `backgroundRunningJobs`).
      if (phase === "background") {
        const running = backgroundRunningJobs();
        if (running.length >= maxConcurrent) {
          const names = running.map((j) => j.info.command).join(", ");
          return {
            ok: false,
            error: `background task limit reached (${maxConcurrent} running: ${names}); wait for one to finish or kill it with shell_job_kill first`,
          };
        }
      }

      const owner = opts?.owner ?? options?.owner?.();
      let handle: BackgroundProcessHandle;
      const taskToken = randomUUID();
      try {
        handle = await (opts?.localSpawn ?? spawn)(command, cwd, taskToken);
      } catch (cause) {
        return {
          ok: false,
          error: `command failed to start: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
      }

      const jobId = `task-${++nextId}-${handle.pid}`;
      let resolveExited!: () => void;
      const exitedPromise = new Promise<void>((resolve) => {
        resolveExited = resolve;
      });
      const job: InternalJob = {
        taskToken,
        info: {
          jobId,
          pid: handle.pid,
          command,
          ...(opts?.visibility === undefined ? {} : { visibility: opts.visibility }),
          ...(owner === undefined ? {} : { owner: { ...owner } }),
          status: "running",
          phase,
          // Stored AS GIVEN — clamping belongs to the caller (see
          // StartTaskOptions.idleTimeoutMs).
          idleTimeoutMs: opts?.idleTimeoutMs ?? idleMs,
          observed: false,
          startedAt: nowIso(),
        },
        handle,
        outputBuffer: "",
        recorder: phase === "foreground" ? new TranscriptRecorder() : undefined,
        outputHead: "",
        readCursor: 0,
        droppedBytes: 0,
        exited: false,
        killRequested: false,
        phaseEmitted: false,
        resolveExited,
        exitedPromise,
      };
      if (opts?.description !== undefined) job.info.description = opts.description;
      jobs.set(jobId, job);
      evictOldestTerminatedIfOverCap();
      onEvent?.({
        type: "start",
        jobId,
        pid: handle.pid,
        command,
        startedAt: job.info.startedAt,
        ...(opts?.description !== undefined ? { description: opts.description } : {}),
      });
      // A background-phase start is already "in the background" — emit its one
      // phase event now so the TUI lists it. A foreground start emits none
      // until (and unless) it is promoted.
      if (phase === "background") {
        job.phaseEmitted = true;
        onEvent?.({ type: "phase", jobId, phase: "background" });
      }

      handle.onOutput((chunk, stream) => appendOutput(job, chunk, stream));
      handle.onExit((info) => {
        if (job.exited) return;
        job.exited = true;
        clearIdleTimer(job);
        // F-007: a task with a kill requested reports "killed" whenever
        // killRequested is set, regardless of which signal actually ended the
        // process (SIGTERM alone succeeding is the COMMON case) and
        // regardless of the code it died with. Otherwise the exit CODE splits
        // a natural exit into completed (0) vs failed (non-zero).
        const terminal: "completed" | "failed" | "killed" = job.killRequested
          ? "killed"
          : info.exitCode === 0
            ? "completed"
            : "failed";
        job.info.status = terminal;
        if (job.killRequested) {
          job.info.killReason = job.pendingKillReason ?? "model";
        }
        job.info.exitCode = info.exitCode;
        job.info.endedAt = nowIso();
        job.resolveExited();
        onEvent?.({
          type: "exit",
          jobId,
          status: terminal,
          ...(job.info.killReason !== undefined ? { killReason: job.info.killReason } : {}),
          exitCode: info.exitCode,
          endedAt: job.info.endedAt,
        });
        // F-009: shrink the buffer only AFTER the final exit event has been
        // delivered — a caller polling shell_job_output has by now seen (or
        // had the chance to see) everything up to this point.
        shrinkTerminatedOutput(job);
        // Flow 265: the wake signal, fired after the exit event and the shrink
        // so a listener that immediately drains sees the final record. The
        // `job.exited` guard at the top of this handler is what keeps a repeat
        // exit from the process from producing a second notification.
        for (const listener of completionListeners) {
          try {
            listener(jobId);
          } catch {
            // A subscriber that throws must not break the output pump or the
            // other subscribers — same rule the TUI bridge already follows.
          }
        }
      });

      armIdleTimer(job);

      // Only a background start buffers early output: a foreground caller is
      // about to await the task itself, so delaying its return would add the
      // buffer window to EVERY ordinary shell_exec.
      if (phase === "background" && initialBufferMs > 0) {
        await sleep(initialBufferMs);
      }
      const output = job.outputBuffer.slice(job.readCursor);
      job.readCursor = job.outputBuffer.length;
      return { ok: true, jobId, pid: handle.pid, output };
    },

    activeTaskTokens() { return runningJobs().map(job => job.taskToken); },

    get(jobId, access) {
      return reachable(jobs.get(jobId), access)?.info;
    },

    list(access) {
      return [...jobs.values()].filter((j) => reachable(j, access) !== undefined).map((j) => j.info);
    },

    readOutput(jobId, access) {
      const job = reachable(jobs.get(jobId), access);
      if (job === undefined) {
        return { ok: false, error: `unknown job_id: ${jobId}` };
      }
      const output = job.outputBuffer.slice(job.readCursor);
      job.readCursor = job.outputBuffer.length;
      // Flow 265: reading a task that has ALREADY finished is the delivery —
      // the agent asked and was told. Reading one that is still running is
      // not: nothing about its outcome was reported, so it must still produce
      // a notification when it ends.
      if (job.info.status !== "running") {
        job.info.observed = true;
      }
      return { ok: true, output };
    },

    readOutputSince(jobId, since, access) {
      const job = reachable(jobs.get(jobId), access);
      if (job === undefined) {
        return { ok: false, error: `unknown job_id: ${jobId}` };
      }
      // `since` is an ABSOLUTE stream position; the buffer only holds what has
      // not been dropped, so map it through `droppedBytes` and say plainly when
      // part of the range is gone for good.
      const requested = Number.isFinite(since) && since > 0 ? Math.trunc(since) : 0;
      const missed = Math.max(0, job.droppedBytes - requested);
      const index = Math.min(job.outputBuffer.length, Math.max(0, requested - job.droppedBytes));
      return {
        ok: true,
        output: job.outputBuffer.slice(index),
        nextCursor: job.droppedBytes + job.outputBuffer.length,
        missed,
        status: job.info.status,
      };
    },

    markObserved(jobId) {
      const job = jobs.get(jobId);
      if (job !== undefined) job.info.observed = true;
    },

    takeTranscript(jobId) {
      const job = jobs.get(jobId);
      const recorder = job?.recorder;
      if (job === undefined || recorder === undefined) return undefined;
      job.recorder = undefined;
      return recorder.snapshot();
    },

    async waitForExit(jobId, ms) {
      const job = jobs.get(jobId);
      if (job === undefined) return "unknown";
      // An already-finished task resolves at once — a caller must never wait
      // out the full window for a task that is already gone.
      if (job.exited || job.info.status !== "running") return "exited";

      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        job.exitedPromise.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), ms);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      // A timeout NEVER kills: the caller decides (shell_exec promotes).
      return timedOut ? "timeout" : "exited";
    },

    promote(jobId) {
      const job = jobs.get(jobId);
      if (job === undefined) {
        return { ok: false, error: `unknown job_id: ${jobId}` };
      }
      // Hard ceiling: past `PROMOTE_CEILING_FACTOR * maxConcurrent` other running
      // background tasks the promotion is refused (the task stays foreground and
      // keeps running; the caller decides whether to end it), so slow foreground commands cannot grow the running
      // set without bound.
      const running = backgroundRunningJobs().filter((j) => j.info.jobId !== jobId);
      if (job.info.status === "running" && running.length >= PROMOTE_CEILING_FACTOR * maxConcurrent) {
        const names = running.map((j) => j.info.command).join(", ");
        return {
          ok: false,
          error: `background task limit reached (${running.length} running: ${names}); refused to make this command another background task${PROMOTE_REFUSED_FOREGROUND_NOTE}`,
        };
      }
      job.info.phase = "background";
      job.recorder = undefined;
      if (!job.phaseEmitted) {
        job.phaseEmitted = true;
        onEvent?.({ type: "phase", jobId, phase: "background" });
      }
      // A running task cannot be un-started, so a promote just over the cap is
      // REPORTED, not refused. Foreground starts are not counted, so this is the
      // one path by which running background tasks can exceed `maxConcurrent`;
      // it is bounded by the hard ceiling above, past which the promotion is
      // refused and the caller ends the task.
      const others = backgroundRunningJobs().filter((j) => j.info.jobId !== jobId);
      if (job.info.status === "running" && others.length >= maxConcurrent) {
        return { ok: true, overCap: others.map((j) => j.info.command).join(", ") };
      }
      return { ok: true };
    },

    async kill(jobId, reason = "model", access) {
      const job = reachable(jobs.get(jobId), access);
      if (job === undefined) {
        return { ok: false, error: `unknown job_id: ${jobId}` };
      }
      if (job.info.status !== "running") {
        return { ok: false, error: `job ${jobId} is not running (status: ${job.info.status})` };
      }
      await requestKill(job, reason);
      // Flow 265: whoever asked for this kill has their answer — the model
      // through `shell_job_kill`, the operator through the inspector — so the
      // outcome needs no second delivery. The rails (`idle`, `output-cap`) and
      // the session sweep go through `requestKill` directly and are NOT marked
      // here: nobody asked for those, so they still notify.
      job.info.observed = true;
      return { ok: true };
    },

    async sweepAll() {
      // Foreground tasks are swept too: at session exit nobody is left to
      // await them, so an unswept one would outlive the session.
      await Promise.all(runningJobs().map((job) => requestKill(job, "session-exit")));
    },

    drainUndelivered() {
      const drained: TaskCompletion[] = [];
      for (const job of jobs.values()) {
        const info = job.info;
        if (info.status === "running" || info.observed) continue;
        // A foreground task that exited inside its caller's yield was already
        // reported to the agent as that call's result; only a task handed back
        // as a handle can still be waiting to be told about.
        if (info.phase !== "background") continue;
        const endedAt = info.endedAt ?? nowIso();
        const durationMs = Math.max(0, Date.parse(endedAt) - Date.parse(info.startedAt));
        // Marked in the SAME synchronous pass as the read: nothing awaits
        // between the filter and the write, so a concurrent drain cannot see
        // this task unobserved and return it twice (N5).
        info.observed = true;
        drained.push({
          jobId: info.jobId,
          status: info.status,
          ...(info.killReason !== undefined ? { killReason: info.killReason } : {}),
          ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}),
          startedAt: info.startedAt,
          endedAt,
          durationMs,
          // The ring holds the tail (shrunk on exit); the head snapshot is the
          // fallback for a task whose ring was emptied by a reader.
          output: job.outputBuffer.length > 0 ? job.outputBuffer : job.outputHead,
        });
      }
      return drained;
    },

    onCompletion(listener) {
      completionListeners.add(listener);
      return () => {
        completionListeners.delete(listener);
      };
    },
  };
}

/**
 * `shell_job_output(job_id)` — risk `read`: incremental, cursor-based, never a
 * full re-dump. Reads any supervised task, whether it started in the
 * background or was promoted there after outliving its caller's wait.
 */
export function shellJobOutputTool(registry: JobRegistry): InteractiveTool {
  return {
    definition: {
      name: "shell_job_output",
      description:
        "DEPRECATED — use shell_task_output, which takes an explicit cursor; this name is kept for one release. " +
        "Return output produced by a shell task SINCE the previous call for that id — never the full transcript " +
        "again. Input: { job_id: string } — pass the task_id shell_exec returned for a command that outlived its " +
        "yield (or a background:true job). Poll this instead of re-running shell_exec to check on a long command.",
      inputSchema: {
        type: "object",
        properties: { job_id: { type: "string" } },
        required: ["job_id"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input): Promise<InteractiveToolResult> => {
      const jobId = typeof input.job_id === "string" ? input.job_id : "";
      if (jobId.length === 0) {
        return { output: "shell_job_output requires a non-empty 'job_id'", isError: true };
      }
      const result = registry.readOutput(resolveTaskId(registry, jobId));
      if (!result.ok) {
        return { output: result.error, isError: true };
      }
      return { output: result.output, isError: false };
    },
  };
}

/** Who is reading — the only thing that decides whether a read counts as delivery (D-16). */
export interface TaskToolOptions {
  /**
   * `"main"` marks a task observed when it returns a TERMINAL status: the agent
   * asked and was told, so flow 265 must not announce it again. `"side"` never
   * marks — a side worker that could mark would make the main session's
   * notification vanish, and the main session would never learn the task ended.
   */
  observer: "main" | "side";
}

/**
 * `shell_task_output(task_id, since?)` — risk `read`: the cursor-EXPLICIT read.
 *
 * The difference from `shell_job_output` is the whole reason this tool exists:
 * that one advances a cursor nobody names, so two readers of the same task steal
 * each other's output. Here the caller says where to start and is told where to
 * continue, which is what makes a second reader safe — and why this is the only
 * task read a side worker is offered.
 */
export function shellTaskOutputTool(registry: JobRegistry, options: TaskToolOptions): InteractiveTool {
  return {
    definition: {
      name: "shell_task_output",
      description:
        "Read a shell task's output from an EXPLICIT cursor. Input: { task_id: string, since?: integer } — " +
        "omit `since` (or pass 0) for everything retained, then pass back the next_cursor from the previous " +
        "result to get only what is new. Two calls with the same `since` return the same bytes, so this is safe " +
        "to call again after a failure. The result states the task's status and its next_cursor, and says so " +
        "when older output was dropped before your cursor.",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string" },
          since: { type: "integer" },
        },
        required: ["task_id"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input): Promise<InteractiveToolResult> => {
      const taskId = typeof input.task_id === "string" ? input.task_id : "";
      if (taskId.length === 0) {
        return { output: "shell_task_output requires a non-empty 'task_id'", isError: true };
      }
      const since = typeof input.since === "number" ? input.since : 0;
      const result = registry.readOutputSince(taskId, since);
      if (!result.ok) {
        return { output: result.error, isError: true };
      }
      // Only the main session's copy records delivery, and only once the task is
      // actually over: reading a task that is still running says nothing about
      // how it ended, so it must still produce a notification when it does.
      if (options.observer === "main" && result.status !== "running") {
        registry.markObserved(taskId);
      }
      const missed =
        result.missed > 0 ? `\n[${result.missed} byte(s) older than your cursor were dropped and cannot be re-read]` : "";
      const trailer = `\n[task ${taskId} status=${result.status} next_cursor=${result.nextCursor}]`;
      return { output: `${result.output}${missed}${trailer}`, isError: false };
    },
  };
}

/**
 * Move a running FOREGROUND task to the background (flow 266, AC8) — the effect
 * behind `/demote`, called by both shells from their own dispatch.
 *
 * It lives here rather than in either shell because the rule it enforces is the
 * registry's, not the surface's: `promote()` is intentionally forgiving — it
 * re-sets the phase and reports an over-cap rather than refusing, because a
 * running task cannot be un-started. That is right for the yield path, which
 * promotes a task it just watched time out, and wrong for an operator command,
 * where "already in the background" is a mistake worth saying out loud instead
 * of a silent success.
 *
 * Never kills and never aborts the turn: demote releases the WAIT (the same
 * release an abort performs) and leaves the command running, which is the whole
 * point of demoting rather than stopping.
 */
export function demoteTask(
  registry: JobRegistry,
  taskId: string,
): { ok: true; overCap?: string } | { ok: false; error: string } {
  // Exactly as given. Demote does not kill, but it still ACTS on a task, and
  // moving a stranger's task aside on a coincidental id match is still wrong.
  const resolved = taskId;
  const info = registry.get(resolved);
  if (info === undefined) {
    return { ok: false, error: `unknown task_id: ${taskId}` };
  }
  if (info.status !== "running") {
    return { ok: false, error: `task ${resolved} is not running (status: ${info.status})` };
  }
  if (info.phase === "background") {
    return { ok: false, error: `task ${resolved} is already running in the background` };
  }
  return registry.promote(resolved);
}

/** Upper bound for a model-supplied `shell_task_wait` timeout (flow 266, AC3). */
export const MAX_TASK_WAIT_MS = 300_000;

/**
 * Clamp a model-supplied wait into [0, {@link MAX_TASK_WAIT_MS}].
 *
 * A rail, not a suggestion: the wait blocks a turn, so an unbounded value from
 * the model would hand it the power to stall the session. `0` is honoured (ask
 * what is finished right now); a malformed or infinite value takes the MAXIMUM
 * rather than the minimum, because a model that asked to wait meant to wait —
 * silently turning that into "do not wait" would answer a different question.
 */
export function clampTaskWaitMs(ms: number): number {
  if (!Number.isFinite(ms)) return MAX_TASK_WAIT_MS;
  if (ms <= 0) return 0;
  return Math.min(MAX_TASK_WAIT_MS, Math.trunc(ms));
}

/** One line per task in a wait's report: what it is doing, or that it is not ours. */
function describeWaitedTask(registry: JobRegistry, taskId: string): string {
  const info = registry.get(taskId);
  if (info === undefined) return `${taskId}: unknown task_id (not tracked by this session)`;
  const exit = info.exitCode !== undefined ? ` exit=${info.exitCode}` : "";
  const reason = info.killReason !== undefined ? ` killReason=${info.killReason}` : "";
  return `${taskId}: ${info.status}${exit}${reason}`;
}

/**
 * `shell_task_wait({ task_ids, mode, timeout_ms })` — risk `read`: wait for
 * tasks deliberately instead of polling in a loop.
 *
 * Two rules give this tool its shape. It NEVER kills: reaching the bound returns
 * the still-running tasks and their status, because a wait that ended a command
 * would make "check on it" destructive. And it is ABORTABLE: the turn's signal
 * ends the WAIT, leaving every task running, so the operator's stop reaches a
 * blocked turn without discarding work. Either way the completion is delivered
 * later by flow 265's drain.
 */
export function shellTaskWaitTool(registry: JobRegistry): InteractiveTool {
  return {
    definition: {
      name: "shell_task_wait",
      description:
        "Wait for shell tasks to finish instead of polling. Input: { task_ids: string[], mode: \"any\" | \"all\", " +
        "timeout_ms?: integer } — `any` returns as soon as one of them ends, `all` when every one has. The wait is " +
        "bounded (timeout_ms is clamped to at most 300000) and NEVER kills: if the bound is reached you get each " +
        "task's current status and the tasks keep running. Read their output with shell_task_output(task_id).",
      inputSchema: {
        type: "object",
        properties: {
          task_ids: { type: "array", items: { type: "string" } },
          mode: { type: "string", enum: ["any", "all"] },
          timeout_ms: { type: "integer" },
        },
        required: ["task_ids", "mode"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const rawIds = Array.isArray(input.task_ids) ? input.task_ids : [];
      const taskIds = rawIds.filter((id): id is string => typeof id === "string" && id.length > 0);
      if (taskIds.length === 0) {
        return { output: "shell_task_wait requires a non-empty 'task_ids'", isError: true };
      }
      const mode = input.mode === "any" ? "any" : "all";
      const timeoutMs = clampTaskWaitMs(typeof input.timeout_ms === "number" ? input.timeout_ms : MAX_TASK_WAIT_MS);

      // An unknown id is NAMED rather than dropped from the set: a wait that
      // quietly ignored a typo'd id would return "everything finished" while the
      // task the model meant was never watched.
      const known = taskIds.filter((id) => registry.get(id) !== undefined);

      const signal = ctx?.signal;
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<"aborted">((resolve) => {
        if (signal === undefined) return; // never settles; the waits decide
        if (signal.aborted) {
          resolve("aborted");
          return;
        }
        onAbort = (): void => resolve("aborted");
        signal.addEventListener("abort", onAbort, { once: true });
      });

      try {
        if (known.length > 0) {
          const waits = known.map((id) => registry.waitForExit(id, timeoutMs).then(() => id));
          const settled =
            mode === "any"
              ? await Promise.race([...waits, aborted])
              : await Promise.race([Promise.all(waits).then(() => "all" as const), aborted]);
          if (settled === "aborted") {
            const lines = taskIds.map((id) => describeWaitedTask(registry, id));
            return {
              output:
                "interrupted: the wait was stopped and every task is STILL RUNNING — none was killed.\n" +
                lines.join("\n"),
              isError: false,
            };
          }
        }
        const lines = taskIds.map((id) => describeWaitedTask(registry, id));
        return { output: lines.join("\n"), isError: false };
      } finally {
        if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

/**
 * Accept either spelling of a task id (flow 266, AC5).
 *
 * Ids are minted `task-<n>-<pid>`, but `job-<n>-<pid>` is what a transcript from
 * before the rename still carries, and the model re-reads its own history every
 * turn. Returns the id as given when neither spelling is tracked, so the error
 * names what the caller actually asked for.
 *
 * READS ONLY, and that restriction is the whole point (flow 266 review finding).
 * Every id in a live session is `task-*`, so this swap can only ever fire for an
 * id from an EARLIER session — which D-14 says must resolve to `unknown task_id`,
 * because tasks do not survive a session. The swap keeps the counter and the pid,
 * and a session's counter restarts at 1, so a stale `job-5-<pid>` matches a live
 * `task-5-<pid>` whenever that pid is recycled. For a read that is a wrong
 * answer; for a kill it is somebody else's work destroyed. So the kill paths and
 * the demote path take the id EXACTLY as given, and only the output alias
 * resolves both spellings.
 */
function resolveTaskId(registry: JobRegistry, id: string): string {
  if (registry.get(id) !== undefined) return id;
  const swapped = id.startsWith("job-")
    ? `task-${id.slice("job-".length)}`
    : id.startsWith("task-")
      ? `job-${id.slice("task-".length)}`
      : undefined;
  if (swapped !== undefined && registry.get(swapped) !== undefined) return swapped;
  return id;
}

/**
 * `shell_task_kill(task_id)` — risk `read`: process-group kill, scoped to this
 * session's own registry.
 *
 * Idempotent by way of an ordinary refusal: killing a task that has already
 * ended is a tool error naming its status, never a second signal. The status it
 * ended with is left alone — a task that exited cleanly does not become
 * `killed` because someone asked afterwards.
 */
export function shellTaskKillTool(registry: JobRegistry): InteractiveTool {
  return {
    definition: {
      name: "shell_task_kill",
      description:
        "Stop a running shell task — its entire process group, including any descendant it backgrounded. Input: " +
        "{ task_id: string }. Killing a task that has already finished is refused with its status rather than " +
        "signalling anything, so calling this twice is safe. Only tasks from this session can be targeted.",
      inputSchema: {
        type: "object",
        properties: { task_id: { type: "string" } },
        required: ["task_id"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input): Promise<InteractiveToolResult> => {
      const raw = typeof input.task_id === "string" ? input.task_id : "";
      if (raw.length === 0) {
        return { output: "shell_task_kill requires a non-empty 'task_id'", isError: true };
      }
      // Exactly as given — see `resolveTaskId`: spelling-swapping is for reads.
      const taskId = raw;
      const result = await registry.kill(taskId);
      if (!result.ok) {
        return { output: result.error, isError: true };
      }
      return { output: `task ${taskId} killed`, isError: false };
    },
  };
}

/**
 * `shell_job_kill(job_id)` — risk `read` (no approval): process-group kill,
 * scoped to this session's own registry. Records kill reason `"model"`, which
 * is what distinguishes it in the task list from a task the idle/output-cap
 * rails or the session sweep ended.
 */
export function shellJobKillTool(registry: JobRegistry): InteractiveTool {
  return {
    definition: {
      name: "shell_job_kill",
      description:
        "DEPRECATED — use shell_task_kill; this name is kept for one release. " +
        "Stop a running shell task — its entire process group, including any descendant it backgrounded. Input: " +
        "{ job_id: string } — the task_id shell_exec returned for a command still running after its yield (or a " +
        "background:true job). Only tasks in this session's own registry can be targeted.",
      inputSchema: {
        type: "object",
        properties: { job_id: { type: "string" } },
        required: ["job_id"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input): Promise<InteractiveToolResult> => {
      const jobId = typeof input.job_id === "string" ? input.job_id : "";
      if (jobId.length === 0) {
        return { output: "shell_job_kill requires a non-empty 'job_id'", isError: true };
      }
      // NOT resolved across spellings: a kill acts, and acting on a coincidental
      // id match destroys work nobody asked to lose (see `resolveTaskId`).
      const result = await registry.kill(jobId);
      if (!result.ok) {
        return { output: result.error, isError: true };
      }
      return { output: `job ${jobId} killed`, isError: false };
    },
  };
}
