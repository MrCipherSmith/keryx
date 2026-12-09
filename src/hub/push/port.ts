import type { PushNotice, PushUnavailableReason } from "./contract";

/**
 * What the rest of the Hub sees of Web Push: the member the application
 * carries, and the types its callers exchange with it. This file depends on
 * the wire contract alone, so the Hub's shared contract module can name the
 * push member without taking in the push server (keys, sender, storage).
 */

/** The identity a principal is rebuilt from at send time, as a personal token stores it. */
export type PushOwner = { ownerId: string; issuer: string; subject: string; email: string };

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
  /** Dropped from a full queue: the oldest waiting message of the push service with the most messages waiting. */
  dropped: number;
  /** Not sent because the push service it is for had just stopped answering. */
  shed: number;
  /** A live-shell event nobody was told about, because its machine reported more of them than one machine may. */
  throttled: number;
};

export type PushAvailability = { available: true } | { available: false; reason: PushUnavailableReason };

/**
 * What became of a trigger. `held-at-terminal`: nobody was told, because the
 * shell is in use at its terminal; the caller may offer the same notice again.
 * `offered`: everyone it is for was told or was left out for a reason of their
 * own (their page shows the session), so it is not offered again.
 */
export type PushTriggerOutcome = "offered" | "held-at-terminal";

/** The push member of the Hub application. */
export type HubPushPort = {
  availability(): PushAvailability;
  /** The presence window; 0 turns suppression off. */
  presenceSeconds: number;
  /** Every person who holds a device, once, with the identity to rebuild their principal from. */
  owners(): PushOwner[];
  /** Queues the notice for every device of the named owners and returns at once. Sends nothing while push is unavailable. */
  notify(message: { ownerIds: readonly string[]; notice: PushNotice }): void;
  /**
   * Something happened to a session: tells every operator who may open its project, or with `onlyFor` only the person
   * with that principal id, except who is looking at it, and says whether the terminal held it back. Returns at once and never throws.
   */
  trigger(notice: PushNotice, onlyFor?: string): PushTriggerOutcome;
  /** Somebody is working at the terminal of this live shell: its pushes are held back for everyone for one presence window. */
  locallyActive(shellId: string): void;
  /** A live-shell event was not offered because its machine is over its allowance; counted as `throttled`. */
  throttled(): void;
  /** Queues the notice for the named subscriptions and returns at once. */
  sendTo(subscriptionIds: readonly string[], notice: PushNotice): void;
  /** Resolves once nothing waits and nothing is in flight, or at once after `stop`. */
  settle(): Promise<void>;
  /** Drops what waits and aborts what is in flight; the store may be closed afterwards. */
  stop(): void;
  counters(): PushCounters;
};
