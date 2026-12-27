// Flow 305 (Flow A) — the routing table: category -> model. PRD §4/§5,
// docs/requirements/keryx-jev-router/PRD.md.
//
// The category vocabulary, the assignment shape, the "is this connected"
// predicate and the flat model picker. Pure, no fs/network access: provider
// lists are handed in already loaded.
import { isDeniedModel } from "../../gdskills/model-denylist";
import type { RoutingTier } from "./model-class";

/**
 * The catalogue of task categories (PRD §4). All eight ship in Flow A; only
 * `review` and `subagents` are actually WIRED to a real call site in v1 (AC5,
 * AC6) — the rest are catalogue entries the table/CLI/TUI already support so a
 * later flow (Flow D) never needs a second migration to add them.
 */
export const ROUTING_CATEGORIES = [
  "default",
  "review",
  "subagents",
  "quick",
  "coding",
  "planning",
  "docs",
  "unattended",
] as const;

export type RoutingCategory = (typeof ROUTING_CATEGORIES)[number];

/** Default model pool for each task, also used when suggesting old pins for migration.
 * The review coordinator and default session still follow explicit or baseline routing.
 */
export const ROUTING_CATEGORY_TIERS: Readonly<Record<RoutingCategory, RoutingTier>> = {
  default: "middle",
  review: "strong",
  subagents: "middle",
  quick: "light",
  coding: "middle",
  planning: "strong",
  docs: "middle",
  unattended: "middle",
};

const ROUTING_CATEGORY_SET: ReadonlySet<string> = new Set(ROUTING_CATEGORIES);

/** Runtime check for a string read off disk / a CLI arg / a modal selection. */
export function isRoutingCategory(value: string): value is RoutingCategory {
  return ROUTING_CATEGORY_SET.has(value);
}

/**
 * What a category resolves to (PRD §5). `session-default` is the unset state —
 * whatever the session's own provider/model currently is. `model` pins an exact
 * `providerId`/`modelId` pair. `provider-default` pins a provider without
 * pinning an exact model id (resolved to that provider's own notion of a
 * default model at the point of use — see `resolveProviderDefaultModelId` in
 * `provider-default.ts`).
 */
export type CategoryAssignment =
  | { readonly kind: "session-default" }
  | { readonly kind: "model"; readonly providerId: string; readonly modelId: string }
  | { readonly kind: "provider-default"; readonly providerId: string };

export const SESSION_DEFAULT_ASSIGNMENT: CategoryAssignment = { kind: "session-default" };

/** One layer's routing table: a partial map, only the categories it actually sets. */
export type RoutingTable = Partial<Record<RoutingCategory, CategoryAssignment>>;

/**
 * Whether `providerId` (and, when given, `modelId`) is one the operator has
 * actually connected — AC10's "same notion of connected as `/connect`".
 * Pure and synchronous by construction: a caller builds this from whatever
 * provider list it already has on hand (`configuredProviders()`,
 * `detectProviders()`, an injected `getDetectedProviders()`), never a NEW
 * live probe triggered by resolution itself. See `connectedPredicateFrom`
 * (below) for the standard way to build one.
 */
export type ConnectedPredicate = (providerId: string, modelId?: string) => boolean;

/** The provider/model the running session uses (flow 468) — always connected and always pickable. */
export interface SessionModelRef {
  readonly providerId: string;
  readonly modelId: string;
}

/** Why a provider/model counts as connected or not against a provider list (flow 468) — the one decision the predicate, the reason text and the picker rows all read, so they cannot drift. */
export type ConnectVerdict = "connected" | "provider-absent" | "provider-auth-failed" | "provider-unlisted" | "model-denied" | "model-absent";

/** `modelId` omitted asks about the provider alone. A row that only reports a status (auth-failed, list unavailable) is never connected. */
function providerVerdict(provider: FlatPickerProvider, modelId?: string): ConnectVerdict {
  if (provider.authFailed === true) return "provider-auth-failed";
  if (provider.listUnavailable !== undefined) return "provider-unlisted";
  if (modelId === undefined) return "connected";
  if (isDeniedModel(modelId)) return "model-denied";
  const models = provider.models;
  // No reported model list at all -> cannot refute a specific model id;
  // treat the PROVIDER's connectedness as the whole answer rather than
  // falsely rejecting a model this list simply never enumerated.
  if (models === undefined || models.length === 0) return "connected";
  return models.includes(modelId) ? "connected" : "model-absent";
}

/** {@link ConnectVerdict} of `providerId`/`modelId` against `providers`; the session shortcut lives in {@link connectedPredicateFrom}, which wraps this. */
export function connectVerdict(providers: readonly FlatPickerProvider[], providerId: string, modelId?: string): ConnectVerdict {
  const provider = providers.find((p) => p.name === providerId);
  return provider === undefined ? "provider-absent" : providerVerdict(provider, modelId);
}

/** Build a `ConnectedPredicate` from a plain provider list (`configuredProviders()`, `detectProviders()`, or an injected `getDetectedProviders()`) — the shared, non-network-probing shape every call site uses. */
export function connectedPredicateFrom(providers: readonly FlatPickerProvider[], session?: SessionModelRef): ConnectedPredicate {
  return (providerId, modelId) => {
    // Flow 468: the provider/model the session is running on is connected by definition, even when the list handed in lacks it (empty or stale catalog).
    if (session !== undefined && providerId === session.providerId && (modelId === undefined || modelId === session.modelId)) return true;
    return connectVerdict(providers, providerId, modelId) === "connected";
  };
}

/** Human-readable form of an assignment, shared by the CLI and the TUI. */
export function describeAssignment(assignment: CategoryAssignment): string {
  switch (assignment.kind) {
    case "session-default":
      return "session default";
    case "model":
      return `${assignment.providerId}/${assignment.modelId}`;
    case "provider-default":
      return `${assignment.providerId} (provider default)`;
    default: {
      const exhaustive: never = assignment;
      return exhaustive;
    }
  }
}

/** One row of the flat model picker (AC4/PRD §7): every connected model, one "provider default" row per connected provider, and one "session default" row. */
export interface FlatModelOption {
  readonly assignment: CategoryAssignment;
  /** `"<providerId>/<modelId>"`, `"<providerId> (provider default)"`, or `"session default"`. */
  readonly label: string;
  /** Lower-cased search text `mountFilterList`'s `matches` filters against. */
  readonly search: string;
}

/** A minimal provider-detection view: just what the flat picker needs. */
export interface FlatPickerProvider {
  readonly name: string;
  readonly models?: readonly string[];
  /** Canonical time when this provider catalogue row was observed. */
  readonly observedAt?: string;
  /** The provider has no listing endpoint. A current model profile supplies availability. */
  readonly profileOnly?: true;
  /**
   * Flow 309, AC4 — `models` is the curated OFFLINE fallback (the provider's
   * live `/models` fetch failed, or it has no live listing endpoint) rather
   * than a live catalog reading. `flatModelOptions` suffixes every model row
   * " (offline list)" so the picker never presents a stale/documentary id as
   * though it were confirmed available. Omitted (the default, `false`) is
   * byte-identical to every caller before flow 309 — `search` is unaffected
   * either way, so filtering by a bare model id still works.
   */
  readonly offline?: boolean;
  /** Flow 468 — the provider is in the catalog but its credential was rejected (`auth-failed`). It carries no models; the Model tab shows it with a `/connect` hint instead of omitting it. */
  readonly authFailed?: boolean;
  /** Flow 468 — the provider is connected but has no model list to show: its live fetch failed (or it has no live endpoint) and there is no curated fallback. The value is the reason ("unreachable", "timed out", "no live listing"); the Model tab shows it instead of omitting the provider, and it is never selectable. */
  readonly listUnavailable?: string;
}

/**
 * Flatten every connected provider's models into ONE list (PRD §7,
 * §Non-goals: never a two-step provider-then-model flow), plus one
 * "provider default" row per connected provider and one "session default" row
 * that clears the category back to unset. What is "connected" is
 * {@link providerVerdict}'s call, the same one resolution makes.
 */
export function flatModelOptions(providers: readonly FlatPickerProvider[], session?: SessionModelRef): FlatModelOption[] {
  const options: FlatModelOption[] = [
    { assignment: SESSION_DEFAULT_ASSIGNMENT, label: "session default", search: "session default" },
  ];
  for (const provider of providers) options.push(...providerOptions(provider, session));
  // Flow 468: the session's own model is always a row, labelled, even when the catalog lacks it (listed once, in place, when it has it).
  if (session !== undefined && !options.some((o) => isSessionAssignment(o.assignment, session))) {
    options.splice(1, 0, sessionModelOption(session));
  }
  return options;
}

const SESSION_SUFFIX = " (current session)";

function isSessionAssignment(assignment: CategoryAssignment, session: SessionModelRef): boolean {
  return assignment.kind === "model" && assignment.providerId === session.providerId && assignment.modelId === session.modelId;
}

function sessionModelOption(session: SessionModelRef): FlatModelOption {
  return {
    assignment: { kind: "model", providerId: session.providerId, modelId: session.modelId },
    label: `${session.providerId}/${session.modelId}${SESSION_SUFFIX}`,
    search: `${session.providerId}/${session.modelId}`.toLowerCase(),
  };
}

/** One provider's picker rows: its "provider default" row, then a row per model it can actually serve. Nothing for a provider that only reports a status. */
function providerOptions(provider: FlatPickerProvider, session?: SessionModelRef): FlatModelOption[] {
  if (providerVerdict(provider) !== "connected") return [];
  const options: FlatModelOption[] = [
    {
      assignment: { kind: "provider-default", providerId: provider.name },
      label: `${provider.name} (provider default)`,
      search: `${provider.name} provider default`.toLowerCase(),
    },
  ];
  const offlineSuffix = provider.offline === true ? " (offline list)" : "";
  for (const modelId of provider.models ?? []) {
    if (providerVerdict(provider, modelId) !== "connected") continue;
    const assignment: CategoryAssignment = { kind: "model", providerId: provider.name, modelId };
    const sessionSuffix = session !== undefined && isSessionAssignment(assignment, session) ? SESSION_SUFFIX : "";
    options.push({ assignment, label: `${provider.name}/${modelId}${offlineSuffix}${sessionSuffix}`, search: `${provider.name}/${modelId}`.toLowerCase() });
  }
  return options;
}
