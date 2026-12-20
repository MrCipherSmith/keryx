# Assistant live check (release checklist)

Assistant v2, AV-1.4. The scenario gate (`bun run scenarios:assistant`) runs the assistant against a fake Telegram Bot
API and a replayed model. Some defects only show against the real thing: v1 found its defects live. So every CLI
release runs these five steps on the build being released, with a **real bot, a real Telegram group and a real Keryx
Desktop**, and records the outcome in the release's CHANGELOG section. `release.yml` publishes that section as the
GitHub release notes, so the release itself records who ran the check and what happened.

`bun run release:tag <version>` refuses a CLI tag until the `## [<version>]` section has a filled `### Live check`
block. A failed check refuses. A skipped check must say why. A Desktop-only tag (`--desktop` alone) does not need it.

## Before you start

- Install the build being released: `npm i -g keryx@<version>` from the release candidate, or the Keryx Test sidecar
  swap for a branch build. Use the Desktop build that ships with it.
- `keryx assistant status` shows the bot connected to your group. Restart it with `keryx assistant start` if needed.
- Open one project session in Desktop in `ask` mode, in a scratch project where a harmless command can run.

## The five steps

1. **Chat question answered in Telegram.** Ask the assistant chat something that makes it ask you a question with
   options. Expect a card in the assistant topic. Press an option there. Expect the chat to continue with that
   answer, and the Desktop card to close.
2. **Chat question answered in Desktop.** Do the same, but answer in Desktop. Expect the Telegram card to read
   "Answered in the assistant chat" (the chat's own question is shown on its chat card) and lose its buttons. Press its old button if one is still visible: expect a refusal that
   names where and when it was settled.
3. **Project permission allowed in Telegram.** In the project session, run a command that needs approval
   (`echo live-check > live-check.txt`). Allow it from Telegram. Expect the command to run once and the Desktop card to
   close.
4. **Project permission denied in Desktop.** Repeat with a new file name and deny it in Desktop. Expect the command
   not to run and the Telegram card to read "Denied in Keryx Desktop".
5. **Reconnect catch-up.** Raise one more approval and quit Desktop. A project session runs under Desktop, so quitting
   ends it: expect the Telegram card to read "Closed without an answer" and lose its buttons, and the command not to
   run. Reopen Desktop. Expect no stale card for it in the project view or the assistant chat.

## Record it

Fill this block in the version's CHANGELOG section (it is already there under `[Unreleased]`):

```markdown
### Live check

- Run by: <name>
- Build: <keryx version and commit, Desktop version>
- Result: <pass | fail: step N, what happened | skipped: why>
```

`Result` must start with `pass`, `fail` or `skipped`. `fail` blocks the tag: fix it, then run the steps again.
`skipped: <reason>` is allowed, for example for a release with no assistant change and no way to reach the group, and
the reason is published with the release.
