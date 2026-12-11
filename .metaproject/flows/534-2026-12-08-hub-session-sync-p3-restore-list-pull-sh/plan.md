# Implementation Plan

Status: fixed before freeze. Requirement: `docs/requirements/hub-session-sync/specification.md` sections 5.4, 5.5, 6, 7.

## Approach

Restore is a client feature built on the P1 routes and the P2 engine. The logic lives in modules under `src/session/sync/` that take their Hub transport, binding resolver, environment, clock and confirmation callback as arguments, so every acceptance criterion is proven against the real in-process Hub without a shell. The command, the two shells, the agent server and the desktop application call those modules; the edits to `src/commands/shell.ts`, `src/tui/tui-shell.ts`, `src/commands/agent.ts` and `src/acp/server.ts` are calls only.

Considered and not taken:
- Writing the origin note into the restored context at pull time. Not taken: AC-8 requires the restored context to equal the synced context, and the comparison with the current git state belongs to the turn, not to the pull.
- Converting tool rounds to text at pull time. Not taken: the provider is not known at pull time and specification 5.5 requires the stored lines to stay structured.
- Converting in the provider adapter whenever replay data is absent. Not taken: a model on the same host that does not reason produces no replay data, so every tool round of such a session, the current one included, would become text.
- A new slash command for the readline shell. Not taken: a new command name needs a help group, a coverage variant set and an agent-server runner; the existing `/sessions` name is made to work in the readline shell instead.

## Design

### Modules

| Module | Holds |
|---|---|
| `src/session/sync/hub-client.ts` | new methods `listSessions(query)`, `setVisibility(id, visibility)`, `deleteSession(id)` on `HubSyncClient` |
| `src/session/sync/hub-library.ts` | `listHubSessions` (pages to the end, bounded page count), `shareHubSession`, `forgetHubSession`, resolution of a local session id or prefix to its Hub session id through the sync state, mapping of Hub and transport errors to reasons a person can act on |
| `src/session/sync/restore-lines.ts` | uploaded line → `NormalizedMessage`, by allowlist; marks each line `restored: true`; keeps `outputWithheld` |
| `src/session/sync/restore.ts` | `restoreHubSession`: binding checks, download with consistency and digest checks, git comparison, confirmation, session creation, summary record |
| `src/session/sync/restore-note.ts` | the pending origin note: build, take once, clear |
| `src/session/restored-history.ts` | `simplifyRestoredToolRounds(messages, { requiresToolReplay })`: plain-text records for restored tool rounds |
| `src/session/sync/hub-picker.ts` | rows of the "From Hub" group, the reason line, choose → restore, used by both shells |
| `src/commands/sessions-hub.ts` | `list --hub`, `pull`, `share`, `forget` |
| `src/acp/hub-sessions.ts` | the two agent-server requests |
| `apps/desktop/src/session/hubSessions.ts`, `HubSessionsGroup.tsx` | desktop wire copy, state and group |

### Store changes (the only ones)

- `SessionSummary.restoredFrom?: { hubUrl, hubSessionId, generation, seq, originMachineLabel, originProjectPath, git: { remote, branch, head, dirty }, restoredAt, withheldOutputs, repositoryMismatch?: { recorded, current, confirmedAt }, notePending?: true }`, added to the type and to the `readSummaryFile` allowlist, validated field by field.
- Two line flags on `NormalizedMessage` and `TranscriptLine`, written and read by the store: `restored?: true` (the line came from a restore) and `outputWithheld?: true` (its spilled output stayed on the origin machine). The upload serializer sends `outputWithheld` when the line has a `spillPath` or already carries the flag, and never sends `restored`.
- A way for a restore to write the summary record: a `restoredFrom` option on `createSession`, and a small exported function that clears `notePending`.

### Restore sequence (`restoreHubSession`)

1. Resolve the binding of the checkout the command runs in (source) and of the target checkout (`--into`, else the same). Refuse `not-connected` when either is absent, `binding-unreadable` when it cannot be read, `different-project` when Hub address or project differ. Nothing is requested before these pass.
2. `getSession`. Refuse `upload-in-progress` when `uploadComplete` is false.
3. Read the context, then the archive pages from `seq` 0 until `hasMore` is false; every page and the context must state the generation of step 2.
4. `getSession` again; refuse `changed-during-download` when generation, `nextSeq`, `prefixDigest` or `contextDigest` differ from step 2.
5. Recompute the archive prefix digest and the context digest over the downloaded lines (`src/session/sync/canonical.ts`); refuse `digest-mismatch` when either differs from the Hub's.
6. Convert the lines; a line that is not a valid uploaded line refuses the restore (`invalid-line`), it is not skipped.
7. Compare the recorded repository with the target's (`collectCheckoutGitState`). A mismatch calls the confirmation callback with both; without a confirmation the restore ends `repository-mismatch-declined`.
8. Only now `createSession` in the target checkout (new identifier, Hub title, provider and model) and `persistHistory` with the context and the archive. If the write fails the session directory is removed.
9. Return the new session, the comparison and the counts.

A context read answered `context-not-found` (a session with no context upload yet) restores an empty context with the archive, as the store does for a session whose context is its archive: the context is taken to be the archive lines. This case is covered by a test.

### Origin note

The summary keeps `notePending`. `takeRestoreOriginNote({ sessionDir, cwd, requiresToolReplay, collectGitState })` returns the note text once and clears the flag before returning, so a crash between the two loses the note and never repeats it. The three turn entry points add it to the history as one harness line (`role: "user"`, `provenance: "harness"`, `injected: true`) before the person's message. It is a `user` line because one adapter drops `system` lines.

### Reasoning without replay (AC-9)

- `ProviderDescription` gains `requiresToolReplay?: true`. The compatible engine sets it when its grant has `reasoning.replay === "deepseek"`. No other adapter sets it.
- At the three request build sites of `src/commands/agent.ts` the history passes through `simplifyRestoredToolRounds` when the provider's description has the flag. It replaces each assistant line that has `restored: true` and tool calls, together with its tool-result lines, by one assistant text line listing each call (name, argument digest) and its result text; lines without `restored` are untouched. The history array itself, and therefore the stored context and archive, is not changed.
- `src/harness/provider/restore-replay-cases.ts` holds the table of cases per adapter; the test drives every adapter.

Cases, as read from the adapters (to be fixed by the test):

| Adapter | Case of 5.5 |
|---|---|
| anthropic, openai, openai-codex, gemini, compatible engine with replay `minimax` | tolerates missing replay data |
| ollama, compatible engine without a replay setting | needs no replay data |
| compatible engine with replay `deepseek` | rejects a tool-bearing history without replay data → conversion |

### Sharing and forgetting

`<id>` of `share` and `forget` is a local session id or unique prefix of the current checkout; it resolves through the session's sync state. When no local session matches, the argument is used as a Hub session id. `forget` asks for confirmation on a terminal and needs `--yes` otherwise; after the Hub confirms the deletion it writes the `session-deleted` stop into the local sync state and removes the outbox entry.

### Pickers

- Full-screen shell: `/resume` and `/sessions` fetch the Hub rows before the modal opens, with a bounded wait, and show them after the local rows under a "From Hub" heading row; a failure is one reason row. Choosing a Hub row restores (asking through the existing choice prompt on a repository mismatch) and then opens the new session through `resumeSessionInteractive`.
- Readline shell: `/sessions` becomes available there and prints the "From Hub" group as a numbered list; the person types a number; the shell restores and switches through `performSessionSwitch`.
- A Hub session whose origin is this installation and whose local session exists is shown as that local session, not as a Hub row.
- Desktop: the sidebar shows a "From Hub" group below the local groups when the server advertises the two requests.

### Agent server

Two requests in the extension table, shell profile only: `_keryx/hub_sessions` `{ cwd }` → `{ sessions: [...] }` or `{ unavailable: { reason, message } }`; `_keryx/hub_session_pull` `{ cwd, hubSessionId, confirmRepositoryMismatch? }` → `{ sessionId }`, `{ confirm: { recorded, current } }` or `{ refused: { reason, message } }`. `src/acp/hub-sessions.ts` imports `src/session/sync` only.

### `keryx hub status`

The JSON document gains one key, `syncedHistory`, holding the sentence; `url`, `projectId` and `checkoutId` are unchanged, stdout stays one JSON document, stderr stays empty, and `connector.status()` is not changed, so the statement cannot depend on the mode. The unconnected output is unchanged.

## Decisions taken where the specification was silent

1. A restore into a checkout that is not connected to a Hub is refused, like one connected to another project. Reverse: allow it.
2. The recorded repository "differs" when the Hub record has a remote and the target checkout's normalized remote is another one or is absent. When the Hub record has no remote there is nothing to compare, no confirmation is asked, and the note says the recorded repository is unknown.
3. A session whose upload is still in progress is not restored.
4. The spilled-output marker of specification 5.4.3 is a line flag (`outputWithheld`) and a count in the origin note, not text added to the line; the line text is unchanged so the restored session's digests equal the Hub's.
5. `share` and `forget` take a local session id first and a Hub session id second.
6. `forget` needs a confirmation (`--yes` outside a terminal).
7. `keryx hub status` carries the statement as a JSON key, not as a second output line.
8. The readline shell gets the picker under the existing `/sessions` name; the startup picker of `keryx shell -r` is not changed.
9. The created and updated times of a restored session are the restore time; the Hub's times are in the Hub record only.
10. The provider case table lists what each adapter sends. It is fixed against a deterministic endpoint; no real provider endpoint is called.

## State × event matrix

Surface: the "From Hub" group (full-screen shell modal, readline list, desktop sidebar group).

| state \ event | picker opened | row chosen | picker closed / session switched | retry (picker opened again) |
|---|---|---|---|---|
| not connected, token missing | local rows usable; one line with the reason | — | no state kept | re-evaluated |
| loading | local rows usable; bounded wait, then the list or the reason line | — | a late answer is dropped, nothing is written | a new request |
| loaded, empty | local rows usable; "no sessions on the Hub" line | — | no state kept | a new request |
| loaded | Hub rows after the local rows; own sessions that are local are shown as local | restore, then the shell continues in the new session | no state kept | a new request |
| list failed | local rows usable; one line with the reason | — | no state kept | a new request |
| restore: repository mismatch | — | confirmation question naming both repositories; declined → nothing created, current session stays | — | — |
| restore failed | — | the reason is shown; nothing created; current session stays | — | choosing again tries again |

Cells with a visible result are covered by AC9 and AC10; the restore cells also by AC4 and AC8.

## Steps

1. T5 Hub client methods and `hub-library.ts`.
2. T6 store fields, `restore-lines.ts`, `restore.ts`, integration test.
3. T7 uploader sends `restoredFrom`; serializer keeps `outputWithheld`.
4. T8 replay cases and the conversion.
5. T9 the command module, help and CLI reference.
6. T10 origin note and the turn entry points.
7. T11 shell pickers.
8. T12 agent-server requests and the desktop group.
9. T13 `keryx hub status`, plan, specification, guide.
10. T14 verification: typecheck, lint, docs check, guards, native coverage, related tests.
11. T4 review rounds and the pull request.

T7, T8 and T9 follow T6 and touch disjoint files. T10 follows T8 (both edit `src/commands/agent.ts`). T11 and T12 follow T10 and touch disjoint files. T13 is independent.

## Risks

- The god-file call sites cannot be proven by a behaviour test without driving a whole shell; they are kept to calls and named as not covered where that is the case.
- The case table rests on reading the adapters and on a deterministic endpoint. A real endpoint may behave differently, notably one adapter with reasoning enabled in the middle of a tool loop and one adapter's newest model family; this is stated as not verified.
- Two sibling phases edit `src/remote`, the Hub and `apps/hub-web` at the same time; this phase stays out of them. `src/acp/server.ts` and `src/acp/profile.ts` may be touched by P6b: the edits here are additive.
