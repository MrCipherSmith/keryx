import { sanitizeForDisplay } from "../lib/project-registry";
import { ForwardingBotApi } from "./forwarding-bot-api";
import type { DesktopOwner, RegisterBody } from "./protocol";
// The serve-side remote-control hub (flow 376, block 1).
//
// Owns the registry of remote sessions, the topic lifecycle, the durable queues
// and the single poller. Every external effect is injected: the Bot API (`api`),
// the shell-side consumer (`deliver`), the clock (`now`) and the timers, so a
// test drives it with the in-process fake and a manual clock and nothing waits.
//
// Concurrency: the mutating entry points (register, deregister, heartbeat,
// sweep and the poller's `accept`) run one at a time through `serial`. Delivery
// to the consumer runs outside that lock, one drain per topic, so a slow or
// hung consumer never blocks the poller or the lifecycle.
//
// What a topic is bound to is its NAME, not a session id. A returning session
// with the same name finds its topic (and any messages queued while it was
// away); a different live session asking for a held name is refused, never
// handed the topic.

import { redactSensitiveLines } from "../security/service";
import { SESSION_LEASE_HEARTBEAT_MS, SESSION_LEASE_STALE_MS } from "../session/lease";
import { loadRemoteConfig, type RemoteConfig } from "./config";
import { isNotModified } from "./format-html";
import { FORWARDED_TAG, isForwarded } from "../assistant/forwarded-message";
import { InboundQueues, type InboundEntry, inboundEntryId, MAX_INBOUND_PER_TOPIC, PollerState } from "./inbound";
import { RejectedJournal } from "./journal";
import { checkName, checkServiceTopicName, defaultNameCandidates, nameKey } from "./naming";
import { OutboundQueue, type SentMessageInfo } from "./outbound-queue";
import { editRendered, type RenderFallback, RenderingState, type RenderingSnapshot, sendRendered } from "./rendering";
import { DEFAULT_RENDER_MODE, type RenderMode } from "./rendering-mode";
import { isAddressedToOtherBot, remoteMenu } from "./command-gateway";
import { isReactionForbidden, MAX_TRACKED_MESSAGES, REACTION_FOR_STATE, type ReactionState, STATE_CALL_TIMEOUT_MS, TYPING_REFRESH_MS } from "./message-state";
import { INTAKE_SERVICE_TOPIC, isIntakeCallbackData, type MessageState } from "./protocol";
import { type PollerStatus, UpdatePoller } from "./poller";
import { ServiceTopics } from "./service-topics";
import { isLive, type RemoteSessionRecord, SessionRegistry } from "./registry";
import { telegramTopicUrl } from "./topic-url";
import { type BotApi, type BotApiError, type BotUpdate, type InlineKeyboard, isBotApiError, isRetryable } from "./types";

/** How much of a replied-to message's text is kept: enough to recognise a reply box by its opening. */
const MAX_REPLY_TO_TEXT_CHARS = 120;

export interface DeliverMeta {
  updateId: number;
  threadId: number;
  fromId: number;
  /** The sender in words, for the topic: "you", or a name when several people may write. Never the numeric id. */
  by?: string;
  receivedAt: number;
  /** The message the line replied to (flow 401), when it was a reply. */
  replyToMessageId?: number;
  /** The opening of the text of the message the line replied to (flow 401), when Telegram carried it. */
  replyToText?: string;
}

export interface CallbackDelivery {
  updateId: number;
  callbackQueryId: string;
  data: string;
  messageId?: number;
  threadId: number;
  fromId: number;
  /** As in {@link DeliverMeta}. */
  by?: string;
}

/** A button press on a card in the service topic "Intake" (flow 403), already checked by the hub. */
export interface IntakeCallbackPress {
  updateId: number;
  callbackQueryId: string;
  chatId: number;
  threadId: number;
  messageId: number;
  fromId: number;
  /** Starts with `in:` and is at most 64 bytes. */
  data: string;
}

/** What the handler says back: `text` is shown to the operator as the button's toast. */
export interface IntakeCallbackReply {
  text?: string;
  /**
   * The handler already put the outcome on the card itself. When the button had to be answered early (the handler
   * was slow), a reply that is not `edited` is posted to the topic so the result is never lost.
   */
  edited?: boolean;
}

export type IntakeCallbackHandler = (press: IntakeCallbackPress) => Promise<IntakeCallbackReply | undefined>;

/** Telegram's limit on the text of a callback answer. */
const MAX_CALLBACK_ANSWER_CHARS = 200;

/** What the hub needs from the shell side. Both must reject when the line was not taken. */
export interface RemoteConsumer {
  deliver(sessionId: string, line: string, meta: DeliverMeta): Promise<void>;
  /** Optional: without it, button presses are acknowledged to Telegram and dropped. */
  deliverCallback?(sessionId: string, callback: CallbackDelivery): Promise<void>;
}

export interface HubTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export const realTimers: HubTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export type RemoteEventType =
  | "topic-created"
  | "topic-reused"
  | "topic-renamed"
  | "topic-deleted"
  | "topic-delete-failed"
  | "topic-archived"
  | "topic-close-failed"
  | "session-unavailable"
  | "session-returned"
  | "sender-refused"
  | "update-unrouted"
  | "delivery-failed"
  | "outbound-dropped"
  | "format-fallback"
  | "menu-failed"
  | "reactions-unavailable"
  | "poller-status";

export interface RemoteEvent {
  at: number;
  type: RemoteEventType;
  /** Redacted, and never message text. */
  detail?: string;
}

export interface RemoteHubOptions extends RemoteConsumer {
  api: BotApi;
  config: RemoteConfig;
  /** Prepare a candidate without dispatch or durable side effects. */
  staged?: boolean;
  currentConfig?: () => RemoteConfig | undefined;
  /** This machine's name; when set, default topic names start with it so two machines never collide. */
  machine?: string;
  /** User-global directory override (the test seam). */
  dir?: string;
  now?: () => number;
  timers?: HubTimers;
  /** How often `start` sweeps for stale heartbeats. Default: the lease heartbeat period. */
  sweepIntervalMs?: number;
  /**
   * The rendering mode in effect (flow 395), read before each message part is sent. Default: the
   * `rendering` key of the remote config file in `dir`, read fresh so `/rendering` and the
   * `/settings` row apply without a restart, then the `config` given here, then `auto`.
   */
  renderingMode?: () => RenderMode;
  /** Wait before redelivering to a consumer that rejected. Default 2 s. */
  deliverRetryMs?: number;
  pollTimeoutSec?: number;
  pollBackoffMs?: number[];
  pollSleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  onEvent?: (event: RemoteEvent) => void;
  onPollerStatus?: (status: PollerStatus) => void;
  /** Test seam: runs after `deliver` resolved and before the ack is written. */
  beforeAck?: (entry: InboundEntry) => void | Promise<void>;
}

export type RegisterResult =
  | { ok: true; name: string; threadId: number; reused: boolean }
  | { ok: false; code: "name-taken" | "invalid-name" | "api-error"; message: string };

export type HeartbeatResult =
  | { ok: true; name: string; threadId: number }
  | { ok: false; code: "unknown-session"; message: string };

/** What happened to one message written to a service topic (flow 389). */
export type ServiceSendResult = { ok: true; state: "sent" | "queued"; threadId: number } | { ok: false; reason: string };

export interface RemoteSessionInfo {
  name: string;
  sessionId: string;
  project: string;
  threadId: number;
  status: "live" | "unavailable";
  lastHeartbeat: number;
}

/** A message from a topic whose state is shown as a reaction (flow 387). */
interface TrackedMessage {
  chatId: number;
  threadId: number;
  messageId: number;
  state: ReactionState;
  /** Reaction calls for this message run one after another, so each replaces the one before it. */
  chain: Promise<void>;
}

const MAX_EVENTS = 50;
/**
 * Drop records kept for a tracked caller. It reads its own right after its flush, so only the latest matter;
 * every other send's drops would otherwise stay for the life of the process (perimeter review, highload-22 F-001).
 */
const MAX_DROPPED_REASONS = 256;

/** The waits before a failed final edit of a message is tried again, and the longest one Telegram may ask for. */
const SETTLE_RETRY_MS = [2_000, 10_000, 30_000] as const;
const SETTLE_RETRY_AFTER_MAX_MS = 10 * 60_000;
const MAX_SETTLED_MESSAGES = 200;

/** The final text a message was given, and the pending retry of an edit that failed. */
interface SettledMessage {
  readonly text: string;
  retry?: unknown;
}
/** How long a callback acknowledgement may take before it is abandoned. It is never worth holding anything for. */
const ANSWER_CALLBACK_TIMEOUT_MS = 5_000;
/** Flow 403: a press whose handler is still running after this long is answered with an "accepted" toast. */
export const INTAKE_EARLY_ACK_MS = 2_500;
export const INTAKE_EARLY_ACK_TEXT = "Принято, выполняю…";
/** A hung handler (a port that never returns) must not wedge the press forever: longer than every port timeout. */
export const INTAKE_HANDLER_TIMEOUT_MS = 180_000;
const HANDLER_TIMED_OUT = Symbol("handler-timed-out");

/** The status notes serve itself writes into a session's topic. */
type StatusNote = "opened" | "attached" | "returned" | "unavailable" | "archived" | "inbound-overflow";

/**
 * The one place that decides which status notes end with the link to the session on the Hub.
 * Replies, history, progress notes, approvals, prompts and reminders are not status notes and
 * never carry it.
 */
const NOTES_WITH_HUB_LINK: ReadonlySet<StatusNote> = new Set<StatusNote>(["opened", "attached", "returned", "unavailable", "archived"]);

/**
 * A text link, never a URL button: every keyboard in this channel is callback buttons only. The label is
 * fixed, so the host the shell named is written after it (as `hostMarker` does for other links) and the
 * reader sees where the link leads. In a code span, since a host may hold characters Markdown reads as emphasis.
 */
function hubLinkLine(link: string): string {
  let host = "";
  try {
    host = new URL(link).host;
  } catch {
    // A link that does not parse is not one serve keeps; the line then has no host to show.
  }
  return host === "" ? `[Open on the Hub](${link})` : `[Open on the Hub](${link}) (→ \`${host}\`)`;
}

function statusNoteText(note: StatusNote, text: string, hubLink: string | undefined): string {
  return hubLink === undefined || !NOTES_WITH_HUB_LINK.has(note) ? text : `${text}\n${hubLinkLine(hubLink)}`;
}

function describeError(error: unknown): string {
  return redactSensitiveLines(error instanceof Error ? error.message : String(error));
}

function isThreadGone(error: BotApiError): boolean {
  return error.kind === "rejected" && /thread not found|topic_id_invalid|topic.*not found/i.test(error.message);
}

function formatDuration(ms: number): string {
  if (ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

export class RemoteHub {
  /** The first names of allowed people, by id. */
  private readonly names = new Map<number, string>();
  private readonly api: BotApi;
  private readonly forwardingApi: ForwardingBotApi;
  private readonly config: RemoteConfig;
  private readonly currentConfig: () => RemoteConfig;
  private readonly machine: string | undefined;
  private readonly consumer: RemoteConsumer;
  private readonly now: () => number;
  private readonly timers: HubTimers;
  private readonly sweepIntervalMs: number;
  private readonly deliverRetryMs: number;
  private readonly beforeAck: ((entry: InboundEntry) => void | Promise<void>) | undefined;
  private readonly emit: (event: RemoteEvent) => void;
  private readonly registry: SessionRegistry;
  private readonly inbound: InboundQueues;
  private readonly outbound: OutboundQueue;
  /** Flow 395: the rendering mode in effect and the last fallback, shown by `/channels`. */
  private readonly rendering: RenderingState;
  /** Flow 389: topics that belong to keryx itself (the digest), kept apart from the session registry. */
  private readonly serviceTopics: ServiceTopics;
  /** Flow 403: where presses on intake cards go; none registered means they are acknowledged and dropped. */
  private intakeHandler: IntakeCallbackHandler | undefined;
  /** Presses `route` took for intake during one `receive`; run after the batch is on disk. */
  private intakePresses: IntakeCallbackPress[] = [];
  /** Flow 389: why an outbound entry was dropped, by id, so a caller that queued it can report it. */
  private readonly droppedReasons = new Map<string, string>();
  private readonly journal: RejectedJournal;
  private readonly offset: PollerState;
  private poller: UpdatePoller;
  private readonly createPoller: (api: BotApi, hold?: (signal: AbortSignal) => Promise<void>) => UpdatePoller;
  private handoffPaused = false;
  private handoffInProgress = false;
  private lifecycleGeneration = 0;
  private staged: boolean;
  private releaseStagedPoll: (() => void) | undefined;
  private readonly recent: RemoteEvent[] = [];
  private readonly dispatching = new Map<string, Promise<void>>();
  private readonly redispatch = new Set<string>();
  private readonly retryTimers = new Map<string, unknown>();
  /** Messages put into their final state, by chat and message id: a result is told once, whatever became of the edit. */
  private readonly settled = new Map<string, SettledMessage>();
  private lock: Promise<unknown> = Promise.resolve();
  private flushTimer: unknown;
  private sweepTimer: unknown;
  private stopped = false;
  private readonly tracked = new Map<string, TrackedMessage>();
  /** Per topic: the interval that keeps the typing indicator alive while a turn runs. */
  private readonly typing = new Map<string, unknown>();
  /** The bot may not react in this group: reactions are off for good and only typing is left. */
  private reactionsOff = false;
  /** This bot's own username (getMe), learned at start; unknown means no command is dropped for its @suffix. */
  private botUsername: string | undefined;

  constructor(options: RemoteHubOptions) {
    this.forwardingApi = new ForwardingBotApi(options.api);
    this.api = this.forwardingApi.api;
    this.config = options.config;
    this.currentConfig = () => options.currentConfig?.() ?? this.config;
    this.machine = options.machine;
    this.consumer = { deliver: options.deliver, ...(options.deliverCallback === undefined ? {} : { deliverCallback: options.deliverCallback }) };
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? realTimers;
    this.sweepIntervalMs = options.sweepIntervalMs ?? SESSION_LEASE_HEARTBEAT_MS;
    this.deliverRetryMs = options.deliverRetryMs ?? 2_000;
    this.beforeAck = options.beforeAck;
    const onEvent = options.onEvent ?? (() => undefined);
    this.emit = (event) => {
      this.recent.push(event);
      if (this.recent.length > MAX_EVENTS) {
        this.recent.shift();
      }
      onEvent(event);
    };
    this.registry = new SessionRegistry({ ...(options.dir === undefined ? {} : { dir: options.dir }), now: this.now });
    this.inbound = new InboundQueues(options.dir === undefined ? {} : { dir: options.dir });
    this.rendering = new RenderingState({
      now: this.now,
      mode:
        options.renderingMode ??
        ((): RenderMode => {
          if (options.currentConfig !== undefined) return this.currentConfig().rendering ?? DEFAULT_RENDER_MODE;
          const fresh = loadRemoteConfig(options.dir);
          return (fresh.ok ? fresh.value.rendering : undefined) ?? options.config.rendering ?? DEFAULT_RENDER_MODE;
        }),
    });
    this.outbound = new OutboundQueue({
      api: this.api,
      rendering: this.rendering,
      ...(options.dir === undefined ? {} : { dir: options.dir }),
      now: this.now,
      onDrop: (entry, reason) => {
        this.droppedReasons.set(entry.id, reason);
        if (this.droppedReasons.size > MAX_DROPPED_REASONS) {
          const oldest = this.droppedReasons.keys().next().value;
          if (oldest !== undefined) this.droppedReasons.delete(oldest);
        }
        this.event("outbound-dropped", `${reason}${entry.threadId === undefined ? "" : ` (topic ${entry.threadId})`}`);
      },
      onFallback: (entry, fallback) => this.fallbackEvent(fallback, entry.threadId === undefined ? "" : ` (topic ${entry.threadId})`, "sent"),
    });
    this.journal = new RejectedJournal({ ...(options.dir === undefined ? {} : { dir: options.dir }), now: this.now });
    this.offset = new PollerState(options.dir === undefined ? {} : { dir: options.dir });
    this.registry.load();
    this.outbound.load();
    this.serviceTopics = new ServiceTopics(options.dir === undefined ? {} : { dir: options.dir });
    this.serviceTopics.load();
    this.offset.load();
    this.staged = options.staged === true;
    if (!this.staged) this.forgetOtherGroups();
    const onPollerStatus = options.onPollerStatus ?? (() => undefined);
    this.createPoller = (api, hold) => new UpdatePoller({
      api,
      ...(hold === undefined ? {} : { holdAfterFirstResponse: hold }),
      sink: { accept: (updates) => this.staged || this.handoffPaused
        ? Promise.reject(new Error("Telegram admission is paused"))
        : this.receive(updates) },
      ...(options.pollTimeoutSec === undefined ? {} : { timeoutSec: options.pollTimeoutSec }),
      ...(options.pollSleep === undefined ? {} : { sleep: options.pollSleep }),
      ...(options.pollBackoffMs === undefined ? {} : { backoffMs: options.pollBackoffMs }),
      onStatus: (status) => {
        this.event("poller-status", status.reason === undefined ? status.state : `${status.state}: ${status.reason}`);
        if (!this.handoffInProgress) onPollerStatus(status);
      },
    });
    const holdStaged = options.staged === true ? (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
      const release = (): void => { signal.removeEventListener("abort", release); resolve(); };
      this.releaseStagedPoll = release;
      signal.addEventListener("abort", release, { once: true });
      if (signal.aborted || !this.staged) release();
    }) : undefined;
    this.poller = this.createPoller(options.api, holdStaged);
  }

  /** Records left by a channel connected to another group are not ours: reusing one would answer into the old group. */
  private forgetOtherGroups(): void {
    const foreign = this.registry.records().filter((record) => record.chatId !== this.config.chatId);
    if (foreign.length === 0) {
      return;
    }
    for (const record of foreign) {
      this.outbound.discardForThread(record.chatId, record.threadId);
      this.inbound.remove(nameKey(record.name));
      this.registry.remove(record.name);
      this.event("topic-deleted", `${record.name}: forgotten, it belonged to another group`);
    }
    this.registry.save();
  }

  // ---- lifecycle of the hub ------------------------------------------------

  /** Begin polling, sweeping and flushing; redeliver whatever a previous run left behind. */
  async start(): Promise<void> {
    this.stopped = false;
    await this.learnBotUsername();
    this.poller.start();
    if (this.staged) return;
    this.sweepTimer = this.timers.setInterval(() => {
      void this.sweep();
    }, this.sweepIntervalMs);
    await this.flushOutbound();
    for (const record of this.registry.records()) {
      void this.dispatch(nameKey(record.name));
    }
    await this.publishCommandMenu();
  }

  /** A successful runtime poll, including an empty response, is the readiness proof. */
  waitForPollerReady(timeoutMs: number): Promise<boolean> {
    return this.poller.waitForReady(timeoutMs);
  }

  /** Called only after the revisioned commit; admit the pending first response. */
  async activatePrepared(): Promise<void> {
    if (!this.staged) return;
    this.forgetOtherGroups();
    this.staged = false;
    this.releaseStagedPoll?.();
    await this.start();
  }

  /** Ask the Bot API who this bot is, once and briefly. A failure leaves the name unknown; nothing else depends on it. */
  private async learnBotUsername(): Promise<void> {
    if (this.botUsername !== undefined) {
      return;
    }
    let timer: unknown;
    const timeout = new Promise<undefined>((resolve) => {
      timer = this.timers.setTimeout(() => resolve(undefined), STATE_CALL_TIMEOUT_MS);
    });
    const call = this.api.getMe().then(
      (identity) => identity.username,
      () => undefined,
    );
    this.botUsername = await Promise.race([call, timeout]);
    this.timers.clearTimeout(timer);
  }

  /**
   * The command menu in the group is exactly the commands the gateway lets a topic run (flow 387,
   * AC12). A failure is one event: the menu is a convenience, typing the command still works.
   */
  private async publishCommandMenu(): Promise<void> {
    try {
      await this.api.setMyCommands({ commands: remoteMenu(), chatId: this.config.chatId });
    } catch (error) {
      this.event("menu-failed", describeError(error));
    }
  }

  /** Stop polling and timers. In-flight deliveries are abandoned, not awaited. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.lifecycleGeneration += 1;
    this.forwardingApi.resume(false);
    if (this.sweepTimer !== undefined) {
      this.timers.clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    if (this.flushTimer !== undefined) {
      this.timers.clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    for (const handle of this.retryTimers.values()) {
      this.timers.clearTimeout(handle);
    }
    this.retryTimers.clear();
    for (const { retry } of this.settled.values()) {
      if (retry !== undefined) this.timers.clearTimeout(retry);
    }
    this.settled.clear();
    for (const handle of this.typing.values()) {
      this.timers.clearInterval(handle);
    }
    this.typing.clear();
    await this.poller.stop();
  }

  /**
   * Swap the polling credential without replacing this hub or its bindings. Incoming
   * updates are held during readiness; callers must fence approvals and serialize
   * persistence separately. A failed candidate is stopped before recovery is attempted.
   */
  async handoffPoller(candidate: BotApi, timeoutMs: number, beforePublish: () => Promise<boolean> = async () => true): Promise<{ ok: true } | { ok: false; recovered: boolean }> {
    if (this.handoffInProgress || this.stopped || this.staged || this.poller.status().state !== "running") return { ok: false, recovered: false };
    this.handoffInProgress = true;
    this.handoffPaused = true;
    this.forwardingApi.pause();
    const generation = this.lifecycleGeneration;
    const previous = this.forwardingApi.current();
    try {
      await this.poller.stop();
      if (this.lifecycleGeneration !== generation) return { ok: false, recovered: false };
      let released = false;
      let heldRelease: (() => void) | undefined;
      const releaseCandidate = (): void => { released = true; heldRelease?.(); };
      const hold = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
        const release = (): void => { signal.removeEventListener("abort", release); resolve(); };
        heldRelease = release;
        signal.addEventListener("abort", release, { once: true });
        if (signal.aborted || released) release();
      });
      this.poller = this.createPoller(candidate, hold);
      this.poller.start();
      const ready = await this.poller.waitForReady(timeoutMs);
      let committed = false;
      if (ready && this.lifecycleGeneration === generation) {
        try { committed = await beforePublish(); } catch { committed = false; }
      }
      if (committed && this.lifecycleGeneration === generation) {
        this.forwardingApi.replace(candidate);
        this.handoffPaused = false;
        this.forwardingApi.resume(true);
        releaseCandidate();
        return { ok: true };
      }
      await this.poller.stop();
      if (this.lifecycleGeneration !== generation) return { ok: false, recovered: false };
      let releaseRecovery: (() => void) | undefined;
      const holdRecovery = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
        const release = (): void => { signal.removeEventListener("abort", release); resolve(); };
        releaseRecovery = release;
        signal.addEventListener("abort", release, { once: true });
        if (signal.aborted) release();
      });
      this.poller = this.createPoller(previous, holdRecovery);
      this.poller.start();
      const recovered = await this.poller.waitForReady(timeoutMs);
      if (!recovered || this.lifecycleGeneration !== generation) {
        await this.poller.stop();
        return { ok: false, recovered: false };
      }
      this.handoffPaused = false;
      this.forwardingApi.resume(true);
      releaseRecovery?.();
      return { ok: false, recovered: true };
    } finally {
      if (this.handoffPaused) this.forwardingApi.resume(false);
      this.handoffInProgress = false;
    }
  }

  /** Stop admission without destroying live binding state, for a distinct-bot cutover. */
  async pauseForCutover(): Promise<boolean> {
    if (this.stopped || this.staged || this.handoffInProgress || this.poller.status().state !== "running") return false;
    this.handoffInProgress = true;
    this.handoffPaused = true;
    this.forwardingApi.pause();
    await this.poller.stop();
    return !this.stopped;
  }

  /** Restore the original poller only after its first successful response. */
  async recoverCutover(timeoutMs: number): Promise<boolean> {
    if (!this.handoffInProgress || this.stopped) return false;
    let releaseRecovery: (() => void) | undefined;
    const holdRecovery = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
      const release = (): void => { signal.removeEventListener("abort", release); resolve(); };
      releaseRecovery = release;
      signal.addEventListener("abort", release, { once: true });
      if (signal.aborted) release();
    });
    this.poller = this.createPoller(this.forwardingApi.current(), holdRecovery);
    this.poller.start();
    const ready = await this.poller.waitForReady(timeoutMs);
    if (!ready || this.stopped) {
      await this.poller.stop();
      this.forwardingApi.resume(false);
      this.handoffInProgress = false;
      return false;
    }
    this.handoffPaused = false;
    this.handoffInProgress = false;
    this.forwardingApi.resume(true);
    releaseRecovery?.();
    return true;
  }

  /** Permit cleanup calls after revocation while incoming Telegram remains paused. */
  allowCutoverCleanup(): void { this.forwardingApi.resume(true); }

  /** Retire all old topic bindings without deleting their Telegram history. */
  async retireCutoverBindings(): Promise<void> {
    this.forwardingApi.resume(true);
    await this.serial(async () => {
      for (const record of this.registry.records()) await this.archive(record, "The Telegram channel changed.");
    });
  }

  pollerStatus(): PollerStatus {
    return this.poller.status();
  }

  /** Resolves once every delivery currently in flight has finished or failed. */
  async idle(): Promise<void> {
    while (this.dispatching.size > 0) {
      await Promise.all([...this.dispatching.values()]);
    }
  }

  events(): RemoteEvent[] {
    return [...this.recent];
  }

  list(): RemoteSessionInfo[] {
    return this.registry.records().map((record) => ({
      name: record.name,
      sessionId: record.sessionId,
      project: record.project,
      threadId: record.threadId,
      status: record.status,
      lastHeartbeat: record.lastHeartbeat,
    }));
  }

  /** What a shell needs to know about this hub's limits (the run guard reads `runTimeoutMs`). */
  limits(): { runTimeoutMs: number; orphanMs: number; permissionMode: RemoteConfig["permissionMode"]; approvalTimeoutMs: number } {
    const config = this.currentConfig();
    return {
      runTimeoutMs: config.runTimeoutMs,
      orphanMs: config.orphanMs,
      permissionMode: config.permissionMode,
      approvalTimeoutMs: config.approvalTimeoutMs,
    };
  }

  matchesOwner(sessionId: string, owner: DesktopOwner | undefined): boolean {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) return false;
    if (record.owner === undefined) return owner === undefined;
    return owner !== undefined && record.owner.incarnation === owner.incarnation && record.owner.generation === owner.generation;
  }

  topicUrl(sessionId: string, owner: DesktopOwner): string | undefined {
    if (!this.matchesOwner(sessionId, owner)) return undefined;
    const record = this.registry.bySession(sessionId);
    return record === undefined ? undefined : telegramTopicUrl(record.chatId, record.threadId);
  }

  hasSession(sessionId: string): boolean {
    return this.registry.bySession(sessionId) !== undefined;
  }

  /** Try a session's pending deliveries now rather than at the next retry (a stream just connected). */
  redeliver(sessionId: string): void {
    const record = this.registry.bySession(sessionId);
    if (record === undefined || this.stopped) {
      return;
    }
    const key = nameKey(record.name);
    const handle = this.retryTimers.get(key);
    if (handle !== undefined) {
      this.timers.clearTimeout(handle);
      this.retryTimers.delete(key);
    }
    void this.dispatch(key);
  }

  // ---- session lifecycle ---------------------------------------------------

  register(input: RegisterBody): Promise<RegisterResult> {
    return this.serial(() => this.doRegister(input));
  }

  deregister(sessionId: string, owner?: DesktopOwner): Promise<{ ok: true; existed: boolean }> {
    return this.serial(async () => {
      const record = this.registry.bySession(sessionId);
      if (record === undefined || !this.matchesOwner(sessionId, owner)) {
        return { ok: true as const, existed: false };
      }
      await this.archive(record, "The session was closed.");
      return { ok: true as const, existed: true };
    });
  }

  /**
   * Delete every topic this hub owns (a channel is being disconnected). Reports how
   * many were deleted and how many could not be, which stay recorded so a later
   * sweep or a second disconnect retries them.
   */
  deleteAllTopics(): Promise<{ deleted: number; remaining: number }> {
    return this.serial(async () => {
      const records = this.registry.records();
      for (const record of records) {
        await this.retire(record, "channel disconnected", true);
      }
      const remaining = this.registry.records().length;
      return { deleted: records.length - remaining, remaining };
    });
  }

  /** One message to the General topic of the group, sent now (not queued): the caller reports the outcome. */
  async sendGeneral(text: string): Promise<void> {
    await sendRendered(
      this.api,
      { chatId: this.config.chatId, text },
      { state: this.rendering, onFallback: (fallback) => this.fallbackEvent(fallback, " (General)", "sent") },
    );
  }

  /** Flow 395: the rendering mode in effect and the last fallback (step, reason, time). */
  renderingStatus(): RenderingSnapshot {
    return this.rendering.snapshot();
  }

  private fallbackEvent(fallback: RenderFallback, where: string, verb: "sent" | "edited"): void {
    this.event(
      "format-fallback",
      fallback.step === "html-to-plain"
        ? `Telegram refused the formatting; ${verb} as plain text${where}`
        : `Telegram refused the rich message (${fallback.reason}); ${verb} as HTML${where}`,
    );
  }

  /**
   * `hubLink` is what the shell said about the session's address on the Hub, already validated
   * by the caller: a link, `null` for none, `undefined` when it said nothing.
   */
  heartbeat(sessionId: string, owner?: DesktopOwner, hubLink?: string | null): Promise<HeartbeatResult> {
    return this.serial(async () => {
      const record = this.registry.bySession(sessionId);
      if (record === undefined || !this.matchesOwner(sessionId, owner)) {
        return { ok: false as const, code: "unknown-session" as const, message: "this session is not registered for remote control; register again" };
      }
      record.lastHeartbeat = this.now();
      const link = this.applyHubLink(record, hubLink);
      if (record.status === "unavailable") {
        this.markLive(record);
        this.registry.save();
        this.event("session-returned", record.name);
        this.queueStatus(record, "returned", "Session available again.");
        await this.flushOutbound();
        void this.dispatch(nameKey(record.name));
      } else if (link !== "unchanged") {
        this.registry.save();
        if (link === "stored") {
          this.announceHubLink(record);
          await this.flushOutbound();
        }
      }
      return { ok: true as const, name: record.name, threadId: record.threadId };
    });
  }

  /** Mark stale heartbeats unavailable and archive topics whose orphan timeout has run out. */
  sweep(): Promise<void> {
    return this.serial(async () => {
      const now = this.now();
      for (const record of this.registry.records()) {
        if (record.status === "live") {
          if (record.lastHeartbeat - now >= SESSION_LEASE_STALE_MS) {
            // The clock went backwards by more than a lease: trust the present.
            record.lastHeartbeat = now;
            continue;
          }
          if (isLive(record, now)) {
            continue;
          }
          record.status = "unavailable";
          record.unavailableSince = Math.min(now, record.lastHeartbeat + SESSION_LEASE_STALE_MS);
          this.registry.save();
          this.event("session-unavailable", record.name);
          // The shell is not coming back on its own: stop typing and fail what it was working on.
          this.endActivity(record.sessionId);
          if (now - record.unavailableSince < this.config.orphanMs) {
            this.queueStatus(
              record,
              "unavailable",
              `Session unavailable: the shell stopped responding. This topic is archived in ${formatDuration(this.config.orphanMs)} unless the session returns.`,
            );
          }
        }
        if (record.status === "unavailable" && record.unavailableSince !== undefined && now - record.unavailableSince >= this.config.orphanMs) {
          await this.archive(record, "The shell stopped responding and did not return.");
        }
      }
      await this.flushOutbound();
    });
  }

  // ---- messages to Telegram ------------------------------------------------

  /**
   * Queue text for a session's topic and try to send it. False when the session is unknown.
   * `onSent` learns the id of the message once it is in the topic (in memory only), so the
   * caller can edit it later. `onDropped`: it will never be in the topic.
   */
  async send(
    sessionId: string,
    text: string,
    options: { keyboard?: InlineKeyboard; forceReply?: { placeholder?: string }; onSent?: (info: SentMessageInfo) => void; onDropped?: () => void } = {},
  ): Promise<boolean> {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) {
      return false;
    }
    this.outbound.enqueue({
      chatId: record.chatId,
      threadId: record.threadId,
      text,
      ...(options.keyboard === undefined ? {} : { keyboard: options.keyboard }),
      ...(options.forceReply === undefined ? {} : { forceReply: options.forceReply }),
      ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
      ...(options.onDropped === undefined ? {} : { onDropped: options.onDropped }),
    });
    await this.flushOutbound();
    return true;
  }

  /**
   * Flow 389: write text into a SERVICE topic (a topic of keryx's own, such as "Digest"), creating
   * it on first use and remembering it across restarts. The result says what happened to THIS
   * message: `sent`, `queued` (Telegram or the network refused for now; the durable queue
   * retries it), or a failure (the topic could not be created, or Telegram refused the text for
   * good). A topic Telegram no longer has is forgotten, so the next send creates it again.
   */
  async sendToServiceTopic(
    name: string,
    text: string,
    options: { keyboard?: InlineKeyboard; onSent?: (info: SentMessageInfo) => void } = {},
  ): Promise<ServiceSendResult> {
    const checked = checkServiceTopicName(name);
    if (!checked.ok) {
      return { ok: false, reason: `invalid topic name: ${checked.reason}` };
    }
    const topic = await this.serial(async () => {
      const known = this.serviceTopics.get(checked.name, this.config.chatId);
      if (known !== undefined) {
        return { ok: true as const, threadId: known.threadId };
      }
      try {
        const created = await this.api.createForumTopic({ chatId: this.config.chatId, name: checked.name });
        this.serviceTopics.put({ name: checked.name, chatId: this.config.chatId, threadId: created.message_thread_id });
        this.event("topic-created", `${checked.name} (service topic)`);
        return { ok: true as const, threadId: created.message_thread_id };
      } catch (error) {
        return { ok: false as const, reason: `could not create the topic "${checked.name}": ${describeError(error)}` };
      }
    });
    if (!topic.ok) {
      return { ok: false, reason: topic.reason };
    }
    return this.sendTracked(this.config.chatId, topic.threadId, text, checked.name, options);
  }

  /** Flow 403: where presses on intake cards go. A later call replaces the handler; `undefined` removes it. */
  registerIntakeCallbackHandler(handler: IntakeCallbackHandler | undefined): void {
    this.intakeHandler = handler;
  }

  /**
   * Flow 389: like `send`, but the result says what happened to THIS message (`sent`, `queued` for
   * the durable retry, or a refusal). The scheduled digest records it.
   */
  async sendToSessionTracked(sessionId: string, text: string): Promise<ServiceSendResult> {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) {
      return { ok: false, reason: "the session is not registered" };
    }
    return this.sendTracked(record.chatId, record.threadId, text);
  }

  private async sendTracked(
    chatId: number,
    threadId: number,
    text: string,
    serviceTopic?: string,
    options: { keyboard?: InlineKeyboard; onSent?: (info: SentMessageInfo) => void } = {},
  ): Promise<ServiceSendResult> {
    const entries = this.outbound.enqueue({
      chatId,
      threadId,
      text,
      ...(options.keyboard === undefined ? {} : { keyboard: options.keyboard }),
      ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
    });
    if (entries.length === 0) {
      return { ok: false, reason: "the message was empty" };
    }
    await this.flushOutbound();
    const pending = new Set(this.outbound.pending().map((entry) => entry.id));
    for (const entry of entries) {
      const dropped = this.droppedReasons.get(entry.id);
      if (dropped !== undefined) {
        this.droppedReasons.delete(entry.id);
        // A refusal because the topic is gone: forget it so the retry creates it again.
        if (serviceTopic !== undefined && /thread not found|topic_id_invalid|topic.*not found/i.test(dropped)) {
          this.serviceTopics.remove(serviceTopic);
        }
        // Parts already queued behind a dropped one are not worth sending out of order.
        return { ok: false, reason: dropped };
      }
    }
    return { ok: true, state: entries.some((entry) => pending.has(entry.id)) ? "queued" : "sent", threadId };
  }

  /**
   * Put a message the bot sent into its final state: the text is replaced and the buttons are
   * gone (flow 387, AC21). If the edit fails, the buttons are removed on their own and ONE short
   * reply carries the result, so a prompt never keeps live buttons and never answers twice.
   * An edit that changes nothing (a replayed press on a settled message) counts as done.
   * A failed edit is tried again a few times; the short reply is not posted again, also when a late press asks for the
   * same final state.
   */
  async settleMessage(
    sessionId: string,
    messageId: number,
    text: string,
    shortReply: string = text,
  ): Promise<"edited" | "replied" | "gone"> {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) {
      return "gone";
    }
    const key = `${record.chatId}:${messageId}`;
    const before = this.settled.get(key);
    if (before?.retry !== undefined) this.timers.clearTimeout(before.retry);
    const state: SettledMessage = { text };
    this.settled.delete(key);
    this.settled.set(key, state);
    for (const [oldest, { retry }] of this.settled) {
      if (this.settled.size <= MAX_SETTLED_MESSAGES) break;
      if (retry !== undefined) this.timers.clearTimeout(retry);
      this.settled.delete(oldest);
    }
    if (await this.editSettled(record, messageId, key, state, 0)) return "edited";
    if (before?.text !== text) await this.send(sessionId, shortReply);
    return "replied";
  }

  /** One attempt at the final edit of a message; a failed one plans the next. */
  private async editSettled(record: { chatId: number; threadId: number }, messageId: number, key: string, state: SettledMessage, attempt: number): Promise<boolean> {
    const { chatId, threadId } = record;
    try {
      await editRendered(
        this.api,
        { chatId, messageId, text: state.text },
        { state: this.rendering, onFallback: (fallback) => this.fallbackEvent(fallback, ` (topic ${threadId})`, "edited") },
      );
      return true;
    } catch (error) {
      if (isNotModified(error)) {
        return true;
      }
      let buttonsGone: boolean;
      try {
        await this.api.editMessageReplyMarkup({ chatId, messageId });
        buttonsGone = true;
      } catch (markupError) {
        buttonsGone = isNotModified(markupError);
      }
      const asked = isBotApiError(error) ? (error.retryAfterSec ?? 0) * 1_000 : 0;
      const delay = SETTLE_RETRY_MS[attempt];
      // A refusal for good is not repeated once the buttons are gone: the short reply carries the result.
      if (delay === undefined || asked > SETTLE_RETRY_AFTER_MAX_MS || (buttonsGone && !isRetryable(error)) || this.stopped || this.settled.get(key) !== state) return false;
      state.retry = this.timers.setTimeout(() => {
        delete state.retry;
        void this.editSettled(record, messageId, key, state, attempt + 1);
      }, Math.max(delay, asked));
      return false;
    }
  }

  /**
   * Flow 403: edit a message the bot sent into a SERVICE topic (an intake card after a decision). The text is
   * redacted like every outbound text; with no `keyboard` the buttons are gone. A press replayed on a settled
   * card ("message is not modified") counts as done. Returns false when Telegram refused the edit.
   */
  async editServiceMessage(chatId: number, messageId: number, text: string, keyboard?: InlineKeyboard): Promise<boolean> {
    try {
      await editRendered(
        this.api,
        { chatId, messageId, text: redactSensitiveLines(text), ...(keyboard === undefined ? {} : { inlineKeyboard: keyboard }) },
        { state: this.rendering, onFallback: (fallback) => this.fallbackEvent(fallback, " (service topic)", "edited") },
      );
      return true;
    } catch (error) {
      if (isNotModified(error)) {
        return true;
      }
      try {
        await this.api.editMessageReplyMarkup({ chatId, messageId });
      } catch {
        // Already gone or unchanged: the decision is in the ledger either way.
      }
      return false;
    }
  }

  /** Try to send everything queued. Safe to call at any time. */
  async flushOutbound(): Promise<void> {
    const result = await this.outbound.flush();
    if (result.retryInMs !== undefined && !this.stopped && this.flushTimer === undefined) {
      this.flushTimer = this.timers.setTimeout(() => {
        this.flushTimer = undefined;
        void this.flushOutbound();
      }, result.retryInMs);
    }
  }

  outboundPending(): number {
    return this.outbound.size;
  }

  // ---- messages from Telegram ----------------------------------------------

  /**
   * The poller's sink: persist, then remember the ids, then deliver. Returning
   * is what lets the poller confirm the batch to Telegram.
   *
   * A repeat is recognised by exact id, never by "at or below the highest": an id
   * we have never taken is new however low it is. A batch holding such an id while
   * we remember higher ones is a sequence restart (Telegram renumbered), and the
   * ids remembered from the old sequence are forgotten rather than allowed to
   * swallow new messages.
   */
  receive(updates: BotUpdate[]): Promise<void> {
    return this.serial(async () => {
      const touched = new Set<string>();
      const callbacks: string[] = [];
      this.intakePresses = [];
      const dropped = new Map<string, number>();
      const ordered = [...updates].sort((a, b) => a.update_id - b.update_id);
      const top = this.offset.highest;
      if (ordered.some((update) => update.update_id < top && !this.offset.seen(update.update_id))) {
        this.offset.reset();
        this.event("poller-status", `update numbering restarted (an id below ${top}); treating this batch as new`);
      }
      const taken: number[] = [];
      for (const update of ordered) {
        if (this.offset.seen(update.update_id)) {
          continue;
        }
        taken.push(update.update_id);
        const routed = this.route(update);
        if (routed === undefined) {
          continue;
        }
        touched.add(routed.key);
        if (routed.dropped > 0) {
          dropped.set(routed.key, (dropped.get(routed.key) ?? 0) + routed.dropped);
        }
        if (routed.callbackQueryId !== undefined) {
          callbacks.push(routed.callbackQueryId);
        }
      }
      // Everything above is on disk; only now are the ids remembered (and so the batch confirmable).
      this.offset.record(taken);
      for (const [key, count] of dropped) {
        const record = this.registry.byNameKey(key);
        if (record !== undefined) {
          this.event("delivery-failed", `topic ${record.threadId}: ${count} oldest queued message${count === 1 ? "" : "s"} dropped (cap ${MAX_INBOUND_PER_TOPIC})`);
          this.queueStatus(
            record,
            "inbound-overflow",
            `This topic already held ${MAX_INBOUND_PER_TOPIC} messages the session has not taken, so the ${count} oldest ${count === 1 ? "was" : "were"} dropped. Send fewer messages, or bring the session back.`,
          );
        }
      }
      if (dropped.size > 0) {
        await this.flushOutbound();
      }
      for (const id of callbacks) {
        this.answerCallback(id);
      }
      for (const press of this.intakePresses.splice(0)) {
        this.runIntakePress(press);
      }
      for (const key of touched) {
        void this.dispatch(key);
      }
    });
  }

  /**
   * Tell Telegram a button press was seen. Fire and forget, with a short timeout:
   * this runs inside the serial lock's turn and a slow Bot API must never hold up
   * the poller or the lifecycle, so nothing waits for it.
   */
  private answerCallback(callbackQueryId: string, text?: string): void {
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = this.timers.setTimeout(resolve, ANSWER_CALLBACK_TIMEOUT_MS);
    });
    const shown = text === undefined || text.length === 0 ? undefined : redactSensitiveLines(text).slice(0, MAX_CALLBACK_ANSWER_CHARS);
    const answered = this.api.answerCallbackQuery({ callbackQueryId, ...(shown === undefined ? {} : { text: shown }) }).then(
      () => undefined,
      () => undefined,
    );
    void Promise.race([answered, timeout]).finally(() => {
      this.timers.clearTimeout(timer);
    });
  }

  /** Run the intake handler outside the serial lock and answer the press with what it says. A throw answers with no text. */
  private runIntakePress(press: IntakeCallbackPress): void {
    const handler = this.intakeHandler;
    if (handler === undefined) {
      this.event("update-unrouted", `update ${press.updateId}: intake press with no handler registered`);
      this.answerCallback(press.callbackQueryId);
      return;
    }
    void (async () => {
      // Telegram stops waiting for a callback answer after a few seconds, and a take can run for minutes: once the
      // handler is slow, the button is answered with a short "accepted" and the result goes into the topic instead.
      let answered = false;
      const answer = (text?: string): void => {
        if (answered) {
          return;
        }
        answered = true;
        this.answerCallback(press.callbackQueryId, text);
      };
      const early = this.timers.setTimeout(() => answer(INTAKE_EARLY_ACK_TEXT), INTAKE_EARLY_ACK_MS);
      let hardTimer: unknown;
      const hard = new Promise<typeof HANDLER_TIMED_OUT>((resolve) => {
        hardTimer = this.timers.setTimeout(() => resolve(HANDLER_TIMED_OUT), INTAKE_HANDLER_TIMEOUT_MS);
      });
      let reply: IntakeCallbackReply | undefined;
      try {
        const running = Promise.resolve().then(() => handler(press));
        // If the timeout wins, the handler's own late failure must not become an unhandled rejection.
        running.catch(() => undefined);
        const outcome = await Promise.race([running, hard]);
        if (outcome === HANDLER_TIMED_OUT) {
          this.event("delivery-failed", `intake press ${press.updateId}: the handler did not finish within ${INTAKE_HANDLER_TIMEOUT_MS / 1000} s`);
          // The press itself keeps running (a queued `flow init` can outlast this timeout): when it finishes, its result
          // still goes to the topic, so the operator is never left without an answer.
          void running
            .then(async (late) => {
              if (late?.text !== undefined && late.text.length > 0 && late.edited !== true) await this.sendToServiceTopic(INTAKE_SERVICE_TOPIC, late.text).catch(() => undefined);
            })
            .catch(() => undefined);
        } else {
          reply = outcome;
        }
      } catch (error) {
        this.event("delivery-failed", `intake press ${press.updateId}: ${describeError(error)}`);
      } finally {
        this.timers.clearTimeout(early);
        this.timers.clearTimeout(hardTimer);
      }
      if (!answered) {
        answer(reply?.text);
        return;
      }
      // The button was answered early. The result still has to reach the operator, unless the handler already put it
      // on the card itself.
      if (reply?.text !== undefined && reply.text.length > 0 && reply.edited !== true) {
        await this.sendToServiceTopic(INTAKE_SERVICE_TOPIC, reply.text).catch(() => undefined);
      }
    })();
  }

  // ---- internals -----------------------------------------------------------

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private event(type: RemoteEventType, detail?: string): void {
    this.emit({ at: this.now(), type, ...(detail === undefined ? {} : { detail: redactSensitiveLines(detail) }) });
  }

  private markLive(record: RemoteSessionRecord): void {
    record.status = "live";
    delete record.unavailableSince;
    delete record.closing;
  }

  private queueStatus(record: RemoteSessionRecord, note: StatusNote, text: string): void {
    this.outbound.enqueue({ chatId: record.chatId, threadId: record.threadId, text: statusNoteText(note, text, record.hubLink) });
  }

  /**
   * Take what the shell said about the session's Hub link into the record. Does not save and sends
   * nothing: the caller saves, and announces a `stored` link unless a status note written in the
   * same step already carries it.
   */
  private applyHubLink(record: RemoteSessionRecord, stated: string | null | undefined): "unchanged" | "cleared" | "stored" {
    if (stated === undefined || stated === record.hubLink) {
      return "unchanged";
    }
    if (stated === null) {
      if (record.hubLink === undefined) {
        return "unchanged";
      }
      delete record.hubLink;
      return "cleared";
    }
    record.hubLink = stated;
    return "stored";
  }

  /** The one message that tells the topic about a link no status note has carried yet. */
  private announceHubLink(record: RemoteSessionRecord): void {
    if (record.hubLink !== undefined) {
      this.outbound.enqueue({ chatId: record.chatId, threadId: record.threadId, text: `Session history on the Hub: ${hubLinkLine(record.hubLink)}` });
    }
  }

  private async doRegister(input: RegisterBody): Promise<RegisterResult> {
    const now = this.now();
    const existing = this.registry.bySession(input.sessionId);
    const collision = (): RegisterResult => ({ ok: false, code: "name-taken", message: "topic belongs to another attachment" });
    if (existing !== undefined && (existing.owner !== undefined || input.owner !== undefined) && !this.matchesOwner(input.sessionId, input.owner)) return collision();
    if (input.expectedThreadId !== undefined && (existing === undefined || existing.threadId !== input.expectedThreadId)) return collision();
    if (existing?.owner !== undefined && (existing.closing || existing.chatId !== this.config.chatId)) return collision();
    let name: string;
    if (input.name !== undefined && input.name.trim().length > 0) {
      const checked = checkName(input.name);
      if (!checked.ok) {
        return { ok: false, code: "invalid-name", message: checked.reason };
      }
      name = checked.name;
      const holder = this.registry.byNameKey(name);
      if (holder !== undefined && (holder.owner !== undefined || input.owner !== undefined) && (holder.sessionId !== input.sessionId || !this.matchesOwner(input.sessionId, input.owner))) return collision();
      if (holder !== undefined && holder.sessionId !== input.sessionId && isLive(holder, now)) {
        return { ok: false, code: "name-taken", message: `the name "${name}" is held by a live remote session` };
      }
    } else if (existing !== undefined) {
      name = existing.name;
    } else {
      let chosen: string | undefined;
      for (const candidate of defaultNameCandidates(input.project, input.sessionId, this.machine)) {
        const holder = this.registry.byNameKey(candidate);
        if (holder === undefined || (holder.sessionId === input.sessionId && this.matchesOwner(input.sessionId, input.owner)) || (input.owner === undefined && holder.owner === undefined && !isLive(holder, now))) {
          chosen = candidate;
          break;
        }
      }
      if (chosen === undefined) {
        return { ok: false, code: "name-taken", message: "every default name for this session is held by a live remote session" };
      }
      name = chosen;
    }

    // The same session asking for a different name leaves its old topic first.
    if (existing?.owner !== undefined && nameKey(existing.name) !== nameKey(name)) return collision();
    if (existing !== undefined && nameKey(existing.name) !== nameKey(name)) {
      await this.retire(existing, "renamed by the session");
    }

    const holder = this.registry.byNameKey(name);
    if (holder !== undefined) {
      const wasHeld = holder.status === "live" && holder.sessionId === input.sessionId;
      if (holder.sessionId !== input.sessionId) {
        // Another session takes the topic: the link the previous one reported is not this one's.
        delete holder.hubLink;
      }
      const link = this.applyHubLink(holder, input.hubLink);
      holder.sessionId = input.sessionId;
      holder.project = input.project;
      holder.lastHeartbeat = now;
      this.markLive(holder);
      if (!wasHeld) {
        holder.registeredAt = now;
      }
      this.registry.save();
      if (!wasHeld) {
        this.event("topic-reused", holder.name);
        this.queueStatus(holder, "attached", `Remote control attached: ${holder.name}.`);
      } else if (link === "stored") {
        this.announceHubLink(holder);
      }
      await this.flushOutbound();
      void this.dispatch(nameKey(holder.name));
      return { ok: true, name: holder.name, threadId: holder.threadId, reused: true };
    }

    let created: { message_thread_id: number };
    try {
      created = await this.api.createForumTopic({ chatId: this.config.chatId, name });
    } catch (error) {
      return { ok: false, code: "api-error", message: `could not create the topic: ${describeError(error)}` };
    }
    const record: RemoteSessionRecord = {
      ...(input.owner === undefined ? {} : { owner: input.owner }),
      name,
      sessionId: input.sessionId,
      project: input.project,
      chatId: this.config.chatId,
      threadId: created.message_thread_id,
      registeredAt: now,
      lastHeartbeat: now,
      status: "live",
      ...(typeof input.hubLink === "string" ? { hubLink: input.hubLink } : {}),
    };
    this.registry.put(record);
    this.registry.save();
    this.event("topic-created", name);
    this.queueStatus(record, "opened", `Remote control on: ${name}. Messages here go to the session.`);
    await this.flushOutbound();
    return { ok: true, name, threadId: record.threadId, reused: false };
  }

  /**
   * End a session's topic without deleting it (flow 419): a closing note goes in, the topic is closed,
   * and its messages stay readable. The record is forgotten, so a later session starts a new topic.
   * A transient failure leaves an ownerless, already-expired record behind so the next sweep retries
   * the close; the closing note is queued once.
   */
  private async archive(record: RemoteSessionRecord, reason: string): Promise<void> {
    this.stopTyping(record);
    if (record.closing !== true) {
      record.closing = true;
      this.queueStatus(record, "archived", `${reason} This topic is archived: the history stays here and nothing more will be posted. A new session opens a new topic.`);
      this.registry.save();
    }
    await this.flushOutbound();
    try {
      await this.api.closeForumTopic({ chatId: record.chatId, messageThreadId: record.threadId });
    } catch (error) {
      if (isBotApiError(error) && isRetryable(error)) {
        record.sessionId = "";
        record.status = "unavailable";
        record.unavailableSince = this.now() - this.config.orphanMs;
        this.registry.save();
        this.event("topic-close-failed", `${record.name}: ${describeError(error)}`);
        return;
      }
      // A refusal (the topic is gone, or already closed) leaves nothing to close.
    }
    this.inbound.remove(nameKey(record.name));
    this.registry.remove(record.name);
    this.registry.save();
    this.event("topic-archived", `${record.name}: ${reason}`);
  }

  /**
   * Delete a record's topic and forget it. A topic that is already gone counts
   * as deleted; a transient failure leaves an ownerless, already-expired record
   * behind so the next sweep retries the deletion instead of leaking the topic.
   */
  private async retire(record: RemoteSessionRecord, why: string, strict = false): Promise<void> {
    this.outbound.discardForThread(record.chatId, record.threadId);
    this.stopTyping(record);
    try {
      await this.api.deleteForumTopic({ chatId: record.chatId, messageThreadId: record.threadId });
    } catch (error) {
      // Strict (a disconnect): only "the topic is gone" counts as deleted. A 403 (the bot lost its rights) leaves a topic that is still there.
      const stillThere = strict && isBotApiError(error) && !isThreadGone(error);
      if (isBotApiError(error) && (isRetryable(error) || stillThere)) {
        record.sessionId = "";
        record.status = "unavailable";
        record.unavailableSince = this.now() - this.config.orphanMs;
        this.registry.save();
        this.event("topic-delete-failed", `${record.name}: ${describeError(error)}`);
        return;
      }
      // A non-retryable refusal (thread not found) means there is nothing to delete.
    }
    this.inbound.remove(nameKey(record.name));
    this.registry.remove(record.name);
    this.registry.save();
    this.event("topic-deleted", `${record.name}: ${why}`);
  }

  /** Persist one update into its topic's queue. Returns where it went, or undefined when dropped. */
  private route(update: BotUpdate): { key: string; dropped: number; callbackQueryId?: string } | undefined {
    const message = update.message;
    const query = update.callback_query;
    if (message === undefined && query === undefined) {
      // A membership change (my_chat_member) is the pairing's business, not a message for a topic.
      return undefined;
    }
    const fromId = message?.from?.id ?? query?.from.id;
    const name = message?.from?.first_name ?? query?.from.first_name;
    if (fromId === undefined || !this.config.allowedUserIds.includes(fromId)) {
      this.journal.record(fromId);
      this.event("sender-refused", fromId === undefined ? "no sender id" : `user ${fromId}`);
      return undefined;
    }
    const shown = name === undefined ? "" : sanitizeForDisplay(name).trim().slice(0, 40);
    if (shown !== "") this.names.set(fromId, shown);
    const origin = message ?? query?.message;
    const threadId = origin?.message_thread_id;
    if (origin === undefined || origin.chat.id !== this.config.chatId || threadId === undefined) {
      this.event("update-unrouted", `update ${update.update_id}`);
      return undefined;
    }
    const record = this.registry.byThread(origin.chat.id, threadId);
    if (record === undefined) {
      const service = this.serviceTopics.byThread(origin.chat.id, threadId);
      if (query !== undefined && service !== undefined && nameKey(service.name) === nameKey(INTAKE_SERVICE_TOPIC)) {
        this.routeIntakePress(update.update_id, query, fromId, threadId);
        return undefined;
      }
      this.event("update-unrouted", `update ${update.update_id}: no session in topic ${threadId}`);
      // A press on a button of another service topic reaches no handler, but the button must stop spinning.
      if (query !== undefined && service !== undefined) this.answerCallback(query.id);
      return undefined;
    }
    const key = nameKey(record.name);
    const base = { id: inboundEntryId(update.update_id), updateId: update.update_id, fromId, receivedAt: this.now() };
    if (message !== undefined) {
      if (typeof message.text !== "string" || message.text.length === 0) {
        return undefined;
      }
      // Somebody else's text: tagged for every hop after this one, never a command for a bot, and never a reply to a
      // question of ours, so no reply target is kept.
      const forwarded = isForwarded(message);
      if (!forwarded && isAddressedToOtherBot(message.text, this.botUsername)) {
        // In a group with several bots, /model@otherbot is that bot's command, not this session's.
        this.event("update-unrouted", `update ${update.update_id}: command addressed to another bot`);
        return undefined;
      }
      const replyTo = forwarded ? undefined : message.reply_to_message?.message_id;
      const replyToText = message.reply_to_message?.text;
      const appended = this.inbound.append(key, {
        ...base,
        kind: "text",
        text: forwarded ? `${FORWARDED_TAG} ${message.text}` : message.text,
        messageId: message.message_id,
        ...(typeof replyTo === "number" ? { replyToMessageId: replyTo } : {}),
        ...(typeof replyTo === "number" && typeof replyToText === "string" ? { replyToText: replyToText.slice(0, MAX_REPLY_TO_TEXT_CHARS) } : {}),
      });
      if (appended.added) {
        // The first thing the sender sees: the message was received. Fire and forget.
        const tracked = this.track(record, update.update_id, message.message_id);
        this.react(tracked, "received");
      }
      return { key, dropped: appended.dropped };
    }
    if (query?.data === undefined) {
      return undefined;
    }
    const appended = this.inbound.append(key, {
      ...base,
      kind: "callback",
      callback: { id: query.id, data: query.data, ...(query.message === undefined ? {} : { messageId: query.message.message_id }) },
    });
    return { key, dropped: appended.dropped, callbackQueryId: query.id };
  }

  /** Who `fromId` is, in the topic's words. A name is Telegram's, of someone who wrote since this process started. */
  private personOf(fromId: number): string {
    if (this.config.allowedUserIds.length === 1) return "you";
    return this.names.get(fromId) ?? "an allowed user";
  }

  /**
   * Flow 403: a press in the "Intake" topic. The sender (allowlist) and the chat were checked by
   * `route`; here the press must also be on a message of this topic and carry intake data. Anything
   * else is logged by update id, with no text, and acknowledged so the button stops spinning.
   */
  private routeIntakePress(updateId: number, query: NonNullable<BotUpdate["callback_query"]>, fromId: number, threadId: number): void {
    const messageId = query.message?.message_id;
    if (typeof messageId !== "number" || !isIntakeCallbackData(query.data)) {
      this.event("update-unrouted", `update ${updateId}: not an intake press in topic ${threadId}`);
      this.answerCallback(query.id);
      return;
    }
    this.intakePresses.push({ updateId, callbackQueryId: query.id, chatId: this.config.chatId, threadId, messageId, fromId, data: query.data });
  }

  // ---- message state: reactions and typing (flow 387, AC18 to AC20) ------------

  private trackKey(threadId: number, updateId: number): string {
    return `${threadId}:${updateId}`;
  }

  private track(record: RemoteSessionRecord, updateId: number, messageId: number): TrackedMessage {
    const key = this.trackKey(record.threadId, updateId);
    const existing = this.tracked.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const entry: TrackedMessage = { chatId: record.chatId, threadId: record.threadId, messageId, state: "received", chain: Promise.resolve() };
    this.tracked.set(key, entry);
    while (this.tracked.size > MAX_TRACKED_MESSAGES) {
      const oldest = this.tracked.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.tracked.delete(oldest);
    }
    return entry;
  }

  /**
   * Put a state on a message as its one reaction. Never awaited by the caller and never throws: a
   * failed reaction must not block or delay the message. A refusal that says the bot may not react
   * in this group turns reactions off and is recorded once.
   */
  private react(message: TrackedMessage, state: ReactionState): void {
    message.state = state;
    if (this.reactionsOff || this.stopped) {
      return;
    }
    message.chain = message.chain.then(async () => {
      if (this.reactionsOff) {
        return;
      }
      let timer: unknown;
      const timeout = new Promise<void>((resolve) => {
        timer = this.timers.setTimeout(resolve, STATE_CALL_TIMEOUT_MS);
      });
      const call = this.api.setMessageReaction({ chatId: message.chatId, messageId: message.messageId, emoji: REACTION_FOR_STATE[state] }).then(
        () => undefined,
        (error: unknown) => this.reactionFailed(error),
      );
      await Promise.race([call, timeout]);
      this.timers.clearTimeout(timer);
    });
  }

  private reactionFailed(error: unknown): void {
    if (!isBotApiError(error) || error.kind !== "rejected" || !isReactionForbidden(error.status, error.message)) {
      return;
    }
    if (!this.reactionsOff) {
      this.reactionsOff = true;
      this.event("reactions-unavailable", `this bot may not react in the group; the topic shows typing only (${describeError(error)})`);
    }
  }

  /**
   * The shell reports where one of its messages is. The state replaces the reaction; "working" also
   * starts the typing indicator and "done"/"failed" stop it. False for an unknown session or a message
   * this hub does not track (a restart forgets them).
   */
  messageState(sessionId: string, updateId: number, state: MessageState): boolean {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) {
      return false;
    }
    const message = this.tracked.get(this.trackKey(record.threadId, updateId));
    if (message === undefined) {
      return false;
    }
    this.react(message, state);
    if (state === "working") {
      this.startTyping(record);
    } else if ((state === "done" || state === "failed") && !this.anotherWorking(record, message)) {
      // A slash command that settles must not end the typing of a turn that is still running.
      this.stopTyping(record);
    }
    return true;
  }

  /** True when a different message of the record's topic is still being worked on. */
  private anotherWorking(record: RemoteSessionRecord, except: TrackedMessage): boolean {
    for (const other of this.tracked.values()) {
      if (other !== except && other.threadId === record.threadId && other.chatId === record.chatId && other.state === "working") {
        return true;
      }
    }
    return false;
  }

  /** The shell is gone: stop typing, and a message it was still working on is marked failed. */
  endActivity(sessionId: string): void {
    const record = this.registry.bySession(sessionId);
    if (record === undefined) {
      return;
    }
    this.stopTyping(record);
    for (const message of this.tracked.values()) {
      if (message.threadId === record.threadId && (message.state === "reading" || message.state === "working")) {
        this.react(message, "failed");
      }
    }
  }

  private typingKey(record: RemoteSessionRecord): string {
    return `${record.chatId}:${record.threadId}`;
  }

  private startTyping(record: RemoteSessionRecord): void {
    const key = this.typingKey(record);
    if (this.typing.has(key) || this.stopped) {
      return;
    }
    const send = (): void => {
      void this.api.sendChatAction({ chatId: record.chatId, action: "typing", messageThreadId: record.threadId }).catch(() => undefined);
    };
    send();
    this.typing.set(key, this.timers.setInterval(send, TYPING_REFRESH_MS));
  }

  private stopTyping(record: RemoteSessionRecord): void {
    const key = this.typingKey(record);
    const handle = this.typing.get(key);
    if (handle !== undefined) {
      this.timers.clearInterval(handle);
      this.typing.delete(key);
    }
  }

  private dispatch(key: string): Promise<void> {
    const running = this.dispatching.get(key);
    if (running !== undefined) {
      this.redispatch.add(key);
      return running;
    }
    const promise = this.drain(key).finally(() => {
      this.dispatching.delete(key);
    });
    this.dispatching.set(key, promise);
    return promise;
  }

  /** Deliver a topic's pending entries in order; stop at the first the consumer refuses. */
  private async drain(key: string): Promise<void> {
    do {
      this.redispatch.delete(key);
      for (const entry of this.inbound.pending(key)) {
        const record = this.registry.byNameKey(key);
        if (record === undefined || record.status !== "live") {
          return;
        }
        try {
          if (entry.kind === "text") {
            if (entry.messageId !== undefined) {
              // An entry replayed after a restart: its state can still be shown.
              this.track(record, entry.updateId, entry.messageId);
            }
            await this.consumer.deliver(record.sessionId, entry.text ?? "", {
              updateId: entry.updateId,
              threadId: record.threadId,
              fromId: entry.fromId,
              by: this.personOf(entry.fromId),
              receivedAt: entry.receivedAt,
              ...(typeof entry.replyToMessageId === "number" ? { replyToMessageId: entry.replyToMessageId } : {}),
              ...(typeof entry.replyToText === "string" ? { replyToText: entry.replyToText } : {}),
            });
          } else if (entry.callback !== undefined && this.consumer.deliverCallback !== undefined) {
            await this.consumer.deliverCallback(record.sessionId, {
              updateId: entry.updateId,
              callbackQueryId: entry.callback.id,
              data: entry.callback.data,
              ...(entry.callback.messageId === undefined ? {} : { messageId: entry.callback.messageId }),
              threadId: record.threadId,
              fromId: entry.fromId,
              by: this.personOf(entry.fromId),
            });
          }
          await this.beforeAck?.(entry);
        } catch (error) {
          this.event("delivery-failed", `${record.name}: ${describeError(error)}`);
          this.scheduleRetry(key);
          return;
        }
        this.inbound.ack(key, entry.id);
      }
    } while (this.redispatch.has(key) && !this.stopped);
  }

  private scheduleRetry(key: string): void {
    if (this.stopped || this.retryTimers.has(key)) {
      return;
    }
    this.retryTimers.set(
      key,
      this.timers.setTimeout(() => {
        this.retryTimers.delete(key);
        void this.dispatch(key);
      }, this.deliverRetryMs),
    );
  }
}
