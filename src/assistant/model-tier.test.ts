// AC2: the assistant resolves its model through the routing tiers, re-reads the routing config on
// every call, and stores no model id in its data directory.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { normalizeRoutingConfig, type NormalizedRoutingConfig, type RoutingConfigLayer } from "../harness/routing/config";
import type { ModelRef } from "../harness/routing/model-class";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { createRoutingSnapshot, type RoutingModelFacts, type RoutingSnapshot } from "../harness/routing/snapshot";
import type { NormalizedEvent, NormalizedRequest, ProviderPort, StreamOptions } from "../harness/provider/types";
import { assistantConfigPath, ensureAssistantDir } from "./paths";
import { createAssistantProvider } from "./answer-provider";
import { proposeWithModel, resolveAssistantModel, type AssistantModelDeps } from "./model-tier";
import { summariseSpend } from "./spend";
import { spendLinesOf } from "./spend.test-helpers";
import type { AssistantRequest } from "./types";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-tier-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

const ref = (providerId: string, modelId: string): ModelRef => ({ providerId, modelId });
const BASELINE = ref("alpha", "session-default");

function facts(target: ModelRef): RoutingModelFacts {
  return {
    target,
    connected: true,
    credentialsAvailable: true,
    policyAllowed: true,
    parentAllowed: true,
    availability: "available",
    capabilities: [],
    contextLength: 100_000,
    cooldown: false,
    estimatedCostUsd: 0.01,
    observedLatencyMs: 10,
  };
}

/** Categories default to `baseline` until the operator sets them; `auto` lets the tier recommendation pick the class pool. */
function routingFor(light: ModelRef, standard: ModelRef, categories: RoutingConfigLayer["categories"] = { quick: { mode: "auto" }, default: { mode: "auto" } }): NormalizedRoutingConfig {
  const layer: RoutingConfigLayer = {
    schemaVersion: 2,
    ...(categories === undefined ? {} : { categories }),
    classes: {
      light: { candidates: [{ target: light, enabled: true, priority: 1 }], selection: "priority", fallbackClasses: [] },
      standard: { candidates: [{ target: standard, enabled: true, priority: 1 }], selection: "priority", fallbackClasses: [] },
    },
  };
  return normalizeRoutingConfig({ user: layer });
}

/** A routing config the test swaps between calls, and the requests the resolver saw. */
function seams(initial: NormalizedRoutingConfig) {
  const state = { config: initial, loads: 0, requests: [] as RoutingRequest[] };
  const deps: AssistantModelDeps = {
    dir,
    baseline: () => BASELINE,
    loadRouting: () => {
      state.loads += 1;
      return state.config;
    },
    routingSnapshot: ({ config, request }): RoutingSnapshot => {
      state.requests.push(request);
      const targets = Object.values(config.classes).flatMap((entry) => entry.candidates.map((candidate) => candidate.target));
      return createRoutingSnapshot({
        configDigest: config.configDigest,
        observedAt: "2026-12-14T10:00:00.000Z",
        catalogRevision: "catalog-1",
        policyRevision: "policy-1",
        capabilityRevision: "capability-1",
        authFailedProviderIds: [],
        baseline: request.baseline,
        models: [facts(BASELINE), ...targets.map(facts)],
      });
    },
  };
  return { state, deps };
}

describe("resolveAssistantModel", () => {
  test("light and standard resolve to the class pools through an unattended request without a user override", async () => {
    const { state, deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));

    const light = await resolveAssistantModel("light", deps);
    const standard = await resolveAssistantModel("standard", deps);

    expect(light).toMatchObject({ ok: true, tier: "light", model: ref("alpha", "light-1"), modelClass: "light" });
    expect(standard).toMatchObject({ ok: true, tier: "standard", model: ref("alpha", "standard-1"), modelClass: "standard" });

    const [lightRequest, standardRequest] = state.requests;
    expect(lightRequest).toMatchObject({ origin: "unattended", category: "quick", recommendation: { modelClass: "light", source: "agent" } });
    expect(standardRequest).toMatchObject({ origin: "unattended", category: "default", recommendation: { modelClass: "standard", source: "agent" } });
    expect(lightRequest?.userOverride).toBeUndefined();
    expect(standardRequest?.userOverride).toBeUndefined();
    // The baseline is the saved session default and is not pinned.
    expect(lightRequest?.baseline).toEqual(BASELINE);
  });

  test("changing the routing config between two calls changes the model without a restart", async () => {
    const { state, deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));

    const before = await resolveAssistantModel("light", deps);
    state.config = routingFor(ref("beta", "light-2"), ref("alpha", "standard-1"));
    const after = await resolveAssistantModel("light", deps);

    expect(before).toMatchObject({ ok: true, model: ref("alpha", "light-1") });
    expect(after).toMatchObject({ ok: true, model: ref("beta", "light-2") });
    expect(state.loads).toBe(2);
  });

  test("with the quick and default categories left unconfigured routing answers with the saved baseline", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1"), {}));
    expect(await resolveAssistantModel("light", deps)).toMatchObject({ ok: true, model: BASELINE });
  });

  test("a blocked decision comes back as a reason, never a throw", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const blocked: AssistantModelDeps = {
      ...deps,
      routingSnapshot: ({ config, request }) =>
        createRoutingSnapshot({
          configDigest: config.configDigest,
          observedAt: "2026-12-14T10:00:00.000Z",
          catalogRevision: "catalog-1",
          policyRevision: "policy-1",
          capabilityRevision: "capability-1",
          authFailedProviderIds: [],
          baseline: request.baseline,
          models: [{ ...facts(BASELINE), credentialsAvailable: false }, { ...facts(ref("alpha", "light-1")), credentialsAvailable: false }],
        }),
    };
    const result = await resolveAssistantModel("light", blocked);
    expect(result.ok).toBe(false);
  });

  test("a snapshot that throws, or no saved baseline, is a reason and not an exception", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const throwing = await resolveAssistantModel("light", {
      ...deps,
      routingSnapshot: () => {
        throw new Error("catalog offline");
      },
    });
    expect(throwing).toMatchObject({ ok: false });
    if (!throwing.ok) expect(throwing.reason).toContain("catalog offline");

    const { baseline: _omitted, ...withoutBaseline } = deps;
    const missing = await resolveAssistantModel("light", { ...withoutBaseline, baseline: () => undefined });
    expect(missing).toEqual({ ok: false, reason: "no-baseline-model" });
  });

  test("no model id reaches the assistant directory", async () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), `${JSON.stringify({ tiers: { triage: "light", judgement: "standard" } })}\n`);
    const { deps } = seams(routingFor(ref("alpha", "light-secret-model-id"), ref("alpha", "standard-secret-model-id")));

    await resolveAssistantModel("light", deps);
    await resolveAssistantModel("standard", deps);
    await proposeWithModel({ tier: "light", system: "s", user: "u" }, { model: deps, providerFactory: () => fakePort("allow") });

    for (const file of walk(path.join(dir, "assistant"))) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toContain("secret-model-id");
      expect(text).not.toContain("session-default");
    }
  });
});

function fakePort(text: string, onRequest?: (request: NormalizedRequest) => void): ProviderPort {
  return {
    describe: () => ({
      capabilities: {
        streaming: true,
        toolCalls: false,
        parallelToolCalls: false,
        structuredOutput: false,
        reasoningMetadata: false,
        promptCaching: false,
        vision: false,
        tokenCounting: false,
        modelListing: false,
      },
      descriptor: { providerId: "fake" },
    }),
    async *stream(request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
      onRequest?.(request);
      yield { kind: "text_delta", text, sequence: 0, attemptId: opts.attemptId } as NormalizedEvent;
    },
  };
}

function walk(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((name) => {
    const full = path.join(root, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe("proposeWithModel", () => {
  test("runs one turn on the model routing chose and returns the text", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const seen: Array<{ provider: string; model: string }> = [];
    let userText = "";
    const result = await proposeWithModel(
      { tier: "light", system: "you triage", user: "request text" },
      {
        model: deps,
        providerFactory: (provider, model) => {
          seen.push({ provider, model });
          return fakePort("allow: read only", (request) => {
            userText = String(request.messages[0]?.content ?? "");
          });
        },
        env: { ALPHA_API_KEY: "x" },
      },
    );

    expect(result).toMatchObject({ ok: true, text: "allow: read only", model: ref("alpha", "light-1") });
    expect(seen).toEqual([{ provider: "alpha", model: "light-1" }]);
    expect(userText).toBe("request text");
  });

  test("no credential means ok:false so the caller escalates", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const result = await proposeWithModel(
      { tier: "standard", system: "s", user: "u" },
      { model: deps, env: {}, preferSavedShell: false },
    );
    expect(result).toMatchObject({ ok: false, reason: "no-credential" });
  });

  test("a provider error and an exception both come back as reasons", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const errored = await proposeWithModel(
      { tier: "light", system: "s", user: "u" },
      {
        model: deps,
        providerFactory: () => ({
          describe: () => fakePort("").describe(),
          async *stream(_request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
            yield { kind: "provider_error", error: { kind: "rate_limit", message: "slow down" }, sequence: 0, attemptId: opts.attemptId } as unknown as NormalizedEvent;
          },
        }),
      },
    );
    expect(errored).toMatchObject({ ok: false, reason: "provider-error" });

    const thrown = await proposeWithModel(
      { tier: "light", system: "s", user: "u" },
      {
        model: deps,
        providerFactory: () => {
          throw new Error("boom");
        },
      },
    );
    expect(thrown).toMatchObject({ ok: false, reason: "exception" });
  });

  test("an empty answer is not an answer", async () => {
    const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
    const result = await proposeWithModel({ tier: "light", system: "s", user: "u" }, { model: deps, providerFactory: () => fakePort("   ") });
    expect(result).toMatchObject({ ok: false, reason: "empty-answer" });
  });
});

test("each request the assistant judges is its own line of the spend ledger, also when the call fails (ADR-0006)", async () => {
  const { deps } = seams(routingFor(ref("alpha", "light-1"), ref("alpha", "standard-1")));
  const request: AssistantRequest = {
    id: "r1", sessionId: "s1", project: "/work/app", class: "read-only-tool", kind: "read", tool: "read_file", args: { path: "a.ts" },
    reason: "read", raisedAt: "2026-12-14T10:00:00.000Z", sessionStateRef: "state-1",
  };
  const cut: ProviderPort = { ...fakePort(""), stream: async function* () { yield { kind: "text_delta", text: "al", sequence: 0, attemptId: "a" } as NormalizedEvent; throw new Error("cut"); } };
  const counted: ProviderPort = { ...fakePort(""), stream: async function* () { yield { kind: "usage_update", usage: { inputTokens: 70, outputTokens: 8 }, sequence: 0, attemptId: "a" } as NormalizedEvent; } };
  const ports = [counted, cut];
  const provider = createAssistantProvider({ dir, proposeDeps: { model: deps, providerFactory: () => ports.shift()! } });
  const lines = await spendLinesOf(async () => {
    await provider.consider(request);
    await provider.consider(request);
  });
  const same = { sessionId: "s1", projectRoot: "/work/app", surface: "assistant-decider", provider: "alpha", model: "light-1", costUsd: null };
  expect(lines).toMatchObject([{ ...same, tokens: { in: 70, out: 8 } }, { ...same, tokens: null }]);
  expect(summariseSpend({ calls: lines, driven: [] }, { since: new Date(0), until: new Date(Date.now() + 1000) }).assistantTotal.calls).toBe(2);
});
