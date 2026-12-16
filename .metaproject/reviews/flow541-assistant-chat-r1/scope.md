# Review Scope

target: report
ref: 2fb767a16c6c571836fd94727429693900f66730
mode: ingest
flow: 541 (explicit-flow-id)
created_at: 2026-12-16T00:50:36.751Z
context_mode: light

## Stage counts

Stated as counts, never as a precision figure: no precision baseline
exists to improve on (see the flow's baseline.md — 53/53 = 100% by
construction, refused as a baseline).

### Dropped by the pre-filter

files_seen: 119
files_retained: 119
files_dropped: 0
blocks_seen: 338
blocks_retained: 338
blocks_dropped: 0
changed_lines_retained: 11534
changed_lines_dropped: 0

_the pre-filter ran and dropped nothing_

### Refuted by the verifier

verification_mode: annotate
claims_received: 22
claims_applied: 22
claims_rejected: 0
verdicts_capped_to_unverifiable: 0
confirmed: 21
refuted: 0
unverifiable: 1
unverified: 152

### Retained

findings_in: 174
findings_removed_by_verifier: 0
findings_retained: 174

### Verification claims discarded

_none_


## Caps

Each cap says what it removed, deferred or stopped, with a count. An
absent cap prints `not recorded`, never `0`: a cap that never ran and a
cap that dropped nothing are different facts.

### Findings cap

limit_per_reviewer: 10
findings_seen: 174
findings_retained: 167
findings_truncated: 7
blockers_exempt: 97
reviewers_truncated: 2

| reviewer | seen | retained | truncated | exempt | truncated ids |
|---|---|---|---|---|---|
| review-logic | 41 | 36 | 5 | 26 | F-150, F-151, F-152, F-153, F-154 |
| review-architecture | 22 | 20 | 2 | 10 | F-134, F-135 |

Truncated findings are removed from `findings.json`. The ids above are the whole of what was dropped — a truncating cap that named no ids would read as "there was nothing more".

### Spend ceiling

not recorded — no spend ceiling was evaluated for this package.

### Concurrency cap

not recorded — no dispatch plan was supplied for this package.

## Scope B rejections

severity_floor: major
accepted: 0
rejected: 0
exempted: 0

_every scope-B finding was a regression claim inside the computed set._
scope_b_findings: 0
scope_b_exempted: 0
blast_radius_record: supplied by the caller (--blast-radius)

## Degradation evidence screen

rule: degradation-no-evidence
screened: 15
downgraded: 0

_every `major` or `blocker` from `review-degradation` carried an evidence kind._

## filter_stats

The machine-readable copy is `filter_stats` in `manifest.json`; this block is
rendered from the same record, never re-parsed out of the prose above.
`null` means the stage did not run. It never means `0`.

total: 174
dropped_prefilter: 0
dropped_low_confidence: null — this pipeline has no confidence threshold: `confidence` is recorded on every finding and no stage filters on it. The field is declared because the roadmap names it, and reports `null` so that a threshold added later cannot be mistaken for one that had always dropped nothing.
dropped_refuted: 0
dropped_scope_b: 0
dropped_findings_cap: 7
dismissed_by_round: null — the round recorded no dismissals channel (`--refuted` was not supplied). This is NOT `dismissed 0`: what survives to findings.json is then the survivors of an unlogged triage, which is why measuring such a corpus returns 100% precision by construction.
merged_duplicates: 0
retained: 167

### by_reason

findings_cap:review-architecture: 2
findings_cap:review-logic: 5

`dropped_prefilter` counts diff material — whole files and change blocks removed
before any reviewer read them. Every other count is findings, and only those are
summed against `retained`.

## Paths missing at the reviewed head

1 finding(s) cite a file that does not exist at the reviewed head. They are kept, flagged `path_missing` in findings.json; check the path before acting on them.

- flow541-assistant-chat-r1#F-144 (review-logic): .metaproject/reviews/flow541-assistant-chat-r1/conduct.txt

## Quotes not located at the reviewed head

3 finding(s) quote code that could not be placed in their file. They are kept with no line (never relocated by similarity), flagged `quote_unlocated` in findings.json, and readiness item `quotes-located` lists them until each has a disposition or the operator waives it.

- flow541-assistant-chat-r1#F-102 (review-highload): src/commands/assistant.ts: the quote is ambiguous (candidate lines 161, 386, and the scan stopped there)
- flow541-assistant-chat-r1#F-120 (review-highload): apps/desktop/src/acp/client.ts: the quote is ambiguous (candidate lines 80, 143, and the scan stopped there)
- flow541-assistant-chat-r1#F-170 (review-testing-practices): src/acp/shell-profile.test.ts: the quote is ambiguous (candidate lines 474, 535, and the scan stopped there)

## Premise check

premise_judge: review-premise
premise_claims_received: 97
premise_claims_applied: 97
premise_claims_rejected: 0
premise_upheld: 87
premise_downgraded: 2
premise_challenged: 3
premise_owner_decision: 5
premise_held: 8

### Held for the operator (premise)

| finding | severity | verdict | question |
|---|---|---|---|
| flow541-assistant-chat-r1#F-005 | major | owner-decision | send_to_project switches the chat's own window to the target project, as you decided, so the chat and its next approval card are hidden. Keep the same-window switch and only add an attention mark on the rail Assistant item, or keep the chat in front and open the target elsewhere? Options: uphold (narrowed) — keep the same-window switch; add an attention state to the rail Assistant item while the hidden chat has a pending card or running turn / uphold (as written) — keep the chat in front: open the target in the background or in a window of its own / dismiss — the same-window switch was decided; the operator returns to Assistant by hand |
| flow541-assistant-chat-r1#F-017 | major | owner-decision | AC15 says `assistant status --json` reports the saved chat id. The status view is state-only by design, and you chose `config show --json` for read-back. Amend AC15 or change status? Options: amend AC15 via `keryx flow ac update` to name `config show --json`, recording the reason / add the chat id to the `status --json` view so AC15 holds as written |
| flow541-assistant-chat-r1#F-022 | major | owner-decision | R21 says the chat never edits project files, but the planned 'full agent' roster includes the shell profile's unconfined shell_exec, which trust and auto run unasked. Enforce the boundary or amend R21? Options: enforce: deny or force approval for shell_exec, shell_job_* and external spawn runs in the assistant profile / amend R21 and spec 6.1: the chat may act outside its workspace under the permission mode, and trust/auto lift approval |
| flow541-assistant-chat-r1#F-027 | minor | challenged | This tool uses the shared listProjects refresh like serve and the session feed do. A hung network mount stalls all of them alike. Keep it consistent, or special-case this tool anyway? |
| flow541-assistant-chat-r1#F-035 | minor | challenged | The Assistant tab has one primary per section, as Integrations → Telegram and GitHub settings already do. Keep the per-section primaries, or demote them here (and later in the sibling tabs) to one primary per tab? Options: dismiss — per-section primaries, as the sibling Settings tabs / uphold — one primary per tab here; the sibling tabs follow separately |
| flow541-assistant-chat-r1#F-064 | minor | owner-decision | A model picked in the assistant chat becomes the saved model for new shell and Desktop project sessions. Share one saved model, or give the chat its own? Options: keep one shared saved model, and say so in the chat's model picker and the --profile assistant help / give the assistant profile its own saved model (no rememberModel into the shell config) |
| flow541-assistant-chat-r1#F-066 | minor | challenged | The host forwards stale replies, but each owner's unique id prefix makes the client drop them. Dismiss, or also require the Rust host to drop them? |
| flow541-assistant-chat-r1#F-079 | minor | owner-decision | The assistant chat is one conversation for the life of the install, replayed in full on every attach. Add a New chat action (or a rotation bound), or keep one perpetual conversation for now? Options: uphold — add a New chat action (or a stated rotation bound) in this flow / dismiss — one perpetual conversation is intended for this phase; revisit when the transcript size is measured |

A held finding is not an open blocker or major and is not handed to a fixer. It waits for the operator:
`keryx review decide-premise --package <dir> --finding <id> --answer uphold|dismiss --reason "<why>"`.

### Premise claims discarded

_none_
