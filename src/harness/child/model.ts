// Fail-closed child model/provider resolution (flow 088, multi-agent engine
// Phase 1). The fourth harness inheritance resolver, a sibling of
// `inheritBudget`/`inheritPolicy` in `./isolation`.
//
// Unlike budget/policy — which are subset/containment checks — a child selecting
// a sibling provider/model is a LATERAL choice, not an escalation, so this is not
// a containment check. The terminal fallback is inherit-the-parent (the common
// case). Provider *authorization* is still fail-closed via three gates applied to
// the resolved candidate:
//   - G1 allowlist        — candidate provider must be in the parent's already-
//                           detected (credentialed) allowlist, else DENY.
//   - G2 trust/network    — a network-class provider is DENIED when the child's
//                           policy forbids network (read-only trust, or a
//                           `defaults.network` other than `allow`).
//   - G3 classifiable     — an unclassifiable provider is DENIED (never construct
//                           a provider the harness cannot reason about).
//
// Resolution order (first match wins): explicit -> tier -> inherit(parent).
// `resolveChildModel` is pure and deterministic: no clock/RNG/network/fs; identical inputs yield deep-equal output. All non-determinism
// (credential detection, tier config, and the provider classifier's
// config read) is injected via `deps`. The classifiers this module exports are the
// one exception to "no fs": `classifyProvider` is pure, while `providerClassIn(dir)`
// (and `providerClass`, its user-data-dir binding) reads the custom providers and
// stored accounts of the dir its wiring passes — flow 542, accounts are classified
// by their stored type.
import { providerByName } from "../../commands/providers";
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import { providerTypeOf } from "../../lib/provider-accounts";
import { axesOf } from "../policy/ranks";
import type { PolicyProfile } from "../policy/types";

/** A concrete model/provider selection for a child attempt. */
export interface ModelSelection {
  providerId: string;
  modelId: string;
}

/** The parent orchestrator's active selection a child inherits or overrides against. */
export interface ParentModelContext {
  providerId: string;
  modelId: string;
}

/**
 * What the orchestrator asks for on a dispatch. `inherit` (or an omitted request)
 * reuses the parent verbatim; `explicit` names a provider/model directly; `tier`
 * resolves through the configured deterministic tier map.
 */
export type ChildModelRequest =
  | { kind: "inherit" }
  | { kind: "explicit"; providerId: string; modelId: string }
  | { kind: "tier"; tier: string };

/** Provider classes the network gate reasons about. */
export type ProviderClass = "local" | "network" | "unknown";

/** Injected inputs for {@link resolveChildModel}; every read of the outside world is behind one of them. */
export interface ResolveChildModelDeps {
  /**
   * The parent's already-detected, credentialed provider set. A child can never
   * resolve to a provider the parent has no grant for (G1).
   */
  allowedProviders: ReadonlySet<string>;
  /** Deterministic tier -> selection map (e.g. cheap/standard/deep). */
  tiers?: Record<string, ModelSelection>;
  /** The child's already-resolved policy profile (drives the G2 network gate). */
  policy: PolicyProfile;
  /**
   * Classifier used by the G2/G3 gates. Injected: the wiring binds the config dir
   * an account id is resolved in (`providerClassIn(dir)`), or a test passes a stub.
   * Any I/O happens here, never in `resolveChildModel` itself.
   */
  providerClass: (id: string) => ProviderClass;
}

/** Result of {@link resolveChildModel}: a gated selection or a fail-closed denial. */
export type ResolveChildModelResult =
  | { ok: true; selection: ModelSelection; source: "explicit" | "tier" | "inherited" }
  | { ok: false; reason: string };

/**
 * Providers with their own native adapter (not in the OpenAI-compatible
 * registry) that reach a vendor over the network: Anthropic, the ChatGPT
 * subscription (`openai-codex`) and Gemini. Without them here, a session
 * running on one of these could not spawn a single sub-agent.
 */
const NATIVE_NETWORK_PROVIDER_IDS: ReadonlySet<string> = new Set<string>(["anthropic", "openai-codex", "gemini"]);

const BUILTIN_COMPAT_PROVIDER_IDS: ReadonlySet<string> = new Set<string>(OPENAI_COMPAT_PROVIDERS.map((p) => p.name));

/**
 * Classify a provider id whose stored `type` the caller already resolved (the id
 * itself for a provider that is not an account). `ollama` is loopback-local; the
 * native network providers (`anthropic`, `openai-codex`, `gemini`) and every
 * built-in OpenAI-compatible provider are network-class, and so is a further
 * account of one of them (`anthropic-2`, `deepseek-2`); anything else is
 * `unknown` (and thus denied on the orchestrated child path). Pure: no I/O.
 */
export function classifyProvider(id: string, type: string): ProviderClass {
  if (id === "ollama") return "local";
  if (NATIVE_NETWORK_PROVIDER_IDS.has(id) || BUILTIN_COMPAT_PROVIDER_IDS.has(id)) return "network";
  if (NATIVE_NETWORK_PROVIDER_IDS.has(type) || BUILTIN_COMPAT_PROVIDER_IDS.has(type)) return "network";
  return "unknown";
}

/**
 * The {@link ResolveChildModelDeps.providerClass} classifier bound to a config
 * dir. Built-in ids are classified without I/O; any other id is looked up in
 * `configDir` (the user data dir when omitted): an operator-defined custom
 * provider (`llm-providers.json`) or a stored account (`auth.json`) is
 * classified by its type, and an id that is neither stays `unknown`. This is
 * the one place the classifier reads config — the wiring chooses the dir.
 */
export function providerClassIn(configDir?: string): (id: string) => ProviderClass {
  return (id) => {
    const builtin = classifyProvider(id, id);
    if (builtin !== "unknown") return builtin;
    if (providerByName(id, configDir) !== undefined) return "network";
    return classifyProvider(id, providerTypeOf(id, configDir));
  };
}

/** {@link providerClassIn} over the user data dir — for wirings that have no session config dir of their own. */
export const providerClass: (id: string) => ProviderClass = providerClassIn();

/**
 * Resolve a child's model/provider, explicitly or by inheriting the parent, then
 * apply the three fail-closed authorization gates. See the module header for the
 * full contract. Pure and deterministic.
 */
export function resolveChildModel(
  parent: ParentModelContext,
  request: ChildModelRequest | undefined,
  deps: ResolveChildModelDeps,
): ResolveChildModelResult {
  // --- Resolution order: explicit -> tier -> inherit. ---------------
  let candidate: ModelSelection;
  let source: "explicit" | "tier" | "inherited";

  if (request !== undefined && request.kind === "explicit") {
    candidate = { providerId: request.providerId, modelId: request.modelId };
    source = "explicit";
  } else if (request !== undefined && request.kind === "tier") {
    const tier = deps.tiers?.[request.tier];
    if (tier === undefined) {
      return { ok: false, reason: `unknown model tier "${request.tier}"` };
    }
    candidate = { providerId: tier.providerId, modelId: tier.modelId };
    source = "tier";
  } else {
    // Omitted request or `{ kind: "inherit" }`.
    candidate = { providerId: parent.providerId, modelId: parent.modelId };
    source = "inherited";
  }

  // --- Gates (applied to EVERY candidate, including the inherited one). -----
  // G1 — allowlist.
  if (!deps.allowedProviders.has(candidate.providerId)) {
    return {
      ok: false,
      reason: `provider "${candidate.providerId}" is not in the parent allowlist`,
    };
  }

  const cls = deps.providerClass(candidate.providerId);

  // G3 — classifiable (checked before the network gate so `unknown` never
  // reaches it).
  if (cls === "unknown") {
    return { ok: false, reason: `provider "${candidate.providerId}" is not classifiable` };
  }

  // G2 — trust/network. A network-class provider requires a policy that permits
  // network: not a read-only trust posture, and a `defaults.network` of `allow`
  // (an `ask`/`deny` default cannot be satisfied by an unattended child).
  if (cls === "network") {
    // Through the projection, like the other three consumers of the field: the
    // question here is about AUTHORITY (a posture that cannot act cannot reach
    // the network), not about how vetted its input is.
    const networkForbidden =
      axesOf(deps.policy.trustMode)?.authority !== "acting" || deps.policy.defaults.network !== "allow";
    if (networkForbidden) {
      return {
        ok: false,
        reason: `network provider "${candidate.providerId}" is forbidden by child policy (trustMode "${deps.policy.trustMode}", network "${deps.policy.defaults.network}")`,
      };
    }
  }

  return { ok: true, selection: candidate, source };
}
