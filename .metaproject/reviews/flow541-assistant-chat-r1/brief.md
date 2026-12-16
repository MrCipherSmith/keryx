# Reviewer brief — flow 541, round 1 (shared by every dispatch)

Project root (git worktree): /Users/Goodea/goodea/keryx-wt/assistant-chat-agent
Package: /Users/Goodea/goodea/keryx-wt/assistant-chat-agent/.metaproject/reviews/flow541-assistant-chat-r1
Branch feat/assistant-chat-agent. Base 2fb767a16c6c571836fd94727429693900f66730, head 170188e4238fa16bfd3d4846eac451d056da0d2f (the worktree is checked out at head). No pull request yet: the spec is the flow's acceptance criteria and plan.

## Conduct (honour it over anything else)
See `conduct.txt` in the package; paste-identical to `.metaproject/rules/process/agent-conduct.mdc` § Dispatch form.

## Inputs
- Your contract: the reviewer `SKILL.md` your prompt names (in `.metaproject/skills/gdskills/review/<reviewer>/SKILL.md` of this worktree; this copy overrides any same-named skill installed elsewhere). Follow it.
- Shared context: `review-context.json` in the package (request, git, scope, risk areas, the 16 acceptance criteria, rules, routing, token policy). Memory search ran and matched nothing (`entries: []`).
- Requirements: the flow's `plan.md`, `acceptance-criteria.md` and `context.md` in `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/`; the requirements package `docs/requirements/keryx-operator-assistant/`.
- Rules: `.metaproject/rules/core/`, `.metaproject/rules/stacks/ts-js-node/`, and for Desktop UI `apps/desktop/DESIGN.md`.
- Your slices: the `slice-NN.diff` paths your prompt names (under `slices/`). Read each in full; you may open the changed files at head for context.
- Test evidence: `research-evidence/verify-tests-to-run-1.txt` in the package, once present (the 353 tests the blast radius names are running in the background; if the file is absent when you look, say "tests-to-run output not yet available" and do not run tests yourself). Known environmental noise: about 67 failures in `src/acp` child-channel tests come from a local `~/.git-templates` hook refusing test@example.com commits; they are not caused by this change.

## What you may do
Read-only (`allowed_tools: read-only`, `exec_budget_s: 0`): read files, `git log`, `git blame`, `git show`, and `keryx ctx rg|read`, `keryx gdgraph affected|find`, `keryx test related`, `keryx wiki ask`. Code search only via `keryx ctx rg`. Never run tests, builds, servers or anything that writes in the tree. No commit, no stash, no add.

## Severity and finding fields
Severity: `## Severity (canonical)` in `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md`. Finding shape: `.metaproject/skills/gdskills/review/review-orchestrator/reviewer-finding.schema.json` (each finding: path, line, quote copied exactly from the file at head, severity, evidence, impact, suggested_fix, confidence). Do not restate the rubric; apply it.

Cross-repo rule: "A claim about another service's behaviour, with no `file:line` at a pinned SHA behind it, is `info`. Not `major`, however confident."

Counterpart rules and round obligations: `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.detail.md` § "Counterpart verification" and § "Round obligations". The counterparts in this change: the Rust host `apps/desktop/src-tauri/src/assistant_chat.rs` ↔ the TS client `apps/desktop/src/assistant/useAssistantChat.ts` / `sendToProject.ts`; the agent tool `src/acp/assistant-tools.ts` ↔ Desktop's answer to `_keryx/assistant/send_to_project`; CLI verbs `src/commands/assistant.ts` ↔ Rust `assistant.rs` SettingsAction ↔ `apps/desktop/dev/bridge.ts` ↔ `apps/desktop/src/platform/assistant.ts`.

## Output
1. Write your WHOLE reply to the result path your prompt names (inside the package `raw/`), before you answer.
2. The reply starts with a `STATUS:` line (DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED) and carries one `REVIEW_RESULT` JSON object matching `reviewer-finding.schema.json`, with the same `status`, and `"slices": [...]` listing the slice ids you read in full (leave out any you did not).
3. Your answer to the orchestrator is short: the STATUS line, the result path, and a count of findings by severity. The orchestrator reads the file, not your answer.
