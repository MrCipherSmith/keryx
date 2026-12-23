import { describe, expect, test } from "bun:test";
import { runAgentTurn } from "../../commands/agent";
import { runModelTurn } from "./single-turn";
import { meterModelCalls, type ModelCall } from "./model-call-meter";
import type { NormalizedError, NormalizedEvent, NormalizedRequest, ProviderPort } from "./types";

type Script = readonly (Partial<NormalizedEvent> | Error | (() => void))[];

/** Plays `script`: an error is thrown, a function is run (an abort half way), the rest are events. */
function scripted(script: Script): ProviderPort {
  return {
    describe: () => ({ capabilities: {}, descriptor: { providerId: "p" } }) as never,
    stream: async function* () {
      for (const step of script) {
        if (step instanceof Error) throw step;
        if (typeof step === "function") step();
        else yield { sequence: 0, attemptId: "a", ...step } as NormalizedEvent;
      }
    },
  };
}

const REQUEST = { providerId: "p", modelId: "m", messages: [], budget: { maxOutputTokens: 1, runReservation: 1 }, stream: true, requestId: "r", parentRunId: "r" } as unknown as NormalizedRequest;
const failure = (kind: NormalizedError["kind"], detail?: NormalizedError["detail"]): Partial<NormalizedEvent> => ({ kind: "provider_error", error: { kind, retryable: false, message: kind, ...(detail === undefined ? {} : { detail }) } });
const TEXT = { kind: "text_delta", text: "hi" } as const;
const END = { kind: "model_end" } as const;
const usage = (inputTokens: number, outputTokens: number) => ({ kind: "usage_update", usage: { inputTokens, outputTokens } }) as const;
const UNKNOWN: ModelCall = { provider: "p", model: "m", usage: undefined };

async function callsOf(script: Script, signal?: AbortSignal, stopAfter = Infinity): Promise<ModelCall[]> {
  const calls: ModelCall[] = [];
  let seen = 0;
  try {
    for await (const _event of meterModelCalls(scripted(script), (call) => calls.push(call)).stream(REQUEST, { attemptId: "a", ...(signal === undefined ? {} : { signal }) })) {
      if (++seen >= stopAfter) break;
    }
  } catch {
    // The caller's own error; the call must be reported all the same.
  }
  return calls;
}

describe("meterModelCalls", () => {
  test("a call is reported once with its usage; several reports of one call are running totals", async () => {
    expect(await callsOf([TEXT, usage(10, 1), usage(10, 5), END])).toEqual([{ provider: "p", model: "m", usage: { inputTokens: 10, outputTokens: 5 } }]);
  });

  test.each<[string, Script]>([
    ["reports no usage", [TEXT, END]],
    ["answers with nothing", []],
    ["fails half way", [TEXT, failure("unavailable")]],
    ["throws half way", [TEXT, new Error("boom")]],
    ["is cancelled after it was sent", [failure("cancelled")]],
    ["is cut before its first event", [failure("unavailable", { incompleteStream: true })]],
    ["times out or ends unfinished", [failure("unknown", { maybeBilled: true })]],
  ])("a call that %s is reported without usage", async (_name, script) => {
    expect(await callsOf(script)).toEqual([UNKNOWN]);
  });

  test.each(["authentication", "invalid_request", "rate_limit", "overloaded", "context_overflow", "unavailable", "unknown"] as const)("an attempt refused at once (%s) is no call", async (kind) => {
    expect(await callsOf([failure(kind)])).toEqual([]);
  });

  test("a reader that stops half way, and an adapter that throws on the abort, are calls; an abort before the send is not", async () => {
    expect(await callsOf([TEXT, TEXT, usage(1, 1), END], undefined, 1)).toEqual([UNKNOWN]);
    const stop = new AbortController();
    expect(await callsOf([() => stop.abort(), new Error("aborted")], stop.signal)).toEqual([UNKNOWN]);
    expect(await callsOf([failure("cancelled")], stop.signal)).toEqual([]);
    expect(await callsOf([new Error("could not build the request")])).toEqual([]);
  });
});

describe("the callers", () => {
  const turn = async (script: Script, signal?: AbortSignal): Promise<ModelCall[]> => {
    const calls: ModelCall[] = [];
    await runAgentTurn(
      { write: () => {}, onModelCall: (call) => calls.push(call) },
      { provider: scripted(script), providerId: "p", modelId: "m", systemInstruction: "s", tools: [], idSeq: () => "id" },
      [],
      "go",
      signal === undefined ? {} : { signal },
    );
    return calls;
  };

  test("an agent turn reports a call without usage, and one cancelled half way", async () => {
    expect(await turn([TEXT, END])).toEqual([UNKNOWN]);
    const stop = new AbortController();
    expect(await turn([TEXT, () => stop.abort(), TEXT, usage(9, 9), END], stop.signal)).toEqual([UNKNOWN]);
  });

  test("a call the host's own boundary refused was never made", async () => {
    const calls: ModelCall[] = [];
    await runAgentTurn(
      { write: () => {}, onModelCall: (call) => calls.push(call), beforeAction: async () => { throw new Error("over budget"); } },
      { provider: scripted([TEXT, END]), providerId: "p", modelId: "m", systemInstruction: "s", tools: [], idSeq: () => "id" },
      [],
      "go",
    ).catch(() => undefined);
    expect(calls).toEqual([]);
  });

  test("a single turn reports its call, and a throw does not lose it", async () => {
    const calls: ModelCall[] = [];
    const run = (script: Script) => runModelTurn({ provider: "p", model: "m", system: "s", user: "u", providerFactory: () => scripted(script), onModelCall: (call) => calls.push(call) });
    await run([TEXT, usage(3, 4), END]);
    await run([TEXT, new Error("cut")]).catch(() => undefined);
    expect(calls).toEqual([{ provider: "p", model: "m", usage: { inputTokens: 3, outputTokens: 4 } }, UNKNOWN]);
  });
});
