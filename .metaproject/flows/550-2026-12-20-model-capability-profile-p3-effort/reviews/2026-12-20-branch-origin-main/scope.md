# Review Scope

target: report
ref: origin/main
mode: ingest
flow: 550 (explicit-flow-id)
created_at: 2026-12-20T11:39:05.569Z
context_mode: light

## Stage counts

Stated as counts, never as a precision figure: no precision baseline
exists to improve on (see the flow's baseline.md — 53/53 = 100% by
construction, refused as a baseline).

### Dropped by the pre-filter

files_seen: 61
files_retained: 59
files_dropped: 2
blocks_seen: 479
blocks_retained: 479
blocks_dropped: 0
changed_lines_retained: 4532
changed_lines_dropped: 55

| path | where | reason | why |
|---|---|---|---|
| src/harness/routing/__snapshots__/model-capability-curated.test.ts.snap | whole file | snapshot | snapshot: path segment "__snapshots__/" |
| src/session/native-coverage.generated.ts | whole file | generated | generated: filename ends with ".generated.ts" |

### Refuted by the verifier

verification_mode: annotate
claims_received: 6
claims_applied: 6
claims_rejected: 0
verdicts_capped_to_unverifiable: 0
confirmed: 6
refuted: 0
unverifiable: 0
unverified: 34

### Retained

findings_in: 40
findings_removed_by_verifier: 0
findings_retained: 40

### Verification claims discarded

_none_


## Caps

Each cap says what it removed, deferred or stopped, with a count. An
absent cap prints `not recorded`, never `0`: a cap that never ran and a
cap that dropped nothing are different facts.

### Findings cap

limit_per_reviewer: 10
findings_seen: 40
findings_retained: 40
findings_truncated: 0
blockers_exempt: 31
reviewers_truncated: 0

_the findings cap ran and truncated nothing_

### Spend ceiling

not recorded — no spend ceiling was evaluated for this package.

### Concurrency cap

not recorded — no dispatch plan was supplied for this package.

## Scope B rejections

severity_floor: major
accepted: 2
rejected: 0
exempted: 0

_every scope-B finding was a regression claim inside the computed set._
scope_b_findings: 2
scope_b_exempted: 0
blast_radius_record: supplied by the caller (--blast-radius)

## Degradation evidence screen

rule: degradation-no-evidence
screened: 6
downgraded: 0

_every `major` or `blocker` from `review-degradation` carried an evidence kind._

## filter_stats

The machine-readable copy is `filter_stats` in `manifest.json`; this block is
rendered from the same record, never re-parsed out of the prose above.
`null` means the stage did not run. It never means `0`.

total: 40
dropped_prefilter: 2
dropped_low_confidence: null — this pipeline has no confidence threshold: `confidence` is recorded on every finding and no stage filters on it. The field is declared because the roadmap names it, and reports `null` so that a threshold added later cannot be mistaken for one that had always dropped nothing.
dropped_refuted: 0
dropped_scope_b: 0
dropped_findings_cap: 0
dismissed_by_round: null — the round recorded no dismissals channel (`--refuted` was not supplied). This is NOT `dismissed 0`: what survives to findings.json is then the survivors of an unlogged triage, which is why measuring such a corpus returns 100% precision by construction.
merged_duplicates: 0
retained: 40

### by_reason

prefilter:generated: 1
prefilter:snapshot: 1

`dropped_prefilter` counts diff material — whole files and change blocks removed
before any reviewer read them. Every other count is findings, and only those are
summed against `retained`.

## Premise check

premise_judge: review-premise
premise_claims_received: 31
premise_claims_applied: 31
premise_claims_rejected: 0
premise_upheld: 23
premise_downgraded: 0
premise_challenged: 0
premise_owner_decision: 8
premise_held: 8

### Held for the operator (premise)

| finding | severity | verdict | question |
|---|---|---|---|
| 2026-12-20-branch-origin-main#review-architecture-w1:F-001 | major | owner-decision | P5 is now merged, so an operator can set levels for a native model, and /reasoning then reports a level the native adapter does not send. Fix the report in P3, or accept the gap until P4 moves the native clamps onto the profile? Options: uphold: fix the report in P3 (report the adapter's own clamp, or read only the curated layer for native APIs) / dismiss: leave it to P4 and record the known gap in the ADR's P3 scope list |
| 2026-12-20-branch-origin-main#review-architecture-w1:F-003 | major | owner-decision | The compat engine's profile cache ignores mid-session store writes, so /reasoning and the wire disagree until the provider is rebuilt. You kept this as a follow-up at the first-green gate. Fix it in this PR, or keep it as the recorded follow-up? Options: uphold: fix in this PR (key the cache on the store stamp, as session-capability does) / dismiss: keep it as the follow-up recorded at the first-green gate |
| 2026-12-20-branch-origin-main#review-degradation-w1:F-004 | major | owner-decision | The compat profile cache keeps sending (or not sending) effort after a mid-session store write, for example a probe. Fix it in this PR, or keep the follow-up you recorded at the first-green gate? Options: uphold: fix in this PR / dismiss: keep it as the recorded follow-up |
| 2026-12-20-branch-origin-main#review-highload-w1:F-001 | major | owner-decision | The compat profile cache never refreshes; it can also pin a half-written probe result and a failed load, and in ACP it lasts the whole session. Fix it in this PR, or keep it as the gate follow-up? Options: uphold: fix in this PR (stamp-keyed cache, failed loads not cached) / dismiss: keep it as the recorded follow-up |
| 2026-12-20-branch-origin-main#review-logic-w2:F-003 | major | owner-decision | With P5 merged, operator or measured levels on a native model make /reasoning report a level the adapter does not send. Fix the report in P3, or accept the gap until P4? Options: uphold: fix the report in P3 / dismiss: accept it until P4 and record the gap in the ADR's P3 scope |
| 2026-12-20-branch-origin-main#review-logic-w2:F-005 | major | owner-decision | Fix the compat profile cache in this PR, or keep it as the recorded follow-up? Options: uphold: fix in this PR / dismiss: keep it as the recorded follow-up |
| 2026-12-20-branch-origin-main#review-performance-w1:F-002 | minor | owner-decision | Fix the compat profile cache invalidation in this PR, or keep it as the recorded follow-up? Options: uphold: fix in this PR / dismiss: keep it as the recorded follow-up |
| 2026-12-20-branch-origin-main#review-testing-practices-w1:F-007 | minor | owner-decision | ACP's no-argument /reasoning (model tier, and the 'saved' line kept out) has no test, and writing one needs the hermetic ACP store you deferred. Add it in this PR, or keep it with that follow-up? Options: uphold: add the hermetic ACP /reasoning test in this PR / dismiss: keep it with the recorded hermetic-ACP-test follow-up |

A held finding is not an open blocker or major and is not handed to a fixer. It waits for the operator:
`keryx review decide-premise --package <dir> --finding <id> --answer uphold|dismiss --reason "<why>"`.

### Premise claims discarded

_none_
