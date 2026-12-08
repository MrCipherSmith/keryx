import { PUSH_QUEUE_MAX, PUSH_REQUEST_TIMEOUT_MS, PUSH_TOKEN_SECONDS, type PushNotice } from "./contract";
import { endpointAllowed } from "./endpoint-policy";
import type { PushSubscriptionRepository } from "./subscriptions";
import { pushRequest, type RandomBytes, type ServerKeys } from "./web-push";

export type PushFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What became of the messages handed to the sender since the Hub started. */
export type PushCounters = {
  /** The push service accepted the message. */
  delivered: number;
  /** The push service reported the subscription gone (404 or 410); the row was removed. */
  removed: number;
  /** Any other status, a network error or a timeout; the row is kept and nothing is retried. */
  failed: number;
  /** The stored endpoint is outside the endpoint policy; it was not called. */
  refused: number;
  /** Dropped as the oldest waiting message of a full queue. */
  dropped: number;
};

type Dependencies = {
  subscriptions: PushSubscriptionRepository;
  /** The application server key pair, generated on first need. */
  keys: () => ServerKeys;
  /** `sub` of the server token: the Hub's public origin. */
  subject: string;
  endpointHosts: readonly string[];
  fetch: PushFetch;
  randomBytes?: RandomBytes;
  now: () => number;
};

type Job = { subscriptionId: string; notice: PushNotice };

/** Requests to push services in flight at once. */
const CONCURRENCY = 10;

/**
 * Sends push messages off the caller's path. `send` only queues: the work
 * starts on a later turn of the event loop, never inside the request or the
 * store transaction that caused it. A push is a hint, so nothing is retried
 * and nothing is kept on disk.
 */
export function createPushSender(dependencies: Dependencies) {
  const { subscriptions, keys, subject, endpointHosts, fetch: callPushService, randomBytes, now } = dependencies;
  const counters: PushCounters = { delivered: 0, removed: 0, failed: 0, refused: 0, dropped: 0 };
  const waiting: Job[] = [];
  const settlers = new Set<() => void>();
  const stopping = new AbortController();
  let active = 0;
  let scheduled = false;
  let stopped = false;

  // Once stopped nothing is waited for: a request the push service never answers must not hold the Hub's stop.
  const idle = (): boolean => stopped || (waiting.length === 0 && active === 0);
  const notifySettled = (): void => {
    if (!idle()) return;
    for (const resolve of settlers) resolve();
    settlers.clear();
  };

  /** Calls the push service once and reports its status; the response body is not read. */
  async function post(job: Job): Promise<number | "skipped" | "refused"> {
    // Read at send time: a subscription revoked while its message waited receives nothing.
    const subscription = subscriptions.get(job.subscriptionId);
    if (!subscription) return "skipped";
    if (!endpointAllowed(subscription.endpoint, endpointHosts)) return "refused";
    const { headers, body } = pushRequest({
      endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth,
      message: { v: 1, ...job.notice, lang: subscription.locale },
      keys: keys(), subject, expiresAt: Math.floor(now() / 1000) + PUSH_TOKEN_SECONDS,
      ...(randomBytes ? { randomBytes } : {}),
    });
    const response = await callPushService(subscription.endpoint, { method: "POST", headers, body: new Uint8Array(body), redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS), stopping.signal]) });
    // Best effort: an unread body only holds the connection until it is collected.
    void response.body?.cancel().catch(() => undefined);
    return response.status;
  }

  async function deliver(job: Job): Promise<void> {
    let outcome: Awaited<ReturnType<typeof post>>;
    try { outcome = await post(job); } catch {
      // A push is a hint and the application shows the state itself: the failure is counted, the row kept, nothing retried.
      if (!stopped) counters.failed += 1;
      return;
    }
    // The store is closed once the Hub stops; an answer that arrives later is not recorded.
    if (stopped || outcome === "skipped") return;
    if (outcome === "refused") { counters.refused += 1; return; }
    if (outcome >= 200 && outcome < 300) { subscriptions.recordDelivery(job.subscriptionId, new Date(now()).toISOString()); counters.delivered += 1; return; }
    if (outcome === 404 || outcome === 410) { subscriptions.remove(job.subscriptionId); counters.removed += 1; return; }
    counters.failed += 1;
  }

  function pump(): void {
    scheduled = false;
    while (!stopped && active < CONCURRENCY && waiting.length > 0) {
      const job = waiting.shift()!; // Not empty: the loop condition just checked the length.
      active += 1;
      void deliver(job)
        .catch((error: unknown) => { counters.failed += 1; console.error("Hub push delivery failed", error instanceof Error ? error.name : "UnknownError"); })
        .finally(() => { active -= 1; pump(); notifySettled(); });
    }
    notifySettled();
  }

  return {
    /** Queues one message per named subscription and returns at once. */
    send(subscriptionIds: readonly string[], notice: PushNotice): void {
      if (stopped) return;
      for (const subscriptionId of subscriptionIds) {
        waiting.push({ subscriptionId, notice });
        if (waiting.length > PUSH_QUEUE_MAX) { waiting.shift(); counters.dropped += 1; }
      }
      if (scheduled || waiting.length === 0) return;
      scheduled = true;
      setImmediate(pump);
    },
    /** Resolves once nothing waits and nothing is in flight, or at once after `stop`. */
    settle(): Promise<void> {
      if (idle()) return Promise.resolve();
      return new Promise<void>((resolve) => { settlers.add(resolve); });
    },
    /** Drops what waits and aborts what is in flight. Later calls of `send` are ignored. */
    stop(): void {
      if (stopped) return;
      stopped = true;
      waiting.length = 0;
      stopping.abort();
      notifySettled();
    },
    counters(): PushCounters {
      return { ...counters };
    },
  };
}

export type PushSender = ReturnType<typeof createPushSender>;
