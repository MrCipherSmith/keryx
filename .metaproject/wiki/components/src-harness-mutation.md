---
Title: Module src/harness/mutation
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/mutation` is the fail-closed gate for state-changing and shell-capable actions. It guards a proposed action structurally before policy, checks single-use approvals against an action fingerprint, and runs approved mutations through one injected adapter that yields an execution receipt."
---
```markdown
---
Title: Module src/harness/mutation
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/mutation` is the fail-closed gate for state-changing and shell-capable actions. It guards a proposed action structurally before policy, checks single-use approvals against an action fingerprint, and runs approved mutations through one injected adapter that yields an execution receipt."
---
# Module src/harness/mutation

## Summary

`src/harness/mutation` is the fail-closed gate for state-changing and shell-capable actions. It guards a proposed action structurally before policy, checks single-use approvals against an action fingerprint, and runs approved mutations through one injected adapter that yields an execution receipt. The module groups 12 files and exposes 14 public symbols.

## Overview

The mutation module is the harness gate for actions that change state or run shell-capable commands. It decides whether a proposed action may proceed (`guardAction` in `guard.ts`), checks that a recorded approval still matches the exact action (`checkApproval` in `approval.ts`), and runs an approved mutation through one injected adapter that returns an execution receipt (`executeGuardedMutation` in `execute.ts`). The host classifiers `isPrivateEgressHost`, `isLoopbackHost` and `isPrivateLanHost` are also defined in `guard.ts`, and the provider modules and `src/commands` import them directly, so egress checks do not depend on `guardAction` alone.

## How it works

The module is three fail-closed gates that run in order, each returning before the next is consulted, plus a fingerprint helper that links them.

The first gate is `guardAction` in `guard.ts`. It runs structural checks that need no policy, in this order: it denies when `scanAvailable` is false, when the path or the `resolveSymlink` target leaves `worktreeRoot`, when an argv token matches `SHELL_METACHARS`, when an argv token is a private or loopback egress address, when the path names a credential file (`CREDENTIAL_PATH_TOKENS`), and when argv is a bare `env` or `printenv`. Only an action that passes all of these is passed to `decide()` from `src/harness/policy/engine`, and its verdict becomes the `GuardOutcome`. The host helpers decode encoded IPv4 spellings, so the SSRF checks see through alternate forms of the same address.

The second gate is `checkApproval` in `approval.ts`, a pure function over a recorded `ApprovalResult`. It applies a fixed precedence: no result, a `rejected` decision, `expired`, `invalidated`, an already-consumed grant, a changed `inputHash`, an elapsed or unparseable `expiresAt`, and a non-interactive session each return `invalid` with a reason. Only a fresh, matching, unexpired, interactive `approved` result is `valid`. The function does not read `binding`, and it does not record consumption; the caller passes `consumed` in.

The third gate is `executeGuardedMutation` in `execute.ts`. It projects the `PolicyTrustMode` through `axesOf` (from `src/harness/policy/ranks`) into `{ authority, inputTrust }`, and blocks if the mode is unrecognized. It then blocks a read-only authority, and an unvetted input without isolation, and only after those checks does it look at the guard and approval results. Only when every gate passes does it call `adapter.apply` exactly once. The adapter is the only side-effecting boundary, which keeps this module deterministic and offline. An `effect-confirmed` result gives `executed`, with evidence references from `buildReceipt`. Any other result gives `needs-reconciliation` with a receipt, which the code comments say the `recoverFrom` recovery path uses to block an unsafe retry.

`fingerprint.ts` supplies the shared identity. `actionFingerprint` is a SHA-256 over the resolved path, the exact argv, and only the allowlisted environment keys, sorted. `guardAction` passes it into the policy context, and `buildReceipt` uses it for `inputHash` and `idempotencyKey`.

## Key concepts

### Action and guard types

- **`ActionSpec`** — The action surface being guarded: a target path, the exact ordered argv, and an environment map. Defined in `fingerprint.ts`.
- **`GuardInput`** — Everything `guardAction` needs: the spec, worktree root, policy profile, interactive flag, scan availability, the tool risk, and an optional symlink resolver.
- **`GuardOutcome`** — Either `allow` or `deny` with a reason string.

### Host classification

These helpers classify network-facing targets and share one encoded-IPv4 decoder:

- **`isPrivateEgressHost`** — The broad SSRF predicate, delegating to `isPrivateEgressToken`: private, loopback, link-local and metadata destinations.
- **`isLoopbackHost`** — Narrower: true only for `127.0.0.0/8` (including short and encoded forms), `::1` and `localhost`.
- **`isPrivateLanHost`** — Covers RFC1918 and CGNAT (`100.64/10`) only. Its doc comment describes it as the narrow re-permit for operator-configured custom providers.

### Approval types

- **`ApprovalRequest`** — A single-use proposal whose `status` is always `"pending"`. Invalidation is computed at check time, not read from a stored status.
- **`ApprovalBinding`** — Ties an approval to a policy profile, policy fingerprint, action fingerprint and provenance id.
- **`ApprovalResult`** — A recorded decision on a request, with an `ApprovalDecision` of `approved`, `rejected`, `expired` or `invalidated`. Only `approved` can authorize execution.
- **`ApprovalInvalidReason`** — The fail-closed reasons: `denied`, `expired`, `stale`, `consumed` or `headless`.

### Approval checking

- **`ApprovalCheckInput`** — The request, the optional recorded result, the current fingerprint, the current time, the interactive flag and whether the grant was already consumed.
- **`ApprovalCheck`** — The outcome union returned by `checkApproval`: `valid`, or `invalid` with an `ApprovalInvalidReason`.
- **`checkApproval`** — The pure check that maps an input to an `ApprovalCheck`.

### Execution types

- **`MutationAdapter`** — The injected side-effect boundary. Its `apply` reports whether the effect was confirmed, absent or indeterminate, plus a hash of what was observed.
- **`axesOf`** — Imported from `src/harness/policy/ranks`. Projects a `PolicyTrustMode` onto `{ authority, inputTrust }` so `executeGuardedMutation` asks two independent yes/no questions (read-only authority? unvetted input without isolation?) instead of ranking trust modes. Returns `undefined` for an unrecognized mode, which `executeGuardedMutation` treats as blocked.
- **`ExecuteOutcome`** — `executed` (with receipt and evidence refs), `blocked` (with reason, adapter never called) or `needs-reconciliation` (with receipt).
- **`ExecutionReceipt`** — Imported from `src/harness/resume/recovery`. `buildReceipt` in `execute.ts` fills it with a fingerprint-derived `inputHash` and an `observed-effect:` evidence reference anchored on the adapter's observed hash.

## Main flows

### 1. Guarding a proposed action

1. The caller builds a `GuardInput` from the `ActionSpec`, the worktree root, the policy profile, the tool risk and the scan flag.
2. `guardAction` runs its structural checks in order: scan availability, path and symlink escape, shell metacharacters in argv, private-address egress, then credential and environment access.
3. An action that passes is passed to `decide()` from `src/harness/policy/engine`, and its verdict becomes the `GuardOutcome`.
4. The caller proceeds on `allow`, or stops and reports the `deny` reason. The extension, commands and process layers are listed as dependents of this path in the code graph.

### 2. Checking a recorded approval

1. A guarded flow holds an `ApprovalRequest` and, once a decision exists, an `ApprovalResult`.
2. The caller computes the current action fingerprint and passes it with the current time, the interactive flag and the consumed flag as an `ApprovalCheckInput`.
3. `checkApproval` returns `valid` only for a fresh, matching, unexpired, interactive `approved` result. Otherwise it returns `invalid` with the reason.
4. The function does not record consumption. The caller tracks whether a grant was used and passes `consumed` back in.

### 3. Guarded execution

1. `executeGuardedMutation` receives the `ActionSpec`, the trust mode, the isolation flag, the `GuardOutcome` and the `ApprovalCheck`, plus an injected `MutationAdapter` and `ExecuteDeps`.
2. It projects the trust mode through `axesOf` into `{ authority, inputTrust }`; an unrecognized trust mode is blocked immediately.
3. It applies the remaining gates in order: read-only authority, unvetted input without isolation, guard denial, then invalid approval. Any failure returns `blocked` and the adapter is never called.
4. If all gates pass, `adapter.apply` runs exactly once. An `effect-confirmed` outcome returns `executed` with its evidence references, and any other outcome returns `needs-reconciliation` with a receipt built by `buildReceipt`.

`execute.test.ts` covers this path, and the `guard.*.test.ts` files cover the host and SSRF classification.

## Reference

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `GuardInput` | interface | Input shape for mutation evaluation |
| `GuardOutcome` | type | Result classification for guard decisions |
| `guardAction` | function | Main guard function for mutation requests |
| `isLoopbackHost` | function | Host classification helper |
| `isPrivateEgressHost` | function | Host classification helper |
| `isPrivateLanHost` | function | Host classification helper |
| `ApprovalBinding` | interface | Associates approval with authorized action |
| `ApprovalRequest` | interface | Request object for approval |
| `ApprovalDecision` | type | Decision classification for approval |
| `ApprovalResult` | interface | Result of approval validation |
| `ApprovalInvalidReason` | type | Reason for approval rejection |
| `ApprovalCheck` | type | Contract for validating approvals |
| `ApprovalCheckInput` | interface | Input for approval checking |
| `checkApproval` | function | Validates approval data |

### Key files

| File | Imports | Imported by |
|------|--------|-------------|
| `guard.ts` | 4 | 14 |
| `approval.ts` | 1 | 10 |
| `fingerprint.ts` | 0 | 9 |
| `execute.ts` | 6 | 1 |
| `execute.test.ts` | 10 | 0 |
| `guard.ssrf-encoded.test.ts` | 4 | 0 |

### Dependencies

| Module | Import count |
|--------|--------------|
| `src/harness/policy` | 8 |
| `src/harness/tool` | 5 |
| `src/harness/resume` | 3 |
| `src/contracts` | 2 |
| `src/harness/session` | 2 |
| `src/harness/provider/ollama` | 1 |

### Dependents

| Module | Import count |
|--------|--------------|
| `src/harness/extension` | 5 |
| `src/commands` | 3 |
| `src/harness/process` | 3 |
| `src/harness/provider/anthropic` | 1 |
| `src/harness/provider/compat` | 1 |
| `src/harness/provider/gemini` | 1 |

### Graph signals

- Files: 12
- Cross-module imports: 22

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/harness/policy](src-harness-policy.md)
- [Module src/harness/tool](src-harness-tool.md)
- [Module src/harness/resume](src-harness-resume.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/harness/provider/ollama](src-harness-provider-ollama.md)
- [Module src/harness/extension](src-harness-extension.md)
- [Module src/commands](src-commands.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```
