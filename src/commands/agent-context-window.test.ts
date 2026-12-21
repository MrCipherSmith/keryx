// Model profiles P2: the window the agent loop reads and `/status` showing the same, when the loop is involved.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelProfileField } from "../harness/routing/model-profile";
import { withSessionContextWindow } from "../harness/routing/session-capability";
import { agentContextWindow } from "./agent";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "keryx-session-capability-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const unlisted = { providerId: "scripted", modelId: "m" };

test("/status shows the window the agent loop uses", async () => {
  await setModelProfileField("scripted", "m", { field: "contextLength", value: 32_000 }, dir);
  const loop = agentContextWindow({ ...unlisted, modelProfileDir: dir, getContextWindow: () => 128_000 });
  const status = withSessionContextWindow({ contextWindow: 128_000, contextSource: "live-models" }, { ...unlisted, dir });
  expect(loop).toBe(32_000);
  expect(status).toEqual({ contextWindow: 32_000 } as typeof status);
});

test("deps without a model keep the live figure, an unknown live probe included", () => {
  expect(agentContextWindow({ contextWindow: 32_000 })).toBe(32_000);
  expect(agentContextWindow({ contextWindow: 32_000, getContextWindow: () => undefined })).toBeUndefined();
  expect(agentContextWindow({ ...unlisted, modelProfileDir: dir, contextWindow: 32_000, getContextWindow: () => undefined })).toBeUndefined();
});
