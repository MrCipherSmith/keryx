// A reply the provider cut at the output-token ceiling (`model_end.outputLimitReached`) is not a finished answer.
// Through the real `runAgentTurn` driver: a cut reply with no tool call gets a bounded "carry on in smaller steps"
// nudge instead of ending the turn on "writing the files now", and a reply that ended on its own is left alone.

import { expect, test } from "bun:test";
import { ENV_AGENT_MAX_OUTPUT_TOKENS, HARNESS_ENVELOPE_LABEL, MAX_OUTPUT_LIMIT_NUDGES, runAgentTurn } from "./agent";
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

interface Outcome {
  probes: number;
  requests: number;
  /** The output-limit nudges the harness put into history. */
  nudges: string[];
  /** Every harness-authored message in history, the toolless reprompt included. */
  harness: string[];
  /** The system notices the operator saw. */
  notices: string[];
}

async function run(rounds: Round[], fallback: Round = DONE, opts: { prompt?: string; maxRounds?: number } = {}): Promise<Outcome> {
  let probes = 0;
  const probe: InteractiveTool = {
    definition: { name: "probe", description: "test probe", inputSchema: { type: "object", properties: {}, additionalProperties: false }, risk: "read" },
    invoke: async () => {
      probes += 1;
      return { output: "ok", isError: false };
    },
  };
  const notices: string[] = [];
  const io: AgentIO = { write: () => {}, onSystem: (text) => notices.push(text), permissionMode: () => "auto" };
  const history: NormalizedMessage[] = [];
  const scripted = scriptedProvider(rounds, fallback);
  await runAgentTurn(
    io,
    {
      provider: scripted.provider,
      providerId: "scripted",
      modelId: "m",
      tools: [probe],
      systemInstruction: "sys",
      idSeq: () => `ol-${seq++}`,
      ...(opts.maxRounds === undefined ? {} : { maxRounds: opts.maxRounds }),
    },
    history,
    opts.prompt ?? "prepare the package",
  );
  const harness = history.filter((m) => m.role === "user" && m.provenance === "harness").map((m) => String(m.content));
  const nudges = harness.filter((text) => text.includes("cut off at the output-token limit"));
  return { probes, requests: scripted.requests(), nudges, harness, notices };
}

const warnings = (r: Outcome): string[] => r.notices.filter((n) => n.includes("[warning]") && n.includes("was not completed"));

test("a reply cut at the output limit after earlier tool calls is nudged, and the turn goes on to the next tool call", async () => {
  // The shape that ended the turn before: tools already ran this turn, so the toolless reprompt does not apply.
  const r = await run([READ_CALL("c1"), CUT, READ_CALL("c2"), DONE]);
  expect(r.nudges).toHaveLength(1);
  expect(r.nudges[0]).toContain(HARNESS_ENVELOPE_LABEL);
  expect(r.nudges[0]).toContain("smaller calls");
  expect(r.nudges[0]).toContain("If you were writing an answer, finish it");
  expect(r.probes).toBe(2);
  expect(r.requests).toBe(4);
});

test("the nudges bound one stall, not the turn: a cut after a recovered cut is nudged again", async () => {
  // One nudge for the first stall, two for the second: more than one stall's worth in a single turn.
  const r = await run([READ_CALL("c1"), CUT, READ_CALL("c2"), CUT, CUT, READ_CALL("c3"), DONE]);
  expect(r.nudges).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES + 1);
  expect(r.probes).toBe(3);
  expect(warnings(r)).toEqual([]);
});

test("a reply cut while still thinking, with no text at all, is nudged like any other cut", async () => {
  const r = await run([READ_CALL("c1"), [{ kind: "model_end", outputLimitReached: true }], READ_CALL("c2"), DONE]);
  expect(r.nudges).toHaveLength(1);
  expect(r.probes).toBe(2);
});

test("the nudge is bounded: a model that keeps hitting the limit ends the turn after the last nudge", async () => {
  const r = await run([READ_CALL("c1")], CUT);
  expect(r.nudges).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES);
  // one tool round, then the first cut reply and one more per nudge
  expect(r.requests).toBe(1 + 1 + MAX_OUTPUT_LIMIT_NUDGES);
  // the operator is told once, with the setting to change
  expect(warnings(r)).toHaveLength(1);
  expect(warnings(r)[0]).toContain(ENV_AGENT_MAX_OUTPUT_TOKENS);
  expect(r.notices.filter((n) => n.includes("[output limit]"))).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES);
});

test("an action request cut on its first round gets the nudges only: the toolless reprompt does not pile on", async () => {
  // No tool has run this turn and the prompt is an action request, the shape the toolless reprompt
  // targets. A reply that ran out of budget is not a narrated step: asking again spends another budget.
  const r = await run([], CUT, { prompt: "run the tests and report the status" });
  expect(r.nudges).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES);
  expect(r.harness).toHaveLength(MAX_OUTPUT_LIMIT_NUDGES); // no "replied with text and no tool call" reprompt
  expect(r.requests).toBe(1 + MAX_OUTPUT_LIMIT_NUDGES);
  expect(warnings(r)).toHaveLength(1);
  expect(r.notices.join("\n")).not.toContain("did not emit a tool call");
});

test("a cut reply that carries a tool call runs the call as before: no nudge", async () => {
  const cutWithCall: Round = [
    { kind: "tool_call_start", toolCallId: "c1", toolName: "probe" },
    { kind: "tool_call_end", toolCallId: "c1", input: "{}" },
    { kind: "model_end", outputLimitReached: true },
  ];
  const r = await run([cutWithCall, DONE]);
  expect(r.probes).toBe(1);
  expect(r.nudges).toEqual([]);
  expect(warnings(r)).toEqual([]);
});

test("no nudge once the round limit is reached: the cut reply ends the turn with the warning", async () => {
  const r = await run([READ_CALL("c1")], CUT, { maxRounds: 2 });
  expect(r.nudges).toEqual([]);
  expect(r.requests).toBe(2);
  expect(warnings(r)).toHaveLength(1);
});

test("a reply that ended on its own is a finished answer: no nudge", async () => {
  const r = await run([READ_CALL("c1"), DONE]);
  expect(r.nudges).toEqual([]);
  expect(r.requests).toBe(2);
});
