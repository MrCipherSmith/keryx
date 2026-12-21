import { expect, test } from "bun:test";
import type { runAgentTurn } from "../../commands/agent";
import { boundedProbeProvider, nativeProbeTurn, probeReservationUsd } from "./native-turn";

test("unknown or invalid pricing cannot authorize a provider request", () => {
  expect(probeReservationUsd(undefined)).toBe(Infinity);
  expect(probeReservationUsd({ input: -1, output: 1 })).toBe(Infinity);
  expect(probeReservationUsd({ input: NaN, output: 1 })).toBe(Infinity);
});

test("reservation covers every bounded request, not just the first", () => {
  const amount = probeReservationUsd({ input: 2, output: 10 });
  expect(amount).toBeGreaterThan(4 * (65536 * 2 + 1024 * 10) / 1e6);
  expect(Number.isFinite(amount)).toBe(true);
  expect(probeReservationUsd({ input: 0, output: 0 })).toBeGreaterThan(0);
});

import { scriptedProvider, type Script } from "../../commands/agent.test-helpers";
import type { ProbeTurnInput } from "./runner";
const turnInput: ProbeTurnInput = { root: process.cwd(), arm: "base", seed: 0,
  instructions: "Read only", prompt: "Find the function", checkpointPath: "unused" };
const answerEvent = { kind: "text_delta" as const, text: "FILE: src/a.ts SYMBOL: example" };
const failureEvent = { kind: "provider_error" as const,
  error: { kind: "unavailable" as const, retryable: false, message: "fixture failure" } };
for (const ending of [[failureEvent], []]) test(`partial answer is rejected: ${JSON.stringify(ending)}`, async () => {
  const { provider } = scriptedProvider([[answerEvent, ...ending]]);
  await expect(nativeProbeTurn(turnInput, "fixture", "fixture", { provider })).rejects.toThrow();
});
test("completed text answer is accepted", async () => {
  const { provider } = scriptedProvider([[answerEvent, { kind: "model_end" }]]);
  expect((await nativeProbeTurn(turnInput, "fixture", "fixture", { provider })).answer).toBe(answerEvent.text);
});
test("later round failure cannot reuse earlier text", async () => {
  const first: Script = [answerEvent, { kind: "tool_call_start", toolCallId: "read", toolName: "get_cwd" },
    { kind: "tool_call_end", toolCallId: "read", input: "{}" }, { kind: "model_end" }];
  const { provider } = scriptedProvider([first, [failureEvent]]);
  await expect(nativeProbeTurn(turnInput, "fixture", "fixture", { provider })).rejects.toThrow();
});
for (const afterToken of [false, true]) test(`deadline cancels stalled transport: afterToken=${afterToken}`, async () => {
  const { provider } = scriptedProvider([]);
  let aborted = false; let settled = false;
  provider.stream = (_request, options) => (async function* () {
    try {
      if (afterToken) yield { ...answerEvent, sequence: 0, attemptId: options.attemptId };
      await new Promise<void>((_resolve, reject) => {
        const stop = () => { aborted = true; reject(new Error("aborted transport")); };
        if (options.signal?.aborted) stop();
        else options.signal?.addEventListener("abort", stop, { once: true });
      });
    } finally { settled = true; }
  })();
  await expect(nativeProbeTurn(turnInput, "fixture", "fixture", { provider, timeoutMs: 20 })).rejects.toThrow();
  expect(aborted).toBe(true); expect(settled).toBe(true);
});
test("operator cancellation cannot start a request", async () => {
  const controller = new AbortController(); controller.abort();
  const { provider, requests } = scriptedProvider([[answerEvent, { kind: "model_end" }]]);
  await expect(nativeProbeTurn({ ...turnInput, signal: controller.signal }, "fixture", "fixture", { provider })).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

// Flow 550 (review testing-practices-w1 F-003, mutant M3-DEC-3): the provider a probe turn runs on, wrapped twice (the
// bound, then the terminal-event tracker), still says what `/reasoning` would ask of the inner provider.
test("the provider a probe turn runs on keeps the inner provider's reasoningEffortSent", async () => {
  const asked: [string, string][] = [];
  const inner = {
    ...scriptedProvider([]).provider,
    reasoningEffortSent: (modelId: string, level: string) => {
      asked.push([modelId, level]);
      return { kind: "sent" as const, level: "high" as const };
    },
  };
  let handed: Parameters<typeof runAgentTurn>[1] | undefined;
  // The probe's own turn seam: the turn is stopped at its start, after it was handed its provider.
  const runTurn: typeof runAgentTurn = async (_io, deps) => {
    handed = deps;
    throw new Error("stopped at the turn's start");
  };
  await expect(nativeProbeTurn(turnInput, "fixture", "fixture", { provider: inner, runTurn })).rejects.toThrow("stopped at the turn's start");
  expect(handed?.provider.reasoningEffortSent?.("model-x", "max")).toEqual({ kind: "sent", level: "high" });
  expect(asked).toEqual([["model-x", "max"]]);
  expect(boundedProbeProvider(inner).reasoningEffortSent?.("model-y", "low")).toEqual({ kind: "sent", level: "high" });
});
