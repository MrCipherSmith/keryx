import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSyncHarness, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { PUSH_QUEUE_MAX, PUSH_REQUEST_TIMEOUT_MS, pushSubscriptionPath, type PushNotice } from "./contract";
import { PUSH_HOST_CONCURRENCY } from "./sender";
import { decryptJson, fakeSubscription, listDevices, localReceiver, recordingFetch, registerDevice, type PushFetchStub } from "./push-receiver.test-support";

let h: SyncHarness;
let service: ReturnType<typeof recordingFetch>;
let receiver: ReturnType<typeof localReceiver> | undefined;

const notice: PushNotice = { type: "approval-waiting", kind: "shell", projectId: "project-1", id: "shell-1" };
const open = (fetch: PushFetchStub = service.fetch): void => { h = createSyncHarness({ prefix: "hub-push-delivery-", config: () => ({ pushDependencies: { fetch } }) }); };
/** The sender entry point is called directly here; the trigger path from live shells is covered in `live-shell-triggers.http.test.ts`. */
const trigger = async (ownerIds: string[], message: PushNotice = notice): Promise<void> => { h.app.push!.notify({ ownerIds, notice: message }); await h.app.push!.settle(); };
/** One turn of the event loop: the queue starts its work there, never inside the caller. */
const tick = (): Promise<void> => new Promise<void>((resolve) => { setImmediate(resolve); });

beforeEach(() => { service = recordingFetch(); receiver = undefined; });
afterEach(async () => { h?.close(); await receiver?.stop(); });

test("a revoked subscription receives nothing on a later call of the sender entry point", async () => {
  open();
  const person = await h.signIn();
  const kept = await registerDevice(h, person);
  const revoked = await registerDevice(h, person);
  await trigger([person.principalId]);
  expect(service.to(kept.subscription.endpoint)).toHaveLength(1);
  expect(service.to(revoked.subscription.endpoint)).toHaveLength(1);

  expect((await h.call(pushSubscriptionPath(revoked.device.id), "DELETE", person.headers)).status).toBe(200);
  await trigger([person.principalId]);
  expect(service.to(kept.subscription.endpoint)).toHaveLength(2);
  expect(service.to(revoked.subscription.endpoint)).toHaveLength(1);

  // Naming the revoked subscription directly reaches nothing either.
  h.app.push!.sendTo([revoked.device.id, kept.device.id], notice);
  await h.app.push!.settle();
  expect(service.to(kept.subscription.endpoint)).toHaveLength(3);
  expect(service.to(revoked.subscription.endpoint)).toHaveLength(1);
});

for (const status of [404, 410]) {
  test(`a subscription the push service answers ${status} for is removed and no longer listed`, async () => {
    open();
    const person = await h.signIn();
    const gone = await registerDevice(h, person);
    const alive = await registerDevice(h, person);
    service.respond((request) => new Response(null, { status: request.url === gone.subscription.endpoint ? status : 201 }));
    await trigger([person.principalId]);
    expect((await listDevices(h, person)).map((device) => device.id)).toEqual([alive.device.id]);
    expect(h.app.push!.counters()).toMatchObject({ delivered: 1, removed: 1, failed: 0 });

    await trigger([person.principalId]);
    expect(service.to(gone.subscription.endpoint)).toHaveLength(1);
    expect(service.to(alive.subscription.endpoint)).toHaveLength(2);
  });
}

test("a delivered message stamps the time of delivery", async () => {
  open();
  const person = await h.signIn();
  const { device } = await registerDevice(h, person);
  expect(device.lastDeliveredAt).toBeUndefined();
  h.advance(60_000);
  await trigger([person.principalId]);
  expect(await listDevices(h, person)).toEqual([{ ...device, lastDeliveredAt: new Date(h.now()).toISOString() }]);
});

const failures: [string, () => Response | Promise<Response>][] = [
  ["status 400", () => new Response(null, { status: 400 })],
  ["status 401", () => new Response(null, { status: 401 })],
  ["status 403", () => new Response(null, { status: 403 })],
  ["status 413", () => new Response(null, { status: 413 })],
  ["status 429", () => new Response(null, { status: 429, headers: { "Retry-After": "1" } })],
  ["status 500", () => new Response(null, { status: 500 })],
  ["status 503", () => new Response(null, { status: 503 })],
  ["a redirect status", () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } })],
  ["a network error", () => { throw new TypeError("fetch failed"); }],
  ["a timeout", () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
];
for (const [label, respond] of failures) {
  test(`${label} keeps the subscription and sends no retry`, async () => {
    open();
    const person = await h.signIn();
    const { device, subscription } = await registerDevice(h, person);
    service.respond(respond);
    await trigger([person.principalId]);
    expect(service.to(subscription.endpoint)).toHaveLength(1);
    expect(await listDevices(h, person)).toEqual([device]);
    expect(h.app.push!.counters()).toMatchObject({ delivered: 0, removed: 0, failed: 1 });
    // Nothing is retried later either: the next message is the only new request.
    service.respond(201);
    await trigger([person.principalId]);
    expect(service.to(subscription.endpoint)).toHaveLength(2);
  });
}

test("every request carries a time limit and refuses redirects", async () => {
  open();
  const person = await h.signIn();
  await registerDevice(h, person);
  await trigger([person.principalId]);
  expect(service.requests).toHaveLength(1);
  expect(service.requests[0]!.method).toBe("POST");
  expect(service.requests[0]!.redirect).toBe("error");
  expect(service.requests[0]!.signal).toBeInstanceOf(AbortSignal);
  expect(PUSH_REQUEST_TIMEOUT_MS).toBe(10_000);
});

test("a push service that never answers neither delays nor fails the caller or other Hub requests", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  open(async () => { started += 1; await pending; return new Response(null, { status: 201 }); });
  const person = await h.signIn();
  const { device } = await registerDevice(h, person);

  // The entry point returns at once: it does not hand back a promise and has not called the push service yet.
  expect(h.app.push!.notify({ ownerIds: [person.principalId], notice })).toBeUndefined();
  expect(started).toBe(0);
  // Hub requests are answered while the push service hangs.
  expect((await h.call("/hub/v1/session", "GET", person.headers)).status).toBe(200);
  expect((await registerDevice(h, person)).device.id).not.toBe(device.id);
  let settled = false;
  const settling = h.app.push!.settle().then(() => { settled = true; });
  await tick();
  expect(started).toBe(1);
  expect((await h.call("/hub/v1/session", "GET", person.headers)).status).toBe(200);
  await tick();
  expect(settled).toBe(false);
  release();
  await settling;
  expect(h.app.push!.counters()).toMatchObject({ delivered: 1, failed: 0 });
});

test("a push service call that throws at once does not reach the caller", async () => {
  open(() => { throw new Error("synchronous failure"); });
  const person = await h.signIn();
  await registerDevice(h, person);
  expect(() => h.app.push!.notify({ ownerIds: [person.principalId], notice })).not.toThrow();
  await h.app.push!.settle();
  expect(h.app.push!.counters()).toMatchObject({ delivered: 0, failed: 1 });
  expect(await listDevices(h, person)).toHaveLength(1);
});

test("one push service gets a bounded share of the requests in flight", async () => {
  const releases: (() => void)[] = [];
  let inFlight = 0;
  let most = 0;
  let started = 0;
  open(async () => {
    started += 1;
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise<void>((resolve) => { releases.push(resolve); });
    inFlight -= 1;
    return new Response(null, { status: 201 });
  });
  const person = await h.signIn();
  for (let index = 0; index < 13; index += 1) await registerDevice(h, person);
  h.app.push!.notify({ ownerIds: [person.principalId], notice });
  for (let turn = 0; turn < 5; turn += 1) await tick();
  // Thirteen messages for one push service and every request held open: the service's share has started, the rest wait.
  expect(inFlight).toBe(PUSH_HOST_CONCURRENCY);
  expect(started).toBe(PUSH_HOST_CONCURRENCY);

  // Each answer lets one waiting message start, and never more than the share are open.
  releases.shift()!();
  for (let turn = 0; turn < 5; turn += 1) await tick();
  expect(inFlight).toBe(PUSH_HOST_CONCURRENCY);
  expect(started).toBe(PUSH_HOST_CONCURRENCY + 1);
  while (releases.length > 0) { releases.shift()!(); await tick(); }
  await h.app.push!.settle();
  expect(most).toBe(PUSH_HOST_CONCURRENCY);
  expect(h.app.push!.counters()).toMatchObject({ delivered: 13, failed: 0, dropped: 0 });
});

test("at most 256 messages wait; beyond that the oldest is dropped", async () => {
  open();
  const person = await h.signIn();
  const { subscription } = await registerDevice(h, person);
  const extra = 15;
  expect(PUSH_QUEUE_MAX).toBe(256);
  for (let index = 0; index < 256 + extra; index += 1) h.app.push!.notify({ ownerIds: [person.principalId], notice: { ...notice, id: `shell-${index}` } });
  await h.app.push!.settle();
  expect(h.app.push!.counters()).toMatchObject({ delivered: PUSH_QUEUE_MAX, dropped: extra });
  const delivered = service.requests.map((request) => (decryptJson(request, subscription) as { id: string }).id);
  expect(new Set(delivered)).toEqual(new Set(Array.from({ length: PUSH_QUEUE_MAX }, (_, index) => `shell-${index + extra}`)));
});

test("the application's settle waits for queued pushes and close stops a hanging one without an error", async () => {
  open();
  const person = await h.signIn();
  await registerDevice(h, person);
  h.app.push!.notify({ ownerIds: [person.principalId], notice });
  await h.app.settle!();
  expect(service.requests).toHaveLength(1);

  let aborted = false;
  service.respond((request) => new Promise<Response>((_resolve, reject) => { request.signal!.addEventListener("abort", () => { aborted = true; reject(request.signal!.reason); }); }));
  h.app.push!.notify({ ownerIds: [person.principalId], notice });
  await tick();
  expect(service.requests).toHaveLength(2);
  const push = h.app.push!;
  h.app.close();
  await push.settle();
  expect(aborted).toBe(true);
  // A message handed over after the stop is ignored.
  push.notify({ ownerIds: [person.principalId], notice });
  await push.settle();
  expect(service.requests).toHaveLength(2);
});

test("nothing is sent while push is switched off", async () => {
  open();
  const person = await h.signIn();
  await registerDevice(h, person);
  h.reopen({ ...h.config, push: { enabled: false } });
  await trigger([person.principalId]);
  expect(service.requests).toHaveLength(0);
});

test("the owners with their stored identities are listed once each", async () => {
  open();
  const person = await h.signIn();
  const second = await h.signIn({ sub: "other", email: "other@example.com" });
  expect(h.app.push!.owners()).toEqual([]);
  await registerDevice(h, person);
  await registerDevice(h, person);
  await registerDevice(h, second);
  const owners = h.app.push!.owners().sort((left, right) => left.email.localeCompare(right.email));
  expect(owners).toEqual([
    { ownerId: second.principalId, issuer: "https://team.cloudflareaccess.com", subject: "other", email: "other@example.com" },
    { ownerId: person.principalId, issuer: "https://team.cloudflareaccess.com", subject: "human-1", email: "owner@example.com" },
  ]);
});

test("a real local receiver gets the message; its 201 stamps delivery and its 410 removes the subscription", async () => {
  receiver = localReceiver();
  open(receiver.fetch);
  const person = await h.signIn();
  const { device, subscription } = await registerDevice(h, person, fakeSubscription({ locale: "ru" }), { locale: "ru" });
  await trigger([person.principalId]);
  expect(receiver.hits).toHaveLength(1);
  expect(receiver.hits[0]!.path).toBe(new URL(subscription.endpoint).pathname);
  expect(decryptJson(receiver.hits[0]!, subscription)).toEqual({ v: 1, ...notice, lang: "ru" });
  expect((await listDevices(h, person))[0]!.lastDeliveredAt).toBe(new Date(h.now()).toISOString());

  receiver.answer(() => new Response(null, { status: 410 }));
  await trigger([person.principalId]);
  expect(receiver.hits).toHaveLength(2);
  expect(await listDevices(h, person)).toEqual([]);
  expect(device.id).toBeString();
});
