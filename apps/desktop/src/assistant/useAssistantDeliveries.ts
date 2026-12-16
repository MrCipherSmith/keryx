import { useEffect, useRef, useState } from "react";
import {
  assistantDeliveryResult,
  assistantDeliveryWanted,
  assistantTakeDelivery,
  onAssistantDelivery,
  type AssistantDelivery,
  type AssistantDeliveryReport,
} from "../platform/assistant";
import { deliverToSession, deliveryReadiness, refusalFor, type DeliveryState, type DeliverySurface } from "./sendToProject";

/** The project view's session, as `useAcpSession` returns it (only what a delivery needs). */
export interface DeliveryHost {
  state: DeliveryState;
  fatal: unknown;
  newSession(): Promise<string | null>;
  canStartTurn(sessionId: string): boolean;
  sendPrompt(text: string, target?: string): boolean;
  queuePrompt(text: string, sessionId: string): boolean;
  queuePaused(sessionId: string): boolean;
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
    canStartTurn: (sessionId) => host().canStartTurn(sessionId),
    sendPrompt: (text, sessionId) => host().sendPrompt(text, sessionId),
    queuePrompt: (text, sessionId) => host().queuePrompt(text, sessionId),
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
}

const PLATFORM_CHANNEL: DeliveryChannel = {
  take: (mount) => assistantTakeDelivery(mount),
  report: assistantDeliveryResult,
  wanted: wantedByHost,
  listen: onAssistantDelivery,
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
 * could not be reached for is sent again (review r2 F-016): the texts behind it wait for it.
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
        const report = refusal !== null ? { error: refusal } : await deliverToSession(delivery, deliverySurface(() => latest.current, channel.wanted));
        await reportUntilReached(channel, delivery.id, report, retryDelaysMs);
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
