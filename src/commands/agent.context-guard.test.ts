// Flow 267: the round loop's automatic context guard.
//
// Proves the guard end-to-end through `runAgentTurn` (not just the pure
// `context-guard.ts` helpers, covered in their own test file): with a known
// `contextWindow`, a history that has crossed 85% of it gets compacted IN
// PLACE (array identity preserved — AC3) before the next provider request,
// and the request actually sent is measurably smaller (AC1). With
// `contextWindow` omitted, the guard never fires (AC2).

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { agentContextWindow, runAgentTurn } from "./agent";
import type { AgentDeps, AgentIO } from "./agent";
import { estimateRequestTokens } from "../harness/provider/context-guard";
import { setModelCapabilityField, setModelProfileField } from "../harness/routing/model-profile";
import type { NormalizedEvent, NormalizedMessage, NormalizedRequest, ProviderDescription } from "../harness/provider/types";

// Same minimal scripted ProviderPort helper `agent.test.ts` uses: each
// `stream()` call replays the next scripted event list and records the
// request it received. Duplicated here (it is not exported) rather than
// reused via `FakeProvider`, whose transcript selection hashes the WHOLE
// request — impractical for a test that deliberately grows `history` across
// rounds to cross a token threshold.
function scriptedProvider(scripts: Partial<NormalizedEvent>[][]): {
  provider: AgentDeps["provider"];
  requests: NormalizedRequest[];
} {
  const requests: NormalizedRequest[] = [];
  let call = 0;
  const description: ProviderDescription = {
    capabilities: {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: false,
      structuredOutput: false,
      reasoningMetadata: false,
      promptCaching: false,
      vision: false,
      tokenCounting: false,
      modelListing: false,
    },
    descriptor: { providerId: "scripted" },
  };
  return {
    requests,
    provider: {
      describe: () => description,
      stream: (request, opts) => {
        requests.push(request);
        const events = scripts[call] ?? [];
        call += 1;
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          let sequence = 0;
          for (const partial of events) {
            yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
          }
        })();
      },
    },
  };
}

// An empty config dir per test: the model profile store is never the real one.
let profileDir: string;
beforeEach(async () => {
  profileDir = await mkdtemp(path.join(tmpdir(), "keryx-context-guard-"));
});
afterEach(async () => {
  await rm(profileDir, { recursive: true, force: true });
});

let idCounter = 0;
function fixedIdSeq(): () => string {
  idCounter = 0;
  return () => `id-${idCounter++}`;
}

function collectingIo(): { io: AgentIO; system: string[] } {
  const system: string[] = [];
  return { system, io: { write: () => {}, onSystem: (s) => system.push(s) } };
}

/** A large fake prior turn (user + assistant), so the seeded history has
 * several `role: "user"` boundaries for `compactMessages` to cut at. */
function bigTurn(n: number): NormalizedMessage[] {
  return [
    { role: "user", content: `old question ${n} `.repeat(60), provenance: "project" },
    { role: "assistant", content: `old answer ${n} `.repeat(60), provenance: "model" },
  ];
}

test("AC1/AC3: compacts history in place before the round's request once the estimate crosses 85% of a known window", async () => {
  const { provider, requests } = scriptedProvider([
    [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }],
  ]);
  const seeded: NormalizedMessage[] = [1, 2, 3, 4, 5].flatMap(bigTurn);
  const history: NormalizedMessage[] = [...seeded];
  const historyRef = history;
  const compactionCalls: { removed: number; context: NormalizedMessage[]; estimate: number }[] = [];
  // Snapshot of `historyRef.length` taken INSIDE the callback, i.e. at the
  // instant the guard fires — proves the splice already landed on the SAME
  // array object the test is holding (`historyRef`), not a reassigned new
  // one the caller would never see. A reassignment bug (`history =
  // compacted.context` instead of `history.splice(...)`) would leave
  // `historyRef` completely untouched here, and this snapshot would still
  // show the ORIGINAL, uncompacted length.
  let historyLengthWhenCallbackFired: number | undefined;
  const { io } = collectingIo();
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: [],
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
    modelProfileDir: profileDir,
    contextWindow: 200,
    onContextCompaction: (r) => {
      compactionCalls.push(r);
      historyLengthWhenCallbackFired = historyRef.length;
    },
  };

  await runAgentTurn(io, deps, history, "new question");

  expect(requests.length).toBe(1);
  expect(compactionCalls.length).toBe(1);
  // AC3: `history` never got reassigned to a new array — same reference
  // throughout the whole call.
  expect(history).toBe(historyRef);
  expect(historyLengthWhenCallbackFired).toBe(compactionCalls[0]!.context.length);
  expect(compactionCalls[0]!.removed).toBeGreaterThan(0);

  // The request actually sent is measurably smaller than an uncompacted
  // request (full seed history + the new turn) would have been.
  const uncompactedChars = JSON.stringify([...seeded, { role: "user", content: "new question" }]).length;
  const actualChars = JSON.stringify(requests[0]!.messages).length;
  expect(actualChars).toBeLessThan(uncompactedChars);
  // The new turn's own user message survives the cut (compaction always
  // keeps the last N user turns intact).
  expect(requests[0]!.messages.some((m) => m.content === "new question")).toBe(true);
});

test("AC2: a window unknown in every layer never compacts — the request is the uncompacted history", async () => {
  const { provider, requests } = scriptedProvider([
    [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }],
  ]);
  const seeded: NormalizedMessage[] = [1, 2, 3, 4, 5].flatMap(bigTurn);
  const history: NormalizedMessage[] = [...seeded];
  const compactionCalls: unknown[] = [];
  const { io } = collectingIo();
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: [],
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
    modelProfileDir: profileDir,
    // contextWindow intentionally omitted.
    onContextCompaction: (r) => compactionCalls.push(r),
  };

  await runAgentTurn(io, deps, history, "new question");

  expect(compactionCalls.length).toBe(0);
  expect(agentContextWindow(deps)).toBeUndefined();
  expect(requests[0]!.messages.length).toBe(seeded.length + 1);
  expect(requests[0]!.messages.slice(0, seeded.length)).toEqual(seeded);
  expect(requests[0]!.messages.some((m) => m.content.includes("[Compacted"))).toBe(false);
  expect(requests[0]!.messages[requests[0]!.messages.length - 1]?.content).toBe("new question");
});

test("a tool-call round that inflates history past the threshold compacts before the SECOND request", async () => {
  const bigInput = JSON.stringify({ data: "x".repeat(2000) });
  const { provider, requests } = scriptedProvider([
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: "noop" },
      { kind: "tool_call_end", toolCallId: "c1", input: bigInput },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: "done" }, { kind: "model_end" }],
  ]);
  const seeded: NormalizedMessage[] = [1, 2, 3, 4].flatMap(bigTurn);
  const history: NormalizedMessage[] = [...seeded];
  const compactionCalls: { removed: number; context: NormalizedMessage[]; estimate: number }[] = [];
  const { io } = collectingIo();
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: [
      {
        definition: { name: "noop", description: "", inputSchema: { type: "object", properties: {} }, risk: "read" },
        invoke: async () => ({ output: "ok", isError: false }),
      },
    ],
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
    modelProfileDir: profileDir,
    contextWindow: 300,
    onContextCompaction: (r) => compactionCalls.push(r),
  };

  await runAgentTurn(io, deps, history, "new question");

  expect(requests.length).toBe(2);
  expect(compactionCalls.length).toBeGreaterThanOrEqual(1);
  // The second request (built after the guard ran) is smaller than the first.
  expect(JSON.stringify(requests[1]!.messages).length).toBeLessThan(
    JSON.stringify(requests[0]!.messages).length + bigInput.length,
  );
});

// --- Model capability profile: where the window and the compaction point come from

/** One turn over `seeded` with `overrides` on the deps; whether the guard compacted, and the window it used. */
async function turnWith(
  overrides: Partial<AgentDeps>,
  seeded: NormalizedMessage[] = [1, 2, 3, 4, 5].flatMap(bigTurn),
): Promise<{ compacted: boolean; window: number | undefined }> {
  const { provider } = scriptedProvider([[{ kind: "text_delta", text: "ok" }, { kind: "model_end" }]]);
  let compacted = false;
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: [],
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
    modelProfileDir: profileDir,
    onContextCompaction: () => {
      compacted = true;
    },
    ...overrides,
  };
  await runAgentTurn(collectingIo().io, deps, [...seeded], "new question");
  return { compacted, window: agentContextWindow(deps) };
}

test("an operator window wins over a smaller live figure and over a larger one", async () => {
  await setModelProfileField("scripted", "m", { field: "contextLength", value: 200 }, profileDir);
  expect(await turnWith({ contextWindow: 1_000_000 })).toEqual({ compacted: true, window: 200 });

  await setModelProfileField("scripted", "m", { field: "contextLength", value: 1_000_000 }, profileDir);
  expect(await turnWith({ getContextWindow: () => 200 })).toEqual({ compacted: false, window: 1_000_000 });
});

test("a live figure wins over a curated window", async () => {
  const model = { providerId: "anthropic", modelId: "claude-haiku-4-5" };
  expect(await turnWith({ ...model, getContextWindow: () => 200 })).toEqual({ compacted: true, window: 200 });
});

test("a curated window arms compaction while there is no live figure", async () => {
  // Past 85% of the curated 200K window: ~180K tokens of history.
  const seeded = [1, 2, 3, 4, 5].flatMap((n): NormalizedMessage[] => [
    { role: "user", content: `old question ${n} `.padEnd(72_000, "q"), provenance: "project" },
    { role: "assistant", content: `old answer ${n} `.padEnd(72_000, "a"), provenance: "model" },
  ]);
  const model = { providerId: "anthropic", modelId: "claude-haiku-4-5", getContextWindow: () => undefined };
  expect(await turnWith(model, seeded)).toEqual({ compacted: true, window: 200_000 });
});

test.each(["claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-4-8"])("%s compacts against a 1M window, not 200K", async (modelId) => {
  // Five old turns, `chars` per message: about 2.5 * chars tokens in all.
  const history = (chars: number): NormalizedMessage[] =>
    [1, 2, 3, 4, 5].flatMap((n): NormalizedMessage[] => [
      { role: "user", content: `old question ${n} `.padEnd(chars, "q"), provenance: "project" },
      { role: "assistant", content: `old answer ${n} `.padEnd(chars, "a"), provenance: "model" },
    ]);
  const tokensOf = (seeded: NormalizedMessage[]): number => estimateRequestTokens([...seeded, { content: "new question" }], "sys", []);
  const model = { providerId: "anthropic", modelId, getContextWindow: () => undefined };

  // Past the former compaction point (85% of 200K), far under the current one.
  const below = history(69_000);
  expect(tokensOf(below)).toBeGreaterThan(170_000);
  expect(tokensOf(below)).toBeLessThan(200_000);
  expect(await turnWith(model, below)).toEqual({ compacted: false, window: 1_000_000 });

  const above = history(345_000);
  expect(tokensOf(above)).toBeGreaterThan(850_000);
  expect(await turnWith(model, above)).toEqual({ compacted: true, window: 1_000_000 });
});

test("an operator context.compactAt moves the compaction boundary both ways", async () => {
  const seeded = [1, 2, 3, 4, 5].flatMap(bigTurn);
  const tokens = estimateRequestTokens([...seeded, { content: "new question" }], "sys", []);
  const halfFull = { contextWindow: tokens * 2 };
  const nearlyFull = { contextWindow: Math.ceil(tokens / 0.9) };
  expect((await turnWith(halfFull, seeded)).compacted).toBe(false);
  expect((await turnWith(nearlyFull, seeded)).compacted).toBe(true);

  await setModelCapabilityField("scripted", "m", { path: "context.compactAt", value: 0.4 }, profileDir);
  expect((await turnWith(halfFull, seeded)).compacted).toBe(true);

  await setModelCapabilityField("scripted", "m", { path: "context.compactAt", value: 1 }, profileDir);
  expect((await turnWith(nearlyFull, seeded)).compacted).toBe(false);
});
