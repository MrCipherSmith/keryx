import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubApplication } from "../server";
import { agentToken, createSyncHarness, operatorToken, type Person, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { pushConfigPath, pushSubscriptionPath, pushSubscriptionsPath, type PushConfigResponse, type PushNotice } from "./contract";
import { fakeSubscription, recordingFetch, registerDevice } from "./push-receiver.test-support";

let h: SyncHarness;
let service: ReturnType<typeof recordingFetch>;

const notice: PushNotice = { type: "question-waiting", kind: "session", projectId: "project-1", id: "session-1" };
const readConfig = async (person: Person): Promise<PushConfigResponse> => {
  const response = await h.call(pushConfigPath(), "GET", person.headers);
  expect(response.status).toBe(200);
  return (await response.json()) as PushConfigResponse;
};
const keyRows = (): { publicKey: string; privateKey: string }[] => {
  const db = new Database(join(h.directory, "data", "hub.sqlite"), { readonly: true });
  try { return db.query<{ publicKey: string; privateKey: string }, []>("SELECT publicKey, privateKey FROM hub_push_key").all(); } finally { db.close(); }
};

beforeEach(() => {
  service = recordingFetch();
  h = createSyncHarness({ prefix: "hub-push-keys-", config: () => ({ pushDependencies: { fetch: service.fetch } }) });
});
afterEach(() => { h?.close(); });

test("the Hub generates its key pair once, on first need, and returns the public key", async () => {
  const person = await h.signIn();
  expect(keyRows()).toEqual([]);
  const [first, second] = await Promise.all([readConfig(person), readConfig(person)]);
  expect(first).toEqual({ available: true, publicKey: expect.any(String), receives: true });
  expect(second).toEqual(first);
  expect(await readConfig(person)).toEqual(first);

  const point = Buffer.from(first.publicKey!, "base64url");
  expect(point.toString("base64url")).toBe(first.publicKey!);
  expect(point).toHaveLength(65);
  expect(point[0]).toBe(4);
  // Importing the point fails unless it lies on the curve.
  const imported = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
  expect(imported.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");

  const rows = keyRows();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.publicKey).toBe(first.publicKey!);
});

test("the key pair is kept across a restart on the same data directory", async () => {
  const person = await h.signIn();
  const before = await readConfig(person);
  const stored = keyRows();
  h.reopen();
  expect(await readConfig(person)).toEqual(before);
  expect(keyRows()).toEqual(stored);
});

test("registering a device needs no key; the first need may be a send rather than the config route", async () => {
  const person = await h.signIn();
  await registerDevice(h, person);
  expect(keyRows()).toHaveLength(0);
  h.app.push!.notify({ ownerIds: [person.principalId], notice });
  await h.app.push!.settle();
  expect(keyRows()).toHaveLength(1);
  expect((await readConfig(person)).publicKey).toBe(keyRows()[0]!.publicKey);
});

test("the private key appears in no reply of the push routes and in no console output during key creation, subscription and sending", async () => {
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const output: string[] = [];
  const spies = methods.map((method) => spyOn(console, method).mockImplementation((...parts: unknown[]) => { output.push(parts.map((part) => (part instanceof Error ? `${part.name} ${part.message} ${part.stack ?? ""}` : typeof part === "string" ? part : JSON.stringify(part))).join(" ")); }));
  const replies: string[] = [];
  const record = async (response: Response): Promise<string> => { const text = await response.text(); replies.push(text, JSON.stringify([...response.headers])); return text; };
  try {
    const person = await h.signIn();
    await record(await h.call(pushConfigPath(), "GET", person.headers));
    const subscription = fakeSubscription();
    const created = JSON.parse(await record(await h.call(pushSubscriptionsPath(), "POST", person.headers, subscription.request()))) as { subscription: { id: string } };
    await record(await h.call(pushSubscriptionsPath(), "GET", person.headers));
    // Sending: once delivered, once failing in each way the sender can fail, once gone.
    const outcomes: (() => Response)[] = [() => new Response(null, { status: 201 }), () => new Response(null, { status: 500 }), () => { throw new TypeError("fetch failed"); }, () => new Response(null, { status: 410 })];
    for (const outcome of outcomes) {
      service.respond(outcome);
      h.app.push!.notify({ ownerIds: [person.principalId], notice });
      await h.app.push!.settle();
    }
    expect(service.requests).toHaveLength(outcomes.length);
    await record(await h.call(pushSubscriptionsPath(), "GET", person.headers));
    await record(await h.call(pushSubscriptionPath(created.subscription.id), "DELETE", person.headers));
    await record(await h.call(pushSubscriptionsPath(), "POST", person.headers, { ...subscription.request(), endpoint: "https://refused.example/x" }));
    await record(await h.call(pushSubscriptionsPath(), "POST", person.headers, { nonsense: true }));
  } finally { for (const spy of spies) spy.mockRestore(); }

  const rows = keyRows();
  expect(rows).toHaveLength(1);
  const secret = Buffer.from(rows[0]!.privateKey, "base64url");
  expect(secret).toHaveLength(32);
  const forms = [rows[0]!.privateKey, secret.toString("base64"), secret.toString("hex"), secret.toString("hex").toUpperCase()];
  expect(replies.length).toBeGreaterThanOrEqual(14);
  const outbound = service.requests.map((request) => `${JSON.stringify(request.headers)} ${request.body.toString("base64url")} ${request.body.toString("hex")}`);
  for (const text of [...replies, ...output, ...outbound]) for (const form of forms) expect(text).not.toContain(form);
});

test("push is reported unavailable when it is switched off, and no key is generated", async () => {
  h.reopen({ ...h.config, push: { enabled: false } });
  const person = await h.signIn();
  expect(await readConfig(person)).toEqual({ available: false, reason: "disabled", receives: true });
  expect(h.app.push!.availability()).toEqual({ available: false, reason: "disabled" });
  expect(keyRows()).toEqual([]);
});

test("the configuration says whether the caller's role, read at that request, is one the Hub sends pushes to", async () => {
  const roles = (role: string): unknown => [{ email: "owner@example.com", role }, { email: "reviewer@example.com", role: "reviewer" }];
  h.roles(roles("operator"));
  const person = await h.signIn();
  const reviewer = await h.signIn({ sub: "reviewer", email: "reviewer@example.com" });
  expect((await readConfig(person)).receives).toBe(true);
  expect(await readConfig(reviewer)).toEqual({ available: true, publicKey: expect.any(String), receives: false });

  // The same browser session after the roles file changed: no new sign-in is needed for the answer to follow.
  h.roles(roles("reviewer"));
  expect((await readConfig(person)).receives).toBe(false);
  h.roles(roles("operator"));
  expect((await readConfig(person)).receives).toBe(true);
});

test("push is reported unavailable when the Hub has no https public origin", () => {
  const directory = mkdtempSync(join(tmpdir(), "hub-push-origin-"));
  const apps: ReturnType<typeof createHubApplication>[] = [];
  try {
    const open = (extra: Record<string, unknown>) => { const app = createHubApplication({ dataDir: join(directory, `data-${apps.length}`), operatorToken, agentToken, ...extra }); apps.push(app); return app; };
    expect(open({}).push!.availability()).toEqual({ available: false, reason: "no-public-origin" });
    expect(open({ publicOrigin: "http://hub.example" }).push!.availability()).toEqual({ available: false, reason: "no-public-origin" });
    expect(open({ publicOrigin: "https://hub.example" }).push!.availability()).toEqual({ available: true });
    // Switched off wins over a missing origin: it is the administrator's own choice.
    expect(open({ push: { enabled: false } }).push!.availability()).toEqual({ available: false, reason: "disabled" });
  } finally { for (const app of apps) app.close(); rmSync(directory, { recursive: true, force: true }); }
});
