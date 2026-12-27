// ADR-0001 model profiles, flow P3: the effort a round asks for, and the tier it came from.
// Precedence (owner decision 1), highest first: this session's `/reasoning`
// level > the model's own `reasoning.defaultEffort` > `KERYX_REASONING_EFFORT` >
// `ShellConfig.reasoningEffort` > off. A host resolves the tiers below the model's
// default into one `effort` and names its tier (see `resolveReasoningEffortFields`); the
// model's default is placed here, because the model can change mid-session.
//
// One rule: the request (`resolveTurnReasoningEffort`) and every view that names the
// level a turn sends (`describeReasoningEffortSource`, the native runtime, the settings
// row) take it from `decideTurnReasoningEffort`.
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ModelCapabilityProfile } from "./model-capability";
import { loadModelCapabilityProfile } from "./model-capability-resolve";

/**
 * Where the level a turn sends came from. `config` is a native or Hub session's own
 * starting level (its `SessionConfig.reasoningEffort` before any explicit choice): a
 * native turn never reads `ShellConfig`, so that level is not `global`.
 */
export type ReasoningEffortTier = "session" | "model" | "env" | "global" | "config" | "default";

/** The tiers a host resolves itself, below (or, for `session`, above) the model's default. */
export type HostReasoningEffortTier = Exclude<ReasoningEffortTier, "model">;

export interface TurnReasoningEffortDecisionInput<E extends string | undefined, S extends HostReasoningEffortTier | undefined> {
  /** The host's resolved effort; `undefined` when it set none. */
  readonly effort: E;
  /** Which tier `effort` came from; only `"session"` outranks the model's default. */
  readonly source: S;
  /** The model's own default effort ({@link modelOwnDefaultEffort}); `undefined` when it has none. */
  readonly modelDefault: ReasoningEffortLevel | undefined;
  /**
   * The levels the session's candidate publishes (`RoutingCandidate.reasoningEfforts`, `none` for off), when a
   * host has one. The model's default is clamped to the nearest of them; a session's own level is not, because
   * the host already refused one outside them.
   */
  readonly allowed?: readonly string[] | undefined;
}

/**
 * The level one round requests and its tier. A session level wins; otherwise the model's own default (clamped to
 * `allowed`); otherwise the host's own value and tier, untouched.
 */
export function decideTurnReasoningEffort<E extends string | undefined, S extends HostReasoningEffortTier | undefined>(
  input: TurnReasoningEffortDecisionInput<E, S>,
): { effort: E | ReasoningEffortLevel; tier: S | "model" } {
  if (input.source === "session" || input.modelDefault === undefined) return { effort: input.effort, tier: input.source };
  return { effort: nearestPublishedLevel(input.modelDefault, input.allowed), tier: "model" };
}

/**
 * `level` itself when `allowed` has it (or names nothing), else the nearest level `allowed` has, the lower one on a
 * tie. `allowed` speaks the session protocol's vocabulary, where `none` is off.
 *
 * A level that reasons is clamped only among the published levels that reason (owner: «Вверх до low»): `minimal` over
 * `none, low, …` is `low`, never off. It is off only when the candidate publishes no level that reasons.
 */
export function nearestPublishedLevel(level: ReasoningEffortLevel, allowed: readonly string[] | undefined): ReasoningEffortLevel {
  if (allowed === undefined) return level;
  const ranks = allowed
    .map((value) => REASONING_EFFORT_LEVELS.indexOf((value === "none" ? "off" : value) as ReasoningEffortLevel))
    .filter((rank) => rank >= 0);
  if (ranks.length === 0) return level;
  const off = REASONING_EFFORT_LEVELS.indexOf("off");
  const targets = level === "off" ? ranks : ranks.filter((rank) => rank !== off);
  if (targets.length === 0) return "off";
  const wanted = REASONING_EFFORT_LEVELS.indexOf(level);
  const best = targets.reduce((closest, rank) => {
    const distance = Math.abs(rank - wanted) - Math.abs(closest - wanted);
    return distance < 0 || (distance === 0 && rank < closest) ? rank : closest;
  });
  return REASONING_EFFORT_LEVELS[best]!;
}

/** The model's own `reasoning.defaultEffort` (operator, measured, reported or curated), `undefined` when it has none. */
export function modelOwnDefaultEffort(profile: ModelCapabilityProfile | undefined): ReasoningEffortLevel | undefined {
  const field = profile?.reasoning.defaultEffort;
  return field === undefined || field.source === "unknown" ? undefined : field.value;
}

/**
 * {@link modelOwnDefaultEffort} of a model's profile, loaded WITHOUT the global effort from the store at `dir` (the
 * one the agent loop reads, `AgentDeps.modelProfileDir`). A profile that cannot be loaded has no default. `load` is a
 * test seam.
 */
export function loadModelOwnDefaultEffort(
  model: { readonly providerId: string; readonly modelId: string; readonly dir?: string | undefined },
  load: typeof loadModelCapabilityProfile = loadModelCapabilityProfile,
): ReasoningEffortLevel | undefined {
  try {
    return modelOwnDefaultEffort(load(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir }));
  } catch {
    return undefined;
  }
}

export interface TurnReasoningEffortInput {
  /** The host's resolved effort; `undefined` when it set none. */
  readonly effort: string | undefined;
  /** Which tier `effort` came from; only `"session"` outranks the model's default. */
  readonly source: HostReasoningEffortTier | undefined;
  /**
   * The model's profile, loaded WITHOUT the global effort, so its
   * `reasoning.defaultEffort` is the model's own (operator, measured, reported
   * or curated layer) or `unknown`. `undefined` when no profile could be resolved.
   */
  readonly profile: ModelCapabilityProfile | undefined;
}

/** The effort level (or the host's own value, untouched) one round requests: {@link decideTurnReasoningEffort}'s level. */
export function resolveTurnReasoningEffort(input: TurnReasoningEffortInput): string | undefined {
  return decideTurnReasoningEffort({ effort: input.effort, source: input.source, modelDefault: modelOwnDefaultEffort(input.profile) }).effort;
}
