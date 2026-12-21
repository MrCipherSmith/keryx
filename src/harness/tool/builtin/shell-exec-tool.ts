// shell_exec tool for interactive agent mode (flow 036 / SA-01 Flow C).
//
// This is the ONE write/execute capability. It is risk `shell` and is NEVER run
// except through the agent driver's DEFAULT-DENY approval gate (see
// `src/commands/agent.ts`): the model can propose a command, but nothing executes
// without an explicit user `y`. The command runs in the project root; output is
// bounded; failures return `{ isError: true }` rather than throwing. The runner is
// injectable so unit tests are deterministic (no real subprocess).
//
// OS sandbox (flow 098): OPT-IN via `KERYX_SANDBOX_SHELL` — the interactive agent
// already gates every command behind human approval, and default-on would break
// common tools that write to global caches (bun/npm/cargo). When enabled the
// command runs OS-contained (macOS seatbelt / Linux bwrap). Extra writable roots
// (e.g. `~/.bun`) via `KERYX_SANDBOX_ALLOW_WRITE`.

import type { InteractiveTool, InteractiveToolResult, ShellRunFacts } from "./interactive-tools";
import type { JobRegistry, StartTaskOptions } from "./background-job-registry";
// Value import, one-way: the registry imports only `../../process/shell-spawn`,
// never this module (see its `ENV_SHELL_TIMEOUT_MS_FALLBACK` comment), so this
// edge closes no cycle.
import {
  ENV_SHELL_IDLE_MS,
  MAX_TASK_IDLE_TIMEOUT_MS,
  MIN_TASK_IDLE_TIMEOUT_MS,
  PROMOTE_REFUSED_FOREGROUND_NOTE,
  clampTaskIdleTimeoutMs,
  resolveEnvMs,
} from "./background-job-registry";
import {
  SHELL_INLINE_CAP,
  SHELL_TRANSCRIPT_MAX_CHARS,
  TranscriptRecorder,
  overInlineCap,
  renderShellOutput,
  type ShellTranscript,
} from "./shell-transcript";
import type { DetectOptions } from "../../process/sandbox/detect";
import {
  resolveShellEnv,
  resolveShellSpawn,
  type SandboxSpawnPlan,
} from "../../process/shell-spawn";
export {
  extraReadDenyRoots,
  resolveShellEnv,
  resolveShellRestrictedMasks,
  resolveShellSandboxMode,
} from "../../process/shell-spawn";
export type { SandboxSpawnPlan, ShellSandboxMode } from "../../process/shell-spawn";

/**
 * Flow 301 (F5b): additive — every existing `(command: string) => Promise<...>`
 * runner (a plain arrow function, a test double) is still a valid {@link CommandRunner}:
 * a function that declares fewer parameters is assignable wherever more may be
 * supplied, so nothing that implements the old shape needs to change. Only a runner
 * that WANTS to honour an abort has to read `options.signal`.
 */
export interface CommandRunOptions {
  /** Aborted when the run that owns this command should stop it, not merely stop waiting on it (flow 301 F5b — see `makeCommandRunner`). */
  readonly signal?: AbortSignal;
}

/** Runs a shell command string and returns bounded output (or an error result). */
export type CommandRunner = (command: string, options?: CommandRunOptions) => Promise<InteractiveToolResult>;

const MAX_OUTPUT_BYTES = SHELL_INLINE_CAP;

/**
 * Deadline for one approved command. Without it `await proc.exited` waits
 * forever: a single hanging command blocks the agent turn permanently and there
 * is no cancellation path to interrupt it (stress finding C3b).
 *
 * Two minutes is chosen to sit above ordinary interactive work (`git`, `bun
 * test`, a build step) and well below "the user has given up". A longer job is
 * the operator's call, via the env override.
 */
export const DEFAULT_SHELL_TIMEOUT_MS = 120_000;

/** Env override for {@link DEFAULT_SHELL_TIMEOUT_MS}; an explicit `0` disables it. */
export const ENV_SHELL_TIMEOUT_MS = "KERYX_SHELL_TIMEOUT_MS";

/**
 * Resolve the shell deadline in ms. Unset / empty / non-numeric / negative all
 * fall back to the default — a malformed value must never silently mean "no
 * deadline". `0` disables the deadline, but only when set deliberately. A value
 * above the largest delay a timer honours (2^31 - 1 ms) is CLAMPED to it:
 * `setTimeout` would otherwise fire after 1 ms and kill every command.
 */
export function resolveShellTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  return resolveEnvMs(env[ENV_SHELL_TIMEOUT_MS], DEFAULT_SHELL_TIMEOUT_MS);
}

/**
 * Yield window for a FOREGROUND `shell_exec` (flow 263): how long the tool
 * waits for the command to finish before handing back a task handle.
 *
 * This is NOT a deadline — unlike {@link DEFAULT_SHELL_TIMEOUT_MS}, nothing is
 * killed when it expires. The command keeps running as a supervised task and
 * the model reads it with `shell_job_output`. Ten seconds is short enough that
 * a turn never visibly stalls, and long enough that ordinary interactive work
 * (`git status`, a lint run) still returns its output inline rather than as a
 * handle the model has to poll.
 */
export const DEFAULT_SHELL_YIELD_MS = 10_000;

/** Env override for {@link DEFAULT_SHELL_YIELD_MS}; an explicit `0` yields immediately. */
export const ENV_SHELL_YIELD_MS = "KERYX_SHELL_YIELD_MS";

/**
 * Resolve the yield window in ms under the same fail-safe rules as
 * {@link resolveShellTimeoutMs}: unset / empty / non-numeric / negative all
 * fall back to the default. An explicit `0` is honoured — every command then
 * becomes a task handle immediately, a deliberate (if unusual) operator
 * choice rather than a malformed value.
 */
export function resolveShellYieldMs(env: Record<string, string | undefined> = process.env): number {
  return resolveEnvMs(env[ENV_SHELL_YIELD_MS], DEFAULT_SHELL_YIELD_MS);
}

/**
 * The synchronous runner's transcript from its two per-stream recorders: stdout, then stderr,
 * joined as the old `${stdout}\n${stderr}` so a short result reads exactly as it did. Each
 * recorder stopped growing at the transcript cap while reading, so memory stays bounded.
 */
function transcriptFromRecorders(out: TranscriptRecorder, err: TranscriptRecorder): ShellTranscript {
  const o = out.snapshot();
  const e = err.snapshot();
  const joined = o.full.length > 0 && e.full.length > 0 ? `${o.full}\n${e.full}` : `${o.full}${e.full}`;
  const over = joined.length > SHELL_TRANSCRIPT_MAX_CHARS;
  return {
    full: over ? joined.slice(0, SHELL_TRANSCRIPT_MAX_CHARS) : joined,
    fullTruncated: over || o.fullTruncated || e.fullTruncated,
    stdoutBytes: o.stdoutBytes,
    stdoutLines: o.stdoutLines,
    stderrBytes: e.stderrBytes,
    stderrLines: e.stderrLines,
    stderrTail: e.stderrTail,
  };
}

/** `result` with how its command ended (ADR-0003): the audit reads these facts, never the output's words. */
function withRun(result: InteractiveToolResult, shellRun: ShellRunFacts): InteractiveToolResult {
  return { ...result, shellRun };
}

/** Bytes the command wrote to both streams, as the transcript counted them. */
function transcriptBytes(transcript: ShellTranscript): number {
  return transcript.stdoutBytes + transcript.stderrBytes;
}

/** Apply the shared 20KB output cap, marking a truncated transcript as such. */
function boundOutput(text: string): string {
  return text.length > MAX_OUTPUT_BYTES ? `${text.slice(0, MAX_OUTPUT_BYTES)}\n…(truncated)` : text;
}

/**
 * Flow 393 AC11: the result for a finished command. Under the inline cap it is the transcript as
 * before. Over it, `output` is the bounded view (head, tail, stderr tail, counts) and `spill`
 * carries the whole transcript, so the agent loop can save it and name the file.
 */
function transcriptResult(
  transcript: ShellTranscript,
  isError: boolean,
  notice: string | undefined,
  emptyText: string,
): InteractiveToolResult {
  const withNotice = (body: string): string => (notice === undefined ? body : body.length > 0 ? `${body}\n${notice}` : notice);
  if (!overInlineCap(transcript)) {
    const body = transcript.full.trim();
    return { output: withNotice(body.length > 0 ? body : emptyText), isError };
  }
  return {
    output: withNotice(renderShellOutput(transcript, undefined)),
    isError,
    spill: { full: transcript.full, render: (savedTo) => withNotice(renderShellOutput(transcript, savedTo)) },
  };
}

/**
 * The handle returned for a task still running when `shell_exec` hands back:
 * `task_id` is the primary key, `job_id` the same value kept as an alias so
 * existing `shell_job_output`/`shell_job_kill` callers keep working.
 */
function taskHandleResult(args: {
  taskId: string;
  pid: number;
  output: string;
  notice: string;
  overCap?: string;
}): InteractiveToolResult {
  return {
    output: JSON.stringify({
      task_id: args.taskId,
      job_id: args.taskId,
      pid: args.pid,
      status: "running",
      output: boundOutput(args.output),
      notice: args.notice,
      ...(args.overCap !== undefined ? { over_cap: args.overCap } : {}),
    }),
    isError: false,
  };
}

export async function resolveSandboxedSpawn(
  root: string,
  command: string,
  baseEnv: Record<string, string>,
  detectOpts?: DetectOptions,
): Promise<{ ok: true; plan: SandboxSpawnPlan } | { ok: false; result: InteractiveToolResult }> {
  const resolved = await resolveShellSpawn(root, command, baseEnv, detectOpts);
  return resolved.ok ? resolved : { ok: false, result: { output: resolved.error, isError: true } };
}

/**
 * The default runner: execute `command` in `cwd = root` via `sh -c`, capturing
 * bounded stdout/stderr. Never throws — a non-zero exit or a spawn failure becomes
 * `{ isError: ... }`. OS-contained when `KERYX_SANDBOX_SHELL` opts in.
 */
export interface MakeCommandRunnerOptions {
  /**
   * Flow 301 (F5c): spawn the command DETACHED (POSIX `setsid()`, its own process
   * group) and, on the per-command deadline or an external abort, SIGTERM then
   * SIGKILL the whole GROUP (`process.kill(-pid, …)`) rather than only the one
   * directly-spawned process. This is what lets a kill reach a plain shell's own
   * children, or, inside the hardened sandbox, bwrap's whole contained tree.
   *
   * Default `false` — spawn and kill exactly as before flow 301 (F5b): a plain
   * (non-detached) child, killed directly by pid. That default matters for a
   * REAL regression F5b introduced and F5c fixes: `detached: true` makes the
   * child its own session too, so it stops inheriting the TERMINAL's process
   * group — a terminal hangup (SIGHUP to the foreground group) used to take an
   * interactive `shell_exec` command down with it, and no longer would have.
   * `src/acp/roster.ts`'s `shellExecTool(root)` and any other interactive,
   * no-job-registry caller must keep that inherited behaviour; only the two
   * unattended dispatchers (`trigger-agent-task.ts`, `trigger-dispatch.ts`),
   * which have no terminal to hang up on and every reason to want a sandboxed
   * process tree fully gone, opt in.
   */
  readonly processGroup?: boolean;
}

export function makeCommandRunner(
  root: string,
  /**
   * Flow 290 T13: replace how the command is spawned — env and containment —
   * while keeping this runner's deadline and output bounding. The unattended
   * trigger dispatcher passes its hardened sandbox here. Absent: the
   * interactive resolution (`resolveShellEnv` + `resolveShellSpawn`).
   */
  spawnPlan?: (command: string) => Promise<{ ok: true; plan: SandboxSpawnPlan } | { ok: false; error: string }>,
  runnerOptions?: MakeCommandRunnerOptions,
): CommandRunner {
  const processGroup = runnerOptions?.processGroup === true;
  return async (command, options) => {
    // Closes the restricted-network proxy worker (no-op unless restricted). Run
    // exactly once in the finally, after success or failure.
    let netClose: () => Promise<void> = async () => {};
    try {
      const resolved =
        spawnPlan !== undefined ? await spawnPlan(command) : await resolveShellSpawn(root, command, await resolveShellEnv());
      if (!resolved.ok) {
        return { output: resolved.error, isError: true };
      }
      netClose = resolved.plan.netClose;

      const proc = Bun.spawn(resolved.plan.spawnArgs, {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        env: resolved.plan.env,
        // Flow 301 (F5c): opt-in only. `detached: true` (POSIX `setsid()`) makes
        // the child its own process group AND SESSION — the price is that it stops
        // inheriting the caller's terminal process group, so a terminal hangup
        // (SIGHUP to the foreground group) no longer takes it down. That is fine,
        // even desirable, for the two unattended dispatchers (no terminal to hang
        // up on; every reason to want a sandboxed tree fully gone) but was a real
        // regression for every OTHER caller of this shared function (`src/acp/
        // roster.ts`'s `shellExecTool(root)`, and any interactive setup with no
        // job registry) when F5b made it unconditional. Default `false`: spawn
        // exactly as before F5b.
        detached: processGroup,
      });

      // Flow 301 (F5b/F5c): SIGTERM then SIGKILL after a grace period if it ignores
      // TERM. `processGroup` decides WHAT is signalled: the whole process GROUP
      // (`-proc.pid` — valid only because `detached` above made this process its
      // own group leader) when opted in, so the kill reaches every descendant — a
      // plain shell's own children (`sh -c 'x & y'`), or, inside the hardened
      // sandbox, bwrap's whole contained tree via `--die-with-parent`; otherwise
      // (default) just the one process this call directly spawned, `proc.kill()`,
      // exactly as before F5b. Shared by the per-command deadline below and by an
      // external abort (`options.signal`) — same mechanism, different trigger, so
      // the two paths cannot drift into killing different things.
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const kill = (signal: "SIGTERM" | "SIGKILL"): void => {
        try {
          if (processGroup) process.kill(-proc.pid, signal);
          else proc.kill(signal);
        } catch {
          // already gone
        }
      };
      const killWithGrace = (): void => {
        kill("SIGTERM");
        forceTimer = setTimeout(() => kill("SIGKILL"), 2_000);
      };

      // Deadline. On expiry: SIGTERM (the group when opted in, else just this
      // process), then SIGKILL if it ignores TERM, so a command that traps TERM (or
      // forks a grandchild that ignores it, when `processGroup` reaches it at all)
      // cannot outlive its deadline either. The output collected so far is still
      // reported — a timeout with no context is much harder to act on than a
      // truncated transcript.
      const timeoutMs = resolveShellTimeoutMs(process.env);
      let timedOut = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs > 0) {
        killTimer = setTimeout(() => {
          timedOut = true;
          killWithGrace();
        }, timeoutMs);
      }

      // Flow 301 (F5b/F5c): the run that owns this command can end it early — an
      // unattended dispatch's `maxSeconds` abort, or an interactive hard-stop that
      // reaches here (no `jobRegistry`, so `shellExecTool` cannot promote to a
      // background task instead — see that module's own comment on why the
      // registry branch does the opposite on purpose). Before F5b an abort here
      // changed nothing: with `processGroup` on (the unattended dispatchers), the
      // sandboxed process used to keep running, orphaned, after the dispatcher
      // closed its proxy and deleted its scratch directory, until ITS OWN
      // `timeoutMs` (120s default) eventually caught it — well past `maxSeconds`.
      // Same kill as the deadline above (group-wide when opted in, direct pid
      // otherwise); a distinct result rather than folding into the timeout notice,
      // since the reason is different (the RUN ended, not this one command running
      // too long) — same wording either way, `processGroup` changes only WHAT gets
      // signalled, never what the caller is told.
      let aborted = false;
      const signal = options?.signal;
      const onAbort = (): void => {
        aborted = true;
        killWithGrace();
      };
      if (signal !== undefined) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }

      // Read incrementally rather than with `Response.text()`, which only
      // resolves when the pipe CLOSES. Killing `sh` does not necessarily close
      // it: a grandchild (`sh -c 'echo x; sleep 30'` → the `sleep`) inherits the
      // write end and can outlive the shell, so waiting on the pipe would hang
      // past the very deadline we just enforced. Incremental reads also mean the
      // output produced before the timeout is still available to report.
      //
      // Each stream feeds a recorder that stops growing at the transcript cap yet
      // keeps counting bytes/lines, so a chatty command cannot balloon this process's
      // memory; the loop keeps reading (discarding) past the cap so the child never
      // blocks on a full pipe.
      const out = new TranscriptRecorder();
      const err = new TranscriptRecorder();
      const readInto = async (
        stream: ReadableStream<Uint8Array> | undefined,
        sink: TranscriptRecorder,
        which: "stdout" | "stderr",
      ): Promise<void> => {
        if (stream === undefined) return;
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (chunk.value !== undefined) sink.push(decoder.decode(chunk.value, { stream: true }), which);
          }
        } catch {
          // stream torn down by the kill — keep what we have
        } finally {
          reader.releaseLock();
        }
      };

      let exit = 0;
      try {
        const drained = Promise.all([readInto(proc.stdout, out, "stdout"), readInto(proc.stderr, err, "stderr")]);
        // Awaited unconditionally, kill path included — flow 301's unattended
        // dispatchers rely on THIS promise not resolving until the killed group has
        // actually exited, so `closeProxy()`/scratch cleanup never races a process
        // still tearing down.
        exit = await proc.exited;
        if (timedOut || aborted) {
          // Do not wait on pipes a surviving grandchild may still hold open.
          await Promise.race([drained, new Promise((r) => setTimeout(r, 200))]);
        } else {
          await drained;
        }
      } finally {
        if (killTimer !== undefined) clearTimeout(killTimer);
        if (forceTimer !== undefined) {
          clearTimeout(forceTimer);
          // The direct child exiting does not mean the GROUP is gone: a grandchild that
          // ignored the group SIGTERM would otherwise outlive the deadline. Send the
          // SIGKILL now (ESRCH, when nothing is left, is swallowed by `kill`).
          if (processGroup) kill("SIGKILL");
        }
        if (signal !== undefined) signal.removeEventListener("abort", onAbort);
      }
      const transcript = transcriptFromRecorders(out, err);
      if (aborted) {
        return withRun(transcriptResult(transcript, true, "aborted: run time limit", ""), { status: "aborted", outputBytes: transcriptBytes(transcript) });
      }
      if (timedOut) {
        const notice = `shell_exec: timed out after ${timeoutMs}ms and was killed (raise or disable with ${ENV_SHELL_TIMEOUT_MS})`;
        return withRun(transcriptResult(transcript, true, notice, ""), { status: "timed-out", outputBytes: transcriptBytes(transcript) });
      }
      return withRun(transcriptResult(transcript, exit !== 0, undefined, `(no output; exit ${exit})`), { status: "exited", exitCode: exit, outputBytes: transcriptBytes(transcript) });
    } catch (cause) {
      return {
        output: `command failed to start: ${cause instanceof Error ? cause.message : String(cause)}`,
        isError: true,
        shellRun: { status: "not-started" },
      };
    } finally {
      await netClose();
    }
  };
}

/**
 * The `shell_exec` tool, bound to `root`. `run` defaults to a real subprocess
 * runner and is injectable for deterministic tests. Risk `shell` → the driver
 * requires approval before this ever executes (identically for `background:
 * true` — flow 173 AC10: no separate or stricter gate).
 *
 * `jobRegistry` makes EVERY command a supervised task (flow 263, widening
 * flow 173's `background:true`-only delegation):
 *
 * - No registry → `run(command)`, the synchronous path this function has
 *   always had, unchanged (D-17). `background:true` is refused outright rather
 *   than routed there: running a dev server through the synchronous runner is
 *   the exact freeze this flow removes.
 * - Registry, no `background` → a FOREGROUND task, awaited for up to the yield
 *   window. Exits within it and the caller sees the ordinary synchronous
 *   result; outlives it and the task is PROMOTED to the background (never
 *   killed) and a `{task_id, …}` handle is returned instead.
 * - Registry + `background:true` → a background-phase start that skips the
 *   wait entirely, returning the same handle shape.
 *
 * `options.yieldMs` overrides {@link resolveShellYieldMs} (tests inject a short
 * window so they never wait the real 10 s).
 */
export function shellExecTool(
  root: string,
  run: CommandRunner = makeCommandRunner(root),
  jobRegistry?: JobRegistry,
  options?: { yieldMs?: number },
): InteractiveTool {
  return {
    workingDirectory: root,
    definition: {
      name: "shell_exec",
      description:
        "Run a shell command in the project root (e.g. `git status`, `bun test`). Requires the user's approval " +
        "before it runs. Input: { command: string, background?: boolean, description?: string, " +
        "idle_timeout_ms?: integer }. EVERY command returns within a bounded wait — a short one returns its " +
        "output directly, and one still running when the wait elapses keeps running as a task: you get " +
        "{task_id, pid, status, output} instead of its final output, and read the rest with " +
        "shell_job_output(task_id) and stop it with shell_job_kill(task_id). So a slow command never freezes " +
        "the session and never needs to be guessed at in advance. background:true only SKIPS the wait (use it " +
        "for a dev server or a watch build you know you will not read inline); it changes nothing else. " +
        "description is a short label for the task list. idle_timeout_ms is for a command that is deliberately " +
        "SILENT for a long time (a sleep, a slow poll) — a task that produces no output for its idle timeout " +
        "is killed, so raise it rather than lose the command. The accepted range is 1000 to 1800000 (30 minutes); " +
        "a value outside it is clamped and the result says so. A command that stays silent for longer than 30 " +
        "minutes cannot be kept alive this way: make it print progress, or start it detached from the shell " +
        "(`setsid nohup <command> > <log> 2>&1 &`) and read its log. Output over 20,000 characters is saved in full to a " +
        "file: you see the head, the tail, the last lines of stderr, the line and byte counts of both streams " +
        "and the file's path, and read the rest with read_file or search_code on that path. For `keryx agents external run` add `--summary`: its default report is long and only the tail survives. Do not use " +
        "sed/grep/cat/awk here to locate code; use search_code or graph_symbol instead, which are built " +
        "for that and stay within the cap.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string" },
          background: { type: "boolean" },
          description: { type: "string" },
          idle_timeout_ms: { type: "integer" },
        },
        required: ["command"],
        additionalProperties: false,
      },
      risk: "shell",
    },
    invoke: async (input, ctx) => {
      const command = typeof input.command === "string" ? input.command : "";
      if (command.length === 0) {
        return { output: "shell_exec requires a non-empty 'command'", isError: true, shellRun: { status: "not-started" } };
      }
      const background = input.background === true;

      if (jobRegistry === undefined) {
        if (background) {
          return { output: "shell_exec: background jobs are not available in this session", isError: true, shellRun: { status: "not-started" } };
        }
        // Flow 301 (F5b): no registry means no promote-to-background escape hatch —
        // this IS the synchronous call, so the run's own abort (an unattended
        // dispatch's `maxSeconds`, or an interactive hard-stop) has to reach the
        // runner directly, and a runner built to honour it (`makeCommandRunner`)
        // kills the command's whole process group rather than leaving it orphaned.
        return run(command, ctx?.signal !== undefined ? { signal: ctx.signal } : {});
      }

      const startOpts: StartTaskOptions = { phase: background ? "background" : "foreground" };
      let clampNote: string | undefined;
      const withClamp = (notice: string): string => (clampNote === undefined ? notice : `${notice}; ${clampNote}`);
      if (typeof input.description === "string" && input.description.length > 0) {
        startOpts.description = input.description;
      }
      if (typeof input.idle_timeout_ms === "number") {
        // Clamped HERE, not in the registry: the clamp has a floor, so a model
        // cannot disable the idle rail on its own task (an internal caller
        // still may, by passing 0 to the registry directly).
        const effective = clampTaskIdleTimeoutMs(input.idle_timeout_ms);
        startOpts.idleTimeoutMs = effective;
        const requested = input.idle_timeout_ms;
        if (requested > MAX_TASK_IDLE_TIMEOUT_MS || requested < MIN_TASK_IDLE_TIMEOUT_MS || Number.isNaN(requested)) {
          clampNote =
            `idle_timeout_ms ${requested} was clamped to ${effective} (allowed ${MIN_TASK_IDLE_TIMEOUT_MS}-${MAX_TASK_IDLE_TIMEOUT_MS}); ` +
            (requested > MAX_TASK_IDLE_TIMEOUT_MS
              ? `a command silent for longer than ${MAX_TASK_IDLE_TIMEOUT_MS}ms is killed, so make it print progress or start it detached from the shell`
              : `a command silent for longer than ${effective}ms is killed`);
        }
      }

      const started = await jobRegistry.start(command, startOpts);
      if (!started.ok) {
        // The cap refusal, which names the running commands, reaches the model
        // as an ordinary tool error rather than a hang.
        return { output: started.error, isError: true, shellRun: { status: "not-started" } };
      }
      const taskId = started.jobId;

      if (background) {
        return withRun(taskHandleResult({
          taskId,
          pid: started.pid,
          output: started.output,
          notice: withClamp(
            `running as a background task; read new output with shell_job_output("${taskId}") and stop it with shell_job_kill("${taskId}")`,
          ),
        }), { status: "running", taskId });
      }

      const yieldMs = options?.yieldMs ?? resolveShellYieldMs();
      // Flow 266 (D-15, AC7): the operator's stop has to reach a call that is
      // WAITING, not only the gap between calls. The abort races the yield, and
      // what it ends is the WAIT — never the command: the task is promoted just
      // as a timeout promotes it, keeps running with its output intact, and
      // flow 265's drain reports it when it ends. An abort that killed the task
      // would throw away work the operator never asked to discard.
      const signal = ctx?.signal;
      let onAbort: (() => void) | undefined;
      const outcome = await (signal === undefined || signal.aborted === false
        ? Promise.race([
            jobRegistry.waitForExit(taskId, yieldMs),
            new Promise<"aborted">((resolve) => {
              if (signal === undefined) return; // never settles; the wait decides
              onAbort = (): void => resolve("aborted");
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          ])
        : Promise.resolve("aborted" as const));
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
      // Drain once, after the wait: `start` already consumed whatever was
      // buffered at spawn time, so the full transcript is the two halves
      // concatenated.
      let collected = started.output;
      const pending = jobRegistry.readOutput(taskId);
      if (pending.ok) collected += pending.output;

      if (outcome === "timeout" || outcome === "aborted") {
        // Promote, never kill — this is what turns a slow command into a task
        // the model can come back to instead of a dead one. An ABORT lands here
        // too, and deliberately takes the same path: the operator stopped the
        // WAIT, not the command, so the work survives and is reported later.
        const promoted = jobRegistry.promote(taskId);
        if (!promoted.ok) {
          // Refused (the background set is full past its ceiling): the task is
          // still foreground and nobody awaits it, so end it rather than leak it.
          await jobRegistry.kill(taskId, "over-cap");
          // The registry's sentence says the command is "still running in the
          // foreground" (true for a caller that leaves it running); here it was
          // just killed, so replace that tail rather than contradict it.
          const refusal = promoted.error.endsWith(PROMOTE_REFUSED_FOREGROUND_NOTE)
            ? promoted.error.slice(0, -PROMOTE_REFUSED_FOREGROUND_NOTE.length)
            : promoted.error;
          return {
            output: `${refusal}; shell_exec stopped this command, so nothing is left running — wait for one of those tasks to finish or kill it with shell_job_kill, then run the command again`,
            isError: true,
            shellRun: { status: "killed", killReason: "over-cap", taskId },
          };
        }
        const notice =
          outcome === "aborted"
            ? `interrupted: the wait was stopped, so this is now a background task and it is STILL RUNNING — it was not killed; read new output with shell_job_output("${taskId}") and stop it with shell_job_kill("${taskId}")`
            : `still running after ${yieldMs}ms, so it is now a background task; read new output with shell_job_output("${taskId}") and stop it with shell_job_kill("${taskId}")`;
        return withRun(taskHandleResult({
          taskId,
          pid: started.pid,
          output: collected,
          notice: withClamp(notice),
          ...(promoted.overCap !== undefined ? { overCap: promoted.overCap } : {}),
        }), { status: "running", taskId });
      }

      const info = jobRegistry.get(taskId);
      if (outcome === "unknown" || info === undefined) {
        // Only reachable if the entry was evicted between start and wait.
        const so_far = boundOutput(collected.trim());
        const lost = `shell_exec: task ${taskId} is no longer tracked, so its exit status is unknown`;
        return { output: so_far.length > 0 ? `${so_far}\n${lost}` : lost, isError: true, shellRun: { status: "unknown", taskId } };
      }

      // Exited within the yield: the ordinary synchronous result, with no
      // handle — the model should not have to poll a command that is done.
      //
      // Built from the task's HEAD snapshot, not from what was drained above:
      // the registry shrinks a terminated task's ring buffer to its TAIL from
      // inside `onExit`, which runs before this await resolves, so `collected`
      // can be missing the start of a chatty command's output — exactly the
      // part this result caps to. `collected` remains the fallback for a task
      // that produced nothing (no snapshot) or one whose entry is gone.
      const exitCode = info.exitCode ?? 0;
      const idleKilled = info.status === "killed" && info.killReason === "idle";
      const idleNotice = idleKilled
        ? `shell_exec: no output for ${info.idleTimeoutMs}ms, so the command was killed (raise it for this command with idle_timeout_ms, or change the default with ${ENV_SHELL_IDLE_MS})`
        : undefined;
      const resultNotice = clampNote === undefined ? idleNotice : idleNotice === undefined ? `shell_exec: ${clampNote}` : `${idleNotice}; ${clampNote}`;
      // Flow 393 AC11: the registry hands over the whole transcript of a foreground task with its
      // stdout/stderr tallies, so an output over the inline cap is saved rather than cut.
      const ended: ShellRunFacts = info.status === "killed"
        ? { status: "killed", ...(info.killReason !== undefined ? { killReason: info.killReason } : {}), ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}), taskId }
        : { status: "exited", exitCode, taskId };
      const transcript = jobRegistry.takeTranscript?.(taskId);
      if (transcript !== undefined) {
        return withRun(transcriptResult(transcript, info.status !== "completed", resultNotice, `(no output; exit ${exitCode})`), { ...ended, outputBytes: transcriptBytes(transcript) });
      }
      const bounded = boundOutput((info.outputHead ?? collected).trim());
      const body = bounded.length > 0 ? bounded : `(no output; exit ${exitCode})`;
      const output = resultNotice !== undefined ? `${body}\n${resultNotice}` : body;
      return { output, isError: info.status !== "completed", shellRun: ended };
    },
  };
}
