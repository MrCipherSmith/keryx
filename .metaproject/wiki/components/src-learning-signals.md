# Module src/learning/signals

Version: 1.0.0
Type: component
Status: accepted

## Summary

Deterministic extraction signals that turn observation-window events and durable Metaproject artifacts into candidate learned-pattern drafts. Each signal is a `SignalRunner`; shared draft types and text-bounding helpers sit alongside them. `src/learning/signals` groups 12 file(s). Depends on `src/learning`, `src/review`, `src/gdskills`. Exposes 6 public symbol(s).

## Overview

This module owns the deterministic signals that propose learned-pattern candidates from the project's history. Each signal reads either the observation window (recent tool and turn events) or a durable artifact another part wrote, such as PR comment records or health run history. It returns zero or more `SignalDraft`s. It never runs checks or calls GitHub. Turning a draft into a stored record happens in `extract.ts`, outside this module.

## How it works

`types.ts` defines the contract. `ObservationLine` pairs a parsed observation event with a project-relative `sourceRef`. `SignalDraft` is the candidate: domain, trigger, action, evidence and extractor. `SignalRunner` is a name, a domain and a `run(root, window, options)` function. Each signal file exports one `SignalRunner` constant (for example `FAILING_TO_PASSING_TEST_SIGNAL`, `REVERTED_EDIT_SIGNAL`, `REVIEWER_COMMENT_SIGNAL`, `HEALTH_REGRESSION_SIGNAL`).

Three signals read only the observation window: `failing-to-passing-test.ts`, `reverted-edit.ts` and `repeated-correction.ts`. Two read durable files and reuse existing code rather than copy it. `reviewer-comment.ts` uses `loadReviewLearningConfig` and `selectLearnableComments` from `src/review/review-learning`, and reads `.metaproject/reviews/pr-comments/*.json`. `health-regression.ts` uses `parseHealthFindings` from `src/gdskills/learn`, and reads `.metaproject/data/health/history/*.json`.

`reverted-edit.ts` and `repeated-correction.ts` pair edits to the same file using the hash-only `edit.pathDigest`, `addedDigest` and `removedDigest` fields. No diff text is read. The first matches an exact undo, where B's removed and added digests are A's added and removed digests, swapped. The second matches a later edit that removes what an earlier one added without being an exact undo, within three `turn-stop` events of the same session. `text.ts` holds `clampLearningText`, which keeps trigger and action strings within the 8 to 400 character bounds, and `basenameFromInputPreview`, which returns only the basename of a `file_path`, so no full path reaches a stored field.

## Key concepts

- **ObservationLine**: one observation-log event with its `sourceRef`, which points at a line in the day's `observations/<date>.jsonl` file. Evidence provenance depends on it.
- **SignalDraft**: a candidate before extraction assigns an id and seed confidence. Its `domain` is one of `testing`, `workflow`, `tooling` or `review-conventions`. `reviewerProfile` is set only for review conventions from an author listed in the config's `reviewerProfiles`.
- **Evidence and weight**: every draft carries at least one evidence item of kind `reinforcement`. The failing-to-passing signal uses weight 1.5, as a hard binary observation. The other signals use 1.
- **SignalRunner**: a named, domain-tagged runner. `extractorKind` defaults to `deterministic`. The `model-backed` value is reserved for a capability-gated extractor that the types anticipate.

## Main flows

1. **Failing-to-passing test pair** (`failingToPassingTestSignal`). The signal looks for `tool-complete` and `tool-failed` events whose `inputPreview` is a test command. `normalizeTestCommand` strips a leading `cd ... &&` and env assignments to get a stable name. An event is a failure if it is `tool-failed`, or if `isFailureOutcome` matches its output. That check rejects "0 failures" lines first. A failure marks the name pending. A later pass for the same name yields one draft, with evidence pointing at the pass line.

2. **Reviewer comments** (`reviewerCommentSignal`). With no review learning config, the signal returns nothing. Otherwise it reads each pr-comments file and, for each configured author, keeps the comments that `selectLearnableComments` returns. Each comment is split into sentences with `splitSentences`. `generalizeLesson` removes every configured login, so a co-reviewer named in a comment does not leak into the stored lesson. Each surviving lesson becomes one draft, with evidence `<file>#comment-<id>`. A reviewer id is derived only for profiled authors.

3. **Repeated health findings** (`healthRegressionSignal`). The signal needs at least two history files. It parses each with `parseHealthFindings` and groups findings by `scope.skill` plus `message`. A group that appears in two or more distinct files yields one `tooling` draft. The draft has one evidence item per occurrence, so later repeats reinforce the same record. Its action is the first `suggestedAction` in the group, or a generic fallback.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ObservationLine`
- `SignalDraft`
- `SignalRunOptions`
- `SignalRunner`
- `reviewerCommentSignal`
- `REVIEWER_COMMENT_SIGNAL`

### Key files

- `src/learning/signals/types.ts` - imported by 10, imports 1
- `src/learning/signals/reviewer-comment.ts` - imported by 2, imports 6
- `src/learning/signals/health-regression.ts` - imported by 2, imports 3
- `src/learning/signals/text.ts` - imported by 5, imports 0
- `src/learning/signals/failing-to-passing-test.ts` - imported by 2, imports 2
- `src/learning/signals/repeated-correction.ts` - imported by 2, imports 2

### Depends on

- `src/learning` - 3 import(s)
- `src/review` - 2 import(s)
- `src/gdskills` - 1 import(s)

### Depended on by

- `src/learning` - 7 import(s)

### Dependency basis

- Production imports only: 3 import(s) from test file(s) (e.g. `src/learning/signals/failing-to-passing-test.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 12
- Cross-module imports: 6

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/learning](src-learning.md)
- [Module src/review](src-review.md)
- [Module src/gdskills](src-gdskills.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
