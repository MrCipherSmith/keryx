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

- AC1: With a real Hub server and the shell-profile agent server, a session shared by `/remote-control hub on` appears in the project's live list, a message sent through the Hub's human route starts a turn in that session and its reply reaches the Hub transcript, and an approval answered `allow` through the Hub's human route lets the pending tool call run once (program AC-24). [verify: exec `bun test src/acp/hub-share.network.test.ts`]
- AC2: A new or loaded shell-profile session sends nothing to the Hub until `/remote-control hub on` runs for that session; `/remote-control hub off` deletes the advertisement and stops polling; releasing the session or stopping the server ends the share; the editor profile never shares. [verify: exec `bun test src/acp/hub-share.test.ts src/acp/hub-share.network.test.ts`]
- AC3: A Hub answer can select only the allow-once or the reject-once option of the pending permission request; a request the desktop already answered rejects a later Hub answer, a request the Hub answered cancels the desktop request and ignores a later desktop answer, and in both orders the tool call runs or is denied exactly once. An ask that is not eligible for an exact summary is advertised with `canAnswer: false`. [verify: exec `bun test src/acp/hub-share.test.ts src/acp/telegram-approval.test.ts`]
- AC4: With the Hub unreachable or failing during a turn, the turn completes with its normal result, the state reported to the client is `lost`, and after the Hub answers again the state returns to `shared` without a new opt-in. [verify: exec `bun test src/acp/hub-share.test.ts`]
- AC5: Nothing sent to the Hub for a shared desktop session contains reasoning text or a fixture credential: transcript, preview and approval summary go through the terminal share's redaction. [verify: exec `bun test src/acp/hub-share.test.ts`]
- AC6: The agent server reports the share state (`off`, `connecting`, `shared`, `lost`) to the client as a session update on every change, and the desktop client shows a switch and that state for the selected session, sending `/remote-control hub on` and `/remote-control hub off` through `_keryx/command`. [verify: judged]
- AC7: The terminal share is unchanged: its existing tests pass, and the approval eligibility rule is one shared function used by both the terminal and the agent server. [verify: exec `bun test src/lib/hub-machine/live-shell-share.test.ts src/tui/remote-control-surface.test.ts src/hub/remote-v2/live-shells.network.test.ts`]
- AC8: Desktop session load and the existing agent-server suites behave as before. [verify: exec `bun test src/acp/shell-profile.test.ts src/acp/session.test.ts src/acp/permission.test.ts`]
- AC9: The change touches no file under `src/hub`, `src/session/sync` or `src/remote`. [verify: invariant `git diff --name-only origin/docs/hub-session-sync...HEAD -- src/hub src/session/sync src/remote | wc -l`]
