import { useEffect, useRef, useState } from "react";
import {
  assistantDeliveryResult,
  assistantDeliveryWanted,
  assistantProjectReply,
  assistantTakeDelivery,
  onAssistantDelivery,
  type AssistantDelivery,
  type AssistantDeliveryReport,
  type SessionStatusReport,
} from "../platform/assistant";
import type { AssistantReservation, ConvState } from "../session/reducer";
import {
  deliverToSession,
  deliveryReadiness,
  refusalFor,
  watchedTurnOutcome,
  type DeliveryState,
  type DeliverySurface,
  type ProjectReplyReport,
  type ReplyWatch,
} from "./sendToProject";

/** The project view's session, as `useAcpSession` returns it (only what a delivery needs). */
export interface DeliveryHost {
  state: DeliveryState;
  fatal: unknown;
  newSession(): Promise<string | null>;
  /** Sets a held session's mode exactly (useAcpSession's `setSessionMode`). */
  setSessionMode?(sessionId: string, modeId: string): Promise<boolean>;
  /** Switches a held session's model for that session only (useAcpSession's `setSessionModel`): true, or why not. */
  setSessionModel?(sessionId: string, value: string, switched?: string): Promise<true | string>;
  /** Busy and waiting marks of every session the window has (useAcpSession's `marks`): `waiting` is an open card. */
  marks?: Readonly<Record<string, { waiting: boolean }>>;
  /** Holds an untouched shown session for one delivery (useAcpSession's `reserveForAssistant`). */
  reserveForAssistant?(sessionId: string): AssistantReservation | null;
  /** Holds a held session for one assistant check-then-act (useAcpSession's `holdForAssistant`). */
  holdForAssistant?(sessionId: string): AssistantReservation | null;
  /** The operator typed or attached something for `sessionId` in the composer (App's composer handle). */
  hasComposerDraft?(sessionId: string): boolean;
  canStartTurn(sessionId: string): boolean;
  sendPrompt(text: string, target?: string, workOrigin?: string): boolean;
  queuePrompt(text: string, sessionId: string, workOrigin?: string): boolean;
  queuePaused(sessionId: string): boolean;
  /** Every session the view has, by id: the turn a delivered text starts is watched here, so its reply goes back. */
  convs?: Readonly<Record<string, ConvState>>;
  /** Asks a held session on its Side path (useAcpSession's `askSideFor`); rejects with why it could not. */
  askSideFor?(sessionId: string, question: string): Promise<string>;
  /** Stops a held session's turn (useAcpSession's `interruptSession`): `pauseQueue` as Stop does; false when not held. */
  interruptForAssistant?(sessionId: string, pauseQueue: boolean): boolean;
  /** Puts an assistant text first in a held session's queue, unpaused (useAcpSession's `queueAssistantFirst`). */
  queueAssistantFirst?(text: string, sessionId: string, workOrigin?: string): boolean;
}

/** A held session's state for the assistant's ask or stop, from the view's own state; null when the view does not hold it. */
export function statusOf(host: DeliveryHost, sessionId: string, now: number = Date.now()): SessionStatusReport | null {
  const conv = host.convs?.[sessionId];
  if (!conv || !conv.held) return null;
  const busy = conv.busy || Boolean(conv.remoteTurn) || Boolean(conv.childWake);
  // The last tool the running turn called: the tools after its last user message.
  let lastTool: string | undefined;
  for (let i = conv.items.length - 1; i >= 0 && busy; i--) {
    const item = conv.items[i]!;
    if (item.kind === "user") break;
    if (item.kind === "tool") {
      lastTool = item.title;
      break;
    }
  }
  return {
    busy,
    ...(busy && conv.turnStartedAt !== null ? { turnRunningMs: Math.max(0, now - conv.turnStartedAt) } : {}),
    ...(lastTool ? { lastTool } : {}),
    queueLength: conv.queue.length,
    queuePaused: conv.queue.length > 0 && Boolean(conv.queuePaused),
    waitingOnCard: host.marks?.[sessionId]?.waiting === true,
  };
}

/** Only the host's own `false` withdraws a delivery: a host that gives no answer leaves it as it was. */
async function wantedByHost(id: number): Promise<boolean> {
  return (await assistantDeliveryWanted(id)) !== false;
}

/**
 * What `deliverToSession` uses of the view's session, read from `host()` at each call; whether a delivery is still
 * wanted comes from the host (`wanted`, the platform by default).
 */
export function deliverySurface(host: () => DeliveryHost, wanted: (id: number) => Promise<boolean> = wantedByHost): DeliverySurface {
  return {
    shownSessionId: () => host().state.sessionId,
    newSession: () => host().newSession(),
    reserveUntouched: () => {
      const h = host();
      const sessionId = h.state.sessionId;
      // A draft is the operator's start of a conversation: that session is not empty, whatever its transcript says.
      if (!sessionId || !h.state.held || h.hasComposerDraft?.(sessionId)) return null;
      const reserved = h.reserveForAssistant?.(sessionId) ?? null;
      if (!reserved) return null;
      return {
        sessionId,
        untouched: () => reserved.untouched() && !host().hasComposerDraft?.(sessionId),
        release: () => reserved.release(),
      };
    },
    // undefined: this host cannot hold a session (not refused for it); null: it could not hold it now.
    holdSession: (sessionId) => host().holdForAssistant?.(sessionId),
    setSessionMode: async (sessionId, modeId) => (await host().setSessionMode?.(sessionId, modeId)) ?? false,
    setSessionModel: async (sessionId, value, switched) =>
      (await (switched === undefined ? host().setSessionModel?.(sessionId, value) : host().setSessionModel?.(sessionId, value, switched))) ??
      "this project view cannot switch a session's model",
    waitingOnOperator: (sessionId) => host().marks?.[sessionId]?.waiting === true,
    queuedPrompts: (sessionId) => host().convs?.[sessionId]?.queue.length ?? 0,
    sessionStatus: (sessionId) => statusOf(host(), sessionId),
    askSide: (sessionId, question) => {
      const ask = host().askSideFor;
      return ask ? ask(sessionId, question) : Promise.reject(new Error("this project view cannot ask its session"));
    },
    interrupt: (sessionId, pauseQueue) => host().interruptForAssistant?.(sessionId, pauseQueue) ?? false,
    queueFirst: (text, sessionId, workOrigin) => host().queueAssistantFirst?.(text, sessionId, workOrigin) ?? false,
    canStartTurn: (sessionId) => host().canStartTurn(sessionId),
    sendPrompt: (text, sessionId, workOrigin) => host().sendPrompt(text, sessionId, workOrigin),
    queuePrompt: (text, sessionId, workOrigin) => host().queuePrompt(text, sessionId, workOrigin),
    queuePaused: (sessionId) => host().queuePaused(sessionId),
    stillWanted: wanted,
  };
}

/** The host calls a delivery makes: the platform's by default, a test's own in tests. */
export interface DeliveryChannel {
  /** The oldest text waiting for this view, taken by page `mount` (see `assistantTakeDelivery`). */
  take(mount: string): Promise<AssistantDelivery | null>;
  report(id: number, report: AssistantDeliveryReport): Promise<boolean>;
  wanted(id: number): Promise<boolean>;
  listen(handler: () => void): Promise<() => void>;
  /** How the turn a delivered text started ended: the host hands it to keryx. Absent: replies are not returned. */
  reply?(id: number, report: ProjectReplyReport): Promise<boolean>;
}

const PLATFORM_CHANNEL: DeliveryChannel = {
  take: (mount) => assistantTakeDelivery(mount),
  report: assistantDeliveryResult,
  wanted: wantedByHost,
  listen: onAssistantDelivery,
  reply: assistantProjectReply,
};

/**
 * This page's id, made once per page load. The host keeps a text a page took until that page reports on it; a take
 * naming another page means the view reloaded, so the host settles what the lost page took and moves the line on
 * (review r2 F-016).
 */
const PAGE_MOUNT = crypto.randomUUID();

/** Pauses before each new try of a report the host could not be reached for; the view gives up after the last. */
export const REPORT_RETRY_DELAYS_MS: readonly number[] = [250, 1000, 4000];

export interface DeliveryOptions {
  channel?: DeliveryChannel;
  /** The page id named on every take (this page's own by default). */
  mount?: string;
  retryDelaysMs?: readonly number[];
}

/** Sends `report` until the host is reached, pausing `delays[n]` before try n + 2; rejects once the delays run out. */
async function reportUntilReached(channel: DeliveryChannel, id: number, report: AssistantDeliveryReport, delays: readonly number[]): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // A repeated report the host already took is refused there (false), never applied twice.
      await channel.report(id, report);
      return;
    } catch (error) {
      if (attempt >= delays.length) throw new Error(`the report on delivery ${id} did not reach the host`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/**
 * Takes the texts the assistant chat sends to this project view (`_keryx/assistant/send_to_project`) and submits each to
 * the view's session once it is ready. The host opened or brought the view forward and waits for the report; a view whose
 * session never becomes ready is timed out there. One delivery at a time, oldest first: after each report the next
 * waiting one is taken. A session running a turn takes the text into its queue (`deliverToSession`). A report the host
 * could not be reached for is sent again (review r2 F-016): the texts behind it wait for it. A text the session took (now
 * or into its queue) is watched until the turn it starts ends; then how it ended and the session's final message go to the
 * host, which hands them to keryx (`watchedTurnOutcome`), so the assistant can tell the operator what came back.
 */
export function useAssistantDeliveries(host: DeliveryHost, options: DeliveryOptions = {}): void {
  const channel = options.channel ?? PLATFORM_CHANNEL;
  const mount = options.mount ?? PAGE_MOUNT;
  const retryDelaysMs = options.retryDelaysMs ?? REPORT_RETRY_DELAYS_MS;
  const [nudge, setNudge] = useState(0);
  const latest = useRef(host);
  latest.current = host;
  const running = useRef(false);
  /** A nudge that arrived while a delivery ran, or a delivery just reported: look again once it ends. */
  const missed = useRef(false);
  /** Delivered texts whose turn has not ended yet: when it does, the session's reply goes back to the assistant. */
  const watches = useRef<ReplyWatch[]>([]);
  const [watchAdded, setWatchAdded] = useState(0);
  const watching = host.convs !== undefined && channel.reply !== undefined;

  // Each change of the view's sessions (or a new watch) settles the watches whose turn is over, once each.
  useEffect(() => {
    const convs = latest.current.convs;
    const reply = channel.reply;
    if (convs === undefined || reply === undefined || watches.current.length === 0) return;
    const settled: { watch: ReplyWatch; report: ProjectReplyReport }[] = [];
    watches.current = watches.current.filter((watch) => {
      const report = watchedTurnOutcome(watch, convs[watch.sessionId]);
      if (report === null) return true;
      settled.push({ watch, report });
      return false;
    });
    // A reply that does not reach the host is lost with it: the host says nothing to keryx then either.
    for (const { watch, report } of settled) void reply(watch.id, report).catch(() => false);
    // `host.convs` is what changes; `latest` reads it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host.convs, watchAdded]);

  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    void channel.listen(() => setNudge((n) => n + 1)).then((unlisten) => {
      if (alive) off = unlisten;
      else unlisten();
    });
    return () => {
      alive = false;
      off?.();
    };
    // The channel is fixed for the view's life (the platform's, or a test's).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readiness = deliveryReadiness(host.state, host.fatal);
  const readinessKey = "reason" in readiness ? `${readiness.kind}:${readiness.reason}` : readiness.kind;

  useEffect(() => {
    if (readiness.kind === "wait") return;
    if (running.current) {
      missed.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        // Taking it claims it: the host no longer drops it as "nothing was sent", and waits for this page's report.
        const delivery = await channel.take(mount);
        if (!delivery) return;
        const refusal = refusalFor(readiness, delivery);
        // Items numbered from here on are newer than this delivery (a new session starts numbering afresh).
        const shown = delivery.targetSession ?? latest.current.state.sessionId;
        const afterId = delivery.newSession || !shown ? 0 : (latest.current.convs?.[shown]?.nextId ?? 0);
        const report = refusal !== null ? { error: refusal } : await deliverToSession(delivery, deliverySurface(() => latest.current, channel.wanted));
        await reportUntilReached(channel, delivery.id, report, retryDelaysMs);
        // A model switch, an ask and a bare stop start no turn: there is no reply to return. A stop's text that was not
        // taken starts none either.
        const startsTurn = !delivery.setModel && !delivery.ask && (!delivery.stop || (delivery.text.trim() !== "" && "sessionId" in report && report.sent !== false));
        if (watching && "sessionId" in report && startsTurn) {
          watches.current = [...watches.current, { id: delivery.id, sessionId: report.sessionId, text: delivery.text, afterId }];
          setWatchAdded((n) => n + 1);
        }
        // Another text may be waiting behind this one.
        missed.current = true;
      } catch {
        // The host could not be reached, also after the retries: it answers the text as unknown once its wait runs out,
        // or as soon as a reloaded page of this view takes again, and tells the assistant.
      } finally {
        running.current = false;
        if (missed.current) {
          missed.current = false;
          setNudge((n) => n + 1);
        }
      }
    })();
    // `readinessKey` stands for `readiness`; `nudge` is a new delivery waiting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readinessKey, nudge]);
}
