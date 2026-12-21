// What the running assistant says about its own Telegram loop, and the probe that reads it (flow 541 R22,
// review r1 F-053).
//
// The detached assistant process writes `telegram-state.json` next to `assistant.pid`; a chat session asks
// `assistantRelayAvailable` whether a relayed request can reach the operator now. The probe needs only the
// pid file and that state file, so it lives here and not in `process.ts`, whose runner pulls in the lock
// files, the poller and the escalation step a session has no use for.

import { spawnSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantPidPath, assistantTelegramStatePath } from "./paths";

/**
 * Where the Telegram side of the assistant stands. `not-configured` means the assistant is idle on Telegram; `same-bot`,
 * that the remote hub on this machine already uses the bot, so it is not polled here.
 */
export type TelegramLoopState = "not-configured" | "invalid" | "lock-held" | "same-bot" | "active" | "conflict";

export const TELEGRAM_TICK_STATES: readonly TelegramLoopState[] = ["not-configured", "invalid", "lock-held", "same-bot", "active", "conflict"];

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists and belongs to somebody else.
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

/** The command line `ps` shows for `pid`: undefined when `ps` cannot be run here, "" when no such process exists. */
export function processCommandLine(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 });
    if (ps.error !== undefined) return undefined;
    // ps exits 1 when the pid names no process.
    return ps.status === 0 ? ps.stdout.trim() : "";
  } catch {
    return undefined;
  }
}

/** A command line that runs the assistant: keryx (or bun running it) with the `assistant run` verb, as `startAssistant` spawns it. */
export function isAssistantCommand(command: string): boolean {
  return /keryx|bun/i.test(command) && /(^|\s)assistant\s+run(\s|$)/.test(command);
}

/**
 * Whether the pid a pid or lock file names is an assistant process that still runs (review S-05). A pid alone is not
 * enough: after a crash the OS may give the same pid to an unrelated process, which `stop` would then signal and a
 * new start would wait on forever. So the process's command line must be the assistant's. Where `ps` cannot be run
 * (Windows) liveness is all there is to go by.
 */
export function assistantProcessIsAlive(pid: number, commandLine: (pid: number) => string | undefined = processCommandLine): boolean {
  if (!processIsAlive(pid)) return false;
  const command = commandLine(pid);
  return command === undefined || isAssistantCommand(command);
}

export function parsePid(text: string): number {
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : Number.NaN;
}

/** The pid a pid or lock file holds, or NaN when it is absent or does not hold one. */
export function readPid(file: string): number {
  const read = readConfigFile(file);
  return read.ok ? parsePid(read.text) : Number.NaN;
}

/** The pid in `assistant.pid` when that process is alive, or null. */
export function runningPid(dir: string | undefined, isAlive: (pid: number) => boolean): number | null {
  const pid = readPid(assistantPidPath(dir));
  return Number.isInteger(pid) && isAlive(pid) ? pid : null;
}

/** What the running assistant's Telegram loop is doing, as that process last wrote it. */
export interface TelegramRuntimeState {
  pid: number;
  state: TelegramLoopState;
}

export function writeTelegramRuntime(dir: string | undefined, runtime: TelegramRuntimeState): void {
  writeOwnerOnlyFileAtomic(assistantTelegramStatePath(dir), `${JSON.stringify(runtime)}\n`);
}

/** The state file, or undefined when it is absent or not one this module wrote. */
export function readTelegramRuntime(dir: string | undefined): TelegramRuntimeState | undefined {
  const read = readConfigFile(assistantTelegramStatePath(dir));
  if (!read.ok) return undefined;
  try {
    const value: unknown = JSON.parse(read.text);
    if (typeof value !== "object" || value === null || !("pid" in value) || !("state" in value)) return undefined;
    const { pid, state } = value;
    if (typeof pid !== "number" || !Number.isInteger(pid) || !(TELEGRAM_TICK_STATES as readonly unknown[]).includes(state)) return undefined;
    return { pid, state: state as TelegramLoopState };
  } catch {
    return undefined;
  }
}

export function removeTelegramRuntimeIfOwnedBy(dir: string | undefined, pid: number): void {
  if (readTelegramRuntime(dir)?.pid !== pid) return;
  try {
    unlinkSync(assistantTelegramStatePath(dir));
  } catch {
    // Already gone.
  }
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
