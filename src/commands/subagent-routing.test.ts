// Flow 574: the model `flow task plan` records in a keryx shell is the one `spawn_subagent` runs the worker on. Each
// case plans a tier and then dispatches a worker the way `task-lanes.md` says to, over the same settings and catalogue.

import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MODEL_TIERS, type ModelTier } from "../gdskills/model-tier";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../harness/provider/types";
import type { RoutingConfigLayer } from "../harness/routing/config";
import type { ModelClass } from "../harness/routing/model-class";
import { setModelProfileField } from "../harness/routing/model-profile";
import { replaceRoutingLayer } from "../harness/routing/settings";
import type { FlatPickerProvider } from "../harness/routing/table";
import { createSpawnSubagentTool } from "../harness/tool/builtin/spawn-subagent-tool";
import { externalProvidersConfigPath } from "../lib/external-providers";
import { writeProjectExternalSetting } from "../lib/external-switch";
import * as routingProviders from "./routing-providers";
import { taskTierModelHere } from "./skills-tier-model";
import { TIER_MODEL_CLASS } from "./subagent-routing";

const SESSION = { providerId: "ollama", modelId: "acme-medium-3" };
const MODELS = ["acme-large-5", "acme-medium-3", "acme-mini-2"];

const roots: string[] = [];
const spies: { mockRestore(): void }[] = [];
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const stub: ProviderPort = {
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
};

const pool = (modelId: string) => ({
  candidates: [{ target: { providerId: "ollama", modelId }, enabled: true, priority: 1 }],
  selection: "priority" as const,
  fallbackClasses: [],
});

async function project(user?: RoutingConfigLayer) {
  const cwd = await mkdtemp(path.join(tmpdir(), "keryx-subagent-routing-project-"));
  const configDir = await mkdtemp(path.join(tmpdir(), "keryx-subagent-routing-config-"));
  roots.push(cwd, configDir);
  await mkdir(path.join(cwd, ".metaproject"), { recursive: true });
  for (const model of MODELS) await setModelProfileField("ollama", model, { field: "contextLength", value: 100_000 }, configDir);
  if (user !== undefined) await replaceRoutingLayer("user", { cwd, configDir }, user);
  const rows = (): FlatPickerProvider[] => [{ name: "ollama", models: MODELS, observedAt: new Date().toISOString() }];

  const plan = async (tier: ModelTier): Promise<TaskTierModel> =>
    (await taskTierModelHere({ tier, cwd, configDir, env: {}, host: "keryx-shell", session: SESSION, discover: async () => rows() as never })).record;

  /** The model the worker ran on; `undefined` when the dispatch was refused. */
  const dispatch = async (modelClass?: ModelClass): Promise<string | undefined> => {
    const built: string[] = [];
    let seq = 0;
    const tool = createSpawnSubagentTool({
      cwd,
      routingConfigDir: configDir,
      getParentModel: () => SESSION,
      getDetectedProviders: rows,
      makeProvider: (_provider, model) => {
        built.push(model);
        return stub;
      },
      describeProvider: () => stub.describe(),
      idSeq: () => `id-${seq++}`,
      clock: () => new Date().toISOString(),
    });
    const result = await tool.invoke({ task: "work", mode: "read_only", ...(modelClass === undefined ? {} : { model_class: modelClass }) });
    return result.isError ? undefined : built[0];
  };
  return { cwd, configDir, plan, dispatch };
}

const classes = { light: pool("acme-mini-2"), standard: pool("acme-medium-3"), frontier: pool("acme-large-5") };

const CASES: Array<[string, RoutingConfigLayer | undefined, Record<ModelTier, string | null>]> = [
  ["no settings: the session's model", undefined, { light: "acme-medium-3", standard: "acme-medium-3", deep: "acme-medium-3" }],
  [
    "auto with models in the classes: the tier's own",
    { schemaVersion: 2, classes, categories: { subagents: { mode: "auto" } } },
    { light: "acme-mini-2", standard: "acme-medium-3", deep: "acme-large-5" },
  ],
  [
    "a pinned class",
    { schemaVersion: 2, classes, categories: { subagents: { mode: "class", modelClass: "light" } } },
    { light: "acme-mini-2", standard: "acme-mini-2", deep: "acme-mini-2" },
  ],
  [
    "a pinned model",
    { schemaVersion: 2, categories: { subagents: { mode: "model", target: { providerId: "ollama", modelId: "acme-large-5" } } } },
    { light: "acme-large-5", standard: "acme-large-5", deep: "acme-large-5" },
  ],
  [
    "tier routing sends deep to the strong pool",
    { schemaVersion: 2, tierRouting: true, classes: { light: classes.light, expert: classes.frontier } },
    { light: "acme-mini-2", standard: "acme-medium-3", deep: "acme-large-5" },
  ],
  [
    "auto without a model for the class: the session's, sent without a class",
    { schemaVersion: 2, classes: { light: classes.light }, categories: { subagents: { mode: "auto" } } },
    { light: "acme-mini-2", standard: "acme-medium-3", deep: "acme-medium-3" },
  ],
  [
    "a pinned model that is not there: refused",
    { schemaVersion: 2, categories: { subagents: { mode: "model", target: { providerId: "ollama", modelId: "acme-gone-1" } } } },
    { light: null, standard: null, deep: null },
  ],
  [
    "a fallback class is for a session model that cannot be used: this one can",
    { schemaVersion: 2, classes, categories: { subagents: { mode: "baseline", fallbackClass: "light" } } },
    { light: "acme-medium-3", standard: "acme-medium-3", deep: "acme-medium-3" },
  ],
  [
    "a cost limit the session's model has no price for: refused",
    { schemaVersion: 2, execution: { maxAttempts: 3, selectionTimeoutMs: 3_000, maxEstimatedCostUsd: 1, unknownCost: "deny" } },
    { light: null, standard: null, deep: null },
  ],
];

test.each(CASES)("the recorded model is the one the worker runs on: %s", async (_name, settings, expected) => {
  const { plan, dispatch } = await project(settings);
  for (const tier of MODEL_TIERS) {
    const record = await plan(tier);
    expect({ tier, model: record.model }).toEqual({ tier, model: expected[tier] });
    // `task-lanes.md`: with `inherit: true` name no model, otherwise send the tier's class.
    const used = await dispatch(record.inherit ? undefined : TIER_MODEL_CLASS[tier]);
    expect({ tier, model: used ?? null }).toEqual({ tier, model: record.model });
  }
});

test("a session's model behind the external switch is refused by both", async () => {
  const { cwd, configDir, plan, dispatch } = await project();
  await writeFile(
    externalProvidersConfigPath(configDir),
    JSON.stringify({ version: 1, providers: [{ id: "ollama", label: "Ollama" }], modelPatterns: [], notes: [] }),
    "utf8",
  );
  await writeProjectExternalSetting(cwd, "off");
  expect(await plan("deep")).toMatchObject({ model: null, inherit: false, reason_id: "routing-refused" });
  expect(await dispatch()).toBeUndefined();
});

test("a catalogue nobody could read is not a refusal: the session's model stays and the record says why", async () => {
  const { cwd, configDir } = await project({
    schemaVersion: 2,
    categories: { subagents: { mode: "model", target: { providerId: "ollama", modelId: "acme-large-5" } } },
  });
  const input = { tier: "deep" as const, cwd, configDir, host: "keryx-shell" as const, session: SESSION };
  const offline = async (): Promise<never> => {
    throw new Error("offline");
  };
  const unread = { model: SESSION.modelId, inherit: true, reason_id: "discovery-failed" };
  expect((await taskTierModelHere({ ...input, env: {}, discover: offline })).record).toMatchObject(unread);
  expect((await taskTierModelHere({ ...input, env: {}, discover: async () => [] })).record).toMatchObject({ ...unread, reason_id: "no-models" });

  // The shell handed over undated rows, and the shared catalogue does not answer either.
  const handed = path.join(cwd, "handed.json");
  await writeFile(handed, JSON.stringify([{ name: "ollama" }]), "utf8");
  const aged = { ...input, env: { KERYX_SESSION_CATALOG: handed }, discover: async () => [{ name: "ollama", models: MODELS }] };
  expect((await taskTierModelHere({ ...aged, reload: offline })).record).toMatchObject(unread);
  expect((await taskTierModelHere({ ...aged, reload: async () => [] })).record).toMatchObject(unread);
});

test("a record the routing changed keeps the tier's own model in sight and says how to use it", async () => {
  const { plan } = await project();
  const record = await plan("deep");
  expect(record).toMatchObject({ inherit: true, source: "session-fallback", reason_id: "routing-baseline", placement: { tiers: { deep: "acme-large-5" } } });
  expect(record.reason).toContain('the tier\'s own model is "acme-large-5"');
  expect(record.reason).toContain("keryx routing set subagents auto");
});

test("settings that cannot be read are recorded as a refusal, as the dispatcher answers them", async () => {
  const { cwd, configDir, plan, dispatch } = await project();
  await writeFile(path.join(cwd, "routing.config.json"), JSON.stringify({ modelRouting: { schemaVersion: 99 } }), "utf8");
  const record = await plan("deep");
  expect(record).toMatchObject({ model: null, inherit: false, source: "routing", reason_id: "routing-invalid" });
  // The record is stored in the tracked flow.json; the settings' own error, which may name local paths, is a note.
  expect(JSON.stringify(record)).not.toContain(cwd);
  expect(record.reason).not.toContain("schemaVersion");
  const { notes } = await taskTierModelHere({ tier: "deep", cwd, configDir, env: {}, host: "keryx-shell", session: SESSION, discover: async () => [] });
  expect(notes.join("\n")).toContain("the routing settings are invalid: ");
  expect(await dispatch("frontier")).toBeUndefined();
});

test("undated rows a shell handed over are replaced by the shared catalogue, which the dispatcher reloads too", async () => {
  const { cwd, configDir } = await project({ schemaVersion: 2, classes, categories: { subagents: { mode: "auto" } } });
  const load = spyOn(routingProviders, "loadRoutingProviders").mockResolvedValue([{ name: "ollama", models: MODELS, observedAt: new Date().toISOString() }]);
  spies.push(load);
  const file = path.join(cwd, "handed.json");
  await writeFile(file, JSON.stringify([{ name: "ollama" }]), "utf8");
  const { record } = await taskTierModelHere({
    tier: "deep",
    cwd,
    configDir,
    env: { KERYX_TOOL_CALL: "1", KERYX_SESSION_PROVIDER: "ollama", KERYX_SESSION_MODEL: SESSION.modelId, KERYX_SESSION_CATALOG: file },
  });
  expect(record).toMatchObject({ model: "acme-large-5", source: "routing", reason_id: "routing-selected" });
  expect(load).toHaveBeenCalled();
});
