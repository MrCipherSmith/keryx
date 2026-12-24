---
Title: Module src/flow
Version: 1.0.4
Type: component
Status: accepted
Summary: "Owns the Task Manager lifecycle: tracks a unit of work from initialization through implementation to gated completion. Provides the FlowService facade, deterministic context assembly, and strict status state machine with acceptance-criteria integrity."
---
# Module src/flow

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:0d92eca77cf79ff8c96ef83a127840ad9233db1157284df69b02f87df990af5b

## Overview

`src/flow` owns the Task Manager lifecycle: a "flow" is one unit of work, tracked from `flow init` to a gated `flow complete`. It is the only writer of flow state under `.metaproject/flows/`; status changes, task edits and acceptance-criteria bookkeeping all go through `createFlowService` in `service.ts`, so every change passes the same state machine, the same checksum check and the same journal. Its purpose is to make "done" a recorded, checkable condition instead of a claim.

## How it works

The module has a pure core and one facade that wires it to the outside world.

- **State machine (`machine.ts`).** A `TRANSITIONS` table lists the allowed successors of each `FlowStatus`: `initializing` to `ready`, `ready` to `in-progress`, `in-progress` to `implemented`, `implemented` to `completing`, and `completing` to `done` or back to `in-progress`. `canTransition` allows `blocked` from any status except `done`, `blocked` and `closed`; no table entry leads to `closed`, which `close` sets directly and `reopen` leaves; `blocked` has no table entry, because `unblock` restores the previous status explicitly. `assertTransition` throws on anything else.
- **Persistence (`store.ts`).** `flowsRoot` and `resolveFlowDir` locate the package folder; `readFlow` parses `flow.json` and runs `migrateFlow` in memory only (schema 1 to 2, nothing written on read); `writeFlow` writes through `writeFileAtomic`; `appendJournal` adds a line to `journal.md`. The acceptance-criteria file is parsed by `readAcCriteria`, hashed by `acChecksum` (normalised line endings and trailing space, SHA-256), and checked by `assertAcIntact`, which does nothing before the flow is frozen and throws once the file no longer matches `flow.acChecksum`.
- **Context and templates (`context.ts`, `templates.ts`).** `collectContext` builds the deterministic `context.md`. `templates.ts` holds pure string renderers: `renderDescription`, `renderPlan`, `renderTasksDoc`, `renderAcceptanceCriteria`, `renderJournal`, and the flow skill texts (`renderFlowSkillRouter`, `renderFlowInitSkill`, `renderFlowManageSkill`, `renderFlowCompleteSkill`).
- **Gates and labels.** `review-gate.ts` supplies `reviewGate`, which `evaluateCompletionGates` calls for the review gate; `ac-kinds.ts` parses the `[verify: ...]` marker of a criterion into an `AcKind`; `origin.ts` and `identity.ts` hold the origin label and signer identities. The kind and origin are reported, never enforced.
- **Facade (`service.ts`).** `createFlowService(deps)` takes injected dependencies (clock, tracker, health gate, optional security gate, main-merge gate and others) and returns the `FlowService`. Inside it, `save` stamps `updatedAt`, appends to `flow.history`, writes `flow.json` and appends to the journal. `mutate` wraps load, change and save in `withFileLock` on a per-flow lock path, so concurrent agents cannot lose updates. `transition` runs `assertAcIntact`, then `assertTransition`, then `save`, and deliberately takes no lock of its own so callers that already hold it do not deadlock.

## Key concepts

- **Flow package:** the folder `<NNN>-<date>-<slug>` holding `flow.json`, `description.md`, `context.md`, `plan.md`, `tasks.md`, `acceptance-criteria.md` and `journal.md`. `flow.json` (`FlowState`) is the source of truth for status, tasks, history and attempts.
- **FlowStatus:** `initializing`, `ready`, `in-progress`, `implemented`, `completing`, `done`, `blocked` or `closed`. `done` and `closed` are terminal.
- **Acceptance criteria and seal:** one `- ACn: ...` line each. `flow freeze` records the checksum; after that, the file can change only through `acUpdate` (which voids earlier confirmations) or `acReseal` (which keeps them and is meant for a stale checksum).
- **Gate:** a named `GateOutcome` with status `pass`, `fail` or `skipped`. `evaluateCompletionGates` produces them in order: acceptance-criteria, then pull-request (or `main-merge` when a merged commit is given), base-branch, tasks, owner, folder-committed, review, health, security when a security gate is injected, and finally confirmation. Tasks, owner, folder-committed, review and confirmation are opt-in per package through `flow.gates`; a package without the flag reports `skipped`. `flow init` turns the first four on for new packages and turns confirmation on only on request or by project default. A gate that throws is recorded as unevaluable and counts as a failure.
- **Closure:** `flow close` records on a flow that will not complete its kind (`landed`, `abandoned`, `superseded`), reason, operator answer and gate snapshot, and sets `closed`; `flow reopen` restores the previous status and keeps the record in `closureHistory`, with the host question that reopened it in `reopenHostQuestion`. Both need an operator's yes, and `confirmedHostQuestion` refuses a host question (source and ref) that already closed or reopened the flow. A flow that could complete normally, or lacks only its confirmation token, is refused. For a closed flow `next` answers `closed`, and `closedFlowRefusal` stops the task verbs, `flow ac confirm`, `flow ac update`, `flow ac reseal` and `flow base set`; a `done` flow still accepts them. With `flow.package_storage: "local"` new packages skip the folder-committed gate, and older ones only when git ignores the folder.
- **Completion attempt:** each `complete` call appends an entry to `flow.completionAttempts` with every gate outcome, pass or fail.
- **Completion exception:** a failing gate can be accepted through `acceptGates` plus a reason and an affirmative operator decision; the exception is recorded on the attempt and the signature.
- **Delivery mode:** `single-pr` (default) or `task-prs`, where each code task lands through its own pull request into the flow branch. `delivery.ts` owns the mode and the flow branch, `task-plan.ts` a task's files, tier and model, `ready.ts` what can start now (`flow next --ready`), `lane.ts` the lane and the gate that makes `task done` wait for the merge; `review-gate.ts` also reads the comments of every landed lane's pull request. Guide: `docs/docs/guides/flow-task-lanes.md`.
- **Signature:** an append-only entry in `flow.signatures` with signer identity, AC checksum and the head commit the pull-request gate saw.
- **TrackerAdapter:** the injected interface to the issue tracker (`detect`, `fetchIssue`, `parseRef`, `prStatus`, `comment`).

## Main flows

### Initialising a flow

1. `init` validates its input (a title or an issue, a non-blank owner, the outcome author) and resolves the optional origin through `resolveOrigin`.
2. `collectContext` gathers the issue body from the tracker (only when an issue is given), related memory, procedural memory, the gdgraph artifact paths, the latest health gate and the enabled modules.
3. Under `withFileLock` on the allocation scope's lock, it reuses a flow of the same issue that is not `closed`, unless separate work was asked for (`--new`); otherwise `nextFlowId` picks a number that is neither recorded in the allocation ledger nor used on a known remote branch.
4. It writes the six Markdown files from `templates.ts` and `flow.json` with status `initializing`, then records the allocation.

### Freeze, start, implement

1. `freeze` runs under `mutate`, checks `freezeBlocker`, stores `acChecksum` and the derived `acKinds`, and sets `ready`.
2. `start` calls `transition` to `in-progress`; `assertAcIntact` runs first.
3. `implemented` requires a draft PR URL, checks it with the tracker when one is available, records the base branch if none was set, and moves the flow to `implemented`.

### Completing a flow

1. `complete` takes the per-flow lock and moves the flow to `completing` (through `transition`, or directly when a merged commit is given for an `in-progress` flow).
2. `evaluateCompletionGates` runs every gate; `checkComplete` calls the same function without writing, so a check cannot disagree with a completion.
3. The attempt is saved before anything else, then `acTamperDetail` re-checks the criteria; a change after evaluation turns the attempt into a failure.
4. On failure, `returnToInProgress` moves back to `in-progress` without re-checking the criteria. On success, a signature is appended, a confirmation token is consumed if one was checked, the status becomes `done`, and an issue comment is posted if requested.

---

<!-- keryx:reference:begin v=1 hash=bab9ee7b35e271e364bbcbce299265ec9e09eaa8a8d9ad42c6b4ea0fadd05871 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `completionFixHint` (function)
- `validateCriterionName` (function)
- `createFlowService` (function)
- `DEFAULT_OUTCOME_AUTHOR`
- `OUTCOME_AUTHORS`
- `OUTCOME_AUTHOR_READINGS`
- `parseOutcomeAuthor`
- `readOutcomeAuthor`
- `ORIGIN_KINDS`
- `ORIGIN_READINGS`
- `effectiveOutcomeAuthor`
- `isOriginKind`
- `originDetailLines`
- `originSummary`
- `readOrigin`
- `readOriginKind`
- `resolveOrigin`
- `CONFIRMATION_CAVEAT`
- `acPath`
- `assertAcIntact`

### Key files

- `src/flow/service.ts` - imported by 95, imports 23
- `src/flow/types.ts` - imported by 84, imports 6
- `src/flow/store.ts` - imported by 35, imports 2
- `src/flow/review-gate.ts` - imported by 24, imports 7
- `src/flow/review-fixtures.ts` - imported by 15, imports 2
- `src/flow/ac-kinds.ts` - imported by 14, imports 0

### Depends on

- `src/lib` - 9 import(s)
- `src/review` - 7 import(s)
- `src/memory` - 6 import(s)
- `src/security` - 1 import(s)
- `src/contracts` - 1 import(s)

### Depended on by

- `src/commands` - 23 import(s)
- `src/review` - 17 import(s)
- `src/tui` - 14 import(s)
- `src/governance` - 9 import(s)
- `src/product` - 7 import(s)
- `src/decisions` - 2 import(s)

### Dependency basis

- Production imports only: 127 import(s) from test file(s) (e.g. `src/bus/flow-isolation.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 88
- Cross-module imports: 24
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived — regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/memory](src-memory.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/review](src-review.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- **1.0.1** — Reference refreshed from the code graph (5886c474)
- **1.0.0** — Prose sections enriched by gdwiki enrich workflow (2026-07-10); Status: accepted
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z; draft for gdwiki enrich workflow
