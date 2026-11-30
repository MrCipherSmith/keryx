// A dispatch that names a review wave in a session that has model pools, but is not a prepared assignment of that wave,
// is refused with the reason: it used to run on the default subagent model without a word.

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../../provider/types";
import { createSpawnSubagentTool } from "./spawn-subagent-tool";

const provider = (onStream: () => void): ProviderPort => ({
  describe: () => ({
    capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false },
    descriptor: { providerId: "ollama" },
  }),
  async *stream(_request, opts: StreamOptions): AsyncGenerator<NormalizedEvent> {
    onStream();
    yield { kind: "text_delta", sequence: 0, attemptId: opts.attemptId, text: "ok" };
    yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
  },
});

const pools = { strong: [{ provider: "anthropic", model: "big" }], middle: [], light: [] };

test("a review-wave dispatch that cannot use the session's model pools is denied, not run on the default model", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-pools-"));
  try {
    let ran = false;
    const tool = createSpawnSubagentTool({
      cwd: root,
      deskOptions: { mode: "manual", adaptive: false, modelPools: pools },
      getParentModel: () => ({ providerId: "ollama", modelId: "fake" }),
      makeProvider: () => provider(() => { ran = true; }),
      getDetectedProviders: () => [{ name: "ollama" }],
    });
    const result = await tool.invoke({ task: "review", mode: "read_only", review_wave: { package: ".metaproject/reviews/none", pass: "round" } });
    expect(result.status).toBe("Denied");
    expect(result.output).toContain("model pools");
    expect(result.output).toContain("default subagent model");
    expect(ran).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("without pools, or without a review wave, the dispatch is unchanged", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-pools-none-"));
  try {
    const make = (deskOptions: Parameters<typeof createSpawnSubagentTool>[0]["deskOptions"]) => createSpawnSubagentTool({
      cwd: root,
      ...(deskOptions === undefined ? {} : { deskOptions }),
      getParentModel: () => ({ providerId: "ollama", modelId: "fake" }),
      makeProvider: () => provider(() => undefined),
      getDetectedProviders: () => [{ name: "ollama" }],
    });
    const empty = { strong: [], middle: [], light: [] };
    expect((await make({ mode: "manual", adaptive: false, modelPools: empty }).invoke({ task: "review", mode: "read_only", review_wave: { package: ".metaproject/reviews/none", pass: "round" } })).status).not.toBe("Denied");
    expect((await make({ mode: "manual", adaptive: false, modelPools: pools }).invoke({ task: "read", mode: "read_only" })).status).toBe("Completed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
