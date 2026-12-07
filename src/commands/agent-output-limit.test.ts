// A reply the provider cut at the output-token ceiling (`model_end.outputLimitReached`) is not a finished answer.
// Through the real `runAgentTurn` driver: a cut reply with no tool call gets a bounded "carry on in smaller steps"
// nudge instead of ending the turn on "writing the files now", and a reply that ended on its own is left alone.

import { expect, test } from "bun:test";
import { HARNESS_ENVELOPE_LABEL, MAX_OUTPUT_LIMIT_NUDGES, runAgentTurn } from "./agent";
import type { AgentIO } from "./agent";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedEvent, NormalizedMessage, ProviderDescription, ProviderPort } from "../harness/provider/types";

const DESCRIPTION: ProviderDescription = {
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

type Round = Partial<NormalizedEvent>[];

/** Plays `rounds` in order, then repeats `fallback` for every later request; counts the requests. */
function scriptedProvider(rounds: Round[], fallback: Round): { provider: ProviderPort; requests: () => number } {
  let call = 0;
  const provider: ProviderPort = {
    describe: () => DESCRIPTION,
    stream: (_request, opts) => {
      const events = rounds[call] ?? fallback;
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
  return { provider, requests: () => call };
}

const READ_CALL = (id: string): Round => [
  { kind: "tool_call_start", toolCallId: id, toolName: "probe" },
  { kind: "tool_call_end", toolCallId: id, input: "{}" },
  { kind: "model_end" },
];
/** What the cut looked like in the field: an announcement, then the ceiling, before any tool call. */
const CUT: Round = [{ kind: "text_delta", text: "Now writing the package files in one patch." }, { kind: "model_end", outputLimitReached: true }];
const DONE: Round = [{ kind: "text_delta", text: "All files are written." }, { kind: "model_end" }];

let seq = 0;

async function run(rounds: Round[], fallback: Round = DONE): Promise<{ probes: number; requests: number; nudges: string[] }> {
  let probes = 0;
  const probe: InteractiveTool = {
    definition: { name: "probe", description: "test probe", inputSchema: { type: "object", properties: {}, additionalProperties: false }, risk: "read" },
    invoke: async () => {
      probes += 1;
      return { output: "ok", isError: false };
    },
  };
  const io: AgentIO = { write: () => {}, permissionMode: () => "auto" };
  const history: NormalizedMessage[] = [];
  const scripted = scriptedProvider(rounds, fallback);
  await runAgentTurn(
    io,
    { provider: scripted.provider, providerId: "scripted", modelId: "m", tools: [probe], systemInstruction: "sys", idSeq: () => `ol-${seq++}` },
    history,
    "prepare the package",
  );
  const nudges = history
    .filter((m) => m.role === "user" && m.provenance === "harness")
    .map((m) => String(m.content))
    .filter((text) => text.includes("cut off at the output-token limit"));
  return { probes, requests: scripted.requests(), nudges };
}

test("a reply cut at the output limit after earlier tool calls is nudged, and the turn goes on to the next tool call", async () => {
  // The shape that ended the turn before: tools already ran this turn, so the toolless reprompt does not apply.
  const r = await run([READ_CALL("c1"), CUT, READ_CALL("c2"), DONE]);
  expect(r.nudges).toHaveLength(1);
  expect(r.nudges[0]).toContain(HARNESS_ENVELOPE_LABEL);
  expect(r.nudges[0]).toContain("split it into smaller calls");
  expect(r.probes).toBe(2);
  expect(r.requests).toBe(4);
});

test("the nudge is bounded: a model that keeps hitting the limit ends the turn after the last nudge", async () => {
  const r = await run([READ_CALL("c1")], CUT);
  expect(r.nudges).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES);
  // one tool round, then the first cut reply and one more per nudge
  expect(r.requests).toBe(1 + 1 + MAX_OUTPUT_LIMIT_NUDGES);
});

test("a reply that ended on its own is a finished answer: no nudge", async () => {
  const r = await run([READ_CALL("c1"), DONE]);
  expect(r.nudges).toEqual([]);
  expect(r.requests).toBe(2);
});
