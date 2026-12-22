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

- AC1: The setting is off by default, persists as `assistantAutostart`, and saving the Settings form never reverts it. [verify: exec `cd apps/desktop/src-tauri && cargo test --lib settings::tests::assistant_autostart`]
- AC2: The launch gate runs `assistant start` only when the setting is on, and is called once from the app's setup. [verify: exec `cd apps/desktop/src-tauri && cargo test --lib assistant::tests::autostart`]
- AC3: Settings -> Assistant shows the toggle, off by default, saves through the narrow setter and shows a save failure. [verify: exec `cd apps/desktop && bun test src/assistant/settings`]
- AC4: Desktop typechecks. [verify: exec `cd apps/desktop && bunx tsc --noEmit`]
- AC5: The launch never blocks or fails start-up: it runs on its own thread and logs a failure to stderr only. [verify: judged]
