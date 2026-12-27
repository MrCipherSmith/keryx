// Provider-neutral port helpers for the Keryx harness (flow 007, W5 / P-01).
//
// Implements the retry-taxonomy helpers for the `ProviderPort` boundary
// specified in
// `docs/requirements/keryx-project-agent-harness/provider-protocol.md`.
//
// This module imports no provider SDK.

import type { NormalizedError, ProviderErrorKind, ProviderPort } from "./types";

export type { ProviderPort };

/**
 * Default retry disposition per the protocol "Error Taxonomy" table for the
 * rows the wire schema pins unambiguously. Conditional rows
 * (`unavailable`/`malformed`) and `unknown` return `undefined`, signalling that
 * policy must decide; callers should not treat `undefined` as retryable.
 */
export function defaultRetryable(kind: ProviderErrorKind): boolean | undefined {
  switch (kind) {
    case "authentication":
    case "invalid_request":
    case "context_overflow":
    case "cancelled":
      return false;
    case "rate_limit":
    case "overloaded":
      return true;
    default:
      // unavailable | malformed | unknown -> policy-conditional.
      return undefined;
  }
}

/**
 * Resolve a concrete retry disposition, falling back for policy-conditional
 * rows (A-6, flow 356): byte-identical in all four full adapters
 * (anthropic, openai, gemini, openai-compat) before this move — each one
 * separately re-implemented this exact two-line wrapper over
 * {@link defaultRetryable} rather than sharing it. Moved here once; every
 * adapter imports this instead of defining its own copy.
 */
export function retryableFor(kind: ProviderErrorKind, fallback: boolean): boolean {
  const concrete = defaultRetryable(kind);
  return concrete === undefined ? fallback : concrete;
}

/** Preserve a server's retry hint (delta seconds or HTTP date) without deciding whether to retry. */
export function withRetryAfter(error: NormalizedError, headers: Headers, clock: () => number = Date.now): NormalizedError {
  if (!error.retryable) return error;
  const value = headers.get("retry-after")?.trim();
  if (!value) return error;
  const ms = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - clock();
  if (Number.isFinite(ms)) error.retryAfterMs = Math.max(0, ms);
  return error;
}

/** Recognized network failures only; parser and programming errors stay permanent. */
export function isTransportFailure(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = (cause as Error & { code?: string; cause?: { code?: string } }).code
    ?? (cause as Error & { cause?: { code?: string } }).cause?.code;
  return /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(code ?? "")
    || /fetch failed|network (error|connection)|socket (closed|hang up)|connection (reset|closed)|timed? ?out/i.test(cause.message);
}
