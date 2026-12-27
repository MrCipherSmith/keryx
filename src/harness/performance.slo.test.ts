// Deterministic performance/SLO bound suite for
// `src/harness/session/session.ts` (`AppendOnlySession`).
//
// Bounds are COUNT checks, not wall-clock: appending N events yields exactly N
// entries, and content-fingerprint dedup keeps the session from growing on
// identical re-appends. No `Date.now`/`Math.random`/timer is used; every
// clock/id is injected via `makeDeps()`.
import { describe, expect, test } from "bun:test";
import { AppendOnlySession } from "./session/session";
import type { SessionSeed } from "./session/types";

function makeDeps(): { clock: () => string; idSeq: () => string } {
  let counter = 0;
  return {
    clock: () => "2026-01-01T00:00:00.000Z",
    idSeq: () => `id-${counter++}`,
  };
}

const seed: SessionSeed = {
  sessionId: "session-perf-slo-1",
  runId: "run-perf-slo-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  policyFingerprint: "a".repeat(64),
  contextManifestHash: "b".repeat(64),
};

// ---------------------------------------------------------------------------
// 1. Appending N distinct events yields exactly N entries -- no unbounded
//    duplication.
// ---------------------------------------------------------------------------
describe("AppendOnlySession — bounded growth: N distinct appends yield exactly N entries", () => {
  test("appending 50 distinct chained entries yields exactly 50 entries, no more, no fewer", () => {
    const session = new AppendOnlySession(seed, makeDeps());
    const N = 50;
    let parentEntryId: string | undefined;

    for (let i = 0; i < N; i += 1) {
      const appended = session.append({ type: "assistant_message", text: `perf-slo distinct message ${i}` }, parentEntryId ? { parentEntryId } : undefined);
      parentEntryId = appended.entryId;
    }

    expect(session.entries()).toHaveLength(N);
    expect(session.manifest().appendCursor).toBe(N);
  });
});

// ---------------------------------------------------------------------------
// 2. Content-fingerprint dedup keeps the session from growing on identical
//    re-appends.
// ---------------------------------------------------------------------------
describe("AppendOnlySession — content-fingerprint dedup bounds re-append growth", () => {
  test("re-appending the SAME payload+parent 25 times keeps the session at exactly 1 entry (not 25)", () => {
    const session = new AppendOnlySession(seed, makeDeps());
    const payload = { type: "user_message" as const, text: "identical content re-appended repeatedly" };
    const REPEAT_COUNT = 25;

    const first = session.append(payload);
    for (let i = 1; i < REPEAT_COUNT; i += 1) {
      const again = session.append(payload);
      // Every re-append returns the SAME existing entry, not a new one.
      expect(again.entryId).toBe(first.entryId);
    }

    expect(session.entries()).toHaveLength(1);
    expect(session.manifest().appendCursor).toBe(1);
  });

  test("mixing 10 distinct appends with 10 duplicate re-appends of the FIRST of them yields exactly 10 entries total", () => {
    const session = new AppendOnlySession(seed, makeDeps());
    const distinctCount = 10;
    const entryIds: string[] = [];

    let parentEntryId: string | undefined;
    for (let i = 0; i < distinctCount; i += 1) {
      const appended = session.append({ type: "assistant_message", text: `distinct-${i}` }, parentEntryId ? { parentEntryId } : undefined);
      entryIds.push(appended.entryId);
      parentEntryId = appended.entryId;
    }
    expect(session.entries()).toHaveLength(distinctCount);

    // Re-append the FIRST distinct entry's exact payload+parent 10 times:
    // content-fingerprint dedup must keep the total at `distinctCount`, not
    // `distinctCount + 10`.
    for (let i = 0; i < 10; i += 1) {
      session.append({ type: "assistant_message", text: "distinct-0" });
    }
    expect(session.entries()).toHaveLength(distinctCount);
  });
});
