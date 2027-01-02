import { expect, test } from "bun:test";
import { buildAgentSystemInstruction, runAgentTurn, type AgentDeps } from "./agent";
import { callRound, collectingIo, makeDeps, okReply, scriptedProvider, type Script } from "./agent.test-helpers";
import {
  GENERAL_INSTRUCTION_END,
  GENERAL_INSTRUCTION_START,
  isSmallModel,
  MORE_TOOLS,
  shortInstruction,
  SMALL_MODEL_THINKING_CHARS,
  smallModelOutputTokens,
} from "./small-model";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage } from "../harness/provider/types";

const CORE = ["read_file", "list_dir", "search_code", "shell_exec", "shell_task_wait", "shell_task_output", "ask_user", "edit_file"];
const OTHER = ["web_fetch", "web_search", "graph_symbol", "plan_set", "plan_update", "plan_get", "spawn_subagent", "bus_list"];

function roster(names: readonly string[], ran: string[] = []): InteractiveTool[] {
  return names.map((name) => ({
    definition: { name, description: `does ${name}`, inputSchema: { type: "object" }, risk: "read" },
    invoke: async () => {
      ran.push(name);
      return { output: `${name} result ${ran.length}`, isError: false };
    },
  }));
}

function local(scripts: Script[], model: { window: number; parameters?: number }) {
  const { provider, requests } = scriptedProvider(scripts);
  Object.assign(provider, {
    servedWindow: { current: () => model.window, parameters: () => model.parameters, refresh: async () => {} } satisfies NonNullable<AgentDeps["provider"]["servedWindow"]>,
  });
  return { provider, sent: () => requests.map((r) => (r.tools ?? []).map((t) => t.name)), requests };
}

test("a model is small by its window or its size, only on a local server, and the operator has the last word", () => {
  expect(isSmallModel({ window: 32_768, parameters: 35e9 }, {})).toBe(true);
  expect(isSmallModel({ window: 262_144, parameters: 4.2e9 }, {})).toBe(true);
  expect(isSmallModel({ window: 131_072, parameters: 35e9 }, {})).toBe(false);
  expect(isSmallModel({ window: 131_072, parameters: undefined }, {})).toBe(false);
  expect(isSmallModel(undefined, {})).toBe(false);
  expect(isSmallModel(undefined, { KERYX_SMALL_MODEL: "on" })).toBe(true);
  expect(isSmallModel({ window: 4096, parameters: 1e9 }, { KERYX_SMALL_MODEL: " OFF " })).toBe(false);
  expect(isSmallModel({ window: 4096, parameters: 1e9 }, { KERYX_SMALL_MODEL: "maybe" })).toBe(true);
});

test("the reply limit follows a small window, unless the operator chose one", () => {
  expect(smallModelOutputTokens(8192, 8192, 32_768)).toBe(8192);
  expect(smallModelOutputTokens(8192, 8192, 16_384)).toBe(4096);
  expect(smallModelOutputTokens(6000, 8192, 16_384)).toBe(6000);
  expect(smallModelOutputTokens(8192, 8192, undefined)).toBe(8192);
});

test("the short instruction replaces the general part and keeps what was added around it", () => {
  const full = `first\n${buildAgentSystemInstruction("PROJECT ORIENTATION", { clientReturnsRunResults: true })}\nlast`;
  expect(full.split(GENERAL_INSTRUCTION_START)).toHaveLength(2);
  expect(full.split(GENERAL_INSTRUCTION_END)).toHaveLength(2);
  const short = shortInstruction(full);
  expect(short.length).toBeLessThan(full.length / 3);
  for (const kept of ["first\n", "PROJECT ORIENTATION", "Agent conduct (mandatory", "\nlast"]) expect(short).toContain(kept);
  expect(short).not.toContain("workspace_create");
  const rule = "- In the Keryx desktop, a shell code block";
  expect(full).toContain(rule);
  expect(shortInstruction(full, [full.slice(full.indexOf(rule), full.indexOf("\n", full.indexOf(rule)) + 1)])).toContain(rule);
  expect(shortInstruction("a subagent's own instruction")).toBe("a subagent's own instruction");
});

test("a small model starts with the basic tools, adds one by name and keeps it in the next turn", async () => {
  const ran: string[] = [];
  const { provider, sent, requests } = local(
    [callRound("1", MORE_TOOLS, JSON.stringify({ names: ["web_fetch", "nope"] })), callRound("2", "web_fetch", "{}"), okReply, okReply],
    { window: 32_768 },
  );
  const { io, system } = collectingIo();
  const deps = makeDeps(provider, { tools: roster([...OTHER, ...CORE], ran), systemInstruction: buildAgentSystemInstruction() });
  const history: NormalizedMessage[] = [];
  await runAgentTurn(io, deps, history, "first");
  await runAgentTurn(io, deps, history, "second");
  expect(sent()[0]).toEqual([...CORE, MORE_TOOLS]);
  for (const later of sent().slice(1)) expect(later).toEqual([...CORE, MORE_TOOLS, "web_fetch"]);
  // Naming the same tools every time keeps the start of the request, which a local server has already read.
  expect(requests[1]?.tools?.slice(0, CORE.length + 1)).toEqual(requests[0]?.tools);
  expect(ran).toEqual(["web_fetch"]);
  const answer = JSON.stringify(history);
  expect(answer).toContain("You can now call: web_fetch.");
  expect(answer).toContain("There is no tool named nope.");
  expect(requests[0]?.systemInstruction).toContain("Take one small step at a time");
  expect(requests[3]?.systemInstruction).toContain("Take one small step at a time");
  expect(system.join("").match(/\[small model\]/g)).toHaveLength(1);
});

test("a tool that is only named can be called at once: it runs and is sent from then on", async () => {
  const ran: string[] = [];
  const { provider, sent } = local([callRound("1", "graph_symbol", "{}"), okReply], { window: 262_144, parameters: 4e9 });
  await runAgentTurn(collectingIo().io, makeDeps(provider, { tools: roster([...CORE, ...OTHER], ran) }), [], "go");
  expect(ran).toEqual(["graph_symbol"]);
  expect(sent()[1]).toContain("graph_symbol");
});

test("a set someone chose, a child and a large model get what they have always had", async () => {
  const all = [...CORE, ...OTHER];
  const chosen = local([okReply], { window: 32_768 });
  await runAgentTurn(collectingIo().io, makeDeps(chosen.provider, { tools: roster(["read_file", "web_fetch"]) }), [], "go");
  expect(chosen.sent()).toEqual([["read_file", "web_fetch"]]);

  const child = local([okReply], { window: 32_768 });
  await runAgentTurn(collectingIo().io, makeDeps(child.provider, { tools: roster(all), subagentBudget: { advisoryToolCalls: 5 } }), [], "go");
  expect(child.sent()[0]).toEqual(all);

  const instruction = buildAgentSystemInstruction();
  const large = local([okReply], { window: 131_072, parameters: 35e9 });
  await runAgentTurn(collectingIo().io, makeDeps(large.provider, { tools: roster(all), systemInstruction: instruction }), [], "go");
  expect(large.sent()[0]).toEqual(all);
  expect(large.requests[0]?.systemInstruction).toContain(instruction);
});

test("a small model that only thinks is stopped and asked for a step; a large one is left alone", async () => {
  const thinking: Script = [
    ...Array.from({ length: 200 }, (_, i) => ({ kind: "reasoning_delta" as const, text: `Maybe option ${i * 7919} is better than ${i * 104_729}? ${"x".repeat(i % 7)} Let me weigh ${i}. ` + `and again ${i * i * 31} against ${i * 17}; ` })),
    { kind: "text_delta", text: "late answer" },
    { kind: "model_end" },
  ];
  const chars = thinking.reduce((sum, event) => sum + (event.kind === "reasoning_delta" ? (event.text ?? "").length : 0), 0);
  expect(chars).toBeGreaterThan(SMALL_MODEL_THINKING_CHARS);

  const small = local([thinking, okReply], { window: 32_768 });
  const { io, system } = collectingIo();
  const history: NormalizedMessage[] = [];
  await runAgentTurn(io, makeDeps(small.provider), history, "go");
  expect(small.requests).toHaveLength(2);
  expect(system.join("")).toContain("[thinking]");
  expect(JSON.stringify(small.requests[1]?.messages)).toContain("you thought for too long without acting");
  expect(JSON.stringify(history)).not.toContain("late answer");

  const large = local([thinking, okReply], { window: 131_072, parameters: 35e9 });
  await runAgentTurn(collectingIo().io, makeDeps(large.provider), [], "go");
  expect(large.requests).toHaveLength(1);
});
