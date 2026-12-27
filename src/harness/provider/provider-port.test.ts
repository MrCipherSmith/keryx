// Structural checks on the provider-neutral `ProviderPort` layer
// (`types.ts`, `provider-port.ts`) and its Retry-After parsing.
//
// Deterministic: no Date.now(), no network, no randomness.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

// --- No-SDK-leak (structural) ------------------------------------------------
//
// This is a lightweight belt to the T9 review's suspenders: it catches an
// accidental concrete-SDK import at the type/port layer, but a full
// no-SDK-leak audit (transitive deps, adapter-layer isolation) is left to T9
// review per the dispatch note.

describe("no-SDK-leak (structural belt; full audit left to T9 review)", () => {
  test("provider types/port source files do not import a concrete provider SDK package", () => {
    const bannedPatterns = [
      /@anthropic-ai\/sdk/,
      /from ["']openai["']/,
      /require\(["']openai["']\)/,
      /from ["']@google\/generative-ai["']/,
    ];
    const files = [path.join(import.meta.dir, "types.ts"), path.join(import.meta.dir, "provider-port.ts")];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const pattern of bannedPatterns) {
        expect(pattern.test(source)).toBe(false);
      }
    }
  });
});

test("Retry-After supports seconds, dates and malformed values", async () => {
  const { withRetryAfter } = await import("./provider-port");
  const now = Date.parse("2026-10-08T10:00:00Z");
  const error = () => ({ kind: "unavailable" as const, retryable: true, message: "offline" });
  expect(withRetryAfter(error(), new Headers({ "retry-after": "7" }), () => now).retryAfterMs).toBe(7000);
  expect(withRetryAfter(error(), new Headers({ "retry-after": "Thu, 08 Oct 2026 10:00:12 GMT" }), () => now).retryAfterMs).toBe(12000);
  expect(withRetryAfter(error(), new Headers({ "retry-after": "soon" }), () => now).retryAfterMs).toBeUndefined();
  expect(withRetryAfter(error(), new Headers({ "retry-after": "Thu, 08 Oct 2026 09:00:00 GMT" }), () => now).retryAfterMs).toBe(0);
  expect(withRetryAfter({ kind: "invalid_request", retryable: false, message: "403" }, new Headers({ "retry-after": "7" }), () => now).retryAfterMs).toBeUndefined();
});
