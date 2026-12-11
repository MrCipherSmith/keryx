import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { PUSH_DEVICE_LIMIT, type PushDevice, type PushLocale } from "./contract";

import type { PushOwner } from "./port";

export type { PushOwner } from "./port";

/**
 * A subscription as stored: the device its owner sees, plus the endpoint, the browser keys and the owner's identity.
 * Only `get` returns it, for the sender; what an owner-facing route gets is a `PushDevice`, mapped here.
 */
export type StoredPushSubscription = PushDevice & PushOwner & { endpoint: string; p256dh: string; auth: string };

export type NewPushSubscription = PushOwner & { endpoint: string; p256dh: string; auth: string; deviceName: string; locale: PushLocale };

export type PushSubscriptionSaveOutcome = { kind: "saved"; subscription: PushDevice } | { kind: "limit-reached" };

export function migratePushSubscriptions(db: Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS hub_push_subscription (id TEXT PRIMARY KEY, ownerId TEXT NOT NULL, endpointDigest TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)));" +
      "CREATE INDEX IF NOT EXISTS hub_push_subscription_owner ON hub_push_subscription(ownerId)",
  );
}

export const endpointDigestOf = (endpoint: string): string => createHash("sha256").update(endpoint, "utf8").digest("hex");

/** What the owner may see of a stored subscription. */
function toPushDevice(stored: StoredPushSubscription): PushDevice {
  return {
    id: stored.id, deviceName: stored.deviceName, endpointDigest: stored.endpointDigest, locale: stored.locale, createdAt: stored.createdAt,
    ...(stored.lastDeliveredAt === undefined ? {} : { lastDeliveredAt: stored.lastDeliveredAt }),
  };
}

type Row = { body: string };
const parse = (row: Row): StoredPushSubscription => JSON.parse(row.body) as StoredPushSubscription;

/** Push subscription storage. One endpoint is one row: a browser profile has one owner. */
export function pushSubscriptionRepository(db: Database) {
  migratePushSubscriptions(db);
  const insert = db.query<unknown, [string, string, string, string]>("INSERT INTO hub_push_subscription(id, ownerId, endpointDigest, body) VALUES (?, ?, ?, ?)");
  const update = db.query<unknown, [string, string]>("UPDATE hub_push_subscription SET body=? WHERE id=?");
  const byOwner = db.query<Row, [string]>("SELECT body FROM hub_push_subscription WHERE ownerId=? ORDER BY json_extract(body,'$.createdAt') DESC, rowid DESC");
  const byId = db.query<Row, [string]>("SELECT body FROM hub_push_subscription WHERE id=?");
  const byEndpoint = db.query<Row, [string]>("SELECT body FROM hub_push_subscription WHERE endpointDigest=?");
  const ownerCount = db.query<{ count: number }, [string]>("SELECT count(*) AS count FROM hub_push_subscription WHERE ownerId=?");
  const removeById = db.query<unknown, [string]>("DELETE FROM hub_push_subscription WHERE id=?");
  const stamp = db.query<unknown, [string, string]>("UPDATE hub_push_subscription SET body=json_set(body,'$.lastDeliveredAt',?) WHERE id=?");
  const newestPerOwner = db.query<Row, []>("SELECT body FROM hub_push_subscription ORDER BY ownerId, json_extract(body,'$.createdAt') DESC, rowid DESC");

  return {
    /**
     * Registers an endpoint. An endpoint the owner already holds keeps its id and takes the new keys, name and locale;
     * one another person holds moves to the caller as a new device. A new device is refused beyond the owner's limit.
     */
    save(input: NewPushSubscription, at: string): PushSubscriptionSaveOutcome {
      return db.transaction((): PushSubscriptionSaveOutcome => {
        const endpointDigest = endpointDigestOf(input.endpoint);
        const existingRow = byEndpoint.get(endpointDigest);
        const existing = existingRow ? parse(existingRow) : undefined;
        if (existing?.ownerId === input.ownerId) {
          const replaced: StoredPushSubscription = { ...existing, ...input };
          update.run(JSON.stringify(replaced), existing.id);
          return { kind: "saved", subscription: toPushDevice(replaced) };
        }
        if ((ownerCount.get(input.ownerId)?.count ?? 0) >= PUSH_DEVICE_LIMIT) return { kind: "limit-reached" };
        if (existing) removeById.run(existing.id);
        const subscription: StoredPushSubscription = { id: randomUUID(), ...input, endpointDigest, createdAt: at };
        insert.run(subscription.id, subscription.ownerId, endpointDigest, JSON.stringify(subscription));
        return { kind: "saved", subscription: toPushDevice(subscription) };
      })();
    },
    /** The owner's subscriptions, newest first. */
    list(ownerId: string): PushDevice[] {
      return byOwner.all(ownerId).map((row) => toPushDevice(parse(row)));
    },
    /** One subscription by id as stored, whoever owns it, for the sender; `undefined` once it is revoked or removed. */
    get(id: string): StoredPushSubscription | undefined {
      const row = byId.get(id);
      return row ? parse(row) : undefined;
    },
    /** Removes one of the owner's subscriptions. `undefined` when the id is not the owner's. */
    revoke(ownerId: string, id: string): PushDevice | undefined {
      return db.transaction((): PushDevice | undefined => {
        const row = byId.get(id);
        const stored = row ? parse(row) : undefined;
        if (stored?.ownerId !== ownerId) return undefined;
        removeById.run(id);
        return toPushDevice(stored);
      })();
    },
    /** Removes a subscription the push service reported gone. */
    remove(id: string): void {
      removeById.run(id);
    },
    /** Stores when each named subscription last took a message, in one transaction; a row removed meanwhile is passed over. */
    recordDeliveries(entries: readonly (readonly [id: string, at: string])[]): void {
      db.transaction(() => { for (const [id, at] of entries) stamp.run(at, id); })();
    },
    /** Every person who holds a subscription, once, with the identity of their newest one. */
    owners(): PushOwner[] {
      const owners = new Map<string, PushOwner>();
      for (const row of newestPerOwner.all()) {
        const { ownerId, issuer, subject, email } = parse(row);
        if (!owners.has(ownerId)) owners.set(ownerId, { ownerId, issuer, subject, email });
      }
      return [...owners.values()];
    },
  };
}

export type PushSubscriptionRepository = ReturnType<typeof pushSubscriptionRepository>;
