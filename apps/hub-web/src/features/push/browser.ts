/**
 * The only place that touches the browser's push machinery (`navigator.serviceWorker`, `PushManager`,
 * `Notification`). The page and sign-out reach the browser through these functions, so nothing else
 * can ask for the permission by accident, and tests replace the browser by stubbing those globals.
 *
 * Nothing here is written to a browser store: the subscription lives in the browser's own push
 * registration and is read from there each time.
 */

/** What the Hub needs of a browser subscription, plus the digest the Hub lists the device by. */
export type BrowserSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** SHA-256 hex of the endpoint: equal to `endpointDigest` of the Hub's row for this browser. */
  digest: string;
};

export function support(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** The current answer, read without asking the person anything. */
export function permission(): NotificationPermission {
  return Notification.permission;
}

/** Shows the browser's permission prompt. Call it only from the person's own press of a button. */
export function requestPermission(): Promise<NotificationPermission> {
  return Notification.requestPermission();
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer | null): string | undefined {
  if (!buffer) return undefined;
  const binary = Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The form the Hub stores an endpoint in: the parsed address without a fragment. An address that does not parse stays as it is. */
function storedForm(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.hash = "";
    return url.href;
  } catch {
    return endpoint;
  }
}

export async function endpointDigest(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(storedForm(endpoint)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function describe(subscription: PushSubscription): Promise<BrowserSubscription> {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh ?? toBase64Url(subscription.getKey("p256dh"));
  const auth = json.keys?.auth ?? toBase64Url(subscription.getKey("auth"));
  // The endpoint is a capability address: it stays out of the message.
  if (!p256dh || !auth) throw new Error("the browser's push subscription carries no encryption keys");
  return {
    endpoint: subscription.endpoint,
    keys: { p256dh, auth },
    digest: await endpointDigest(subscription.endpoint),
  };
}

async function existing(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration ? registration.pushManager.getSubscription() : null;
}

/** How long the page waits for a worker that is not registered yet before it says there is none. */
export const WORKER_WAIT_MS = 3_000;

/**
 * Settles when the application's service worker is active in this browser, and stays pending while
 * there is none. Asks nothing.
 */
export async function workerActive(): Promise<void> {
  await navigator.serviceWorker.ready;
}

/**
 * True when the application's service worker is registered in this browser. Without it the browser
 * cannot subscribe, so the page reads this before it lets anyone be asked for the permission.
 * A build served without the worker, or an install the worker refused, answers false. Asks nothing.
 *
 * The application registers its worker only after the page has loaded, so on a first load there is
 * none yet when the page asks. The answer is therefore false only when there is still none after
 * `waitMs`.
 */
export async function workerRegistered(waitMs = WORKER_WAIT_MS): Promise<boolean> {
  if (await navigator.serviceWorker.getRegistration()) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([workerActive(), limit]);
  } finally {
    clearTimeout(timer);
  }
  return (await navigator.serviceWorker.getRegistration()) !== undefined;
}

/** The subscription this browser profile holds for the application, if any. Asks nothing. */
export async function currentSubscription(): Promise<BrowserSubscription | null> {
  const subscription = await existing();
  return subscription ? describe(subscription) : null;
}

/**
 * Subscribes this browser with the Hub's public key (base64url, as `GET /push/config` gives it).
 * The permission must already be granted. A browser that already holds a subscription returns it.
 */
export async function subscribe(publicKey: string): Promise<BrowserSubscription> {
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) throw new Error("no service worker is registered, so the browser cannot subscribe to push");
  return describe(
    await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromBase64Url(publicKey),
    }),
  );
}

/**
 * Removes this browser's subscription; nothing to do when it holds none.
 *
 * The browser holds one subscription for the application, shared by every tab of the profile. With
 * `onlyDigest` the subscription is removed only while it is still the one of that digest: what
 * another tab subscribed in the meantime is left alone. Without it whatever is held is removed,
 * which is what a sign-out wants.
 */
export async function unsubscribe(onlyDigest?: string): Promise<void> {
  const subscription = await existing();
  if (!subscription) return;
  if (onlyDigest !== undefined && (await endpointDigest(subscription.endpoint)) !== onlyDigest) return;
  if (!(await subscription.unsubscribe())) throw new Error("the browser kept its push subscription");
}

/**
 * Runs one change of this browser's subscription at a time across the tabs of the profile, where
 * the browser has Web Locks; elsewhere it just runs. The lock is not held while the person is
 * asked for the permission.
 */
export function exclusive<T>(change: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as { locks?: LockManager }).locks;
  return locks ? (locks.request("keryx-hub-push-subscription", change) as Promise<T>) : change();
}

const platforms: readonly (readonly [string, RegExp])[] = [
  ["iPhone", /iPhone/],
  ["iPad", /iPad/],
  ["Android", /Android/],
  ["Windows", /Windows/],
  ["Mac", /Macintosh|Mac OS X/],
  ["ChromeOS", /CrOS/],
  ["Linux", /Linux/],
];

/**
 * One fixed platform word as a starting name for the device, or "" when none is recognised.
 * The user agent string is only matched against these words here; it is never sent anywhere.
 */
export function platformWord(): string {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return platforms.find(([, pattern]) => pattern.test(agent))?.[0] ?? "";
}
