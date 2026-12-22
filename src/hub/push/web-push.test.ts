import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSyncHarness, origin, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { PUSH_MESSAGE_TYPES, pushConfigPath, type PushConfigResponse, type PushNotice } from "./contract";
import { decrypt, decryptJson, fakeSubscription, localReceiver, recordingFetch, registerDevice, verifyServerToken, type PushFetchStub } from "./push-receiver.test-support";
import { PUSH_PLAINTEXT_MAX, encryptPushPayload, generateServerKeys, pushRequest, serverToken } from "./web-push";

/**
 * The published example of RFC 8291, section 5 and Appendix A, copied from
 * https://www.rfc-editor.org/rfc/rfc8291.txt (whitespace of the wrapped values removed).
 */
const RFC8291 = {
  plaintext: "When I grow up, I want to be a watermelon",
  plaintextBase64Url: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  serverPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  clientPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  clientPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
  message: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const bytes = (value: string): Buffer => Buffer.from(value, "base64url");
const rfcSubscription = () => fakeSubscription({ privateKey: bytes(RFC8291.clientPrivate), authSecret: bytes(RFC8291.authSecret) });

let h: SyncHarness | undefined;
let receiver: ReturnType<typeof localReceiver> | undefined;
const open = (fetch: PushFetchStub, randomBytes?: (size: number) => Uint8Array): SyncHarness => {
  h = createSyncHarness({ prefix: "hub-web-push-", config: () => ({ pushDependencies: { fetch, ...(randomBytes ? { randomBytes } : {}) } }) });
  return h;
};
beforeEach(() => { h = undefined; receiver = undefined; });
afterEach(async () => { h?.close(); await receiver?.stop(); });

test("the encryption reproduces the published RFC 8291 example", () => {
  expect(Buffer.from(RFC8291.plaintext, "ascii").toString("base64url")).toBe(RFC8291.plaintextBase64Url);
  expect(Buffer.concat([bytes(RFC8291.header), bytes(RFC8291.ciphertext)]).equals(bytes(RFC8291.message))).toBe(true);
  const message = encryptPushPayload({
    plaintext: Buffer.from(RFC8291.plaintext, "ascii"),
    clientPublicKey: bytes(RFC8291.clientPublic),
    authSecret: bytes(RFC8291.authSecret),
    salt: bytes(RFC8291.salt),
    ephemeralPrivateKey: bytes(RFC8291.serverPrivate),
  });
  // 86 octets of header, 41 of plaintext, the delimiter and the 16-octet tag. (The example's own Content-Length line says 145; its body is 144 octets.)
  expect(bytes(RFC8291.message)).toHaveLength(144);
  expect(message).toHaveLength(144);
  expect(message.subarray(0, 86).toString("base64url")).toBe(RFC8291.header);
  expect(message.subarray(86).toString("base64url")).toBe(RFC8291.ciphertext);
  expect(message.toString("base64url")).toBe(RFC8291.message);
});

test("the independent test receiver decrypts the published RFC 8291 message", () => {
  const subscription = rfcSubscription();
  expect(subscription.keys.p256dh).toBe(RFC8291.clientPublic);
  const published = { url: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV", headers: { "content-encoding": "aes128gcm" }, body: bytes(RFC8291.message) };
  expect(decrypt(published, subscription).toString("ascii")).toBe(RFC8291.plaintext);
  const tampered = Buffer.from(published.body);
  tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
  expect(() => decrypt({ ...published, body: tampered }, subscription)).toThrow();
  expect(() => decrypt(published, fakeSubscription())).toThrow();
});

test("a message is encrypted for one subscription only and never twice the same way", () => {
  const subscription = fakeSubscription();
  const plaintext = Buffer.from(JSON.stringify({ hello: "world" }));
  const input = { plaintext, clientPublicKey: subscription.publicKey, authSecret: subscription.authSecret };
  const first = encryptPushPayload(input);
  const second = encryptPushPayload(input);
  expect(first.equals(second)).toBe(false);
  expect(first.subarray(0, 16).equals(second.subarray(0, 16))).toBe(false);
  expect(first.subarray(21, 86).equals(second.subarray(21, 86))).toBe(false);
  for (const body of [first, second]) expect(decrypt({ url: "", headers: { "content-encoding": "aes128gcm" }, body }, subscription).equals(plaintext)).toBe(true);
  expect(() => decrypt({ url: "", headers: { "content-encoding": "aes128gcm" }, body: first }, fakeSubscription())).toThrow();
});

test("a plaintext beyond what one record carries is refused", () => {
  const subscription = fakeSubscription();
  const input = { clientPublicKey: subscription.publicKey, authSecret: subscription.authSecret };
  expect(PUSH_PLAINTEXT_MAX).toBe(3993);
  expect(encryptPushPayload({ ...input, plaintext: Buffer.alloc(PUSH_PLAINTEXT_MAX, 65) })).toHaveLength(4096);
  expect(() => encryptPushPayload({ ...input, plaintext: Buffer.alloc(PUSH_PLAINTEXT_MAX + 1, 65) })).toThrow("exceeds");
});

test("the server token verifies with the key that signed it and with no other", () => {
  const keys = generateServerKeys();
  const others = generateServerKeys();
  const token = serverToken({ keys, audience: "https://fcm.googleapis.com", subject: "https://hub.example", expiresAt: 1_800_000_000 });
  const request = (key: string) => ({ url: "", body: Buffer.alloc(0), headers: { authorization: `vapid t=${token}, k=${key}` } });
  const verified = verifyServerToken(request(keys.publicKey));
  expect(verified.header).toEqual({ typ: "JWT", alg: "ES256" });
  expect(verified.claims).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_000_000, sub: "https://hub.example" });
  expect(() => verifyServerToken(request(others.publicKey))).toThrow("does not verify");
  const [head, claims, signature] = token.split(".") as [string, string, string];
  const forged = Buffer.from(JSON.stringify({ aud: "https://evil.example", exp: 1_800_000_000, sub: "https://hub.example" })).toString("base64url");
  expect(claims).not.toBe(forged);
  expect(() => verifyServerToken({ url: "", body: Buffer.alloc(0), headers: { authorization: `vapid t=${head}.${forged}.${signature}, k=${keys.publicKey}` } })).toThrow("does not verify");
});

test("a request to the push endpoint is a valid Web Push message, checked by an independent receiver over a real socket", async () => {
  receiver = localReceiver();
  const harness = open(receiver.fetch);
  const person = await harness.signIn();
  const publicKey = ((await (await harness.call(pushConfigPath(), "GET", person.headers)).json()) as PushConfigResponse).publicKey!;
  const subscription = fakeSubscription({ endpoint: "https://updates.push.services.mozilla.com/wpush/v2/device-token-1" });
  await registerDevice(harness, person, subscription, { locale: "ru" });
  const notice: PushNotice = { type: "approval-waiting", kind: "shell", projectId: "project-1", id: "shell-1" };
  harness.app.push!.notify({ ownerIds: [person.principalId], notice });
  await harness.app.push!.settle();

  expect(receiver.hits).toHaveLength(1);
  const hit = receiver.hits[0]!;
  expect(hit.path).toBe("/wpush/v2/device-token-1");
  expect(hit.headers).toMatchObject({ "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "3600", urgency: "high" });

  const token = verifyServerToken(hit);
  expect(token.publicKey).toBe(publicKey);
  expect(token.header).toEqual({ typ: "JWT", alg: "ES256" });
  const nowSeconds = Math.floor(harness.now() / 1000);
  expect(token.claims).toEqual({ aud: "https://updates.push.services.mozilla.com", exp: nowSeconds + 12 * 3600, sub: origin });
  expect(token.claims.exp as number).toBeLessThanOrEqual(nowSeconds + 24 * 3600);
  expect(token.claims.exp as number).toBeGreaterThan(nowSeconds);

  const plaintext = decrypt(hit, subscription).toString("utf8");
  expect(JSON.parse(plaintext)).toEqual({ v: 1, type: "approval-waiting", kind: "shell", projectId: "project-1", id: "shell-1", lang: "ru" });
  expect(Object.keys(JSON.parse(plaintext) as object).sort()).toEqual(["id", "kind", "lang", "projectId", "type", "v"]);
  expect(() => decrypt(hit, fakeSubscription())).toThrow();
});

test("the two waiting types are urgent and the others are not; the message carries the device's own locale", async () => {
  const service = recordingFetch();
  const harness = open(service.fetch);
  const person = await harness.signIn();
  const english = (await registerDevice(harness, person, fakeSubscription(), { locale: "en" })).subscription;
  const russian = (await registerDevice(harness, person, fakeSubscription(), { locale: "ru" })).subscription;
  const expected = { "approval-waiting": "high", "question-waiting": "high", "turn-finished": "normal", "share-lost": "normal" } as const;
  expect([...PUSH_MESSAGE_TYPES].sort() as string[]).toEqual(Object.keys(expected).sort());
  for (const type of PUSH_MESSAGE_TYPES) {
    const notice: PushNotice = { type, kind: "session", projectId: "project-2", id: `session-${type}` };
    harness.app.push!.notify({ ownerIds: [person.principalId], notice });
    await harness.app.push!.settle();
    for (const [subscription, lang] of [[english, "en"], [russian, "ru"]] as const) {
      const request = service.to(subscription.endpoint).at(-1)!;
      expect(`${type} ${request.headers.urgency}`).toBe(`${type} ${expected[type]}`);
      expect(request.headers.ttl).toBe("3600");
      expect(decryptJson(request, subscription)).toEqual({ v: 1, ...notice, lang });
      expect(verifyServerToken(request).claims.aud).toBe("https://fcm.googleapis.com");
    }
  }
  expect(service.requests).toHaveLength(PUSH_MESSAGE_TYPES.length * 2);
});

test("a request to the push service carries exactly five headers and none of them holds anything of the session", async () => {
  const subscription = fakeSubscription();
  const built = pushRequest({
    endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, keys: generateServerKeys(), subject: origin, expiresAt: 1_800_000_000,
    message: { v: 1, type: "turn-finished", kind: "shell", projectId: "PLANTED-PROJECT-ID", id: "PLANTED-SHELL-ID", lang: "ru" },
  });
  expect(Object.keys(built.headers).sort()).toEqual(["Authorization", "Content-Encoding", "Content-Type", "TTL", "Urgency"]);

  // What reaches the push service from a running Hub: the same five names and nothing else, each a fixed value or the server token.
  const service = recordingFetch();
  const harness = open(service.fetch);
  const person = await harness.signIn();
  await registerDevice(harness, person, subscription, { deviceName: "PLANTED-DEVICE-NAME" });
  harness.app.push!.notify({ ownerIds: [person.principalId], notice: { type: "turn-finished", kind: "shell", projectId: "PLANTED-PROJECT-ID", id: "PLANTED-SHELL-ID" } });
  await harness.app.push!.settle();
  expect(service.requests).toHaveLength(1);
  const { authorization, ...fixed } = service.requests[0]!.headers;
  expect(fixed).toEqual({ "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "3600", urgency: "normal" });
  expect(authorization).toMatch(/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/);
  // The token names the push service and the Hub, never the person, the device, the project or the session.
  const claims = verifyServerToken(service.requests[0]!).claims;
  expect(Object.keys(claims).sort()).toEqual(["aud", "exp", "sub"]);
  for (const planted of ["PLANTED", person.principalId, "owner@example.com"]) expect(JSON.stringify([service.requests[0]!.headers, claims])).not.toContain(planted);
});

test("the salt and the one-time key come from the injected random source", async () => {
  const service = recordingFetch();
  const sizes: number[] = [];
  const harness = open(service.fetch, (size) => { sizes.push(size); return size === 16 ? bytes(RFC8291.salt) : bytes(RFC8291.serverPrivate); });
  const person = await harness.signIn();
  const subscription = rfcSubscription();
  await registerDevice(harness, person, subscription);
  harness.app.push!.notify({ ownerIds: [person.principalId], notice: { type: "share-lost", kind: "shell", projectId: "project-1", id: "shell-1" } });
  await harness.app.push!.settle();
  expect(sizes).toEqual([16, 32]);
  expect(service.requests).toHaveLength(1);
  // With the RFC's salt, sender key and receiver, the 86-octet header is the RFC's own.
  expect(service.requests[0]!.body.subarray(0, 86).toString("base64url")).toBe(RFC8291.header);
  expect(decryptJson(service.requests[0]!, subscription)).toEqual({ v: 1, type: "share-lost", kind: "shell", projectId: "project-1", id: "shell-1", lang: "en" });
});
