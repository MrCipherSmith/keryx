# Review Scope

target: pr
ref: https://github.com/MrCipherSmith/keryx/pull/1396
mode: ingest
flow: none
created_at: 2026-12-07T21:46:36.412Z
context_mode: light

## Stage counts

Stated as counts, never as a precision figure: no precision baseline
exists to improve on (see the flow's baseline.md — 53/53 = 100% by
construction, refused as a baseline).

### Dropped by the pre-filter

files_seen: 85
files_retained: 84
files_dropped: 1
blocks_seen: 524
blocks_retained: 524
blocks_dropped: 0
changed_lines_retained: 13910
changed_lines_dropped: 4

| path | where | reason | why |
|---|---|---|---|
| src/session/native-coverage.generated.ts | whole file | generated | generated: filename ends with ".generated.ts" |

### Refuted by the verifier

verification_mode: annotate
claims_received: 13
claims_applied: 13
claims_rejected: 0
verdicts_capped_to_unverifiable: 0
confirmed: 12
refuted: 0
unverifiable: 1
unverified: 105

### Retained

findings_in: 118
findings_removed_by_verifier: 0
findings_retained: 118

### Verification claims discarded

_none_


## Caps

Each cap says what it removed, deferred or stopped, with a count. An
absent cap prints `not recorded`, never `0`: a cap that never ran and a
cap that dropped nothing are different facts.

### Findings cap

limit_per_reviewer: 10
findings_seen: 118
findings_retained: 116
findings_truncated: 2
blockers_exempt: 68
reviewers_truncated: 1

| reviewer | seen | retained | truncated | exempt | truncated ids |
|---|---|---|---|---|---|
| review-testing-practices | 22 | 20 | 2 | 10 | F-114, F-115 |

Truncated findings are removed from `findings.json`. The ids above are the whole of what was dropped — a truncating cap that named no ids would read as "there was nothing more".

### Spend ceiling

not recorded — no spend ceiling was evaluated for this package.

### Concurrency cap

not recorded — no dispatch plan was supplied for this package.

## Scope B rejections

severity_floor: major
accepted: 2 (2 chunk-pass finding(s) admitted without `outside-set` and `no-link-to-change`)
rejected: 0
exempted: 2

### Admitted without being judged

| finding | reviewer | rule not applied | why |
|---|---|---|---|
| chunk-003-CH3-001 | review-regression/chunk-003 | outside-set | a chunk-pass finding: `outside-set` and `no-link-to-change` were NOT applied, because the pass reads files outside the computed set on purpose and traces callers of the change. Only the severity floor judged it. |
| chunk-001-CH1-001 | review-regression/chunk-001 | outside-set | a chunk-pass finding: `outside-set` and `no-link-to-change` were NOT applied, because the pass reads files outside the computed set on purpose and traces callers of the change. Only the severity floor judged it. |

_nothing was rejected. The finding(s) above include chunk-pass findings, admitted without `outside-set` and `no-link-to-change`, so this record does NOT say they sit inside the set or name the change._
scope_b_findings: 2
scope_b_exempted: 2
blast_radius_record: supplied by the caller (--blast-radius)

## Degradation evidence screen

rule: degradation-no-evidence
screened: 18
downgraded: 0

_every `major` or `blocker` from `review-degradation` carried an evidence kind._

## filter_stats

The machine-readable copy is `filter_stats` in `manifest.json`; this block is
rendered from the same record, never re-parsed out of the prose above.
`null` means the stage did not run. It never means `0`.

total: 118
dropped_prefilter: 1
dropped_low_confidence: null — this pipeline has no confidence threshold: `confidence` is recorded on every finding and no stage filters on it. The field is declared because the roadmap names it, and reports `null` so that a threshold added later cannot be mistaken for one that had always dropped nothing.
dropped_refuted: 0
dropped_scope_b: 0
dropped_findings_cap: 2
dismissed_by_round: null — the round recorded no dismissals channel (`--refuted` was not supplied). This is NOT `dismissed 0`: what survives to findings.json is then the survivors of an unlogged triage, which is why measuring such a corpus returns 100% precision by construction.
merged_duplicates: 0
retained: 116

### by_reason

findings_cap:review-testing-practices: 2
prefilter:generated: 1

`dropped_prefilter` counts diff material — whole files and change blocks removed
before any reviewer read them. Every other count is findings, and only those are
summed against `retained`.

## Paths missing at the reviewed head

1 finding(s) cite a file that does not exist at the reviewed head. They are kept, flagged `path_missing` in findings.json; check the path before acting on them.

- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-096 (review-pr-contract): .metaproject/reviews/2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396/pr-context.md

## Quotes not located at the reviewed head

9 finding(s) quote code that could not be placed in their file. They are kept with no line (never relocated by similarity), flagged `quote_unlocated` in findings.json, and readiness item `quotes-located` lists them until each has a disposition or the operator waives it.

- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-044 (review-pr-contract): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json: the quote is ambiguous (candidate lines 682, 693, and the scan stopped there)
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-067 (review-architecture): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json: the quote is ambiguous (candidate lines 681, 692, and the scan stopped there)
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-077 (review-frontend): src/commands/sessions-sync.ts: the quote is absent from the file
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-080 (review-highload): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json: the quote is ambiguous (candidate lines 681, 692, and the scan stopped there)
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-085 (review-logic): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/journal.md: the quote is ambiguous (candidate lines 77, 78, and the scan stopped there)
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-089 (review-performance): src/commands/sessions.ts: the quote is absent from the file
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-090 (review-performance): src/commands/shell.ts: the quote is ambiguous (candidate lines 3973, 4677, and the scan stopped there)
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-094 (review-pr-contract): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json: the quote is absent from the file
- 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-099 (review-security-code): .metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json: the quote is ambiguous (candidate lines 683, 694, and the scan stopped there)

## Premise check

premise_judge: review-premise
premise_claims_received: 66
premise_claims_applied: 66
premise_claims_rejected: 0
premise_upheld: 58
premise_downgraded: 0
premise_challenged: 6
premise_owner_decision: 2
premise_held: 8

### Held for the operator (premise)

| finding | severity | verdict | question |
|---|---|---|---|
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-027 | minor | challenged | The desktop app's tests pin stylesheet rules as text in eight older files. Keep the new sync-label test in that shape, or loosen it? Options: dismiss — keep the test, it follows the app's stylesheet tests / uphold — loosen it to class names or a token regex |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-032 | minor | challenged | The checkout's `.metaproject/hub.json` is a mirror no code reads; the trusted copy is written first. Leave the two writes as they are, or act on this? Options: dismiss — the trusted copy is authoritative and already written first / uphold — add a comment naming the trusted copy authoritative |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-035 | minor | owner-decision | The specification says a failing outbox entry stays. Should an entry whose session directory is gone (or that has failed for N days) be dropped instead? Options: dismiss — keep every failing entry, as specification 5.2 says / uphold — drop the entry when the session directory no longer exists, keep the rest / uphold — drop on a missing directory and also cap the age of a failing entry |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-044 | minor | owner-decision | Flow 531's record holds the GitHub noreply address 36 times, as every earlier flow record does. Is that acceptable in this public repository? Options: dismiss — a noreply alias is not personal data; keep it as in the other flows / uphold — rewrite this flow's record with --signed-by and no address / dismiss here — and change the flow CLI in a separate task so that no record stores an address |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-048 | minor | challenged | The test titles carry flow 531's criterion numbers, as tests across the repository do; the PR body uses specification section 11 numbers. Keep the flow numbers? Options: dismiss — flow numbering is the repository convention / uphold — add the specification number beside the flow one in these tests |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-049 | minor | challenged | The integration test titles carry flow 531's criterion numbers, as tests across the repository do. Keep them, or renumber to specification section 11? Options: dismiss — flow numbering is the repository convention / uphold — add the specification number beside the flow one in these tests |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-050 | minor | challenged | The uploader test headers carry flow 531's criterion numbers, as tests across the repository do. Keep them, or renumber to specification section 11? Options: dismiss — flow numbering is the repository convention / uphold — add the specification number beside the flow one in these tests |
| 2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396#F-065 | minor | challenged | The sync label is a polite status for every state, like the Team Hub share label beside it. Keep that, or announce only the problem states? Options: dismiss — keep role=status on every state, as the sibling does / uphold — announce only retrying, failing, blocked and stopped |

A held finding is not an open blocker or major and is not handed to a fixer. It waits for the operator:
`keryx review decide-premise --package <dir> --finding <id> --answer uphold|dismiss --reason "<why>"`.

### Premise claims discarded

_none_

## Chunk pass findings

brought_in: 2 (chunk-003-CH3-001, chunk-001-CH1-001)

Brought in from chunk-state.json as reviewer `<reviewer>/<chunk>`; the screen did not apply `outside-set` and `no-link-to-change` to them.
