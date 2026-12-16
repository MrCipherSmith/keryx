# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title | AC | Depends |
|----|------|-------|----|---------|
| T1 | context | Collect remaining context (done: Explore map in context.md) | — | — |
| T2 | implement | Implement per plan (skipped: split into T6-T12) | — | — |
| T3 | test | Add/adjust tests (skipped: tests land with each implement task) | — | — |
| T4 | review | Self-review (skipped: Phase 3 review-orchestrator) | — | — |
| T5 | docs | Requirements package v0.3.0: R20-R26, R17/R18, A3 reshaped, cli-reference rows for the new verbs | AC13 | — |
| T6 | implement | ACP profile `assistant`: shell behaviour alias, root pinned to `~/.keryx/assistant` (created on demand) even under a git parent, `commands/acp.ts` and `acp/profile.ts` | AC1 | — |
| T7 | implement | Assistant tools on the assistant roster: `projects_list`, `sessions_list`, `project_session_send` (approval-gated, client request `_keryx/assistant/send_to_project`, capability check) | AC2, AC3, AC4 | T6 |
| T8 | implement | Chat-agent approval relay: assistant-chat asker into the assistant inbox, verbatim Telegram post without a model call, floor never-auto, fail-open to the chat card, idempotent resolution | AC5, AC6 | T6 |
| T9 | implement | CLI write verbs: `assistant config set`, `assistant telegram set-users|set-topic`, `assistant rights show|set` (stdin JSON, floor validation, no write bit, version bump), registry and group help | AC7, AC8 | — |
| T10 | implement | Desktop Rust: assistant ACP process kept apart from project sessions (channel or webview, not a project), `send_to_project` forwarding to the target project window, settings commands calling the new CLI verbs (token on stdin), `dev/bridge.ts` mirrors and fixtures | AC12 | T7, T9 |
| T11 | implement | Desktop UI: assistant chat panel reusing Transcript/Composer/Approvals, side section (process, sessions, pending), BrandMark sidebar item and palette, welcome entry, version gate and restart | AC9, AC16 | T10 |
| T12 | implement | Desktop UI: Settings → Assistant tab in both call sites, no project rpc, Telegram, config, rights editor, inline errors per the state × event matrix | AC10, AC11 | T10 |
| T13 | verify | `bun run check:static`, `bun run docs:check`, Desktop `bun run build` | AC13, AC14 | T5, T8, T11, T12 |
| T14 | verify | Live Desktop dev run: chat reply, projects list, approved send to a project session, Telegram chat id saved; screenshots in journal.md | AC15 | T13 |
