import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { runAgentTurn } from "../../commands/agent";
import { callRound, okReply, scriptedProvider } from "../../commands/agent.test-helpers";
import type { ReviewAgentAdapterRequest } from "./types";
import type { ExternalBridgeRequest } from "./external-adapter";
import {
  createKeryxExternalBridgeTools,
  KERYX_EXTERNAL_BRIDGE_TOOL_NAMES,
  runKeryxExternalWorker,
} from "../../commands/review-agents-runtime/keryx-general-worker";
import { scopedProviderCredentials } from "../../commands/review-agents-runtime/keryx-general-worker-entry";
import { createRequestBudget } from "../request-budget";

function request(signal: AbortSignal): ReviewAgentAdapterRequest {
  return {
    runId: "run-1", dispatchId: "general-1", taskId: "task-1", task: "Review authentication boundaries", attempt: 1,
    revision: "deadbeef", entity: "review-coordinator", role: "coordinator", scopeIds: ["auth"], depth: 1, signal,
    limits: { elapsedMs: 60_000, modelRoundsDefault: 10, modelRoundsMax: 20, toolCallsMax: 40, maxChildLaunches: 8 },
  };
}

test("dedicated worker exposes only scoped bridge tools and consolidates a soldier result", async () => {
  const spawn = { taskId: "auth-worker", task: "inspect auth", attempt: 1, entity: "review-worker", role: "worker" as const, adapterId: "native" };
  const scripted = scriptedProvider([
    callRound("call-1", "review_agents_bridge_spawn", JSON.stringify(spawn)).flatMap(event =>
      event.kind === "model_end" ? [{ ...event, kind: "usage_update" as const, usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 5 } }, event] : [event]),
    okReply.map((event) => event.kind === "text_delta" ? { ...event, text: "one consolidated finding" } : event),
  ]);
  const calls: ExternalBridgeRequest[] = [];
  const bridge = {
    async invoke(next: ExternalBridgeRequest) {
      calls.push(next);
      return { ok: true as const, value: { ok: true, dispatchId: "soldier-1" } };
    },
  };
  const signal = new AbortController().signal;
  const result = await runKeryxExternalWorker({
    request: request(signal), provider: scripted.provider, providerId: "scripted", modelId: "test", bridge, signal,
  });
  expect(result.content).toBe("one consolidated finding");
  expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 10, totalTokens: 30, cacheReadTokens: 5, partial: true });
  expect(calls).toEqual([{ operation: "spawn", input: spawn }]);
  expect(scripted.requests[0]?.tools?.map((tool) => tool.name)).toEqual([...KERYX_EXTERNAL_BRIDGE_TOOL_NAMES]);
  expect(scripted.requests[0]?.tools?.some((tool) => ["shell_exec", "spawn_subagent", "use_tool", "review_agents_start"].includes(tool.name))).toBe(false);
});

test("worker reports each provider request before a later request fails", async () => {
  const receipt = { inputTokens: 36, outputTokens: 4, cost: { amount: 0.012, currency: "USD" } };
  const scripted = scriptedProvider([
    [...callRound("read", "review_agents_bridge_status", '{"dispatchId":"child"}').slice(0, -1),
      { kind: "usage_update", usage: receipt }, { kind: "model_end" }],
    [{ kind: "provider_error", error: { kind: "authentication", retryable: false, message: "fixture denied" } }],
  ]);
  const signal = new AbortController().signal;
  const observations: unknown[] = [];
  await expect(runKeryxExternalWorker({
    request: request(signal), provider: scripted.provider, providerId: "scripted", modelId: "test", signal,
    bridge: { invoke: async () => ({ ok: true, value: {} }) },
    observeRequest: (number, usage) => observations.push([number, usage]),
  })).rejects.toThrow("provider attempt did not complete cleanly");
  expect(observations).toEqual([[1, undefined], [1, { ...receipt, totalTokens: 40 }], [2, undefined]]);
});

test("the dedicated reviewer cannot start a second provider call after its reported overshoot", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "keryx-dedicated-budget-test-"));
  try {
    const budget = createRequestBudget(directory, 25)!;
    const receipt = { inputTokens: 36, outputTokens: 4, cost: { amount: 0.012, currency: "USD" } };
    const scripted = scriptedProvider([
      [...callRound("read", "review_agents_bridge_status", '{"dispatchId":"child"}').slice(0, -1),
        { kind: "usage_update", usage: receipt }, { kind: "model_end" }],
      okReply,
    ]);
    const signal = new AbortController().signal;
    const observations: unknown[] = [];
    await expect(runKeryxExternalWorker({
      request: request(signal), provider: scripted.provider, providerId: "scripted", modelId: "test", signal,
      bridge: { invoke: async () => ({ ok: true, value: {} }) }, budgetFile: budget.file,
      observeRequest: (number, usage) => observations.push([number, usage]),
    })).rejects.toThrow();
    expect(scripted.requests).toHaveLength(1);
    expect(observations).toEqual([[1, undefined], [1, { ...receipt, totalTokens: 40 }]]);
    expect(budget.reportedTokens()).toBe(40);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("bridge spawn schema rejects host-only reserve selection and nested coordinators", () => {
  const tools = createKeryxExternalBridgeTools({ invoke: async () => ({ ok: true, value: {} }) });
  const schema = tools.find((tool) => tool.definition.name === "review_agents_bridge_spawn")?.definition.inputSchema as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.budgetClass).toBeUndefined();
  expect(schema.properties.parentDispatchId).toBeUndefined();
  expect(schema.properties.authorityRef).toBeUndefined();
  expect(schema.properties.role).toEqual({ type: "string", enum: ["worker", "scout", "validator"] });
});

test("reviewer shell and file-write requests cannot reach a process or bridge operation", async () => {
  const scripted = scriptedProvider([
    callRound("escape", "shell_exec", JSON.stringify({ command: "keryx review agents start" })),
    callRound("write", "write_file", JSON.stringify({ path: "usage.sqlite", content: "reset budget" })),
    okReply.map((event) => event.kind === "text_delta" ? { ...event, text: "finished without escape" } : event),
  ]);
  let bridgeCalls = 0;
  const signal = new AbortController().signal;
  const result = await runKeryxExternalWorker({
    request: request(signal), provider: scripted.provider, providerId: "scripted", modelId: "test",
    bridge: { invoke: async () => { bridgeCalls += 1; return { ok: true, value: {} }; } }, signal,
  });
  expect(result.content).toBe("finished without escape");
  expect(bridgeCalls).toBe(0);
});

test("partial text followed by provider authentication failure never becomes a completed review", async () => {
  const scripted = scriptedProvider([[
    { kind: "text_delta", text: "partial finding that must not persist" },
    { kind: "provider_error", error: { kind: "authentication", retryable: false, message: "unauthorized" } },
  ]]);
  const signal = new AbortController().signal;
  await expect(runKeryxExternalWorker({
    request: request(signal), provider: scripted.provider, providerId: "scripted", modelId: "test",
    bridge: { invoke: async () => ({ ok: true, value: {} }) }, signal,
  })).rejects.toThrow("provider attempt did not complete cleanly");
});

test("worker projects only the selected provider credential from auth storage", () => {
  const configDir = mkdtempSync(path.join(tmpdir(), "keryx-review-agents-auth-scope-"));
  try {
    writeFileSync(path.join(configDir, "auth.json"), JSON.stringify({
      apiKeys: { ANTHROPIC_API_KEY: "anthropic-secret", OPENAI_API_KEY: "openai-secret" },
      oauthGrants: { grok: { method: "device-code", access: "grok-access", obtainedAt: "2026-11-05T00:00:00.000Z" } },
    }), { mode: 0o600 });
    expect(scopedProviderCredentials("anthropic", configDir)).toEqual({ ANTHROPIC_API_KEY: "anthropic-secret" });
    expect(scopedProviderCredentials("openai", configDir)).toEqual({ OPENAI_API_KEY: "openai-secret" });
    expect(scopedProviderCredentials("grok", configDir)).toEqual({ XAI_API_KEY: "grok-access" });
    expect(scopedProviderCredentials("openai-codex", configDir)).toEqual({});
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

// Flow 550 (review testing-practices-w1 F-003, mutant M3-DEC-1): the provider the worker's turn runs on still says what
// `/reasoning` would ask of it. The turn is stopped at its start, since only the provider it is handed matters here.
test("the provider the worker hands its turn keeps the inner provider's reasoningEffortSent", async () => {
  const asked: [string, string][] = [];
  const inner = {
    ...scriptedProvider([]).provider,
    reasoningEffortSent: (modelId: string, level: string) => {
      asked.push([modelId, level]);
      return { kind: "sent" as const, level: "high" as const };
    },
  };
  let handed: Parameters<typeof runAgentTurn>[1] | undefined;
  // The worker's own turn seam: the turn is stopped at its start, after it was handed its provider.
  const runTurn: typeof runAgentTurn = async (_io, deps) => {
    handed = deps;
    throw new Error("stopped at the turn's start");
  };
  const signal = new AbortController().signal;
  await expect(runKeryxExternalWorker({
    request: request(signal), provider: inner, providerId: "scripted", modelId: "test", signal,
    bridge: { invoke: async () => ({ ok: true, value: {} }) }, runTurn,
  })).rejects.toThrow("stopped at the turn's start");
  expect(handed?.provider.reasoningEffortSent?.("model-x", "max")).toEqual({ kind: "sent", level: "high" });
  expect(asked).toEqual([["model-x", "max"]]);
});
