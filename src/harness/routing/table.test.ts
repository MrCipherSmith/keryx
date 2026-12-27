// Flow 305 (Flow A), AC1: `ROUTING_CATEGORIES`, `CategoryAssignment`, the
// connected predicate and the flat model picker. Pure, no fs/network.

import { expect, test } from "bun:test";
import {
  connectedPredicateFrom,
  connectVerdict,
  describeAssignment,
  flatModelOptions,
  isRoutingCategory,
  ROUTING_CATEGORIES,
} from "./table";

test("ROUTING_CATEGORIES: the full PRD §4 catalogue, in order", () => {
  expect(ROUTING_CATEGORIES).toEqual([
    "default",
    "review",
    "subagents",
    "quick",
    "coding",
    "planning",
    "docs",
    "unattended",
  ]);
});

test("isRoutingCategory rejects an unknown string", () => {
  expect(isRoutingCategory("review")).toBe(true);
  expect(isRoutingCategory("nonsense")).toBe(false);
});

test("describeAssignment", () => {
  expect(describeAssignment({ kind: "session-default" })).toBe("session default");
  expect(describeAssignment({ kind: "model", providerId: "anthropic", modelId: "claude-x" })).toBe("anthropic/claude-x");
  expect(describeAssignment({ kind: "provider-default", providerId: "deepseek" })).toBe("deepseek (provider default)");
});

test("flatModelOptions: session-default first, then a provider-default row per connected provider, then every model — one flat list, never two-step", () => {
  const options = flatModelOptions([
    { name: "anthropic", models: ["claude-x", "claude-y"] },
    { name: "deepseek", models: ["deepseek-chat"] },
  ]);
  expect(options[0]).toEqual({ assignment: { kind: "session-default" }, label: "session default", search: "session default" });
  const labels = options.map((o) => o.label);
  expect(labels).toEqual([
    "session default",
    "anthropic (provider default)",
    "anthropic/claude-x",
    "anthropic/claude-y",
    "deepseek (provider default)",
    "deepseek/deepseek-chat",
  ]);
});

test("flatModelOptions: a provider with no models still gets a provider-default row", () => {
  const options = flatModelOptions([{ name: "ollama" }]);
  expect(options.map((o) => o.label)).toEqual(["session default", "ollama (provider default)"]);
});

// ---------------------------------------------------------------------------
// Flow 305 AC10 — an assignment naming an unconnected provider/model is
// unresolved at its layer and falls through.
// ---------------------------------------------------------------------------

test("connectedPredicateFrom: a provider absent from the list is not connected", () => {
  const connected = connectedPredicateFrom([{ name: "anthropic", models: ["claude-x"] }]);
  expect(connected("anthropic")).toBe(true);
  expect(connected("anthropic", "claude-x")).toBe(true);
  expect(connected("anthropic", "claude-y")).toBe(false);
  expect(connected("deepseek")).toBe(false);
});

test("connectedPredicateFrom: a provider with NO reported model list cannot refute a specific model id, so it is treated as connected", () => {
  const connected = connectedPredicateFrom([{ name: "ollama" }]);
  expect(connected("ollama", "llama3.1:latest")).toBe(true);
});

// --- flow 468 AC3: the session's own provider/model is always connected and pickable ---
// `connectedPredicateFrom` and `flatModelOptions` take an optional trailing `session: {providerId, modelId}`.

const SESSION = { providerId: "openai-codex", modelId: "gpt-test" } as const;

test("flow 468 AC3: connectedPredicateFrom counts the session's provider (and model) as connected even when the list lacks it", () => {
  const connected = connectedPredicateFrom([{ name: "deepseek", models: ["deepseek-chat"] }], SESSION);
  expect(connected("openai-codex", "gpt-test")).toBe(true);
  expect(connected("openai-codex")).toBe(true);
  // Only the session's own provider is added, not everything.
  expect(connected("anthropic", "claude-x")).toBe(false);
  expect(connected("deepseek", "deepseek-chat")).toBe(true);
});

test("flow 468 AC3: flatModelOptions lists the session's provider/model labelled `(current session)` even when the catalog lacks it", () => {
  const options = flatModelOptions([{ name: "deepseek", models: ["deepseek-chat"] }], SESSION);
  const row = options.find((o) => o.label.includes("openai-codex/gpt-test"));
  expect(row).toBeDefined();
  expect(row?.label).toContain("(current session)");
  expect(row?.assignment).toEqual({ kind: "model", providerId: "openai-codex", modelId: "gpt-test" });
  // The ordinary rows are untouched.
  expect(options.map((o) => o.label)).toContain("deepseek/deepseek-chat");
  expect(options[0]?.label).toBe("session default");
});

test("flow 468 AC3: flatModelOptions does not list the session's model twice when the catalog already has it", () => {
  const options = flatModelOptions([{ name: "openai-codex", models: ["gpt-test", "gpt-other"] }], SESSION);
  const rows = options.filter((o) => o.assignment.kind === "model" && o.assignment.providerId === "openai-codex" && o.assignment.modelId === "gpt-test");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.label).toContain("(current session)");
  expect(options.map((o) => o.label)).toContain("openai-codex/gpt-other");
});

test("flow 468 AC3: the session provider is listed but lacks the session model — the session model is still a `(current session)` row, once", () => {
  const options = flatModelOptions([{ name: "openai-codex", models: ["gpt-other"] }], SESSION);
  const rows = options.filter((o) => o.assignment.kind === "model" && o.assignment.providerId === "openai-codex" && o.assignment.modelId === "gpt-test");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.label).toContain("(current session)");
  // The provider's own listed model is untouched.
  expect(options.map((o) => o.label)).toContain("openai-codex/gpt-other");
});

test("flow 468 AC3: connectedPredicateFrom — the session provider is connected for the session model only, never for another model it lacks", () => {
  const connected = connectedPredicateFrom([{ name: "openai-codex", models: ["gpt-other"] }], SESSION);
  expect(connected("openai-codex", "gpt-test")).toBe(true);
  expect(connected("openai-codex", "gpt-other")).toBe(true);
  // A different model id of the session provider falls to the list: absent from it, so not connected.
  expect(connected("openai-codex", "gpt-missing")).toBe(false);
  // With no list entry at all the provider is connected for itself and the session model, not for others.
  const bare = connectedPredicateFrom([], SESSION);
  expect(bare("openai-codex", "gpt-test")).toBe(true);
  expect(bare("openai-codex", "gpt-missing")).toBe(false);
});

test("flow 468 AC3: connectedPredicateFrom — the session provider stays connected when the list holds it only as auth-failed", () => {
  const connected = connectedPredicateFrom([{ name: "openai-codex", models: [], authFailed: true }], SESSION);
  expect(connected("openai-codex", "gpt-test")).toBe(true);
  expect(connected("openai-codex")).toBe(true);
  // Another model of that provider is not rescued by the session shortcut.
  expect(connected("openai-codex", "gpt-other")).toBe(false);
});

// --- flow 468 AC4: one verdict decides connected, the reason text and the picker rows ---

test("flow 468 AC4: connectVerdict names each way a provider/model is not connected", () => {
  const providers = [
    { name: "alpha", models: ["a1"] },
    { name: "beta", models: [], authFailed: true },
    { name: "gamma", models: [], listUnavailable: "timed out" },
  ];
  expect(connectVerdict(providers, "alpha", "a1")).toBe("connected");
  expect(connectVerdict(providers, "alpha")).toBe("connected");
  expect(connectVerdict(providers, "alpha", "gone")).toBe("model-absent");
  expect(connectVerdict(providers, "alpha", "gpt-6-astra")).toBe("model-denied");
  expect(connectVerdict(providers, "beta")).toBe("provider-auth-failed");
  expect(connectVerdict(providers, "gamma", "g1")).toBe("provider-unlisted");
  expect(connectVerdict(providers, "delta")).toBe("provider-absent");
});

test("flow 468 AC4: the picker never offers what resolution would reject — auth-failed, list-unavailable providers and denied models are skipped", () => {
  const providers = [
    { name: "alpha", models: ["a1", "gpt-6-astra"] },
    { name: "beta", models: [], authFailed: true },
    { name: "gamma", models: [], listUnavailable: "timed out" },
  ];
  const options = flatModelOptions(providers);
  const labels = options.map((o) => o.label);
  expect(labels).toEqual(["session default", "alpha (provider default)", "alpha/a1"]);
  // Every offered row is one the shared predicate accepts.
  const connected = connectedPredicateFrom(providers);
  for (const option of options) {
    if (option.assignment.kind === "model") expect(connected(option.assignment.providerId, option.assignment.modelId)).toBe(true);
    if (option.assignment.kind === "provider-default") expect(connected(option.assignment.providerId)).toBe(true);
  }
});

test("flow 468 AC3: the injected session row sits right after `session default`, ahead of every provider row", () => {
  const options = flatModelOptions([{ name: "deepseek", models: ["deepseek-chat"] }], SESSION);
  expect(options.map((o) => o.label)).toEqual([
    "session default",
    "openai-codex/gpt-test (current session)",
    "deepseek (provider default)",
    "deepseek/deepseek-chat",
  ]);
});
