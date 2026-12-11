import { deleteJson, getJson } from "../../api/client";
import {
  PUSH_DEVICE_NAME_MAX,
  pushConfigPath,
  pushPresencePath,
  pushSubscriptionPath,
  pushSubscriptionsPath,
  type CreatePushSubscriptionRequest,
  type CreatePushSubscriptionResponse,
  type ListPushSubscriptionsResponse,
  type PushConfigResponse,
  type PushDevice,
  type PushLocale,
  type PushPresenceRequest,
  type PushTargetKind,
  type RevokePushSubscriptionResponse,
} from "../../../../../src/hub/push/contract";
import { currentSubscription, support, unsubscribe } from "./browser";

/*
 * The wire contract of the Hub's push routes has one owner, src/hub/push/contract.ts, a module that
 * imports nothing: its types, its device-name limit and its paths are taken from there.
 */
export type {
  CreatePushSubscriptionRequest,
  CreatePushSubscriptionResponse,
  ListPushSubscriptionsResponse,
  PushDevice,
  PushLocale,
  PushPresenceRequest,
  PushTargetKind,
};
/** `GET /push/config` as the page reads it: a Hub that does not say `receives` is read as true. */
export type PushConfig = Omit<PushConfigResponse, "receives"> & { receives?: boolean };

/** `deviceName` is 1 to 100 code points on the Hub; maxLength counts UTF-16 units, so it is never looser. */
export const DEVICE_NAME_MAX = PUSH_DEVICE_NAME_MAX;

/** The contract's paths without the `/hub/v1` prefix, which the client adds. */
const underClient = (path: string) => path.slice("/hub/v1".length);
export const pushPaths = {
  config: underClient(pushConfigPath()),
  subscriptions: underClient(pushSubscriptionsPath()),
  subscription: (id: string) => underClient(pushSubscriptionPath(id)),
  presence: underClient(pushPresencePath()),
} as const;

const SIGN_OUT_BUDGET_MS = 2_000;

async function revokeHubRow(digest: string, signal: AbortSignal): Promise<void> {
  const { subscriptions } = await getJson<ListPushSubscriptionsResponse>(pushPaths.subscriptions, signal);
  // The list may have answered in the instant the budget ended: no request starts after that.
  if (signal.aborted) return;
  const row = subscriptions.find((device) => device.endpointDigest === digest);
  if (row) await deleteJson<RevokePushSubscriptionResponse>(pushPaths.subscription(row.id), signal);
}

async function revokeThisDevice(signal: AbortSignal): Promise<void> {
  if (!support()) return;
  const subscription = await currentSubscription();
  if (!subscription || signal.aborted) return;
  // Independent: the browser lets go of its subscription whether or not the Hub answers,
  // and a Hub row whose browser subscription is gone removes itself at the next send.
  // Unconditional on purpose: a sign-out releases whatever this browser holds.
  await Promise.allSettled([revokeHubRow(subscription.digest, signal), unsubscribe()]);
}

/**
 * Before an explicit sign-out: stop notifying this device. Best effort and bounded — it never
 * throws and never holds the sign-out for more than `budgetMs`.
 *
 * When it returns, none of its Hub requests is still out and none starts later. The caller ends
 * the session next: a revoke request the Hub answered 401 after that would be read as a lost
 * sign-in, and the reset that follows would cancel the sign-out's own request.
 */
export async function revokeThisDeviceBeforeSignOut(budgetMs = SIGN_OUT_BUDGET_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = new AbortController();
  // The wait ends by a timer because the browser's own unsubscribe takes no signal; the Hub
  // requests end by the signal.
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  try {
    await Promise.race([revokeThisDevice(stop.signal), budget]);
  } catch {
    /* Best effort: a sign-out must not fail because a device could not be revoked. The Hub drops
       the row by itself once the push service reports the subscription gone. */
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
