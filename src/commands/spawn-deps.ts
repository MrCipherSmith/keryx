// The one place a session's `spawn_subagent` dependencies are assembled
// (Keryx Desktop Client M2a, D-12).
//
// `keryx shell` (`makeAgentDeps`) and `keryx acp --profile shell` (`acp/shell-roster.ts`) both
// offer `spawn_subagent`; they differ in what surrounds it — a TUI sidebar or a JSON-RPC
// notification, a terminal's operator or a desktop client — not in how the parent model, the
// provider factory, the routing hints, the hook runtime and the slate are wired. This function is
// that wiring, extracted from `makeAgentDeps` rather than copied, so a change to it reaches both.
//
// A host passes what is its own: where fleet events go, which providers are detected, and whether
// the external runtime exists (`nativeOnly` for a host without one).

import { loadRankHints } from "../harness/routing/model-profile";
import { createTierRankHost } from "../harness/routing/tier-rank-agent";
import type { ProviderPort } from "../harness/provider/types";
import type { SessionRoutingCatalogue } from "../harness/routing/session-catalogue";
import type { FlatPickerProvider } from "../harness/routing/table";
import { routedProviderBaseUrl } from "../lib/shell-config";
import type { SpawnSubagentToolDeps } from "../harness/tool/builtin/spawn-subagent-tool";

export interface SessionSpawnDepsInput {
  /** The session's working directory (parent-scoped: routing config, budget ledger, ephemeral slate). */
  readonly cwd: string;
  /** The user's keryx config directory, where per-provider endpoints are saved; omitted: the default one. */
  readonly configDir?: string;
  /** The parent's model, read at spawn time: a `/model` switch mid-session is followed. */
  readonly getParentModel: SpawnSubagentToolDeps["getParentModel"];
  /** The review this session runs, as its host started it; read at each dispatch. */
  readonly getSessionReview?: SpawnSubagentToolDeps["getSessionReview"];
  /** PAI-FKQQ3KWL96: session id for child orchestrator-log isolation. */
  readonly getSessionId?: SpawnSubagentToolDeps["getSessionId"];
  /** The host's provider factory; a child on the parent's provider inherits the parent's endpoint, any other the one saved for its provider. */
  readonly providerFactory: (providerId: string, modelId: string, baseUrl?: string) => ProviderPort;
  /** Credentialed providers a child may route to, with their models (see `getDetectedProviders`). */
  readonly refreshRoutingProviders?: SpawnSubagentToolDeps["refreshRoutingProviders"];
  readonly getDetectedProviders: SpawnSubagentToolDeps["getDetectedProviders"];
  readonly onFleetEvent?: SpawnSubagentToolDeps["onFleetEvent"];
  /** The spend ledger's hook: every provider request a native child makes. */
  readonly onChildCall?: SpawnSubagentToolDeps["onChildCall"];
  readonly hooks?: SpawnSubagentToolDeps["hooks"];
  readonly onLedgerReady?: SpawnSubagentToolDeps["onLedgerReady"];
  readonly getSlateSession?: SpawnSubagentToolDeps["getSlateSession"];
  /** Absent: a dispatch asking for an external runtime is refused. */
  readonly runExternal?: SpawnSubagentToolDeps["runExternal"];
  /** A host with no external runtime says so; the tool then refuses `runtime.kind: "external"` by name. */
  readonly nativeOnly?: boolean;
  /** keryx-external-child-channel §5.1: the session's channel, for `runtime.managed: true`. Absent: refused by name. */
  readonly startManagedChild?: SpawnSubagentToolDeps["startManagedChild"];
  /** D-11: why a managed start cannot run now, read before its approval. */
  readonly managedStartRefusal?: SpawnSubagentToolDeps["managedStartRefusal"];
  /** Why a managed child cannot take a brief, read before its approval. */
  readonly managedBriefRefusal?: SpawnSubagentToolDeps["managedBriefRefusal"];
  /** Why a one-shot external run cannot start from a turn of the given origin, asked before the call's approval. */
  readonly externalStartRefusal?: SpawnSubagentToolDeps["externalStartRefusal"];
}

/** The endpoint a session's child is built with: the one the dispatcher named, else {@link routedProviderBaseUrl}'s. */
export function childProviderBaseUrl(
  parent: { readonly providerId: string; readonly baseUrl?: string | undefined },
  providerId: string,
  childBaseUrl: string | undefined,
  configDir?: string,
): string | undefined {
  return childBaseUrl ?? routedProviderBaseUrl(parent, providerId, configDir);
}

/**
 * What a host that keeps a routing catalogue hands the dispatcher: the reload to run before a dispatch that may switch
 * models, and the rows to route from. Those are the catalogue's while it holds rows a route may rest on; until its
 * first load, and whenever it holds none, they are the host's own (`fallback`: what it detected at startup, which on a
 * launch from a saved selection is the session's provider alone). `merge` is applied to either.
 */
export function routingCatalogueSpawnDeps(
  catalogue: SessionRoutingCatalogue,
  sessionProviderId: () => string,
  fallback: () => readonly FlatPickerProvider[],
  merge: (rows: readonly FlatPickerProvider[]) => readonly FlatPickerProvider[] = (rows) => rows,
): { refreshRoutingProviders: () => Promise<void>; getDetectedProviders: SpawnSubagentToolDeps["getDetectedProviders"] } {
  return {
    refreshRoutingProviders: catalogue.refresh,
    getDetectedProviders: (lookup) => merge(catalogue.rows(sessionProviderId(), lookup) ?? fallback()),
  };
}

/** The `SpawnSubagentToolDeps` for one session. */
export function buildSessionSpawnDeps(input: SessionSpawnDepsInput): SpawnSubagentToolDeps {
  const baseUrlFor = (providerId: string, childBaseUrl: string | undefined): string | undefined =>
    childProviderBaseUrl(input.getParentModel(), providerId, childBaseUrl, input.configDir);
  return {
    cwd: input.cwd,
    ...(input.nativeOnly === true ? { nativeOnly: true } : {}),
    ...(input.onFleetEvent !== undefined ? { onFleetEvent: input.onFleetEvent } : {}),
    ...(input.onChildCall !== undefined ? { onChildCall: input.onChildCall } : {}),
    // Flow 306 (W6 T13): the session's own hook runtime, so `SubagentStart`/`SubagentStop` fire and
    // the native child's own tool calls run under `hooks.forChild(...)`.
    ...(input.hooks !== undefined ? { hooks: input.hooks } : {}),
    ...(input.onLedgerReady !== undefined ? { onLedgerReady: input.onLedgerReady } : {}),
    getParentModel: input.getParentModel,
    ...(input.getSessionReview !== undefined ? { getSessionReview: input.getSessionReview } : {}),
    ...(input.getSessionId !== undefined ? { getSessionId: input.getSessionId } : {}),
    makeProvider: (providerId, modelId, childBaseUrl) =>
      input.providerFactory(providerId, modelId, baseUrlFor(providerId, childBaseUrl)),
    describeProvider: (providerId, modelId, childBaseUrl) =>
      input.providerFactory(providerId, modelId, baseUrlFor(providerId, childBaseUrl)).describe(),
    getDetectedProviders: input.getDetectedProviders,
    ...(input.refreshRoutingProviders ? { refreshRoutingProviders: input.refreshRoutingProviders } : {}),
    getRankHints: (providerId) => loadRankHints(providerId),
    // Flow 358: when the size words and version cannot settle a `model_tier`, a one-shot call on
    // the provider's light tier orders the discovered models; any failure keeps the session model.
    tierRank: createTierRankHost(),
    ...(input.getSlateSession !== undefined ? { getSlateSession: input.getSlateSession } : {}),
    ...(input.runExternal !== undefined ? { runExternal: input.runExternal } : {}),
    ...(input.startManagedChild !== undefined ? { startManagedChild: input.startManagedChild } : {}),
    ...(input.managedStartRefusal !== undefined ? { managedStartRefusal: input.managedStartRefusal } : {}),
    ...(input.managedBriefRefusal !== undefined ? { managedBriefRefusal: input.managedBriefRefusal } : {}),
    ...(input.externalStartRefusal !== undefined ? { externalStartRefusal: input.externalStartRefusal } : {}),
  };
}

/**
 * The detected providers with the session's own provider always present (it is the one a child
 * inherits), a detected entry replacing the placeholder in place so detection order is kept.
 * `models` is carried through, never flattened to names: `buildTierMap` ranks exactly these ids,
 * and a names-only list starves discovery so every tier resolves to the session model.
 */
export function withSessionProvider(
  sessionProviderId: string,
  detected: readonly { readonly name: string; readonly models?: readonly string[] }[],
): { name: string; models: readonly string[] }[] {
  const byName = new Map<string, { name: string; models: readonly string[] }>();
  byName.set(sessionProviderId, { name: sessionProviderId, models: [] });
  for (const entry of detected) byName.set(entry.name, { name: entry.name, models: entry.models ?? [] });
  return [...byName.values()];
}
