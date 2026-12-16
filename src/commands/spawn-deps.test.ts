// Which endpoint a session's child is built with. A child on the session's own provider inherits the session's
// endpoint; a child routed to another provider uses the endpoint saved for that provider, the one a manual switch to
// it would use, and not the registry default the saved one replaced.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeProvider } from "../harness/provider/fake-provider";
import { createSessionRoutingCatalogue } from "../harness/routing/session-catalogue";
import { ROUTING_AVAILABILITY_TTL_MS } from "../harness/routing/snapshot-adapter";
import type { FlatPickerProvider } from "../harness/routing/table";
import { buildSessionSpawnDeps, routingCatalogueSpawnDeps } from "./spawn-deps";

function deps(parent: { providerId: string; modelId: string; baseUrl?: string }, baseUrls: Record<string, string>) {
  const configDir = mkdtempSync(path.join(tmpdir(), "keryx-spawn-deps-"));
  writeFileSync(path.join(configDir, "auth.json"), JSON.stringify({ baseUrls }));
  const built: Array<{ providerId: string; baseUrl: string | undefined }> = [];
  const spawn = buildSessionSpawnDeps({
    cwd: configDir,
    configDir,
    getParentModel: () => parent,
    providerFactory: (providerId, _modelId, baseUrl) => {
      built.push({ providerId, baseUrl });
      return new FakeProvider([]);
    },
    getDetectedProviders: () => [],
  });
  return { spawn, built };
}

const SAVED = { ollama: "http://models.internal:11434", openrouter: "https://proxy.internal/openrouter" };

test("a child routed to another provider is built with the endpoint saved for that provider", () => {
  const { spawn, built } = deps({ providerId: "anthropic", modelId: "claude-x" }, SAVED);
  spawn.makeProvider("ollama", "qwen", undefined);
  spawn.describeProvider?.("openrouter", "vendor/model-a");
  expect(built).toEqual([
    { providerId: "ollama", baseUrl: SAVED.ollama },
    { providerId: "openrouter", baseUrl: SAVED.openrouter },
  ]);
});

test("a provider with no saved endpoint keeps its default", () => {
  const { spawn, built } = deps({ providerId: "anthropic", modelId: "claude-x" }, SAVED);
  spawn.makeProvider("deepseek", "deepseek-chat", undefined);
  expect(built).toEqual([{ providerId: "deepseek", baseUrl: undefined }]);
});

test("a child on the session's own provider inherits the session's endpoint, whatever is saved for the provider", () => {
  const custom = deps({ providerId: "ollama", modelId: "llama", baseUrl: "http://localhost:11500" }, SAVED);
  custom.spawn.makeProvider("ollama", "qwen", undefined);
  expect(custom.built).toEqual([{ providerId: "ollama", baseUrl: "http://localhost:11500" }]);

  // The session runs its provider on the default endpoint: its children do too.
  const plain = deps({ providerId: "ollama", modelId: "llama" }, SAVED);
  plain.spawn.makeProvider("ollama", "qwen", undefined);
  expect(plain.built).toEqual([{ providerId: "ollama", baseUrl: undefined }]);
});

test("an endpoint the dispatcher names for the child wins over both", () => {
  const { spawn, built } = deps({ providerId: "anthropic", modelId: "claude-x" }, SAVED);
  spawn.makeProvider("ollama", "qwen", "http://explicit:11434");
  expect(built).toEqual([{ providerId: "ollama", baseUrl: "http://explicit:11434" }]);
});

// What a host with a routing catalogue hands the dispatcher. `keryx shell` used to hand it the rows it detected at
// startup: on a launch from a saved selection that is the session's provider alone, so every route to another
// provider was refused as unverified.
const NOW = Date.parse("2026-11-04T00:00:00.000Z");
const STARTUP = [{ name: "anthropic", models: [] }];

test("the dispatcher routes from the catalogue once it is loaded, and from what the host detected until then", async () => {
  const live = [{ name: "openrouter", models: ["vendor/model-a"], observedAt: new Date(NOW).toISOString() }];
  const loads: boolean[] = [];
  const catalogue = createSessionRoutingCatalogue(async (force) => { loads.push(force); return live; }, { now: () => NOW });
  const routing = routingCatalogueSpawnDeps(catalogue, () => "anthropic", () => STARTUP);

  expect(routing.getDetectedProviders()).toEqual(STARTUP);
  // The reload the dispatcher runs before a dispatch that may switch models is the catalogue's.
  await routing.refreshRoutingProviders();
  expect(loads).toEqual([false]);
  expect(routing.getDetectedProviders()).toEqual([{ name: "anthropic", models: [] }, ...live]);
});

test("rows that aged out of the availability window give way to the host's own until the next reload", async () => {
  let clock = NOW;
  const catalogue = createSessionRoutingCatalogue(
    async () => [{ name: "openrouter", models: ["vendor/model-a"], observedAt: new Date(NOW).toISOString() }],
    { now: () => clock },
  );
  const routing = routingCatalogueSpawnDeps(catalogue, () => "anthropic", () => STARTUP);
  await routing.refreshRoutingProviders();
  clock += ROUTING_AVAILABILITY_TTL_MS;
  expect(routing.getDetectedProviders()).toEqual(STARTUP);
  // A route already selected still sees them: a newer negative observation has to reach it.
  expect(routing.getDetectedProviders({ forActiveRoute: true }).map((row) => row.name)).toEqual(["anthropic", "openrouter"]);
});

test("the host's merge is applied to the catalogue's rows and to its own alike", async () => {
  const catalogue = createSessionRoutingCatalogue(async () => [{ name: "openai-codex", models: ["stale"], observedAt: new Date(NOW).toISOString() }], { now: () => NOW });
  const merge = (rows: readonly FlatPickerProvider[]) => rows.map((row) => row.name === "openai-codex" ? { ...row, models: ["live"] } : row);
  const routing = routingCatalogueSpawnDeps(catalogue, () => "openai-codex", () => [{ name: "openai-codex", models: ["curated"] }], merge);
  expect(routing.getDetectedProviders()[0]?.models).toEqual(["live"]);
  await routing.refreshRoutingProviders();
  expect(routing.getDetectedProviders()[0]?.models).toEqual(["live"]);
});
