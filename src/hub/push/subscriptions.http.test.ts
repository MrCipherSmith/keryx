import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { agentToken, bearer, createSyncHarness, errorCode, operatorToken, origin, type Person, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { PUSH_DEVICE_LIMIT, PUSH_DEVICE_NAME_MAX, PUSH_REQUEST_MAX_BYTES, pushConfigPath, pushSubscriptionPath, pushSubscriptionsPath, type PushDevice, type PushNotice } from "./contract";
import { decryptJson, fakeSubscription, listDevices, recordingFetch, registerDevice } from "./push-receiver.test-support";

let h: SyncHarness;
let service: ReturnType<typeof recordingFetch>;

const notice: PushNotice = { type: "turn-finished", kind: "shell", projectId: "project-1", id: "shell-1" };
const other = (): Promise<Person> => h.signIn({ sub: "other", email: "other@example.com" });
const create = (person: Person, body: unknown) => h.call(pushSubscriptionsPath(), "POST", person.headers, body);

beforeEach(() => {
  service = recordingFetch();
  h = createSyncHarness({ prefix: "hub-push-subscriptions-", config: () => ({ pushDependencies: { fetch: service.fetch } }) });
});
afterEach(() => { h?.close(); });

test("a signed-in person creates, lists and revokes a subscription and no reply carries the endpoint or a key", async () => {
  const person = await h.signIn();
  const subscription = fakeSubscription();
  const created = await create(person, subscription.request({ deviceName: "  Work phone  ", locale: "ru" }));
  expect(created.status).toBe(201);
  const createdText = await created.text();
  const device = (JSON.parse(createdText) as { subscription: PushDevice }).subscription;
  expect(device).toEqual({
    id: expect.any(String), deviceName: "Work phone", locale: "ru", createdAt: new Date(h.now()).toISOString(),
    endpointDigest: createHash("sha256").update(subscription.endpoint).digest("hex"),
  });

  const listed = await h.call(pushSubscriptionsPath(), "GET", person.headers);
  expect(listed.status).toBe(200);
  const listedText = await listed.text();
  expect((JSON.parse(listedText) as { subscriptions: PushDevice[] }).subscriptions).toEqual([device]);

  const revoked = await h.call(pushSubscriptionPath(device.id), "DELETE", person.headers);
  expect(revoked.status).toBe(200);
  const revokedText = await revoked.text();
  expect((JSON.parse(revokedText) as { subscription: PushDevice }).subscription).toEqual(device);

  for (const text of [createdText, listedText, revokedText]) {
    for (const secret of [subscription.endpoint, new URL(subscription.endpoint).pathname, subscription.keys.p256dh, subscription.keys.auth]) expect(text).not.toContain(secret);
  }
  expect(await listDevices(h, person)).toEqual([]);
  const again = await h.call(pushSubscriptionPath(device.id), "DELETE", person.headers);
  expect(again.status).toBe(404);
  expect(await errorCode(again)).toBe("not-found");
});

test("the list is newest first and subscriptions survive a Hub restart", async () => {
  const person = await h.signIn();
  const first = await registerDevice(h, person, fakeSubscription(), { deviceName: "first" });
  h.advance(1000);
  const second = await registerDevice(h, person, fakeSubscription(), { deviceName: "second" });
  h.reopen();
  expect((await listDevices(h, person)).map((device) => device.id)).toEqual([second.device.id, first.device.id]);
});

test("a shared bootstrap session, any bearer credential and an agent are refused with individual-account-required", async () => {
  const person = await h.signIn();
  const { device } = await registerDevice(h, person);
  const personal = await h.createValue(person);
  const shared = await h.call("/hub/v1/session", "POST", {}, { token: operatorToken });
  expect(shared.status).toBe(200);
  const credentials: [string, Record<string, string>][] = [
    ["bootstrap browser session", { Cookie: shared.headers.get("set-cookie")!.split(";")[0]!, Origin: origin }],
    ["bearer operator", bearer(operatorToken)],
    ["bearer personal token", bearer(personal.value)],
    ["agent token", bearer(agentToken)],
  ];
  const routes = [
    ["GET", pushConfigPath(), undefined],
    ["GET", pushSubscriptionsPath(), undefined],
    ["POST", pushSubscriptionsPath(), fakeSubscription().request()],
    ["DELETE", pushSubscriptionPath(device.id), undefined],
  ] as const;
  for (const [label, headers] of credentials) {
    for (const [method, path, body] of routes) {
      const response = await h.call(path, method, headers, body);
      expect(`${label} ${method} ${path} ${response.status} ${await errorCode(response)}`).toBe(`${label} ${method} ${path} 403 individual-account-required`);
    }
  }
  expect((await listDevices(h, person)).map((item) => item.id)).toEqual([device.id]);
});

test("a person neither lists nor revokes another person's subscription", async () => {
  const first = await h.signIn();
  const second = await other();
  const { device } = await registerDevice(h, first);
  expect(await listDevices(h, second)).toEqual([]);
  const refused = await h.call(pushSubscriptionPath(device.id), "DELETE", second.headers);
  expect(refused.status).toBe(404);
  expect(await errorCode(refused)).toBe("not-found");
  expect((await listDevices(h, first)).map((item) => item.id)).toEqual([device.id]);
});

test("creating with an endpoint another person registered moves it to the caller", async () => {
  const first = await h.signIn();
  const second = await other();
  const subscription = fakeSubscription();
  const before = await registerDevice(h, first, subscription);
  h.advance(1000);
  const after = await registerDevice(h, second, subscription, { deviceName: "Now mine" });
  expect(after.device.id).not.toBe(before.device.id);
  expect(after.device.endpointDigest).toBe(before.device.endpointDigest);
  expect(await listDevices(h, first)).toEqual([]);
  expect(await listDevices(h, second)).toEqual([after.device]);
  expect((await h.call(pushSubscriptionPath(after.device.id), "DELETE", first.headers)).status).toBe(404);

  h.app.push!.notify({ ownerIds: [first.principalId], notice });
  await h.app.push!.settle();
  expect(service.requests).toHaveLength(0);
  h.app.push!.notify({ ownerIds: [second.principalId], notice });
  await h.app.push!.settle();
  expect(service.to(subscription.endpoint)).toHaveLength(1);
});

test("the same person registering an endpoint again keeps the id and replaces keys, name and locale", async () => {
  const person = await h.signIn();
  const endpoint = fakeSubscription().endpoint;
  const before = await registerDevice(h, person, fakeSubscription({ endpoint }), { deviceName: "Old name", locale: "en" });
  h.advance(5000);
  const rotated = fakeSubscription({ endpoint });
  const after = await registerDevice(h, person, rotated, { deviceName: "New name", locale: "ru" });
  expect(after.device).toEqual({ ...before.device, deviceName: "New name", locale: "ru" });
  expect(await listDevices(h, person)).toEqual([after.device]);

  // The stored keys are the new ones: a message decrypts with the rotated key pair and carries the new locale.
  h.app.push!.notify({ ownerIds: [person.principalId], notice });
  await h.app.push!.settle();
  expect(service.requests).toHaveLength(1);
  expect(decryptJson(service.requests[0]!, rotated)).toEqual({ v: 1, ...notice, lang: "ru" });
});

test("an endpoint is one row however it is spelled: the same person keeps the device and another person takes it over", async () => {
  const person = await h.signIn();
  const second = await other();
  const subscription = fakeSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/One-Device_token" });
  const canonical = createHash("sha256").update(subscription.endpoint).digest("hex");
  const spellings = ["https://FCM.GoogleApis.com/fcm/send/One-Device_token", "https://fcm.googleapis.com:443/fcm/send/One-Device_token", "https://fcm.googleapis.com/fcm/send/One-Device_token#1", "  https://fcm.googleapis.com/fcm/send/One-Device_token\n", "HTTPS://fcm.googleapis.com/fcm/send/One-Device_token"];
  const first = await registerDevice(h, person, subscription);
  expect(first.device.endpointDigest).toBe(canonical);
  for (const endpoint of spellings) {
    const again = await registerDevice(h, person, subscription, { endpoint });
    expect(`${endpoint} ${again.device.id} ${again.device.endpointDigest}`).toBe(`${endpoint} ${first.device.id} ${canonical}`);
  }
  expect(await listDevices(h, person)).toHaveLength(1);
  // The path is not respelled: it is another address.
  expect((await registerDevice(h, person, fakeSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/one-device_token" }))).device.id).not.toBe(first.device.id);

  const moved = await registerDevice(h, second, subscription, { endpoint: spellings[0]! });
  expect(moved.device.endpointDigest).toBe(canonical);
  expect((await listDevices(h, person)).map((device) => device.endpointDigest)).not.toContain(canonical);
  expect(await listDevices(h, second)).toEqual([moved.device]);

  // The push service is called at the one stored spelling.
  h.app.push!.notify({ ownerIds: [second.principalId], notice });
  await h.app.push!.settle();
  expect(service.requests.map((request) => request.url)).toEqual([subscription.endpoint]);
});

test("a person holds at most twenty devices; replacing one of them is not a new device", async () => {
  const person = await h.signIn();
  const second = await other();
  const devices: Awaited<ReturnType<typeof registerDevice>>[] = [];
  expect(PUSH_DEVICE_LIMIT).toBe(20);
  for (let index = 0; index < 20; index += 1) devices.push(await registerDevice(h, person, fakeSubscription(), { deviceName: `device ${index}` }));
  const over = await create(person, fakeSubscription().request());
  expect(over.status).toBe(409);
  expect(await errorCode(over)).toBe("subscription-limit-reached");

  expect((await create(person, devices[0]!.subscription.request({ deviceName: "renamed" }))).status).toBe(201);
  expect(await listDevices(h, person)).toHaveLength(PUSH_DEVICE_LIMIT);

  // A take-over that would exceed the limit is refused and the previous owner keeps the row.
  const theirs = await registerDevice(h, second);
  const takeOver = await create(person, theirs.subscription.request());
  expect(takeOver.status).toBe(409);
  expect(await errorCode(takeOver)).toBe("subscription-limit-reached");
  expect((await listDevices(h, second)).map((device) => device.id)).toEqual([theirs.device.id]);

  expect((await h.call(pushSubscriptionPath(devices[1]!.device.id), "DELETE", person.headers)).status).toBe(200);
  expect((await create(person, fakeSubscription().request())).status).toBe(201);
});

test("the body rules of the wire contract hold", async () => {
  const person = await h.signIn();
  const good = fakeSubscription();
  const base = good.request();
  const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url");
  const compressed = Buffer.concat([Buffer.from([2]), good.publicKey.subarray(1, 33)]).toString("base64url");
  const wrongPrefix = Buffer.concat([Buffer.from([6]), good.publicKey.subarray(1)]).toString("base64url");
  const invalid: [string, unknown][] = [
    ["array", []],
    ["text", "text"],
    ["empty object", {}],
    ["unknown field", { ...base, extra: true }],
    ["unknown key field", { ...base, keys: { ...base.keys, extra: "x" } }],
    ["missing endpoint", { keys: base.keys, deviceName: base.deviceName, locale: base.locale }],
    ["endpoint not text", { ...base, endpoint: 7 }],
    ["missing keys", { endpoint: base.endpoint, deviceName: base.deviceName, locale: base.locale }],
    ["keys not an object", { ...base, keys: "x" }],
    ["missing device name", { endpoint: base.endpoint, keys: base.keys, locale: base.locale }],
    ["empty device name", { ...base, deviceName: "" }],
    ["blank device name", { ...base, deviceName: "   " }],
    ["device name not text", { ...base, deviceName: 7 }],
    ["device name too long", { ...base, deviceName: "x".repeat(PUSH_DEVICE_NAME_MAX + 1) }],
    ["missing locale", { endpoint: base.endpoint, keys: base.keys, deviceName: base.deviceName }],
    ["unsupported locale", { ...base, locale: "de" }],
    ["key off the curve", { ...base, keys: { ...base.keys, p256dh: offCurve } }],
    ["compressed key", { ...base, keys: { ...base.keys, p256dh: compressed } }],
    ["key with a wrong prefix", { ...base, keys: { ...base.keys, p256dh: wrongPrefix } }],
    ["short key", { ...base, keys: { ...base.keys, p256dh: good.publicKey.subarray(0, 64).toString("base64url") } }],
    ["key not base64url", { ...base, keys: { ...base.keys, p256dh: `${base.keys.p256dh.slice(0, -1)}*` } }],
    ["key not text", { ...base, keys: { ...base.keys, p256dh: 7 } }],
    ["short secret", { ...base, keys: { ...base.keys, auth: Buffer.alloc(15, 1).toString("base64url") } }],
    ["long secret", { ...base, keys: { ...base.keys, auth: Buffer.alloc(17, 1).toString("base64url") } }],
    ["secret not text", { ...base, keys: { ...base.keys, auth: null } }],
  ];
  for (const [label, body] of invalid) {
    const response = await create(person, body);
    expect(`${label} ${response.status} ${await errorCode(response)}`).toBe(`${label} 400 invalid-request`);
  }
  expect(await listDevices(h, person)).toEqual([]);

  // The name limit counts code points, not UTF-16 units.
  const longest = await create(person, { ...base, deviceName: "\u{1F4F1}".repeat(PUSH_DEVICE_NAME_MAX) });
  expect(longest.status).toBe(201);
  expect(await listDevices(h, person)).toHaveLength(1);
});

test("a body over 8 KiB is refused with quota-exceeded", async () => {
  const person = await h.signIn();
  const response = await create(person, { ...fakeSubscription().request(), padding: "x".repeat(PUSH_REQUEST_MAX_BYTES) });
  expect(response.status).toBe(413);
  expect(await errorCode(response)).toBe("quota-exceeded");
  expect(await listDevices(h, person)).toEqual([]);
});

test("cookie mutations pass the origin check", async () => {
  const person = await h.signIn();
  const { device } = await registerDevice(h, person);
  const foreign = { ...person.headers, Origin: "https://evil.example" };
  for (const response of [await h.call(pushSubscriptionsPath(), "POST", foreign, fakeSubscription().request()), await h.call(pushSubscriptionPath(device.id), "DELETE", foreign)]) {
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("origin-denied");
  }
  expect(await listDevices(h, person)).toHaveLength(1);
});

test("creating is refused with push-unavailable when push is off, while listing and revoking still work", async () => {
  const person = await h.signIn();
  const { device } = await registerDevice(h, person);
  h.reopen({ ...h.config, push: { enabled: false } });
  const refused = await create(person, fakeSubscription().request());
  expect(refused.status).toBe(409);
  expect(await errorCode(refused)).toBe("push-unavailable");
  expect((await listDevices(h, person)).map((item) => item.id)).toEqual([device.id]);
  expect((await h.call(pushSubscriptionPath(device.id), "DELETE", person.headers)).status).toBe(200);
  expect(await listDevices(h, person)).toEqual([]);
});

test("unsupported methods and unknown push paths are refused for an individual sign-in", async () => {
  const person = await h.signIn();
  expect((await h.call(pushSubscriptionsPath(), "DELETE", person.headers)).status).toBe(405);
  expect((await h.call(pushSubscriptionPath("x"), "GET", person.headers)).status).toBe(405);
  expect((await h.call(pushConfigPath(), "DELETE", person.headers)).status).toBe(405);
  expect((await h.call("/hub/v1/push/unknown", "GET", person.headers)).status).toBe(404);
});
