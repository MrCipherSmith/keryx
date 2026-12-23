// The model a keryx shell will run a flow task's worker on, asked before the dispatch (flow 571).
//
// `spawn_subagent` picks a worker's model from the operator's routing settings (category `subagents`). The task's tier
// reaches it only as `model_class`, a recommendation that counts while that category is `auto`; no caller can name a
// model. A record that names the tier's own model therefore can name one that does no work. This module puts the same
// request to the same resolver over the same facts, and rewrites the record to what routing answers.

import { normaliseModelId, type ModelTier, type SessionModelContext } from "../gdskills/model-tier";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import { providerClassIn, resolveChildModel } from "../harness/child/model";
import { shellChildReadOnlyProfile } from "../harness/policy/profiles";
import { makeProvider } from "../harness/provider/make-provider";
import type { NormalizedRoutingConfig } from "../harness/routing/config";
import type { RoutingDecision } from "../harness/routing/decision";
import { modelRefKey, type ModelClass, type ModelRef } from "../harness/routing/model-class";
import { loadModelProfiles } from "../harness/routing/model-profile";
import { inspectProviderRoutingFacts, routingPolicyRevision } from "../harness/routing/provider-facts";
import { resolveRoutingDecision } from "../harness/routing/resolver";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { observedWithinAvailabilityWindow } from "../harness/routing/session-catalogue";
import { loadRouting } from "../harness/routing/settings";
import { buildCatalogRoutingSnapshot, catalogRoutingRevision } from "../harness/routing/snapshot-adapter";
import type { FlatPickerProvider } from "../harness/routing/table";
import { readCallerCatalogue } from "../lib/caller-catalogue";
import { isModelIdExternal, isProviderIdExternal, loadExternalProvidersConfig } from "../lib/external-providers";
import { resolveExternalSetting } from "../lib/external-switch";
import { envWithSavedApiKeys } from "../lib/shell-config";
import { loadRoutingProviders, sessionRoutingCatalogue } from "./routing-providers";

/** The class a tier is sent as (`model_class`). The flow-orchestrator's `task-lanes.md` states the same mapping. */
export const TIER_MODEL_CLASS: Readonly<Record<ModelTier, ModelClass>> = { light: "light", standard: "standard", deep: "frontier" };

/** A usual worker brief. The dispatcher measures the real one, which only matters to a model with a very small context. */
const REQUIREMENTS: RoutingRequest["requirements"] = { capabilities: ["tools"], inputTokensRequired: 4_096, outputTokensReserved: 4_096 };

export interface SubagentRoutingInput {
  readonly cwd: string;
  /** The session as the shell names it: the dispatcher's baseline. */
  readonly session: SessionModelContext;
  /** What discovery returned; the rows may carry when they were observed. */
  readonly catalog: readonly FlatPickerProvider[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly configDir?: string | undefined;
}

const nameOf = (ref: ModelRef): string => `${ref.providerId}/${ref.modelId}`;

/**
 * The rows a new route may rest on. The dispatcher reloads the shared catalogue before it switches models, so rows a
 * shell handed over that are undated or aged out are replaced by that catalogue. Rows from elsewhere were read just now.
 */
async function routingRows(input: SubagentRoutingInput): Promise<readonly FlatPickerProvider[]> {
  const now = Date.now();
  const provider = input.session.providerId;
  if (input.catalog.some((row) => observedWithinAvailabilityWindow(row, now))) return sessionRoutingCatalogue(input.catalog, provider, now);
  if (readCallerCatalogue(input.env) !== undefined) {
    return sessionRoutingCatalogue(await loadRoutingProviders(false).catch(() => []), provider);
  }
  const observedAt = new Date(now).toISOString();
  return sessionRoutingCatalogue(input.catalog.map((row) => ({ ...row, observedAt: row.observedAt ?? observedAt })), provider, now);
}

/** `spawn_subagent`'s decision for a worker sent with `modelClass`, or with none. Nothing is dispatched or journaled. */
async function decide(input: SubagentRoutingInput, config: NormalizedRoutingConfig): Promise<(modelClass?: ModelClass) => RoutingDecision> {
  const { configDir } = input;
  const env = envWithSavedApiKeys(input.env, configDir);
  const baseline: ModelRef = { providerId: input.session.providerId, modelId: input.session.modelId };
  const isBaseline = (target: ModelRef): boolean => modelRefKey(target) === modelRefKey(baseline);
  const providers = await routingRows(input);
  const external = await resolveExternalSetting({ cwd: input.cwd, ...(configDir === undefined ? {} : { dir: configDir }) });
  const { config: externalConfig } = loadExternalProvidersConfig(configDir);
  const allowedProviders = new Set(providers.map((row) => row.name));
  const credentialsAvailable = (target: ModelRef): boolean => allowedProviders.has(target.providerId);
  const policyAllowed = (target: ModelRef): boolean =>
    external.value === "on" || (!isProviderIdExternal(target.providerId, externalConfig) && !isModelIdExternal(target.modelId, externalConfig));
  const parentAllowed = (target: ModelRef): boolean =>
    resolveChildModel(baseline, { kind: "explicit", ...target }, {
      allowedProviders,
      policy: shellChildReadOnlyProfile(),
      providerClass: providerClassIn(configDir),
    }).ok;
  const targets = [baseline, ...providers.flatMap((row) => (row.models ?? []).map((modelId) => ({ providerId: row.name, modelId })))];
  const facts = inspectProviderRoutingFacts(targets, (target) =>
    makeProvider(target.providerId, target.modelId, { fetch, env, ...(configDir === undefined ? {} : { configDir }) }).describe());
  const profiles = loadModelProfiles(configDir);
  const observedAt = new Date().toISOString();

  return (modelClass) => {
    const request: RoutingRequest = {
      requestId: `task-tier:${modelClass ?? "none"}`,
      category: "subagents",
      origin: "subagent",
      baseline,
      requirements: REQUIREMENTS,
      // With no class and no classifier to ask, the dispatcher routes by the setting for a failed classification.
      ...(modelClass === undefined ? { classification: { status: "failed" } } : { recommendation: { modelClass, source: "agent" } }),
    };
    const snapshot = buildCatalogRoutingSnapshot({
      configDigest: config.configDigest,
      observedAt,
      catalogRevision: catalogRoutingRevision(providers, profiles),
      policyRevision: routingPolicyRevision(targets, (target) => [credentialsAvailable(target), policyAllowed(target), parentAllowed(target)]),
      capabilityRevision: facts.capabilityRevision,
      baseline,
      providers,
      profiles,
      request,
      policy: {
        credentialsAvailable,
        policyAllowed,
        parentAllowed,
        availability: (target) => (isBaseline(target) && credentialsAvailable(target) ? "available" : undefined),
        // The session's model is making tool calls already, whatever its description says.
        capabilities: (target) => {
          const known = facts.capabilities(target);
          return isBaseline(target) && !known.includes("tools") ? [...known, "tools"] : known;
        },
        cooldown: () => false,
        observedLatencyMs: () => null,
      },
    });
    return resolveRoutingDecision(request, snapshot, config);
  };
}

/** Why a decision selected nothing. */
function refusal(decision: RoutingDecision): string {
  return decision.status === "blocked" ? decision.reason : decision.status;
}

/**
 * `record` (the tier's own size class) as the shell's routing will carry it out. `placement` is kept, so the tier's own
 * model stays visible where routing decides otherwise. Never throws.
 */
export async function routeTaskTierModel(record: TaskTierModel, input: SubagentRoutingInput): Promise<TaskTierModel> {
  const { session } = input;
  const own = record.source === "discovered" ? record.model : null;
  const ownNote = own === null ? "" : ` (the tier's own model is "${own}")`;
  const keepSession = (reasonId: string, why: string): TaskTierModel => ({
    ...record,
    provider: session.providerId,
    model: session.modelId,
    inherit: true,
    source: "session-fallback",
    reason_id: reasonId,
    reason: `${why}; the task keeps the session's model`,
  });
  const refused = (reasonId: string, why: string): TaskTierModel => ({
    ...record,
    provider: null,
    model: null,
    inherit: false,
    source: "routing",
    reason_id: reasonId,
    reason: `${why}; the shell will refuse to dispatch the worker until that is fixed (see \`keryx routing list\`)`,
  });

  let config: NormalizedRoutingConfig;
  try {
    config = loadRouting(input.cwd, input.configDir);
  } catch (error) {
    return refused("routing-invalid", `the routing settings are invalid: ${error instanceof Error ? error.message : String(error)}`);
  }

  const assignment = config.categories.subagents;
  if (assignment.mode === "baseline" && assignment.fallbackClass === undefined) {
    // The tier's own answer already is the session's model: its reason says more than this one would.
    if (own === null || normaliseModelId(own) === normaliseModelId(session.modelId)) return record;
    return keepSession(
      "routing-baseline",
      `keryx shell routes subagents to the session's model whatever their tier${ownNote}; ` +
        "`keryx routing set subagents auto`, with models in the routing classes, lets the tier choose",
    );
  }

  const modelClass = TIER_MODEL_CLASS[record.tier];
  try {
    const at = await decide(input, config);
    const decision = at(modelClass);
    if (decision.status === "selected") {
      const byClass = decision.selectedClass === undefined ? "" : `, class ${decision.selectedClass}`;
      return {
        ...record,
        provider: decision.selection.providerId,
        model: decision.selection.modelId,
        inherit: false,
        source: "routing",
        reason_id: "routing-selected",
        reason: `keryx shell routes tier ${record.tier} (model_class ${modelClass}) to "${nameOf(decision.selection)}" (subagents: ${assignment.mode}${byClass})${ownNote}`,
      };
    }
    const why = `keryx shell's routing refuses tier ${record.tier} (model_class ${modelClass}): ${refusal(decision)}`;
    // An inherited record is dispatched without a class. Only `auto` reads the class, so only there can that differ.
    if (assignment.mode === "auto" && config.classifier.chain.length === 0) {
      const plain = at();
      if (plain.status === "selected" && modelRefKey(plain.selection) === modelRefKey(session)) return keepSession("routing-class-refused", why);
    }
    return refused("routing-refused", why);
  } catch (error) {
    return refused("routing-refused", `keryx shell's routing could not be resolved: ${error instanceof Error ? error.message : String(error)}`);
  }
}
