import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callRound, okReply, scriptedProvider } from "../commands/agent.test-helpers";
import { normalizeRoutingConfig } from "../harness/routing/config";
import { RoutingBudgetLedger } from "../harness/routing/routing-budget";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { resolveRoutingForRuntime } from "../harness/routing/routing-runtime";
import { createRoutingSnapshot } from "../harness/routing/snapshot";
import { canonicalDigest, type Control } from "../remote-control/protocol";
import { NativeRoutingBudgetStore } from "./native-routing-budget";
import { createNativeSessionRuntime } from "./native-runtime";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { setModelCapabilityField } from "../harness/routing/model-profile";

test("native runtime shares the selection ledger across model rounds without switching candidates", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keryx-native-routing-budget-"));
  const provider = scriptedProvider([callRound("unknown", "missing_tool", "{}"), okReply]);
  const target = { providerId: "scripted", modelId: "m" };
  const routingConfig = normalizeRoutingConfig({ user: { schemaVersion: 2,
    categories: { default: { mode: "baseline" } },
    execution: { maxAttempts: 3, selectionTimeoutMs: 3_000, maxEstimatedCostUsd: 0.15, unknownCost: "allow" } } });
  const request: RoutingRequest = { requestId: "native-budget", category: "default", origin: "native-session", baseline: target,
    requirements: { capabilities: ["tools"], inputTokensRequired: 1, outputTokensReserved: 10 } };
  const routingSnapshot = createRoutingSnapshot({ configDigest: routingConfig.configDigest, observedAt: "2026-11-04T00:00:00.000Z",
    catalogRevision: "catalog", policyRevision: "policy", capabilityRevision: "capability", authFailedProviderIds: [], baseline: target,
    models: [{ target, connected: true, credentialsAvailable: true, policyAllowed: true, parentAllowed: true, availability: "available",
      capabilities: ["tools"], contextLength: 100_000, cooldown: false, estimatedCostUsd: 0.1, observedLatencyMs: 1 }] });
  const receipt = resolveRoutingForRuntime({ request, snapshot: routingSnapshot, config: routingConfig });
  const store = new NativeRoutingBudgetStore();
  store.publish(receipt.receiptId, { target, receipt, config: routingConfig, budget: new RoutingBudgetLedger({ taskUsd: 0.15, unknownCost: "allow" }),
    journal: { cwd, configDir: cwd }, estimatedCostUsd: () => 0.1, actualCostUsd: () => 0.1 });
  const runtime = createNativeSessionRuntime({ cwd, provider: provider.provider, providerId: target.providerId, modelId: target.modelId, routingBudgetStore: store });
  const config: Control["SessionConfig"] = { configVersion: 1, baselineCandidateId: "scripted:m", reasoningEffort: "none",
    routing: { enabled: true, profileId: "local", candidateIds: ["scripted:m"], fallbackCandidateId: "scripted:m" },
    policyDigest: "a".repeat(64), capabilityDigest: "a".repeat(64) };
  const snapshot: Control["ConfigSnapshot"] = { config, configDigest: canonicalDigest(config), effectiveCandidateId: "scripted:m",
    routingDecision: "classified", fallbackReason: "none", selectionReceiptId: receipt.receiptId };
  try {
    const result = await runtime.run({ write: () => {} }, [], "Use a tool and continue", snapshot, {});
    expect(result).toMatchObject({ outcome: "failed", reason: "provider-error" });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({ providerId: target.providerId, modelId: target.modelId });
  } finally { await runtime.stop(); await rm(cwd, { recursive: true, force: true }); }
});

// Flow 550 (review r4 testing F-003, mutant M4-NAT-4): a model's own default effort reads through the stamp-keyed capability
// cache, one owner per model. While the store is unchanged, repeated reads load each model's profile once; a store edit
// loads each again.
test("flow 550: a model's own default is loaded once per model while the profile store is unchanged, and once more after it changes", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keryx-native-default-cache-"));
  const store = await mkdtemp(join(tmpdir(), "keryx-native-default-store-"));
  const saved = process.env.XDG_DATA_HOME; process.env.XDG_DATA_HOME = store;
  const loads: string[] = [];
  const provider = scriptedProvider([]);
  const digest = "a".repeat(64);
  const candidates: Control["RoutingCandidate"][] = (["m", "n"] as const).map((modelId) => ({ candidateId: `scripted:${modelId}`, providerId: "scripted", modelId,
    reasoningEfforts: ["none", "low", "medium", "high"], available: true, reason: "none", privacyClass: "approved-egress", costClass: "metered" }));
  const runtime = createNativeSessionRuntime({ cwd, provider: provider.provider, providerId: "scripted", modelId: "m", resolveProvider: () => provider.provider,
    availability: { version: 1, policyDigest: digest, capabilityDigest: digest, profileIds: ["local"], candidates },
    loadModelCapabilityProfile: (providerId, modelId, options) => { loads.push(`${providerId}/${modelId}`); return loadModelCapabilityProfile(providerId, modelId, options); } });
  const config: Control["SessionConfig"] = { configVersion: 1, baselineCandidateId: "scripted:m", reasoningEffort: "none",
    routing: { enabled: true, profileId: "local", candidateIds: ["scripted:m", "scripted:n"], fallbackCandidateId: "scripted:m" }, policyDigest: digest, capabilityDigest: digest };
  try {
    for (let round = 0; round < 3; round++) for (const candidateId of ["scripted:m", "scripted:n"]) expect(runtime.reasoningEffort(config, candidateId, false).effort).toBe("off");
    expect(loads.sort()).toEqual(["scripted/m", "scripted/n"]);
    await setModelCapabilityField("scripted", "m", { path: "reasoning.defaultEffort", value: "high" });
    expect(runtime.reasoningEffort(config, "scripted:m", false).effort).toBe("high");
    expect(runtime.reasoningEffort(config, "scripted:n", false).effort).toBe("off");
    expect(runtime.reasoningEffort(config, "scripted:m", false).effort).toBe("high");
    expect(loads.sort()).toEqual(["scripted/m", "scripted/m", "scripted/n", "scripted/n"]);
  } finally {
    if (saved === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = saved;
    await runtime.stop(); await rm(cwd, { recursive: true, force: true }); await rm(store, { recursive: true, force: true });
  }
});
