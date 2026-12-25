// RED tests for the interactive `keryx` shell REPL core (flow 021, T5 / AC1-AC2).
//
// Pins an injectable `runShell(io, deps)` core (`src/commands/shell.ts`, T6
// implements it to make this suite GREEN) that reaches NO real
// `process.stdin`/`process.stdout`/TTY: `io` supplies an async line source +
// a write sink, `deps` supplies a `ProviderPort` factory + clock/id + the
// initial provider/model selection. See `.metaproject/flows/
// 021-2026-07-13-keryx-interactive-shell/{context.md,acceptance-criteria.md}`
// (AC1-AC2, "Testable REPL core") for the frozen scope.
//
// `src/commands/shell.ts` does NOT exist yet; until then the missing-module
// import is the expected RED failure for the WHOLE file (every test below
// fails identically at import time — this is NOT a per-test bug).
//
// PINNED API (T6 implements exactly this surface):
//   export interface ShellIO { lines: AsyncIterable<string>; write: (s: string) => void }
//   export interface ShellDeps {
//     makeProvider: (name: string, model: string, baseUrl?: string) => ProviderPort;
//     clock: () => string;
//     idSeq: () => string;
//     initial: { provider: string; model: string; baseUrl?: string };
//   }
//   export async function runShell(io: ShellIO, deps: ShellDeps): Promise<void>;
//   export async function shellCommand(args: string[]): Promise<void>; // thin TTY wrapper, NOT unit-tested here
//
// PINNED CONTRACT (unpinned before this dispatch; fixed here so T6 and this
// suite agree):
//   - `runShell` keeps an in-memory `history: NormalizedMessage[]`, empty at
//     start. Each non-slash-command input line is one "turn": push
//     `{role:"user", content:line}` onto history, build a `NormalizedRequest`
//     whose `messages` is the CURRENT history (i.e. it always includes the
//     just-pushed user line), call `provider.stream(request, opts)`, write
//     every `text_delta.text` to `io.write` as it arrives, and on `model_end`
//     push `{role:"assistant", content: <accumulated text>}` onto history.
//     History therefore grows by exactly 2 entries (user + assistant) per
//     completed turn, and the NEXT turn's request carries the full
//     accumulated history — this is what proves multi-turn without exposing
//     `history` externally.
//   - `deps.makeProvider(provider, model, baseUrl)` is called to obtain the
//     active `ProviderPort`: at least once (using `deps.initial`) before/at
//     the first turn, and again whenever `/model` or `/connect` changes the
//     active selection. The provider instance used for a given turn's
//     `stream()` call reflects whichever (provider, model) selection is
//     active at the time that turn runs; exact call timing (immediately on
//     the slash command vs. lazily before the next turn) is an implementation
//     choice.
//   - Slash commands (never trigger `provider.stream`, except where noted):
//       `/help`            — write help text (mentions the other commands).
//       `/model <m>`       — switch the active model for subsequent turns.
//       `/connect` — switch the active provider to a connected one for subsequent turns.
//       `/clear`           — reset history to empty.
//       `/exit`, `/quit`   — terminate the loop; `runShell` resolves cleanly.
//   - End-of-input (the `io.lines` async iterable completes without `/exit`)
//     also terminates the loop; `runShell` resolves cleanly (never throws).
//   - A turn whose provider stream yields `provider_error` writes a readable
//     error line via `io.write` and the loop CONTINUES to the next input line
//     (it does not throw/crash the whole session).
//
// Provider wiring note: rather than reverse-engineer `runShell`'s internal
// `NormalizedRequest` shape, tests wrap the real, committed `FakeProvider` in
// a thin local adapter that captures the ACTUAL request `runShell` builds (for
// history/multi-turn assertions) but replays a LOCALLY built, hash-stamped
// request against the underlying `FakeProvider` (same technique as
// `src/harness/run/run.test.ts`'s `fixtureProvider` / `fake-provider.test.ts`'s
// `withMatchingHash`). This keeps the suite decoupled from the unpinned exact
// request-construction shape while still exercising the real `FakeProvider`
// replay behaviour end-to-end.
//
// OFFLINE / DETERMINISTIC: no real `process.stdin`/`stdout`, no network, no
// `Date.now`/`Math.random` — `deps.clock`/`deps.idSeq` are always injected
// fixed stubs.
//
// --- flow 022, T5 / AC3 additions (RED: pins an ADDITIVE `ShellDeps` field
// `runShell` does not implement yet — T6 adds it to `src/commands/shell.ts`).
// See `.metaproject/flows/022-2026-07-13-keryx-r2-4-tui/{context.md,
// acceptance-criteria.md}` (AC3) for the frozen scope.
//
// PINNED SELECTOR SEAM (T6 implements exactly this; chosen to keep `runShell`
// decoupled from `./select`'s `fetch`/`env` plumbing — it only needs the
// bundled detect+pick behaviour as one injected function):
//   export interface ShellDeps {
//     ...(unchanged fields)...
//     selectProviderModel?: (
//       io: ShellIO,
//       opts?: { onlyProvider?: string },
//     ) => Promise<{ provider: string; model: string; baseUrl?: string }>;
//   }
//   - `/models`  calls `deps.selectProviderModel?.(io, { onlyProvider: <current providerName> })`
//     — offers ONLY the current provider's models. On a valid result, `runShell`
//     updates the active provider/model/baseUrl (recreating the provider via
//     the existing `makeActive()` pattern) so the NEXT turn uses it.
//   - `/connect` calls `deps.selectProviderModel?.(io, { onlyConnected: true })` —
//     a full re-detection/pick across all providers; same update-then-use
//     behaviour.
//   - When `deps.selectProviderModel` is undefined, `/models` and `/connect`
//     write a message containing "not available" and are no-ops — NEVER a
//     crash, NEVER a model turn.
//   - `/connect` needs NO new deps: it writes STATIC guidance mentioning
//     `ANTHROPIC_API_KEY` (how to `export` it) and never reads/echoes any
//     actual credential value.
//   - `shellCommand` (T6, not unit-tested here) wires `selectProviderModel` by
//     composing `./select`'s `detectProviders` + `pickProviderModel` with the
//     real `process.env`/`fetch`, filtering to `opts.onlyProvider` when given.
//
// This file's NEW tests below will not fully typecheck until T6 lands the
// additive `selectProviderModel` field on `ShellDeps` — the same kind of
// expected RED as `select.test.ts`'s missing-module import (a documented gap
// for T6 to fill, not a test bug).

import { spendLinesOf } from "../assistant/spend.test-helpers";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { FakeProvider, type FakeProviderTranscript, requestHashOf } from "../harness/provider/fake-provider";
import type {
  NormalizedEvent,
  NormalizedRequest,
  ProviderCapabilities,
  ProviderPort,
  StreamOptions,
} from "../harness/provider/types";
// PINNED API (RED: module does not exist until T6).
import type { ShellDeps, ShellIO } from "./shell";
import type { SignalShutdownParts } from "./shell";
import { EXPAND_MAX_LINES, expandedToolOutput, formatReviewAgentShutdownWarning, makeSignalShutdown, parseShellCliFlags, runShell, shellCommand } from "./shell";
import type { BusClient } from "../bus/client";
import type { SessionLeaseHandle } from "../session/lease";
import { blockLabel } from "../lib/md-blocks";

const NO_CAPS: ProviderCapabilities = {
  streaming: false,
  toolCalls: false,
  parallelToolCalls: false,
  structuredOutput: false,
  reasoningMetadata: false,
  promptCaching: false,
  vision: false,
  tokenCounting: false,
  modelListing: false,
};

test("Review agents shell shutdown reports unconfirmed external work and preserved evidence", () => {
  expect(formatReviewAgentShutdownWarning({ stopped: false, activeRunIds: ["run-a"] }, "readline")).toBe(
    "keryx: Review agents readline shutdown is unconfirmed; external work may still be running (run-a). Durable run evidence was preserved.",
  );
  expect(formatReviewAgentShutdownWarning({ stopped: true, activeRunIds: [] }, "tui")).toBeUndefined();
});

/** Deterministic fixed clock stub — never `Date.now`. */
function fixedClock(): () => string {
  return () => "2026-01-01T00:00:00.000Z";
}

/** Deterministic monotonic id stub — never `Math.random`/`randomUUID`. */
function fixedIdSeq(): () => string {
  let counter = 0;
  return () => `id-${counter++}`;
}

/** An async iterable of input lines, in order, then EOF. */
async function* linesFrom(...lines: string[]): AsyncIterable<string> {
  for (const line of lines) {
    yield line;
  }
}

/** Guarded index access (noUncheckedIndexedAccess-safe) — throws on out-of-bounds. */
function at<T>(arr: readonly T[], index: number): T {
  const value = arr[index];
  if (value === undefined) {
    throw new Error(`index ${index} out of bounds (length ${arr.length})`);
  }
  return value;
}

/** A locally built, fixed `NormalizedRequest` used only to stamp fixture transcripts. */
function buildFixtureRequest(requestId: string): NormalizedRequest {
  return {
    providerId: "fake-provider",
    modelId: "fixture-model",
    systemInstruction: "fixture system instruction",
    messages: [{ role: "user", content: "fixture" }],
    budget: { maxOutputTokens: 1000, runReservation: 1000 },
    stream: true,
    requestId,
    parentRunId: "run-fixture",
  };
}

/** A fixture transcript that streams `textChunks` as ordered `text_delta`s then finishes. */
function textTranscript(transcriptId: string, textChunks: string[]): FakeProviderTranscript {
  const events: FakeProviderTranscript["events"] = textChunks.map((text, index) => ({
    sequence: index,
    kind: "text_delta" as const,
    payload: { text },
  }));
  events.push({ sequence: textChunks.length, kind: "finish" as const, payload: {} });
  return {
    schemaVersion: 1,
    transcriptId,
    providerId: "fake-provider",
    providerRevision: "fake-1.0.0",
    requestHash: "0".repeat(64), // overwritten by capturingFakeProvider's stamping.
    events,
  };
}

/** A fixture transcript that immediately yields a single typed `provider_error`. */
function errorTranscript(
  transcriptId: string,
  error: { kind: string; retryable: boolean; message: string },
): FakeProviderTranscript {
  return {
    schemaVersion: 1,
    transcriptId,
    providerId: "fake-provider",
    providerRevision: "fake-1.0.0",
    requestHash: "0".repeat(64), // overwritten by capturingFakeProvider's stamping.
    events: [{ sequence: 0, kind: "error" as const, payload: error }],
  };
}

/**
 * Wraps the real, committed `FakeProvider` so `runShell`'s internal request
 * shape never has to match a fixture's `requestHash` (see file header): each
 * call to `stream()` captures the ACTUAL request `runShell` built (for
 * history/multi-turn assertions) into `captured`, then replays the Nth
 * configured transcript (by call order) against a locally built, hash-stamped
 * request so the real `FakeProvider` replay logic still runs end-to-end.
 */
function capturingFakeProvider(transcripts: FakeProviderTranscript[]): {
  provider: ProviderPort;
  captured: NormalizedRequest[];
} {
  const captured: NormalizedRequest[] = [];
  let callIndex = 0;
  const instances = transcripts.map((transcript, index) => {
    const fixedRequest = buildFixtureRequest(`fixture-${index}`);
    const stamped: FakeProviderTranscript = { ...transcript, requestHash: requestHashOf(fixedRequest) };
    return { fake: new FakeProvider([stamped]), fixedRequest };
  });
  const provider: ProviderPort = {
    describe: () => {
      const first = instances[0];
      if (first === undefined) {
        throw new Error("capturingFakeProvider: no transcripts configured");
      }
      return first.fake.describe();
    },
    stream: (request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> => {
      captured.push(request);
      const entry = instances[callIndex] ?? instances[instances.length - 1];
      callIndex++;
      if (entry === undefined) {
        throw new Error("capturingFakeProvider: stream() called with no transcripts configured");
      }
      return entry.fake.stream(entry.fixedRequest, opts);
    },
  };
  return { provider, captured };
}

/** A provider whose `stream()` call is counted synchronously (never entering the generator body). */
function countingProvider(streamCalls: { count: number }): ProviderPort {
  return {
    describe: () => ({ capabilities: NO_CAPS, descriptor: { providerId: "fake-provider" } }),
    stream: (): AsyncIterable<NormalizedEvent> => {
      streamCalls.count++;
      return (async function* (): AsyncGenerator<NormalizedEvent> {})();
    },
  };
}

describe("AC1 — injectable runShell core: streaming + genuine multi-turn history", () => {
  test("streams assistant text to io.write and carries full accumulated history into the next turn's request", async () => {
    const turn1 = textTranscript("t1", ["Hi", " there"]);
    const turn2 = textTranscript("t2", ["I'm", " fine"]);
    const { provider, captured } = capturingFakeProvider([turn1, turn2]);

    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("Hello", "How are you", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    const output = writes.join("");
    expect(output).toContain("Hi there");
    expect(output).toContain("I'm fine");

    // Genuine multi-turn: the SECOND turn's request carries BOTH the prior
    // user+assistant messages plus the new user line.
    expect(captured.length).toBe(2);
    const firstReq = at(captured, 0);
    const secondReq = at(captured, 1);
    expect(firstReq.messages.map((m) => m.content)).toEqual(["Hello"]);
    expect(secondReq.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(secondReq.messages.map((m) => m.content)).toEqual(["Hello", "Hi there", "How are you"]);
  });

  test("runShell resolves cleanly at end-of-input (EOF), with zero turns", async () => {
    const streamCalls = { count: 0 };
    const io: ShellIO = { lines: linesFrom(), write: () => {} };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await expect(runShell(io, deps)).resolves.toBeUndefined();
    expect(streamCalls.count).toBe(0);
  });

  test("runShell resolves cleanly on /exit and does not process lines after it", async () => {
    const streamCalls = { count: 0 };
    const io: ShellIO = { lines: linesFrom("/exit"), write: () => {} };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await expect(runShell(io, deps)).resolves.toBeUndefined();
    expect(streamCalls.count).toBe(0);
  });

  test("runShell resolves cleanly on /quit", async () => {
    const streamCalls = { count: 0 };
    const io: ShellIO = { lines: linesFrom("/quit"), write: () => {} };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await expect(runShell(io, deps)).resolves.toBeUndefined();
    expect(streamCalls.count).toBe(0);
  });
});

describe("AC2 — slash commands + provider_error resilience", () => {
  test.each(["/clear", "/new"])("%s clears the conversation and model context in a nonpersistent session", async (command) => {
    const turnA = textTranscript("a", ["Ok"]);
    const turnB = textTranscript("b", ["Sure"]);
    const { provider, captured } = capturingFakeProvider([turnA, turnB]);

    const systemLines: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("First", "/history", command, "/history", "Second", "/exit"),
      write: () => {},
      onSystem: (text) => systemLines.push(text),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(systemLines).toHaveLength(2);
    expect(systemLines[0]).toContain("You: First");
    expect(systemLines[0]).toContain("Assistant: Ok");
    expect(systemLines[1]).toBe("This session has no messages yet.\n");
    expect(captured.length).toBe(2);
    const secondReq = at(captured, 1);
    expect(secondReq.messages.map((m) => m.content)).toEqual(["Second"]);
  });

  test("/model and /connect switch the active selection for subsequent turns", async () => {
    const initialTurn = textTranscript("init", ["Hello!"]);
    const { provider: initialProvider, captured: initialCaptured } = capturingFakeProvider([initialTurn]);
    const switchedTurn = textTranscript("switched", ["Yo"]);
    const { provider: switchedProvider, captured: switchedCaptured } = capturingFakeProvider([switchedTurn]);

    const makeProviderCalls: Array<{ name: string; model: string; baseUrl?: string }> = [];
    const makeProvider = (name: string, model: string, baseUrl?: string): ProviderPort => {
      makeProviderCalls.push(baseUrl === undefined ? { name, model } : { name, model, baseUrl });
      if (name === "ollama" && model === "llama3.2") {
        return switchedProvider;
      }
      return initialProvider;
    };

    const io: ShellIO = {
      lines: linesFrom("Hi", "/model llama3.2", "/connect", "Yo there", "/exit"),
      write: () => {},
    };
    const deps: ShellDeps = {
      makeProvider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      selectProviderModel: async () => ({ provider: "ollama", model: "llama3.2" }),
    };

    await runShell(io, deps);

    // The switched (provider, model) pair was requested from the factory at some point.
    expect(makeProviderCalls.some((call) => call.name === "ollama" && call.model === "llama3.2")).toBe(true);

    // The turn issued AFTER both switches used the switched provider instance.
    expect(switchedCaptured.length).toBe(1);
    expect(at(switchedCaptured, 0).modelId).toBe("llama3.2");

    // Only the very first turn (before any switch) used the initial provider instance.
    expect(initialCaptured.length).toBe(1);
  });

  test("/help prints help text and does NOT start a model turn", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/help", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(streamCalls.count).toBe(0);
    const output = writes.join("");
    expect(output).toMatch(/help/i);
    expect(output).toMatch(/\/model/);
    expect(output).toMatch(/\/clear/);
    expect(output).toMatch(/\/exit/);
  });

  test("/setup prints the guide, /setup <id> one scenario, an unknown id an error — no model turn", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/setup", "/setup refresh", "/setup swarm", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(streamCalls.count).toBe(0);
    const output = writes.join("");
    expect(output).toContain("From scratch");
    expect(output).toContain("$ keryx sync --apply");
    expect(output).toContain("Unknown setup scenario: swarm");
  });

  test("a provider_error turn writes a readable error line and the loop CONTINUES to the next input", async () => {
    const failing = errorTranscript("err1", {
      kind: "unavailable",
      retryable: true,
      message: "model unavailable",
    });
    const recovering = textTranscript("ok1", ["Recovered"]);
    const { provider, captured } = capturingFakeProvider([failing, recovering]);

    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("first (will error)", "second (should succeed)", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await expect(runShell(io, deps)).resolves.toBeUndefined();

    const output = writes.join("");
    expect(/error|unavailable/i.test(output)).toBe(true);
    expect(output).toContain("Recovered");
    // Both turns reached the provider: the loop did not stop after the error.
    expect(captured.length).toBe(2);
  });
});

/** Local alias for the pinned, additive `ShellDeps.selectProviderModel` seam (see file header). */
type SelectProviderModel = (
  io: ShellIO,
  opts?: { onlyProvider?: string; onlyConnected?: boolean },
) => Promise<{ provider: string; model: string; baseUrl?: string }>;

describe("AC3 — /models, /connect + credential safety (flow 022, flow 471)", () => {
  test("/help documents /models and /connect, and no longer lists the removed provider command", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/help", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(streamCalls.count).toBe(0);
    const output = writes.join("");
    expect(output).toMatch(/\/models/);
    expect(output).not.toContain(`/${"provider"}`);
    expect(output).toMatch(/\/connect/);
  });

  test("/models lists the current provider's models and a numeric pick switches the model used by the NEXT turn", async () => {
    const turn = textTranscript("after-models-switch", ["ok"]);
    const { provider, captured } = capturingFakeProvider([turn]);

    const selectCalls: Array<{ onlyProvider?: string }> = [];
    // RED: `selectProviderModel` is not yet a known `ShellDeps` field (T6 adds
    // it) — this object literal is expected to fail typecheck until then.
    const selectProviderModel: SelectProviderModel = async (io, opts) => {
      selectCalls.push(opts ?? {});
      io.write("1. fixture-model-2\n");
      return { provider: "fake", model: "fixture-model-2" };
    };

    const io: ShellIO = {
      lines: linesFrom("/models", "hello after switch", "/exit"),
      write: () => {},
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      selectProviderModel,
    };

    await runShell(io, deps);

    // `/models` restricts detection/pick to the CURRENT provider ("fake").
    expect(selectCalls).toEqual([{ onlyProvider: "fake" }]);
    // The turn AFTER the switch used the newly picked model.
    expect(captured.length).toBe(1);
    expect(at(captured, 0).modelId).toBe("fixture-model-2");
  });

  test("/connect opens the connected-only selection and can switch to a different provider entirely", async () => {
    const turn = textTranscript("after-provider-switch", ["hi"]);
    const { provider: switchedProvider, captured } = capturingFakeProvider([turn]);

    const selectCalls: Array<{ onlyProvider?: string; onlyConnected?: boolean } | undefined> = [];
    const makeProviderCalls: Array<{ name: string; model: string; baseUrl?: string }> = [];
    const selectProviderModel: SelectProviderModel = async (_io, opts) => {
      selectCalls.push(opts);
      return { provider: "ollama", model: "llama3.2", baseUrl: "http://localhost:11434" };
    };
    const makeProvider = (name: string, model: string, baseUrl?: string): ProviderPort => {
      makeProviderCalls.push(baseUrl === undefined ? { name, model } : { name, model, baseUrl });
      return switchedProvider;
    };

    const io: ShellIO = {
      lines: linesFrom("/connect", "hi there", "/exit"),
      write: () => {},
    };
    const deps: ShellDeps = {
      makeProvider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      selectProviderModel,
    };

    await runShell(io, deps);

    // `/connect` asks for the connected-only selection, with no `onlyProvider` restriction.
    expect(selectCalls).toEqual([{ onlyConnected: true }]);

    expect(
      makeProviderCalls.some(
        (call) => call.name === "ollama" && call.model === "llama3.2" && call.baseUrl === "http://localhost:11434",
      ),
    ).toBe(true);
    expect(captured.length).toBe(1);
    expect(at(captured, 0).providerId).toBe("ollama");
    expect(at(captured, 0).modelId).toBe("llama3.2");
  });

  test("/models and /connect fail-soft (write a message, never crash) when no selector is injected", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/models", "/connect", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      // selectProviderModel intentionally omitted — must not crash runShell.
    };

    await expect(runShell(io, deps)).resolves.toBeUndefined();
    expect(streamCalls.count).toBe(0);
    expect(writes.join("")).toMatch(/not available/i);
  });

  test("the removed provider command answers Unknown command with a /connect hint and starts no selection or turn", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const selectCalls: unknown[] = [];
    const io: ShellIO = {
      lines: linesFrom(`/${"provider"} ollama`, "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      selectProviderModel: async (_io, opts) => {
        selectCalls.push(opts);
        return { provider: "ollama", model: "llama3.2" };
      },
    };

    await runShell(io, deps);

    expect(selectCalls).toEqual([]);
    expect(streamCalls.count).toBe(0);
    const out = writes.join("");
    expect(out).toContain("Unknown command");
    expect(out).toContain("/connect");
  });

  test("/connect with a selector switches among connected providers only", async () => {
    const turn = textTranscript("after-connect-switch", ["ok"]);
    const { provider, captured } = capturingFakeProvider([turn]);
    const selectCalls: Array<{ onlyProvider?: string; onlyConnected?: boolean } | undefined> = [];
    const selectProviderModel: SelectProviderModel = async (_io, opts) => {
      selectCalls.push(opts);
      return { provider: "deepseek", model: "deepseek-chat" };
    };

    const io: ShellIO = {
      lines: linesFrom("/connect", "hello after connect", "/exit"),
      write: () => {},
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
      selectProviderModel,
    };

    await runShell(io, deps);

    expect(selectCalls).toEqual([{ onlyConnected: true }]);
    expect(captured.length).toBe(1);
    expect(at(captured, 0).providerId).toBe("deepseek");
    expect(at(captured, 0).modelId).toBe("deepseek-chat");
  });

  test("/connect writes ANTHROPIC_API_KEY guidance and never echoes/stores a credential value", async () => {
    const streamCalls = { count: 0 };
    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/connect", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => countingProvider(streamCalls),
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(streamCalls.count).toBe(0);
    const output = writes.join("");
    expect(output).toMatch(/ANTHROPIC_API_KEY/);
    // Never echoes a credential-shaped value (e.g. an "sk-"-prefixed secret).
    expect(output).not.toMatch(/sk-[a-zA-Z0-9]/);
  });
});

// --- flow 031: optional rich-rendering hooks (onTurnStart / onTurnEnd /
// onSystem). The core stays deterministic; the hooks are additive and MUST be
// byte-identical no-ops when absent. See
// `.metaproject/flows/031-2026-07-17-keryx-shell-rich-inline-ui/
// acceptance-criteria.md` (AC1).
describe("flow 031 — additive ShellIO rich-rendering hooks", () => {
  test("onTurnStart precedes streaming, onTurnEnd carries the full reply, onSystem gets system text (not write)", async () => {
    const turn = textTranscript("t1", ["Hel", "lo"]);
    const { provider } = capturingFakeProvider([turn]);

    const events: string[] = [];
    const tokens: string[] = [];
    const systemText: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("/help", "hi", "/exit"),
      write: (s: string) => {
        tokens.push(s);
        events.push("write");
      },
      onTurnStart: () => events.push("turnStart"),
      onTurnEnd: (full: string) => events.push(`turnEnd:${full}`),
      onSystem: (t: string) => systemText.push(t),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    // `/help` is routed to onSystem, never to write.
    expect(systemText.join("")).toMatch(/Commands:/);
    expect(tokens.join("")).not.toMatch(/Commands:/);
    // onTurnStart fires before the first streamed token; onTurnEnd carries the
    // full accumulated reply; tokens still stream through write.
    const startIdx = events.indexOf("turnStart");
    const firstWriteIdx = events.indexOf("write");
    expect(startIdx).toBeGreaterThanOrEqual(0);
    expect(startIdx).toBeLessThan(firstWriteIdx);
    expect(events).toContain("turnEnd:Hello");
    expect(tokens.join("")).toContain("Hello");
  });

  test("without the optional hooks, output is byte-identical (system + tokens + separator all via write)", async () => {
    const turn = textTranscript("t1", ["Hel", "lo"]);
    const { provider } = capturingFakeProvider([turn]);

    const writes: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("hi", "/exit"),
      write: (s: string) => writes.push(s),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    // One turn: streamed tokens then the blank-line separator — exactly the
    // pre-flow-031 behavior, with no hook-driven output injected.
    expect(writes.join("")).toBe("Hello\n\n");
  });

  test("onSystem receives a streamed provider_error line when supplied", async () => {
    const errored = errorTranscript("e1", {
      kind: "provider_unavailable",
      retryable: false,
      message: "boom",
    });
    const { provider } = capturingFakeProvider([errored]);

    const tokens: string[] = [];
    const systemText: string[] = [];
    const io: ShellIO = {
      lines: linesFrom("hi", "/exit"),
      write: (s: string) => tokens.push(s),
      onSystem: (t: string) => systemText.push(t),
    };
    const deps: ShellDeps = {
      makeProvider: () => provider,
      clock: fixedClock(),
      idSeq: fixedIdSeq(),
      initial: { provider: "fake", model: "fixture-model" },
    };

    await runShell(io, deps);

    expect(systemText.join("")).toMatch(/\[error\].*boom/);
    expect(tokens.join("")).not.toMatch(/\[error\]/);
  });
});

describe("parseShellCliFlags — default TUI agent shell", () => {
  test("bare args prefer TUI and leave agent mode unset (default agent)", () => {
    const flags = parseShellCliFlags([]);
    expect(flags.wantTui).toBe(true);
    expect(flags.modeFlag).toBeUndefined();
  });

  test("--no-tui opts out of OpenTUI", () => {
    expect(parseShellCliFlags(["--no-tui"]).wantTui).toBe(false);
  });

  test("--chat selects chat mode; --agent selects agent mode", () => {
    expect(parseShellCliFlags(["--chat"]).modeFlag).toBe(false);
    expect(parseShellCliFlags(["--agent"]).modeFlag).toBe(true);
  });

  test("--tui remains accepted and keeps wantTui true", () => {
    expect(parseShellCliFlags(["--tui"]).wantTui).toBe(true);
    expect(parseShellCliFlags(["--no-tui", "--tui"]).wantTui).toBe(true);
  });

  test("provider/model/base-url are parsed", () => {
    const flags = parseShellCliFlags([
      "--provider",
      "ollama",
      "--model",
      "llama3.1:latest",
      "--base-url",
      "http://localhost:11434",
    ]);
    expect(flags.providerArg).toBe("ollama");
    expect(flags.modelArg).toBe("llama3.1:latest");
    expect(flags.baseUrl).toBe("http://localhost:11434");
    expect(flags.wantTui).toBe(true);
  });

  test("session flags -c / -r are per-project continue/resume", () => {
    expect(parseShellCliFlags(["-c"]).continueLast).toBe(true);
    expect(parseShellCliFlags(["--continue"]).continueLast).toBe(true);
    expect(parseShellCliFlags(["-r", "abc-123"]).resumeId).toBe("abc-123");
    expect(parseShellCliFlags(["--resume", "my-title"]).resumeId).toBe("my-title");
    expect(parseShellCliFlags(["-r"]).resumePick).toBe(true);
    expect(parseShellCliFlags(["-r"]).resumeId).toBeUndefined();
  });

  test("--permission-mode <ask|trust|auto> and the shorthand flags", () => {
    expect(parseShellCliFlags(["--permission-mode", "trust"]).permissionModeFlag).toBe("trust");
    expect(parseShellCliFlags(["--ask"]).permissionModeFlag).toBe("ask");
    expect(parseShellCliFlags(["--trust"]).permissionModeFlag).toBe("trust");
    expect(parseShellCliFlags(["--auto"]).permissionModeFlag).toBe("auto");
  });

  test("--permission-mode with an unknown value fails before launch", () => {
    expect(() => parseShellCliFlags(["--permission-mode", "yolo"])).toThrow("--permission-mode must be ask, trust or auto");
  });

  test("no permission flag leaves permissionModeFlag unset", () => {
    expect(parseShellCliFlags([]).permissionModeFlag).toBeUndefined();
  });

  test("a later --ask/--trust/--auto wins over an earlier one", () => {
    expect(parseShellCliFlags(["--trust", "--auto"]).permissionModeFlag).toBe("auto");
  });
});

test("shellCommand wires web_search into the agent TUI tool set", async () => {
  let toolNames: string[] = [];
  await shellCommand(["--agent", "--provider", "fake", "--model", "fixture-model"], {
    isTty: true,
    checkVersion: async () => ({
      status: "up-to-date",
      currentVersion: "test",
      latestVersion: "test",
      source: "cache",
    }),
    launchAgent: async (opts) => {
      // SLATE-3a: `makeAgentDeps` gains a second `getSessionDir` parameter
      // (see the source-text audit below) — no live session in this
      // scenario, so a getter that always resolves to `undefined` is the
      // correct "no active session" input.
      const deps = await opts.makeAgentDeps({ provider: "fake", model: "fixture-model" }, () => undefined);
      toolNames = deps.tools.map((tool) => tool.definition.name);
      return true;
    },
  });

  expect(toolNames.sort()).toEqual([
    "apply_patch",
    "ask_user",
    // Flow 456: operator-confirmed cards. The operator answers; nothing else can.
    "external_apply",
    "flow_close",
    "flow_complete_exceptions",
    "flow_confirm",
    "flow_reopen",
    "flow_status",
    "get_cwd",
    "graph_affected",
    // AFC (flow 240): the explainable graph seed search, previously CLI-only.
    "graph_find",
    "graph_path",
    "graph_query",
    "graph_symbol",
    "health_status",
    // Flow 393: working-memory recall (read-only) and the Notes writer.
    "history_search",
    "learn_accept",
    "learn_graduate",
    "learn_promote",
    "list_dir",
    "memory_search",
    "plan_get",
    "plan_set",
    "plan_update",
    "read_file",
    "read_wiki",
    "recall_step",
    "repomap",
    "review_chunks_answer",
    "review_comments_reply",
    "review_complete",
    "review_confirm_plan",
    "review_decide_premise",
    // Flow 567: the whole review wave in one call, through spawn_subagent.
    "review_dispatch",
    "review_override_reviewers",
    "review_publish",
    "review_waive_coverage",
    "review_waive_mutation",
    "review_waive_readiness",
    // Flow 295: operator-confirmed scheduling — schedule_create always asks and shows
    // the card; schedule_list is read-only. TUI roster only.
    "schedule_create",
    "schedule_list",
    "schedule_pause",
    "schedule_remove",
    "schedule_resume",
    "schedule_run",
    "search_code",
    // The MCP consumer pair (keryx-mcp-servers P0). TWO entries however many
    // servers the operator has connected — if a qualified name like
    // `linear__create_issue` ever appears in this list, the package's whole
    // premise has been reversed.
    "search_tool",
    "shell_exec",
    "shell_job_kill",
    "shell_job_output",
    // Flow 266: the task tools proper; the two `shell_job_*` names stay for one
    // release as deprecated aliases, so a session offers both spellings.
    "shell_task_kill",
    "shell_task_output",
    "shell_task_wait",
    "skill_load",
    "skills_catalog",
    "skills_resolve_context",
    "slate_note",
    "slate_read",
    "slate_trail",
    "slate_write_seed",
    "spawn_subagent",
    "test_related",
    "use_tool",
    "web_fetch",
    "web_search",
    "wiki_ask",
    "wiki_backlinks",
    // AFC (flow 240): the AFC-W04 evidence envelope, previously reachable only
    // from its own test.
    "wiki_evidence",
    "wiki_freshness",
    // Flow 242 (forgetting) lane C / AC5.
    "wiki_resolve",
    "workspace_create",
    "workspace_list",
    "workspace_overview",
    "workspace_propose",
    "workspace_read",
    "workspace_show",
  ]);
});

test("shellCommand's makeAgentDeps threads a supplied getSessionDir through to slate_read/slate_write_seed", async () => {
  let tools: { definition: { name: string }; invoke: (input: Record<string, unknown>) => Promise<{ isError: boolean }> }[] = [];
  const sessionDir = await mkdtemp(path.join(os.tmpdir(), "keryx-shell-getsessiondir-"));
  await shellCommand(["--agent", "--provider", "fake", "--model", "fixture-model"], {
    isTty: true,
    checkVersion: async () => ({
      status: "up-to-date",
      currentVersion: "test",
      latestVersion: "test",
      source: "cache",
    }),
    launchAgent: async (opts) => {
      // Fix round (Finding 1, code review of PR #306): `opts.makeAgentDeps`'s
      // second parameter widened from `getSessionDir: () => string |
      // undefined` to `getSlateSession: () => SlateSessionRef | undefined` —
      // `shell.ts`'s own `makeAgentDeps` now derives `getSessionDir` locally
      // from this getter's `.dir` (see that file), so this test still
      // exercises the same `slate_read`/`slate_write_seed` wiring via the
      // full ref shape.
      const deps = await opts.makeAgentDeps(
        { provider: "fake", model: "fixture-model" },
        () => ({ dir: sessionDir, cwd: process.cwd(), opened: true }),
      );
      tools = deps.tools;
      return true;
    },
  });

  const slateRead = tools.find((tool) => tool.definition.name === "slate_read");
  expect(slateRead).toBeDefined();
  // sessionDir has no open slate, but IS a real, resolved session dir — this
  // must NOT be the "no active session" error path.
  const result = await slateRead?.invoke({});
  expect(result?.isError).toBe(false);
});

// --- SLATE-3a: shell.ts's getSessionDir threading (flow 161, AC5) --------
//
// `makeAgentDeps` (the TUI path's deps-builder, defined in shell.ts and
// invoked via `opts.makeAgentDeps` from tui-shell.ts) gains a SECOND
// parameter, `getSessionDir: () => string | undefined`, threaded straight
// into `buildInteractiveAgentTools({ ..., getSessionDir })` — proven above by
// invoking `opts.makeAgentDeps` end-to-end and checking `slate_read`/
// `slate_write_seed` are in the tool set.
//
// The readline agent-mode path (`runAgentRepl`, `NOT unit-tested` per its own
// doc comment — see the SLATE-5 audit above) is different: `tools:
// buildInteractiveAgentTools({...})` is built in `shellCommand`'s "if
// (agentMode)" branch BEFORE `runAgentRepl` is even called, but the
// `SlateSessionRef` this turn's `slate_read`/`slate_write_seed` must resolve
// is only known INSIDE `runAgentRepl` (`let slateSession`, reassigned as the
// REPL runs — see the SLATE-5 audit above). A static dir captured at
// tools-build time cannot work (no session exists yet), so a LAZY getter is
// required, exactly like the TUI path — but the getter must read a value
// `runAgentRepl` writes into AFTER the getter has already been created and
// handed to `buildInteractiveAgentTools`.
//
// Chosen shape (T8, for T9 to build exactly this): a shared mutable box,
//   const slateSessionBox: { current: SlateSessionRef | undefined } = { current: undefined };
// declared in `shellCommand`'s agent-mode branch BEFORE the readline
// `buildInteractiveAgentTools({ ..., getSessionDir: () =>
// slateSessionBox.current?.dir })` call, and threaded into `runAgentRepl(...)`
// as a new argument. Inside `runAgentRepl`, every existing `slateSession =
// ...` assignment additionally syncs the box (`slateSessionBox.current =
// slateSession;`) immediately after — `runAgentRepl`'s own local `let
// slateSession` variable and its 3-close-trigger wiring (audited above) stay
// completely unchanged; the box is a pure side-channel, not a replacement.
// `closeSlateSession` mutates `.opened` on the SAME object `slateSession`
// already points to, so the box reflects that in-place mutation automatically
// with no extra sync line needed — `.dir` (all `getSessionDir` ever reads)
// never changes via close.
//
// This is a source-text audit, following the exact precedent set by the
// SLATE-5 describe block above: `runAgentRepl` has no injection seam and is
// not driven end-to-end here, so the wiring is proven by asserting the
// required literals exist, in the required order, in the real source file —
// not yet true until T9 lands this shape.
// SLATE-3a, remaining rows (flow 277 P2b): the box-threading and
// subagent-budget-reset rows genuinely INSIDE `runAgentRepl` are converted —
// see `shell-agent-repl.test.ts`'s "SLATE-3a — the readline turn loop resets
// the subagent budget at the start of every turn" describe (two real turns,
// a spy counting resets before each `.stream()` call, distinguishing "once
// ever" from "every turn"). The box-SYNC row ("every slateSession
// reassignment... syncs the box") still needs a real, `enabled: true`
// session to observe `slateSessionBox.current` change across a `/new` —
// left here, unconverted, pending that seam (see the SLATE-5 note below,
// same blocker).
//
// The four rows below are NOT about `runAgentRepl` at all: they pin
// `shellCommand`'s agent-mode branch — the CLI setup code that declares
// `slateSessionBox`, builds `buildInteractiveAgentTools`, and calls
// `runAgentRepl(sharedLines, …)` — which runs BEFORE `runAgentRepl` is ever
// invoked (shell.ts:3705-3861-ish, per the source-text-audit-inventory's own
// scope note). `repl()`/`runningRepl()` call `runAgentRepl` directly, so
// they cannot exercise this code at all; reaching it needs `shellCommand`'s
// own injection points (`ShellCommandRuntime`), not `runAgentRepl`'s. Left
// as source-text audits, out of this dispatch's reach.
describe("SLATE-3a — shellCommand's agent-mode branch (source-text audit; NOT runAgentRepl — out of reach via repl())", () => {
  const shellSource = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");
  const agentModeBranchStart = shellSource.indexOf("if (agentMode) {");
  // The branch, ended at its own `} else {` rather than at a fixed character
  // count. The window used to be a flat 3600 characters, and adding anything
  // to the branch silently pushed the last literal out of range — the audit
  // then failed with `-1`, which reads as "the wiring is gone" when the
  // wiring was fine and only the ruler was short. Derived from the source, it
  // grows with the branch; `else` is unambiguous because this file has one
  // `if (agentMode) {`.
  const agentModeBranchEnd = shellSource.indexOf("\n    } else {", agentModeBranchStart);
  const agentModeBranch = shellSource.slice(
    agentModeBranchStart,
    agentModeBranchEnd === -1 ? agentModeBranchStart + 3600 : agentModeBranchEnd,
  );

  test("a shared slateSessionBox is declared before the readline buildInteractiveAgentTools call", () => {
    const boxIndex = agentModeBranch.indexOf(
      "const slateSessionBox: { current: SlateSessionRef | undefined } = { current: undefined };",
    );
    const toolsCallIndex = agentModeBranch.indexOf("tools: buildInteractiveAgentTools({");
    expect(boxIndex).toBeGreaterThanOrEqual(0);
    expect(toolsCallIndex).toBeGreaterThan(boxIndex);
  });

  test("the readline buildInteractiveAgentTools call passes a getSessionDir reading the box", () => {
    const toolsCallIndex = agentModeBranch.indexOf("tools: buildInteractiveAgentTools({");
    const toolsCallBlock = agentModeBranch.slice(toolsCallIndex, toolsCallIndex + 400);
    expect(toolsCallBlock).toContain("getSessionDir: () => slateSessionBox.current?.dir");
  });

  test("the box is threaded into the runAgentRepl(...) call", () => {
    // Flow 481 T7: the REPL reads `replLines` (the shared iterator plus the positional prompt).
    const replCallIndex = shellSource.indexOf("await runAgentRepl(replLines,");
    expect(replCallIndex).toBeGreaterThanOrEqual(0);
    const replCallBlock = shellSource.slice(replCallIndex, replCallIndex + 400);
    expect(replCallBlock).toContain("slateSessionBox");
  });

  // Review finding (code review of PR #313): the readline agent REPL built
  // its own `createSpawnSubagentTool`/`agentDeps` without `onLedgerReady`/
  // `resetSubagentBudget` at all, so the per-turn child-budget reset only
  // ever applied to the TUI's `makeAgentDeps` — a `keryx shell --no-tui`
  // session kept the old whole-session-lifetime ledger bug this same PR's
  // own doc comment says it fixes.
  test("the readline createSpawnSubagentTool call wires onLedgerReady into agentDeps.resetSubagentBudget", () => {
    const readyIdx = agentModeBranch.indexOf("onLedgerReady:");
    expect(readyIdx).toBeGreaterThanOrEqual(0);
    const captureIdx = agentModeBranch.indexOf("resetSubagentBudget = controls.resetBudget;");
    expect(captureIdx).toBeGreaterThan(readyIdx);
    const depsIdx = agentModeBranch.indexOf(
      "...(resetSubagentBudget !== undefined ? { resetSubagentBudget } : {}),",
    );
    expect(depsIdx).toBeGreaterThan(captureIdx);
  });
});

// --- /goal and /plan wiring: converted to behavioural tests (flow 277) ---
//
// SLATE-15's `/goal` block and flow 265's `/plan` block both used to live
// here as source-text audits, each explaining that `runAgentRepl` "has no
// injection seam" and so could only be checked by reading this file's text.
// It has one now — it is exported, and takes its writer through `rich.write`
// — so both are driven through the real REPL in
// `src/commands/shell-agent-repl.test.ts`, which reads the toggle state back
// across lines and distinguishes two arguments by their two different
// refusals. Neither of those is expressible as a substring.
// --- flow 109 / AC10: readline `/expand` parity with the TUI transcript -----

describe("expandedToolOutput (readline /expand, AC10)", () => {
  /** ANSI introducer, spelled out so the literal control byte never lands in source. */
  const ESC = String.fromCharCode(27);
  function forceColor(): void {
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = "1";
  }
  function noColor(): void {
    delete process.env.FORCE_COLOR;
    process.env.NO_COLOR = "1";
  }

  test("nothing to expand: undefined for missing, empty and whitespace-only output", () => {
    expect(expandedToolOutput("read_file", undefined)).toBeUndefined();
    expect(expandedToolOutput("read_file", "")).toBeUndefined();
    expect(expandedToolOutput("read_file", "   \n\t\n ")).toBeUndefined();
  });

  test("header is the SHARED blockLabel, so readline and the TUI cannot drift", () => {
    noColor();
    const out = expandedToolOutput("read_file", "a\nb\nc") ?? "";
    // Byte-identical to what an expanded TUI block header renders.
    expect(out).toContain(blockLabel({ kind: "read_file", lineCount: 3, collapsed: false }));
    expect(out).toContain("▾ read_file (3 lines)");
    // Singular/plural comes from the shared helper too.
    expect(expandedToolOutput("read_file", "only one") ?? "").toContain("▾ read_file (1 line)");
    // An unnamed tool still labels as `tool`, as before.
    expect(expandedToolOutput(undefined, "x") ?? "").toContain("▾ tool (1 line)");
  });

  test("body is indented under the gutter and keeps its content", () => {
    noColor();
    const out = expandedToolOutput("list_dir", "alpha\nbeta") ?? "";
    expect(out.startsWith("\n")).toBe(true); // leading blank line, as before
    expect(out.endsWith("\n")).toBe(true);
    expect(out).toContain("  alpha\n");
    expect(out).toContain("  beta\n");
  });

  test("truncates past the cap and says how many lines were dropped (unchanged behavior)", () => {
    noColor();
    const many = Array.from({ length: EXPAND_MAX_LINES + 25 }, (_, i) => `line ${i}`).join("\n");
    const out = expandedToolOutput("shell_exec", many) ?? "";
    expect(out).toContain(`line ${EXPAND_MAX_LINES - 1}`);
    expect(out).not.toContain(`line ${EXPAND_MAX_LINES}\n`);
    expect(out).toContain("… (25 more lines truncated)");
    // The count in the header is the FULL line count, not the shown one.
    expect(out).toContain(`▾ shell_exec (${EXPAND_MAX_LINES + 25} lines)`);
  });

  test("trailing newlines are trimmed before counting, so the label is not inflated", () => {
    noColor();
    expect(expandedToolOutput("read_file", "a\nb\n\n\n") ?? "").toContain("▾ read_file (2 lines)");
  });

  test("a unified diff is colorized through the SHARED renderDiff, not flatly dimmed", () => {
    forceColor();
    const out = expandedToolOutput("apply_patch", "@@ -1,2 +1,2 @@\n-gone\n+here\n stays") ?? "";
    // Green add, red delete, cyan hunk — the same helper `renderDiff` gives the TUI.
    expect(out).toContain(`${ESC}[32m+here`);
    expect(out).toContain(`${ESC}[31m-gone`);
    expect(out).toContain(`${ESC}[36m@@ -1,2 +1,2 @@`);
  });

  test("non-diff output stays dim, and a `- ` bullet list is never mistaken for a diff", () => {
    forceColor();
    const bullets = expandedToolOutput("read_file", "- first bullet\n- second bullet") ?? "";
    expect(bullets).not.toContain(`${ESC}[31m`); // no red: not a deletion
    expect(bullets).toContain(`${ESC}[2m`); // dim body, as before
    expect(bullets).toContain("- first bullet");
  });

  test("NO_COLOR emits no escape codes at all", () => {
    noColor();
    const out = expandedToolOutput("apply_patch", "@@ -1,2 +1,2 @@\n-gone\n+here") ?? "";
    expect(out).not.toContain(ESC);
    expect(out).toContain("@@ -1,2 +1,2 @@");
  });
});

// --- SLATE-5 close-trigger wiring audit (Phase 2, review finding) ---
//
// `runAgentRepl` (the interactive agent-mode REPL loop, above `runShell` in
// this file) is explicitly "NOT unit-tested" per its own doc comment,
// predating this Flow: it drives real `process.stdout`, a real
// TTY-conditioned spinner, and reads on-disk shell-permission config via
// `loadShellPermissions()` with no injection seam — refactoring that is out
// of this Flow's scope. The slate open/close/archive LOGIC this wiring calls
// into is NOT new here and is already fully regression-tested directly:
// `runAgentRepl` calls the SAME `runAgentTurn` that `agent.test.ts`'s
// "SLATE-5: ..." tests already drive (shell.ts is a thin caller, not a
// second implementation), and `slate-lifecycle.test.ts` covers
// `closeSlateSession`/`ensureSlateOpened` directly. What IS new and
// genuinely untested is shell.ts's OWN wiring — which exact points call
// `closeSlateSession` and where a fresh `SlateSessionRef` is (re)created —
// so this is a source-text audit proving every required call site exists,
// following the precedent already established by `harness.test.ts`'s
// "AC4 — src/cli.ts registers the harness command (source-text audit)" for
// wiring this codebase already treats as impractical to drive through a
// real, side-effecting REPL loop end-to-end.
// Flow 277 P2b: NOT converted — left as a source-text audit, genuinely
// blocked on a seam, not merely inconvenient. Every row here is inside
// `runAgentRepl` (reachable via `repl()`/`runningRepl()` in
// `shell-agent-repl.test.ts` in principle), but proving any of them needs a
// slate that was ACTUALLY opened first (`ensureSlateOpened`, only reached
// from a real action-intent turn), and `closeSlateSession`/
// `mintTimestampAttemptId` are imported directly from
// `../session/slate-lifecycle` with no injection point — there is no way to
// spy on "was this called" without either (a) a new optional parameter on
// `runAgentRepl` (a real seam, not attempted here: it touches the exit paths
// this dispatch was told to leave production-behaviour-identical, and combining
// it correctly with the real session/lease plumbing established for the
// bus tests above was judged too large an addition for this pass), or (b)
// `bun:test`'s `mock.module` on `../session/slate-lifecycle` — rejected
// because `shell.ts` is already imported (and its bindings resolved) at this
// test file's top level before any test body runs, making a module-registry
// swap's effect on an ALREADY-bound import uncertain, and a mistake here
// risks corrupting every other test in this file, not just these ones.
// The `slateSessionBox` external seam (used for the box-threading rows left
// in the SLATE-3a describe above) narrows the gap but does not close it: the
// box mirrors `slateSession`, but `.opened` only flips meaningfully once a
// real slate-open cycle has run, which these six rows are about either way.
describe("SLATE-5 — shell.ts runAgentRepl close-trigger wiring (source-text audit)", () => {
  const shellSource = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");
  const bodyStart = shellSource.indexOf("async function runAgentRepl(");
  const replBody = shellSource.slice(bodyStart);
  const closeCall = "await closeSlateSession(slateSession, mintTimestampAttemptId);";

  test("imports the slate-lifecycle close primitives", () => {
    expect(shellSource).toContain(
      'import { closeSlateSession, mintTimestampAttemptId, type SlateSessionRef } from "../session/slate-lifecycle";',
    );
  });

  test("exit uses one preservation barrier; switching retains its separate slate close", () => {
    const barrierStart = replBody.indexOf("const finalizeShell = createShellFinalizer({");
    const barrierEnd = replBody.indexOf("cleanup: async (signal) =>", barrierStart);
    expect(barrierEnd).toBeGreaterThan(barrierStart);
    const barrier = replBody.slice(barrierStart, barrierEnd);
    expect(barrierStart).toBeGreaterThanOrEqual(0);
    expect(barrier).toContain("preserve: async () => {");
    expect(barrier.split(closeCall).length - 1).toBe(1);
    expect(barrier).not.toContain("await replayPreservationOutbox(");
    const optionalCleanup = replBody.slice(barrierEnd, replBody.indexOf("release: () =>", barrierEnd));
    expect(optionalCleanup).toContain("await replayPreservationOutbox(");
    expect(optionalCleanup).toContain("await deps.sweepBackgroundJobs?.();");
    expect(replBody.split(closeCall).length - 1).toBe(2);
    expect(replBody).toContain("sessionOpts.finalizerBox.current = finalizeForSignal");
  });

  test("EOF (end of input) is one of the close-trigger points", () => {
    const eofBlock = replBody.slice(replBody.indexOf("if (line === undefined) {"), replBody.indexOf("return; // end of input") + 1);
    expect(eofBlock).toContain("await finalizeShell();");
  });

  test("/exit and /quit is one of the close-trigger points", () => {
    const exitBlock = replBody.slice(
      replBody.indexOf('command === "/exit" || command === "/quit"'),
      replBody.indexOf('command === "/exit" || command === "/quit"') + 300,
    );
    expect(exitBlock).toContain("await finalizeShell();");
  });

  test("/new (and /clear) closes the OLD slate before a fresh SlateSessionRef is created for the new session dir", () => {
    const newBlockStart = replBody.indexOf('command === "/new" || command === "/clear"');
    // Widened for flow 354's L-14 fix (the `lastToolOutput`/`lastToolName`
    // reset lands between the close call and this reassignment).
    const newBlock = replBody.slice(newBlockStart, newBlockStart + 1300);
    const closeIndex = newBlock.indexOf(closeCall);
    // The fresh ref is made where `/new` and `/sessions` both adopt the opened session, which `/new` calls
    // after the close.
    const adoptIndex = newBlock.indexOf("await adoptSwitchedSession(opened,");
    expect(closeIndex).toBeGreaterThanOrEqual(0);
    expect(adoptIndex).toBeGreaterThan(closeIndex);
    const adoptStart = replBody.indexOf("const adoptSwitchedSession = async (");
    const adoptBody = replBody.slice(adoptStart, replBody.indexOf("const releaseLease = ", adoptStart));
    expect(adoptStart).toBeGreaterThanOrEqual(0);
    expect(adoptBody).toContain("slateSession = { dir: live.dir, cwd: sessionCwd, opened: false };");
  });

  test("the initial SlateSessionRef is constructed from the opened session (undefined when sessions are off)", () => {
    expect(replBody).toContain(
      "slateSession = live !== undefined ? { dir: live.dir, cwd: sessionCwd, opened: false } : undefined;",
    );
  });

  test("the slate session ref is actually threaded into runAgentTurn for each turn", () => {
    // Flow 275 T8: the operator turn runs through the extracted
    // `runOperatorLine` helper now (parameter renamed `line` → `operatorLine`
    // so it reads the same whether called directly or drained from the held
    // queue) — the slate-session threading itself is unchanged.
    expect(replBody).toContain("const flight = runAgentTurn(agentIo, deps, history, operatorLine, {");
    expect(replBody).toContain("...(slateSession !== undefined ? { slateSession, pruneArchive: true } : {}),");
    expect(replBody).toContain("AbortSignal.any([abort.signal, activeTurnAbort.signal");
    expect(replBody).toContain("activeAgentFlight = flight;");
    expect(replBody).toContain("await flight;");
  });
});

// --- flow 163 AC8: the REPL (keryx shell) never triggers the Track B
// wrap-up composer this way — the trigger call site exists ONLY in the
// one-shot `keryx harness run` path (see harness.test.ts's own "flow 163
// AC8" source-text audit for the positive half of this proof). A long-lived
// REPL process serves many turns; `closeSlateOnFlowDone` (already shipped)
// is its own, unrelated slate-close mechanism — it must never additionally
// fire a machine wrap-up. Source-text audit, following the exact precedent
// this file already sets for its own SLATE-3a/SLATE-15 wiring proofs above
// (`readFileSync` the real source, assert on literals — `runAgentRepl` has
// no injection seam to drive this through end-to-end).
// Flow 277 P2b: left as-is, deliberately. This is a whole-file, unbounded
// absence check (no window at all) — the inventory's own read on it stands:
// "about as close to behavioural as a text audit gets", since a negative
// "never contains X anywhere" check has no fragile boundary to break, and a
// converted version would need a spy on the wrap-up composer's entry point
// wired through several unrelated layers for very little extra assurance.
// Structural, not a seam gap.
describe("flow 163 AC8 — shell.ts's REPL never triggers the wrap-up composer (source-text audit)", () => {
  const shellSourceAc8 = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");

  test("shell.ts never imports or calls the Track B wrap-up composer", () => {
    expect(shellSourceAc8).not.toContain("runWrapUp");
    expect(shellSourceAc8).not.toMatch(/machine-wrap-up/);
  });
});

// --- flow 173 AC7 (re-scoped): shell.ts session-scoped JobRegistry +
// exit-sweep wiring (source-text audit) --------------------------------
//
// T2/T3 (already GREEN, see journal.md) built `JobRegistry`/`createJobRegistry`
// and wired `shell_job_output`/`shell_job_kill` into `buildInteractiveAgentTools`
// — but `buildInteractiveAgentTools`'s `jobRegistry?` input is OPTIONAL and
// BOTH real call sites in this file (the readline `tools: buildInteractiveAgentTools({...})`
// at the tail of the `if (agentMode) {` branch, and the TUI `makeAgentDeps`
// closure's own call — audited separately below) omit it today, so each call
// falls back to `buildInteractiveAgentTools`'s own internal
// `input.jobRegistry ?? createJobRegistry({cwd})` — a registry with no
// external reference anyone can later call `.sweepAll()` on.
//
// For the READLINE surface specifically: `buildInteractiveAgentTools` is
// called exactly ONCE per session (inside `shellCommand`'s `if (agentMode)`
// branch, BEFORE `runAgentRepl` is invoked — NOT inside `runAgentRepl`, and
// NOT rebuilt per turn; confirmed by reading the real file, correcting an
// earlier assumption that `runAgentRepl` itself rebuilds the tool list).
// Turn-to-turn persistence of a started background job is therefore already
// structurally fine for readline once ANY registry is threaded through — the
// real, confirmed gap is that (a) nothing HOLDS a reference to that registry
// outside the tools closure so (b) nothing can sweep it on real session exit.
//
// `runAgentRepl` is explicitly "NOT unit-tested" (own doc comment) and has no
// injection seam — same precedent as the SLATE-3a/SLATE-5/SLATE-15 audits
// above (`readFileSync` the real source, assert on literals). This block
// follows that exact convention.
//
// PINNED SHAPE (task-implementer builds exactly this):
//   1. `import { createJobRegistry } from "../harness/tool/builtin/background-job-registry";`
//      added to this file's imports.
//   2. `const jobRegistry = createJobRegistry({ cwd: agentCwd, childEnv: sessionCatalogueEnv });` declared in
//      the `if (agentMode) {` branch, alongside `slateSessionBox` (same
//      session-scoped-closure idiom, same declaration neighborhood) —
//      BEFORE the readline `tools: buildInteractiveAgentTools({...})` call.
//   3. That call gains a `jobRegistry,` field.
//   4. `agentDeps` (the `AgentDeps` object built in the same branch) gains
//      `sweepBackgroundJobs: () => jobRegistry.sweepAll(),` — a NEW optional
//      `AgentDeps` field (see `agent.ts`'s own audit below), mirroring the
//      existing `resetSubagentBudget` optional-hook precedent exactly.
//   5. `runAgentRepl`'s two REAL session-exit `return;` points — EOF
//      (`if (line === undefined) {`) and `/exit`/`/quit` — each call
//      `await deps.sweepBackgroundJobs?.();` immediately before `return;`
//      (mirroring how both already call `await closeSlateSession(...)`
//      there — see the SLATE-5 audit above). The THIRD close-trigger point,
//      `/new`/`/clear`, must NOT gain this call — a background job survives
//      `/new`/`/clear` by design (AC9); only real process/session exit
//      sweeps it.
// Flow 277 P2b: the "runAgentRepl sweeps... exactly the two real session-exit
// points" row is converted — see `shell-agent-repl.test.ts`'s "flow 173 AC7
// — runAgentRepl sweeps background jobs on real session exit, not
// /new|/clear" describe (EOF, `/exit`, and a `/new`-then-`/exit` boundary,
// each counting real calls to a `deps.sweepBackgroundJobs` spy). The three
// rows kept below are `shellCommand`'s CLI setup code (declaring the
// registry, threading it into `buildInteractiveAgentTools`, building the
// `sweepBackgroundJobs` field) — all BEFORE `runAgentRepl` is ever called,
// same as SLATE-3a's equivalent rows above, and equally out of `repl()`'s
// reach.
describe("flow 173 AC7 — shellCommand's readline jobRegistry session-scope wiring (source-text audit; NOT runAgentRepl — out of reach via repl())", () => {
  const shellSourceAc7 = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");
  const agentModeBranchStartAc7 = shellSourceAc7.indexOf("if (agentMode) {");
  // Bound the audit by the next semantic declaration instead of a byte count:
  // comments and new provider wiring may grow `agentDepsBase`, but every field
  // asserted below must still appear before the final `AgentDeps` composition.
  const agentModeBranchEndAc7 = shellSourceAc7.indexOf("const agentDeps: AgentDeps = {", agentModeBranchStartAc7);
  const agentModeBranchAc7 = shellSourceAc7.slice(agentModeBranchStartAc7, agentModeBranchEndAc7);

  test("imports createJobRegistry from the background-job-registry module", () => {
    expect(shellSourceAc7).toContain(
      'import { createJobRegistry } from "../harness/tool/builtin/background-job-registry";',
    );
  });

  test("a session-scoped jobRegistry is declared in the readline agent-mode branch before buildInteractiveAgentTools is called", () => {
    expect(agentModeBranchEndAc7).toBeGreaterThan(agentModeBranchStartAc7);
    const jobRegistryIndex = agentModeBranchAc7.indexOf("const jobRegistry = createJobRegistry({ cwd: agentCwd, childEnv: sessionCatalogueEnv });");
    const toolsCallIndex = agentModeBranchAc7.indexOf("tools: buildInteractiveAgentTools({");
    expect(jobRegistryIndex).toBeGreaterThanOrEqual(0);
    expect(toolsCallIndex).toBeGreaterThan(jobRegistryIndex);
  });

  test("the readline buildInteractiveAgentTools call threads that jobRegistry through", () => {
    const toolsCallIndex = agentModeBranchAc7.indexOf("tools: buildInteractiveAgentTools({");
    const toolsCallBlock = agentModeBranchAc7.slice(toolsCallIndex, toolsCallIndex + 400);
    expect(toolsCallBlock).toContain("jobRegistry,");
  });

  test("agentDeps exposes a sweepBackgroundJobs hook bound to the SAME jobRegistry instance", () => {
    const sweepFieldIndex = agentModeBranchAc7.indexOf("sweepBackgroundJobs: () => jobRegistry.sweepAll(),");
    expect(sweepFieldIndex).toBeGreaterThanOrEqual(0);
  });
});

// --- flow 173 AC7: shell.ts TUI-branch jobRegistry session-scope (source-text
// audit) -----------------------------------------------------------------
//
// The TUI surface is the one with the REAL multi-rebuild bug: `makeAgentDeps`
// (declared once inside `shellCommand`'s `if (surface !== "readline")`
// branch) is INVOKED multiple times per session by `tui-shell.ts`
// (`opts.makeAgentDeps(...)` — initial launch, `/model`/`/connect` switch,
// and a read-only side-worker deps rebuild; confirmed by reading
// `tui-shell.ts` directly, see that file's own SLATE-3a audit for the exact
// three call sites). Each invocation calls `buildInteractiveAgentTools`
// fresh; without a jobRegistry created OUTSIDE `makeAgentDeps` and reused on
// every call, each rebuild gets its own throwaway internal-fallback
// registry, so a job started before a `/model` switch becomes unreachable to
// `shell_job_output`/`shell_job_kill` afterward.
//
// PINNED SHAPE (task-implementer builds exactly this):
//   1. `const jobRegistry = createJobRegistry({ cwd });` declared ONCE in the
//      `if (surface !== "readline") {` branch, alongside
//      `searchProviderController` — BEFORE `const makeAgentDeps = async (`.
//   2. The `tools: buildInteractiveAgentTools({...})` call INSIDE
//      `makeAgentDeps`'s body gains a `jobRegistry,` field, reading the
//      OUTER closed-over `jobRegistry`, not a fresh one per call.
//   3. `makeAgentDeps`'s returned `AgentDeps` gains
//      `sweepBackgroundJobs: () => jobRegistry.sweepAll(),`.
// Flow 277 P2b: left as-is. Entirely about `shellCommand`'s TUI branch
// (`if (surface !== "readline")`) and `makeAgentDeps` — never about
// `runAgentRepl`, and not reachable through it. The inventory's own "still
// needed" list names the real blocker: an injection point for
// `launchTuiAgentShell` (a ~4,700-line closure with nothing inside it
// reachable from a test today) — a flow of its own, not a step in this one.
describe("flow 173 AC7 — shell.ts TUI makeAgentDeps jobRegistry session-scope (source-text audit)", () => {
  const shellSourceAc7Tui = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");
  const tuiBranchStart = shellSourceAc7Tui.indexOf('if (surface !== "readline") {');
  const makeAgentDepsStart = shellSourceAc7Tui.indexOf("const makeAgentDeps = async (", tuiBranchStart);
  const tuiPreamble = shellSourceAc7Tui.slice(tuiBranchStart, makeAgentDepsStart);
  const makeAgentDepsBody = shellSourceAc7Tui.slice(
    makeAgentDepsStart,
    shellSourceAc7Tui.indexOf("const redetect = (): Promise<DetectedProvider[]> =>"),
  );

  test("a session-scoped jobRegistry is declared OUTSIDE makeAgentDeps, before its declaration", () => {
    // AC8 follow-up wired `onEvent: emitBackgroundJob` onto this same call —
    // the invariant this test guards (declared once, outside makeAgentDeps)
    // is unaffected, so the assertion targets the stable prefix rather than
    // the exact full call.
    expect(tuiPreamble).toContain("const jobRegistry = createJobRegistry({ cwd, onEvent: emitBackgroundJob, childEnv: sessionCatalogueEnv });");
  });

  test("the TUI buildInteractiveAgentTools call (inside makeAgentDeps) threads the outer jobRegistry through", () => {
    const toolsCallIndex = makeAgentDepsBody.indexOf("tools: buildInteractiveAgentTools({");
    expect(toolsCallIndex).toBeGreaterThanOrEqual(0);
    const toolsCallBlock = makeAgentDepsBody.slice(toolsCallIndex, toolsCallIndex + 400);
    expect(toolsCallBlock).toContain("jobRegistry,");
  });

  test("makeAgentDeps returns a sweepBackgroundJobs hook bound to the SAME jobRegistry instance", () => {
    expect(makeAgentDepsBody).toContain("sweepBackgroundJobs: () => jobRegistry.sweepAll(),");
  });
});

// --- flow 173 AC7: agent.ts's AgentDeps gains the sweepBackgroundJobs hook
// (source-text audit) — the type contract both wiring audits above assign
// into. Mirrors the existing (untested-by-name, but structurally identical)
// `resetSubagentBudget?: () => void;` optional-hook field.
// Flow 277 P2b: left as-is — structural. A TypeScript field declaration has
// no runtime existence to drive a test through; the type checker already
// enforces this contract at every call site (`shell-agent-repl.test.ts`'s
// sweep tests above pass a `sweepBackgroundJobs` override that would not
// typecheck if this field disappeared or changed shape).
describe("flow 173 AC7 — agent.ts AgentDeps.sweepBackgroundJobs field (source-text audit)", () => {
  const agentSource = readFileSync(path.join(import.meta.dir, "agent.ts"), "utf8");

  test("AgentDeps declares an optional sweepBackgroundJobs hook", () => {
    expect(agentSource).toContain("sweepBackgroundJobs?: () => Promise<void>;");
  });
});

// --- AC7 (flow 352 audit) — the SIGINT/SIGTERM handler sweeps tracked
// background jobs too, as EOF and `/exit` do, after the bus and lease are gone
// and before the process exits.
describe("AC7 (flow 352 audit) — makeSignalShutdown", () => {
  test("leaves the bus, releases the lease, sweeps jobs, closes MCP and readline, then exits", async () => {
    const order: string[] = [];
    let exited: (code: number) => void = () => {};
    const exitedWith = new Promise<number>((resolve) => { exited = resolve; });
    const lease = { id: "lease" } as unknown as SessionLeaseHandle;
    const parts: SignalShutdownParts = {
      busBox: { current: { leave: () => order.push("bus") } as unknown as BusClient },
      leaseBox: { current: lease },
      jobRegistryBox: { current: { sweepAll: async () => { order.push("sweep"); } } },
      closeMcp: async () => { order.push("mcp"); },
      closeReadline: () => { order.push("readline"); },
      releaseLease: (l) => { order.push(l === lease ? "lease" : "lease:wrong"); },
      exit: (code) => { order.push("exit"); exited(code); },
    };
    makeSignalShutdown(parts, 130)();
    expect(await exitedWith).toBe(130);
    expect(order).toEqual(["bus", "lease", "sweep", "mcp", "readline", "exit"]);
    expect(parts.busBox.current).toBeUndefined();
    expect(parts.leaseBox.current).toBeUndefined();
  });

  test("a failing sweep still closes and exits", async () => {
    const order: string[] = [];
    let exited: (code: number) => void = () => {};
    const exitedWith = new Promise<number>((resolve) => { exited = resolve; });
    makeSignalShutdown({
      busBox: { current: undefined },
      leaseBox: { current: undefined },
      jobRegistryBox: { current: { sweepAll: async () => { throw new Error("boom"); } } },
      closeMcp: () => undefined,
      closeReadline: () => { order.push("readline"); },
      releaseLease: () => {},
      exit: (code) => { order.push("exit"); exited(code); },
    }, 143)();
    expect(await exitedWith).toBe(143);
    expect(order).toEqual(["readline", "exit"]);
  });
});

describe("--allow-tools and --retry-limit", () => {
  test("parses the names like --deny-tools does, and refuses an empty list", () => {
    expect(parseShellCliFlags(["--allow-tools", "read_file, list_dir", "--allow-tools", "search_code"]).allowTools).toEqual(["read_file", "list_dir", "search_code"]);
    expect(parseShellCliFlags([]).allowTools).toBeUndefined();
    expect(() => parseShellCliFlags(["--allow-tools", ","])).toThrow(/at least one tool name/);
  });

  test("the retry limit is a whole number of seconds", () => {
    expect(parseShellCliFlags(["--retry-limit", "60"]).retryLimitSeconds).toBe(60);
    expect(parseShellCliFlags(["--retry-limit", "0"]).retryLimitSeconds).toBe(0);
    expect(() => parseShellCliFlags(["--retry-limit", "1.5"])).toThrow(/whole number of seconds/);
  });
});

describe("--deny-tools", () => {
  test("parses a comma-separated list", () => {
    expect(parseShellCliFlags(["--deny-tools", "web_search,web_fetch"]).denyTools).toEqual([
      "web_search",
      "web_fetch",
    ]);
  });

  test("trims whitespace and drops empty entries", () => {
    expect(parseShellCliFlags(["--deny-tools", " web_search , ,web_fetch "]).denyTools).toEqual([
      "web_search",
      "web_fetch",
    ]);
  });

  test("repeated use ACCUMULATES rather than replacing", () => {
    // Silently dropping the first would be the worse surprise for a flag whose
    // whole job is removing a capability.
    expect(parseShellCliFlags(["--deny-tools", "web_search", "--deny-tools", "web_fetch"]).denyTools).toEqual([
      "web_search",
      "web_fetch",
    ]);
  });

  test("absent means no denial, not an empty denial", () => {
    expect(parseShellCliFlags([]).denyTools).toBeUndefined();
  });

  test("refuses a value that names nothing", () => {
    expect(() => parseShellCliFlags(["--deny-tools", ","])).toThrow(/at least one tool name/);
  });

  test("refuses a missing value rather than swallowing the next flag", () => {
    expect(() => parseShellCliFlags(["--deny-tools", "--no-tui"])).toThrow(/Missing value/);
  });

  test("composes with the other flags", () => {
    const flags = parseShellCliFlags(["--provider", "grok", "--no-tui", "--deny-tools", "web_search", "--auto"]);
    expect(flags.providerArg).toBe("grok");
    expect(flags.wantTui).toBe(false);
    expect(flags.permissionModeFlag).toBe("auto");
    expect(flags.denyTools).toEqual(["web_search"]);
  });
});

// --- flow 265 AC7/AC8, flow 275 T8/F3 — converted to behavioural tests
// (flow 277 P2b) -----------------------------------------------------------
//
// Five describes used to live here, all under the same "no injection seam"
// banner: flow 265's completion wake, flow 275 T8's held-turn wiring, F3's
// completion-wake held gate, T8's busLeases join-success rebuild, and T8's
// no-always-allow-under-publishLease. `runAgentRepl` has had that seam since
// flow 277 (it is exported, and `deps.busLeases`/`deps.jobRegistry` were
// already plain injectable `AgentDeps` fields even before that) — what these
// needed on top was a REAL joined `BusClient` for `isHeld()`, since that
// reads `bus?.leaseView().held()` and `bus` only ever comes from a genuine
// `joinBus()` call with no injection point of its own. `runningRepl` in
// `shell-agent-repl.test.ts` drives the real `runAgentRepl` over a
// push-based queue instead of `repl()`'s fixed array (so the test can act —
// create/refresh/release a real pause lease — WHILE the REPL is mid-session)
// and reads the joined client back through `sessionOpts.busBox`, a seam
// production already has for the CLI's own `/bus` handling.
//
// Where each one landed:
//   - flow 265 AC7/AC8 (completion wake, origin marking, the auto-wake cap
//     and its reset): "flow 265 AC7/AC8 — readline wakes on a task
//     completion" — no bus needed here (`KERYX_BUS=off`); `deps.jobRegistry`
//     alone is the completion source, fired directly, no real background
//     process required. Building this test surfaced a genuine footgun in
//     the FAKE, not production: a `drainUndelivered()` that keeps returning
//     the same completion (instead of `[]` after the first drain, like the
//     real registry) fed a self-sustaining loop of task-notification
//     rounds — documented on `fakeJobRegistry` as a reason its contract
//     matters, not just its call shape.
//   - flow 275 T8 held-turn wiring (queue while held, drain via the same
//     `runOperatorLine` path on release): NOT re-driven here — it is
//     already proven, more rigorously (real cross-process shells, a real
//     pause lease, `SIGKILL`/override/resume edge cases this file never
//     covered), by `shell-pause.process.test.ts`'s "readline pause leases
//     across processes" describe. That test predates this dispatch; the
//     source-text duplicate here added nothing beyond it and inherited the
//     file's broken wide-`replBody` window besides, so it was deleted
//     outright rather than re-implemented.
//   - flow 275 F3 (completion held gate, budget not spent while held): "flow
//     275 T8/F3 — held-turn wiring, the completion-wake held gate, and
//     busLeases" — "F3 — a task-completion wake is gated by isHeld() BEFORE
//     the auto-wake cap" plus its release boundary.
//   - flow 275 T8 busLeases (the adapter, and the join-success rebuild): the
//     SAME describe — "busLeasesFromClient adapts..." (the adapter needs no
//     REPL, just a fake `BusClient`) and "a real bus join threads busLeases
//     onto deps..." (a REAL `git-publish` lease from a fabricated peer,
//     changing what a live approval prompt shows) plus its no-lease
//     boundary.
//   - flow 275 T8 no-always-allow-under-publishLease: "flow 275 T8 — no
//     always-allow offer under a publishLease" — no bus needed (`deps.
//     busLeases` set directly); needed `rememberExactShellGrant`'s new
//     `dir` parameter (this dispatch), threaded from `runAgentRepl`'s
//     `configDir` — undefined in production today, so a real operator sees
//     no behaviour change, while the test reads the actual permission file
//     back from a throwaway directory instead of grepping for the literal
//     that writes it.

// --- /reasoning wiring: converted to behavioural tests (flow 277) ---------
//
// flow 268's T16 and T26 blocks lived here. T16 checked for literals inside a
// 2,400-character window; T26 checked that `configDir` appeared beside every
// `loadShellConfig`/`saveShellConfig` call in it. Both now run against the
// real REPL in `src/commands/shell-agent-repl.test.ts`, where T26's actual
// subject — which file on disk the level lands in — is read back rather than
// inferred from an argument name.
//
// Writing those tests surfaced what the audits could not: `runAgentRepl`
// reassigns `deps` (`shell.ts:2068`, `:2073`, `:2250`), so the doc comment at
// `:2660` claiming it "never rebuilds it" and that the caller's object is
// "the SAME object every turn below reads" is inaccurate. The behaviour is
// unaffected — every rebuild spreads the previous `deps` — but the effect is
// not observable on the object the caller passed, which is exactly the kind
// of thing `toContain("deps.reasoningEffort = wanted")` cannot tell you.
// (See the comment block above: all five describes formerly here now live in
// `shell-agent-repl.test.ts`, or — for held-turn wiring — in the pre-existing
// `shell-pause.process.test.ts`.)

// --- flow 468 AC10: /setup Run, Copy and tab detection wiring in the TUI shell ----
//
// SOURCE-TEXT AUDIT, on purpose and only here. `openSetup` lives inside
// `runTuiShell`'s closure in `src/tui/tui-shell.ts`; the launcher needs a real
// renderer, a session and a provider, so it cannot
// run headless. The modal itself is covered behaviourally, through injected
// seams, in `src/tui/setup-modal.test.ts` (AC6/AC8/AC9/AC10); this block pins
// only that the shell hands the modal the real ones:
//   projectRoot     the session cwd (tab detection and where the run starts)
//   copyText        OSC 52 (`copyToClipboardOSC52`)
//   showToast       `chrome.showToast`
//   confirm         `confirmOperatorCard` (the operator confirm card)
//   startRun        `runSetupSteps` over the session's job registry: keryx runs the steps itself
//   isRunning       the one-run-at-a-time guard
// There is no external agent and no main agent turn in this path.
describe("flow 468 AC10 — the TUI shell wires /setup's Run, Copy and detection seams (source-text audit; the launcher cannot run headless)", () => {
  const tuiShellSource = readFileSync(path.join(import.meta.dir, "..", "tui", "tui-shell.ts"), "utf8");
  const openSetupStart = tuiShellSource.indexOf("const openSetup = ");
  // The call's argument object, from `openSetupModal(` to a generous bound past it.
  const callStart = tuiShellSource.indexOf("openSetupModal(otui, chrome, {", openSetupStart);
  const openSetupCall = callStart < 0 ? "" : tuiShellSource.slice(callStart, callStart + 3500);

  test("flow 468 AC10: openSetup hands the modal the project root, so the tab follows the project", () => {
    expect(openSetupStart).toBeGreaterThan(-1);
    expect(callStart).toBeGreaterThan(-1);
    expect(openSetupCall).toMatch(/projectRoot\b/);
  });

  test("flow 468 AC10: Copy goes through OSC 52 and the toast", () => {
    expect(openSetupCall).toMatch(/copyText\b/);
    expect(openSetupCall).toContain("copyToClipboardOSC52");
    expect(openSetupCall).toMatch(/showToast\b/);
  });

  test("flow 468 AC10: Run confirms through the operator card and runs the steps through the job registry", () => {
    expect(openSetupCall).toContain("confirmOperatorCard");
    expect(openSetupCall).toMatch(/startRun\b/);
    expect(openSetupCall).toContain("runSetupSteps");
    expect(openSetupCall).toContain("deps.jobRegistry");
    expect(openSetupCall).toContain("ownKeryxPrefix()");
  });

  test("flow 468 AC10: one run at a time, and no external agent or main agent turn is involved", () => {
    expect(openSetupCall).toMatch(/isRunning\b/);
    expect(openSetupCall).not.toMatch(/external\.delegate|externalAgents|\bdelegate\b|runLine/);
  });
});

test("each reply of the plain chat mode is a line of the spend ledger, also without usage (ADR-0006)", async () => {
  const provider: ProviderPort = {
    describe: () => ({ capabilities: NO_CAPS, descriptor: { providerId: "fake-provider" } }),
    stream: async function* () {
      yield { kind: "text_delta", text: "hi", sequence: 0, attemptId: "a" } as NormalizedEvent;
      yield { kind: "model_end", sequence: 1, attemptId: "a" } as NormalizedEvent;
    },
  };
  const lines = await spendLinesOf(() =>
    runShell({ lines: linesFrom("Hello", "/exit"), write: () => {} }, { makeProvider: () => provider, clock: fixedClock(), idSeq: fixedIdSeq(), initial: { provider: "fake", model: "fixture-model" } }));
  expect(lines).toMatchObject([{ surface: "shell", provider: "fake", model: "fixture-model", tokens: null, costUsd: null }]);
});
