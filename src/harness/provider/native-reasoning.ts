// ADR-0001 model profiles, flow P4 (T6): the one rule by which a native adapter
// (Anthropic, OpenAI, Codex, Gemini) takes its reasoning effort from the model's
// capability profile. The request builder and `reasoningEffortSent` both read
// `planNativeEffort`, so what `/reasoning` reports is what the payload carries.
//
// What an adapter keeps for itself is the SHAPE it builds (adaptive or budget thinking,
// `thinkingLevel` or `thinkingBudget`, `max_tokens` room): the profile says which wire
// a model takes and the figures that go with it, the adapter says whether it can build
// that wire. A wire it cannot build is reported as not sent, never replaced by another.
//
// Pure: no I/O and nothing at module load. The profile comes from a resolver the
// caller injects (it may read the store); without one, or when it throws or answers
// nothing usable, the curated profile answers, resolved without reading any file.
import { isReasoningEffortLevel, REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ModelCapabilityProfile, ReasoningWire } from "../routing/model-capability";
import { effectiveReasoningEffort, resolveModelCapability } from "../routing/model-capability-resolve";
import { sentReasoningEffort, type ReasoningEffortSupport } from "../routing/reasoning-effort-support";

/** Answers the profile of a model on this provider, or nothing. May read the profile store. */
export type NativeReasoningProfileResolver = (modelId: string) => ModelCapabilityProfile | undefined;

/** Curated answers never change within a process, so one is kept per provider and model id. */
const curatedProfiles = new Map<string, ModelCapabilityProfile>();

function curatedProfile(providerId: string, modelId: string): ModelCapabilityProfile {
  const key = `${providerId}\u0000${modelId}`;
  let profile = curatedProfiles.get(key);
  if (profile === undefined) {
    profile = resolveModelCapability({ providerId, modelId });
    curatedProfiles.set(key, profile);
  }
  return profile;
}

/**
 * The profile a native adapter builds a request for `modelId` from: the resolver's
 * answer, else the curated one. A request never fails because of the profile store, so a
 * throw reads as no answer; an answer without levels or without a wire (neither can be
 * stored as unknown) is a profile built for another purpose and is not trusted for this one.
 */
export function nativeReasoningProfile(providerId: string, modelId: string, resolve?: NativeReasoningProfileResolver): ModelCapabilityProfile {
  if (resolve !== undefined) {
    try {
      const profile = resolve(modelId);
      if (profile !== undefined && profile.reasoning.levels.value !== "unknown" && profile.reasoning.wire.value !== "unknown") return profile;
    } catch {
      // Fall through to the curated profile.
    }
  }
  return curatedProfile(providerId, modelId);
}

/** The wire a profile names, or `undefined` when it names none. */
export function profileWire(profile: ModelCapabilityProfile): ReasoningWire | undefined {
  const wire = profile.reasoning.wire.value;
  return wire === "unknown" ? undefined : wire;
}

export interface NativeEffortPlan {
  /** What `reasoningEffortSent` answers. */
  readonly support: ReasoningEffortSupport;
  /** The level to write, set exactly when `support` is `sent`. */
  readonly level?: ReasoningEffortLevel;
  /** The wire that carries it, set with `level`. */
  readonly wire?: ReasoningWire;
}

/**
 * What a request asking `requested` carries for `profile`. Order: nothing asked (absent or
 * `off`); levels empty or unknown (`no-levels`); a wire the adapter cannot build for the level (`canBuild` false, or no wire at all: `no-wire`);
 * else the level `effectiveReasoningEffort` picks. `requested` is a string because a
 * request option is one; a value outside the vocabulary is passed through as asked.
 */
export function planNativeEffort(
  profile: ModelCapabilityProfile,
  requested: string | undefined,
  canBuild: (wire: ReasoningWire, level: ReasoningEffortLevel) => boolean,
): NativeEffortPlan {
  if (requested === undefined || requested === "" || requested === "off") return { support: { kind: "not-sent", reason: "off" } };
  const asked = requested as ReasoningEffortLevel;
  const levels = profile.reasoning.levels.value;
  // A string outside the vocabulary is no level the profile can clamp: it goes out as asked, as it did
  // before profiles, so long as the model takes any level at all.
  const level = isReasoningEffortLevel(requested) ? effectiveReasoningEffort(profile, asked) : levels === "unknown" || levels.length === 0 ? undefined : asked;
  if (level === undefined || level === "off" || levels === "unknown") return { support: { kind: "not-sent", reason: "no-levels" } };
  const wire = profileWire(profile);
  if (wire === undefined || !canBuild(wire, level)) return { support: { kind: "not-sent", reason: "no-wire" } };
  return { support: sentReasoningEffort(asked, level, levels), level, wire };
}

/**
 * The tokens a budget wire holds for `level`. A level without a figure (an operator widened the
 * levels, not the budget) takes the nearest lower level's, else the lowest one held, so a higher
 * level never thinks less than a lower one. A string outside the vocabulary takes `medium`'s.
 */
export function budgetTokens(wire: Extract<ReasoningWire, { kind: "budget" }>, level: ReasoningEffortLevel): number | undefined {
  const rank = REASONING_EFFORT_LEVELS.indexOf(level);
  if (rank < 0) return wire.tokens.medium;
  const held = REASONING_EFFORT_LEVELS.filter((l) => wire.tokens[l] !== undefined);
  const nearest = held.filter((l) => REASONING_EFFORT_LEVELS.indexOf(l) <= rank).at(-1) ?? held[0];
  return nearest === undefined ? undefined : wire.tokens[nearest];
}
