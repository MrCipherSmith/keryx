import { createHash } from "node:crypto";
import { cleanup } from "@testing-library/react";
import { vi } from "vitest";
import { pushPaths, type PushDevice } from "../src/features/push/api";

/** A push route as `fetch` sees it: the application's own path under the prefix the client adds. */
const route = (path: string) => "/hub/v1" + path;

/** A base64url uncompressed P-256 point as the Hub's `GET /push/config` returns it (65 bytes, first byte 4). */
export const publicKeyBytes = Uint8Array.from({ length: 65 }, (_, index) => (index === 0 ? 4 : index));
export const publicKey = Buffer.from(publicKeyBytes).toString("base64url");
export const browserKeys = { p256dh: "cDI1NmRoLWtleQ", auth: "YXV0aC1zZWNyZXQ" };
export const digestOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");

export const personal = {
  id: "cloudflare:owner",
  kind: "human" as const,
  role: "operator" as const,
  email: "owner@example.test",
  issuer: "https://team.example.test",
  subject: "owner-subject",
};
/** A per-person sign-in the Hub never notifies. */
export const reviewer = { ...personal, id: "cloudflare:reviewer", role: "reviewer" as const, email: "reviewer@example.test", subject: "reviewer-subject" };
export const shared = { id: "human:operator", kind: "human" as const, role: "operator" as const };

/** The device row of the application's push module, which takes it from the Hub's contract. */
export type Device = PushDevice;
export function device(id: string, deviceName: string, endpoint: string, extra: Partial<Device> = {}): Device {
  return { id, deviceName, endpointDigest: digestOf(endpoint), locale: "en", createdAt: "2026-12-01T10:00:00.000Z", ...extra };
}
export function reply(value: unknown, status = 200) {
  return Response.json(value, { status });
}
export function failure(code: string, status: number) {
  return reply({ error: { code, message: "refused" } }, status);
}

type BrowserOptions = {
  permission?: NotificationPermission;
  /** What the permission prompt answers when the page asks. */
  answer?: NotificationPermission;
  /** The endpoint of a subscription the browser already holds. */
  endpoint?: string | null;
  /** The endpoint the browser hands out on subscribe. */
  nextEndpoint?: string;
  subscribeError?: Error;
  /**
   * False for a browser with no service worker registration of the application: a development build, or a
   * refused install. `install()` of the result registers the worker later, as a first page load does.
   */
  registration?: boolean;
};

/**
 * A browser that supports push, built on the jsdom globals the application reads:
 * `navigator.serviceWorker`, `PushManager` and `Notification`. jsdom has none of them.
 */
export function stubBrowser(options: BrowserOptions = {}) {
  const unsubscribe = vi.fn(async () => {
    state.subscription = null;
    return true;
  });
  const make = (endpoint: string) => ({
    endpoint,
    toJSON: () => ({ endpoint, keys: browserKeys }),
    getKey: () => null,
    unsubscribe,
  });
  const state = {
    permission: options.permission ?? ("default" as NotificationPermission),
    subscription: options.endpoint ? make(options.endpoint) : null,
  };
  const requestPermission = vi.fn(async () => {
    state.permission = options.answer ?? "granted";
    return state.permission;
  });
  const subscribe = vi.fn<(options: PushSubscriptionOptionsInit) => Promise<ReturnType<typeof make>>>(async () => {
    if (options.subscribeError) throw options.subscribeError;
    state.subscription ??= make(options.nextEndpoint ?? "https://push.example.test/send/new");
    return state.subscription;
  });
  const registration = { pushManager: { getSubscription: async () => state.subscription, subscribe } };
  let registered = options.registration === false ? undefined : registration;
  let becomeReady: (value: typeof registration) => void = () => undefined;
  // Without a registration `ready` does not settle, as in a browser.
  const ready = new Promise<typeof registration>((resolve) => {
    becomeReady = resolve;
  });
  if (registered) becomeReady(registered);
  /** The browser holds this subscription from now on, as after an Enable in another tab. */
  const hold = (endpoint: string) => {
    state.subscription = make(endpoint);
  };
  /** The worker is registered and active from now on. */
  const install = () => {
    registered = registration;
    becomeReady(registration);
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: async () => registered, ready },
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", {
    get permission() {
      return state.permission;
    },
    requestPermission,
  });
  return { state, requestPermission, subscribe, unsubscribe, install, hold };
}
/**
 * Unmounts what the test rendered, then takes the browser globals away. The order matters: Vitest runs
 * a test file's `afterEach` before the setup file's `afterEach(cleanup)`, so without the unmount here the
 * tree is still mounted when the globals go. Unmounting flushes React's pending passive effects, and a
 * push page mounted by the test's last render reads `Notification.permission` in its mount effect: run
 * after the stub is gone, that is an unhandled `ReferenceError: Notification is not defined`.
 */
export function unstubBrowser() {
  cleanup();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  vi.unstubAllGlobals();
}

export type Call = { method: string; url: string; body?: unknown };

/**
 * The Hub's push routes as the plan's wire contract fixes them, over `fetch`. `devices` are the rows of the
 * signed-in person, the only ones the list returns. `others` are rows of other people: a create for one of
 * their endpoints moves the endpoint to the caller, as the Hub does, and is recorded in `takeovers`.
 */
export function fakePushHub(initial: { devices?: Device[]; others?: Device[]; config?: Record<string, unknown> } = {}) {
  let created = 0;
  const hub = {
    devices: [...(initial.devices ?? [])],
    others: [...(initial.others ?? [])],
    /** The endpoint of every create that took a row away from another person. */
    takeovers: [] as string[],
    // The shape the Hub answers with: `receives` is always there.
    config: initial.config ?? { available: true, publicKey, receives: true },
    calls: [] as Call[],
    /** Answers a call instead of the routes below when it returns a response. */
    intercept: undefined as ((call: Call) => Response | Promise<Response> | undefined) | undefined,
    /** Answers every route that is not a push route. */
    other: (() => reply({})) as (call: Call) => Response | Promise<Response>,
    count: (method: string, pattern: RegExp) =>
      hub.calls.filter((call) => call.method === method && pattern.test(call.url)).length,
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    };
    hub.calls.push(call);
    const custom = hub.intercept?.(call);
    if (custom) return custom;
    if (call.url === route(pushPaths.config)) return reply(hub.config);
    if (call.url === route(pushPaths.presence)) return reply({ ok: true });
    if (call.url === route(pushPaths.subscriptions)) {
      if (call.method === "GET") return reply({ subscriptions: hub.devices });
      const body = call.body as { endpoint: string; deviceName: string; locale: "en" | "ru" };
      const digest = digestOf(body.endpoint);
      if (hub.others.some((item) => item.endpointDigest === digest)) {
        hub.takeovers.push(body.endpoint);
        hub.others = hub.others.filter((item) => item.endpointDigest !== digest);
      }
      const subscription: Device = {
        id: hub.devices.find((item) => item.endpointDigest === digest)?.id ?? "d-new-" + ++created,
        deviceName: body.deviceName,
        endpointDigest: digest,
        locale: body.locale,
        createdAt: "2026-12-08T09:00:00.000Z",
      };
      hub.devices = [subscription, ...hub.devices.filter((item) => item.endpointDigest !== digest)];
      return reply({ subscription }, 201);
    }
    const rows = route(pushPaths.subscriptions) + "/";
    const id = call.url.startsWith(rows) && !call.url.slice(rows.length).includes("/") ? call.url.slice(rows.length) : undefined;
    if (id && call.method === "DELETE") {
      const subscription = hub.devices.find((item) => item.id === decodeURIComponent(id));
      if (!subscription) return failure("not-found", 404);
      hub.devices = hub.devices.filter((item) => item !== subscription);
      return reply({ subscription });
    }
    return hub.other(call);
  });
  return hub;
}
