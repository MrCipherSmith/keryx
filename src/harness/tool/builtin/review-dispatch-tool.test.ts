// Flow 567 (T5): `review_dispatch` spawns every reviewer of the wave through the session's own `spawn_subagent`.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewCommand } from "../../../commands/review";
import type { ReviewerModelBlock } from "../../../review/dispatch-wave";
import { type AgentIO, runAgentTurn } from "../../../commands/agent";
import type { NormalizedEvent, NormalizedRequest, ProviderPort, StreamOptions } from "../../provider/types";
import type { InteractiveTool, InteractiveToolContext } from "./interactive-tools";
import { createSpawnSubagentTool } from "./spawn-subagent-tool";
import { REVIEW_DISPATCH_TOOL, rebindReviewDispatch, reviewDispatchTool, reviewerSpawnInput } from "./review-dispatch-tool";

const ORIGINAL_CWD = process.cwd();
const realLog = console.log;
const realError = console.error;
let root = "";
let pkg = "";

const MODEL: ReviewerModelBlock = {
  tier: "deep",
  tier_reasons: ["complex reviewer"],
  tier_resolution: "discovered",
  model_discovery: { source: "test" },
  provider: "anthropic",
  model: "claude-test",
  routed: true,
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "gd-review-dispatch-tool-"));
  pkg = path.join(root, ".metaproject", "reviews", "r1");
  await mkdir(path.join(pkg, "raw"), { recursive: true });
  process.chdir(root);
  console.log = () => {};
  console.error = () => {};
  process.exitCode = 0;
  await writeFile(path.join(root, "change.diff"), `diff --git a/src/m/a.ts b/src/m/a.ts\n--- a/src/m/a.ts\n+++ b/src/m/a.ts\n@@ -1,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;\n`, "utf8");
  await reviewCommand(["slice", "--diff", "change.diff", "--max-bytes", "30000", "--package", pkg]);
  expect(process.exitCode).toBe(0);
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  process.chdir(ORIGINAL_CWD);
  await rm(root, { recursive: true, force: true });
});

/** A `spawn_subagent` stand-in that, like the host, writes the child's reply to `save_result_to`. */
function fakeSpawn(calls: Array<Record<string, unknown>>): InteractiveTool {
  return {
    definition: { name: "spawn_subagent", description: "fake", inputSchema: { type: "object" }, risk: "delegate" },
    async invoke(input) {
      calls.push(input);
      const task = String(input.task);
      const slices = /\(ids ([^)]*)\)/.exec(task)?.[1]?.split(", ") ?? [];
      const text = `STATUS: DONE\nREVIEW_RESULT: ${JSON.stringify({ reviewer: input.label, status: "DONE", slices, findings: [] })}\n`;
      await writeFile(path.join(root, String(input.save_result_to)), `${text}KERYX_USAGE {}\n`);
      return { output: text, isError: false };
    },
  };
}

test("one call dispatches the wave through spawn_subagent: read-only, slices and input as context, reply saved by the host", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const tool = reviewDispatchTool({ cwd: root, spawnTool: fakeSpawn(calls), resolveModel: async () => ({ model: MODEL, modelClass: "expert" }), wait: async () => {} });
  expect(tool.definition.name).toBe(REVIEW_DISPATCH_TOOL);
  expect(tool.definition.risk).toBe("delegate");

  const out = await tool.invoke({ package: ".metaproject/reviews/r1", reviewers: ["review-logic"] });
  expect(out.isError).toBe(false);
  const result = JSON.parse(out.output) as { schemaVersion: number; package: string; results: Array<{ reviewer: string; status: string }>; notRun: unknown[]; next: { done: boolean } };
  expect(result.schemaVersion).toBe(1);
  expect(result.package).toBe(path.join(".metaproject", "reviews", "r1"));
  expect(result.results.map(({ reviewer, status }) => ({ reviewer, status }))).toEqual([{ reviewer: "review-logic", status: "ok" }]);
  expect(result.notRun).toEqual([]);
  expect(result.next.done).toBe(true);

  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  expect(call).toMatchObject({
    mode: "read_only",
    label: "review-logic",
    save_result_to: ".metaproject/reviews/r1/raw/review-logic-w1.txt",
    max_rounds: 40,
    model_tier: "deep",
    model_class: "expert",
    expected_model: { provider: "anthropic", model: "claude-test" },
  });
  expect(call.context_files).toContain(".metaproject/reviews/r1/inputs/review-logic-w1.json");
  expect((call.context_files as string[]).some((file) => file.startsWith(".metaproject/reviews/r1/slices/"))).toBe(true);
  expect((call.review_wave as { package: string }).package).toBe(".metaproject/reviews/r1");
  expect(await readFile(path.join(pkg, "raw", "review-logic-w1.txt"), "utf8")).toContain("KERYX_USAGE");
});

test("rebindReviewDispatch points review_dispatch at the host's wrapped spawn_subagent", async () => {
  const unwrapped: Array<Record<string, unknown>> = [];
  const inner = fakeSpawn(unwrapped);
  const viaWrapper: Array<Record<string, unknown>> = [];
  // What the ACP host does after the roster is built: replace spawn_subagent with a wrapper around it.
  const wrapped: InteractiveTool = {
    definition: inner.definition,
    async invoke(input, ctx) {
      viaWrapper.push(input);
      return inner.invoke(input, ctx);
    },
  };
  const dispatch = reviewDispatchTool({ cwd: root, spawnTool: inner, resolveModel: async () => ({ model: MODEL }), wait: async () => {} });
  const tools = rebindReviewDispatch([wrapped, dispatch]);
  expect(tools[0]).toBe(wrapped);
  expect(tools[1]).not.toBe(dispatch);
  expect(tools[1]!.definition.name).toBe(REVIEW_DISPATCH_TOOL);

  expect((await tools[1]!.invoke({ package: ".metaproject/reviews/r1", reviewers: ["review-logic"] })).isError).toBe(false);
  expect(viaWrapper.map((call) => call.label)).toEqual(["review-logic"]);

  // No spawn_subagent in the list, or no review_dispatch: unchanged.
  expect(rebindReviewDispatch([dispatch])[0]).toBe(dispatch);
  expect(rebindReviewDispatch([wrapped])).toEqual([wrapped]);
});

test("rebinding keeps what the host wrapped review_dispatch in, and still reaches the wrapped spawn_subagent", async () => {
  const direct: Array<Record<string, unknown>> = [];
  const viaHost: Array<Record<string, unknown>> = [];
  const dispatch = reviewDispatchTool({ cwd: root, spawnTool: fakeSpawn(direct), resolveModel: async () => ({ model: MODEL }), wait: async () => {} });
  // The assistant chat's wrappers copy the tool: a spend limit that may refuse, and a mark on what comes back.
  let refused = false;
  const copied: InteractiveTool = {
    ...dispatch,
    async invoke(input, ctx) {
      if (refused) return { output: "refused: the daily limit is reached", isError: true };
      return { ...(await dispatch.invoke(input, ctx)), untrusted: true };
    },
  };
  const tool = rebindReviewDispatch([fakeSpawn(viaHost), copied])[1]!;
  expect(await tool.invoke({ package: ".metaproject/reviews/r1", reviewers: ["review-logic"] })).toMatchObject({ isError: false, untrusted: true });
  expect(viaHost.map((call) => call.label)).toEqual(["review-logic"]);
  expect(direct).toEqual([]);
  refused = true;
  expect((await tool.invoke({ package: ".metaproject/reviews/r1" })).output).toContain("daily limit");
  expect(viaHost).toHaveLength(1);
});

/** Calls `tool` first and answers with text after its result; `requests` holds what it was sent. */
function callsOnce(tool: string, input: unknown): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  const provider: ProviderPort = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "ollama" } }),
    async *stream(request, opts: StreamOptions): AsyncGenerator<NormalizedEvent> {
      requests.push(request);
      const base = { attemptId: opts.attemptId };
      if (requests.length === 1) {
        yield { ...base, sequence: 0, kind: "tool_call_start", toolCallId: "t1", toolName: tool } as NormalizedEvent;
        yield { ...base, sequence: 1, kind: "tool_call_end", toolCallId: "t1", input: JSON.stringify(input) } as NormalizedEvent;
        yield { ...base, sequence: 2, kind: "model_end" };
        return;
      }
      yield { ...base, sequence: 0, kind: "text_delta", text: "done" };
      yield { ...base, sequence: 1, kind: "model_end" };
    },
  };
  return { provider, requests };
}

describe("a child asks its owner about what the parent's turn asks about", () => {
  for (const [name, input] of [
    ["spawn_subagent", { task: "look around", mode: "read_only", label: "scout" }],
    ["review_dispatch", { package: ".metaproject/reviews/r1", reviewers: ["review-logic"] }],
  ] as const) {
    for (const guarded of [true, false]) {
      test(`${name}, ${guarded ? "in a turn that asks: reading .env is refused" : "in a turn that does not: it is read"}`, async () => {
        await writeFile(path.join(root, ".env"), "KEY=planted-value\n", "utf8");
        const child = callsOnce("read_file", { path: ".env" });
        const spawnTool = createSpawnSubagentTool({
          cwd: root,
          getParentModel: () => ({ providerId: "ollama", modelId: "fake" }),
          makeProvider: () => child.provider,
          getDetectedProviders: () => [{ name: "ollama" }],
        });
        const dispatch = reviewDispatchTool({ cwd: root, spawnTool, resolveModel: async () => ({ model: { tier: "light", tier_reasons: ["simple"], tier_resolution: "session-fallback", model_discovery: {}, inherit: true } }), wait: async () => {} });
        const contexts: Array<InteractiveToolContext | undefined> = [];
        const heard = (tool: InteractiveTool): InteractiveTool => ({ ...tool, invoke: (args, ctx) => { contexts.push(ctx); return tool.invoke(args, ctx); } });
        const asked: string[] = [];
        const io: AgentIO = {
          write: () => {},
          requestApproval: async () => true,
          permissionMode: () => "auto",
          ...(guarded ? { ownerRisk: (tool: string, args: Readonly<Record<string, unknown>>) => { asked.push(tool); return JSON.stringify(args).includes(".env") ? "reads secrets" : undefined; } } : {}),
        };
        await runAgentTurn(io, { provider: callsOnce(name, input).provider, providerId: "ollama", modelId: "fake", tools: [heard(spawnTool), heard(dispatch)], systemInstruction: "sys", idSeq: () => crypto.randomUUID() }, [], "go");

        expect(child.requests.length).toBeGreaterThan(1);
        expect(JSON.stringify(child.requests[1]?.messages).includes("planted-value")).toBe(!guarded);
        if (guarded) expect(asked).toContain("read_file");
        // A reviewer gets that question alone: not the turn's approver, nor Auto mode's own pool of children.
        if (name === "review_dispatch") expect(Object.keys(contexts[0]?.parentGate ?? {})).toEqual(guarded ? ["ownerRisk"] : []);
      });
    }
  }
});

test("a merged or closed pull request is refused before the wave; after_merge runs it", async () => {
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ target: { kind: "pr", ref: "https://github.com/example/project/pull/7" } }), "utf8");
  for (const state of ["MERGED", "CLOSED"]) {
    const calls: Array<Record<string, unknown>> = [];
    const tool = reviewDispatchTool({ cwd: root, spawnTool: fakeSpawn(calls), resolveModel: async () => ({ model: MODEL }), wait: async () => {}, prLookup: async () => ({ exists: true, state }) });
    const input = { package: ".metaproject/reviews/r1", reviewers: ["review-logic"] };
    const refused = await tool.invoke(input);
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain(state === "MERGED" ? "the pull request is merged" : "closed without a merge");
    expect(refused.output).toContain("after_merge: true");
    expect(calls).toEqual([]);
    expect((await tool.invoke({ ...input, after_merge: true })).isError).toBe(false);
    expect(calls).toHaveLength(1);
    await rm(path.join(pkg, "raw", "review-logic-w1.txt"), { force: true });
  }
});

test("a package outside the project, or one with no manifest, is refused without spawning", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const tool = reviewDispatchTool({ cwd: root, spawnTool: fakeSpawn(calls), resolveModel: async () => ({ model: MODEL }) });
  expect((await tool.invoke({ package: "../elsewhere" })).output).toMatch(/outside the project root/);
  expect((await tool.invoke({ package: ".metaproject" })).output).toMatch(/no slices\/manifest\.json/);
  expect((await tool.invoke({})).isError).toBe(true);
  expect(calls).toEqual([]);
});

test("an unrouted model block carries no expected_model; an inherited tier still sets model_tier", () => {
  const input = reviewerSpawnInput({
    reviewer: "review-style",
    wave: 1,
    attempt: 1,
    projectRoot: root,
    packageDir: pkg,
    task: "t",
    inputPath: path.join(pkg, "inputs", "review-style-w1.json"),
    inputFile: ".metaproject/reviews/r1/inputs/review-style-w1.json",
    resultPath: path.join(pkg, "raw", "review-style-w1.txt"),
    resultFile: ".metaproject/reviews/r1/raw/review-style-w1.txt",
    slices: ["slice-01"],
    slicePaths: [path.join(pkg, "slices", "slice-01.diff")],
    sliceFiles: [".metaproject/reviews/r1/slices/slice-01.diff"],
    model: { tier: "light", tier_reasons: ["simple"], tier_resolution: "session-fallback", model_discovery: {}, inherit: true },
    reviewWave: { package: ".metaproject/reviews/r1", pass: "w1" },
  });
  expect(input.model_tier).toBe("light");
  expect(input.expected_model).toBeUndefined();
  expect(input.model_class).toBeUndefined();
  expect(input.context_files).toEqual([".metaproject/reviews/r1/slices/slice-01.diff", ".metaproject/reviews/r1/inputs/review-style-w1.json"]);
});
