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
  /**
   * Whether a reported model may be given to a worker without the operator naming it; every model may by default. A rule
   * passed in rather than a filtered catalogue, so the record can tell "reported nothing" from "reported nothing usable".
   */
  readonly eligible?: ((modelId: string) => boolean) | undefined;
  /** Why the caller has no catalogue, when it tried and failed; replaces "no provider matches" in the reason. */
  readonly discoveryError?: string | undefined;
}

/** How the three tiers landed on the size classes that were found. */
export interface TaskTierPlacement {
  /** Models per size class, largest class first, newest generation of a family first. */
  readonly classes: readonly (readonly string[])[];
  /** Models whose names carry no size, so no class; the session's own can be among them. */
  readonly unranked: readonly string[];
  /** Reported models set aside by the caller's `eligible` rule. */
  readonly excluded: readonly string[];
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
 * never moved down for lack of a middle class. That reads a tier off a class's
 * POSITION, which holds only while every reported model is placed. A model without
 * a size word may be the largest, the smallest or the missing middle: in `x`,
 * `x-pro`, `x-mini`, `x-nano` the middle one is `x`, not `x-mini`. While such
 * models exist a tier takes only a class whose own name says that size (large,
 * middle, small); a tier without one keeps the session's model.
 */
function placeTiers(classes: readonly RankedModel[][], unranked: readonly string[], excluded: readonly string[]): TaskTierPlacement {
  const largest = classes[0]!;
  const smallest = classes.at(-1)!;
  const allPlaced = unranked.length === 0;
  const middle = allPlaced ? classes[Math.floor((classes.length - 1) / 2)] : classes.find((group) => group[0]!.rank === 0);
  const tiers: Record<ModelTier, string | null> = {
    deep: allPlaced || largest[0]!.rank > 0 ? largest[0]!.modelId : null,
    standard: middle?.[0]!.modelId ?? null,
    light: allPlaced || smallest[0]!.rank < 0 ? smallest[0]!.modelId : null,
  };

  const count = classes.length === 1 ? "one size class" : `${["two", "three"][classes.length - 2] ?? classes.length} size classes`;
  let note: string;
  if (allPlaced) {
    note =
      classes.length === 1
        ? `${count}: all three tiers share it`
        : classes.length === 2
          ? `${count}: deep and standard take the larger, light the smaller`
          : classes.length === 3
            ? `${count}: one per tier`
            : `${count}: deep takes the largest, light the smallest, standard the middle one (the larger of two)`;
  } else {
    const kept = MODEL_TIERS.filter((tier) => tiers[tier] === null);
    note =
      `${count}, and ${unranked.length} model(s) without a size word that may belong anywhere: ` +
      (kept.length === 0 ? "each tier takes the class named for it" : `no class is named for ${kept.join(" and ")}`);
  }
  if (excluded.length > 0) note += `; ${excluded.length} reported model(s) set aside as unfit to pick`;
  return { classes: classes.map((group) => group.map((m) => m.modelId)), unranked, excluded, tiers, note };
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
  const eligible = reported.candidates.filter((id) => input.eligible?.(id) ?? true);
  if (eligible.length === 0) {
    return keep("no-eligible-models", `none of the ${reported.candidates.length} model(s) provider "${providerId}" reported may be picked for a task`);
  }
  if (!eligible.some((id) => rankModelId(id, hints) !== undefined)) {
    return keep("unrankable", `none of the ${eligible.length} model(s) of provider "${providerId}" a task may take carries a size word, so they form no size classes`);
  }

  // The session's model exists on this provider even when a stale list leaves it
  // out: it can be the newest of its class, or an unsized model nothing is above.
  const { candidates, ranked } = rankDiscoveredModels(
    session,
    [{ name: providerId, models: [...eligible, modelId] }],
    hints,
  );
  const placement = placeTiers(
    groupByRank(ranked),
    candidates.filter((id) => rankModelId(id, hints) === undefined),
    reported.candidates.filter((id) => !candidates.includes(id)),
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
    reason: reported.candidates.includes(chosen)
      ? `tier ${tier} takes "${chosen}" from the models provider "${providerId}" reported (${placement.note})`
      : `tier ${tier} takes the session's own "${chosen}", which provider "${providerId}" did not report (${placement.note})`,
    placement,
  };
}
