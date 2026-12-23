// The facts a child's model is routed on, assembled in one place.
//
// `spawn_subagent` routes a worker by them, and `keryx flow task plan` asks the same question before the dispatch
// (`src/commands/subagent-routing.ts`). A second copy of the rules would let the plan name a model the worker does not
// run on, so whatever the dispatcher permits is decided here and nowhere else.

import {
  isModelIdExternal,
  isProviderIdExternal,
  loadExternalProvidersConfig,
  type ExternalProvidersConfig,
} from "../../lib/external-providers";
import { resolveExternalSetting } from "../../lib/external-switch";
import { providerClassIn, resolveChildModel } from "../child/model";
import { shellChildReadOnlyProfile } from "../policy/profiles";
import type { ProviderDescription } from "../provider/types";
import { modelRefKey, type ModelRef } from "./model-class";
import { loadModelProfiles, type ModelProfile } from "./model-profile";
import { inspectProviderRoutingFacts, routingPolicyRevision } from "./provider-facts";
import type { RoutingRequest } from "./routing-request";
import type { RoutingSnapshot } from "./snapshot";
import { buildCatalogRoutingSnapshot, catalogRoutingRevision } from "./snapshot-adapter";
import type { FlatPickerProvider } from "./table";

export interface ChildRoutingFactsInput {
  /** The model the parent runs on: the baseline of every request. */
  readonly session: ModelRef;
  /** The rows a route may rest on. When there are none, only the session's provider counts as listed. */
  readonly catalog: readonly FlatPickerProvider[];
  /** The project whose external-provider switch applies. */
  readonly projectRoot: string;
  readonly configDir?: string | undefined;
  readonly observedAt: string;
  /** What the runtime says of a model; `undefined` when it cannot say. */
  readonly describe: (target: ModelRef) => ProviderDescription | undefined;
}

export interface ChildRoutingFacts {
  readonly external: { readonly on: boolean; readonly config: ExternalProvidersConfig };
  readonly profiles: Record<string, ModelProfile>;
  /** The external-provider switch lets this model be used. */
  externalPolicyAllowed(providerId: string, modelId: string): boolean;
  /** A read-only child of this session may run on this model. */
  childAuthorized(providerId: string, modelId: string): boolean;
  snapshot(request: RoutingRequest, configDigest: string): RoutingSnapshot;
}

export async function childRoutingFacts(input: ChildRoutingFactsInput): Promise<ChildRoutingFacts> {
  const { session, catalog, configDir, observedAt } = input;
  const setting = await resolveExternalSetting({ cwd: input.projectRoot, ...(configDir === undefined ? {} : { dir: configDir }) });
  const external = { on: setting.value === "on", config: loadExternalProvidersConfig(configDir).config };
  const allowedProviders = new Set(catalog.length > 0 ? catalog.map((row) => row.name) : [session.providerId]);

  const externalPolicyAllowed = (providerId: string, modelId: string): boolean =>
    external.on || (!isProviderIdExternal(providerId, external.config) && !isModelIdExternal(modelId, external.config));
  const childAuthorized = (providerId: string, modelId: string): boolean =>
    resolveChildModel(
      session,
      { kind: "explicit", providerId, modelId },
      { allowedProviders, policy: shellChildReadOnlyProfile(), providerClass: providerClassIn(configDir) },
    ).ok;

  const isSession = (target: ModelRef): boolean => modelRefKey(target) === modelRefKey(session);
  const credentialsAvailable = (target: ModelRef): boolean => allowedProviders.has(target.providerId);
  const policyAllowed = (target: ModelRef): boolean => externalPolicyAllowed(target.providerId, target.modelId);
  const parentAllowed = (target: ModelRef): boolean => childAuthorized(target.providerId, target.modelId);

  const targetsByKey = new Map<string, ModelRef>();
  for (const row of catalog) {
    for (const modelId of row.models ?? []) {
      const target = { providerId: row.name, modelId };
      targetsByKey.set(modelRefKey(target), target);
    }
  }
  targetsByKey.set(modelRefKey(session), session);
  const targets = [...targetsByKey.values()];

  const providerFacts = inspectProviderRoutingFacts(targets, input.describe);
  const profiles = loadModelProfiles(configDir, () => Date.parse(observedAt));
  const policyRevision = routingPolicyRevision(targets, (target) => ({
    credentialsAvailable: credentialsAvailable(target),
    policyAllowed: policyAllowed(target),
    parentAllowed: parentAllowed(target),
    cooldown: false,
  }));

  return {
    external,
    profiles,
    externalPolicyAllowed,
    childAuthorized,
    snapshot: (request, configDigest) =>
      buildCatalogRoutingSnapshot({
        configDigest,
        observedAt,
        catalogRevision: catalogRoutingRevision(catalog, profiles),
        policyRevision,
        capabilityRevision: providerFacts.capabilityRevision,
        baseline: session,
        providers: catalog,
        profiles,
        request,
        policy: {
          credentialsAvailable,
          policyAllowed,
          parentAllowed,
          availability: (target) => (isSession(target) && credentialsAvailable(target) ? "available" : undefined),
          // The parent is calling a tool on its own model, which proves that
          // model makes tool calls even when its static description omits it.
          capabilities: (target) => {
            const known = providerFacts.capabilities(target);
            return isSession(target) && !known.includes("tools") ? [...known, "tools"] : known;
          },
          cooldown: () => false,
          observedLatencyMs: () => null,
        },
      }),
  };
}
