# Module src/learning

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/learning` is the core of the self-learning loop: it defines the learned-pattern record model, stores those records in a project scope and a user scope, and runs the extraction pass that turns observation events into `candidate` patterns. Only the accept path that holds an accept capability can move a record to `accepted`; the store refuses every other such write. Depends on `src/lib`, `src/learning/signals`, `src/review`.

## Overview

`src/learning` owns the learned-pattern record model and the two stores that hold it: project records under `candidatesDir` (`.metaproject/data/learning/candidates/`) and user records under `userPatternsDir` in the home directory. It also owns the extraction pass (`runExtract` in `extract.ts`), which reads a window of observation events and creates or reinforces `candidate` records. A record reaches `accepted` only through the accept path that holds an accept capability, and the store enforces that on every write.

## How it works

The module is layered from the bottom up. `types.ts` holds the type-only surface (`LearnedPattern`, `ObservationEvent`, `IndexEntry`). `paths.ts` maps ids and scopes to files: `assertValidLearningId` checks an id against `LEARNING_ID_PATTERN`, and `assertInsideLearningRoot` keeps a path inside an allowed root.

`store.ts` is the single write choke point. Its private `writeRecordUnlocked` validates the record, requires the accept capability for any `status: "accepted"` write unless the stored copy is already accepted, refuses to change the trigger or action text of an accepted record, checks containment, and writes through `writeContained`. The public read-modify-write entry points `updatePattern` and `createPattern` take the scope's file lock before calling it. `writePattern` and `writeIndex` are low-level primitives, and the `index.ts` facade does not re-export them.

`accept-capability.ts` has two functions: `createAcceptCapability` issues the token and `isAcceptCapability` checks it. Keeping the token out of reach of other modules depends on import discipline, not on the type system alone.

`extract.ts` sits on top of the store. It runs the deterministic signals imported from `./signals` (`FAILING_TO_PASSING_TEST_SIGNAL`, `REVERTED_EDIT_SIGNAL`, `REPEATED_CORRECTION_SIGNAL`, `REVIEWER_COMMENT_SIGNAL`, `HEALTH_REGRESSION_SIGNAL`). It calls the optional `ModelExtractor` only when no deterministic signal fired and the learning config enables it. Extraction writes candidates; an `accepted` write without the capability is refused by `store.ts`. `index.ts` is the public facade. It re-exports the pieces but leaves out the accept capability and the raw write primitives.

## Key concepts

- **Learned pattern** (`LearnedPattern`): a `trigger` and `action` text pair with a `domain`, a `scope` (`project` or `user`), a `project` identity (`ProjectIdentity`), a numeric `confidence`, a `status`, and an `evidence` list.
- **Status** (`LearningStatus`): `candidate`, `accepted`, `rejected`, `superseded` or `expired`. Extraction creates a `candidate` with a `ttl` of `CANDIDATE_TTL_DAYS` (30) days, and `upsertDraft` leaves rejected, superseded and expired records alone.
- **Evidence** (`EvidenceItem`): each item has a `kind` of `reinforcement` or `contradiction` and a `sourceRef` path. Items are deduplicated by `sourceRef`.
- **Confidence**: `applyEvidence` and `applyDecay` move the value, and `confidenceLevelFor` maps it to `low`, `medium` or `high` using `LEVEL_MEDIUM_MIN` and `LEVEL_HIGH_MIN`. A deterministic draft seeds at `SEED_DETERMINISTIC`, a model-backed one at `SEED_MODEL_BACKED`. `runExtract` caps the weight of model-backed evidence at 0.5.
- **Deterministic id** (`deterministicPatternId`): built from the domain and the trigger, so the same draft always maps to the same record. The slug in the id is a readable hint only.
- **Observation event** (`ObservationEvent`): one JSON line per event in `observations/<date>.jsonl`. Events carry digests and bounded previews, not raw input.
- **Project identity** (`resolveProjectIdentity`, `normalizeRemoteUrl`): derived from the normalized git remote URL, with a path-based fallback when there is no remote (`defaultRealpath` in `identity.ts`). The display name is a label and is not used for identity.
- **Store errors** (`LearningStoreError`): each refusal carries a reason string, such as `learning-accept-capability-required`, `learning-accepted-text-immutable` or `learning-record-identity-mismatch`.

## Main flows

1. **Extraction pass (`runExtract` in `extract.ts`)**. It prunes observation files, then loads the review-learning config. A malformed config does not abort the run: it is reported as `review-learning-config-invalid`, and only the `reviewer-comment` signal is skipped. Then `decayExistingRecords` decays stored records, `loadObservationWindow` reads the observation files since the window start, and the deterministic signals run. The model extractor runs only if no deterministic signal fired and the config enables it; its evidence weights are capped at 0.5. Each draft goes to `upsertDraft`, which computes `deterministicPatternId`, skips decided records, keeps only evidence with a new `sourceRef`, runs `scanLearnedText`, and gates reviewer logins through `gateReviewerText`. A new draft is written with `createPattern`; an existing one is reinforced with `updatePattern`.
2. **Changing an existing record (`updatePattern`)**. Under the scope lock it reads the stored record, applies the caller's mutator, and refuses any change to `id`, `scope`, project identity or `createdAt`. For an accepted record it also refuses changes to trigger or action text, adding a `ttl`, and changes to the fields in `ACCEPTED_IMMUTABLE_CHECK_FIELDS` (`domain`, `status`, `supersededBy`, `reviewerProfile`, `redaction`, `provenance`, `schemaVersion`). The write then goes through `writeRecordUnlocked`.
3. **Accepting a candidate (`acceptPattern` in `accept.ts`)**. It throws `accept-requires-terminal` unless `opts.isTerminal` is set. It reads the record and requires `status: "candidate"`, rescans `trigger` and `action` with `scanLearnedText`, then calls `updatePattern` with `capability: createAcceptCapability()`. The mutator sets `status: "accepted"` and removes `ttl` (`withoutTtl`). It then appends an `accept` entry with `appendDecision`, and for a `project`-scope record upserts the index entry through `updateIndex`. `rejectPattern` applies the same candidate-only check but needs no terminal and no capability.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `applyDecay`
- `applyEvidence`
- `confidenceLevelFor`
- `CONTRADICT_RATE`
- `DECAY_RATE`
- `LEVEL_HIGH_MIN`
- `LEVEL_MEDIUM_MIN`
- `MAX_EVIDENCE_WEIGHT`
- `REINFORCE_RATE`
- `SEED_DETERMINISTIC`
- `SEED_MODEL_BACKED`
- `normalizeRemoteUrl`
- `resolveProjectIdentity`
- `assertInsideLearningRoot`
- `assertValidLearningId`
- `candidatesDir`
- `decisionsLogPath`
- `graduationDir`
- `learningDataDir`
- `LEARNING_ID_PATTERN`

### Key files

- `src/learning/types.ts` - imported by 31, imports 0
- `src/learning/store.ts` - imported by 22, imports 6
- `src/learning/extract.ts` - imported by 4, imports 17
- `src/learning/index.ts` - imported by 1, imports 20
- `src/learning/paths.ts` - imported by 14, imports 1
- `src/learning/accept-capability.ts` - imported by 14, imports 0

### Depends on

- `src/lib` - 18 import(s)
- `src/learning/signals` - 7 import(s)
- `src/review` - 5 import(s)
- `src/security` - 3 import(s)
- `src/gdskills` - 1 import(s)
- `src/agents` - 1 import(s)

### Depended on by

- `src/commands` - 5 import(s)
- `src/learning/signals` - 3 import(s)
- `src/bundle` - 1 import(s)
- `src/lib` - 1 import(s)

### Dependency basis

- Production imports only: 21 import(s) from test file(s) (e.g. `src/commands/learn.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/learning/index.ts`

### Graph signals

- Files: 45
- Cross-module imports: 35

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/learning/signals](src-learning-signals.md)
- [Module src/review](src-review.md)
- [Module src/security](src-security.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/agents](src-agents.md)
- [Module src/commands](src-commands.md)
- [Module src/bundle](src-bundle.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
