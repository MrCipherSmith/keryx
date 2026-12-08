/**
 * Hub Web Push wire contract: the `/hub/v1/push` routes, the encrypted push
 * message and the limits both sides hold.
 *
 * This module is shared by the Hub server and the web application. It imports
 * nothing, so the web application can take its types without the Hub server.
 */

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Devices one person may hold. */
export const PUSH_DEVICE_LIMIT = 20;
/** Code points of a device name, after trimming. */
export const PUSH_DEVICE_NAME_MAX = 100;
/** Bytes of a request body on the push routes. */
export const PUSH_REQUEST_MAX_BYTES = 8 * 1024;
/** Messages that may wait for the push service; beyond that the oldest is dropped. */
export const PUSH_QUEUE_MAX = 256;
/** `TTL` header: how long the push service keeps an undelivered message. */
export const PUSH_TTL_SECONDS = 3600;
/** Lifetime of the application server token. */
export const PUSH_TOKEN_SECONDS = 12 * 60 * 60;
/** Time limit of one request to the push service. */
export const PUSH_REQUEST_TIMEOUT_MS = 10_000;
export const PUSH_PRESENCE_SECONDS_DEFAULT = 60;
/** The page reports presence every 20 seconds: a shorter window would lapse between two reports. 0, which turns the hold-back off, is the one value below it. */
export const PUSH_PRESENCE_SECONDS_MIN = 30;
export const PUSH_PRESENCE_SECONDS_MAX = 3600;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Every error code a push route answers with; the Hub's general codes (`unauthorized`, `origin-denied`) come before a request reaches them. */
export const PUSH_ERROR_CODES = ["individual-account-required", "push-endpoint-refused", "push-unavailable", "subscription-limit-reached", "invalid-request", "quota-exceeded", "not-found", "access-denied", "method-not-allowed"] as const;
export type PushErrorCode = (typeof PUSH_ERROR_CODES)[number];

// ---------------------------------------------------------------------------
// Devices and routes
// ---------------------------------------------------------------------------

export const PUSH_LOCALES = ["en", "ru"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];

/** A registered browser subscription as its owner sees it. The endpoint and the keys are never returned. */
export type PushDevice = {
  id: string;
  deviceName: string;
  /** SHA-256 hex of the endpoint URL: lets a browser recognise its own subscription. */
  endpointDigest: string;
  locale: PushLocale;
  createdAt: string;
  lastDeliveredAt?: string;
};

export type PushUnavailableReason = "disabled" | "no-public-origin";

/**
 * `GET /hub/v1/push/config`. `publicKey` is the base64url uncompressed P-256 point.
 * `receives` says whether the caller's role, read at this request, is one the Hub sends pushes to: true for an operator, false for a reviewer.
 */
export type PushConfigResponse = { available: boolean; reason?: PushUnavailableReason; publicKey?: string; receives: boolean };

/** `GET /hub/v1/push/subscriptions`, newest first. */
export type ListPushSubscriptionsResponse = { subscriptions: PushDevice[] };

/** `POST /hub/v1/push/subscriptions`. `keys` are the browser's base64url values. */
export type CreatePushSubscriptionRequest = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceName: string;
  locale: PushLocale;
};
export type CreatePushSubscriptionResponse = { subscription: PushDevice };

/** `DELETE /hub/v1/push/subscriptions/<id>`. */
export type RevokePushSubscriptionResponse = { subscription: PushDevice };

export const PUSH_TARGET_KINDS = ["shell", "session"] as const;
export type PushTargetKind = (typeof PUSH_TARGET_KINDS)[number];

/** `POST /hub/v1/push/presence`: the page shows this session right now. */
export type PushPresenceRequest = { projectId: string; kind: PushTargetKind; id: string };
export type PushPresenceResponse = { ok: true };

// ---------------------------------------------------------------------------
// The push message
// ---------------------------------------------------------------------------

export const PUSH_MESSAGE_TYPES = ["approval-waiting", "question-waiting", "turn-finished", "share-lost"] as const;
export type PushMessageType = (typeof PUSH_MESSAGE_TYPES)[number];

/** What happened, before it is addressed to a device: a message without its version and language. */
export type PushNotice = {
  type: PushMessageType;
  kind: PushTargetKind;
  projectId: string;
  /** The live shell id or the Hub session id, by `kind`. */
  id: string;
};

/** The encrypted JSON body of a push. Nothing else is sent. */
export type PushMessage = PushNotice & { v: 1; lang: PushLocale };

/** The two types a person must answer are sent with `Urgency: high`. */
export function pushUrgency(type: PushMessageType): "high" | "normal" {
  return type === "approval-waiting" || type === "question-waiting" ? "high" : "normal";
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const PUSH_ROOT = "/hub/v1/push";

export function pushConfigPath(): string {
  return `${PUSH_ROOT}/config`;
}

export function pushSubscriptionsPath(): string {
  return `${PUSH_ROOT}/subscriptions`;
}

export function pushSubscriptionPath(id: string): string {
  return `${PUSH_ROOT}/subscriptions/${encodeURIComponent(id)}`;
}

export function pushPresencePath(): string {
  return `${PUSH_ROOT}/presence`;
}

/** Where a click on the notification leads inside the web application. */
export function pushClickTarget(message: Pick<PushMessage, "type" | "kind" | "projectId" | "id">): string {
  const base = `/?project=${encodeURIComponent(message.projectId)}&view=sessions`;
  if (message.type === "share-lost") return base;
  return `${base}&${message.kind === "shell" ? "shell" : "session"}=${encodeURIComponent(message.id)}`;
}
