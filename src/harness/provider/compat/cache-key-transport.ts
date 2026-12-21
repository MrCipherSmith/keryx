// Flow 563 (ADR-0001 P4): where a compat request carries the session's prompt-cache key,
// from the model profile's `cache.keyTransport`. Pure.
import type { ModelCapabilityProfile } from "../../routing/model-capability";
import { isWritableCompatPayloadKey } from "./reasoning-effort-wire";

/** Longest key sent, as the native OpenAI adapter cuts it. */
const MAX_CACHE_KEY_CHARS = 64;

/** An HTTP field name; `fetch` throws on anything else, and a stored profile may hold anything. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[\x21-\x7e]+$/;

/** Headers the request itself depends on. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "content-type",
  "proxy-authorization",
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
]);

export interface CompatCacheKey {
  readonly value: string;
  /** Top-level payload field to write. */
  readonly body?: string;
  readonly headers: readonly string[];
}

/** The key and its places, or `undefined` when the request carries none. */
export function compatCacheKey(profile: ModelCapabilityProfile | undefined, sessionKey: string | undefined): CompatCacheKey | undefined {
  const transport = profile?.cache.keyTransport.value;
  if (profile === undefined || transport === undefined || transport === "unknown" || sessionKey === undefined || sessionKey === "") return undefined;
  // `quirks.rejectsUnknownFields` does not matter here: a transport is known only from the provider's
  // page, a probe that saw the field accepted, or the operator, so the gateway knows the field.
  const value = sessionKey.slice(0, MAX_CACHE_KEY_CHARS);
  const { body, headers = [] } = transport;
  return {
    value,
    ...(body !== undefined && isWritableCompatPayloadKey(body) ? { body } : {}),
    headers: HEADER_VALUE.test(value) ? headers.filter((name) => HEADER_NAME.test(name) && !RESERVED_HEADERS.has(name.toLowerCase())) : [],
  };
}

/** Writes `key`'s headers into `headers`, leaving any header already there (names compare in any case). */
export function writeCacheKeyHeaders(headers: Record<string, string>, key: CompatCacheKey | undefined): void {
  if (key === undefined) return;
  const present = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  for (const name of key.headers) {
    if (present.has(name.toLowerCase())) continue;
    present.add(name.toLowerCase());
    headers[name] = key.value;
  }
}
