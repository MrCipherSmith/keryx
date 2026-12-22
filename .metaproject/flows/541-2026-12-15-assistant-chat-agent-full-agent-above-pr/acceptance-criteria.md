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

- AC1: `keryx acp --profile assistant` starts a session with shell-profile behaviour whose root is the assistant workspace (`~/.keryx/assistant`, created when missing), also when a parent directory of the workspace is a git repository; `shell_exec` and file tools are bound to that root. [verify: exec `bun test src/acp/assistant-profile.test.ts`]
- AC2: The assistant session's tool roster contains `projects_list` (rows from the project registry) and `sessions_list` (rows from the machine-wide live session feed, with the sources it covers), and a `shell` profile session does not get these tools. [verify: exec `bun test src/acp/assistant-tools.test.ts`]
- AC3: `project_session_send` asks for approval under the session's permission mode and sends the client request `_keryx/assistant/send_to_project` with project and text only after the approval is allowed; a denied approval sends nothing. [verify: exec `bun test src/acp/assistant-tools.test.ts`]
- AC4: Failure scenario: when the client did not advertise the send-to-project capability, or the client reports the project cannot be opened, `project_session_send` returns a tool error that names the cause and nothing is sent to any session. [verify: exec `bun test src/acp/assistant-tools.test.ts`]
- AC5: An approval raised by the assistant chat session is written to the assistant inbox with asker `assistant-chat` and posted by the assistant process to its Telegram topic without a model call, and it is escalated, never answered, under a rights file that says `answer` for every class. [verify: exec `bun test src/assistant/chat-relay.test.ts` · sensitive: failure-scenario]
- AC6: Failure scenario: with the assistant process stopped, a chat-session approval resolves through the chat card alone with no allow or deny recorded by the assistant; with it running, an answer given in the chat marks the Telegram message answered and a later button press is ignored. [verify: exec `bun test src/assistant/chat-relay.test.ts`]
- AC7: `keryx assistant config set` and `keryx assistant telegram set-users|set-topic` write `config.json` through the existing validator, refuse an unknown key or invalid value with a named error and leave the file unchanged; the bot token is accepted on stdin only and never appears in argv or output. [verify: exec `bun test src/commands/assistant.test.ts`]
- AC8: `keryx assistant rights set` (JSON on stdin) refuses a rights file that sets a floor class or the default to `answer`, naming the class, and writes nothing; an accepted file is written with no write bit and a version higher than the previous one, and the decider loads it. [verify: exec `bun test src/assistant/rights-write.test.ts` · sensitive: mutation]
- AC9: In Desktop the bottom sidebar Assistant item shows the Keryx mark (`BrandMark`), opens the assistant chat (transcript, composer, approval cards, side section with process, sessions and pending), and switching projects and back keeps the same assistant session id and transcript with no second assistant process started. [verify: exec `cd apps/desktop && bun test src/assistant src/shell`]
- AC10: Settings has an Assistant tab in both the project window and the welcome screen that loads without a project connection and shows process status with start/stop, Telegram (token set or not set, chat id, allowed users, topic, connection error class), tiers, deadline and the rights editor. [verify: exec `cd apps/desktop && bun test src/shell/SettingsView.dom.test.tsx src/assistant`]
- AC11: Failure scenario: in the Assistant tab a save the CLI refuses (invalid config value, floor class set to `answer`, invalid token, start failure) shows an inline error naming the field or class, keeps the previously saved values on screen, and a retry after correction saves once. [verify: exec `cd apps/desktop && bun test src/assistant`]
- AC12: The Rust side launches the assistant ACP process apart from project sessions without registering it as a project, forwards `send_to_project` to the target project's window (opening it when closed), and exposes the settings commands; each new command has its `dev/bridge.ts` mirror. [verify: exec `cd apps/desktop/src-tauri && cargo test assistant`]
- AC13: The requirements package `docs/requirements/keryx-operator-assistant/` is at Version 0.3.0 with R20-R26 each carrying a Status and Verification line, R17/R18 and the implementation plan's A3 updated, and every new CLI verb documented in `docs/docs/cli-reference.md`. [verify: exec `bun run docs:check`]
- AC14: Static checks and the Desktop type build pass on the branch. [verify: exec `bun run check:static && cd apps/desktop && bun run build`]
- AC15: Live run in Desktop dev: the Assistant chat answers a message, lists the machine's projects, sends a message to a project session after an approval shown in the chat, and the Settings tab saves a Telegram chat id that `keryx assistant status --json` then reports; screenshots recorded in journal.md. [verify: judged]
- AC16: Failure scenario: when the assistant launch fails with a `--profile assistant` usage error the assistant view shows an "update keryx" message instead of the project noShell fatal, and when the assistant agent process exits the view offers a restart that starts exactly one new process. [verify: exec `cd apps/desktop && bun test src/assistant`]
