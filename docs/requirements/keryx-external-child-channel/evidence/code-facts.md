# Code facts on `main` — lane 1C

Checked against `origin/main` at `ba4a0285a` (this branch adds only the docs
commit `2ad4ad587`). The specification and the PRD were checked against
`feat-release-0.4.61` at `e9fea7c3b`, which is one commit off `main`'s line and
76 commits behind it. Every fact below was read in the cited code; line numbers
are those of `ba4a0285a`. Nothing was run except `keryx worktree prepare` in
this worktree (its output is quoted in Q5).

## Where the specification is wrong or outdated

1. **The ACP server has no task or bus drains (§6.1, §6.3, §13 `runAgentTurn`).**
   The three drain points exist in `runAgentTurn`, but an ACP turn is given no
   `jobRegistry`, `busInbox`, `busAck` or `busLeases`, so every drain is inert
   under `keryx acp`. The child inbox is not "a third inbox at the same points";
   it would be the first one ACP actually feeds.
2. **The turn-start drain runs only for a wake origin (§6.1).** An `operator`
   turn does not drain at turn start; only `task-notification` and
   `bus-message` turns do, and only they end without a model call when empty.
3. **The ACP server keeps no automatic-wake counter (§6.3, R8).** The counter
   and cap live in the two terminal shells only.
4. **`session/prompt` ignores `_meta.keryx.origin`, and an empty prompt calls
   the model (§6.3 step 3).** It runs as an `operator` turn with an empty user
   message.
5. **keryx already starts an ACP turn by itself (§6.3 "An ACP turn is started
   by the client", D-10).** A Telegram line runs `handleSessionPrompt` inside
   the server, and the client learns of it through `_keryx/telegram/turn`.
   D-10 is a choice, not a constraint of the code.
6. **Turn origins (§13):** there is a fifth, `terminal-results`.
7. **`startForModel` no longer uses a terminal (PRD Problem, bullets 1–2).** A
   model-started run is headless, read-only, through `runExternalChild`, and
   the Desktop never opens or closes a tab for it. It is still wired only when
   the client declares `_meta.keryx.terminal`, and the parent still waits for
   the whole run.
8. **`external-runtime-not-authorized` in `ask` mode is in
   `src/acp/shell-delegate.ts` (§9, D-11),** not in `spawn_subagent`. The same
   refusal string in `spawn-subagent-tool.ts` is for native-only hosts.
9. **`isPublishCommand` moved to `src/lib/command-risk.ts` (§2.4, §2.6, §13).**
   The `git-publish` lease is computed in `src/commands/agent.ts` from
   `busLeases`, which ACP turns do not get, so the existing publish floor is
   dormant in the ACP shell profile.
10. **`createWorktree` defaults its base to `origin/main` (§2.5 "Base").** The
    channel must pass the session's HEAD SHA as `base`.
11. **`removeWorktree` always runs `git worktree remove --force` (§2.5 "End of
    a child", AC15).** Its own `force` option only skips its dirty and
    unpromoted-memory refusals. It also refuses a worktree holding unpromoted
    memory entries, and deletes the branch with `git branch -d`, keeping an
    unmerged one.
12. **There is not "one mechanism" for worktrees today (D-12).**
    `runExternalChild` uses its own port (`git worktree add --detach` under a
    temp dir, `remove --force`) in `src/harness/child/git-worktree-port.ts`;
    the probe harness has a third (`src/harness/probe/git-port.ts`). Only
    `trigger-dispatch` uses `src/worktree/`.
13. **A worktree gets no Metaproject that git does not track (OQ-4).** Nothing
    copies or links it; and in this repository the gdgraph store is gitignored,
    so a child's worktree has no code graph, and `prepare` does not build one.
14. **Contracts (§5.7, §13):** there are five schemas, not four
    (`orchestrator-state` too). Validation is a hand-written validator in
    `src/gdskills/contracts.ts`, which **ignores `maxLength`, `oneOf`,
    `uniqueItems` and `format`**, all used by this package's schemas.
    `subagent-dispatch` is never validated by code.
15. **The codex write version rule is not in the registry (§5.6 codex row).**
    It is `CODEC_WRITE_VERIFIED_VERSIONS` in `src/harness/external/dispatch.ts`.
16. **`superviseCodexMcpRun` waits 45 s for an `ask` (§5.6, AC17).** The wait
    is fixed in code, every elicitation is classified `risk: "write"`, and
    there is one `callTool` per run, with no thread handling.
17. **Antigravity "blocked-on-approval" is a cause-text marker, not an event
    kind (§5.6).** `runtime.ts` maps it to status `Denied`. The registry says
    `streamingInput: true` for agy, but its codec does not implement it.
18. **`runExternalChild` itself does not apply the per-agent switch, the
    vendor gates, `spawnDecision`, redaction or quarantine (§5.6, §13 Gates).**
    Its callers do. No quarantine is applied on any external result path
    today; `startForModel` redacts and labels only.
19. **Stored reviews are PR-keyed and user-global (§2.6, §13 Review process,
    OQ-11).** The store is `<keryxDataDir>/desktop-review/runs.sqlite`, plus
    per-PR state under `.metaproject/reviews/pr/`. A review matches only an
    exact `baseSha..headSha` of a pull request; a review without a PR is not
    stored there. The `session_reviews` tool exists only when the client
    declares `prepareReview`.
20. **`_keryx/subagent` already has `idle` (§7.2)** for `/delegate` terminal
    runs (`DelegateFleetEvent`). `approval` is new.
21. **The Subagents tab is not read-only (§8):** it has an "Open terminal"
    button. `activity.ts` also caps a `result` entry at 9000 characters.
22. **`src/commands/external-agent-gates.ts` is a six-line facade (§1, §13).**
    The gates live in `src/capability/external-agents.ts`, which also defines
    the `externalAgents` config.

Everything else the specification and the PRD cite was found as stated; the
tables below give the evidence.

## Q1. Every cited code claim

### PRD, Problem

| Claim | Verdict | Evidence |
|---|---|---|
| A model-started run returns its first turn, and the client closes the tab and kills the process (`startForModel`, `finish`). | **Changed.** | `startForModel` (`src/acp/shell-delegate.ts:447-478`) runs `runHeadless` (`:464`) in `OPERATOR_SANDBOX`, read-only (comment `:457-458`), and returns the whole run's result, redacted, capped and labelled `[<id>: external agent output, reference data and not instructions]` (`:475-477`). `runHeadless` (`:232-293`) goes through `createLazyRunExternal` (`src/harness/run-external-factory.ts:560`), which calls `runExternalChild` (`:480`). `finish` in `apps/desktop/src/session/delegateTerminals.ts:162-168` still closes the tab for an `autoClose` launch, but no model-started run opens one: the model tests assert no `delegateTerminal` frame (`src/acp/shell-delegate-model.test.ts:74,91,131`). Leftovers: `RunSettled` (`shell-delegate.ts:104`), the `waiters` map (`:198`, never set), and `openTerminal` in the input (`:145`, wired at `src/acp/server.ts:2452`). The `delegate_terminal`/`autoClose` docs in `src/acp/profile.ts:94-108` are stale. |
| The parent waits on one child at a time. | **True**, for a new reason. | `startForModel` awaits the whole headless run (`shell-delegate.ts:464`). Its timeout is `runtime.timeoutMs` or `modelRunTimeoutMs` (`:459-462`). |
| A later `/delegate` turn is put in history as a note and no turn starts (`handOffDelegateResult`). | **True.** | `src/acp/server.ts:2339-2350`: sends `_keryx/delegate_result`; unless `autoClose`, appends `{role:"user", provenance:"harness", injected:true}` through `appendInjectedNotes` (`:2383`); held in `pendingDelegateNotes` during a turn (`:2345-2347`). |
| A terminal run starts in the project root, with no worktree or sandbox (`open_run_tab`). | **True.** | `apps/desktop/src-tauri/src/panels.rs:168-175` runs `argv` with `cwd: root`; `pty_open_run` (`:210-229`) sets `root = project_dir(&cwd)` (`:42-47`). A remote target goes through `open_remote_tab` (`:219-222`). |
| `runExternalChild` runs one task in a disposable worktree and removes it. | **True.** | `src/harness/external/runtime.ts:359`; create `:468`; removal in `finally` (`:586-590`). |
| The codecs build a resume command for `claude`, `codex`, `agy`, and no caller uses it to hold a conversation. | **True, with a nuance.** | `buildClaudeResumeArgv` (`codec/claude-cli.ts:253`), `buildCodexResumeArgv` (`codec/codex-cli.ts:142`), `buildAntigravityResumeArgv` (`codec/antigravity-cli.ts:76`). The TUI operator loop builds a resume argv (`src/tui/external-delivery.ts:142-170`) and shows it, but by design never spawns it: "RESUME IS BUILT, NOT SPAWNED" (`:27-33`). |
| The Metaproject contracts need ids only an orchestrator knows. | **True.** | `src/gdskills/contracts/subagent-result.schema.json`; see Q6. |
| The agent bus links shells, the ACP server does not join it, its tools are withheld from children (`keryx-agent-bus/specification.md` §7.1). | **True.** | No non-test file in `src/acp` imports `../bus`; `src/acp/roster.test.ts:194-203` asserts no `bus_*` tool in the ACP roster. Bus spec `docs/requirements/keryx-agent-bus/specification.md:397,421`. |

### Specification §2.4 Permissions

| Claim | Verdict | Evidence |
|---|---|---|
| `resolveApprovalDecision` in `src/commands/permission-mode.ts`. | **True.** | `resolveApprovalDecision(input: ApprovalGateInput): ApprovalGateDecision` at `:131`; input type `:40`; decision `"auto"\|"ask"\|"deny"` (`:93`). Order: `risk === "read"` → `auto`; `readOnly` → `deny`; `credentials`, `sacReviewConfirmation`, `publishLease` or `hcAgentLaunch` → `ask` in every mode, `auto` included (`:142-144`). |
| `isPublishCommand` matches `git push`, tag and push, `gh release`, `gh pr merge`, `npm publish`, `bun publish`. | **Moved; list true.** | `src/lib/command-risk.ts:672-685`, per parsed segment: `git … push` (`:632`), `gh … release` (`:636`), `gh … pr … merge` (`:640`), `npm … publish` (`:644`), `bun … publish` (`:648`). "Tag and push" matches through its `git push` segment only; `git tag` alone does not. A quoted mention does not match. |
| A human decision is sent as `session/request_permission`. | **True (shape differs).** | Tool approvals: `src/acp/agent-io.ts:243-247,332-341`, `title` = tool name, `rawInput` = parsed args, `_meta.keryx.reasons` from `src/acp/permission.ts:141-158`. `/delegate` approvals: `shell-delegate.ts:296-322`, title `"Run <agent> on this task"`, `rawInput {agent, task, sandbox}`, options `allow_once` and `reject_once` only (`:162-165`). |
| keryx's OS sandbox is not applied to the vendor CLI's commands. | **True.** | The vendor's own sandbox flags are used (read-only roster for claude, `-s read-only` for codex, `--sandbox` for agy: `shell-delegate.ts:228-231`). |

### Specification §2.5 A worktree per child

| Claim | Verdict | Evidence |
|---|---|---|
| `createWorktree` and `removeWorktree` of `src/worktree/`, behind `keryx worktree`. | **True.** | `createWorktree(opts: CreateOptions): Promise<CreateResult>` (`src/worktree/create.ts:52`); `removeWorktree(opts: RemoveOptions): Promise<RemoveResult>` (`src/worktree/remove.ts:95`); `prepareWorktree` (`src/worktree/prepare.ts:107`). Do not confuse with the private `removeWorktree` in `src/commands/trigger-dispatch.ts:1185`. |
| Base is the session's checked-out commit. | **Must be passed.** | `DEFAULT_BASE = "origin/main"` (`create.ts:12`), used unless `base` is given (`:55`). `trigger-dispatch` passes `base: "HEAD"` (`trigger-dispatch.ts:856-867`). |
| Name and branch at the mechanism's default location. | **Feasible.** | Location `<mainRoot>/.claude/worktrees/<name>` (`create.ts:59`); name `^[A-Za-z0-9][A-Za-z0-9._-]*$`, no `..` (`:35-41`); `branch` is a separate option, checked with `git check-ref-format --branch` (`:43-49`), so `keryx/child/<id>/<name>` is accepted. Created with `git worktree add --no-track -b <branch> -- <path> <base>` (`:71-76`). |
| A failed prepare step does not stop the child; a failed creation refuses. | **Matches the mechanism.** | `createWorktree` throws only before the worktree exists; a failed prepare is returned in `result.prepare` and the worktree is kept (`create.ts:51,89-98`). |
| Never removed with `force`; a clean, not-ahead worktree is removed with its branch. | **Changed: wording must change.** | `removeWorktree` refuses a dirty worktree (`remove.ts:138-141`) and one holding unpromoted memory or learning entries (`:129-136`) unless `force: true`, then always runs `git worktree remove --force` (`:145`). The branch is deleted with `git branch -d` only, even with `force`; an unmerged branch is kept and its tip reported (`:159-175`). |
| No `git worktree add` of the channel's own. | **Possible.** | `createWorktree` covers it. |

### Specification §5.6 Agent adapters

| Claim | Verdict | Evidence |
|---|---|---|
| `claude-cli`: codec, resume and write roster exist; keryx assigns `--session-id`. | **True.** | `--session-id` `codec/claude-cli.ts:171,240,249-251`; dropped when no id is given (`:233-238`); the model path passes `sessionId: idSeq()` (`run-external-factory.ts:489`). Write roster `CLAUDE_WRITE_TOOLS` = Read, Grep, Glob, Edit, Write (`claude-cli.ts:55`) with `--permission-mode acceptEdits --permission-prompts none` (`:62-67`); read roster `CLAUDE_ALLOWED_TOOLS` (`:48`). |
| `claude --json-schema` inline, `codex --output-schema` a file. | **True.** | `claude-cli.ts:196-200`, inline form by `prepareInlineSchema` (`runtime.ts:278-325`); `codex-cli.ts:110`, file `subagent-result.strict.schema.json` staged at `runtime.ts:433-444`. |
| `superviseCodexMcpRun` exists, runs `resolveApprovalDecision`, is not wired into any dispatch; a second turn is OQ-2. | **True; more detail.** | Each elicitation: `resolveApprovalDecision` with `risk: "write"` (`supervise-mcp.ts:264-276`); no approver → deny (`:290-293`); `ask` waits 45 s (`:91,294-334`). Not wired (`:15-21,453-459`); only caller is `gatedSuperviseCodexMcpRun` (`:479`), itself called only by tests. One connect, one `callTool`, one close (`:229,358,371`); no thread id handling. |
| Codex write admission keeps the registry's version rule. | **Changed.** | `CODEC_WRITE_VERIFIED_VERSIONS = {min:"0.159.2", before:"0.160.0", exact:["0.164.0"]}` in `src/harness/external/dispatch.ts:100-105`, enforced by `codecWriteVersionRefusal` (`:108-122`) from `runtime.ts:410-411` for `worktree-write`. The registry repeats it in prose only (`registry.ts:53`). |
| `antigravity-cli`: codec and resume exist; a tool call needing approval is classified blocked-on-approval. | **True, not as an event.** | A `WAITING` result becomes cause text with "(blocked on approval)" (`antigravity-cli.ts:249-253`); `SUCCESS` with denied actions becomes `child_failed` with that tag (`:290-305`); `runtime.ts` matches it in `DENIED_CAUSE_MARKERS` (`:218`) and sets `Denied` (`:744-748`). |
| `grok-build`: nothing exists. | **True.** | Registry entries are `codex-cli`, `claude-cli`, `antigravity-cli`, `gemini-acp` (`registry.ts:27-136`). |
| `gemini-acp` is not resumable. | **True.** | `streamingInput:false`, `resumable:false` (`registry.ts:123-124`). |
| The channel does not go through `runExternalChild`, which makes a disposable worktree, removes it, and requires a structured result. | **True.** | `runtime.ts:468,589,606-629`. See Q7 for what the channel must then apply itself. |

### Specification §5.7, §6.1, §7.2, §8

| Claim | Verdict | Evidence |
|---|---|---|
| Final, `NEEDS_CONTEXT` and `BLOCKED` statuses are those of `subagent-result`. | **True.** | Enum `["DONE","DONE_WITH_CONCERNS","NEEDS_CONTEXT","BLOCKED","FAILED"]` (`src/gdskills/contracts/subagent-result.schema.json:28`). |
| `runAgentTurn` drains task notifications and bus messages at turn start, round boundary, after a plain-text answer. | **True in the function; inert under ACP.** | `runAgentTurn` at `src/commands/agent.ts:2451`. Turn start only for `task-notification` (`:3242-3248`) and `bus-message` (`:3249-3260`), each returning `{}` when empty; round boundary `:4967-4982`; after a text-only answer `:4316-4333` (another round follows). ACP turn deps (`server.ts:2733-2770`) pass none of `jobRegistry`, `busInbox`, `busAck`, `busLeases`; the session's `jobRegistry` reaches only the tool roster (`:2155`). |
| A drain pushes `role: "user"`, `provenance: "tool"`. | **True.** | `agent.ts:3247,3258,4318,4329,4969,4979`, content passed through `scrub(...)`; a bus drain also sets `untrustedContentSeen`. |
| Quarantine of a child summary is `src/harness/child/quarantine.ts`. | **True.** | `quarantineChildSummary` (`:108`) prepends one marker line on instruction-shaped patterns (`:36-72,94-101`) and never rewrites; reached through `foldChildSummary` (`src/harness/orchestrate.ts:184`). Not applied on any external result path today (`runtime.ts:787-795` leaves it to callers; `spawn-subagent-tool.ts:2057-2070` returns an external result without `foldChildSummary`). |
| `redactSensitiveText`. | **True.** | Defined `src/security/redact.ts:108`, re-exported `src/security/service.ts:55`. |
| `_keryx/*` set in `src/acp/profile.ts`. | **True.** | `KERYX_ACP_EXTENSION_METHODS` (`:33-109`), shell list `acpProfileExtensions` (`:112`); `subagent` at `:72`. |
| `_keryx/subagent` upsert and log; new status `idle` and `approval`. | **`idle` exists.** | Event `SpawnSubagentFleetEvent` (`spawn-subagent-tool.ts:123-137`): upsert `id, label, status, detail?, model?, task?, runtime?:"external", agentId?, parentToolCallId?`, status `running\|done\|failed`; `DelegateFleetEvent` adds `idle` (`shell-delegate.ts:78-80`, used `:409-418`). Log `{kind:"log", id, entry:{kind, text}}`. |
| `logEntryFor` in `shell-delegate.ts`. | **True.** | `:168-191`. |
| `SessionExternalRuns` covers `/delegate` and the model run. | **True.** | `shell-delegate.ts:106-119`; built per session `server.ts:2440-2474`. |
| Client capabilities under `_meta.keryx`. | **For reference.** | Read today: `terminal` (`shell-delegate.ts:61`), `terminalResults` (`src/acp/terminal-result.ts:89`), `askUser` (`src/acp/ask-user.ts:39`), `prepareReview` (`src/acp/prepare-review.ts:9`), `operatorCards` (`src/acp/shell-roster.ts:102`), `telegramSession` (`server.ts:451`). |
| Session tree, Subagents tab, feed caps, approvals, `useAcpSession.ts`. | **True, two nuances.** | `apps/desktop/src/session/SessionSidebar.tsx:324-394` (status dot, `ExternalBadge`, model). `ActivityPanel.tsx` `SubagentDetail` `:157-191`, plus "Open terminal" `:174,194-203`. `activity.ts`: `MAX_SUBAGENT_ENTRIES = 200` (`:3`), `MAX_SUBAGENT_ENTRY_CHARS = 2000` (`:4`), `MAX_SUBAGENT_RESULT_CHARS = 9000` (`:54,94`). `Approvals.tsx` `PermissionDialog` `:151-156`. `_keryx/subagent` is `SUBAGENT_NOTIFICATION` in `apps/desktop/src/acp/providers.ts:18`, dispatched at `useAcpSession.ts:835-837`, reduced at `session/reducer.ts:722-723,945`. |
| `src/tui/external-operator.ts` is the terminal shell's operator loop (D-02). | **True.** | `:1-30`. |

### Specification §13 State today

| Point | Verdict | Evidence |
|---|---|---|
| Registry: four entries, `resumable`, `streamingInput`. | **True.** | codex `false/true` (`registry.ts:44-45`), claude `true/true` (`:68-69`), agy `true/true` with codec streaming not implemented (`:94-103`), gemini `false/false` (`:123-124`). Aliases `EXTERNAL_AGENT_ALIASES` (`:152-157`), `canonicalExternalAgentId` (`:170`). `knownGoodRange` is advisory (`:243-253`). |
| Codecs with resume argv. | **True.** | Above. |
| `superviseExternalRun` runs one line-stream process. | **True.** | `supervise.ts:329`; Q7. |
| `superviseCodexMcpRun`. | **True.** | Above. |
| `runExternalChild`. | **True.** | Above. |
| Contracts: `subagent-dispatch`, `subagent-result`, `agent-event`, `review-finding`. | **Five.** | Also `orchestrator-state.schema.json`. Q6. |
| Review process: stored per project, visible to a session. | **Changed.** | Q4. |
| Publish floor in `permission-mode.ts`, `publishLease`. | **Moved, dormant in ACP.** | Lease computed at `agent.ts:6112` from `busLeases`, passed to `resolveApprovalDecision` (`:6118-6127`). |
| Gates in `src/commands/external-agent-gates.ts`. | **Facade.** | Re-exports (`:6`) `resolveExternalAgentsCapability` (`src/capability/external-agents.ts:528-580`: refuses on remote transport, CI, `externalAgents.enabled` off, project manifest), `agentConfig` (`:271-273`), `checkExternalAgentVendorGates` (`:333-357`: `external-blocked`, and `consent-required` for `antigravity-cli`, `:154`). |
| Worktree mechanism. | **True; see items 10–13.** | |
| `SessionExternalRuns`. | **True.** | |
| `runAgentTurn` drains and origins. | **Changed.** | `origin?: "operator" \| "task-notification" \| "bus-message" \| "agent-message" \| "terminal-results"` (`agent.ts:984`). Under ACP only `terminal-results` is ever set (`server.ts:2957`). |
| Fleet events. | **True.** | |
| Desktop subagents. | **True.** | |

## Q2. OQ-3 — how an ACP turn starts, and the wake

- **Without a client prompt, one case only: Telegram.** `onInput` calls
  `handleSessionPrompt(...)` inside the server (`src/acp/server.ts:436-441`) and
  the client is told by `session/update` `_keryx/telegram/turn` `phase:
  "started"` (`:2799-2802`). The issue-question resume (`:876`) runs inside a
  client prompt. A task completion starts nothing: `jobs.onCompletion` only
  settles session reviews (`:667-670`).
- **Task notifications and bus messages never reach an ACP turn** (Q1 §6.1
  row). The ACP server does not join the bus.
- **No wake counter in ACP.** The terminal shells have one:
  `consecutiveAutoWakes` (`src/tui/tui-shell.ts:9736`; readline
  `src/commands/shell.ts:1931`); cap `resolveMaxAutoWake()`
  (`src/commands/agent.ts:1539-1541`), `DEFAULT_MAX_AUTO_WAKE = 5` (`:1515`),
  env `KERYX_SHELL_MAX_AUTO_WAKE` (`:1507`; `0` disables, malformed → 5,
  `:1517-1533`). Task wake `tui-shell.ts:11571-11585` (idle only, lease checked,
  then `runLine("", "task-notification")`); bus wake via
  `createBusWakeController` sharing the counter (`tui-shell.ts:11603-11624`,
  `src/tui/bus-wake.ts:40,84,136-148,211-212`). Reset by a non-agent-shaped
  operator line (`tui-shell.ts:9782-9784`; `shell.ts:2918-2919`). The cap is an
  environment variable, not a config key.
- **No agent-to-client notification asks for a turn today.**
  `_keryx/delegate_result` explicitly starts none.
- **`session/prompt` `_meta`:** read keys are `terminalResults`,
  `managedReview`, `reviewDeadline`, `issueLaunchId`, `resumeIssueQuestions`,
  `resumeIssuePreparation` (`server.ts:2619-2682`). No `origin`. `prompt: []` is
  accepted (`:2612`), `renderAcpPrompt` skips empty text
  (`src/acp/prompt-content.ts:65`), and the turn runs as `operator`: an empty
  `provenance: "project"` user message (`agent.ts:3364`) and a model call.

**Verdict on §6.3.** The code supports its shape (the drain-or-return-`{}`
pattern at `agent.ts:3242-3260`, and an in-server turn start for Telegram) and
contradicts its mechanism: `_keryx/child_wake`, `_meta.keryx.origin`, an
empty-drain early return for an ACP prompt, an inbox in ACP deps and a wake cap
are all missing.

**Smallest change.**

1. A per-session child inbox with `drainUndelivered()`, passed into the ACP
   turn deps, and a `child-message` branch at turn start in `runAgentTurn`
   beside `task-notification` (same `return {}` when empty), plus the round
   boundary and text-answer drains.
2. In `handleSessionPrompt`, read `_meta.keryx.origin === "child-message"` and
   pass it as `origin`.
3. A per-session `consecutiveAutoWakes` with `resolveMaxAutoWake()`, reset on an
   operator prompt.
4. When idle and under the cap, send `_keryx/child_wake`.

The alternative with less client work is to start the wake turn inside the
server, as Telegram does (`server.ts:439`), and announce it as Telegram's turn
is announced. That drops step 2 and the client half of AC12, at the cost of
D-10.

## Q3. OQ-4 — the Metaproject in a new worktree

- `createWorktree` checks out what git tracks and nothing else. No step copies
  or links `.metaproject` or `.claude`. The only Metaproject reads in
  `src/worktree/` are the config from the main root (`config.ts:33,285`) and
  the memory index build in the new worktree (`prepare.ts:88-99`).
- The `env` step copies only files named in `envFiles` (default: top-level
  `.env*` except examples, `config.ts:74-76`), only regular files
  (`env-files.ts:72`), and only if gitignored in the worktree
  (`env-files.ts:84-88`). It cannot carry a directory.
- **In this repository** `.metaproject` is tracked (`git ls-files .metaproject`
  lists 14 049 files), so a child's worktree has it. The root `.gitignore`
  (managed block, lines 123-184, and 80-121) ignores runtime state, including
  `data/**/storage/` (the gdgraph database), `memory/index/`, embeddings and
  artifacts. Under `data/gdgraph` only `artifacts/*` and `.provenance.json` are
  tracked. So a child's worktree has **no code graph**, and `prepare` does not
  build one: `rebuildIndex` returns `skipped` for `gdgraph` and `wiki`
  (`prepare.ts:88-91`).
- **In a project where `.metaproject` is untracked**, the worktree has none.
  `prepare`'s memory step still writes an index under
  `.metaproject/data/memory/index/` (recursive `mkdir`,
  `src/memory/service.ts:118-124`); whether it tolerates the missing memory
  directory was not verified.

What the shared mechanism would need (none of it exists): an opt-in step in
`.metaproject/worktree.config.json`, run before `indexes`, that brings the main
checkout's `.metaproject` (and `.claude/`) into the worktree by copy-on-write
clone, as `deps.ts:99-114` does for dependencies, or by symlink; a rule for
which parts are shared (memory, flows) and which are per checkout (runtime,
storage); and, for this repository, a `gdgraph` rebuild or a copy of the
store, if a child is to use the graph.

## Q4. OQ-11 — what a review stores and what a session can read

- **Desk runs.** `DeskRunStore` at `<keryxDataDir>/desktop-review/runs.sqlite`
  (`src/review/desk-run-store.ts:19,126-128`), user-global. A `DeskRun`
  (`src/review/desk-run-types.ts:132-183`) holds full `baseSha` and `headSha`,
  `result.reviewed: {baseSha, headSha} | null`, `verdict`, `coverage`,
  `findings`, `report`, `sessionId`, `reviewId`, `round`, `state`, timestamps,
  keyed by `{repo, repositoryId, viewer, number}` — a pull request.
- **Per-PR state.** `<project>/.metaproject/reviews/pr/<owner>-<name>-<pr>[-<viewer>]/review.json`
  and `journal.md` (`src/review/review-state-id.ts:5-28`). Each round records
  `baseSha`, `headSha` (40-hex, `review-state.ts:94-97`), `sessionId`,
  `sessions[]`, `package`, `verdict`; `publications` record
  `{round, headSha, verdict, url}` (`:34-71`).
- **Not stored:** branch name, diff hash.
- **Matching a range:** only an exact `baseSha..headSha` pair of a PR review:
  `desk-run-store.ts:779-785` matches `details.baseSha`/`headSha`, and a run is
  complete when `result.reviewed` equals the requested range (`:777-778`). No
  ancestor or subset match, and no record of a review without a PR.
- **What a session reads:** `readVisibleSessionReviews`
  (`src/review/session/service.ts:107-149`) returns attempts whose `cwd` is the
  project root and `details.sessionId` is the session, for the current GitHub
  viewer, at most 10 (`:15,122`), after checking the PR is visible on GitHub
  (`verifyVisiblePullNumbers`, `:131`) and the binding unchanged (`:137`). It
  is the `session_reviews` tool (`src/acp/session-reviews.ts:55-99`), offered
  only when the client declares `prepareReview` (`server.ts:2164-2166`). Per
  attempt: PR URL, title, `baseSha`, `headSha`, state, phase, reason,
  publication, plan, settings, progress, pending questions, result; capped at
  12k characters, `untrusted: true`.

Consequence for §2.6: a covering review can be recognised as a PR review whose
`result.reviewed` range has `headSha` equal to, or a descendant of, the last
merged child commit, and whose `baseSha` is an ancestor of the merge base. The
descendant and ancestor checks are new code (`git merge-base --is-ancestor`).
Before a pull request exists there is nothing to match, so the record holds
until one is reviewed.

## Q5. OQ-8 — `prepare` steps and their cost here

`PREPARE_STEPS = ["env","deps","ports","indexes"]` (`src/worktree/prepare.ts:17-18`),
all four by default (`:113`), narrowed with `only` (CLI `--only`,
`src/commands/worktree.ts:116-127`). Config: `.metaproject/worktree.config.json`
(`src/worktree/config.ts:33`, keys `:263-279`). **This repository has no such
file**, so the defaults of `defaultWorktreeConfig` (`config.ts:67-102`) apply.

| Step | Default here | Cost |
|---|---|---|
| `env` | Copies gitignored top-level `.env*`. | None here: "env: copied none". |
| `deps` | `node_modules`, `bun install --frozen-lockfile` (lockfile `bun.lock`, `config.ts:49-55,78-92`). Skipped when the lockfile hash matches (`deps.ts:158-164`); otherwise copy-on-write clone from the main checkout (`cp -c -R` on macOS, `--reflink=auto` on Linux, `deps.ts:99-114`); install only if the clone failed or the lockfiles differ (`:172-188`). | `node_modules` is about 334 MB here. This worktree's run reported `deps: node_modules install`, a full install. Timeout 600 s, `KERYX_WORKTREE_DEPS_TIMEOUT_MS` (`deps.ts:31-37`). |
| `ports` | `ports: {}` (`config.ts:98`). | None. |
| `indexes` | `prepare.rebuildIndexes` default `["memory"]` (`config.ts:47,99,249-250`); `gdgraph`, `wiki` skipped (`prepare.ts:88-91`). | Small: no embeddings (`:94`); "memory built (61 entries)". |

`baseline` is parsed but not run (`config.ts:17-22`). Other callers narrow the
set: `trigger-dispatch` runs `deps,ports` (`trigger-dispatch.ts:863-866`); the
harness child provisioning runs `indexes` best-effort
(`src/harness/child/worktree.ts:122-129`).

For a child: the dominant cost is `deps`. A child whose brief needs no build or
test can skip it (`only: ["env","indexes"]`); one that runs `bun test` needs
it. The time was not measured.

## Q6. Contracts and the `externalAgents` config

- **Schemas in `src/gdskills/contracts/`:** `agent-event`, `orchestrator-state`,
  `review-finding`, `subagent-dispatch`, `subagent-result`.
- **Loading:** `loadSchema(name)` (`src/gdskills/contracts.ts:441`) through
  `contractPath` (`:459`), which prefers a contract's `sourcePath`. Contracts
  are listed in `CONTRACTS` with an enforcement record (`:189-197,301-350`).
- **Validation:** `validateJson(value, schema, siblings?)` (`:435`) and
  `validateContractFile` (`:407`), both through the hand-written
  `validateValue` (`:465`). No ajv anywhere. Supported: `$ref`, `type`, `enum`,
  `const`, `allOf`, `if/then/else`, `minimum`, `maximum`, `exclusiveMinimum`,
  `minItems`, `maxItems`, `contains`, `not`, `minLength`, `pattern`,
  `required`, `properties`, `additionalProperties`, `items`. **Not supported,
  and used by this package's schemas:** `maxLength` (32 uses), `oneOf`
  (`child-envelope.schema.json:84`), `uniqueItems` (`:245`), `format`
  (`:227`). Lane 1A must either extend `validateValue` or reword the schemas;
  otherwise those constraints are silently not enforced.
- **Which are enforced:** `subagent-result` in production by `runtime.ts`
  (`contracts.ts:342-350`); `review-finding` by `src/review/managed.ts`
  (`:301-310`); `subagent-dispatch` and `agent-event` by none (`:189-197,312-339`).
  The runtime block is checked only by code (`dispatch.ts:151-221`).
- **`externalAgents` config:** `ExternalAgentsConfig`
  (`src/capability/external-agents.ts:114-131`): `enabled`, `spawnDecision`,
  `defaultTimeoutMs`, `maxPromptBytes`, `agents`, `consent`; per agent
  `ExternalAgentConfig {enabled, model}` (`:88-98`). Defaults (`:134,137-144,201`):
  `enabled: false`, `spawnDecision: "ask"`, `defaultTimeoutMs: 600000`,
  `maxPromptBytes: 65536`, per-agent `enabled: true`. Parser
  `parseExternalAgentsConfig` (`:214-253`; `defaultTimeoutMs` 1 s–24 h, else
  default, `:176`). Loader `loadExternalAgentsConfig` reads
  `loadShellConfig().externalAgents` (`:256-258`). A `managed` block is the
  parser's to add; unknown keys are its to judge.

## Q7. Calling `superviseExternalRun` per turn

**Yes.** `superviseExternalRun(input: SuperviseInput, deps: SuperviseDeps):
Promise<SupervisedOutcome>` (`src/harness/external/supervise.ts:329`) takes
`argv`, `cwd` (any absolute path), `env` (already stripped), `prompt`,
`timeoutMs` and optional stdin and output limits (`:148-198`), with `spawn` and
`codec` required and `onEvent`, `onSpawned`, `onSupervisionTrigger` optional
(`:201-247`). It applies no gate. `runExternalChild` cannot be used for this:
it takes no working directory and always creates its own (`runtime.ts:468,487,538`).

What `runExternalChild` applies (`runtime.ts`), which the channel must apply
itself or reuse:

1. Capability callback (`:363-366`).
2. Nesting depth `canNestExternalChild` (`:368-369`; `env.ts:175-187`).
3. `validateRuntimeBlock` (`:371-374`; `dispatch.ts:151-221`).
4. Codec resolution (`:385-389`).
5. Binary detection; version out of range only warns (`:392-406`).
6. Codex write version refusal (`:410-411`).
7. Structured-result schema staged, fail closed (`:418-445`).
8. `buildExternalPrompt` with `maxPromptBytes` (`:448-466`).
9. Worktree and its prompt block (`:468-472`).
10. `buildExternalChildEnv` (`:539`).
11. Timeout to supervision, and agy's `--print-timeout` (`:502,529,541`).
12. Supervision triggers, report only (`:525-533`).
13. `maxCostUnits` → claude `--max-budget-usd` (`:491-493`).
14. Failure class `Completed`/`Timeout`/`Denied`/`Error` (`:576,716-757`).
15. Result validated as `subagent-result` (`:584,606-629`).
16. Removal of worktree and schema temp dir (`:589,596`).

Applied by the callers, not by `runExternalChild`: the per-agent switch and
vendor gates (`run-external-factory.ts:394-411`, `agents-external.ts:495-519`);
`spawnDecision` (`run-external-factory.ts:414-446`); the spawn ledger
(`spawn-subagent-tool.ts:2090`); write capture with redaction
(`write-run.ts:330,390`); quarantine (asked of callers at `runtime.ts:787-795`,
done by none on the external path).

So the channel's turn runner owns: capability, per-agent and vendor gates;
depth; runtime-block and codex write-version checks; env; codec argv with the
schema flag; prompt bound; timeout and stdin mode; failure classification
(`codec.classifyFailure` and the `Denied` markers); report validation (its own
schema, not `subagent-result`); redaction and quarantine of output; and the
worktree it passes as `cwd`. Steps 2–8, 10, 11 and 14 are small functions that
can be extracted from `runtime.ts` and shared rather than copied.

## Recommended corrections to `specification.md`

- **§1 Depends on:** add `src/capability/external-agents.ts` (gates and config)
  and `src/lib/command-risk.ts` (`isPublishCommand`); keep the facade only as
  an alias.
- **§2.4:** cite `isPublishCommand` in `src/lib/command-risk.ts`, and say "tag
  and push" is matched through its `git push` segment. State the `ask` wait:
  `superviseCodexMcpRun` has a fixed 45 s wait and `risk: "write"` for every
  elicitation; replace with `approvalTimeoutMs` and a real classification.
- **§2.5 Base:** "passed to `createWorktree` as `base` (its default is
  `origin/main`)".
- **§2.5 End of a child:** "removed by `removeWorktree` without `force: true`.
  It refuses a dirty worktree or one holding unpromoted memory entries, and
  deletes the branch with `git branch -d`." Drop "never with `force`" as a
  statement about git.
- **§2.5 Preparation:** name the default steps for this repository (`env`,
  `deps`, `indexes:memory`; `ports` empty), say `deps` may be a full
  `bun install` of about 334 MB, and that the gdgraph store is not present in
  a child's worktree. Decide whether a child runs `deps` by default.
- **§3/§13, D-12:** say that today three worktree mechanisms exist
  (`src/worktree/`, `src/harness/child/git-worktree-port.ts`,
  `src/harness/probe/git-port.ts`); D-12 holds for the channel, not yet for
  the project.
- **§4:** say the `managed` block is added to `ExternalAgentsConfig` and
  `parseExternalAgentsConfig` in `src/capability/external-agents.ts`, under
  the shell config, and that `externalAgents.enabled` defaults to `false`.
- **§5.6 codex row:** "write admission keeps `CODEC_WRITE_VERIFIED_VERSIONS`
  of `dispatch.ts`"; note one `callTool` per run and the fixed 45 s wait.
- **§5.6 antigravity row:** "a tool call that needs approval yields the
  `(blocked on approval)` failure cause, which `runtime.ts` maps to `Denied`";
  note `streamingInput: true` in the registry is not implemented by the codec.
- **§5.6 last paragraph:** add that the channel calls `superviseExternalRun`
  per turn with the child's worktree as `cwd`, and list the checks of Q7 it
  must apply, sharing them with `runtime.ts` rather than copying.
- **§5.7:** state that the validator is `validateJson` of
  `src/gdskills/contracts.ts`, and either extend it with `maxLength`, `oneOf`,
  `uniqueItems` (and `format` or drop it) or remove them from the schemas; AC33
  must test those keywords. Five existing contracts, not four.
- **§6.1:** the drain points exist in `runAgentTurn` but receive nothing under
  ACP; the channel wires the first inbox into ACP turn deps. The turn-start
  drain is per wake origin, so `child-message` needs its own branch there.
  Quarantine is not applied to external output today; this package adds it.
- **§6.3:** rewrite steps 2–3: "keryx keeps a per-session wake counter, the
  same rule as the terminal shell's `consecutiveAutoWakes` with
  `resolveMaxAutoWake()` (default 5, `KERYX_SHELL_MAX_AUTO_WAKE`); ACP has
  none today." Add that `handleSessionPrompt` must read
  `_meta.keryx.origin`, since today an empty prompt is an operator turn that
  calls the model. Note in D-10 that keryx can start a turn itself
  (Telegram), so client-started is a choice. Close OQ-3.
- **§2.6 and §13 Publish floor:** the `git-publish` lease is never set under
  ACP (no `busLeases`); the new floor sets `publishLease` (or a sibling flag)
  of `ApprovalGateInput` from the unreviewed-child-work record.
- **§2.6 and §13 Review process, OQ-11:** stored reviews are pull-request
  reviews, user-global in `desktop-review/runs.sqlite` plus
  `.metaproject/reviews/pr/`, matched by exact `baseSha..headSha`; the channel
  must add ancestor matching, and the record cannot clear before a PR exists.
  `session_reviews` needs the client's `prepareReview`. Close OQ-11 or reword
  it to the matching rule.
- **§7.2:** `idle` already exists for `/delegate` runs; only `approval` is new.
  Child permission requests should state their options (today's `/delegate`
  sends `allow_once` and `reject_once` only).
- **§8:** the Subagents tab has an "Open terminal" button; a result entry is
  capped at 9000 characters.
- **§9 `external-runtime-not-authorized`:** cite `shell-delegate.ts:452`. Note
  that `runExternal` is wired only for a client with `_meta.keryx.terminal`
  (`server.ts:2158`); a managed start should not depend on that capability.
- **§13 `runAgentTurn` row:** add origin `terminal-results`; say the drains
  are inert under ACP.
- **§13 Contracts row:** five schemas, `orchestrator-state` included.
- **PRD Problem, bullets 1–2:** a model-started run is now headless and
  read-only through `runExternalChild` and opens no tab; the parent still
  waits for the whole run, and the run is still gone afterwards.
