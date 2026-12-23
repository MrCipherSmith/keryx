// Model tier resolution for the assistant (flow 540, task T5, plan decision 4, AC2).
//
// The assistant has no model of its own. It asks routing for a tier, `light` for triage or
// `standard` for judgement, on every call. Three consequences, each held by a test:
//
//   - The routing config is re-read on every call (`loadRouting`), so an operator who edits the tier
//     pools changes the next answer without restarting the process.
//   - No model id is ever cached or written. This module returns the chosen `ModelRef` to its caller
//     and keeps none; src/assistant/ writes no model id to disk except into a journal record the
//     caller builds (A1.6), which is an audit entry, not configuration.
//   - The request is not pinned. It follows src/harness/routing/unattended-adapter.ts (origin
//     "unattended", no user override) but does NOT pin the baseline: the baseline is only the user's
//     saved session default, and routing is free to choose the tier's pool instead.
//
// No new routing category exists; `light` asks the "quick" category and `standard` the "default"
// one, both with an `agent` recommendation of the matching model class.
//
// `proposeWithModel` is a thin one-shot over `runModelTurn`. It never throws and returns a reason
// when it cannot produce text (no credential, provider error, empty answer, exception) so the caller
// escalates to the operator. Text sent as `user` is project content: the caller wraps request text
// as untrusted data before it gets here (R9, A1.4).

import { randomUUID } from "node:crypto";
import { loadOrRefreshProviderCatalog, catalogToFlatPickerProviders } from "../harness/provider-catalog";
import type { NormalizedUsage } from "../harness/provider/types";
import type { ModelCallListener } from "../harness/provider/model-call-meter";
import { hasCredential, runModelTurn, type ModelTurnInput } from "../harness/provider/single-turn";
import { routingDigest, type NormalizedRoutingConfig } from "../harness/routing/config";
import type { ModelClass, ModelRef } from "../harness/routing/model-class";
import { loadModelProfiles } from "../harness/routing/model-profile";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { resolveRoutingForRuntime } from "../harness/routing/routing-runtime";
import { loadRouting } from "../harness/routing/settings";
import type { RoutingSnapshot } from "../harness/routing/snapshot";
import { buildCatalogRoutingSnapshot } from "../harness/routing/snapshot-adapter";
import { keryxConfigDir } from "../lib/config-dir";
import { externalBlockReason, loadExternalProvidersConfig } from "../lib/external-providers";
import { resolveExternalSetting } from "../lib/external-switch";
import { envWithSavedApiKeys, loadShellConfig } from "../lib/shell-config";
import type { AssistantTier } from "./types";

/** The routing category and class each tier asks for. */
const TIER_REQUEST: Readonly<Record<AssistantTier, { category: "quick" | "default"; modelClass: ModelClass }>> = {
  light: { category: "quick", modelClass: "light" },
  standard: { category: "default", modelClass: "standard" },
};

/** What routing is told a triage or judgement turn needs. A single text completion, no tools. */
const INPUT_TOKENS_REQUIRED = 4_000;
const OUTPUT_TOKENS_RESERVED = 1_024;

/** Seams. Production passes none; tests inject the config, the snapshot and the baseline. */
export interface AssistantModelDeps {
  /** The user-global keryx directory seam (`keryxConfigDir(dir)`). */
  dir?: string;
  /** Test seam; production reads the routing settings. Called on every resolve. */
  loadRouting?: (cwd: string) => NormalizedRoutingConfig;
  /** Test seam for a current routing snapshot; production builds one from the live provider catalogue. */
  routingSnapshot?: (input: {
    config: NormalizedRoutingConfig;
    request: RoutingRequest;
    baseline: ModelRef;
  }) => RoutingSnapshot | Promise<RoutingSnapshot>;
  /** Test seam for the baseline; production reads the saved shell config (`provider` and `model`). */
  baseline?: () => ModelRef | undefined;
}

export type AssistantModelResolution =
  | { ok: true; tier: AssistantTier; model: ModelRef; modelClass: ModelClass; receiptId: string }
  | { ok: false; reason: string };

function savedBaseline(dir: string | undefined): ModelRef | undefined {
  const shell = loadShellConfig(dir);
  return shell.provider !== undefined && shell.model !== undefined ? { providerId: shell.provider, modelId: shell.model } : undefined;
}

async function liveSnapshot(deps: AssistantModelDeps, config: NormalizedRoutingConfig, request: RoutingRequest, baseline: ModelRef): Promise<RoutingSnapshot> {
  const env = envWithSavedApiKeys(process.env, deps.dir);
  const cwd = keryxConfigDir(deps.dir);
  const [catalog, external] = await Promise.all([
    loadOrRefreshProviderCatalog({ fetch: globalThis.fetch, env, ...(deps.dir === undefined ? {} : { dir: deps.dir }) }),
    resolveExternalSetting({ cwd, ...(deps.dir === undefined ? {} : { dir: deps.dir }) }),
  ]);
  const externalPolicy = loadExternalProvidersConfig(deps.dir).config;
  const observedAt = new Date().toISOString();
  const providers = catalogToFlatPickerProviders(catalog, { withStatusRows: true });
  const profiles = loadModelProfiles(deps.dir, () => Date.parse(observedAt));
  return buildCatalogRoutingSnapshot({
    baseline,
    configDigest: config.configDigest,
    observedAt,
    policyRevision: routingDigest({ external, externalPolicy }),
    capabilityRevision: routingDigest({ baseline, shape: "assistant-text-turn" }),
    providers,
    profiles,
    request,
    policy: {
      credentialsAvailable: (target) => hasCredential(target.providerId, env, deps.dir),
      policyAllowed: (target) => external.value === "on" || externalBlockReason(target.providerId, target.modelId, externalPolicy) === undefined,
      // The assistant is a root task: there is no parent scope to inherit or widen.
      parentAllowed: () => true,
      // A text completion needs no tool, vision or structured-output capability.
      capabilities: () => [],
      cooldown: () => false,
      observedLatencyMs: () => null,
    },
  });
}

/**
 * Ask routing which model serves `tier` right now. Re-reads the routing config; keeps nothing.
 * Never throws: every failure is a reason the caller turns into an escalation.
 */
export async function resolveAssistantModel(tier: AssistantTier, deps: AssistantModelDeps = {}): Promise<AssistantModelResolution> {
  try {
    const baseline = (deps.baseline ?? (() => savedBaseline(deps.dir)))();
    if (baseline === undefined) return { ok: false, reason: "no-baseline-model" };
    const cwd = keryxConfigDir(deps.dir);
    const config = deps.loadRouting === undefined ? loadRouting(cwd, deps.dir) : deps.loadRouting(cwd);
    const wanted = TIER_REQUEST[tier];
    const request: RoutingRequest = {
      requestId: `assistant-${tier}-${randomUUID()}`,
      category: wanted.category,
      origin: "unattended",
      baseline,
      requirements: { capabilities: [], inputTokensRequired: INPUT_TOKENS_REQUIRED, outputTokensReserved: OUTPUT_TOKENS_RESERVED },
      recommendation: { modelClass: wanted.modelClass, source: "agent" },
    };
    const snapshot = deps.routingSnapshot === undefined
      ? await liveSnapshot(deps, config, request, baseline)
      : await deps.routingSnapshot({ config, request, baseline });
    const { receiptId, decision } = resolveRoutingForRuntime({ request, snapshot, config });
    if (decision.status === "selected") {
      return { ok: true, tier, model: decision.selection, modelClass: decision.selectedClass ?? wanted.modelClass, receiptId };
    }
    return { ok: false, reason: decision.status === "blocked" ? `routing-blocked: ${decision.reason}` : `routing-${decision.status}` };
  } catch (error) {
    return { ok: false, reason: `routing-failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface ProposeInput {
  tier: AssistantTier;
  /** Trusted instruction. */
  system: string;
  /** Request content, already wrapped as untrusted data by the caller. */
  user: string;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** The model call this makes, however it ends (the spend ledger). */
  onModelCall?: ModelCallListener;
}

export interface ProposeDeps {
  model?: AssistantModelDeps;
  providerFactory?: ModelTurnInput["providerFactory"];
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  preferSavedShell?: boolean;
}

export type ProposeResult =
  | { ok: true; text: string; model: ModelRef; tier: AssistantTier; usage?: NormalizedUsage }
  | { ok: false; reason: string };

/**
 * One model turn on the tier's model. `ok: false` carries the reason; the caller escalates on it.
 * `reason` is one of: a routing reason (see `resolveAssistantModel`), `no-credential`,
 * `provider-error`, `empty-answer`, `exception`.
 */
export async function proposeWithModel(input: ProposeInput, deps: ProposeDeps = {}): Promise<ProposeResult> {
  const resolved = await resolveAssistantModel(input.tier, deps.model ?? {});
  if (!resolved.ok) return resolved;
  try {
    const turn = await runModelTurn({
      provider: resolved.model.providerId,
      model: resolved.model.modelId,
      system: input.system,
      user: input.user,
      requestId: `assistant-${input.tier}`,
      ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.onModelCall === undefined ? {} : { onModelCall: input.onModelCall }),
      ...(deps.providerFactory === undefined ? {} : { providerFactory: deps.providerFactory }),
      ...(deps.env === undefined ? {} : { env: deps.env }),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      ...(deps.preferSavedShell === undefined ? {} : { preferSavedShell: deps.preferSavedShell }),
    });
    if (!turn.credentialAvailable && deps.providerFactory === undefined) return { ok: false, reason: "no-credential" };
    if (turn.error !== undefined) return { ok: false, reason: "provider-error" };
    if (turn.text.trim().length === 0) return { ok: false, reason: "empty-answer" };
    return {
      ok: true,
      text: turn.text,
      model: resolved.model,
      tier: input.tier,
      ...(turn.usage === undefined ? {} : { usage: turn.usage }),
    };
  } catch {
    return { ok: false, reason: "exception" };
  }
}
