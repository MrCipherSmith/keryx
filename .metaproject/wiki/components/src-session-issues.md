# Module src/session/issues

Version: 0.1.1
Type: component
Status: draft

## Summary

`src/session/issues` groups 7 file(s). Depends on `src/session`, `src/lib`, `src/integrations/issue-context`. Exposes 19 public symbol(s).

## Overview

`src/session/issues` binds one GitHub issue to one keryx session and prepares a Flow from it. It owns the private record that ties a viewer, a checkout and an issue to a session UUID, the first preparation turn sent to that session, and the queue of questions the session raises for the operator. The Shell and the ACP receiver both call into it (`runtime.ts` is their shared entry point), so the binding rules are not repeated per client.

## How it works

The module has three layers and two small entry files.

- `issue-session.ts` is storage and binding. `withIssueBinding` takes a lock on `issueBindingFile` (a digest of the viewer, checkout and issue, stored under `issue-sessions/`). On first use it creates the record with a new `launchId` and a reserved `sessionId`, creates the session, and writes `issue-link.json` into the session directory. It also writes the issue as the session subject. Later calls check the record's version, issue key, viewer key and `cloneId`, refuse an archived session, and throw on any mismatch.
- `issue-turn.ts` owns the first turn and its state. `issuePreparationPrompt` builds the prompt that asks the session to prepare an existing Flow in prepare-only mode. `acceptIssueTurn` creates the launch's exclusive receipt `issue-preparation-turn-<launchId>.json` before the turn starts, so an existing receipt for the same launch blocks a second send. `startIssueSessionActivity` writes `issue-activity.json`, bound to the session lease holder, and `issueTurnWorking` reads it back. Questions live in `issue-questions.json`.
- `issues-launch.ts` is the UI-facing entry. `issueWorkspace` takes an action (`workspace`, `open-session` or `prepare-flow`), re-reads the issue through the `read` port with the named login, selects a checkout and lists linked Flows. `open-session` and `prepare-flow` run inside `withIssueBinding`; `prepare-flow` attaches the Flow and stores the preparation prompt. `hydrate` derives the launch stage from the record, the receipt, the activity mark and the Flow package. `issueWorkspaceStages` summarises the stage of each issue across checkouts.
- `issue-origin.ts` (`readIssueOrigin`) returns the issue for a session or a Flow. For a session it compares the viewer with the binding first. For a Flow it reads the source issue through the named account.
- `runtime.ts` re-exports the functions the Shell and ACP receiver use. `issue-shell.ts` holds the Shell-side helpers (`acceptShellIssuePreparation`, `issueShellAsk`, `issueShellSource`).

## Key concepts

- **Issue binding (`BoundIssue`)**: the private record for one viewer, checkout and issue. It holds `launch` (`IssueLaunch`), the issue `body` as untrusted external context, `updatedAt`, and the optional `preparationPrompt`, `flowSourceUrl` and `relaunched` (set once the discussion moved on from a closed Flow).
- **Launch stage**: the progress field `launch.stage`. Values set in this module include `registered` and `session_bound` (set by `withIssueBinding`), `flow_bound`, `preparing`, `prepared`, `awaiting_answer`, `resume_required` and `launch_outcome_unknown` (set by `hydrate`).
- **Turn receipt**: `issue-preparation-turn-<launchId>.json`, one per launch, holding `launchId`, `turnId` and `prompt`. The single `issue-preparation-turn.json` of earlier versions is still read for a session's first launch. `settleIssueTurn` sets `settled` on the receipt of the launch whose turn is running. A receipt that does not match the launch or prompt, or cannot be read, is an unknown outcome: `acceptIssueTurn` throws `launch_outcome_unknown` and nothing is retried.
- **Activity mark**: `issue-activity.json`, with `launchId`, a per-start `generation`, `leaseKey` (a digest of the lease holder token) and `running`. `issueTurnWorking` counts it only while the lease is `mine` or `live`.
- **Issue question**: an `IssueQuestion` with `id`, an `AskUserRequest`, the `launchId` that asked, and an optional `AskUserAnswer` and `awaitingDelivery` flag. The id is a digest of the launch id, `updatedAt`, the question text, options, action and flags. A reusable question (not `irreversible`, not `untrustedContent`) has its answer kept in `issue-answer-<id>.json`.
- **Session subject**: the issue stored as a public subject in the session flags. It is a display hint only; the binding record is the authority. No subject is stored for a URL that is not a github.com issue page.

## Main flows

1. **First bind.** `issueWorkspace` checks the viewer and the checkout (`selectIssueCheckout`, `projectIsAuthorized`). For `open-session` or `prepare-flow` it calls `withIssueBinding`: the lock is taken, a record is created with `launchId` and `sessionId`, `createSession` runs with that reserved id, `issue-link.json` is written, and the stage moves to `session_bound`. The `workspace` action only reads and hydrates an existing record.
2. **Prepare a Flow.** Inside the same binding, `prepare-flow` checks the base branch and the checkout, then uses the linked Flow, the issue's only Flow that is not closed, or `ports.init` to create one. Closed Flows stay listed but are never bound. When the bound Flow is closed, the discussion continues as a new launch with a new `launchId`, so the old turn, questions and answers stay behind; this is refused with `session_leased` while a turn of the session is running. It sets `bound.launch.flow`, `flowSourceUrl` and `preparationPrompt` (from `issuePreparationPrompt`), moves the stage to `flow_bound`, sets the session's `flow` flag, and saves. After taking the session lease, the receiver calls `acceptIssueTurn`, which checks the launch id and prompt and creates the receipt.
3. **Answer a question.** `rememberIssueQuestion` queues the question under its digest. If a reusable answer already exists in `issue-answer-<id>.json`, that answer is returned. `answerIssueQuestion` ignores a cancelled answer, stores the answer in `issue-questions.json`, writes the reusable answer file, and sets `awaitingDelivery` when delivery is pending; it refuses to deliver an answer to a question of a replaced launch. After a restart, `issueQuestionsToRestore` returns the unanswered and undelivered questions of the current launch, and `finishIssueQuestionRecovery` drops those whose answers were delivered.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `BoundIssue` (interface)
- `issueBindingFile` (function)
- `privateJson` (function)
- `saveBinding` (function)
- `issueContextForSession` (function)
- `withIssueBinding` (function)
- `IssueQuestion` (interface)
- `issuePreparationPrompt` (function)
- `issueTurnReceipt` (function)
- `acceptIssueTurn` (function)
- `issueTurnWorking` (function)
- `issuePreparationIncomplete` (function)
- `startIssueSessionActivity` (function)
- `settleIssueTurn` (function)
- `issueQuestion` (function)
- `issueQuestionsToRestore` (function)
- `finishIssueQuestionRecovery` (function)
- `rememberIssueQuestion` (function)
- `answerIssueQuestion` (function)

### Key files

- `src/session/issues/issue-session.ts` - imported by 8, imports 5
- `src/session/issues/issue-turn.ts` - imported by 4, imports 8
- `src/session/issues/issues-launch.ts` - imported by 3, imports 9
- `src/session/issues/issue-origin.ts` - imported by 2, imports 6
- `src/session/issues/runtime.ts` - imported by 4, imports 3
- `src/session/issues/issue-shell.ts` - imported by 1, imports 5

### Depends on

- `src/session` - 9 import(s)
- `src/lib` - 8 import(s)
- `src/integrations/issue-context` - 4 import(s)
- `src/flow` - 3 import(s)
- `src/integrations/issues` - 3 import(s)

### Depended on by

- `src/commands` - 5 import(s)
- `src/acp` - 1 import(s)
- `src/tui` - 1 import(s)

### Dependency basis

- Production imports only: 9 import(s) from test file(s) (e.g. `src/integrations/issues-board.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 27

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/session](src-session.md)
- [Module src/lib](src-lib.md)
- [Module src/flow](src-flow.md)
- [Module src/commands](src-commands.md)
- [Module src/acp](src-acp.md)
- [Module src/tui](src-tui.md)
- `src/integrations/issue-context` (no wiki page)
- `src/integrations/issues` (no wiki page)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
