import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSyncHarness, errorCode, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { pushSubscriptionsPath } from "./contract";
import { BUILT_IN_PUSH_HOSTS, PUSH_ENDPOINT_MAX_LENGTH, endpointAllowed, parseEndpointHosts } from "./endpoint-policy";
import { fakeSubscription, listDevices, localReceiver, recordingFetch, registerDevice, type PushFetchStub } from "./push-receiver.test-support";

let h: SyncHarness | undefined;
let receiver: ReturnType<typeof localReceiver> | undefined;
const open = (fetch: PushFetchStub, endpointHosts?: string[]): SyncHarness => {
  h = createSyncHarness({ prefix: "hub-push-policy-", config: () => ({ pushDependencies: { fetch }, ...(endpointHosts ? { push: { endpointHosts } } : {}) }) });
  return h;
};
beforeEach(() => { h = undefined; receiver = undefined; });
afterEach(async () => { h?.close(); await receiver?.stop(); });

test("the built-in list is the four push services of the plan", () => {
  expect([...BUILT_IN_PUSH_HOSTS].sort()).toEqual(["fcm.googleapis.com", "notify.windows.com", "push.apple.com", "updates.push.services.mozilla.com"]);
});

test("an https endpoint on the default port whose host is on the built-in list, or under it, is accepted", () => {
  const accepted = [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://FCM.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:443/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://db5p.notify.windows.com/w/?token=AwYAAAC",
    "https://web.push.apple.com/QGuQyavXutnMH",
    "https://a.b.push.apple.com/x",
  ];
  for (const endpoint of accepted) expect(`${endpoint} ${endpointAllowed(endpoint, [])}`).toBe(`${endpoint} true`);
});

test("anything else is refused", () => {
  const refused = [
    "http://fcm.googleapis.com/fcm/send/abc",
    "ws://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://fcm.googleapis.com:80/fcm/send/abc",
    "https://user@fcm.googleapis.com/fcm/send/abc",
    "https://user:secret@fcm.googleapis.com/fcm/send/abc",
    "https://:secret@fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com@evil.example/fcm/send/abc",
    "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.example/x",
    "https://notfcm.googleapis.com/x",
    "https://googleapis.com/x",
    "https://apple.com/x",
    "https://fcm.googleapis.com./x",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/x",
    "https://hub.example/x",
    "fcm.googleapis.com/fcm/send/abc",
    "//fcm.googleapis.com/x",
    "",
    "not a url",
    `https://fcm.googleapis.com/${"x".repeat(PUSH_ENDPOINT_MAX_LENGTH)}`,
  ];
  for (const endpoint of refused) expect(`${endpoint.slice(0, 80)} ${endpointAllowed(endpoint, [])}`).toBe(`${endpoint.slice(0, 80)} false`);
});

test("the administrator's additions are exact host names or *.suffix entries", () => {
  const hosts = parseEndpointHosts(" Push.Example.net , *.relay.example.org ,, ");
  expect(hosts).toEqual(["push.example.net", "*.relay.example.org"]);
  expect(endpointAllowed("https://push.example.net/x", hosts)).toBe(true);
  expect(endpointAllowed("https://PUSH.example.net/x", hosts)).toBe(true);
  expect(endpointAllowed("https://a.push.example.net/x", hosts)).toBe(false);
  expect(endpointAllowed("https://a.relay.example.org/x", hosts)).toBe(true);
  expect(endpointAllowed("https://a.b.relay.example.org/x", hosts)).toBe(true);
  expect(endpointAllowed("https://relay.example.org/x", hosts)).toBe(false);
  expect(endpointAllowed("https://evilrelay.example.org/x", hosts)).toBe(false);
  expect(endpointAllowed("http://push.example.net/x", hosts)).toBe(false);
  expect(endpointAllowed("https://push.example.net:444/x", hosts)).toBe(false);
  expect(endpointAllowed("https://user@push.example.net/x", hosts)).toBe(false);
  // The additions add to the built-in list; they do not replace it.
  expect(endpointAllowed("https://fcm.googleapis.com/x", hosts)).toBe(true);
  expect(endpointAllowed("https://push.example.net/x", [])).toBe(false);
  expect(parseEndpointHosts("")).toEqual([]);
  expect(parseEndpointHosts("   ")).toEqual([]);
});

test("a malformed addition is refused rather than widened", () => {
  for (const raw of ["*", "*.", "https://push.example.net", "push.example.net/path", "push.example.net:443", "a b", "*.*.example.net", "push.*.example.net", "-push.example.net", "push..example.net", "user@push.example.net", `${"a".repeat(64)}.example.net`])
    expect(() => parseEndpointHosts(raw), raw).toThrow("host names");
});

test("an endpoint outside the policy is refused at subscribe time with push-endpoint-refused and nothing is stored", async () => {
  const service = recordingFetch();
  const harness = open(service.fetch, ["push.example.net"]);
  const person = await harness.signIn();
  for (const endpoint of ["https://evil.example/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x", "https://127.0.0.1/x", "https://a.push.example.net/x", "not a url"]) {
    const response = await harness.call(pushSubscriptionsPath(), "POST", person.headers, fakeSubscription({ endpoint }).request());
    expect(`${endpoint} ${response.status} ${await errorCode(response)}`).toBe(`${endpoint} 400 push-endpoint-refused`);
  }
  expect(await listDevices(harness, person)).toEqual([]);
  await registerDevice(harness, person, fakeSubscription({ endpoint: "https://push.example.net/x" }));
  await registerDevice(harness, person, fakeSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/x" }));
  expect(await listDevices(harness, person)).toHaveLength(2);
  expect(service.requests).toHaveLength(0);
});

test("a stored endpoint that the policy no longer accepts is not called at send time", async () => {
  const service = recordingFetch();
  const harness = open(service.fetch, ["push.example.net"]);
  const person = await harness.signIn();
  const added = await registerDevice(harness, person, fakeSubscription({ endpoint: "https://push.example.net/device-1" }));
  const builtIn = await registerDevice(harness, person);
  harness.app.push!.notify({ ownerIds: [person.principalId], notice: { type: "turn-finished", kind: "shell", projectId: "p", id: "s" } });
  await harness.app.push!.settle();
  expect(service.to(added.subscription.endpoint)).toHaveLength(1);
  expect(service.to(builtIn.subscription.endpoint)).toHaveLength(1);

  // The administrator removes the addition: the row stays, the Hub stops calling it.
  harness.reopen({ ...harness.config, push: { endpointHosts: [] } });
  harness.app.push!.notify({ ownerIds: [person.principalId], notice: { type: "turn-finished", kind: "shell", projectId: "p", id: "s" } });
  await harness.app.push!.settle();
  expect(service.to(added.subscription.endpoint)).toHaveLength(1);
  expect(service.to(builtIn.subscription.endpoint)).toHaveLength(2);
  expect(harness.app.push!.counters()).toMatchObject({ delivered: 1, refused: 1, removed: 0 });
  expect((await listDevices(harness, person)).map((device) => device.id).sort()).toEqual([added.device.id, builtIn.device.id].sort());
});

test("a redirect answer is not followed", async () => {
  receiver = localReceiver((path) => (path === "/elsewhere" ? new Response(null, { status: 201 }) : new Response(null, { status: 307, headers: { Location: "/elsewhere" } })));
  const inits: RequestInit[] = [];
  const target = receiver;
  const harness = open((url, init) => { inits.push(init); return target.fetch(url, init); });
  const person = await harness.signIn();
  const { device, subscription } = await registerDevice(harness, person);
  harness.app.push!.notify({ ownerIds: [person.principalId], notice: { type: "turn-finished", kind: "shell", projectId: "p", id: "s" } });
  await harness.app.push!.settle();
  expect(inits.map((init) => init.redirect)).toEqual(["error"]);
  expect(receiver.hits.map((hit) => hit.path)).toEqual([new URL(subscription.endpoint).pathname]);
  expect(harness.app.push!.counters()).toMatchObject({ delivered: 0, failed: 1, removed: 0 });
  expect(await listDevices(harness, person)).toEqual([device]);
});
