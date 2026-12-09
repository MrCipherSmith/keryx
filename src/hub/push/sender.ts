import { PUSH_QUEUE_MAX, PUSH_REQUEST_TIMEOUT_MS, PUSH_TOKEN_SECONDS, type PushNotice } from "./contract";
import { endpointAllowed } from "./endpoint-policy";
import type { PushCounters } from "./port";
import type { PushSubscriptionRepository } from "./subscriptions";
import { pushRequest, serverToken, type RandomBytes, type ServerKeys } from "./web-push";

export type PushFetch = (url: string, init: RequestInit) => Promise<Response>;

export type { PushCounters } from "./port";

type Dependencies = {
  subscriptions: Pick<PushSubscriptionRepository, "get" | "remove" | "recordDeliveries">;
  /** The application server key pair, generated on first need. */
  keys: () => ServerKeys;
  /** `sub` of the server token: the Hub's public origin. */
  subject: string;
  endpointHosts: readonly string[];
  fetch: PushFetch;
  randomBytes?: RandomBytes;
  now: () => number;
  /** How long one request may take; the contract's value unless a test shortens it. */
  requestTimeoutMs?: number;
  /** Calls `run` once after `ms` unless the returned function is called first; the real timer unless a test drives time itself. */
  timer?: (run: () => void, ms: number) => () => void;
};

/** What the sender itself counts; the Hub adds the events that never reached it. */
export type PushSenderCounters = Omit<PushCounters, "throttled">;

/** `origin` is the push service the subscription's endpoint is on, read when first needed; `null` when the row is gone or its endpoint is no URL. */
type Job = { subscriptionId: string; notice: PushNotice; origin?: string | null };
/** What the sender remembers of one push service. */
type Host = { active: number; timeouts: number; closedUntil: number };

/** Requests to push services in flight at once. */
const CONCURRENCY = 10;
/** Of those, to one push service: a service that stops answering cannot hold every slot. */
export const PUSH_HOST_CONCURRENCY = 3;
/** Requests to one push service that timed out in a row before it is left alone for a while. */
export const PUSH_HOST_TIMEOUTS = 3;
/** How long a push service that stopped answering is left alone; what is for it meanwhile is not sent. Then one timeout closes it again. */
export const PUSH_HOST_COOL_DOWN_MS = 30_000;
/** Delivery times written at once when the sender does not go idle. */
const STAMP_BATCH = 64;
/** Push services remembered at most (tokens and state); a Hub talks to a handful. */
const HOSTS_MAX = 64;

/**
 * Sends push messages off the caller's path. `send` only queues: the work
 * starts on a later turn of the event loop, never inside the request or the
 * store transaction that caused it. A push is a hint, so nothing is retried
 * and nothing is kept on disk.
 *
 * One push service cannot starve the others: it holds a bounded share of the
 * requests in flight, it is left alone for a while once its requests time
 * out in a row, and a full queue drops what waits for the service with the
 * most waiting messages first.
 */
export function createPushSender(dependencies: Dependencies) {
  const { subscriptions, keys, subject, endpointHosts, fetch: callPushService, randomBytes, now } = dependencies;
  const requestTimeoutMs = dependencies.requestTimeoutMs ?? PUSH_REQUEST_TIMEOUT_MS;
  const startTimer = dependencies.timer ?? ((run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); });
  const counters: PushSenderCounters = { delivered: 0, removed: 0, failed: 0, refused: 0, dropped: 0, shed: 0 };
  const waiting: Job[] = [];
  const settlers = new Set<() => void>();
  const inFlight = new Set<AbortController>();
  const hosts = new Map<string, Host>();
  const tokens = new Map<string, { token: string; expiresAt: number; publicKey: string }>();
  const delivered = new Map<string, string>();
  let active = 0;
  let scheduled = false;
  let stopped = false;

  /** Writes the delivery times collected so far in one transaction: the time is only shown in the device list. */
  function stamp(): void {
    if (delivered.size === 0) return;
    const entries = [...delivered];
    delivered.clear();
    try { subscriptions.recordDeliveries(entries); } catch (error) {
      console.error("Hub push delivery times were not stored", error instanceof Error ? error.name : "UnknownError");
    }
  }

  // Once stopped nothing is waited for: a request the push service never answers must not hold the Hub's stop.
  const idle = (): boolean => stopped || (waiting.length === 0 && active === 0);
  const notifySettled = (): void => {
    if (!idle()) return;
    if (!stopped) stamp();
    for (const resolve of settlers) resolve();
    settlers.clear();
  };

  function originOf(job: Job): string | null {
    if (job.origin === undefined) {
      const endpoint = subscriptions.get(job.subscriptionId)?.endpoint;
      try { job.origin = endpoint === undefined ? null : new URL(endpoint).origin; } catch { job.origin = null; }
    }
    return job.origin;
  }
  function hostOf(origin: string): Host {
    let host = hosts.get(origin);
    if (!host) {
      host = { active: 0, timeouts: 0, closedUntil: 0 };
      hosts.set(origin, host);
      for (const [oldest, state] of hosts) {
        if (hosts.size <= HOSTS_MAX) break;
        if (state.active === 0 && state !== host) hosts.delete(oldest);
      }
    }
    return host;
  }

  /** The server token for one push service, signed once and used until half its life has passed. */
  function tokenFor(audience: string): string {
    const pair = keys();
    const seconds = Math.floor(now() / 1000);
    const held = tokens.get(audience);
    if (held && held.publicKey === pair.publicKey && held.expiresAt - seconds >= PUSH_TOKEN_SECONDS / 2) return held.token;
    const expiresAt = seconds + PUSH_TOKEN_SECONDS;
    const token = serverToken({ keys: pair, audience, subject, expiresAt });
    tokens.delete(audience);
    tokens.set(audience, { token, expiresAt, publicKey: pair.publicKey });
    for (const oldest of tokens.keys()) {
      if (tokens.size <= HOSTS_MAX) break;
      tokens.delete(oldest);
    }
    return token;
  }

  /** Calls the push service once and reports its status; the response body is not read. */
  async function post(job: Job, timing: { timedOut: boolean }): Promise<number | "skipped" | "refused"> {
    // Read at send time: a subscription revoked while its message waited receives nothing.
    const subscription = subscriptions.get(job.subscriptionId);
    if (!subscription) return "skipped";
    if (!endpointAllowed(subscription.endpoint, endpointHosts)) return "refused";
    const seconds = Math.floor(now() / 1000);
    const { headers, body } = pushRequest({
      endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth,
      message: { v: 1, ...job.notice, lang: subscription.locale },
      keys: keys(), subject, expiresAt: seconds + PUSH_TOKEN_SECONDS, token: tokenFor(new URL(subscription.endpoint).origin),
      ...(randomBytes ? { randomBytes } : {}),
    });
    // One controller per request, forgotten when the request ends: nothing accumulates on a signal that lives as long as the Hub.
    const controller = new AbortController();
    const cancelTimer = startTimer(() => { timing.timedOut = true; controller.abort(new DOMException("The push service did not answer in time", "TimeoutError")); }, requestTimeoutMs);
    inFlight.add(controller);
    try {
      const response = await callPushService(subscription.endpoint, { method: "POST", headers, body: new Uint8Array(body), redirect: "error", signal: controller.signal });
      // Best effort: an unread body only holds the connection until it is collected.
      void response.body?.cancel().catch(() => undefined);
      return response.status;
    } finally {
      cancelTimer();
      inFlight.delete(controller);
    }
  }

  async function deliver(job: Job, host: Host): Promise<void> {
    const timing = { timedOut: false };
    let outcome: Awaited<ReturnType<typeof post>>;
    try { outcome = await post(job, timing); } catch {
      if (stopped) return;
      // A push is a hint and the application shows the state itself: the failure is counted, the row kept, nothing retried.
      counters.failed += 1;
      if (!timing.timedOut) return;
      host.timeouts += 1;
      if (host.timeouts >= PUSH_HOST_TIMEOUTS) {
        host.closedUntil = now() + PUSH_HOST_COOL_DOWN_MS;
        // Open again after the cool-down, on probation: the next timeout closes it at once.
        host.timeouts = PUSH_HOST_TIMEOUTS - 1;
      }
      return;
    }
    // The store is closed once the Hub stops; an answer that arrives later is not recorded.
    if (stopped || outcome === "skipped") return;
    if (outcome === "refused") { counters.refused += 1; return; }
    // Any answer shows the service is there.
    host.timeouts = 0;
    if (outcome >= 200 && outcome < 300) {
      delivered.set(job.subscriptionId, new Date(now()).toISOString());
      counters.delivered += 1;
      if (delivered.size >= STAMP_BATCH) stamp();
      return;
    }
    if (outcome === 404 || outcome === 410) { subscriptions.remove(job.subscriptionId); delivered.delete(job.subscriptionId); counters.removed += 1; return; }
    counters.failed += 1;
  }

  function pump(): void {
    scheduled = false;
    for (let index = 0; !stopped && active < CONCURRENCY && index < waiting.length;) {
      const job = waiting[index]!; // In range: the loop condition just checked the index.
      const host = hostOf(originOf(job) ?? "");
      if (host.closedUntil > now()) { waiting.splice(index, 1); counters.shed += 1; continue; }
      // Left in place for the pass that follows the end of one of this service's requests; what is behind it goes first.
      if (host.active >= PUSH_HOST_CONCURRENCY) { index += 1; continue; }
      waiting.splice(index, 1);
      active += 1;
      host.active += 1;
      void deliver(job, host)
        .catch((error: unknown) => { counters.failed += 1; console.error("Hub push delivery failed", error instanceof Error ? error.name : "UnknownError"); })
        .finally(() => { active -= 1; host.active -= 1; pump(); notifySettled(); });
    }
    notifySettled();
  }

  /** Makes room in a full queue: the oldest message of the push service with the most messages waiting, so a stalled service loses its own first. */
  function dropOne(): void {
    const counts = new Map<string, number>();
    let most = "", size = 0;
    for (const job of waiting) {
      const origin = originOf(job) ?? "";
      const count = (counts.get(origin) ?? 0) + 1;
      counts.set(origin, count);
      if (count > size) { most = origin; size = count; }
    }
    const index = waiting.findIndex((job) => (job.origin ?? "") === most);
    waiting.splice(Math.max(index, 0), 1);
    counters.dropped += 1;
  }

  return {
    /** Queues one message per named subscription and returns at once. */
    send(subscriptionIds: readonly string[], notice: PushNotice): void {
      if (stopped) return;
      for (const subscriptionId of subscriptionIds) {
        waiting.push({ subscriptionId, notice });
        if (waiting.length > PUSH_QUEUE_MAX) dropOne();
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
      // The store is still open here: what was delivered so far is recorded before it may close.
      stamp();
      stopped = true;
      waiting.length = 0;
      for (const controller of inFlight) controller.abort();
      inFlight.clear();
      notifySettled();
    },
    counters(): PushSenderCounters {
      return { ...counters };
    },
  };
}

export type PushSender = ReturnType<typeof createPushSender>;
