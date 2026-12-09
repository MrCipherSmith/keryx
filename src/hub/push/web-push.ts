import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes as systemRandomBytes, sign } from "node:crypto";
import { PUSH_TTL_SECONDS, pushUrgency, type PushMessage } from "./contract";

/**
 * The Web Push protocol with the runtime's own cryptography: the application
 * server token of RFC 8292 (ES256) and the `aes128gcm` message encryption of
 * RFC 8291. Pure functions: nothing here reads a clock, a store or the network.
 */

const CURVE = "prime256v1";
const POINT_BYTES = 65;
const AUTH_SECRET_BYTES = 16;
const SALT_BYTES = 16;
const SCALAR_BYTES = 32;
const RECORD_SIZE = 4096;
const HEADER_BYTES = SALT_BYTES + 4 + 1 + POINT_BYTES;
const TAG_BYTES = 16;
/** One record: the record size less the header, the padding delimiter and the tag (RFC 8291, section 4). */
export const PUSH_PLAINTEXT_MAX = RECORD_SIZE - HEADER_BYTES - 1 - TAG_BYTES;

export type RandomBytes = (size: number) => Uint8Array;
/** Base64url of the uncompressed public point and of the 32-octet private scalar. */
export type ServerKeys = { publicKey: string; privateKey: string };

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Decodes an unpadded base64url value of an exact byte length; `undefined` for anything else. */
export function decodeBase64Url(value: unknown, bytes: number): Buffer | undefined {
  if (typeof value !== "string" || value.length !== Math.ceil((bytes * 4) / 3) || !BASE64URL.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === bytes ? decoded : undefined;
}

// The P-256 domain parameters (FIPS 186-4, D.1.2.3).
const FIELD = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const COEFFICIENT_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

/** An uncompressed P-256 public key: 65 octets, 0x04, and a point that satisfies the curve equation. */
export function isP256PublicKey(point: Uint8Array): boolean {
  if (point.length !== POINT_BYTES || point[0] !== 4) return false;
  const x = BigInt(`0x${Buffer.from(point.subarray(1, 33)).toString("hex")}`);
  const y = BigInt(`0x${Buffer.from(point.subarray(33)).toString("hex")}`);
  if (x >= FIELD || y >= FIELD) return false;
  return (y * y) % FIELD === (((x * x) % FIELD) * x + (FIELD - 3n) * x + COEFFICIENT_B) % FIELD;
}

export function generateServerKeys(): ServerKeys {
  const jwk = generateKeyPairSync("ec", { namedCurve: CURVE }).privateKey.export({ format: "jwk" });
  if (!jwk.x || !jwk.y || !jwk.d) throw new Error("cannot generate the push application server key: the runtime exported no P-256 key");
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
  return { publicKey: publicKey.toString("base64url"), privateKey: jwk.d };
}

const segment = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** The signed token of RFC 8292: `aud` the push service origin, `exp` in seconds, `sub` a contact URI. */
export function serverToken(input: { keys: ServerKeys; audience: string; subject: string; expiresAt: number }): string {
  const point = decodeBase64Url(input.keys.publicKey, POINT_BYTES);
  if (!point) throw new Error("cannot sign the push server token: the stored public key is not a P-256 point");
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url"), d: input.keys.privateKey }, format: "jwk" });
  const unsigned = `${segment({ typ: "JWT", alg: "ES256" })}.${segment({ aud: input.audience, exp: input.expiresAt, sub: input.subject })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned, "ascii"), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

function ephemeralKey(given: Uint8Array | undefined, randomBytes: RandomBytes) {
  // A random 32-octet value is a valid P-256 scalar except about once in 2^32 draws; draw again then.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const ecdh = createECDH(CURVE);
    try {
      ecdh.setPrivateKey(Buffer.from(given ?? randomBytes(SCALAR_BYTES)));
      return ecdh;
    } catch (error) {
      if (given) throw new Error("cannot encrypt the push message: the one-time key is not a P-256 scalar", { cause: error });
    }
  }
  throw new Error("cannot encrypt the push message: the random source gave no usable one-time key");
}

export type EncryptPushInput = {
  plaintext: Uint8Array;
  /** The subscription's `p256dh`: an uncompressed P-256 point. */
  clientPublicKey: Uint8Array;
  /** The subscription's `auth`: 16 octets. */
  authSecret: Uint8Array;
  /** 16 octets; drawn from `randomBytes` when absent. */
  salt?: Uint8Array;
  /** The sender's one-time private scalar; drawn from `randomBytes` when absent. */
  ephemeralPrivateKey?: Uint8Array;
  randomBytes?: RandomBytes;
};

/** Encrypts one push message as a single `aes128gcm` record (RFC 8291, section 3.4). */
export function encryptPushPayload(input: EncryptPushInput): Buffer {
  if (input.plaintext.length > PUSH_PLAINTEXT_MAX) throw new Error(`cannot encrypt the push message: ${input.plaintext.length} octets exceeds the ${PUSH_PLAINTEXT_MAX} one record carries`);
  if (!isP256PublicKey(input.clientPublicKey)) throw new Error("cannot encrypt the push message: the subscription key is not a P-256 point");
  if (input.authSecret.length !== AUTH_SECRET_BYTES) throw new Error("cannot encrypt the push message: the subscription secret is not 16 octets");
  const randomBytes = input.randomBytes ?? systemRandomBytes;
  const salt = Buffer.from(input.salt ?? randomBytes(SALT_BYTES));
  if (salt.length !== SALT_BYTES) throw new Error("cannot encrypt the push message: the salt is not 16 octets");
  const ecdh = ephemeralKey(input.ephemeralPrivateKey, randomBytes);
  const senderPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(Buffer.from(input.clientPublicKey));
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "ascii"), input.clientPublicKey, senderPublic]);
  const keyingMaterial = Buffer.from(hkdfSync("sha256", shared, input.authSecret, keyInfo, 32));
  const contentKey = Buffer.from(hkdfSync("sha256", keyingMaterial, salt, Buffer.from("Content-Encoding: aes128gcm\0", "ascii"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", keyingMaterial, salt, Buffer.from("Content-Encoding: nonce\0", "ascii"), 12));
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  // 0x02 is the delimiter of the last (here the only) record; no further padding is added.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([input.plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(SALT_BYTES + 5);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, SALT_BYTES);
  header.writeUInt8(senderPublic.length, SALT_BYTES + 4);
  return Buffer.concat([header, senderPublic, sealed]);
}

export type PushRequestInput = {
  endpoint: string;
  /** The subscription's base64url `p256dh` and `auth` as stored. */
  p256dh: string;
  auth: string;
  message: PushMessage;
  keys: ServerKeys;
  /** `sub` of the token: the Hub's public origin. */
  subject: string;
  /** `exp` of the token, in seconds. */
  expiresAt: number;
  /** A server token already signed for this endpoint's origin; signed here when absent. A token depends on the origin, not on the message. */
  token?: string;
  randomBytes?: RandomBytes;
};

/** The headers and body of the `POST` to a push endpoint. */
export function pushRequest(input: PushRequestInput): { headers: Record<string, string>; body: Buffer } {
  const clientPublicKey = decodeBase64Url(input.p256dh, POINT_BYTES);
  const authSecret = decodeBase64Url(input.auth, AUTH_SECRET_BYTES);
  if (!clientPublicKey || !authSecret) throw new Error("cannot build the push request: the stored subscription keys are malformed");
  const body = encryptPushPayload({ plaintext: Buffer.from(JSON.stringify(input.message), "utf8"), clientPublicKey, authSecret, ...(input.randomBytes ? { randomBytes: input.randomBytes } : {}) });
  const token = input.token ?? serverToken({ keys: input.keys, audience: new URL(input.endpoint).origin, subject: input.subject, expiresAt: input.expiresAt });
  return {
    headers: {
      Authorization: `vapid t=${token}, k=${input.keys.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(PUSH_TTL_SECONDS),
      Urgency: pushUrgency(input.message.type),
    },
    body,
  };
}
