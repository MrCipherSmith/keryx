# Module apps/desktop/src/session

Version: 0.1.0
Type: component
Status: draft

## Summary

`apps/desktop/src/session` groups 136 file(s). Depends on `apps/desktop/src/components`, `apps/desktop/src/acp`, `apps/desktop/src/lib`. Exposes 20 public symbol(s).

## Overview

The conversation view of one keryx connection in the desktop app: the transcript, composer, activity and side panels, and the state behind them. It owns how keryx's session updates become each session's transcript items, how prompts, queued messages, Run results and dialogs are sent to keryx and answered, and how subagents and managed children are tracked per session. The project window that mounts it is in `../App.tsx`, and the surrounding chrome is in `../shell`.

## How it works

The hook layer is `useAcpSession.ts`. It holds the `AcpClient` for the connection, a `SessionRegistry` (`sessionRegistry.ts`) that records which sessions keryx holds, and a `DialogQueue` (`dialogQueue.ts`) for permission and question requests. It is the only file here that sends `session/new`, `session/load`, `session/prompt` and `session/cancel`, and it batches incoming `session/update` notifications before dispatching them.

The state layer is `reducer.ts`: a `reducer` over the `Action` union. Its `WindowState` keeps one `ConvState` per held session in `convs`, sessions still loading in `loading`, and the shown session id. Helpers in the same file (`pendingQueueSend`, `sessionMarks`, `shownView`) derive what the views need. Plain modules hold the rest: `activity.ts` for subagent lists, `terminalRuns.ts` for Run buttons, `pendingTurn.ts` for turns in flight, and `children.ts` for managed child helpers.

The view layer is `SessionView.tsx`. It receives the hook's result as the `s` prop and calls its actions, such as `s.sendPrompt`, `s.runCommand` and `s.notify`. It composes `Composer.tsx`, `Transcript.tsx`, `ActivityPanel.tsx`, `QueuePanel.tsx`, `SessionSidebar.tsx` and `SessionInfoPanel.tsx`. `Approvals.tsx` supplies `PermissionCard` and `AskUserCard`, docked above the composer (`../assistant/AssistantChat.tsx` uses both too), and `AskUserDialog`, which `../App.tsx` opens only for a question marked irreversible.

## Key concepts

- **Held and shown sessions.** A held session is one keryx keeps alive for this window (`SessionRegistry.held`): its turn, tasks and dialogs continue while another session is on screen. `shownId` is the one on screen. A session keryx releases after its idle cap stays visible read-only until it is loaded again (the `released` action, `handleReleased`).
- **ConvState.** One session's conversation in the reducer: its `items`, whether it is `held`, `busy` while a turn runs, its `queue`, `replaying` during a load, and its `subagents`.
- **Item.** One row of the transcript, a union in `reducer.ts`: `user`, `agent`, `thought`, `tool`, `notice`, `block`, `delegate`, `command` and `terminalRun`. A turn is one `session/prompt`. `turnOpenerId` returns the user item that opens the last turn, and that id keys the turn's token usage (`TurnUsage`).
- **Queued prompt.** A message typed while a turn runs. It waits in `ConvState.queue` and is sent in order when the turn ends. `pendingQueueSend` (`reducer.ts`) returns the front one only when the session is idle, not replaying and not held for a caller.
- **Run and TerminalRunItem.** A Run button on a command in the transcript opens that command in a terminal tab. When it ends, or on "Send output now", its output goes to the agent in one `session/prompt` carrying `_meta.keryx.terminalResults`, at most `RESULTS_PER_PROMPT` (8) per prompt. A run card is kept across a reload only while its run is live (`keepLiveRuns`).
- **Dialogs.** `PendingPermission` and `PendingAsk` wait in a `DialogQueue` (`dialogQueue.ts`), per session. `WaitingFor` (also in `dialogQueue.ts`) is the per-session waiting mark that `sessionMarks` passes to the views. A turn ending cancels the dialogs that turn asked, except a managed child's permission request; a session release cancels all of the session's dialogs.
- **Subagent and managed child.** A `Subagent` is a row in the Activity panel, updated by `_keryx/subagent` events through `applySubagentEvent`. A managed child is a subagent with a brief, an envelope and a tier (`children.ts`); `isMessageableChild` says whether it can take a message.

## Main flows

1. An update from keryx. `client.onNotification` in `useAcpSession.ts` passes each `session/update` to `handleUpdate`, which wraps it as a `RoutedUpdate` and asks `SessionRegistry.route` what to do with it. On `apply`, `acceptUpdate` runs, then `enqueueUpdate` queues it. `flushUpdates` dispatches the queue as one `updates` action, once per animation frame or after 250 ms. In `reducer.ts`, the `updates` case calls `routeUpdates`, which applies each session's updates to its `ConvState` in `loading` or `convs`. `SessionView` redraws from the new `s.state`.
2. A prompt. Every prompt turn, however it started, goes through `runTurn` in `useAcpSession.ts`. `runTurn` records the attempt with `rememberPendingTurn` (`pendingTurn.ts`), dispatches `busy`, takes the turn slot in `SessionRegistry.turns`, and sends `session/prompt`. When the request resolves it clears the pending mark and posts notices for stop reasons such as `max_tokens` or `refusal`. A message sent while a turn runs is kept in `ConvState.queue`, and `pendingQueueSend` picks the next one once the turn ends.
3. Switching to a session. `SessionRegistry` gives a `SwitchPlan` for the target: `show` when the window holds it, `pending` when its `session/load` is already in flight, `load` otherwise. For `load`, the hook sends `session/load`. The `loadStart` action puts the session in `loading`, where its replay lands off screen, and `loadDone` moves it to `convs`. Showing a held session only changes `shownId`; nothing is cancelled or released.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `MessageSource`
- `Item`
- `TerminalRunState`
- `TerminalRunItem` (interface)
- `RunNoteKind`
- `TerminalRunView`
- `isUndeliveredRun` (function)
- `FINAL_RUN_STATES`
- `runCanChange` (function)
- `DelegateResultItem` (interface)
- `CommandItem` (interface)
- `QueuedPrompt` (interface)
- `QueueEdit`
- `Banner` (interface)
- `TokenPair` (interface)
- `TurnUsage` (interface)
- `turnOpenerId` (function)
- `Usage` (interface)
- `Phase`
- `ConvState` (interface)

### Key files

- `apps/desktop/src/session/reducer.ts` - imported by 55, imports 12
- `apps/desktop/src/session/SessionView.tsx` - imported by 3, imports 49
- `apps/desktop/src/session/useAcpSession.ts` - imported by 11, imports 33
- `apps/desktop/src/session/Transcript.tsx` - imported by 9, imports 19
- `apps/desktop/src/session/Composer.tsx` - imported by 9, imports 15
- `apps/desktop/src/session/ActivityPanel.tsx` - imported by 4, imports 18

### Depends on

- `apps/desktop/src/components` - 95 import(s)
- `apps/desktop/src/acp` - 48 import(s)
- `apps/desktop/src/lib` - 21 import(s)
- `apps/desktop/src/platform` - 18 import(s)
- `apps/desktop/src/panels` - 13 import(s)
- `src/acp` - 4 import(s)

### Depended on by

- `apps/desktop/src/test` - 14 import(s)
- `apps/desktop/src` - 7 import(s)
- `apps/desktop/src/review` - 4 import(s)
- `apps/desktop/src/components` - 2 import(s)
- `apps/desktop/src/shell` - 2 import(s)
- `apps/desktop/src/github` - 1 import(s)

### Dependency basis

- Production imports only: 87 import(s) from test file(s) (e.g. `apps/desktop/src/panels/ChangesPanel.dom.test.tsx`) excluded from the two sections above in both directions.

### Graph signals

- Files: 136
- Cross-module imports: 209

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module apps/desktop/src/components](apps-desktop-src-components.md)
- [Module apps/desktop/src/acp](apps-desktop-src-acp.md)
- [Module apps/desktop/src/lib](apps-desktop-src-lib.md)
- [Module apps/desktop/src/platform](apps-desktop-src-platform.md)
- [Module apps/desktop/src/panels](apps-desktop-src-panels.md)
- [Module src/acp](src-acp.md)
- [Module apps/desktop/src/test](apps-desktop-src-test.md)
- [Module apps/desktop/src](apps-desktop-src.md)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
