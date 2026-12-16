import { useEffect, useRef, useState } from "react";
import {
  assistantDeliveryResult,
  assistantDeliveryWanted,
  assistantTakeDelivery,
  onAssistantDelivery,
} from "../platform/assistant";
import { deliverToSession, deliveryReadiness, type DeliveryState, type DeliverySurface } from "./sendToProject";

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

/**
 * Takes the texts the assistant chat sends to this project view (`_keryx/assistant/send_to_project`) and submits each to
 * the view's session once it is ready. The host opened or brought the view forward and waits for the report; a view whose
 * session never becomes ready is timed out there. One delivery at a time, oldest first: after each report the next
 * waiting one is taken. A session running a turn takes the text into its queue (`deliverToSession`).
 */
export function useAssistantDeliveries(host: DeliveryHost): void {
  const [nudge, setNudge] = useState(0);
  const latest = useRef(host);
  latest.current = host;
  const running = useRef(false);
  /** A nudge that arrived while a delivery ran, or a delivery just reported: look again once it ends. */
  const missed = useRef(false);

  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    void onAssistantDelivery(() => setNudge((n) => n + 1)).then((unlisten) => {
      if (alive) off = unlisten;
      else unlisten();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  const readiness = deliveryReadiness(host.state, host.fatal);
  const readinessKey = readiness.kind === "failed" ? `failed:${readiness.reason}` : readiness.kind;

  useEffect(() => {
    if (readiness.kind === "wait") return;
    if (running.current) {
      missed.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        // Taking it claims it: the host no longer drops it as "nothing was sent", and waits for this report.
        const delivery = await assistantTakeDelivery();
        if (!delivery) return;
        const report = readiness.kind === "failed" ? { error: readiness.reason } : await deliverToSession(delivery, deliverySurface(() => latest.current));
        await assistantDeliveryResult(delivery.id, report);
        // Another text may be waiting behind this one.
        missed.current = true;
      } catch {
        // The host could not be reached: it times the delivery out and tells the assistant why.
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
