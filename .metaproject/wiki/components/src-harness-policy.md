---
Title: Module src/harness/policy
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/policy` groups 8 file(s). Depends on `src/harness/tool`, `src/lib`, `src/contracts`. Exposes 20 public symbol(s)."
---
# Module src/harness/policy

## Summary

`src/harness/policy` is the deterministic policy core of the harness. It defines the frozen profile, decision and trust types, resolves the three named security profiles, and decides allow, ask or deny for a tool call. It is side-effect free with an injected clock and id sequence, and it fails closed when a profile, approval or trust source is unclear.

## Overview

`src/harness/policy` decides whether a tool call is allowed, needs approval, or is denied, and defines the profile, decision and trust types that the decision rests on. Time and ids are injected through `PolicyDeps` (`clock`, `idSeq`), and the module itself has no network or filesystem access. It also checks named remote profiles against a local ceiling, so a remote profile cannot grant more than the local baseline.

## How it works

The module has four layers, from plain data to the decision itself.

- **Types** (`types.ts`) hold vocabulary and no logic. `PolicyOutcome` is `allow | ask | deny`. `PolicyTrustMode` is `read-only | trusted-local | untrusted`. `PolicyProfileDefaults` gives the baseline outcome for `read`, `write`, `shell`, `network` and `delegate`. In `PolicyProfileRequiredControls`, `redactionFailure` and `networkBrokerFailure` are typed as the literal `"deny"`. The file also declares `Approval`, `PolicyContext`, `PolicyDeps`, `PolicyDecision` and its wire form `PolicyDecisionWire`, and the trust-source type `PolicyTrustSource`.
- **Profiles** (`profiles.ts`). `LocalProfileName` is a closed set of three names, and `resolveLocalProfile` builds the matching `PolicyProfile`. Each profile's fingerprint is a sha256 of a fixed literal string, not of the profile body. `resolveRemoteProfile` maps `remote-restricted` and `remote-read-only` to local profiles and returns `null` for any other name. `localBaselineProfile()` returns `shellParentProfile()` as the ceiling. `compareProfiles(local, remote)` compares every default key, both trust axes, the isolation control and the two deny-pinned controls. It returns the sorted list of widened field paths and does not compare profile names.
- **Ranks** (`ranks.ts`). `axesOf` splits a `trustMode` into `authority` (`read-only` or `acting`) and `inputTrust` (`vetted` or `unvetted`). The rank tables `AUTHORITY_RANK`, `INPUT_TRUST_RANK`, `OUTCOME_RANK` and `ISOLATION_RANK` order these values, and `rankOf` returns `undefined` for anything outside a table. `exceedingAxes` answers the remote question, whether a candidate claims more than the ceiling. `broadeningAxes` answers the child question, whether a child carries more exposure than its parent. The two read `inputTrust` in opposite directions, as the file's comments explain.
- **Engine** (`engine.ts`). `decide(call, ctx, deps)` returns one `PolicyDecision`. `contextIsPolicyTrusted` is a separate guard on whether a trust source may act as policy.

`metaproject-escalation.ts` sits above `decide` and never inside it. `escalateForBlastRadius` can only turn an `allow` into an `ask`.

## Key concepts

- **Policy profile**: a `PolicyProfile` with a `profileId` of `read-only-review`, `monitored-trusted-local` or `unattended-untrusted`, plus `trustMode`, `defaults` and `requiredControls`. Two profiles with the same id can differ in content, so comparisons go field by field.
- **Decision**: a `PolicyDecision` holds the outcome, the profile, the matched rules and a reason. `PolicyDecisionWire` adds the policy and action fingerprints, `hardDeny`, `override` (always `false`), `approvalId`, `provenanceId`, `role` and `redaction`. The engine always sets `redaction` to `"not-needed"`.
- **Hard deny**: a `write`, `shell`, `network` or `delegate` risk that the profile defaults to `deny`. Nothing overrides it.
- **Approval**: carries `grantedForFingerprint`, `singleUse` and `consumed`. The engine only reads `consumed`; the caller is responsible for setting it.
- **Trust source**: has `reliability` (`exact`, `estimated` or `unknown`), `trustedAsPolicy` and `stale`. Only a fresh, explicitly trusted, exact source may act as policy.
- **Remote non-weakening**: a remote profile is accepted only when `compareProfiles` reports no widened field against `localBaselineProfile()`.

## Main flows

1. **Deciding a tool call.** The caller builds a `PolicyContext` with the profile, approvals, `actionFingerprint`, `interactive`, and optionally `targetPath` and `role`. It calls `decide` with `{ toolCallId, risk }` and a `PolicyDeps`. The engine checks, in order: hard deny, the flow-file guard (`isManagedFlowFile`), the profile baseline, a valid approval, the headless fail-closed rule, and finally `ask`. An approval only authorises an `ask` when it was granted for the same fingerprint and is not a consumed single-use grant. `escalateForBlastRadius` may then tighten an `allow`.
2. **Resolving a named profile.** A configured name goes through `isLocalProfileName` for local profiles, or through `resolveRemoteProfile` for remote ones, which returns `null` for an unknown name. `resolveLocalProfile` then builds the profile with its defaults and required controls.
3. **Checking a remote profile against the local ceiling.** `compareProfiles(localBaselineProfile(), remote)` lists each widened field, such as `defaults.network` or `trustMode.authority`. The remote profile is accepted only when `ok` is true.

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
