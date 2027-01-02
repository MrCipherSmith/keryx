import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describeReasoningEffortSource, ENV_REASONING_EFFORT, resolveReasoningEffortFields, runAgentTurn } from "./agent";
import type { AgentDeps } from "./agent";
import { callRound, collectingIo, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import { loadModelOwnDefaultEffort } from "../harness/routing/reasoning-effort-turn";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import { SUBMIT_RESULT_TOOL_NAME } from "../harness/tool/builtin/submit-result-tool";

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

/** A project dir with one file for `read_file`. */
async function projectWithFile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-model-effort-project-"));
  dirs.push(dir);
  await writeFile(path.join(dir, "a.txt"), "alpha\n");
  return dir;
}

// Review testing-practices F-003: the two rounds besides the main one read the same precedence.
const CASES = [
  { source: "global", expected: "high" },
  { source: "session", expected: "low" },
] as const;

test("the no-progress wrap-up asks for the model's own default over a global level, and for a session level over it", async () => {
  const modelProfileDir = await storeWithDefaults({ m: "high" });
  const dir = await projectWithFile();
  for (const { source, expected } of CASES) {
    const same = (id: string) => callRound(id, "read_file", JSON.stringify({ path: "a.txt" }));
    const { provider, requests } = scriptedProvider([same("s1"), same("s2"), same("s3"), same("s4"), same("s5"), okReply], { exhausted: "empty" });
    const deps = makeDeps(provider, { tools: builtinReadOnlyTools(dir), maxRounds: 10, modelProfileDir, reasoningEffort: "low", reasoningEffortSource: source });
    const result = await runAgentTurn(collectingIo().io, deps, [], "work");
    expect(result.finishReason).toBe("no-progress");
    const wrapUp = requests.at(-1)!;
    expect(wrapUp.tools).toBeUndefined();
    expect(wrapUp.options?.reasoning).toBe(expected);
  }
});

test("a subagent's submit_result final round asks for the model's own default over a global level, and for a session level over it", async () => {
  const modelProfileDir = await storeWithDefaults({ m: "high" });
  const dir = await projectWithFile();
  for (const { source, expected } of CASES) {
    const { provider, requests } = scriptedProvider(
      [
        callRound("r", "read_file", JSON.stringify({ path: "a.txt" })),
        callRound("submit", SUBMIT_RESULT_TOOL_NAME, JSON.stringify({ status: "partial", summary: "done", result: "ok" })),
      ],
      { exhausted: "empty" },
    );
    const deps = makeDeps(provider, {
      tools: builtinReadOnlyTools(dir),
      maxRounds: 10,
      maxToolCalls: 1,
      subagentBudget: {},
      modelProfileDir,
      reasoningEffort: "low",
      reasoningEffortSource: source,
    });
    const result = await runAgentTurn(collectingIo().io, deps, [], "work");
    expect(result.finishReason).toBe("tool-call-budget");
    const finalRound = requests.at(-1)!;
    expect(finalRound.tools?.map((tool) => tool.name)).toEqual([SUBMIT_RESULT_TOOL_NAME]);
    expect(finalRound.options?.reasoning).toBe(expected);
  }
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

// Review architecture-w2 F-002: one rule. The request path (the host's fields, then the loop's own profile) and the view path
// (`describeReasoningEffortSource` over the model's own default) give the same level over the same inputs.
test("the request a turn sends and the level a view names agree on every tier combination", async () => {
  const withDefault = await storeWithDefaults({ m: "high" });
  const withoutDefault = await storeWithDefaults({});
  for (const modelProfileDir of [withDefault, withoutDefault]) {
    for (const sessionOverride of [undefined, "off", "low"]) {
      for (const env of [{}, { [ENV_REASONING_EFFORT]: "minimal" }]) {
        for (const globalEffort of [undefined, "medium"]) {
          const sent = await reasoningOf({ modelProfileDir, ...resolveReasoningEffortFields({ env, sessionOverride, globalEffort }) });
          const modelDefault = loadModelOwnDefaultEffort({ providerId: "scripted", modelId: "m", dir: modelProfileDir });
          const shown = describeReasoningEffortSource({ env, sessionOverride, globalEffort, modelDefault }).effort;
          expect({ sessionOverride, env, globalEffort, withDefault: modelProfileDir === withDefault, sent }).toEqual({
            sessionOverride, env, globalEffort, withDefault: modelProfileDir === withDefault, sent: shown === "off" ? undefined : shown });
        }
      }
    }
  }
});
