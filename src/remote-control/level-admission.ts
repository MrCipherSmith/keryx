import type { RoutingAvailability, RoutingCandidate, SessionConfig } from "./generated/types";

/**
 * Flow 550 (review r5, architecture F-001): one home for the rule "the host admits this configuration at this level".
 * routing.validate (src/session/routing.ts), the Hub's admission of a ConfigChange (src/hub/remote-v2/config.ts) and the
 * Hub panel's level selector (apps/hub-web settings.tsx) all decide through these predicates. The module is pure and has
 * no runtime imports, so the browser bundle can use it.
 */
type Effort = SessionConfig["reasoningEffort"];
type Candidates = readonly RoutingCandidate[];
/** The configuration the rule reads, apart from its level and version. */
export type AdmissionTarget = Pick<SessionConfig, "baselineCandidateId" | "routing" | "policyDigest" | "capabilityDigest">;

/** A candidate the session can run now: listed, available and with no reason against it. */
export function candidateReady(candidates: Candidates, candidateId: string): boolean {
  return candidates.some((candidate) => candidate.candidateId === candidateId && candidate.available && candidate.reason === "none");
}

/** The level clause: every one of `candidateIds` is listed and publishes `effort`. An unknown candidate publishes nothing. */
export function candidatesPublish(candidates: Candidates, candidateIds: Iterable<string>, effort: Effort): boolean {
  for (const id of candidateIds) {
    if (!candidates.some((candidate) => candidate.candidateId === id && candidate.reasoningEfforts.includes(effort))) return false;
  }
  return true;
}

/** Why a configuration is refused whatever its level. `candidate.reason` is the candidate's own reason, `unlisted` or `unavailable`. */
export type ConfigurationFault =
  | { kind: "digest" }
  | { kind: "profile"; profileId: string }
  | { kind: "candidate"; candidateId: string; reason: Exclude<RoutingCandidate["reason"], "none"> | "unlisted" | "unavailable" }
  | { kind: "fallback"; candidateId: string };

/**
 * The terms of routing.validate other than the level, in its order: both digests, the profile, the baseline and every
 * routing candidate ready, the fallback one of the routing candidates. Null when only the level can refuse `target`.
 */
export function configurationFault(availability: RoutingAvailability, target: AdmissionTarget): ConfigurationFault | null {
  if (target.policyDigest !== availability.policyDigest || target.capabilityDigest !== availability.capabilityDigest) return { kind: "digest" };
  if (!availability.profileIds.includes(target.routing.profileId)) return { kind: "profile", profileId: target.routing.profileId };
  for (const candidateId of [target.baselineCandidateId, ...target.routing.candidateIds]) {
    if (candidateReady(availability.candidates, candidateId)) continue;
    const listed = availability.candidates.find((candidate) => candidate.candidateId === candidateId);
    const reason = listed === undefined ? "unlisted" : listed.reason === "none" ? "unavailable" : listed.reason;
    return { kind: "candidate", candidateId, reason };
  }
  if (!target.routing.candidateIds.includes(target.routing.fallbackCandidateId)) return { kind: "fallback", candidateId: target.routing.fallbackCandidateId };
  return null;
}

/** routing.validate: no configuration fault, and the baseline and every routing candidate publish the level. */
export function admitsConfiguration(availability: RoutingAvailability, config: AdmissionTarget & Pick<SessionConfig, "reasoningEffort">): boolean {
  return configurationFault(availability, config) === null
    && candidatesPublish(availability.candidates, [config.baselineCandidateId, ...config.routing.candidateIds], config.reasoningEffort);
}
