# Review Scope

target: report
ref: 170188e4238fa16bfd3d4846eac451d056da0d2f
mode: ingest
flow: 541 (explicit-flow-id)
created_at: 2026-12-16T08:58:58.154Z
context_mode: light

## Stage counts

Stated as counts, never as a precision figure: no precision baseline
exists to improve on (see the flow's baseline.md — 53/53 = 100% by
construction, refused as a baseline).

### Dropped by the pre-filter

files_seen: 74
files_retained: 74
files_dropped: 0
blocks_seen: 647
blocks_retained: 646
blocks_dropped: 1
changed_lines_retained: 6627
changed_lines_dropped: 1

| path | where | reason | why |
|---|---|---|---|
| apps/desktop/dev/bridge.ts | lines 1106-1106 (1) | comment-only | comment-only: every changed line is a comment in .ts and none is a tool directive |

### Refuted by the verifier

verification_mode: annotate
claims_received: 15
claims_applied: 15
claims_rejected: 0
verdicts_capped_to_unverifiable: 0
confirmed: 0
refuted: 15
unverifiable: 0
unverified: 34

### Retained

findings_in: 49
findings_removed_by_verifier: 0
findings_retained: 49

`annotate` records verdicts and removes nothing: 15 finding(s) are marked refuted and still reported.

### Verification claims discarded

_none_


## Caps

Each cap says what it removed, deferred or stopped, with a count. An
absent cap prints `not recorded`, never `0`: a cap that never ran and a
cap that dropped nothing are different facts.

### Findings cap

limit_per_reviewer: 10
findings_seen: 49
findings_retained: 49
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
screened: 7
downgraded: 0

_every `major` or `blocker` from `review-degradation` carried an evidence kind._

## filter_stats

The machine-readable copy is `filter_stats` in `manifest.json`; this block is
rendered from the same record, never re-parsed out of the prose above.
`null` means the stage did not run. It never means `0`.

total: 49
dropped_prefilter: 1
dropped_low_confidence: null — this pipeline has no confidence threshold: `confidence` is recorded on every finding and no stage filters on it. The field is declared because the roadmap names it, and reports `null` so that a threshold added later cannot be mistaken for one that had always dropped nothing.
dropped_refuted: 0
dropped_scope_b: 0
dropped_findings_cap: 0
dismissed_by_round: null — the round recorded no dismissals channel (`--refuted` was not supplied). This is NOT `dismissed 0`: what survives to findings.json is then the survivors of an unlogged triage, which is why measuring such a corpus returns 100% precision by construction.
merged_duplicates: 0
retained: 49

### by_reason

prefilter:comment-only: 1

`dropped_prefilter` counts diff material — whole files and change blocks removed
before any reviewer read them. Every other count is findings, and only those are
summed against `retained`.

## Quotes not located at the reviewed head

16 finding(s) quote code that could not be placed in their file. They are kept with no line (never relocated by similarity), flagged `quote_unlocated` in findings.json, and readiness item `quotes-located` lists them until each has a disposition or the operator waives it.

- flow541-assistant-chat-r2-delta#F-001 (review-architecture): apps/desktop/src/assistant/settings/ChatModelSection.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-005 (review-architecture): docs/requirements/keryx-operator-assistant/prd.md: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-010 (review-degradation): docs/requirements/keryx-operator-assistant/specification.md: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-015 (review-highload): apps/desktop/src-tauri/src/assistant_chat.rs: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-018 (review-highload): apps/desktop/src/assistant/settings/ChatModelSection.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-019 (review-highload): apps/desktop/src/assistant/settings/TelegramSection.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-020 (review-highload): src/assistant/escalation.ts: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-021 (review-highload): src/acp/assistant-project-refresh.ts: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-028 (review-logic): src/acp/assistant-tools.ts: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-029 (review-logic): src/assistant/escalation.ts: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-031 (review-logic): docs/requirements/keryx-operator-assistant/prd.md: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-035 (review-performance): src/acp/assistant-project-refresh.ts: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-042 (review-testing-practices): apps/desktop/src/assistant/settings/AssistantSettings.dom.test.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-043 (review-ui-ux): apps/desktop/src/assistant/settings/TelegramSection.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-045 (review-ui-ux): apps/desktop/src/assistant/settings/TelegramSection.tsx: the quote is absent from the file
- flow541-assistant-chat-r2-delta#F-049 (review-frontend): apps/desktop/src/assistant/settings/ChatModelSection.tsx: the quote is absent from the file

## Premise check

premise_judge: review-premise
premise_claims_received: 8
premise_claims_applied: 8
premise_claims_rejected: 0
premise_upheld: 7
premise_downgraded: 1
premise_challenged: 0
premise_owner_decision: 0
premise_held: 0

### Held for the operator (premise)

_none_

### Premise claims discarded

_none_
