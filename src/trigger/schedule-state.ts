// Flow 562 (AC8, AC10): the small per-schedule state the gate's once-per-interval fallback and the
// run report's once-per-block / once-per-interval notification rest on.
//
// Why a file of its own and not the run record: the run record (`runs.jsonl`) is appended by
// `../commands/trigger.ts` AFTER the per-schedule lock is released, and a failed append only warns.
// A limit decided from it can be re-opened by a second run that takes the free lock before the
// first run's record lands, by a failed append, or by a run that is killed mid-turn and never
// appends at all. This state is written atomically by the run itself WHILE it holds the
// per-schedule lock (`dispatch-schedule-<name>.lock`), and BEFORE the model turn starts or the
// notification is queued, so none of those gaps can re-allow a fallback or a second notification.
//
// It lives beside that lock in the self-ignoring `.metaproject/data/.locks/` (the lock itself is a
// directory that is moved aside when judged stale, so nothing is kept inside it). Reading it is
// one small file, not the whole project-wide run history.
//
// Fail closed: a state file that exists but cannot be read or parsed is `unreadable`, and the
// callers then start no fallback and send no notification (the limit cannot be checked).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { isNotFound, writeFileAtomic } from "../lib/fs";
import { keryxLocksDir } from "../lib/maintenance-lock";
import { parseGateSeen, type GateSeen } from "./gate-seen";

export interface ScheduleNotificationState {
  /** sha256 (hex) of the block last handed to delivery; absent once a later run reported it was not blocked. */
  readonly blockKey?: string;
  /** When that notification was handed to delivery (ISO-8601): the rate limit's clock. */
  readonly at: string;
}

export interface ScheduleRunState {
  readonly version: 1;
  /** When the gate's last FALLBACK full run was started (ISO-8601). */
  readonly lastFallbackAt?: string;
  readonly lastNotification?: ScheduleNotificationState;
  /** An `onlyNew` gate's memory of the items it last printed (`./gate-seen.ts`). */
  readonly gateSeen?: GateSeen;
}

export type ScheduleStateRead =
  | { readonly state: "present"; readonly value: ScheduleRunState }
  | { readonly state: "absent" }
  | { readonly state: "unreadable"; readonly reason: string };

const BLOCK_KEY_SHAPE = /^[0-9a-f]{64}$/;

/** `<root>/.metaproject/data/.locks/dispatch-schedule-<name>.state.json`, beside the schedule's lock. */
export function scheduleStatePath(projectRoot: string, name: string): string {
  return path.join(keryxLocksDir(projectRoot), `dispatch-schedule-${name.replace(/[^A-Za-z0-9._-]/g, "_")}.state.json`);
}

function isIsoTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(new Date(value).getTime());
}

function parseState(text: string): ScheduleRunState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record["version"] !== 1) return undefined;
  const fallback = record["lastFallbackAt"];
  if (fallback !== undefined && !isIsoTime(fallback)) return undefined;
  const notification = record["lastNotification"];
  let lastNotification: ScheduleNotificationState | undefined;
  if (notification !== undefined) {
    if (typeof notification !== "object" || notification === null) return undefined;
    const n = notification as Record<string, unknown>;
    if (!isIsoTime(n["at"])) return undefined;
    const key = n["blockKey"];
    if (key !== undefined && (typeof key !== "string" || !BLOCK_KEY_SHAPE.test(key))) return undefined;
    lastNotification = { at: n["at"], ...(typeof key === "string" ? { blockKey: key } : {}) };
  }
  const gateSeen = record["gateSeen"] === undefined ? undefined : parseGateSeen(record["gateSeen"]);
  if (record["gateSeen"] !== undefined && gateSeen === undefined) return undefined;
  return {
    version: 1,
    ...(gateSeen !== undefined ? { gateSeen } : {}),
    ...(typeof fallback === "string" ? { lastFallbackAt: fallback } : {}),
    ...(lastNotification !== undefined ? { lastNotification } : {}),
  };
}

/** Read one schedule's state. The caller holds the per-schedule lock. */
export async function readScheduleState(projectRoot: string, name: string): Promise<ScheduleStateRead> {
  let text: string;
  try {
    text = await readFile(scheduleStatePath(projectRoot, name), "utf8");
  } catch (error) {
    if (isNotFound(error)) return { state: "absent" };
    return { state: "unreadable", reason: error instanceof Error ? error.message : String(error) };
  }
  const value = parseState(text);
  return value === undefined ? { state: "unreadable", reason: "the schedule's state file is malformed" } : { state: "present", value };
}

/** The state to build on: an absent file is an empty state. */
export function stateOrEmpty(read: ScheduleStateRead): ScheduleRunState {
  return read.state === "present" ? read.value : { version: 1 };
}

/**
 * Replace one schedule's state, atomically (temp file + rename). The caller holds the per-schedule
 * lock. Throws when the write fails; the caller then treats the limit as not recorded.
 */
export async function writeScheduleState(projectRoot: string, name: string, value: ScheduleRunState): Promise<void> {
  await writeFileAtomic(scheduleStatePath(projectRoot, name), `${JSON.stringify(value)}\n`);
}
