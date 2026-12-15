# Module src/intake

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/intake` turns new GitHub and board events into decision cards that a person acts on from Telegram, the TUI or the CLI. A poll only reads and proposes; every write to a flow happens on a human's press. Groups 37 file(s), depends on `src/scheduler`, `src/remote` and `src/trigger`, and exposes 20 public symbol(s).

## Overview

`src/intake` owns the work-intake loop. A poll reads issues, reviews, CI runs, comments and the product board through read-only `gh` calls, turns each new event into a card, and delivers those cards in batches. It also owns what a person does with a card: a button press either records a decision or runs an action (`take` and `review-flow` create a flow, `ci-triage` runs a triage). The poll itself never writes to GitHub or to a flow.

## How it works

The contract lives in `types.ts`: the event kinds, the closed set of actions per kind (`INTAKE_ACTIONS_BY_KIND`, line 25), the card and ledger shapes, and two injectable seams. `IntakeCardSink` (line 267) is the interface the poll uses to send and edit cards, and `IntakeAssessor` (line 292) is the model call that writes an assessment. The Telegram implementation of the sink is in `card.ts`.

State is split across three files under the intake data directory, all owned by `store.ts`. `cards.json` is the only place card texts live. `ledger.jsonl` is append-only, one line per state change, and carries no texts. `state.json` records what the poll has seen, the baselined sources, delivery state and pending Telegram edits. A card is visible only through its ledger line, so `registerIntakeCard` (`store.ts:167`) appends the ledger line first, and a later call completes a card that is missing one half. A card id comes from `cardIdFor(eventKey, stamp)`, so one event cannot produce two cards.

`poll.ts` drives the flow. `runIntakePoll` (line 140) runs `pollLocked` under the `intake-poll` dispatch lock, and reads GitHub through `collectIntakeEvents` (`events.ts`, line 204). The first read of a source only baselines it. Later, only events not yet seen are assessed within `budgetUsd` and registered as cards. `flushIntakeCards` (line 489) then sends what `cardsPerHour` allows through `IntakeCardSink.sendCard`, and folds the excess into one overflow card. `runIntakeTick` (line 674) is the per-tick entry point. It returns the poll result when a poll ran, and the flush result.

`actions.ts` is the single door for decisions, whatever surface makes them. `decideIntakeCard` (`actions.ts:121`) reads the card from the registry rather than trusting the press, and checks the action against the card's kind. It moves the card out of `sent` through one check-and-append (`appendIntakeIfState`, `store.ts:299`), so two presses cannot both run the action. Take, review and triage claim the card as `taking` and keep the claim alive with a heartbeat (`heartbeatMs`). On restart, `recoverIntakeTaking` (`actions.ts:271`) reclaims claims by their age.

## Key concepts

- **Event** (`IntakeEvent`): one thing that happened on GitHub or the board, keyed stably across polls (for example `issue:<repo>#<n>`). Its body is untrusted text used only for the assessor and is never stored.
- **Card** (`IntakeCardContent`, `IntakeCardView`): what a card says, kept in the registry, joined at read time with the ledger's latest state. Its kinds are the event kinds plus `overflow`, the card that folds the excess of a flush.
- **Card state**: the lifecycle of a card. The main path, from the comment at `actions.ts:6`, is `sent -> taking -> taken | failed`; a `ci-triage` settles as `decided`.
- **Ledger record and folded card** (`IntakeLedgerRecord`, `IntakeLedgerCard`): an appended line per change. A record that puts a card back in `queued` or `sent` resets its decision fields, so `timeToAnswerMs` is measured from the send the human saw.
- **Baseline**: the first successful read of a source marks its items seen and makes no card, so a new install does not flood the topic.
- **Config** (`IntakeConfig`, `config.ts`): among other settings, `cardsPerHour`, `budgetUsd` and `allowTakeInWork`. A take on an issue is allowed on a personal account, or on a work account only when `allowTakeInWork` is set (`poll.ts:115`).
- **Status** (`IntakeStatus`): the one object every surface renders.

Event, card and state are kept apart on purpose: the registry holds text, the ledger holds history without text, and the state holds what the poll has already seen.

## Main flows

1. **Poll to card.** `runIntakeTick` (`poll.ts:674`) calls `runIntakePoll` (`poll.ts:140`), which runs `pollLocked` under the `intake-poll` dispatch lock. That reads GitHub through `collectIntakeEvents`, compares the answers with `state.seen`, and assesses each new event with `IntakeAssessor` while `budgetUsd` lasts. `cardContent` (`poll.ts:114`) builds the card and `registerIntakeCard` writes it. `flushIntakeCards` (`poll.ts:489`) then sends each card through `IntakeCardSink.sendCard` and records it as `sent` in the ledger.

2. **Press take on an issue.** A press reaches the handler from `createIntakePressHandler` (`press.ts:79`), which calls `decideIntakeCard` (`actions.ts:121`). `decide` (`actions.ts:130`) reads the card view and checks the action against `INTAKE_ACTIONS_BY_KIND`. `workRefusal` (`actions.ts:82`) applies the `allowTakeInWork` rule. The card is claimed as `taking` with `appendIntakeIfState`, and a heartbeat keeps the claim alive. `runFlow` (`actions.ts:204`) adopts or creates the flow for the card and settles the card as `taken` with its flow id. `fail` (`actions.ts:198`) records `failed` and does not catch; its callers do.

3. **Later and the TUI.** A "later" press records `decided` with a `remindAt` from `remindAtFor` (`actions.ts:111`). A later flush brings the card back once as `queued` with a `reminder` reason (`poll.ts:524`). A decision made in the TUI or CLI is queued as a pending edit through `queueIntakeCardEdit` (`store.ts:336`), and the next flush applies it to the sent card with `IntakeCardSink.editCard`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `INTAKE_SEEN_CAP`
- `INTAKE_PENDING_EDIT_MAX_ATTEMPTS`
- `INTAKE_PENDING_EDIT_TTL_MS`
- `intakeLedgerPath`
- `intakeCardsPath`
- `intakeStatePath`
- `ensureIntakeDataIgnored`
- `cardIdFor`
- `overflowCardId`
- `emptyIntakeState`
- `readIntakeState`
- `markIntakeSeen`
- `updateIntakeState`
- `readIntakeCards`
- `registerIntakeCard`
- `updateIntakeCard`
- `readIntakeLedger`
- `foldIntakeLedger`
- `readIntakeLedgerCards`
- `readIntakeCardViews`

### Key files

- `src/intake/store.ts` - imported by 29, imports 3
- `src/intake/intake.test-helpers.ts` - imported by 24, imports 5
- `src/intake/poll.ts` - imported by 16, imports 13
- `src/intake/intake-actions.test-helpers.ts` - imported by 13, imports 10
- `src/intake/actions.ts` - imported by 16, imports 6
- `src/intake/types.ts` - imported by 21, imports 1

### Depends on

- `src/scheduler` - 12 import(s)
- `src/remote` - 11 import(s)
- `src/trigger` - 5 import(s)
- `src/commands` - 4 import(s)
- `src/lib` - 3 import(s)
- `src/security` - 2 import(s)

### Depended on by

- `src/commands` - 13 import(s)
- `src/tui` - 5 import(s)

### Dependency basis

- Production imports only: 14 import(s) from test file(s) (e.g. `src/commands/agent-granted-json.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 37
- Cross-module imports: 38

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/scheduler](src-scheduler.md)
- [Module src/remote](src-remote.md)
- [Module src/trigger](src-trigger.md)
- [Module src/commands](src-commands.md)
- [Module src/lib](src-lib.md)
- [Module src/security](src-security.md)
- [Module src/tui](src-tui.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
