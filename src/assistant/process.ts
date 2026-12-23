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
import { closeSync, linkSync, openSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import type { BotApi } from "../remote/types";
import { addressBookEnabled, startAddressBookRefresher } from "./address-book";
import { createAssistantProvider, type AnswerProvider } from "./answer-provider";
import { listPending, recoverPending } from "./broker";
import { readLiveTelegram, startTelegramPoller } from "./callbacks";
import { currentDeadlineMs, loadAssistantConfig } from "./config";
import { createDigestClock, type DigestClock, type DigestClockOptions } from "./digest-clock";
import { chatListening, flushAccepted, flushDrivenSessions, flushMirror, flushVoice } from "./chat-mailbox";
import { heldForAssistant } from "./assistant-hold";
import { createDoneCardPublisher } from "./done-card";
import { createErrandBook } from "./errand-book";
import { createErrandPublisher } from "./errand-publisher";
import { type ErrandDeps, errandsEnabled } from "./errands";
import { createLimitGuard, type LimitGate, type LimitGuard } from "./limit-guard";
import type { LimitDeps } from "./limits";
import { closeGoneTopics, GONE_CHECK_MS } from "./topic-cleanup";
import { ensureWriteHerePinned } from "./telegram-topic";
import { createTurnStatusPublisher } from "./turn-status-message";
import type { VoiceDeps } from "./voice";
import { escalatePending, type EscalationReport } from "./escalation";
import { resolveAssistantModel, type AssistantModelDeps, type AssistantModelResolution } from "./model-tier";
import { assistantLockPath, assistantPidPath, ensureAssistantDir } from "./paths";
import { openAssistantLog } from "./log-file";
import { dropOrphaned, isOrphaned } from "./stale";
import { assistantSwitchOn } from "./switches";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { listLiveSessions, type FeedRow, type FeedSource, type FeedSourceReport, type SessionFeedDeps } from "./session-feed";
import { loadAssistantBot, telegramStatus, type TelegramStatus } from "./telegram-config";
import {
  assistantProcessIsAlive,
  assistantRelayAvailable,
  parsePid,
  processIsAlive,
  readPid,
  removeTelegramRuntimeIfOwnedBy,
  runningPid,
  writeTelegramRuntime,
  type TelegramLoopState,
} from "./telegram-runtime";
import type { AssistantRequest } from "./types";
import { selfEntryArgs } from "../lib/self-invocation";

// The relay probe and the pid and state files live in ./telegram-runtime, which a chat session can import
// without the runner; they stay importable from here for the callers that already do.
export { assistantRelayAvailable, processIsAlive };

export const DEFAULT_POLL_MS = 1_000;
/** How long a Telegram loop that met a 409 (another consumer of the token) waits before it tries to poll again. */
export const CONFLICT_RETRY_MS = 60_000;
/** A lock file with no readable pid younger than this is somebody mid-write, not a corpse. */
const EMPTY_LOCK_GRACE_MS = 5_000;

/**
 * The loop's pause between polls, cut short by `wake` (a request settled in another process): the Telegram card follows
 * the record at once instead of at the next poll. A wake while the loop is busy makes the next pause zero.
 */
export function createWakeableSleep(): { sleep(ms: number, signal: AbortSignal | undefined): Promise<void>; wake(): void } {
  let woken = false;
  let endCurrent: (() => void) | undefined;
  return {
    sleep(ms, signal) {
      if (woken || signal?.aborted === true) {
        woken = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          if (endCurrent === finish) endCurrent = undefined;
          resolve();
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener("abort", finish, { once: true });
        endCurrent = finish;
      });
    },
    wake() {
      if (endCurrent !== undefined) endCurrent();
      else woken = true;
    },
  };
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
  state: TelegramLoopState;
  detail?: string;
  /** What the escalation step did this poll. */
  escalation?: EscalationReport;
  /** Request ids closed because their deadline passed with no press. */
  expired?: string[];
  /** Rows of the assistant's own chat whose message the sweep edited into its final state this poll. */
  settledInChat?: string[];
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
  /** Test seam: replaces the `kesha` process that transcribes voice notes and speaks recaps. */
  voice?: VoiceDeps;
  /** How long a tick waits for the pinned "write here" message before going on without it. Default `PIN_WAIT_MS`. */
  pinWaitMs?: number;
  /** How long the Telegram loop stays stopped after a 409 before it polls again. Default `CONFLICT_RETRY_MS`. */
  conflictRetryMs?: number;
  /**
   * The assistant service (ADR-0002, `KERYX_ASSISTANT_SERVICE=1`): the chat this process hosts, started once the lock is
   * held and stopped before the Telegram loop. It supervises its own chat process, so starting it does not wait for the
   * chat, and the Telegram loop runs whether or not the chat is up. Composed by the caller (src/acp/assistant-service.ts),
   * so this module imports no ACP code. Absent: the chat is Keryx Desktop's, as before.
   */
  chatHost?: (limits: LimitGate) => ChatHost;
  /** The daily limit's seams (ADR-0006 §3). */
  limits?: Pick<LimitDeps, "now" | "env" | "dataDir">;
  /**
   * The project address book (ADR-0005), kept fresh while this process runs. Started once the lock is held, stopped on
   * the way out. Absent: started when the `addressBook` switch is on, else not at all. A test passes its own.
   */
  addressBook?: () => { stop(): Promise<void> };
  /** The daily digest's clock seams (AV-5.3). */
  digest?: Pick<DigestClockOptions, "now" | "timeZone" | "read">;
  /** The errands' seams (ADR-0006): the environment that turns them on, their clock and the ledger's folder. */
  errands?: Omit<ErrandDeps, "dir">;
}

/** The chat this process hosts. */
export interface ChatHost {
  stop(): Promise<void>;
  /** Shows a line in the attached apps; false when none is attached. */
  notice?(text: string): boolean;
}

/** The most a tick waits for the pinned "write here" message; a slower one finishes in the background. */
export const PIN_WAIT_MS = 5_000;
/** How long a stop waits for a daily digest that is being sent. */
const DIGEST_STOP_WAIT_MS = 5_000;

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
  // Session pids are judged by liveness; a lock holder must also still be an assistant process (pid reuse, S-05).
  const isAlive = options.isAlive ?? processIsAlive;
  const holderAlive = options.isAlive ?? assistantProcessIsAlive;
  const lock = acquireLock(options.dir, pid, holderAlive);
  if (!lock.ok) {
    return lock.holderPid > 0 ? { ok: false, reason: "already-running", pid: lock.holderPid } : { ok: false, reason: "lock-failed" };
  }

  const pollMs = Math.max(1, options.pollMs ?? DEFAULT_POLL_MS);
  let ticks = 0;
  /** When topics of gone projects were last looked for (closeGoneTopics). */
  let lastGoneCheck = 0;
  /** The topics whose project folder the last gone check found missing: a second miss in a row retires them. */
  const missingFolders = new Set<string>();
  /** The pinned "write here" message in flight, if any: one at a time, and a tick never waits on it for long. */
  let pinning: Promise<void> | undefined;
  let telegram: TelegramRuntime | undefined;
  let telegramBase: TelegramTick = { state: "not-configured" };
  let reportedState: TelegramTick["state"] | undefined;
  let chat: ChatHost | undefined;
  let limits: LimitGuard | undefined;
  let addressBook: { stop(): Promise<void> } | undefined;
  /** Pauses between polls; a request settled in another process ends the pause (AV-2.3). */
  const pause = createWakeableSleep();
  let stopFollowing: (() => void) | undefined;
  let digest: DigestClock | undefined;
  try {
    writeOwnerOnlyFileAtomic(assistantPidPath(options.dir), `${pid}\n`);
    addressBook =
      options.addressBook?.() ??
      (addressBookEnabled(process.env, options.dir) ? startAddressBookRefresher(options.dir === undefined ? {} : { dir: options.dir }) : undefined);

    const errands: ErrandDeps = { dir: options.dir, ...options.errands };
    const errandsOn = errandsEnabled(errands.env ?? process.env);
    /** The errands as their own limits need them (ADR-0006 S5). With errands off the chat has no tool to go on with one. */
    const errandBook = createErrandBook(errands, options.onTelegramEvent, () => errandsOn && (options.chatHost !== undefined || chatListening(options.dir)));
    // The request journal, followed: a session's process settling a record a Telegram card shows wakes the loop, and a
    // press reads the record fresh from it. It writes only the records of the done cards, of the errands' idle cards and of
    // the limits' cards, which it opens itself (done-card.ts, errand-publisher.ts, limit-guard.ts); every other record
    // is its session's (ADR-0001, slice 3).
    const requests = RequestRegistry.load(fileRequestStore(options.dir), {
      onJournalError: (message) => options.onTelegramEvent?.("request-journal", message),
    }).registry;
    requests.subscribe((event) => {
      if (event.type === "settled") pause.wake();
    });
    stopFollowing = requests.follow();
    limits = createLimitGuard({
      errands: errandBook,
      errandsOn,
      ...(options.dir === undefined ? {} : { dir: options.dir }),
      ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
      ...options.limits,
      registry: requests,
    });
    chat = options.chatHost?.(limits);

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
        telegramBase = { state: bot.reason, detail: bot.detail };
        return;
      }
      const started = startTelegramPoller({
        bot: bot.bot,
        telegram: liveTelegram,
        deadlineMs: liveDeadlineMs,
        pid,
        isAlive,
        lockIsAlive: holderAlive,
        ...(options.dir === undefined ? {} : { dir: options.dir }),
        ...(options.telegramTimeoutSec === undefined ? {} : { timeoutSec: options.telegramTimeoutSec }),
        ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
        ...(options.voice === undefined ? {} : { voice: options.voice }),
        ...(options.chatHost === undefined ? {} : { chatService: true }),
        requests,
        errands,
        // A conflict is published when the poller meets it, not when the tick that is running ends (review r2 F-022).
        // Nothing else is: whether Telegram is configured and readable is the tick's to say, and a `running` from the
        // poller (start, a failed cycle, a recovery) must not overwrite a tick that found nothing is posted.
        onStatus: (status) => {
          if (status.state === "conflict") reportTelegramState("conflict");
        },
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
    /** The live status message of each assistant-chat turn (turn-status-message.ts). */
    const turnStatus = createTurnStatusPublisher();
    /** The cards of driven turns that ended (done-card.ts). */
    const doneCards = createDoneCardPublisher();
    /** The errands' reports and idle cards (errand-publisher.ts); undefined with errands off: nothing is read. */
    const errandPublisher = errandsOn ? createErrandPublisher() : undefined;
    const digestClock = createDigestClock({
      ...(errandsOn ? { errands: errandBook } : {}),
      isAlive,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.dir === undefined ? {} : { dir: options.dir }),
      ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
      ...options.digest,
    });
    digest = digestClock;
    const provider = options.provider ?? createAssistantProvider({ ...(options.dir === undefined ? {} : { dir: options.dir }), isStopped: aborted });

    /** Since when the Telegram loop has been stopped by a 409; it is started again after `CONFLICT_RETRY_MS`. */
    let conflictSince: number | undefined;
    while (!aborted()) {
      if (telegram !== undefined && telegram.started.poller.status().state === "conflict") {
        conflictSince ??= Date.now();
        if (Date.now() - conflictSince >= (options.conflictRetryMs ?? CONFLICT_RETRY_MS)) {
          // The other consumer may have gone: release the poller lock and connect afresh below.
          conflictSince = undefined;
          const ended = telegram;
          telegram = undefined;
          await ended.started.stop();
          options.onTelegramEvent?.("conflict-retry", "");
        }
      } else {
        conflictSince = undefined;
      }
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
        const recovered = recoverPending(options.dir);
        const { malformed } = recovered;
        // Without a Telegram side nothing else closes the rows of a session that died; with one, the sweep and the
        // escalation step do, and take the buttons away.
        const rows = telegram === undefined ? recovered.rows.filter((row) => !(isOrphaned(row, isAlive) && dropOrphaned(row, options.dir))) : recovered.rows;
        tick = { at: new Date().toISOString(), pending: rows, malformed, recovered: first, telegram: telegramBase };
      } catch (error) {
        tick = { at: new Date().toISOString(), pending: [], malformed: [], recovered: first, error: error instanceof Error ? error.message : String(error), telegram: telegramBase };
      }
      if (telegram !== undefined && tick.error === undefined) {
        try {
          const current = liveTelegram();
          // The topics of newly driven sessions first, so a card of such a session already finds its topic.
          if (current !== undefined) {
            await flushDrivenSessions({
              bot: telegram.bot,
              telegram: current,
              ...(options.dir === undefined ? {} : { dir: options.dir }),
              ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
            });
          }
          const escalation =
            current === undefined
              ? undefined
              : await escalatePending({
                  bot: telegram.bot,
                  telegram: current,
                  provider,
                  deadlineMs: liveDeadlineMs(),
                  isStopped: aborted,
                  isAlive,
                  // Only while there is a chat to answer; its turn, or the hold running out, brings the card.
                  heldForAssistant: (row, deadlineMs, now) =>
                    (options.chatHost !== undefined || chatListening(options.dir)) && heldForAssistant(row, { deadlineMs, now, ...(options.dir === undefined ? {} : { dir: options.dir }) }),
                  approvalCard: assistantSwitchOn("approvalCard", process.env, options.dir),
                  ...(options.dir === undefined ? {} : { dir: options.dir }),
                  ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
                });
          // A card closed elsewhere before the sweep ever saw it pending still has its buttons taken away.
          if (escalation !== undefined) telegram.started.handler.watch(escalation.sent);
          if (current !== undefined) {
            // After the cards: the pinned message is a convenience and must never hold a card back. A tick waits for it
            // a little (so it does not race the sends below for creating the topic) and then goes on without it.
            if (pinning === undefined) {
              const bot = telegram.bot;
              pinning = ensureWriteHerePinned(bot, options.dir, current)
                .then(() => undefined, (error: unknown) => {
                  options.onTelegramEvent?.("pin-failed", error instanceof Error ? error.message : String(error));
                })
                .finally(() => {
                  pinning = undefined;
                });
              let timer: ReturnType<typeof setTimeout> | undefined;
              await Promise.race([pinning, new Promise<void>((resolve) => { timer = setTimeout(resolve, options.pinWaitMs ?? PIN_WAIT_MS); })]);
              clearTimeout(timer);
            }
            const topicDeps = {
              bot: telegram.bot,
              telegram: current,
              ...(options.dir === undefined ? {} : { dir: options.dir }),
              ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }),
            };
            // A reply waits for the status message of its turn; the status of a typed turn answers the "You · in the
            // app" message, which the first flush posts. So: the chat's lines, the turns' statuses, then the replies.
            const mirrorDeps = { ...topicDeps, holdTurn: (turnId: string) => turnStatus.holdTurn(options.dir, turnId) };
            await flushMirror(mirrorDeps);
            await turnStatus.flush(topicDeps);
            await flushMirror(mirrorDeps);
            await flushAccepted(topicDeps);
            // A card that cannot be posted must not keep the rest of the tick, the sweep included, from running.
            await doneCards.flush({ ...topicDeps, registry: requests }).catch((error: unknown) => {
              options.onTelegramEvent?.("done-card-flush-failed", error instanceof Error ? error.message : String(error));
            });
            await errandPublisher?.flush({ bot: telegram.bot, telegram: current, registry: requests, errands, ...(options.onTelegramEvent === undefined ? {} : { onEvent: options.onTelegramEvent }) }).catch((error: unknown) => {
              options.onTelegramEvent?.("errand-flush-failed", error instanceof Error ? error.message : String(error));
            });
            // Not awaited: project folders that do not answer can hold its reads for seconds, and the sweep and the
            // cards must not wait for them. One runs at a time, and it never throws.
            void digestClock.tick({ bot: telegram.bot, telegram: current });
            // After the text of the reply, so the voice note and its quote follow what they retell.
            // Not awaited: a synthesis can take minutes, and the sweep and the poll must not wait for it.
            // flushVoice is single-flight, so a tick that finds one running skips it.
            // Topics whose project folder is gone: renamed "(gone)" and closed, at most every few minutes.
            if (Date.now() - lastGoneCheck >= GONE_CHECK_MS) {
              lastGoneCheck = Date.now();
              await closeGoneTopics({ ...topicDeps, missing: missingFolders });
            }
            void flushVoice({ ...topicDeps, ...(options.voice === undefined ? {} : { voice: options.voice }) }).catch((error: unknown) => {
              options.onTelegramEvent?.("voice-flush-failed", error instanceof Error ? error.message : String(error));
            });
          }
          const swept = await telegram.started.handler.sweep();
          const poller = telegram.started.poller.status();
          tick.telegram =
            current === undefined
              ? { state: "not-configured", detail: "telegram.chatId and telegram.allowedUserIds cannot be read now; nothing is posted and no press counts", expired: swept.expired, settledInChat: swept.settledInChat }
              : {
                  state: poller.state === "conflict" ? "conflict" : "active",
                  ...(poller.reason === undefined ? {} : { detail: poller.reason }),
                  ...(escalation === undefined ? {} : { escalation }),
                  expired: swept.expired,
                  settledInChat: swept.settledInChat,
                };
        } catch (error) {
          tick.error = error instanceof Error ? error.message : String(error);
        }
      }
      // With or without Telegram: the warning also goes to an attached Keryx Desktop, and an answer given there counts.
      const reachable = telegram === undefined || tick.error !== undefined ? undefined : liveTelegram();
      await limits
        .tick({
          ...(telegram === undefined || reachable === undefined ? {} : { telegram: { bot: telegram.bot, telegram: reachable, ...(options.dir === undefined ? {} : { dir: options.dir }) } }),
          ...(chat?.notice === undefined ? {} : { notice: chat.notice }),
        })
        .catch((error: unknown) => options.onTelegramEvent?.("limit-tick-failed", error instanceof Error ? error.message : String(error)));
      // A poll that failed before Telegram ran says nothing about it being live.
      reportTelegramState(tick.error === undefined ? (tick.telegram?.state ?? "not-configured") : "not-configured");
      ticks += 1;
      options.onTick?.(tick);
      await pause.sleep(pollMs, options.signal);
    }
    return { ok: true, ticks };
  } finally {
    stopFollowing?.();
    // A digest being sent has its day marked already: cut here, it would be lost.
    await digest?.settle(DIGEST_STOP_WAIT_MS);
    // The hosted chat first: a turn it ends may still mirror a line, which the next run posts.
    await chat?.stop().catch(() => undefined);
    limits?.dispose();
    await addressBook?.stop().catch(() => undefined);
    // Then the Telegram loop: it holds its own lock, and no press may land after this process is gone.
    await telegram?.started.stop();
    removeTelegramRuntimeIfOwnedBy(options.dir, pid);
    removeIfOwnedBy(assistantPidPath(options.dir), pid);
    removeIfOwnedBy(assistantLockPath(options.dir), pid);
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

/** Read-only snapshot: is it running, which sessions it sees, from which sources, and what is pending. */
export async function assistantStatus(options: AssistantStatusOptions = {}): Promise<AssistantStatus> {
  const pid = runningPid(options.dir, options.isAlive ?? assistantProcessIsAlive);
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

export type SpawnFn = (command: string, args: readonly string[], options: { detached: boolean; stdio: "ignore" | ["ignore", "ignore", number]; env: NodeJS.ProcessEnv }) => SpawnedChild;

const defaultSpawn: SpawnFn = (command, args, options) => nodeSpawn(command, [...args], options);

export interface StartAssistantOptions {
  dir?: string;
  isAlive?: (pid: number) => boolean;
  spawn?: SpawnFn;
  /** The keryx CLI entry the child runs. Default: the entry of the current process. */
  entry?: string;
  /** Wait this long for the child to write its pid file. 0 (default) returns as soon as it is spawned. */
  readyTimeoutMs?: number;
  /** Start it through the system instead (autostart). Resolves false when that does not apply, and the child is spawned. */
  startElsewhere?: () => Promise<boolean>;
}

export type StartAssistantResult =
  | { ok: true; pid: number }
  | { ok: false; reason: "already-running"; pid: number }
  | { ok: false; reason: "spawn-failed" | "not-ready"; detail?: string; pid?: number };

/** The pid of the running assistant, waiting up to `waitMs` for one to come up; null when none did. */
export async function waitForAssistant(dir: string | undefined, waitMs: number, isAlive: (pid: number) => boolean = assistantProcessIsAlive): Promise<number | null> {
  const endsAt = Date.now() + waitMs;
  for (;;) {
    const pid = runningPid(dir, isAlive);
    if (pid !== null || Date.now() >= endsAt) return pid;
    await sleep(50, undefined);
  }
}

/** Start the assistant as a detached child. Refuses when one is already running for this directory. */
export async function startAssistant(options: StartAssistantOptions = {}): Promise<StartAssistantResult> {
  const isAlive = options.isAlive ?? assistantProcessIsAlive;
  const existing = runningPid(options.dir, isAlive);
  if (existing !== null) return { ok: false, reason: "already-running", pid: existing };

  if (await options.startElsewhere?.()) {
    const pid = await waitForAssistant(options.dir, options.readyTimeoutMs ?? 0, isAlive);
    return pid === null ? { ok: false, reason: "not-ready" } : { ok: true, pid };
  }

  const entry = options.entry ?? process.argv[1];
  // Without the safe flags the child re-execs itself (src/lib/safe-exec.ts), and the process that writes the
  // pid file is then not the one spawned here. A compiled binary gets neither the flags nor an entry.
  const args = [...selfEntryArgs(entry, SAFE_BUN_SPAWN_ARGS), "assistant", "run", ...(options.dir === undefined ? [] : ["--dir", options.dir])];
  // What it writes to standard error goes to its log; with no log it still starts.
  let log: number | undefined;
  try {
    log = openSync(openAssistantLog(options.dir), "a");
  } catch {
    log = undefined;
  }
  let child: SpawnedChild;
  try {
    child = (options.spawn ?? defaultSpawn)(process.execPath, args, { detached: true, stdio: log === undefined ? "ignore" : ["ignore", "ignore", log], env: process.env });
  } catch (error) {
    return { ok: false, reason: "spawn-failed", detail: error instanceof Error ? error.message : String(error) };
  } finally {
    if (log !== undefined) closeSync(log);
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

/**
 * Signal the running assistant with SIGTERM and wait for it to exit. Never escalates to SIGKILL. The pid file's process
 * is signalled only while its command line is still the assistant's: a pid the OS gave to another program after a
 * crash is a stale file, removed, never signalled (S-05).
 */
export async function stopAssistant(options: StopAssistantOptions = {}): Promise<StopAssistantResult> {
  const isAlive = options.isAlive ?? assistantProcessIsAlive;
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
