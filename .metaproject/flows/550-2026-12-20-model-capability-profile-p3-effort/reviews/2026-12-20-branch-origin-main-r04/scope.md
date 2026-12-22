# Review Scope

target: branch
ref: origin/main
mode: ingest
flow: 550 (explicit-flow-id)
created_at: 2026-12-20T18:57:04.911Z
context_mode: light

## Stage counts

Stated as counts, never as a precision figure: no precision baseline
exists to improve on (see the flow's baseline.md — 53/53 = 100% by
construction, refused as a baseline).

### Dropped by the pre-filter

files_seen: 29
files_retained: 27
files_dropped: 2
blocks_seen: 533
blocks_retained: 533
blocks_dropped: 0
changed_lines_retained: 2543
changed_lines_dropped: 10

| path | where | reason | why |
|---|---|---|---|
| src/hub/web-assets.generated.ts | whole file | generated | generated: filename ends with ".generated.ts" |
| src/session/native-coverage.generated.ts | whole file | generated | generated: filename ends with ".generated.ts" |

### Refuted by the verifier

verification_mode: annotate
claims_received: 16
claims_applied: 16
claims_rejected: 0
verdicts_capped_to_unverifiable: 0
confirmed: 16
refuted: 0
unverifiable: 0
unverified: 29

### Retained

findings_in: 45
findings_removed_by_verifier: 0
findings_retained: 45

### Verification claims discarded

_none_


## Caps

Each cap says what it removed, deferred or stopped, with a count. An
absent cap prints `not recorded`, never `0`: a cap that never ran and a
cap that dropped nothing are different facts.

### Findings cap

limit_per_reviewer: 10
findings_seen: 45
findings_retained: 45
findings_truncated: 0
blockers_exempt: 35
reviewers_truncated: 0

_the findings cap ran and truncated nothing_

### Spend ceiling

not recorded — no spend ceiling was evaluated for this package.

### Concurrency cap

not recorded — no dispatch plan was supplied for this package.

## Scope B rejections

severity_floor: major
accepted: 1
rejected: 0
exempted: 0

_every scope-B finding was a regression claim inside the computed set._
scope_b_findings: 1
scope_b_exempted: 0
blast_radius_record: supplied by the caller (--blast-radius)

## Degradation evidence screen

rule: degradation-no-evidence
screened: 4
downgraded: 0

_every `major` or `blocker` from `review-degradation` carried an evidence kind._

## filter_stats

The machine-readable copy is `filter_stats` in `manifest.json`; this block is
rendered from the same record, never re-parsed out of the prose above.
`null` means the stage did not run. It never means `0`.

total: 45
dropped_prefilter: 2
dropped_low_confidence: null — this pipeline has no confidence threshold: `confidence` is recorded on every finding and no stage filters on it. The field is declared because the roadmap names it, and reports `null` so that a threshold added later cannot be mistaken for one that had always dropped nothing.
dropped_refuted: 0
dropped_scope_b: 0
dropped_findings_cap: 0
dismissed_by_round: null — the round recorded no dismissals channel (`--refuted` was not supplied). This is NOT `dismissed 0`: what survives to findings.json is then the survivors of an unlogged triage, which is why measuring such a corpus returns 100% precision by construction.
merged_duplicates: 0
retained: 45

### by_reason

prefilter:generated: 2

`dropped_prefilter` counts diff material — whole files and change blocks removed
before any reviewer read them. Every other count is findings, and only those are
summed against `retained`.

## Premise check

premise_judge: review-premise
premise_claims_received: 35
premise_claims_applied: 0
premise_claims_rejected: 35
premise_upheld: 33
premise_downgraded: 0
premise_challenged: 0
premise_owner_decision: 2
premise_held: 2

### Held for the operator (premise)

| finding | severity | verdict | question |
|---|---|---|---|
| 2026-12-20-branch-origin-main-r04#review-degradation-w2:F-001 | minor | owner-decision | review-degradation-w2:F-001 (same root as review-logic-w2:F-002): should a level-only ConfigChange whose level is dropped be answered with something other than `applied` and a new configVersion, or is that accepted under «Командой reasoning»? Options: uphold — answer a dropped-level, otherwise unchanged ConfigChange as rejected or skip the version bump / dismiss — accepted: it behaves like any unchanged ConfigChange, and the level is kept by the owner's rule |
| 2026-12-20-branch-origin-main-r04#review-logic-w2:F-002 | major | owner-decision | review-logic-w2:F-002: a ConfigChange keeps the stored level (your «Командой reasoning»). A level-only ConfigChange from an older Hub panel or another API client therefore reports `applied`, gets a new configVersion and changes nothing. Should the host refuse or flag that case, or is the quiet no-op accepted? Options: uphold — refuse (or flag with a system receipt) a level-only ConfigChange whose level is dropped, so an older panel shows a failure / dismiss — accepted under «Командой reasoning»: an older panel's level pick under version skew is a no-op that reports applied, as any unchanged ConfigChange does |

A held finding is not an open blocker or major and is not handed to a fixer. It waits for the operator:
`keryx review decide-premise --package <dir> --finding <id> --answer uphold|dismiss --reason "<why>"`.

### Premise claims discarded

| finding | reason | why |
|---|---|---|
| review-highload-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-layout-w1:LY-101 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-logic-w1:F-003 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-ui-ux-w1:UX-101 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-frontend-w1:FE4-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-logic-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-layout-w1:LY-102 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-frontend-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-architecture-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-logic-w1:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-frontend-w2:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-frontend-w1:FE4-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-highload-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-logic-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-logic-w2:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-degradation-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-regression-w2:RR-201 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-architecture-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-architecture-w2:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-architecture-w2:F-004 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-degradation-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-degradation-w1:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-frontend-w1:FE4-003 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-performance-w1:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w1:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w1:F-003 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w1:F-004 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w1:F-005 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w2:F-001 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w2:F-002 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w2:F-003 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-testing-practices-w2:F-004 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-ui-ux-w1:UX-102 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |
| review-ui-ux-w1:UX-103 | already-judged | this finding already carries a premise (carried from an earlier round); it is kept, not re-judged. |

Every discarded claim leaves its finding as it was: a claim can cost a verdict, never a finding.
