import { deleteJson, getJson } from "../../api/client";
import { currentSubscription, support, unsubscribe } from "./browser";

/*
 * The types and paths below mirror the wire contract of the Hub's push routes
 * (src/hub/push/contract.ts). They are declared here so this module does not depend on that file;
 * they can become a type-only import of it.
 */
export type PushLocale = "en" | "ru";
export type PushConfig = {
  available: boolean;
  reason?: "disabled" | "no-public-origin";
  /** The base64url uncompressed P-256 point the browser subscribes with. */
  publicKey?: string;
  /** False when the Hub never notifies the signed-in person's role. A Hub that does not say is read as true. */
  receives?: boolean;
};
export type PushDevice = {
  id: string;
  deviceName: string;
  /** SHA-256 hex of the endpoint; the endpoint and the keys never come back from the Hub. */
  endpointDigest: string;
  locale: PushLocale;
  createdAt: string;
  lastDeliveredAt?: string;
};
export type ListPushDevicesResponse = { subscriptions: PushDevice[] };
export type PushDeviceResponse = { subscription: PushDevice };
export type CreatePushDeviceRequest = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceName: string;
  locale: PushLocale;
};
export type PushPresenceKind = "shell" | "session";
export type PushPresenceRequest = { projectId: string; kind: PushPresenceKind; id: string };

/** `deviceName` is 1 to 100 code points on the Hub; maxLength counts UTF-16 units, so it is never looser. */
export const DEVICE_NAME_MAX = 100;

/** Paths under /hub/v1, which the client adds. */
export const pushPaths = {
  config: "/push/config",
  subscriptions: "/push/subscriptions",
  subscription: (id: string) => "/push/subscriptions/" + encodeURIComponent(id),
  presence: "/push/presence",
} as const;

const SIGN_OUT_BUDGET_MS = 2_000;

async function revokeHubRow(digest: string): Promise<void> {
  const { subscriptions } = await getJson<ListPushDevicesResponse>(pushPaths.subscriptions);
  const row = subscriptions.find((device) => device.endpointDigest === digest);
  if (row) await deleteJson<PushDeviceResponse>(pushPaths.subscription(row.id));
}

async function revokeThisDevice(): Promise<void> {
  if (!support()) return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  // Independent: the browser lets go of its subscription whether or not the Hub answers,
  // and a Hub row whose browser subscription is gone removes itself at the next send.
  await Promise.allSettled([revokeHubRow(subscription.digest), unsubscribe()]);
}

/**
 * Before an explicit sign-out: stop notifying this device. Best effort and bounded — it never
 * throws and never holds the sign-out for more than `budgetMs`.
 */
export async function revokeThisDeviceBeforeSignOut(budgetMs = SIGN_OUT_BUDGET_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A timer and not an AbortSignal: the browser's own unsubscribe takes no signal, so the wait
  // itself is what has to end. The Hub requests still running are cancelled by the sign-out.
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  try {
    await Promise.race([revokeThisDevice(), budget]);
  } catch {
    /* Best effort: a sign-out must not fail because a device could not be revoked. The Hub drops
       the row by itself once the push service reports the subscription gone. */
  } finally {
    clearTimeout(timer);
  }
}
