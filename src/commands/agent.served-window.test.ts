// A local server loads a model with its own window, often far below the model's maximum. A longer
// prompt is refused or, worse, cut without a word, so the turn asks the server first and does not
// send a request that cannot fit.

import { expect, test } from "bun:test";
import { agentContextWindow, runAgentTurn, type AgentDeps } from "./agent";
import { collectingIo, makeDeps, okReply, scriptedProvider, type Script } from "./agent.test-helpers";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage } from "../harness/provider/types";

function tool(name: string, descriptionChars: number): InteractiveTool {
  return {
    definition: { name, description: "d".repeat(descriptionChars), inputSchema: { type: "object" }, risk: "read" },
    invoke: async () => ({ output: "ok", isError: false }),
  };
}

/** A provider whose server says `windows[n]` at the nth turn, and loads the model when `loads`. */
function served(windows: (number | undefined)[], options: { scripts?: Script[]; loads?: boolean } = {}) {
  const { provider, requests } = scriptedProvider(options.scripts ?? [okReply]);
  let current: number | undefined;
  let turn = 0;
  Object.assign(provider, {
    servedWindow: {
      current: () => current,
      refresh: async (_model: string, refreshOptions?: { onLoad?: () => void }) => {
        if (options.loads === true) refreshOptions?.onLoad?.();
        current = windows[Math.min(turn++, windows.length - 1)];
      },
    } satisfies NonNullable<AgentDeps["provider"]["servedWindow"]>,
  });
  return { provider, requests };
}

test("instructions and tools over the window: nothing is sent, and the message says what to change", async () => {
  const { provider, requests } = served([4096], { loads: true });
  const { io, system } = collectingIo();
  const deps = makeDeps(provider, { tools: [tool("a", 10_000), tool("b", 10_000)] });
  const result = await runAgentTurn(io, deps, [], "fix the tests");
  const text = system.join("");
  expect(requests).toHaveLength(0);
  expect(result.finishReason).toBe("interrupted");
  expect(result.providerError?.kind).toBe("context_overflow");
  expect(text).toContain("[model] Loading m on the local server.");
  expect(text).toContain("2 tools take about 5");
  expect(text).toContain("loaded m with a context of 4096 tokens");
  expect(text).toContain("OLLAMA_CONTEXT_LENGTH=32768");
  expect(text).toContain("--allow-tools");
});

test("a message too long for the window is not sent either", async () => {
  const { provider, requests } = served([4096]);
  const { io, system } = collectingIo();
  await runAgentTurn(io, makeDeps(provider), [], "x".repeat(20_000));
  expect(requests).toHaveLength(0);
  expect(system.join("")).toContain("It was not sent.");
});

test("the next turn asks again: after a restart with a larger window the same session goes on", async () => {
  const { provider, requests } = served([4096, 32_768]);
  const { io, system } = collectingIo();
  const deps = makeDeps(provider, { tools: [tool("a", 20_000)] });
  const history: NormalizedMessage[] = [];
  await runAgentTurn(io, deps, history, "first");
  expect(requests).toHaveLength(0);
  await runAgentTurn(io, deps, history, "second");
  expect(requests).toHaveLength(1);
  expect(system.join("")).not.toContain("[context]");
});

test("tools that leave little room: one warning a session, and the request is sent", async () => {
  const { provider, requests } = served([8192]);
  const { io, system } = collectingIo();
  const deps = makeDeps(provider, { tools: [tool("a", 18_000)] });
  const history: NormalizedMessage[] = [];
  await runAgentTurn(io, deps, history, "first");
  await runAgentTurn(io, deps, history, "second");
  expect(requests).toHaveLength(2);
  expect(system.join("").match(/Little room for work/g)).toHaveLength(1);
});

test("the server's figure wins over an older probe and over a larger profile; unknown changes nothing", async () => {
  const { provider, requests } = served([4096]);
  const deps = makeDeps(provider, { contextWindow: 262_144 });
  expect(agentContextWindow(deps)).toBe(262_144);
  await runAgentTurn(collectingIo().io, deps, [], "hi");
  expect(agentContextWindow(deps)).toBe(4096);

  const silent = served([undefined]);
  const silentDeps = makeDeps(silent.provider, { tools: [tool("a", 100_000)] });
  await runAgentTurn(collectingIo().io, silentDeps, [], "hi");
  expect(silent.requests).toHaveLength(1);
  expect(requests).toHaveLength(1);
});

test("an abort while the server loads the model ends the turn without a request", async () => {
  const controller = new AbortController();
  const { provider, requests } = scriptedProvider([okReply]);
  Object.assign(provider, { servedWindow: { current: () => undefined, refresh: async () => controller.abort() } });
  await runAgentTurn(collectingIo().io, makeDeps(provider), [], "hi", { signal: controller.signal });
  expect(requests).toHaveLength(0);
});

test("an overflow the server does report is not blamed on the account", async () => {
  const message =
    "Ollama API returned HTTP 400: the prompt is longer than the context length currently available to the model; shorten the prompt";
  const { provider } = scriptedProvider([[{ kind: "provider_error", error: { kind: "invalid_request", retryable: false, message } }]]);
  const { io, system } = collectingIo();
  await runAgentTurn(io, makeDeps(provider), [], "hi");
  const text = system.join("");
  expect(text).toContain("prompt is longer than the context length");
  expect(text).toContain("/compact");
  expect(text).not.toContain("/connect");
});
