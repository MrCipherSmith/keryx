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

- AC1: A subscriber registered through `src/session/sync/signal.ts` receives one `turn-completed` event per settled turn and one `session-finalized` event on exit from the readline shell, the full-screen shell and the shell-profile agent server, each naming the session id, session directory and surface. [verify: exec `bun test src/session/sync/signal.test.ts src/session/sync/emit-points.test.ts`]
- AC2: A subscriber that throws, and one that returns a promise that never settles, neither delays nor fails the emitting call, and other subscribers still receive the event; no emit point changes what the session store writes. [verify: exec `bun test src/session/sync/signal.test.ts`]
- AC3: Every event carries a run kind that is `interactive` only when the surface declared an interactive session and the summary is neither an external-agent run record nor marked unattended; a headless one-turn shell run and an external-agent run record are not `interactive`. [verify: exec `bun test src/session/sync/signal.test.ts`]
- AC4: The upload serializer returns, for a session directory, context and archive lines redacted again with no `reasoning` field and no `spillPath` field, a withheld-output marker on lines that had a spill path, and from the summary only title, created and updated times, provider, model, message counts, compaction count and parent session id, plus normalized repository remote, branch, HEAD commit, uncommitted-changes flag and the original project path. [verify: exec `bun test src/session/sync/upload-serializer.test.ts src/session/sync/git-state.test.ts`]
- AC5: For the fixture session, the serialized output contains no fixture credential, no reasoning text, no replay data, no slate content, no spilled-output path, no lease content, no project key and no remote-control record. [verify: exec `bun test src/session/sync/upload-serializer.test.ts`]
- AC6: The canonical line form is identical for two writes of the same message that differ only in `ts`; the rolling prefix digest reports append when earlier lines are unchanged and replace when an earlier line was removed, changed or reordered. [verify: exec `bun test src/session/sync/canonical.test.ts`]
- AC7: The per-session sync state round-trips Hub session id, generation, seq, context version and prefix digest through a file in the session directory, a malformed file reads as absent, and the installation identifier is created once and returned unchanged afterwards. [verify: exec `bun test src/session/sync/state.test.ts`]
- AC8: The change adds no network call and touches no file under `src/hub`. [verify: invariant `git diff --name-only origin/docs/hub-session-sync...HEAD -- src/hub | wc -l`]
