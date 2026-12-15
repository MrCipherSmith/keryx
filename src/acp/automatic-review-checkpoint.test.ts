import { expect, test } from "bun:test";
import { autoReviewRequestBudget, checkpointReviewProvider, type AutoReviewCheckpoint } from "./automatic-review-checkpoint";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";

test("a bounded Auto request is not sent to the Codex subscription route", async () => {
  const run = {
    settings: { mode: "auto", maxTokens: 10000 },
    progress: { startedAt: Date.now(), lastDecision: "running", counters: { requests: 0, tokens: 0, inputTokens: 0, outputTokens: 0 } },
  } as unknown as AutoReviewCheckpoint;
  let calls = 0;
  const provider = {
    describe: () => ({ descriptor: { providerId: "openai-codex" }, capabilities: {} }),
    async *stream() { calls++; },
  } as unknown as ProviderPort;
  const request: NormalizedRequest = { providerId: "openai-codex", modelId: "test", systemInstruction: "", messages: [],
    budget: { maxOutputTokens: 100, runReservation: 100 }, stream: true, requestId: "1", parentRunId: "run" };
  const wrapped = checkpointReviewProvider(provider, run, { save() {}, observe: async () => {}, budget: autoReviewRequestBudget(run, () => {}) });
  await expect(async () => { for await (const _ of wrapped.stream(request, { attemptId: "1" })) {} }).toThrow(/output.*limit/i);
  expect(calls).toBe(0);
  expect(run.progress.reservedTokens ?? 0).toBe(0);
});


import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { autoReviewSpawnBudget } from "./automatic-review-checkpoint";

test("wave shares follow assigned files rather than attachments", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "weights-"));
  try {
    const dir = path.join(root, "pkg");
    await mkdir(path.join(dir, "slices"), { recursive: true });
    await writeFile(path.join(dir, "plan.json"), "{}");
    await writeFile(path.join(dir, "slices/manifest.json"), JSON.stringify({ slices: [
      { id: "a", files: ["a.ts"] }, { id: "b", files: Array.from({ length: 9 }, (_, i) => `${i}.ts`) },
    ] }));
    const inputs = ["one", "two"].map(name => ({ save_result_to: path.join(dir, "raw", `${name}-w1.txt`), context_files: ["diff"] }));
    await writeFile(path.join(dir, "desktop-dispatch.json"), JSON.stringify({ modelRouting: inputs.map((input, i) => ({ result: input.save_result_to, assignmentKey: String(i), slices: [i ? "b" : "a"] })) }));
    const run = { package: { dir }, settings: { maxTokens: 10000 }, progress: { startedAt: Date.now(), lastDecision: "running", counters: { tokens: 0 }, planRevision: null } } as unknown as AutoReviewCheckpoint;
    const budget = autoReviewRequestBudget(run, () => {});
    const shares: number[] = [];
    const child = { invoke: async (_input: unknown, ctx: { autoReviewChildProvider: (p: ProviderPort) => ProviderPort }) => {
      const provider = { describe: () => ({ descriptor: { providerId: "test" }, capabilities: {} }), async *stream(request: NormalizedRequest) { shares.push(request.budget.runReservation ?? 0); } } as unknown as ProviderPort;
      const request = { providerId: "test", modelId: "test", systemInstruction: "", messages: [], budget: { maxOutputTokens: 9000, runReservation: 9000 }, stream: true, requestId: "1", parentRunId: "run" } as NormalizedRequest;
      for await (const _ of ctx.autoReviewChildProvider(provider).stream(request, { attemptId: "1" })) {}
      return { output: "ok" };
    } };
    const spawn = autoReviewSpawnBudget(run, budget, () => {}, undefined, root);
    spawn.prepare(inputs);
    for (const input of inputs) await spawn.invoke(child as never, input, {} as never);
    expect(shares).toEqual([1000, 9000]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("manual writers cannot claim an Auto destination after its lease is released", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "auto-owner-"));
  try {
    const dir = path.join(root, ".metaproject/reviews/pkg");
    const raw = path.join(dir, "raw");
    await mkdir(raw, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ automatic: true, status: "draft" }));
    const file = path.join(raw, "review-logic-w1.txt");
    const { ownNativeAssignmentResult } = await import("../harness/tool/builtin/spawn-subagent-tool");
    const owner = await ownNativeAssignmentResult(root, file, true);
    await writeFile(file, "committed evidence");
    owner?.release();
    await expect(ownNativeAssignmentResult(root, file, false)).rejects.toThrow(/Auto.*assignment/i);
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ automatic: false, status: "closed" }));
    await expect(ownNativeAssignmentResult(root, file, false)).rejects.toThrow(/Auto.*assignment/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("bounded requests persist reservation and request accounting together before dispatch", async () => {
  const run = { settings: { mode: "auto", maxTokens: 10000 }, progress: {
    startedAt: Date.now(), lastDecision: "running", counters: { requests: 0, tokens: 0, inputTokens: 0, outputTokens: 0 },
  } } as unknown as AutoReviewCheckpoint;
  const snapshots: AutoReviewCheckpoint["progress"][] = [];
  const save = () => { snapshots.push(structuredClone(run.progress)); };
  const provider = { describe: () => ({ descriptor: { providerId: "test" }, capabilities: {} }),
    async *stream() {
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.counters.requests).toBe(1);
      expect(snapshots[0]?.reservedTokens).toBeGreaterThan(0);
    } } as unknown as ProviderPort;
  const request: NormalizedRequest = { providerId: "test", modelId: "test", systemInstruction: "", messages: [],
    budget: { maxOutputTokens: 100, runReservation: 100 }, stream: true, requestId: "1", parentRunId: "run" };
  const wrapped = checkpointReviewProvider(provider, run, { save, observe: async () => {}, budget: autoReviewRequestBudget(run, save) });
  for await (const _ of wrapped.stream(request, { attemptId: "1" })) {}
  expect(snapshots).toHaveLength(1);
});

test("a failed pre-dispatch checkpoint prevents a bounded provider call", async () => {
  const run = { settings: { mode: "auto", maxTokens: 10000 }, progress: {
    startedAt: Date.now(), lastDecision: "running", counters: { requests: 0, tokens: 0, inputTokens: 0, outputTokens: 0 },
  } } as unknown as AutoReviewCheckpoint;
  let calls = 0;
  const provider = { describe: () => ({ descriptor: { providerId: "test" }, capabilities: {} }),
    async *stream() { calls++; } } as unknown as ProviderPort;
  const request: NormalizedRequest = { providerId: "test", modelId: "test", systemInstruction: "", messages: [],
    budget: { maxOutputTokens: 100, runReservation: 100 }, stream: true, requestId: "1", parentRunId: "run" };
  const save = () => { throw new Error("generation changed"); };
  const wrapped = checkpointReviewProvider(provider, run, { save, observe: async () => {}, budget: autoReviewRequestBudget(run, save) });
  await expect(async () => { for await (const _ of wrapped.stream(request, { attemptId: "1" })) {} }).toThrow("generation changed");
  expect(calls).toBe(0);
});


test("standalone reservations remain durable and unlimited streams still save accounting", async () => {
  const request: NormalizedRequest = { providerId: "test", modelId: "test", systemInstruction: "", messages: [],
    budget: { maxOutputTokens: 100, runReservation: 100 }, stream: true, requestId: "1", parentRunId: "run" };
  const progress = () => ({ startedAt: Date.now(), lastDecision: "running", counters: { requests: 0, tokens: 0, inputTokens: 0, outputTokens: 0 } });
  const bounded = { settings: { mode: "auto", maxTokens: 10000 }, progress: progress() } as unknown as AutoReviewCheckpoint;
  const saved: AutoReviewCheckpoint["progress"][] = [];
  autoReviewRequestBudget(bounded, () => { saved.push(structuredClone(bounded.progress)); }).reserve(request);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.reservedTokens).toBeGreaterThan(0);
  const unlimited = { settings: { mode: "auto" }, progress: progress() } as unknown as AutoReviewCheckpoint;
  const snapshots: AutoReviewCheckpoint["progress"][] = [];
  const save = () => { snapshots.push(structuredClone(unlimited.progress)); };
  const provider = { describe: () => ({ descriptor: { providerId: "test" }, capabilities: {} }),
    async *stream() { expect(snapshots[0]?.counters.requests).toBe(1); } } as unknown as ProviderPort;
  const wrapped = checkpointReviewProvider(provider, unlimited, { save, observe: async () => {}, budget: autoReviewRequestBudget(unlimited, save) });
  for await (const _ of wrapped.stream(request, { attemptId: "1" })) {}
  expect(snapshots).toHaveLength(1);
});
