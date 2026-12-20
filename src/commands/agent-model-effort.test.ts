import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describeReasoningEffortSource, ENV_REASONING_EFFORT, resolveReasoningEffortFields, runAgentTurn } from "./agent";
import type { AgentDeps } from "./agent";
import { collectingIo, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";
import { setModelCapabilityField } from "../harness/routing/model-profile";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function storeWithDefaults(defaults: Record<string, "low" | "high">): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-model-effort-"));
  dirs.push(dir);
  for (const [modelId, value] of Object.entries(defaults)) {
    await setModelCapabilityField("scripted", modelId, { path: "reasoning.defaultEffort", value }, dir);
  }
  return dir;
}

async function reasoningOf(extra: Partial<AgentDeps>): Promise<string | undefined> {
  const { provider, requests } = scriptedProvider([okReply]);
  await runAgentTurn(collectingIo().io, makeDeps(provider, extra), [], "hello");
  return requests[0]?.options?.reasoning;
}

test("the model's own default replaces an env/global effort in the request", async () => {
  const modelProfileDir = await storeWithDefaults({ m: "high" });
  expect(await reasoningOf({ modelProfileDir, reasoningEffort: "low", reasoningEffortSource: "env" })).toBe("high");
  expect(await reasoningOf({ modelProfileDir, reasoningEffort: "off", reasoningEffortSource: "default" })).toBe("high");
});

test("a session /reasoning level outranks the model's default", async () => {
  const modelProfileDir = await storeWithDefaults({ m: "high" });
  expect(await reasoningOf({ modelProfileDir, reasoningEffort: "low", reasoningEffortSource: "session" })).toBe("low");
});

test("a model switch (same deps shape, other model id) takes the new model's default", async () => {
  const modelProfileDir = await storeWithDefaults({ m: "high", n: "low" });
  const host = { modelProfileDir, reasoningEffort: "medium", reasoningEffortSource: "global" as const };
  expect(await reasoningOf({ ...host, modelId: "m" })).toBe("high");
  expect(await reasoningOf({ ...host, modelId: "n" })).toBe("low");
  expect(await reasoningOf({ ...host, modelId: "other" })).toBe("medium");
});

test("with no model default the request is what the host resolved (and absent stays absent)", async () => {
  const modelProfileDir = await storeWithDefaults({});
  expect(await reasoningOf({ modelProfileDir, reasoningEffort: "medium", reasoningEffortSource: "global" })).toBe("medium");
  expect(await reasoningOf({ modelProfileDir })).toBeUndefined();
});

test("describeReasoningEffortSource: the model tier sits right after the session override", () => {
  const env = { [ENV_REASONING_EFFORT]: "low" };
  expect(describeReasoningEffortSource({ env, globalEffort: "medium", modelDefault: "high" })).toEqual({ effort: "high", source: "model" });
  expect(describeReasoningEffortSource({ env, sessionOverride: "max", modelDefault: "high" })).toEqual({ effort: "max", source: "session" });
  expect(describeReasoningEffortSource({ env, modelDefault: undefined })).toEqual({ effort: "low", source: "env" });
  expect(describeReasoningEffortSource({ env: {}, modelDefault: "nope" })).toEqual({ effort: "off", source: "default" });
});

test("resolveReasoningEffortFields pairs the resolved level with its tier", () => {
  expect(resolveReasoningEffortFields({ env: {}, sessionOverride: "low" })).toEqual({ reasoningEffort: "low", reasoningEffortSource: "session" });
  expect(resolveReasoningEffortFields({ env: {}, globalEffort: "medium" })).toEqual({ reasoningEffort: "medium", reasoningEffortSource: "global" });
  expect(resolveReasoningEffortFields({ env: {} })).toEqual({ reasoningEffort: "off", reasoningEffortSource: "default" });
});
