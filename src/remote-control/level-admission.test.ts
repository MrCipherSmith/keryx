import { describe, expect, test } from "bun:test";
import { admitsConfiguration, candidateReady, candidatesPublish, configurationFault, type AdmissionTarget } from "./level-admission";
import type { RoutingAvailability, RoutingCandidate } from "./generated/types";

const digest = "a".repeat(64);
const candidate = (candidateId: string, reasoningEfforts: RoutingCandidate["reasoningEfforts"], extra: Partial<RoutingCandidate> = {}): RoutingCandidate =>
  ({ candidateId, providerId: "local", modelId: candidateId, reasoningEfforts, available: true, reason: "none", privacyClass: "local", costClass: "local", ...extra });
const availability = (candidates: RoutingCandidate[], extra: Partial<RoutingAvailability> = {}): RoutingAvailability =>
  ({ version: 1, policyDigest: digest, capabilityDigest: digest, profileIds: ["default"], candidates, ...extra });
const both = availability([candidate("local", ["none", "low", "high"]), candidate("other", ["none", "medium", "high"])]);
const target = (extra: Partial<AdmissionTarget> = {}, routing: Partial<AdmissionTarget["routing"]> = {}): AdmissionTarget => ({ baselineCandidateId: "local", policyDigest: digest, capabilityDigest: digest,
  ...extra, routing: { enabled: true, profileId: "default", candidateIds: ["local", "other"], fallbackCandidateId: "local", ...routing } });

describe("level admission", () => {
  test("a configuration whose every candidate is ready is refused only by its level", () => {
    expect(configurationFault(both, target())).toBeNull();
    expect(admitsConfiguration(both, { ...target(), reasoningEffort: "high" })).toBe(true);
    // `low` is the baseline's alone, `medium` the routing candidate's alone.
    expect(admitsConfiguration(both, { ...target(), reasoningEffort: "low" })).toBe(false);
    expect(admitsConfiguration(both, { ...target(), reasoningEffort: "medium" })).toBe(false);
  });

  // Each row breaks one term of routing.validate other than the level: the level `high`, which every candidate publishes,
  // is refused, and the fault names the term.
  const rows: [string, RoutingAvailability, AdmissionTarget, ReturnType<typeof configurationFault>][] = [
    ["the policy digest differs", both, target({ policyDigest: "b".repeat(64) }), { kind: "digest" }],
    ["the capability digest differs", both, target({ capabilityDigest: "b".repeat(64) }), { kind: "digest" }],
    ["the profile is not listed", both, target({}, { profileId: "fast" }), { kind: "profile", profileId: "fast" }],
    ["the baseline is not available", availability([candidate("local", ["high"], { available: false }), candidate("other", ["high"])]), target(), { kind: "candidate", candidateId: "local", reason: "unavailable" }],
    // The baseline is checked on its own, not through the routing candidates (M6-RC-3): here it is none of them.
    ["the baseline is not a routing candidate and is not available", availability([candidate("local", ["high"], { available: false }), candidate("other", ["high"])]), target({}, { candidateIds: ["other"], fallbackCandidateId: "other" }), { kind: "candidate", candidateId: "local", reason: "unavailable" }],
    ["the baseline is not a routing candidate and is unknown", both, target({ baselineCandidateId: "gone" }, { candidateIds: ["other"], fallbackCandidateId: "other" }), { kind: "candidate", candidateId: "gone", reason: "unlisted" }],
    ["a routing candidate is not connected", availability([candidate("local", ["high"]), candidate("other", ["high"], { reason: "not-connected" })]), target(), { kind: "candidate", candidateId: "other", reason: "not-connected" }],
    ["a routing candidate is unknown", both, target({}, { candidateIds: ["local", "gone"] }), { kind: "candidate", candidateId: "gone", reason: "unlisted" }],
    ["the fallback is not a routing candidate", both, target({}, { candidateIds: ["other"], fallbackCandidateId: "local" }), { kind: "fallback", candidateId: "local" }],
  ];
  for (const [name, routing, config, fault] of rows) {
    test(`${name}: refused whatever the level, with the fault named`, () => {
      expect(configurationFault(routing, config)).toEqual(fault);
      expect(admitsConfiguration(routing, { ...config, reasoningEffort: "high" })).toBe(false);
    });
  }

  test("a candidate is ready only when listed, available and with no reason against it", () => {
    const candidates = [candidate("ok", ["high"]), candidate("off", ["high"], { available: false }), candidate("budget", ["high"], { reason: "budget" })];
    expect(["ok", "off", "budget", "gone"].map((id) => candidateReady(candidates, id))).toEqual([true, false, false, false]);
  });

  test("the level clause holds only when every listed candidate publishes the level, and an unknown one publishes nothing", () => {
    const candidates = both.candidates;
    expect(candidatesPublish(candidates, ["local", "other"], "high")).toBe(true);
    expect(candidatesPublish(candidates, ["local", "other"], "low")).toBe(false);
    expect(candidatesPublish(candidates, ["local", "gone"], "high")).toBe(false);
    expect(candidatesPublish(candidates, [], "max")).toBe(true);
  });
});
