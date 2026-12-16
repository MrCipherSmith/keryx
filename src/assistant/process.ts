// The assistant process: one per directory, foreground loop, start, stop, status (flow 540, task
// T5, AC1, R1).
//
// `runAssistant` is the loop the detached child runs. It takes `assistant.lock` exclusively (only
// one process per directory), writes `assistant.pid`, and on every poll recovers the pending rows
// from disk. It removes both files on a clean exit and replaces a lock whose pid is dead.
//
// In T5 the loop only RECOVERS and LISTS pending requests. It answers nothing: no resolution file is
// ever created here. A request therefore stays with the human legs of its session, which is the
// fail-open behaviour R6 asks for.
//
// `startAssistant` spawns a detached child through an injectable `spawn` and `stopAssistant`
// signals the pid and waits. The CLI verb `keryx assistant run|start|stop|status` is wired in T8;
// the child is started as `<node> <cli entry> assistant run`, with `--dir <dir>` appended only when
// a directory override is given (a test and tooling seam). The `run` verb must abort the
// `AbortSignal` it passes to `runAssistant` on SIGTERM, which is what `stopAssistant` sends. Stop
// never sends SIGKILL: a process that ignores SIGTERM is reported as `timeout`, and the operator
// decides, because killing mid-write could leave a half-written resolution.
//
// Lock handling follows src/remote/poll-lock.ts: a lock is created whole, a stale one is taken over
// by renaming it aside and looking at what was actually moved, never by unlink-then-create.

import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { linkSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import type { BotApi } from "../remote/types";
import { createAssistantProvider, type AnswerProvider } from "./answer-provider";
import { listPending, recoverPending } from "./broker";
import { readLiveTelegram, startTelegramPoller } from "./callbacks";
import { currentDeadlineMs, loadAssistantConfig } from "./config";
import { escalatePending, type EscalationReport } from "./escalation";
import { resolveAssistantModel, type AssistantModelDeps, type AssistantModelResolution } from "./model-tier";
import { assistantLockPath, assistantPidPath, assistantTelegramStatePath, ensureAssistantDir } from "./paths";
import { listLiveSessions, type FeedRow, type FeedSource, type FeedSourceReport, type SessionFeedDeps } from "./session-feed";
import { loadAssistantBot, telegramStatus, type TelegramStatus } from "./telegram-config";
import type { AssistantRequest } from "./types";

export const DEFAULT_POLL_MS = 1_000;
/** A lock file with no readable pid younger than this is somebody mid-write, not a corpse. */
const EMPTY_LOCK_GRACE_MS = 5_000;

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists and belongs to somebody else.
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

function parsePid(text: string): number {
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : Number.NaN;
}

function readPid(file: string): number {
  const read = readConfigFile(file);
  return read.ok ? parsePid(read.text) : Number.NaN;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function removeIfOwnedBy(file: string, pid: number): void {
  if (readPid(file) !== pid) return;
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

type LockResult = { ok: true } | { ok: false; holderPid: number };

/** Take `assistant.lock` for `pid`: create it whole, or replace a lock whose holder is dead. */
function acquireLock(dir: string | undefined, pid: number, isAlive: (pid: number) => boolean): LockResult {
  ensureAssistantDir(dir);
  const file = assistantLockPath(dir);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (createOwnerOnlyFileExclusive(file, `${pid}\n`)) return { ok: true };
    const held = readConfigFile(file);
    if (!held.ok && isDefiniteAbsence(held.reason)) continue;
    const holder = held.ok ? parsePid(held.text) : Number.NaN;
    if (Number.isInteger(holder) && isAlive(holder)) return { ok: false, holderPid: holder };
    if (!Number.isInteger(holder)) {
      let young: boolean;
      try {
        young = Date.now() - statSync(file).mtimeMs < EMPTY_LOCK_GRACE_MS;
      } catch {
        continue;
      }
      if (young) return { ok: false, holderPid: 0 };
    }
    const aside = `${file}.stale-${pid}-${randomBytes(6).toString("hex")}`;
    try {
      renameSync(file, aside);
    } catch {
      continue;
    }
    const moved = readPid(aside);
    if (Number.isInteger(moved) && moved !== holder && isAlive(moved)) {
      // We moved somebody's fresh lock. Put it back if the name is still free; either way we do not run.
      try {
        linkSync(aside, file);
      } catch {
        // Somebody else created one meanwhile; theirs stands.
      }
      try {
        unlinkSync(aside);
      } catch {
        // Already gone.
      }
      return { ok: false, holderPid: moved };
    }
    try {
      unlinkSync(aside);
    } catch {
      // Already gone.
    }
  }
  return { ok: false, holderPid: 0 };
}

/** What one poll of the loop saw. */
export interface AssistantTick {
  at: string;
  /** Rows with no resolution file, re-read from disk. */
  pending: AssistantRequest[];
  /** Ids of request files that could not be read. Reported, never answered. */
  malformed: string[];
  /** True on the first poll after start: the rows shown are the ones recovered from disk (AC11). */
  recovered: boolean;
  error?: string;
  /** Where the Telegram side stands this poll. `not-configured` means the assistant is idle on Telegram. */
  telegram?: TelegramTick;
}

export interface TelegramTick {
  state: "not-configured" | "invalid" | "lock-held" | "active" | "conflict";
  detail?: string;
  /** What the escalation step did this poll. */
  escalation?: EscalationReport;
  /** Request ids closed because their deadline passed with no press. */
  expired?: string[];
}

export interface RunAssistantOptions {
  dir?: string;
  /** The pid written to the lock and pid files. Default `process.pid`; a test seam. */
  pid?: number;
  pollMs?: number;
  /** Aborting it ends the loop and removes the lock and pid files. */
  signal?: AbortSignal;
  isAlive?: (pid: number) => boolean;
  onTick?: (tick: AssistantTick) => void;
  /** Test seam: replaces the HTTP Bot API client (the token file is then not read). */
  bot?: BotApi;
  /** Test seam: replaces the answer provider the escalation step asks for suggestions. */
  provider?: AnswerProvider;
  /** Test seam: the machine name used for the default topic name. */
  hostname?: () => string;
  /** Long-poll seconds of the Telegram loop. Default 25. */
  telegramTimeoutSec?: number;
  onTelegramEvent?: (kind: string, detail: string) => void;
}

export type RunAssistantResult =
  | { ok: true; ticks: number }
  | { ok: false; reason: "already-running"; pid: number }
  | { ok: false; reason: "invalid-config"; detail: string }
  | { ok: false; reason: "lock-failed" };

/** The foreground loop. Resolves after the signal aborts and the files are removed. */
export async function runAssistant(options: RunAssistantOptions = {}): Promise<RunAssistantResult> {
  const aborted = (): boolean => options.signal?.aborted === true;
  if (aborted()) return { ok: true, ticks: 0 };
  const config = loadAssistantConfig(options.dir);
  if (!config.ok) return { ok: false, reason: "invalid-config", detail: config.reason };

  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? processIsAlive;
  const lock = acquireLock(options.dir, pid, isAlive);
  if (!lock.ok) {
    return lock.holderPid > 0 ? { ok: false, reason: "already-running", pid: lock.holderPid } : { ok: false, reason: "lock-failed" };
  }

  const pollMs = Math.max(1, options.pollMs ?? DEFAULT_POLL_MS);
  let ticks = 0;
  let telegram: TelegramRuntime | undefined;
  let telegramBase: TelegramTick = { state: "not-configured" };
  let reportedState: TelegramTick["state"] | undefined;
  try {
    writeOwnerOnlyFileAtomic(assistantPidPath(options.dir), `${pid}\n`);

    // The chat and the allowlist are re-read from config.json on every press and every tick, never held
    // from start: `keryx assistant telegram set-chat` takes effect in a running assistant at once, and a
    // config that cannot be read allows no press and posts nothing (fail closed).
    const liveTelegram = () => readLiveTelegram(options.dir, options.hostname);
    // The deadline too, the way every session reads it when it asks (review r1 F-015).
    const liveDeadlineMs = (): number => currentDeadlineMs(options.dir);
    /**
     * Start the Telegram loop, or say why it cannot run now. Tried at start and on every later poll while it is
     * not running, so a token, chat or poller lock that appears after the start needs no restart (review r1 F-016).
     */
    const connectTelegram = (): void => {
      const bot = loadAssistantBot(options.dir, {
        ...(options.bot === undefined ? {} : { api: options.bot }),
        ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
      });
      if (!bot.ok) {
        telegramBase = { state: bot.reason === "invalid" ? "invalid" : "not-configured", detail: bot.detail };
        return;
      }
      const started = startTelegramPoller({
        bot: bot.bot,
        telegram: liveTelegram,
        deadlineMs: liveDeadlineMs,
        pid,
        isAlive,
        ...(options.dir === undefined ? {} : { dir: options.dir }),
        ...(options.telegramTimeoutSec === undefined ? {} : { timeoutSec: options.telegramTimeoutSec }),
        ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
      });
      if (started.ok) {
        telegram = { bot: bot.bot, started };
        telegramBase = { state: "active" };
      } else {
        telegramBase = { state: "lock-held", detail: started.reason };
      }
    };
    /** Publish the Telegram state for the relay probe when it changes; a write that fails is retried next poll. */
    const reportTelegramState = (state: TelegramTick["state"]): void => {
      if (state === reportedState) return;
      try {
        writeTelegramRuntime(options.dir, { pid, state });
        reportedState = state;
      } catch {
        options.onTelegramEvent?.("state-write-failed", state);
      }
    };
    const provider = options.provider ?? createAssistantProvider({ ...(options.dir === undefined ? {} : { dir: options.dir }), isStopped: aborted });

    while (!aborted()) {
      if (telegram === undefined) {
        try {
          connectTelegram();
        } catch (error) {
          // Retried next poll; the loop keeps recovering rows meanwhile.
          telegramBase = { state: "invalid", detail: `the Telegram loop could not start: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      const first = ticks === 0;
      let tick: AssistantTick;
      try {
        const { rows, malformed } = recoverPending(options.dir);
        tick = { at: new Date().toISOString(), pending: rows, malformed, recovered: first, telegram: telegramBase };
      } catch (error) {
        tick = { at: new Date().toISOString(), pending: [], malformed: [], recovered: first, error: error instanceof Error ? error.message : String(error), telegram: telegramBase };
      }
      if (telegram !== undefined && tick.error === undefined) {
        try {
          const current = liveTelegram();
          const escalation =
            current === undefined
              ? undefined
              : await escalatePending({
                  bot: telegram.bot,
                  telegram: current,
                  provider,
                  deadlineMs: liveDeadlineMs(),
                  isStopped: aborted,
                  ...(options.dir === undefined ? {} : { dir: options.dir }),
                  ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
                });
          const swept = await telegram.started.handler.sweep();
          const poller = telegram.started.poller.status();
          tick.telegram =
            current === undefined
              ? { state: "not-configured", detail: "telegram.chatId and telegram.allowedUserIds cannot be read now; nothing is posted and no press counts", expired: swept.expired }
              : {
                  state: poller.state === "conflict" ? "conflict" : "active",
                  ...(poller.reason === undefined ? {} : { detail: poller.reason }),
                  ...(escalation === undefined ? {} : { escalation }),
                  expired: swept.expired,
                };
        } catch (error) {
          tick.error = error instanceof Error ? error.message : String(error);
        }
      }
      // A poll that failed before Telegram ran says nothing about it being live.
      reportTelegramState(tick.error === undefined ? (tick.telegram?.state ?? "not-configured") : "not-configured");
      ticks += 1;
      options.onTick?.(tick);
      await sleep(pollMs, options.signal);
    }
    return { ok: true, ticks };
  } finally {
    // The Telegram loop stops first: it holds its own lock, and no press may land after this process is gone.
    await telegram?.started.stop();
    removeTelegramRuntimeIfOwnedBy(options.dir, pid);
    removeIfOwnedBy(assistantPidPath(options.dir), pid);
    removeIfOwnedBy(assistantLockPath(options.dir), pid);
  }
}

/** What the running assistant's Telegram loop is doing, as that process last wrote it. */
interface TelegramRuntimeState {
  pid: number;
  state: TelegramTick["state"];
}

const TELEGRAM_TICK_STATES: readonly TelegramTick["state"][] = ["not-configured", "invalid", "lock-held", "active", "conflict"];

function writeTelegramRuntime(dir: string | undefined, runtime: TelegramRuntimeState): void {
  writeOwnerOnlyFileAtomic(assistantTelegramStatePath(dir), `${JSON.stringify(runtime)}\n`);
}

/** The state file, or undefined when it is absent or not one this module wrote. */
function readTelegramRuntime(dir: string | undefined): TelegramRuntimeState | undefined {
  const read = readConfigFile(assistantTelegramStatePath(dir));
  if (!read.ok) return undefined;
  try {
    const value: unknown = JSON.parse(read.text);
    if (typeof value !== "object" || value === null || !("pid" in value) || !("state" in value)) return undefined;
    const { pid, state } = value;
    if (typeof pid !== "number" || !Number.isInteger(pid) || !(TELEGRAM_TICK_STATES as readonly unknown[]).includes(state)) return undefined;
    return { pid, state: state as TelegramTick["state"] };
  } catch {
    return undefined;
  }
}

function removeTelegramRuntimeIfOwnedBy(dir: string | undefined, pid: number): void {
  if (readTelegramRuntime(dir)?.pid !== pid) return;
  try {
    unlinkSync(assistantTelegramStatePath(dir));
  } catch {
    // Already gone.
  }
}

interface TelegramRuntime {
  bot: BotApi;
  started: Extract<ReturnType<typeof startTelegramPoller>, { ok: true }>;
}

export interface AssistantStatusOptions {
  dir?: string;
  isAlive?: (pid: number) => boolean;
  /** Seams for the session feed; `dir` is filled in from the option above. */
  feed?: SessionFeedDeps;
  /** When given, `status` also resolves the model each tier would use right now. */
  models?: AssistantModelDeps;
}

export interface AssistantStatus {
  running: boolean;
  /** The live process pid, or null when nothing is running. */
  pid: number | null;
  sessions: FeedRow[];
  sources: FeedSourceReport[];
  sourcesCovered: FeedSource[];
  pending: AssistantRequest[];
  /** Whether the assistant's own Telegram bot is set up. `not-configured` means it is idle on Telegram. */
  telegram: TelegramStatus;
  models?: { light: AssistantModelResolution; standard: AssistantModelResolution };
}

function runningPid(dir: string | undefined, isAlive: (pid: number) => boolean): number | null {
  const pid = readPid(assistantPidPath(dir));
  return Number.isInteger(pid) && isAlive(pid) ? pid : null;
}

/**
 * Whether a relayed request can reach the operator now (flow 541, R22): the assistant process is running for
 * this directory and that process reports its own Telegram loop `active` (review r1 F-016). Configured files
 * are not enough: a loop that is not running, lost its lock, or ended on a conflict posts nothing. Anything
 * unreadable counts as unavailable, so the chat card alone decides (R6).
 */
export function assistantRelayAvailable(dir?: string, isAlive: (pid: number) => boolean = processIsAlive): boolean {
  try {
    const pid = runningPid(dir, isAlive);
    if (pid === null) return false;
    const runtime = readTelegramRuntime(dir);
    return runtime !== undefined && runtime.pid === pid && runtime.state === "active";
  } catch {
    // An unreadable pid or config file: nobody is there to post the request, so the relay stays out of the race.
    return false;
  }
}

/** Read-only snapshot: is it running, which sessions it sees, from which sources, and what is pending. */
export async function assistantStatus(options: AssistantStatusOptions = {}): Promise<AssistantStatus> {
  const pid = runningPid(options.dir, options.isAlive ?? processIsAlive);
  const feed = await listLiveSessions({ ...(options.dir === undefined ? {} : { dir: options.dir }), ...options.feed });
  const status: AssistantStatus = {
    running: pid !== null,
    pid,
    sessions: feed.sessions,
    sources: feed.sources,
    sourcesCovered: feed.sourcesCovered,
    pending: listPending(options.dir),
    telegram: telegramStatus(options.dir),
  };
  if (options.models !== undefined) {
    const modelDeps = { ...(options.dir === undefined ? {} : { dir: options.dir }), ...options.models };
    status.models = { light: await resolveAssistantModel("light", modelDeps), standard: await resolveAssistantModel("standard", modelDeps) };
  }
  return status;
}

export interface SpawnedChild {
  pid?: number | undefined;
  unref(): void;
}

export type SpawnFn = (command: string, args: readonly string[], options: { detached: boolean; stdio: "ignore"; env: NodeJS.ProcessEnv }) => SpawnedChild;

const defaultSpawn: SpawnFn = (command, args, options) => nodeSpawn(command, [...args], options);

export interface StartAssistantOptions {
  dir?: string;
  isAlive?: (pid: number) => boolean;
  spawn?: SpawnFn;
  /** The keryx CLI entry the child runs. Default: the entry of the current process. */
  entry?: string;
  /** Wait this long for the child to write its pid file. 0 (default) returns as soon as it is spawned. */
  readyTimeoutMs?: number;
}

export type StartAssistantResult =
  | { ok: true; pid: number }
  | { ok: false; reason: "already-running"; pid: number }
  | { ok: false; reason: "spawn-failed" | "not-ready"; detail?: string; pid?: number };

/** Start the assistant as a detached child. Refuses when one is already running for this directory. */
export async function startAssistant(options: StartAssistantOptions = {}): Promise<StartAssistantResult> {
  const isAlive = options.isAlive ?? processIsAlive;
  const existing = runningPid(options.dir, isAlive);
  if (existing !== null) return { ok: false, reason: "already-running", pid: existing };

  const entry = options.entry ?? process.argv[1];
  const args = [...(entry === undefined ? [] : [entry]), "assistant", "run", ...(options.dir === undefined ? [] : ["--dir", options.dir])];
  let child: SpawnedChild;
  try {
    child = (options.spawn ?? defaultSpawn)(process.execPath, args, { detached: true, stdio: "ignore", env: process.env });
  } catch (error) {
    return { ok: false, reason: "spawn-failed", detail: error instanceof Error ? error.message : String(error) };
  }
  child.unref();
  const pid = child.pid;
  if (pid === undefined) return { ok: false, reason: "spawn-failed", detail: "the child has no pid" };

  const waitMs = options.readyTimeoutMs ?? 0;
  if (waitMs > 0) {
    const endsAt = Date.now() + waitMs;
    while (readPid(assistantPidPath(options.dir)) !== pid) {
      if (Date.now() >= endsAt) return { ok: false, reason: "not-ready", pid };
      await sleep(25, undefined);
    }
  }
  return { ok: true, pid };
}

export interface StopAssistantOptions {
  dir?: string;
  isAlive?: (pid: number) => boolean;
  kill?: (pid: number, signal: "SIGTERM") => void;
  timeoutMs?: number;
  pollMs?: number;
}

export type StopAssistantResult =
  | { ok: true; stopped: boolean; pid: number | null }
  | { ok: false; reason: "timeout" | "signal-failed"; pid: number };

/** Signal the running assistant with SIGTERM and wait for it to exit. Never escalates to SIGKILL. */
export async function stopAssistant(options: StopAssistantOptions = {}): Promise<StopAssistantResult> {
  const isAlive = options.isAlive ?? processIsAlive;
  const pid = runningPid(options.dir, isAlive);
  if (pid === null) {
    // A crashed process leaves its files behind; remove the ones that name a dead pid.
    const stale = readPid(assistantPidPath(options.dir));
    if (Number.isInteger(stale)) {
      removeIfOwnedBy(assistantPidPath(options.dir), stale);
      removeIfOwnedBy(assistantLockPath(options.dir), stale);
    }
    return { ok: true, stopped: false, pid: null };
  }
  try {
    (options.kill ?? ((target, signal) => process.kill(target, signal)))(pid, "SIGTERM");
  } catch {
    return { ok: false, reason: "signal-failed", pid };
  }
  const endsAt = Date.now() + (options.timeoutMs ?? 10_000);
  while (isAlive(pid)) {
    if (Date.now() >= endsAt) return { ok: false, reason: "timeout", pid };
    await sleep(options.pollMs ?? 50, undefined);
  }
  return { ok: true, stopped: true, pid };
}
