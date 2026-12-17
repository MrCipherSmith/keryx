// TST-R4-W6-F-001: the config-dir bound classifier must reach the child-model gate
// through spawnSubagent (orchestrate.ts) and spawnChild (spawn.ts). The account lives
// only in a temp config dir; the default data dir is an empty one, so a hop that drops
// the bound classifier falls back to the default dir and sees the account as unknown.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount } from "../../lib/provider-accounts";
import type { PolicyProfile } from "../policy/types";
import type { Provenance } from "../session/types";
import { RemainingBudgetLedger } from "./ledger";
import { spawnSubagent, type SpawnSubagentRequest, type SubagentContext } from "./orchestrate";
import { providerClassIn } from "./model";
import { spawnChild, type SpawnChildDeps, type SpawnChildInput } from "./spawn";

const roots: string[] = [];
let savedXdg: string | undefined;
const tempDir = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-child-class-wiring-"));
  roots.push(root);
  return root;
};
beforeEach(() => {
  savedXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = tempDir();
});
afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdg;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const trustedLocal: PolicyProfile = {
  schemaVersion: 1,
  profileId: "monitored-trusted-local",
  profileVersion: "1.0.0",
  fingerprint: "f".repeat(64),
  trustMode: "trusted-local",
  defaults: { read: "allow", write: "ask", shell: "ask", network: "allow", delegate: "ask" },
  requiredControls: { isolation: "not-required", redactionFailure: "deny", networkBrokerFailure: "deny" },
};
const provenance: Provenance = { provenanceId: "prov-parent", trustLevel: "trusted", sourceKind: "harness-run" };
const deps = (): SpawnChildDeps => {
  let n = 0;
  return { idSeq: () => `id-${n++}`, clock: () => "1970-01-01T00:00:00.000Z" };
};
const childRequest = (account: string): SpawnSubagentRequest => ({
  attempt: { attemptId: "attempt-1", number: 1 },
  branchId: "branch-1",
  budgetRequest: { reservationId: "res-1", maxRuntimeMs: 10_000, maxToolCalls: 5 },
  policyRequest: trustedLocal,
  durableResultArtifact: { artifactId: "art-1", kind: "final-report", hash: "d".repeat(64) },
  modelRequest: { kind: "explicit", providerId: account, modelId: "deepseek-chat" },
});

describe("the bound provider classifier reaches the child-model gate", () => {
  test("spawnSubagent: ctx.providerClass resolves an account of its own dir; without it the account is unknown", () => {
    const dir = tempDir();
    const account = addProviderAccount("deepseek", {}, dir);
    const ctx = (extra: Partial<SubagentContext>): SubagentContext => ({
      parentRunId: "run-parent",
      parentSessionId: "session-parent",
      parentProvenance: provenance,
      contextManifestHash: "c".repeat(64),
      canonicalContractVersion: "1.0.0",
      parentModel: { providerId: "ollama", modelId: "qwen2.5-coder" },
      parentPolicy: trustedLocal,
      ledger: new RemainingBudgetLedger({ maxRuntimeMs: 100_000, maxToolCalls: 40 }),
      detected: [{ name: "ollama" }, { name: account }],
      ...extra,
    });
    const bound = spawnSubagent(childRequest(account), ctx({ providerClass: providerClassIn(dir) }), deps());
    expect(bound.ok).toBe(true);
    if (!bound.ok) throw new Error(bound.reason);
    expect(bound.runModel).toEqual({ provider: account, model: "deepseek-chat" });
    const unbound = spawnSubagent(childRequest(account), ctx({}), deps());
    expect(unbound.ok).toBe(false);
  });

  test("spawnChild: input.providerClass resolves an account of its own dir; without it the account is unknown", () => {
    const dir = tempDir();
    const account = addProviderAccount("deepseek", {}, dir);
    const request = childRequest(account);
    const input = (extra: Partial<SpawnChildInput>): SpawnChildInput => ({
      parentRunId: "run-parent",
      parentSessionId: "session-parent",
      parentProvenance: provenance,
      contextManifestHash: "c".repeat(64),
      canonicalContractVersion: "1.0.0",
      parentRemainingBudget: { maxRuntimeMs: 100_000, maxToolCalls: 40 },
      parentPolicy: trustedLocal,
      childRequest: {
        attempt: request.attempt,
        branchId: request.branchId,
        budgetRequest: request.budgetRequest,
        policyRequest: request.policyRequest,
        durableResultArtifact: request.durableResultArtifact,
        ...(request.modelRequest !== undefined ? { modelRequest: request.modelRequest } : {}),
      },
      parentModel: { providerId: "ollama", modelId: "qwen2.5-coder" },
      allowedProviders: new Set(["ollama", account]),
      ...extra,
    });
    const bound = spawnChild(input({ providerClass: providerClassIn(dir) }), deps());
    expect(bound.ok).toBe(true);
    expect(spawnChild(input({}), deps()).ok).toBe(false);
  });
});
