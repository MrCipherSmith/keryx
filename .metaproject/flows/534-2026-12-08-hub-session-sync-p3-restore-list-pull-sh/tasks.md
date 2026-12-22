# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title | Criteria |
|----|------|-------|----------|
| T1 | context | Collect remaining context | — |
| T2 | implement | (scaffold row; superseded by T5–T13) | — |
| T3 | test | (scaffold row; each implement task writes its failing tests first) | — |
| T4 | review | Review rounds and pull request against docs/hub-session-sync | all |
| T5 | implement | Hub client list, visibility and delete methods; hub-library module (list, share, forget, id resolution, reasons) | AC5, AC7 (module level) |
| T6 | implement | Restore core: store fields, line conversion, download with checks, binding and repository checks, session creation, integration test | AC1, AC4, AC8 |
| T7 | implement | Uploader sends restoredFrom; serializer keeps outputWithheld | AC6 |
| T8 | implement | Replay cases per provider adapter and plain-text conversion of restored tool rounds | AC2 |
| T9 | implement | keryx sessions list --hub, pull, share, forget; help and CLI reference | AC4, AC5, AC7 |
| T10 | implement | Origin note: pending record, first-turn note in the shells and the agent server | AC3 |
| T11 | implement | From Hub group in the readline and the full-screen session picker | AC9 |
| T12 | implement | Agent-server requests for stored sessions and the desktop From Hub group | AC10 |
| T13 | docs | keryx hub status statement; plan, specification and guide for P3 | AC11, AC13 |
| T14 | verify | Typecheck, lint, docs check, guards, native coverage inventory, related tests | AC12 |

## Task notes

Every implement task writes the failing tests for its criteria first and reports the red run before the implementation. No test is named as proof of a criterion it does not exercise. Design for every task: `plan.md`.

**T5.** `HubSyncClient.listSessions`, `setVisibility`, `deleteSession` (`src/session/sync/hub-client.ts`, tests in `hub-client.test.ts` against the real in-process Hub). `src/session/sync/hub-library.ts` with `listHubSessions`, `shareHubSession`, `forgetHubSession`, the resolution of a local id or prefix to a Hub session id, and one mapping of Hub and transport errors to reasons; tests in `hub-library.test.ts` with two people on the real Hub.

**T6.** Store: `SessionSummary.restoredFrom`, line flags `restored` and `outputWithheld`. `src/session/sync/restore-lines.ts`, `src/session/sync/restore.ts`. Tests: `restore.test.ts` (refusals, confirmation, failure scenarios, no leftovers) and `restore-integration.test.ts` (two installations, real Hub, digests, byte-equality of the Hub copy and of the original session).

**T7.** `metaOf` sends `restoredFrom { hubSessionId, generation, seq }` from the summary; `UploadSummary` carries it; the serializer sends `outputWithheld` for a line that carries the flag. Tests in `upload-plan.test.ts`, `upload-serializer.test.ts` and the AC-30 case in `restore-integration.test.ts`.

**T8.** `ProviderDescription.requiresToolReplay`, set by the compatible engine for replay `deepseek`. `src/session/restored-history.ts`. `src/harness/provider/restore-replay-cases.ts` and its test over every adapter. Calls at the three request build sites of `src/commands/agent.ts`.

**T9.** `src/commands/sessions-hub.ts`, the branches in `src/commands/sessions.ts`, `printHelp`, `docs/docs/cli-reference.md` section `sessions`. Tests `src/commands/sessions-hub.test.ts` against the real Hub with two people.

**T10.** `src/session/sync/restore-note.ts`; one call at each turn entry point (readline shell, full-screen shell, agent server). Tests `restore-note.test.ts`.

**T11.** `src/session/sync/hub-picker.ts`; full-screen picker rows and choice; readline `/sessions`. Tests `hub-picker.test.ts`, `src/tui/hub-session-picker.test.ts`, `src/commands/shell-hub-sessions.test.ts`. Native coverage inventory regenerated.

**T12.** `src/acp/hub-sessions.ts`, the two rows in `src/acp/profile.ts` and the dispatcher, the advertised list in `shell-profile.test.ts`; desktop `hubSessions.ts`, `HubSessionsGroup.tsx`, hook and sidebar wiring; desktop specification section; CLI reference `acp` section.

**T13.** `src/hub/client-command.ts` status output, `src/hub/status.test.ts`, CLI reference `hub` section; `docs/requirements/hub-session-sync/implementation-plan.md` and `specification.md` (delivery state of P3, section 7.3 with the decisions and what was not verified), `docs/docs/guides/team-hub-session-sync.md`.

**T14.** `bun run typecheck`, `bun run lint`, `bun run docs:check`, the AC12 command, the test files of AC1–AC11.
