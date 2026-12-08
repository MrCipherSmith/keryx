import { expect } from "bun:test";
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import type { Person, SyncHarness } from "../session-sync/hub-harness.test-support";
import { pushSubscriptionsPath, type CreatePushSubscriptionRequest, type PushDevice, type PushLocale } from "./contract";

/**
 * The receiving side of Web Push for tests: a browser subscription (key pair,
 * authentication secret, endpoint), a recording stand-in for the push service
 * and a receiver that verifies the server token and decrypts the body.
 *
 * Nothing here imports the Hub's own protocol code: the receiver is written
 * from RFC 8291 section 3.4 and RFC 8292 with plain HMAC steps, so a test that
 * decrypts a message proves the Hub's encryption and not a shared helper.
 */

export type ReceivedPush = { url: string; headers: Record<string, string>; body: Buffer };
export type RecordedPush = ReceivedPush & { method: string; redirect: RequestRedirect | undefined; signal: AbortSignal | undefined };
export type PushResponder = (request: RecordedPush) => Response | Promise<Response>;
export type PushFetchStub = (url: string, init: RequestInit) => Promise<Response>;

export type FakeSubscription = {
  endpoint: string;
  /** Uncompressed P-256 point, 65 bytes. */
  publicKey: Buffer;
  privateKey: Buffer;
  authSecret: Buffer;
  keys: { p256dh: string; auth: string };
  /** The body a browser would post to register this subscription. */
  request(overrides?: Partial<CreatePushSubscriptionRequest>): CreatePushSubscriptionRequest;
};

/** A browser push subscription: a fresh key pair and secret unless given. */
export function fakeSubscription(options: { endpoint?: string; privateKey?: Buffer; authSecret?: Buffer; deviceName?: string; locale?: PushLocale } = {}): FakeSubscription {
  const ecdh = createECDH("prime256v1");
  if (options.privateKey) ecdh.setPrivateKey(options.privateKey);
  else ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey();
  const privateKey = ecdh.getPrivateKey();
  const authSecret = options.authSecret ?? randomBytes(16);
  const endpoint = options.endpoint ?? `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString("base64url")}`;
  const keys = { p256dh: publicKey.toString("base64url"), auth: authSecret.toString("base64url") };
  return {
    endpoint, publicKey, privateKey, authSecret, keys,
    request: (overrides = {}) => ({ endpoint, keys, deviceName: options.deviceName ?? "Test phone", locale: options.locale ?? "en", ...overrides }),
  };
}

function bodyBytes(body: unknown): Buffer {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError("The push stub records only byte bodies");
}

const headerRecord = (headers: HeadersInit | undefined): Record<string, string> => Object.fromEntries(new Headers(headers).entries());

/**
 * A stand-in for the push service, to pass as `pushDependencies.fetch`. It
 * records every call and answers with a status or a responder; a responder may
 * throw to model a network failure, or never settle.
 */
export function recordingFetch(initial: PushResponder | number = 201) {
  const requests: RecordedPush[] = [];
  const toResponder = (value: PushResponder | number): PushResponder => (typeof value === "number" ? () => new Response(null, { status: value }) : value);
  let responder = toResponder(initial);
  const fetch: PushFetchStub = async (url, init) => {
    const recorded: RecordedPush = { url, method: init.method ?? "GET", headers: headerRecord(init.headers), body: bodyBytes(init.body), redirect: init.redirect, signal: init.signal ?? undefined };
    requests.push(recorded);
    return responder(recorded);
  };
  return {
    fetch,
    requests,
    respond(next: PushResponder | number): void { responder = toResponder(next); },
    to(endpoint: string): RecordedPush[] { return requests.filter((request) => request.url === endpoint); },
  };
}

/**
 * A real local HTTP receiver. `fetch` is the stub to inject: it keeps the path
 * of the endpoint and sends the unchanged request to the local server, so the
 * bytes cross a real socket and the runtime applies `redirect` itself.
 */
export function localReceiver(initial: (path: string) => Response = () => new Response(null, { status: 201 })) {
  const hits: (ReceivedPush & { path: string })[] = [];
  let answer = initial;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      hits.push({ url: request.url, path, headers: headerRecord(request.headers), body: Buffer.from(await request.arrayBuffer()) });
      return answer(path);
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const fetch: PushFetchStub = (url, init) => globalThis.fetch(`${origin}${new URL(url).pathname}`, init);
  return { origin, hits, fetch, answer(next: (path: string) => Response): void { answer = next; }, stop: (): Promise<void> => server.stop(true) };
}

const hmac = (key: Uint8Array, ...parts: (Uint8Array | string)[]): Buffer => {
  const mac = createHmac("sha256", key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};
const ONE = Buffer.from([1]);

/** Decrypts an `aes128gcm` push message as a browser would (RFC 8291 section 3.4, single record). */
export function decrypt(request: ReceivedPush, subscription: Pick<FakeSubscription, "publicKey" | "privateKey" | "authSecret">): Buffer {
  if (request.headers["content-encoding"] !== "aes128gcm") throw new Error("push message is not aes128gcm");
  const body = request.body;
  if (body.length < 21 + 65 + 17) throw new Error("push message is too short");
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const keyLength = body[20];
  if (keyLength !== 65) throw new Error("push message keyid is not an uncompressed P-256 point");
  const senderPublic = body.subarray(21, 21 + keyLength);
  const record = body.subarray(21 + keyLength);
  if (record.length > recordSize) throw new Error("push message holds more than one record");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(subscription.privateKey);
  const shared = ecdh.computeSecret(senderPublic);
  const combined = hmac(subscription.authSecret, shared);
  const keyingMaterial = hmac(combined, "WebPush: info\0", subscription.publicKey, senderPublic, ONE);
  const pseudoRandomKey = hmac(salt, keyingMaterial);
  const contentKey = hmac(pseudoRandomKey, "Content-Encoding: aes128gcm\0", ONE).subarray(0, 16);
  const nonce = hmac(pseudoRandomKey, "Content-Encoding: nonce\0", ONE).subarray(0, 12);
  const decipher = createDecipheriv("aes-128-gcm", contentKey, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (end < 0 || padded[end] !== 2) throw new Error("push message has no last-record delimiter");
  return padded.subarray(0, end);
}

export function decryptJson(request: ReceivedPush, subscription: Pick<FakeSubscription, "publicKey" | "privateKey" | "authSecret">): unknown {
  return JSON.parse(decrypt(request, subscription).toString("utf8")) as unknown;
}

export type VerifiedServerToken = { header: Record<string, unknown>; claims: Record<string, unknown>; publicKey: string };

/** Checks the `Authorization: vapid t=…, k=…` header (RFC 8292): the token must verify with the key it names. */
export function verifyServerToken(request: ReceivedPush): VerifiedServerToken {
  const match = /^vapid t=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "");
  if (!match) throw new Error("push request carries no server token");
  const [, header, claims, signature, publicKey] = match as unknown as [string, string, string, string, string];
  const point = Buffer.from(publicKey, "base64url");
  if (point.length !== 65 || point[0] !== 4) throw new Error("server key is not an uncompressed P-256 point");
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
  const signatureBytes = Buffer.from(signature, "base64url");
  if (signatureBytes.length !== 64 || !verify("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, signatureBytes)) throw new Error("server token signature does not verify");
  const parse = (segment: string): Record<string, unknown> => JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<string, unknown>;
  return { header: parse(header), claims: parse(claims), publicKey };
}

/** Registers a subscription for a signed-in person and returns the device the Hub answered with. */
export async function registerDevice(h: SyncHarness, person: Person, subscription: FakeSubscription = fakeSubscription(), overrides: Partial<CreatePushSubscriptionRequest> = {}): Promise<{ device: PushDevice; subscription: FakeSubscription }> {
  const response = await h.call(pushSubscriptionsPath(), "POST", person.headers, subscription.request(overrides));
  expect(response.status).toBe(201);
  return { device: ((await response.json()) as { subscription: PushDevice }).subscription, subscription };
}

export async function listDevices(h: SyncHarness, person: Person): Promise<PushDevice[]> {
  const response = await h.call(pushSubscriptionsPath(), "GET", person.headers);
  expect(response.status).toBe(200);
  return ((await response.json()) as { subscriptions: PushDevice[] }).subscriptions;
}
