// Which model a flow task's tier means (flow 571, AC3 and AC4).
//
// ABSOLUTE, unlike `resolveTierModel`: a reviewer's tier moves away from the
// session's model, while a flow task's tier names a size class of the provider
// whatever the session runs on (owner decision, flow 571). `deep` is the largest
// class, `standard` the middle one, `light` the smallest; inside a class the
// newest generation of a family wins. The ordering itself is
// `rankDiscoveredModels`, so no model id and no second ranking lives here.
//
// Pure and total: every input gives a record, and one that cannot be resolved
// keeps the session's model and says why.

import { CLAUDE_MODEL_ALIAS } from "./claude-model-alias";
import {
  DEFAULT_MODEL_TIER,
  MODEL_TIERS,
  parseModelTier,
  rankDiscoveredModels,
  rankModelId,
  TIER_RANK_HINTS,
  type DiscoveredProvider,
  type ModelRankHint,
  type ModelTier,
  type RankedModel,
  type SessionModelContext,
} from "./model-tier";

/** Hosts whose dispatch tool a resolved model can be handed to; anything else is `other`. */
export const TASK_TIER_HOSTS = ["claude-code", "keryx-shell", "other"] as const;
export type TaskTierHost = (typeof TASK_TIER_HOSTS)[number];

/**
 *   - `discovered`       a model the session's provider reported (or the session's own, when it is the newest of its class);
 *   - `host-alias`       the host's own word for the class, which the host resolves to its newest model;
 *   - `session-fallback` nothing could be resolved, the worker runs on the session's model.
 */
export type TaskTierSource = "discovered" | "host-alias" | "session-fallback";

export interface TaskTierModelInput {
  readonly tier: ModelTier | string | undefined;
  /** Empty strings when the caller could not name it. */
  readonly session: SessionModelContext;
  readonly host: TaskTierHost | string;
  readonly catalog?: readonly DiscoveredProvider[] | undefined;
  /** `modelGuidance.claudeSubagentAliases`; only an explicit `false` turns the aliases off. */
  readonly claudeSubagentAliases?: boolean | undefined;
  readonly hints?: readonly ModelRankHint[] | undefined;
  /** Why the caller has no catalogue, when it tried and failed; replaces "no provider matches" in the reason. */
  readonly discoveryError?: string | undefined;
}

/** How the three tiers landed on the size classes that were found. */
export interface TaskTierPlacement {
  /** Models per size class, largest class first, newest generation of a family first. */
  readonly classes: readonly (readonly string[])[];
  /** Reported models whose names carry no size, so no class. */
  readonly unranked: readonly string[];
  /** The model each tier takes; `null` where the tier keeps the session's model. */
  readonly tiers: Readonly<Record<ModelTier, string | null>>;
  /** One sentence on the placement. */
  readonly note: string;
}

/** The record a flow task stores. Plain JSON. */
export interface TaskTierModel {
  readonly tier: ModelTier;
  readonly host: TaskTierHost;
  /** `null` only when the session named none and nothing was resolved. */
  readonly provider: string | null;
  readonly model: string | null;
  /** True when the dispatch should name no model and let the worker inherit the session's. */
  readonly inherit: boolean;
  readonly source: TaskTierSource;
  /** Stable id of the reason, for tests and old records. */
  readonly reason_id: string;
  readonly reason: string;
  /** Present when the provider's models were placed in size classes. */
  readonly placement: TaskTierPlacement | null;
}

/** The aliases name Anthropic's size classes whatever serves them. */
const CLAUDE_ALIAS_PROVIDER = "anthropic";

function groupByRank(ranked: readonly RankedModel[]): RankedModel[][] {
  const classes: RankedModel[][] = [];
  for (const model of ranked) {
    const last = classes.at(-1);
    if (last !== undefined && last[0]!.rank === model.rank) last.push(model);
    else classes.push([model]);
  }
  return classes;
}

/**
 * Place the tiers on the classes (largest first, at least one).
 *
 * With no exact middle `standard` takes the larger neighbour, so ordinary work is
 * never moved down for lack of a middle class. Models without a size word limit
 * what may be claimed: a provider that reports `x`, `x-mini` and `x-nano` has a
 * largest model, and it is not `x-mini`. While such models exist, `deep` needs a
 * class whose name says large and `light` one whose name says small; `standard`
 * needs both ends. A tier without its class keeps the session's model.
 */
function placeTiers(classes: readonly RankedModel[][], unranked: readonly string[]): TaskTierPlacement {
  const largest = classes[0]!;
  const smallest = classes.at(-1)!;
  const middle = classes[Math.floor((classes.length - 1) / 2)]!;
  const largestKnown = unranked.length === 0 || largest[0]!.rank > 0;
  const smallestKnown = unranked.length === 0 || smallest[0]!.rank < 0;
  const tiers: Record<ModelTier, string | null> = {
    deep: largestKnown ? largest[0]!.modelId : null,
    standard: largestKnown && smallestKnown ? middle[0]!.modelId : null,
    light: smallestKnown ? smallest[0]!.modelId : null,
  };

  const shape =
    classes.length === 1
      ? "one size class: all three tiers share it"
      : classes.length === 2
        ? "two size classes: deep and standard take the larger, light the smaller"
        : classes.length === 3
          ? "three size classes: one per tier"
          : `${classes.length} size classes: deep takes the largest, light the smallest, standard the middle one (the larger of two)`;
  const kept = MODEL_TIERS.filter((tier) => tiers[tier] === null);
  const note =
    kept.length === 0
      ? shape
      : `${shape}; but ${unranked.length} reported model(s) carry no size word and may be larger or smaller, so ${kept.join(" and ")} keep(s) the session's model`;
  return { classes: classes.map((group) => group.map((m) => m.modelId)), unranked, tiers, note };
}

/** Resolve a flow task's tier to the model its worker runs on. Never throws, never refuses. */
export function resolveTaskTierModel(input: TaskTierModelInput): TaskTierModel {
  const parsed = parseModelTier(input.tier);
  const tier = parsed ?? DEFAULT_MODEL_TIER;
  const host: TaskTierHost = (TASK_TIER_HOSTS as readonly string[]).includes(input.host) ? (input.host as TaskTierHost) : "other";
  const providerId = input.session.providerId.trim();
  const modelId = input.session.modelId.trim();

  const keep = (reasonId: string, why: string, placement: TaskTierPlacement | null = null): TaskTierModel => ({
    tier,
    host,
    provider: providerId === "" ? null : providerId,
    model: modelId === "" ? null : modelId,
    inherit: true,
    source: "session-fallback",
    reason_id: reasonId,
    reason: `${why}; the task keeps the session's model`,
    placement,
  });

  if (parsed === undefined) {
    return keep("tier-unrecognised", `tier ${JSON.stringify(input.tier ?? null)} is not one of ${MODEL_TIERS.join("/")}`);
  }

  if (host === "claude-code") {
    if (input.claudeSubagentAliases === false) {
      return keep("host-aliases-off", "modelGuidance.claudeSubagentAliases is false in .metaproject/tasks.config.json");
    }
    const alias = CLAUDE_MODEL_ALIAS[tier];
    return {
      tier,
      host,
      provider: CLAUDE_ALIAS_PROVIDER,
      model: alias,
      inherit: false,
      source: "host-alias",
      reason_id: "host-alias",
      reason: `Claude Code takes its own class word: tier ${tier} is "${alias}", which the host resolves to its newest model of that class`,
      placement: null,
    };
  }

  if (host === "other") {
    return keep("host-unknown", "the host is not one whose dispatch tool keryx can name a model for");
  }

  if (providerId === "" || modelId === "") {
    return keep("no-session", "the session named no provider and model, so there is no catalogue to read");
  }
  if (input.discoveryError !== undefined) {
    return keep("discovery-failed", `provider discovery failed (${input.discoveryError})`);
  }

  const session = { providerId, modelId };
  const hints = input.hints ?? TIER_RANK_HINTS;
  const catalog = input.catalog ?? [];
  const reported = rankDiscoveredModels(session, catalog, hints);
  if (reported.candidates.length === 0) {
    return keep("no-models", reported.fallbackReason ?? `provider "${providerId}" reported no models`);
  }
  if (reported.ranked.length === 0) {
    return keep(
      "unrankable",
      `none of the ${reported.candidates.length} model(s) provider "${providerId}" reported carries a size word, so they form no size classes`,
    );
  }

  // The session's model exists on this provider even when a stale list leaves it
  // out: it can be the newest of its class, or an unsized model nothing is above.
  const { candidates, ranked } = rankDiscoveredModels(
    session,
    [{ name: providerId, models: [...reported.candidates, modelId] }],
    hints,
  );
  const placement = placeTiers(
    groupByRank(ranked),
    candidates.filter((id) => rankModelId(id, hints) === undefined),
  );
  const chosen = placement.tiers[tier];
  if (chosen === null) {
    return keep("class-unknown", `the ${tier === "standard" ? "middle" : tier === "deep" ? "largest" : "smallest"} size class of provider "${providerId}" is not known`, placement);
  }
  return {
    tier,
    host,
    provider: providerId,
    model: chosen,
    inherit: false,
    source: "discovered",
    reason_id: "size-class",
    reason: `tier ${tier} takes "${chosen}" from the models provider "${providerId}" reported (${placement.note})`,
    placement,
  };
}
