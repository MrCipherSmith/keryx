import { afterEach, expect, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { PUSH_QUEUE_MAX, PUSH_TOKEN_SECONDS, type PushNotice } from "./contract";
import { createPushSender, PUSH_HOST_CONCURRENCY, PUSH_HOST_COOL_DOWN_MS, PUSH_HOST_TIMEOUTS, type PushFetch } from "./sender";
import type { StoredPushSubscription } from "./subscriptions";
import { generateServerKeys } from "./web-push";

const notice: PushNotice = { type: "approval-waiting", kind: "shell", projectId: "project-1", id: "shell-1" };
const STALLED = "https://stalled.push.example";
const HEALTHY = "https://healthy.push.example";
const TIMEOUT_MS = 40;
/** One turn of the event loop: everything already due has run. */
const tick = () => new Promise<void>((resolve) => { setImmediate(resolve); });
/** Waits for a state, not for a time: the test goes on the moment the state is reached. */
async function until(reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 20_000; turn += 1) {
    if (reached()) return;
    await tick();
  }
  throw new Error("the awaited state was not reached");
}

/** A subscription a real browser could have made: the sender encrypts for it. */
function subscription(id: string, origin: string): StoredPushSubscription {
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  return {
    id, ownerId: `owner-${id}`, issuer: "https://issuer.example", subject: id, email: `${id}@example.com`,
    endpoint: `${origin}/send/${id}`, p256dh: browser.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url"),
    deviceName: id, endpointDigest: id, locale: "en", createdAt: "2026-12-09T00:00:00.000Z",
  };
}

type Call = { url: string; authorization: string };
function scene(respond: (url: string, signal: AbortSignal) => Promise<Response>, hosts: readonly string[] = ["stalled.push.example", "healthy.push.example"]) {
  let clock = Date.parse("2026-12-09T10:00:00.000Z");
  const rows = new Map<string, StoredPushSubscription>();
  const calls: Call[] = [];
  const stamped: (readonly (readonly [string, string])[])[] = [];
  const open = new Map<string, number>();
  const most = new Map<string, number>();
  const keys = generateServerKeys();
  // Time is the test's: a request times out when the test says so, never because a real clock ran.
  const timeouts = new Set<() => void>();
  const timer = (run: () => void, ms: number): (() => void) => {
    expect(ms).toBe(TIMEOUT_MS);
    const fire = (): void => { timeouts.delete(fire); run(); };
    timeouts.add(fire);
    return () => { timeouts.delete(fire); };
  };
  const fetch: PushFetch = async (url, init) => {
    const origin = new URL(url).origin;
    calls.push({ url, authorization: new Headers(init.headers).get("authorization") ?? "" });
    open.set(origin, (open.get(origin) ?? 0) + 1);
    most.set(origin, Math.max(most.get(origin) ?? 0, open.get(origin)!));
    try { return await respond(url, init.signal!); } finally { open.set(origin, open.get(origin)! - 1); }
  };
  const sender = createPushSender({
    subscriptions: { get: (id) => rows.get(id), remove: (id) => { rows.delete(id); }, recordDeliveries: (entries) => { stamped.push(entries); } },
    keys: () => keys, subject: "https://hub.example", endpointHosts: hosts,
    fetch, now: () => clock, requestTimeoutMs: TIMEOUT_MS, timer,
  });
  /** Lets every request that is still unanswered time out, again and again, until nothing waits and nothing is in flight. */
  const runOut = async (): Promise<void> => {
    let idle = false;
    const settled = sender.settle().then(() => { idle = true; });
    while (!idle) {
      // One at a time with a turn between, as real timers fire: each timeout is dealt with before the next.
      for (const fire of [...timeouts]) { fire(); await tick(); }
      await tick();
    }
    await settled;
  };
  const add = (origin: string, count: number, prefix: string): string[] => Array.from({ length: count }, (_, index) => {
    const row = subscription(`${prefix}-${index}`, origin);
    rows.set(row.id, row);
    return row.id;
  });
  return { sender, add, calls, stamped, most, open, runOut, to: (origin: string) => calls.filter((call) => call.url.startsWith(origin)).length, advance: (ms: number) => { clock += ms; } };
}

/** Never answers; ends when the sender gives up on the request. */
const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); });
const accepted = async () => new Response(null, { status: 201 });
const byHost = (url: string, signal: AbortSignal) => (url.startsWith(STALLED) ? hang(signal) : accepted());

let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; });

test("a push service that does not answer holds a bounded share of the requests, and messages for another service go out meanwhile", async () => {
  const s = scene(byHost);
  stop = s.sender.stop;
  const stalled = s.add(STALLED, 10, "stalled");
  const healthy = s.add(HEALTHY, 10, "healthy");
  // The stalled service's messages are first in the queue: without a bound they take every slot.
  s.sender.send([...stalled, ...healthy], notice);
  // No request has timed out yet: the healthy service's ten went out past the stalled one's.
  await until(() => s.sender.counters().delivered === 10);
  expect(s.open.get(STALLED)).toBe(PUSH_HOST_CONCURRENCY);
  expect(s.most.get(STALLED)).toBe(PUSH_HOST_CONCURRENCY);
  await s.runOut();
  expect(s.most.get(STALLED)).toBe(PUSH_HOST_CONCURRENCY);
});

test("after its requests time out in a row a push service is left alone for the cool-down, then tried again", async () => {
  const s = scene(byHost);
  stop = s.sender.stop;
  const stalled = s.add(STALLED, 10, "stalled");
  s.sender.send(stalled, notice);
  await s.runOut();
  // Each of the first timeouts frees a slot that the next waiting message takes, until the row of timeouts is full:
  // from then on what waits is not sent.
  const asked = 2 * PUSH_HOST_TIMEOUTS - 1;
  expect(s.to(STALLED)).toBe(asked);
  expect(s.sender.counters()).toMatchObject({ failed: asked, shed: 10 - asked, delivered: 0 });

  // Inside the cool-down nothing is sent to it, and another service is unaffected.
  const healthy = s.add(HEALTHY, 2, "healthy");
  s.sender.send([...stalled.slice(0, 4), ...healthy], notice);
  await s.runOut();
  expect(s.to(STALLED)).toBe(asked);
  expect(s.sender.counters()).toMatchObject({ shed: 10 - asked + 4, delivered: 2 });

  // After it, the service is asked again; still silent, one timeout closes it.
  s.advance(PUSH_HOST_COOL_DOWN_MS);
  s.sender.send(stalled.slice(0, 1), notice);
  await s.runOut();
  expect(s.to(STALLED)).toBe(asked + 1);
  s.sender.send(stalled.slice(0, 1), notice);
  await s.runOut();
  expect(s.to(STALLED)).toBe(asked + 1);
});

test("a push service that answers again after the cool-down is used as before", async () => {
  let silent = true;
  const s = scene((url, signal) => (silent ? hang(signal) : accepted()));
  stop = s.sender.stop;
  const devices = s.add(STALLED, PUSH_HOST_TIMEOUTS, "device");
  s.sender.send(devices, notice);
  await s.runOut();
  silent = false;
  s.advance(PUSH_HOST_COOL_DOWN_MS);
  s.sender.send(devices, notice);
  await s.runOut();
  expect(s.sender.counters()).toMatchObject({ delivered: PUSH_HOST_TIMEOUTS, shed: 0 });
});

test("an error answer or a refused connection does not close a push service: only silence holds slots", async () => {
  let mode: "status" | "refuse" = "status";
  const s = scene(async () => { if (mode === "refuse") throw new TypeError("connection refused"); return new Response(null, { status: 500 }); });
  stop = s.sender.stop;
  const devices = s.add(HEALTHY, 8, "device");
  s.sender.send(devices, notice);
  await s.runOut();
  mode = "refuse";
  s.sender.send(devices, notice);
  await s.runOut();
  expect(s.to(HEALTHY)).toBe(16);
  expect(s.sender.counters()).toMatchObject({ failed: 16, shed: 0 });
});

test("a full queue drops the messages of the service with the most waiting, not the oldest of everyone", async () => {
  const s = scene(byHost);
  stop = s.sender.stop;
  const healthy = s.add(HEALTHY, 20, "healthy");
  const stalled = s.add(STALLED, PUSH_QUEUE_MAX, "stalled");
  // The healthy service's messages are the oldest in the queue; one over the limit arrives for the stalled service.
  s.sender.send([...healthy, ...stalled], notice);
  expect(s.sender.counters().dropped).toBe(20);
  await s.runOut();
  expect(s.sender.counters().delivered).toBe(20);
});

test("delivery times are written together when the sender goes idle, not one write per message", async () => {
  const s = scene(accepted);
  stop = s.sender.stop;
  const devices = s.add(HEALTHY, 12, "device");
  s.sender.send(devices, notice);
  await s.runOut();
  expect(s.stamped).toHaveLength(1);
  expect(s.stamped[0]!.map(([id]) => id).sort()).toEqual([...devices].sort());
  expect(s.stamped[0]!.every(([, at]) => at === "2026-12-09T10:00:00.000Z")).toBe(true);
});

test("delivery times collected so far are written when the sender stops", async () => {
  let answered = 0;
  const s = scene((url, signal) => (answered++ < 2 ? accepted() : hang(signal)));
  const devices = s.add(HEALTHY, 3, "device");
  s.sender.send(devices, notice);
  await until(() => s.sender.counters().delivered === 2 && s.open.get(HEALTHY) === 1);
  expect(s.stamped).toHaveLength(0);
  s.sender.stop();
  expect(s.stamped.map((entries) => entries.length)).toEqual([2]);
});

test("one server token is signed per push service and reused until half its life has passed", async () => {
  const s = scene(accepted);
  stop = s.sender.stop;
  const here = s.add(HEALTHY, 3, "here");
  const there = s.add(STALLED, 1, "there");
  s.sender.send([...here, ...there], notice);
  await s.runOut();
  const tokensOf = (origin: string) => new Set(s.calls.filter((call) => call.url.startsWith(origin)).map((call) => call.authorization));
  expect(tokensOf(HEALTHY).size).toBe(1);
  expect([...tokensOf(HEALTHY)][0]).not.toBe([...tokensOf(STALLED)][0]);

  s.advance((PUSH_TOKEN_SECONDS / 2 - 60) * 1000);
  s.sender.send(here.slice(0, 1), notice);
  await s.runOut();
  expect(tokensOf(HEALTHY).size).toBe(1);

  s.advance(120 * 1000);
  s.sender.send(here.slice(0, 1), notice);
  await s.runOut();
  expect(tokensOf(HEALTHY).size).toBe(2);
});

test("at most ten requests are in flight at once across all push services", async () => {
  const hosts = Array.from({ length: 6 }, (_, index) => `service-${index}.push.example`);
  const releases: (() => void)[] = [];
  const s = scene(() => new Promise<Response>((resolve) => { releases.push(() => resolve(new Response(null, { status: 201 }))); }), hosts);
  stop = s.sender.stop;
  s.sender.send(hosts.flatMap((host) => s.add(`https://${host}`, PUSH_HOST_CONCURRENCY, host)), notice);
  const inFlight = () => [...s.open.values()].reduce((sum, count) => sum + count, 0);
  const turns = async (count: number): Promise<void> => { for (let turn = 0; turn < count; turn += 1) await tick(); };
  await until(() => inFlight() === 10);
  // Given every chance to start an eleventh, the sender does not.
  await turns(50);
  expect(inFlight()).toBe(10);
  // Each answer lets one waiting message start.
  releases.shift()!();
  await until(() => s.sender.counters().delivered === 1 && inFlight() === 10);
  await turns(50);
  expect(inFlight()).toBe(10);
  while (s.sender.counters().delivered < hosts.length * PUSH_HOST_CONCURRENCY) { releases.shift()?.(); await tick(); }
  await s.runOut();
  expect(s.calls).toHaveLength(hosts.length * PUSH_HOST_CONCURRENCY);
});
