// Model profiles P2: the window and compaction point a session reads, and `/status` showing the same.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { agentContextWindow } from "../../commands/agent";
import { loadModelCapabilityProfile } from "./model-capability-resolve";
import { modelProfilesFilePath, setModelProfileField } from "./model-profile";
import { resolveSessionCapability, withContextWindow, withSessionContextWindow } from "./session-capability";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "keryx-session-capability-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const unlisted = { providerId: "scripted", modelId: "m" };

test("a store that cannot be loaded leaves the live figure, 0.85 and no profile", () => {
  const failing = (): never => {
    throw new Error("unreadable");
  };
  expect(resolveSessionCapability({}, { ...unlisted, dir, liveWindow: 64_000 }, failing)).toEqual({
    contextWindow: 64_000,
    compactAt: 0.85,
    profile: undefined,
  });
});

test("a corrupt store file leaves the live figure and 0.85", async () => {
  await writeFile(modelProfilesFilePath(dir), "{ not json");
  const resolved = resolveSessionCapability({}, { ...unlisted, dir, liveWindow: 64_000 });
  expect([resolved.contextWindow, resolved.compactAt]).toEqual([64_000, 0.85]);
});

test("one answer per owner until an input changes, the live probe arriving included", () => {
  let loads = 0;
  const counting: typeof loadModelCapabilityProfile = (providerId, modelId, options) => {
    loads += 1;
    return loadModelCapabilityProfile(providerId, modelId, options);
  };
  const owner = {};
  const read = (liveWindow: number | undefined, modelId = "m") =>
    resolveSessionCapability(owner, { providerId: "scripted", modelId, dir, liveWindow }, counting).contextWindow;

  expect(read(undefined)).toBeUndefined();
  expect(read(undefined)).toBeUndefined();
  expect(loads).toBe(1);
  expect(read(128_000)).toBe(128_000);
  expect(read(128_000)).toBe(128_000);
  expect(loads).toBe(2);
  read(128_000, "other");
  expect(loads).toBe(3);
});

test("a window set while the session runs reaches the same owner", async () => {
  const owner = {};
  const read = () => resolveSessionCapability(owner, { ...unlisted, dir, liveWindow: 128_000 }).contextWindow;

  expect(read()).toBe(128_000);
  await setModelProfileField("scripted", "m", { field: "contextLength", value: 32_000 }, dir);
  expect(read()).toBe(32_000);
  await setModelProfileField("scripted", "m", { field: "contextLength", value: 8_000 }, dir);
  expect(read()).toBe(8_000);
});

test("/status shows the window the agent loop uses", async () => {
  await setModelProfileField("scripted", "m", { field: "contextLength", value: 32_000 }, dir);
  const loop = agentContextWindow({ ...unlisted, modelProfileDir: dir, getContextWindow: () => 128_000 });
  const status = withSessionContextWindow({ contextWindow: 128_000, contextSource: "live-models" }, { ...unlisted, dir });
  expect(loop).toBe(32_000);
  expect(status).toEqual({ contextWindow: 32_000 } as typeof status);
});

test("/status limits keep a live figure that stands, gain a curated one, and drop nothing else", () => {
  const live = { contextWindow: 128_000, contextSource: "live-models", rateLimit: { reset: "1s" } };
  expect(withSessionContextWindow(live, { ...unlisted, dir })).toBe(live);
  expect(withSessionContextWindow({}, { ...unlisted, dir })).toEqual({});

  const curated: { contextWindow?: number } = withSessionContextWindow({}, { providerId: "anthropic", modelId: "claude-haiku-4-5", dir });
  expect(curated).toEqual({ contextWindow: 200_000 });
});

test("/status with a running loop shows the loop's window, dropping the probe's source", () => {
  const limits = { contextWindow: 64_000, contextSource: "live-models", rateLimit: { reset: "1s" } };
  expect(withContextWindow(limits, 32_000)).toEqual({ contextWindow: 32_000, rateLimit: { reset: "1s" } } as typeof limits);
  expect(withContextWindow(limits, undefined)).toEqual({ rateLimit: { reset: "1s" } } as unknown as typeof limits);
  expect(withContextWindow(limits, 64_000)).toBe(limits);
});

test("deps without a model keep the live figure, an unknown live probe included", () => {
  expect(agentContextWindow({ contextWindow: 32_000 })).toBe(32_000);
  expect(agentContextWindow({ contextWindow: 32_000, getContextWindow: () => undefined })).toBeUndefined();
  expect(agentContextWindow({ ...unlisted, modelProfileDir: dir, contextWindow: 32_000, getContextWindow: () => undefined })).toBeUndefined();
});
