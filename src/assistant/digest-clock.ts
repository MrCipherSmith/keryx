// When the daily digest goes out (AV-5.3): once per local day, at or after `digest.time`, from the running assistant.
//
// Due is decided on the local wall clock ("it is 09:00 or later today, and today's digest has not gone out"), never by
// adding 24 hours: across a daylight-saving change the digest stays at the owner's 09:00, a time the change skips fires
// right after the gap, and a time it repeats fires once.
//
// `digest-state.json` in the assistant's folder survives a restart. The day is written BEFORE the message is sent, so an
// assistant that dies mid-send does not send it again; when the send fails for now (network, Telegram's server, a rate
// limit) the mark is taken back and it is tried again later. One case can still repeat a digest: Telegram took the
// message and the connection broke before its answer came, which looks like a network failure.
//
// `until` is where the last digest that went out ended, and the next one starts there: a 25-hour day, or an assistant
// that was off for a while, leaves no gap. The first start (no state file) counts from then on: installing or
// upgrading at noon does not send this morning's. So does a state that cannot be true: a damaged file, or one written
// under a clock that ran ahead. A file that is there and cannot be read now is neither: it is tried again later.
//
// `reported` remembers which damage earlier digests named, so a torn journal line is news once and not every day.

import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { type BotApi, isBotApiError, isRetryable } from "../remote/types";
import { loadAssistantConfig } from "./config";
import { type Digest, localStamp } from "./digest";
import { type DigestSourceOptions, type DigestWindow, readDigest } from "./digest-sources";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import type { AssistantTelegramConfig } from "./telegram-config";
import { sendToAssistantTopic } from "./telegram-topic";
import type { AssistantConfig } from "./types";

const DAY_MS = 24 * 60 * 60_000;
/** The longest window one digest covers, after the assistant was off for a while. */
export const DIGEST_WINDOW_MAX_MS = 7 * DAY_MS;
/** The most problem keys remembered; past this the oldest goes, and that damage would be named once more. */
const REPORTED_MAX = 500;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

export interface DigestState {
  /** The local day whose digest went out, had nothing to say, or was given up. */
  readonly day?: string;
  /** Where the last digest that went out, or had nothing to say, ended. */
  readonly until?: string;
  /** Counting starts here: a due time before it is not caught up. */
  readonly from: string;
  /** The digest was off when last looked at; turning it on counts from then. */
  readonly off?: true;
  /** The keys of the problems a digest already named. */
  readonly reported?: readonly string[];
}

export function digestStatePath(dir?: string): string {
  return path.join(assistantDirPath(dir), "digest-state.json");
}

/** The stored state; undefined when there is none or it is damaged (`onDamaged`). Throws when it cannot be read now. */
export function readDigestState(dir?: string, onDamaged?: () => void): DigestState | undefined {
  const read = readConfigFile(digestStatePath(dir));
  if (!read.ok) {
    if (isDefiniteAbsence(read.reason)) return undefined;
    throw new Error(`the digest state could not be read (${read.reason})`);
  }
  const state = parseDigestState(read.text);
  if (state === undefined) onDamaged?.();
  return state;
}

function parseDigestState(text: string): DigestState | undefined {
  try {
    const { day, until, from, off, reported } = (JSON.parse(text) ?? {}) as Record<string, unknown>;
    if (typeof from !== "string" || Number.isNaN(Date.parse(from))) return undefined;
    return {
      from,
      ...(typeof day === "string" ? { day } : {}),
      ...(typeof until === "string" && !Number.isNaN(Date.parse(until)) ? { until } : {}),
      ...(off === true ? { off } : {}),
      ...(Array.isArray(reported) ? { reported: reported.filter((key): key is string => typeof key === "string") } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether `state` was written under a clock that ran ahead: counting began in the future, or a day after tomorrow is
 * done. Tomorrow is possible, for a machine that has travelled west.
 */
function fromTheFuture(state: DigestState, now: Date, timeZone?: string): boolean {
  if (Date.parse(state.from) > now.getTime()) return true;
  const { day } = localStamp(now, timeZone);
  const tomorrow = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return state.day !== undefined && state.day > tomorrow;
}

/** The problem keys to remember after a digest: damage for good, a source that was missing only while it is. */
function reportedAfter(state: DigestState, digest: Digest): { reported?: readonly string[] } {
  const kept = (state.reported ?? []).filter((key) => key.startsWith("damage:"));
  const reported = [...new Set([...kept, ...digest.problems])].slice(-REPORTED_MAX);
  return reported.length === 0 ? {} : { reported };
}

/** Whether today's digest is due: past `time` on the local clock, not done today, and not before counting began. */
export function digestDue(state: DigestState, time: string, now: Date, timeZone?: string): boolean {
  const local = localStamp(now, timeZone);
  if (local.time < time || (state.day !== undefined && state.day >= local.day)) return false;
  const from = localStamp(new Date(state.from), timeZone);
  return `${from.day} ${from.time}` < `${local.day} ${time}`;
}

/** What a digest read at `now` covers: from where the last one ended, else the last 24 hours. */
export function digestWindow(state: DigestState | undefined, now: Date): DigestWindow {
  const at = now.getTime();
  const last = state?.until === undefined ? Number.NaN : Date.parse(state.until);
  return { since: new Date(last < at ? Math.max(last, at - DIGEST_WINDOW_MAX_MS) : at - DAY_MS), until: now };
}

export interface DigestClockOptions {
  readonly dir?: string;
  readonly isAlive?: (pid: number) => boolean;
  readonly onEvent?: (kind: string, detail: string) => void;
  /** The errands, for the line of those at their own limit; absent with errands off. */
  readonly errands?: DigestSourceOptions["errands"];
  /** Test seams. */
  readonly now?: () => Date;
  readonly timeZone?: string;
  readonly read?: (window: DigestWindow, reported: ReadonlySet<string>) => Promise<Digest>;
  /** The assistant is stopping: a digest still being read is dropped, one being sent is finished. */
  readonly signal?: AbortSignal;
}

export interface DigestTarget {
  readonly bot: BotApi;
  readonly telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
}

/** `refused`: Telegram will not take it, so today is given up and tomorrow's digest covers it. */
export type DigestTick = "idle" | "sent" | "quiet" | "retry" | "refused";

export interface DigestClock {
  /** The step the running assistant takes on each poll. Never throws; a failure is an event. One at a time: `idle` while one runs. */
  tick(target: DigestTarget): Promise<DigestTick>;
  /** Waits for a running step, `ms` at most. */
  settle(ms: number): Promise<void>;
}

export function createDigestClock(options: DigestClockOptions = {}): DigestClock {
  const { dir, timeZone } = options;
  const now = options.now ?? (() => new Date());
  const event = (kind: string, detail: unknown): void => options.onEvent?.(kind, detail instanceof Error ? detail.message : String(detail));
  const read =
    options.read ??
    ((window: DigestWindow, reported: ReadonlySet<string>) =>
      readDigest({
        ...window,
        reported,
        ...(dir === undefined ? {} : { dir }),
        ...(options.errands === undefined ? {} : { errands: options.errands }),
        ...(timeZone === undefined ? {} : { timeZone }),
        ...(options.isAlive === undefined ? {} : { isAlive: options.isAlive }),
      }));
  let state: DigestState | undefined;
  let failures = 0;
  let notBefore = 0;
  let failedAt = 0;
  let running: Promise<DigestTick> | undefined;

  /** Disk first: a mark that is not on disk is not relied on. */
  const save = (next: DigestState): void => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(digestStatePath(dir), `${JSON.stringify(next)}\n`);
    state = next;
  };
  const retryLater = (error: unknown): DigestTick => {
    const asked = isBotApiError(error) && error.kind === "rate-limited" ? (error.retryAfterSec ?? 0) * 1_000 : 0;
    failedAt = now().getTime();
    notBefore = failedAt + Math.max(asked, Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** failures));
    failures += 1;
    event("digest-failed", error);
    return "retry";
  };

  /** `work`, or undefined as soon as the assistant is stopping: a folder that hangs must not hold it. */
  const unlessStopping = async <T>(work: Promise<T>): Promise<T | undefined> => {
    const { signal } = options;
    if (signal === undefined) return work;
    let stop: (() => void) | undefined;
    const stopping = new Promise<undefined>((resolve) => {
      stop = () => resolve(undefined);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    try {
      return await Promise.race([stopping, work]);
    } finally {
      if (stop !== undefined) signal.removeEventListener("abort", stop);
      work.catch(() => undefined);
    }
  };

  const step = async (target: DigestTarget, settings: AssistantConfig["digest"]): Promise<DigestTick> => {
    const at = now();
    state ??= readDigestState(dir, () => event("digest-state-reset", "the digest state is damaged; counting starts again now"));
    if (state === undefined) {
      save({ from: at.toISOString(), ...(settings.enabled ? {} : { off: true }) });
      return "idle";
    }
    if (fromTheFuture(state, at, timeZone)) {
      event("digest-state-reset", "the digest state is ahead of the clock; counting starts again now");
      save({ from: at.toISOString(), ...(state.off === undefined ? {} : { off: state.off }), ...(state.reported === undefined ? {} : { reported: state.reported }) });
      return "idle";
    }
    if (!settings.enabled) {
      if (state.off !== true) save({ ...state, off: true });
      return "idle";
    }
    if (state.off === true) {
      const { off: _off, ...rest } = state;
      save({ ...rest, from: at.toISOString() });
      return "idle";
    }
    if (!digestDue(state, settings.time, at, timeZone)) return "idle";

    const before = state;
    const { day } = localStamp(at, timeZone);
    const digest = await unlessStopping(read(digestWindow(before, at), new Set(before.reported)));
    if (digest === undefined) return "idle";
    if (!digest.quiet) {
      // The day only, not `until`: if this process dies in the send, today is not sent twice, and tomorrow's digest
      // still covers what this one may not have delivered.
      save({ ...before, day });
      try {
        await sendToAssistantTopic({ ...target, ...(dir === undefined ? {} : { dir }) }, { text: digest.text });
      } catch (error) {
        if (isRetryable(error)) {
          save(before);
          return retryLater(error);
        }
        failures = 0;
        event("digest-refused", error);
        return "refused";
      }
    }
    failures = 0;
    const { reported: _reported, ...rest } = before;
    save({ ...rest, day, until: at.toISOString(), ...reportedAfter(before, digest) });
    return digest.quiet ? "quiet" : "sent";
  };

  const attempt = async (target: DigestTarget): Promise<DigestTick> => {
    const at = now().getTime();
    // A clock that was moved back must not hold the retry until the time it once showed.
    if (at < notBefore && at >= failedAt) return "idle";
    try {
      const config = loadAssistantConfig(dir);
      return config.ok ? await step(target, config.config.digest) : "idle";
    } catch (error) {
      return retryLater(error);
    }
  };

  return {
    async tick(target) {
      if (running !== undefined) return "idle";
      running = attempt(target);
      try {
        return await running;
      } finally {
        running = undefined;
      }
    },
    async settle(ms) {
      if (running === undefined) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([running, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
      clearTimeout(timer);
    },
  };
}
