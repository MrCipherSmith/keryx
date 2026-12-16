# Reviewer brief — flow 541, round 2 (fix delta; shared by every dispatch)

Project root (git worktree): /Users/Goodea/goodea/keryx-wt/assistant-chat-agent
Package: /Users/Goodea/goodea/keryx-wt/assistant-chat-agent/.metaproject/reviews/flow541-assistant-chat-r2-delta
Branch feat/assistant-chat-agent. This round reviews only the four fix commits 170188e4238f..77c422b46 (the worktree is checked out at 77c422b46):
- 34632fcd0 T15 keryx assistant process (src/assistant, src/commands/assistant.ts, cli-registry, cli.test, docs)
- c7a0da41b T16 ACP (src/acp, docs/requirements/keryx-operator-assistant)
- 70a6f33b4 T17 Desktop chat (apps/desktop src-tauri assistant_chat.rs/projects.rs/lib.rs, src/assistant, shell rail, session hook)
- 77c422b46 T18 Desktop Settings (apps/desktop/src/assistant/settings, platform/assistant.ts)
Round 1 (package `../flow541-assistant-chat-r1`) reviewed base 2fb767a1..170188e4; its 167 findings are attached here as `prior_findings.json`.

## Conduct (honour it over anything else)
See `conduct.txt` in the package.

## Your two jobs
1. **New defects in the fix code.** Review your slices as usual: a regression, race, broken contract or wrong report the fixes introduced.
2. **Did the fix close the round-1 finding?** For each round-1 major the fix commits claim to close and that falls in your slices, say whether the code at head closes it. Report a finding that is still open, or only half-closed, as a new finding whose `evidence` names the round-1 id (e.g. "round-1 F-015 still reproduces when …"). Do not re-report a closed one. The claimed closures: F-001/F-002 settle-edit retry, F-004 queued reported as sent, F-005 rail attention, F-006..F-009 takeover replay/double delivery, F-010 blank Settings field, F-011 stale Settings overwrite, F-013/F-014 cli.test pins, F-015 deadline read live, F-016 relay probe, F-017 chat id in status, F-018 timeout drop reported unsent, F-019 second view, F-020 cancel_request, F-021 taken before accepted, F-027 bounded project refresh, F-064 own chat provider/model, F-079 New chat.

## Operator decisions you must not re-raise
- F-022 dismissed: the assistant chat keeps the full shell tool roster (`shell_exec` included) under the permission mode; R21 and spec 6.1 were amended (T16) to say so. Do not report the roster itself; do report a mismatch between the amended docs and the code.
- F-035 dismissed (per-section Save buttons stay), F-066 dismissed.
- Accepted behaviour (T15): `config set` says the value "applies immediately"; plain `status` gains a "Telegram chat:" line and `--json` a `chatId`; a closing edit of a settled chat row is retried at most 5 times and then given up; lowering `deadlineSeconds` closes posted rows past the new value at the next poll; `chat.provider`/`chat.model` accept empty or a name of at most 200 characters with no whitespace.
- Known and deferred (minor): T18's rights save re-reads before writing, so a write landing between the re-read and `rights set` can still be lost; there is no CLI verb that clears a saved topic/chat id/users/deadline, so Settings says a blank field keeps the saved value.
- Known T16 deviation: the pre-approval registry check reads the registry file without a stat, so a project that vanished is refused after approval but before anything is sent.

## Inputs
- Your contract: the reviewer `SKILL.md` your prompt names (in `.metaproject/skills/gdskills/review/<reviewer>/SKILL.md` of this worktree; it overrides any same-named skill installed elsewhere).
- Shared context: `../flow541-assistant-chat-r1/review-context.json` (request, acceptance criteria, rules, routing).
- Requirements: `plan.md`, `acceptance-criteria.md`, `context.md` and `journal.md` in `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/`; the requirements package `docs/requirements/keryx-operator-assistant/`.
- Each fix task's result, with its behaviour changes and notes: `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/dispatch/T15..T18.result.json`.
- Rules: `.metaproject/rules/core/`, `.metaproject/rules/stacks/ts-js-node/`, and for Desktop UI `apps/desktop/DESIGN.md`.
- Your slices: the `slices/slice-NN.diff` paths your prompt names. Read each in full; open the changed files at head for context.
- Test evidence (already run at 77c422b46, all green): root `bun test src/assistant src/commands/assistant.test.ts src/cli.test.ts src/acp/assistant-tools.test.ts src/commands/acp.test.ts` 496 pass / 0 fail; typecheck and check:static clean; docs:check 67 pass; desktop `bun test src` 2202 pass / 0 fail; desktop build green; `cargo test assistant` 27 pass; clippy `-D warnings` clean. Not run: a live Telegram call, a live Desktop click-through.

## What you may do
Read-only: read files, `git log`, `git blame`, `git show`, `keryx ctx rg|read`, `keryx gdgraph affected|find`, `keryx test related`, `keryx wiki ask`. Code search only via `keryx ctx rg`. Never run tests, builds, servers or anything that writes in the tree. No commit, no stash, no add.

## Severity and finding fields
Severity: `## Severity (canonical)` in `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md`. Finding shape: `.metaproject/skills/gdskills/review/review-orchestrator/reviewer-finding.schema.json` (path, line, quote copied exactly from the file at head, severity, evidence, impact, suggested_fix, confidence). A major needs `class_scope` with its sites and enumeration method.

Cross-repo rule: "A claim about another service's behaviour, with no `file:line` at a pinned SHA behind it, is `info`. Not `major`, however confident."

Counterparts: the Rust host `apps/desktop/src-tauri/src/assistant_chat.rs` ↔ the TS client `apps/desktop/src/assistant/useAssistantChat.ts` / `sendToProject.ts` / `useAssistantDeliveries.ts`; the agent tool `src/acp/assistant-tools.ts` ↔ Desktop's answer to `_keryx/assistant/send_to_project`; CLI verbs `src/commands/assistant.ts` ↔ Rust `assistant.rs` ↔ `apps/desktop/dev/bridge.ts` ↔ `apps/desktop/src/platform/assistant.ts`; the daemon's `telegram-state.json` writer ↔ the relay probe reader.

## Output
1. For each wave your prompt names, write that wave's WHOLE reply to its result path (inside the package `raw/`) before you answer.
2. Each reply starts with a `STATUS:` line (DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED) and carries one `REVIEW_RESULT` JSON object matching `reviewer-finding.schema.json`, with the same `status`, and `"slices": [...]` listing the slice ids you read in full in that wave. In each slice entry set the status to `DONE` once you read it in full.
3. Your answer to the orchestrator is short: per wave, the STATUS line, the result path and a count of findings by severity.
