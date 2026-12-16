import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { replaceRoutingLayer } from "../harness/routing/settings";
import { ROUTING_AVAILABILITY_TTL_MS } from "../harness/routing/snapshot-adapter";
import { routingMaySwitchModel, sessionRoutingCatalogue } from "./routing-providers";

const now = Date.parse("2026-12-07T10:00:00.000Z");
const at = (ageMs: number): string => new Date(now - ageMs).toISOString();

test("a session's catalogue is the rows observed within the availability window", () => {
  const rows = [
    { name: "anthropic", models: ["model-a"], observedAt: at(1_000) },
    { name: "ollama", models: ["model-b"], observedAt: at(ROUTING_AVAILABILITY_TTL_MS + 1) },
    { name: "undated", models: ["model-c"] },
    { name: "future", models: ["model-d"], observedAt: at(-1_000) },
  ];
  expect(sessionRoutingCatalogue(rows, "anthropic", now)).toEqual([rows[0]!]);
});

test("the session's own provider is always present: the session is running on it", () => {
  const rows = [{ name: "ollama", models: ["model-b"], observedAt: at(1_000) }];
  expect(sessionRoutingCatalogue(rows, "anthropic", now)).toEqual([{ name: "anthropic", models: [] }, rows[0]!]);
  // A stale row for the session's provider is not served as current; the provider itself still is.
  const stale = [{ name: "anthropic", models: ["old-model"], observedAt: at(ROUTING_AVAILABILITY_TTL_MS + 1) }];
  expect(sessionRoutingCatalogue(stale, "anthropic", now)).toEqual([{ name: "anthropic", models: [] }]);
  // A status row for a provider whose credential was rejected is kept as it is, for routing to exclude by name.
  const failed = [{ name: "anthropic", models: [], authFailed: true, observedAt: at(1_000) }];
  expect(sessionRoutingCatalogue(failed, "anthropic", now)).toEqual(failed);
});

const tmp = (): string => mkdtempSync(path.join(tmpdir(), "keryx-routing-providers-"));

test("routing that keeps every category on the session model cannot switch models", () => {
  const dir = tmp();
  expect(routingMaySwitchModel(dir, dir)).toBe(false);
});

test("a category pinned to a model, or tiers turned on, can switch models", async () => {
  const pinned = tmp();
  await replaceRoutingLayer("user", { cwd: pinned, configDir: pinned }, {
    schemaVersion: 2,
    categories: { subagents: { mode: "model", target: { providerId: "openrouter", modelId: "vendor/model-a" } } },
  });
  expect(routingMaySwitchModel(pinned, pinned)).toBe(true);

  const tiers = tmp();
  await replaceRoutingLayer("user", { cwd: tiers, configDir: tiers }, { schemaVersion: 2, tierRouting: true });
  expect(routingMaySwitchModel(tiers, tiers)).toBe(true);
});

test("settings that cannot be read do not start a catalogue load: the dispatch that needs them reports the fault", () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ modelRouting: { schemaVersion: 2, categories: { default: { mode: "sideways" } } } }));
  expect(routingMaySwitchModel(dir, dir)).toBe(false);
});
