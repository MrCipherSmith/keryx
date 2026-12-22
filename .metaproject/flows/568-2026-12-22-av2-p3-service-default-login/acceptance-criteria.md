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

- AC1: With nothing saved and no environment variable, `switches.service` is on, and `KERYX_ASSISTANT_SERVICE=0` or `config set switches.service off` turns it off. [verify: exec `bun test src/assistant/switches.test.ts src/assistant/service-state.test.ts src/commands/assistant-service-host.test.ts`]
- AC2: Desktop's assistant launch setting is on for a missing settings file and off for a file that stores false. [verify: none — Rust test settings::tests::assistant_autostart_is_on_by_default_and_the_form_never_reverts_it, run by cargo, not by an exec command here]
- AC3: Settings → Assistant → Launch shows a login switch that reads the system's state, installs and removes the unit through `autostart on|off`, and disables itself with the CLI's reason where there is no launchd or systemd. [verify: exec `bun test apps/desktop/src/assistant/settings/AutostartSection.dom.test.tsx`]
