// Asking a slow job again and again with the same answer is waiting, not going in circles.
import { expect, test } from "bun:test";
import { runAgentTurn } from "./agent";
import { callRound, collectingIo, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";

function shell(output: string): InteractiveTool {
  return {
    definition: { name: "shell_exec", description: "run", inputSchema: { type: "object" }, risk: "shell" },
    invoke: async () => ({ output, isError: false }),
  };
}
const status: InteractiveTool = {
  definition: { name: "ci_status", description: "status", inputSchema: { type: "object" }, risk: "read" },
  invoke: async () => ({ output: "in progress", isError: false }),
};

test("thirty waits with one unchanged answer do not end the turn", async () => {
  const rounds = Array.from({ length: 30 }, (_, i) => callRound(`c${i}`, "shell_exec", JSON.stringify({ command: "sleep 30 && gh run view 1" })));
  const { provider, requests } = scriptedProvider([...rounds, okReply]);
  const { io, system } = collectingIo();
  io.permissionMode = () => "auto";
  await runAgentTurn(io, makeDeps(provider, { tools: [shell("in progress")], maxRounds: 100 }), [], "wait for the build");
  expect(requests).toHaveLength(31);
  expect(system.join("")).not.toContain("[repeat]");
});

test("a wait lets the same question be asked again", async () => {
  const rounds = Array.from({ length: 20 }, (_, i) =>
    i % 2 === 0 ? callRound(`s${i}`, "shell_exec", JSON.stringify({ command: "sleep 30" })) : callRound(`q${i}`, "ci_status", "{}"));
  const { provider, requests } = scriptedProvider([...rounds, okReply]);
  const { io, system } = collectingIo();
  io.permissionMode = () => "auto";
  await runAgentTurn(io, makeDeps(provider, { tools: [shell(""), status], maxRounds: 100 }), [], "wait for the build");
  expect(requests).toHaveLength(21);
  expect(system.join("")).not.toContain("[repeat]");
});

test("the same question without a wait still ends the turn", async () => {
  const rounds = Array.from({ length: 30 }, (_, i) => callRound(`q${i}`, "ci_status", "{}"));
  const { provider, requests } = scriptedProvider([...rounds, okReply]);
  await runAgentTurn(collectingIo().io, makeDeps(provider, { tools: [status], maxRounds: 100 }), [], "wait for the build");
  expect(requests.length).toBeLessThan(10);
});
