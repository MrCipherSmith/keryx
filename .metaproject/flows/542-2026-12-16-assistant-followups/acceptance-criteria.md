# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: Every finding triaged still-valid in scratch triage of flow 541's deferred minors (33 Desktop, 38 core, 1 ledger follow-up) is fixed, and each behavioural fix carries a regression test that fails at 765bf4236 and passes at the branch head; findings that only asked for a test get that test. The exceptions (r1 F-059 no test; r1 F-062, F-050, F-058 red only as a missing export or load error; r1 F-039, F-040 red reasoned, not run; r2 F-007 refactor, passes before and after) are listed in description.md; r2 F-008 case (b) stays open. [verify: judged]
- AC2: The eight owner decisions of 2026-12-16 are implemented as decided: New chat carries a non-empty queue into the new chat paused (r2 F-048); New chat asks for confirmation when the chat has messages (r2 F-044); a lone chat.provider or chat.model write is refused (r2 F-014/F-032); sessions_list results are marked untrusted (r1 F-082); per-project rights overrides are picked from known projects (r1 F-003); text the assistant sends to a project session is marked as from the assistant and never sets the session title (r1 F-024); Desktop bounds the open of send_to_project, keryx derives its wait from that bound and a late delivery is reported in the chat (r1 F-034); hub_sessions, hub_session_pull and routing get/set are pinned to the assistant workspace in the assistant profile (r1 F-052). [verify: judged]
- AC3: Root checks pass: bun test src/assistant src/acp src/commands/assistant.test.ts src/commands/acp.test.ts, bun run check:static and bun run docs:check. [verify: exec `bun run check:static`]
- AC4: Desktop checks pass in apps/desktop: bun test src, bun run build, cargo test and cargo clippy --all-targets -- -D warnings in src-tauri. [verify: exec `cd apps/desktop && bun run build`]
- AC5: User-visible CLI or behaviour changes (refused half pair, untrusted sessions_list, provenance marking, workspace-pinned tools) are documented in docs/docs/cli-reference.md and the keryx-operator-assistant requirements package. [verify: judged]
