// Flow 534 (hub-session-sync specification 5.5, AC-9): what a turn over a restored session sends.
// A provider whose description has `requiresToolReplay` is sent the restored tool rounds as text;
// the history array the turn was handed — what the host persists — keeps them structured. All
// three request build sites of the turn runner are driven: the round loop, the wrap-up after a
// stall, and a subagent's final `submit_result` round.

import { expect, test } from "bun:test";
import { runAgentTurn } from "./agent";
import type { AgentDeps } from "./agent";
import { callRound, collectingIo, makeDeps, okReply, scriptedProvider, type Script } from "./agent.test-helpers";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { SUBMIT_RESULT_TOOL_NAME } from "../harness/tool/builtin/submit-result-tool";
import type { NormalizedMessage, NormalizedRequest } from "../harness/provider/types";
import { restoreUploadedLines } from "../session/sync/restore-lines";

/** The lines of a restored session: one exchange with two calls (one failed) and the answer. */
function restoredHistory(): NormalizedMessage[] {
  const restored = restoreUploadedLines([
    { kind: "message", role: "user", content: "List the project files", provenance: "project" },
    {
      kind: "message",
      role: "assistant",
      content: "I will look.",
      provenance: "model",
      toolCalls: [
        { id: "call_r1", name: "list_files", arguments: JSON.stringify({ path: "src" }) },
        { id: "call_r2", name: "read_file", arguments: JSON.stringify({ path: "src/missing.ts" }) },
      ],
    },
    { kind: "message", role: "tool", content: "a.ts\nb.ts", provenance: "tool", toolCallId: "call_r1" },
    { kind: "message", role: "tool", content: "read_file failed: no such file", provenance: "tool", toolCallId: "call_r2", isError: true },
    { kind: "message", role: "assistant", content: "There are two files; one read failed.", provenance: "model" },
  ]);
  if (!restored.ok) throw new Error(`the fixture lines are not valid uploaded lines: ${restored.error.reason}`);
  return restored.messages;
}

function probe(output: string, isError = false): InteractiveTool {
  return {
    definition: {
      name: "count_lines",
      description: "counts lines",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, additionalProperties: true },
      risk: "read",
    },
    invoke: async () => ({ output, isError }),
  };
}

type Replay = "requires-replay" | "no-flag";

/** A scripted provider whose description does or does not ask for the conversion. */
function provider(scripts: Script[], replay: Replay): { provider: AgentDeps["provider"]; requests: NormalizedRequest[] } {
  const scripted = scriptedProvider(scripts, { exhausted: "empty" });
  if (replay === "no-flag") return scripted;
  return {
    requests: scripted.requests,
    // The rule holds for the turn's own model (`makeDeps`), so a host that asks about no model or another one misses it.
    provider: { ...scripted.provider, describe: (modelId) => ({ ...scripted.provider.describe(), ...(modelId === "m" ? { requiresToolReplay: true as const } : {}) }) },
  };
}

const structuredCallIds = (messages: readonly NormalizedMessage[]): string[] =>
  messages.flatMap((message) => (message.toolCalls ?? []).map((call) => call.id));
const structuredResultIds = (messages: readonly NormalizedMessage[]): string[] =>
  messages.flatMap((message) => (message.role === "tool" && message.toolCallId !== undefined ? [message.toolCallId] : []));

/** The restored round as the request carries it when it was turned into text. */
function expectRestoredRoundAsText(request: NormalizedRequest | undefined): void {
  const record = request?.messages.find((message) => message.role === "assistant" && message.content.includes("list_files(src)"));
  expect(record).toBeDefined();
  expect(record?.toolCalls).toBeUndefined();
  expect(record?.content).toContain("I will look.");
  expect(record?.content).toContain("list_files(src) → ok");
  expect(record?.content).toContain("a.ts");
  expect(record?.content).toContain("read_file(src/missing.ts) → error");
  expect(record?.content).toContain("read_file failed: no such file");
}

/** The history the turn was handed still holds the restored round as the store wrote it. */
function expectHistoryStillStructured(history: readonly NormalizedMessage[], restored: readonly NormalizedMessage[]): void {
  expect(history.slice(0, restored.length)).toEqual([...restored]);
  expect(history[1]?.toolCalls?.map((call) => call.id)).toEqual(["call_r1", "call_r2"]);
  expect(history[2]).toMatchObject({ role: "tool", toolCallId: "call_r1", restored: true });
  expect(history[3]).toMatchObject({ role: "tool", toolCallId: "call_r2", isError: true, restored: true });
}

test("round loop: a provider that requires replay data is sent the restored rounds as text, and the round in progress structured", async () => {
  const restored = restoredHistory();
  const history = restoredHistory();
  const { provider: port, requests } = provider([callRound("call_n1", "count_lines", JSON.stringify({ path: "src/a.ts" })), okReply], "requires-replay");

  await runAgentTurn(collectingIo().io, makeDeps(port, { tools: [probe("12")] }), history, "Now count the lines of a.ts");

  expect(requests).toHaveLength(2);
  // First request: nothing structured is left of the restored round.
  expectRestoredRoundAsText(requests[0]);
  expect(structuredCallIds(requests[0]!.messages)).toEqual([]);
  expect(structuredResultIds(requests[0]!.messages)).toEqual([]);
  // Second request: the round this turn made is structured, the restored one still text.
  expectRestoredRoundAsText(requests[1]);
  expect(structuredCallIds(requests[1]!.messages)).toEqual(["call_n1"]);
  expect(structuredResultIds(requests[1]!.messages)).toEqual(["call_n1"]);

  expectHistoryStillStructured(history, restored);
  expect(structuredCallIds(history)).toEqual(["call_r1", "call_r2", "call_n1"]);
});

test("round loop: a provider without the flag is sent the restored rounds structured", async () => {
  const restored = restoredHistory();
  const history = restoredHistory();
  const { provider: port, requests } = provider([callRound("call_n1", "count_lines", JSON.stringify({ path: "src/a.ts" })), okReply], "no-flag");

  await runAgentTurn(collectingIo().io, makeDeps(port, { tools: [probe("12")] }), history, "Now count the lines of a.ts");

  expect(requests).toHaveLength(2);
  expect(structuredCallIds(requests[0]!.messages)).toEqual(["call_r1", "call_r2"]);
  expect(structuredResultIds(requests[0]!.messages)).toEqual(["call_r1", "call_r2"]);
  expect(structuredCallIds(requests[1]!.messages)).toEqual(["call_r1", "call_r2", "call_n1"]);
  expect(requests[0]!.messages.slice(0, restored.length)).toEqual(restored);
  expectHistoryStillStructured(history, restored);
});

/** Five rounds of the same failing call: the last two are refused, the turn stalls and asks for a wrap-up without tools. */
function stallScripts(): Script[] {
  const same = (id: string): Script => callRound(id, "count_lines", JSON.stringify({ path: "src/a.ts" }));
  return [same("s1"), same("s2"), same("s3"), same("s4"), same("s5"), [{ kind: "text_delta", text: "I could not count." }, { kind: "model_end" }]];
}

test.each([
  ["requires-replay", []],
  ["no-flag", ["call_r1", "call_r2"]],
] as const)("wrap-up after a stall (%s): the request without tools carries the restored rounds accordingly", async (replay, restoredIds) => {
  const restored = restoredHistory();
  const history = restoredHistory();
  const { provider: port, requests } = provider(stallScripts(), replay);

  const result = await runAgentTurn(collectingIo().io, makeDeps(port, { tools: [probe("unavailable", true)] }), history, "Now count the lines of a.ts");

  expect(result.finishReason).toBe("no-progress");
  const wrapUp = requests.at(-1);
  // The wrap-up is the one request that carries no tools.
  expect(wrapUp?.tools).toBeUndefined();
  expect(requests.filter((request) => request.tools === undefined)).toHaveLength(1);
  expect(structuredCallIds(wrapUp!.messages).filter((id) => id.startsWith("call_r"))).toEqual([...restoredIds]);
  expect(structuredResultIds(wrapUp!.messages).filter((id) => id.startsWith("call_r"))).toEqual([...restoredIds]);
  // The rounds this turn made stay structured either way.
  expect(structuredCallIds(wrapUp!.messages).filter((id) => !id.startsWith("call_r")).length).toBeGreaterThan(0);
  if (replay === "requires-replay") expectRestoredRoundAsText(wrapUp);
  expectHistoryStillStructured(history, restored);
});

test.each([
  ["requires-replay", []],
  ["no-flag", ["call_r1", "call_r2"]],
] as const)("subagent final round (%s): the submit_result-only request carries the restored rounds accordingly", async (replay, restoredIds) => {
  const restored = restoredHistory();
  const history = restoredHistory();
  const { provider: port, requests } = provider(
    [
      callRound("call_n1", "count_lines", JSON.stringify({ path: "src/a.ts" })),
      callRound("call_n2", "count_lines", JSON.stringify({ path: "src/b.ts" })),
      callRound("submit", SUBMIT_RESULT_TOOL_NAME, JSON.stringify({ status: "partial", summary: "one file counted", result: "12" })),
    ],
    replay,
  );

  const result = await runAgentTurn(
    collectingIo().io,
    makeDeps(port, { tools: [probe("12")], maxRounds: 10, maxToolCalls: 1, subagentBudget: {} }),
    history,
    "Now count the lines of both files",
  );

  expect(result.finishReason).toBe("tool-call-budget");
  const finalRound = requests.at(-1);
  expect(finalRound?.tools?.map((tool) => tool.name)).toEqual([SUBMIT_RESULT_TOOL_NAME]);
  expect(structuredCallIds(finalRound!.messages).filter((id) => id.startsWith("call_r"))).toEqual([...restoredIds]);
  expect(structuredResultIds(finalRound!.messages).filter((id) => id.startsWith("call_r"))).toEqual([...restoredIds]);
  expect(structuredCallIds(finalRound!.messages)).toContain("call_n1");
  if (replay === "requires-replay") expectRestoredRoundAsText(finalRound);
  expectHistoryStillStructured(history, restored);
});
