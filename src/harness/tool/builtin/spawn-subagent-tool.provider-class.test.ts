// TST-R4-W6-F-001: the three providerClassIn(deps.routingConfigDir) sites of spawn_subagent
// (routing-time childAuthorized, the before-I/O re-check, and the SubagentContext classifier)
// must read the tool's own config dir. The account lives only there; the default data dir
// (XDG_DATA_HOME) is an empty temp dir, so any site that falls back to the default classifier
// sees the account as an unknown provider and the child is denied.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount } from "../../../lib/provider-accounts";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../../provider/types";
import { setModelProfileField } from "../../routing/model-profile";
import { replaceRoutingLayer } from "../../routing/settings";
import { createSpawnSubagentTool } from "./spawn-subagent-tool";

const roots: string[] = [];
let savedXdg: string | undefined;
beforeEach(async () => {
  savedXdg = process.env.XDG_DATA_HOME;
  const empty = await mkdtemp(path.join(tmpdir(), "keryx-spawn-class-xdg-"));
  roots.push(empty);
  process.env.XDG_DATA_HOME = empty;
});
afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdg;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const stubProvider = (): ProviderPort => ({
  describe: () => ({
    capabilities: {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: false,
      structuredOutput: false,
      reasoningMetadata: false,
      promptCaching: false,
      vision: false,
      tokenCounting: false,
      modelListing: false,
    },
    descriptor: { providerId: "stub" },
  }),
  async *stream(_request, options: StreamOptions): AsyncIterable<NormalizedEvent> {
    yield { kind: "text_delta", sequence: 0, attemptId: options.attemptId, text: "done" };
    yield { kind: "model_end", sequence: 1, attemptId: options.attemptId };
  },
});

test("an account stored only in the tool's routing config dir is routed, authorized and run", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "keryx-spawn-class-project-"));
  const configDir = await mkdtemp(path.join(tmpdir(), "keryx-spawn-class-config-"));
  roots.push(cwd, configDir);
  await mkdir(path.join(cwd, ".metaproject"), { recursive: true });
  const account = addProviderAccount("deepseek", {}, configDir);
  const modelId = "deepseek-chat";
  await setModelProfileField(account, modelId, { field: "contextLength", value: 100_000 }, configDir, () => Date.parse("2026-11-04T00:00:00.000Z"));
  await replaceRoutingLayer("user", { cwd, configDir }, {
    schemaVersion: 2,
    categories: { subagents: { mode: "model", target: { providerId: account, modelId } } },
  });
  const built: Array<{ providerId: string; modelId: string }> = [];
  const tool = createSpawnSubagentTool({
    cwd,
    routingConfigDir: configDir,
    getParentModel: () => ({ providerId: "ollama", modelId: "medium" }),
    getDetectedProviders: () => [{ name: "ollama", models: ["medium"] }, { name: account, models: [modelId] }],
    makeProvider: (providerId, model) => {
      built.push({ providerId, modelId: model });
      return stubProvider();
    },
    describeProvider: () => stubProvider().describe(),
    idSeq: (() => {
      let value = 0;
      return () => `cls-${value++}`;
    })(),
    clock: () => "2026-11-04T00:00:00.000Z",
  });
  const result = await tool.invoke({ task: "account routed child", mode: "read_only" });

  expect(result.output).toContain(`${account}/${modelId}`);
  expect(result.isError).toBe(false);
  expect(built).toEqual([{ providerId: account, modelId }]);
});
