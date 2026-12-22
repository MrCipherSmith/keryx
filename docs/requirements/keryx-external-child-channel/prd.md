# PRD: Keryx External Child Channel
Version: 0.8.0

## Problem

A keryx session in Keryx Desktop can start an external agent, and then has no
way to work with it.

Verified against `main` at ba4a0285a (lane 1C of the implementation plan):

- **One answer, then the run is gone.** A run the model starts is headless and
  read-only, through `runExternalChild` (`startForModel` in
  `src/acp/shell-delegate.ts`). It returns one answer as the `spawn_subagent`
  result, and nothing is left to continue. The parent cannot ask a follow-up
  or correct the child, and the child cannot change a file.
- **The parent waits on one child at a time.** `startForModel` resolves only
  when the whole run has ended or the timeout fires.
- **A later answer does not continue the parent.** A turn of an operator's
  `/delegate` run is put in the parent's history as a note, and no turn starts
  (`handOffDelegateResult` in `src/acp/server.ts`).
- **A terminal run is outside keryx's control.** It starts in the project root
  with no worktree and no keryx sandbox (`open_run_tab` in
  `apps/desktop/src-tauri/src/panels.rs`); what it may do is decided in the
  vendor's own dialogs, and two runs at once can write to the same file.
- **The headless runtime is single-shot.** `runExternalChild`
  (`src/harness/external/runtime.ts`) runs one task in a disposable worktree
  and removes it, so nothing is left to continue. The codecs can already build
  a resume command for `claude`, `codex` and `agy`, but no caller uses it to
  hold a conversation.
- **There is no common format for a child's work.** The Metaproject contracts
  (`src/gdskills/contracts/`) describe a dispatch and a result for keryx's own
  subagents and need ids only an orchestrator knows. An external agent is
  given free text and answers in free text, so two agents report the same
  work in two shapes, and a parent has nothing objective to compare.
- **The agent bus does not cover this.** It links `keryx shell` instances of a
  clone, the ACP server does not join it, and its tools are withheld from
  children by specification (`keryx-agent-bus/specification.md` §7.1).

So work that needs two or three external agents, such as one implementing and
one reviewing, is relayed by hand between terminal tabs.

## Goal

The agent of a Desktop session can run a small team of external agents:

1. **start** several children without blocking on any of them;
2. **hear** each child: every finished turn reaches the parent, inside its
   running turn or by waking it when idle;
3. **steer** each child: send a follow-up to a named child, or stop it;
4. **continue** its own task from those answers without a human relaying them;
5. **keep children apart**: every child works in its own git worktree and
   branch, and the parent brings the work in explicitly;
6. **keep children under keryx's rules**: a child's permission requests are
   decided by keryx's gate, and a child never publishes;
7. **speak one formal language**: a child is started with a structured brief
   and ends every turn, intermediate or final, with a report in one schema;
   keryx adds what it measured, so every child is judged by the same fields;
8. **be asked only when needed**: a child keeps working turn after turn, and
   its turn goes to the parent only when it is done, needs context, is
   blocked, failed, loops or drifts; there is no fixed number of turns;
9. **merge and still be reviewed**: the parent merges children's branches
   itself, and merged work passes the project's review before it is published;
10. stay **bounded and visible**: limits on children, queue and wakes, a time
    limit per turn, and every child shown as a subagent with its full feed.

It works with `claude`, `codex`, `agy` and Grok Build through one contract.

## Users

| User | Need |
|---|---|
| Operator in Keryx Desktop | Give one session a task that needs several external agents and not relay between tabs; see what each child does, answer its permission requests, message or stop it. |
| Parent agent | Start children, wait for any of them, answer a child's question, stop a child that went wrong, bring their branches in, then finish its own task. |
| Reviewer of a run afterwards | See which child was told what, by whom, what it did and what it answered. |

## Requirements

### Functional

| ID | Requirement | Verification |
|---|---|---|
| R1 | A model-started external agent can be started as **managed**: the call returns at once with the child's name, and the child stays available after its first turn. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R2 | One parent session holds several managed children at the same time, each with a name unique in the session, up to a configured limit (ten by default); a start above it is refused by name. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R3 | The parent lists its children with name, agent, permission tier, state, turn count, queued messages and branch state. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R4 | The parent sends a structured message to one named child. For an idle child it starts a new headless turn that resumes the child's session; for a busy child it waits in that child's queue. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R5 | The parent stops one named child: a running turn is killed, a pending permission request is withdrawn, and the queue is dropped. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R6 | Every ended turn of a managed child reaches the parent agent as one message naming the child and saying how the turn ended, at the next drain point of a running turn. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R7 | The parent can wait, inside a turn, for the next message from any child or from named children, with a timeout. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R8 | A child message that arrives while the parent is idle starts a parent turn, started by keryx and announced to the client, counted against a per-session automatic-wake cap. At the cap the message is shown to the operator and waits for the next turn. | Verification: exec `bun test src/acp/server-child-wake.test.ts` |
| R9 | Every managed child runs in its own git worktree on its own branch, created through the shared worktree mechanism of `src/worktree/` from the session's checked-out commit, with the configured `prepare` steps and no dependency install unless the start asks for one. Without a git checkout, or when creation fails, the start is refused; there is no silent fallback. | Verification: exec `bun test src/acp/child-channel-worktree.test.ts` |
| R10 | The parent is told each child's branch, commits ahead and uncommitted state with every message. A child's worktree is removed at its end only when clean and not ahead; otherwise it is kept and listed, never force-removed. | Verification: exec `bun test src/acp/child-channel-worktree.test.ts` |
| R11 | A child's permission requests are decided by keryx's gate with the session's permission mode. A request that needs a human is shown to the operator with the child's name, and an unanswered one is denied. An agent that cannot hand its requests to keryx runs restricted to reading and editing files. A `codex` child whose installed version is not verified for writing runs read-only. | Verification: exec `bun test src/acp/child-channel-gate.test.ts` |
| R12 | A child never publishes, never writes git history and never acts outside its worktree: such a request is denied in every permission mode. | Verification: exec `bun test src/acp/child-channel-gate.test.ts` |
| R13 | `claude-cli`, `codex-cli`, `antigravity-cli` and `grok-build` are managed through one adapter contract: start a turn, end it, resume it. `grok-build` gets a registry entry and a codec. | Verification: exec `bun test src/harness/external/child-adapter.test.ts` |
| R23 | A managed child is started with a brief that validates against `child-task.schema.json`: role, objective, acceptance criteria with ids, scope, deliverable, verification commands and a checkpoint rule. A follow-up validates against `child-message.schema.json`. An invalid one is refused with the errors. | Verification: exec `bun test src/acp/child-contracts.test.ts` |
| R24 | A child ends every turn with a report in one schema (`child-report.schema.json`), whether intermediate or final: status, every acceptance criterion by id with evidence, steps done and next, changed files, verification results, findings, questions, blockers. keryx validates it, asks the child once to re-emit an invalid one, and then delivers it as invalid with the errors, never as a report. | Verification: exec `bun test src/acp/child-contracts.test.ts` |
| R25 | For every ended turn keryx builds one envelope (`child-envelope.schema.json`) that keeps apart what the child claims and what keryx measured, and carries loop and drift signals computed by keryx: no change, consecutive no-change turns, a repeated report, a regressed criterion, claims that do not match the worktree, and paths changed outside the brief's scope. | Verification: exec `bun test src/acp/child-contracts.test.ts` |
| R26 | keryx checks every ended turn with fixed rules and no model call. While the report is valid and no rule fires, keryx continues the child itself and the parent is not involved. The turn goes to the parent, with the reasons, when the child is done, needs context, is blocked, failed or timed out, sent an invalid report, made no change for several turns, repeated itself, regressed a criterion, made claims that do not match the worktree, left its scope, was denied permissions repeatedly, had turns ended by a denied action, or ran a configured number of turns unreviewed. There is no limit on the number of turns. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R27 | The parent merges a child's branch itself. Merged child work is recorded as unreviewed, and until a pull-request review contains it a publish command of the parent needs approval in every permission mode. The parent's final answer names the merged branches and their review state. | Verification: exec `bun test src/acp/child-review-floor.test.ts` |
| R28 | keryx commits a child's work itself: one commit on the child's branch after every turn that changed files, for every agent, after a secret check, with the repository's git identity and no mention of an agent. A child makes no commit. A change that fails the secret check is not committed and the turn goes to the parent. | Verification: exec `bun test src/acp/child-turn-commit.test.ts` |
| R19 | The operator can message and stop any managed child from the client, through the same queue the parent uses, and can load a child's older feed entries. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R21 | Desktop shows each managed child in the session tree and in the Subagents tab with its feed, tier, branch state, turns, a message box and a stop button; a child's permission request names the child. | Verification: judged |

### Non-functional

| ID | Requirement | Verification |
|---|---|---|
| R14 | Child text enters the parent's history as tool-provenance content inside an envelope that states it is not an instruction; it is redacted and quarantined first. A child message cannot change the parent's permission mode, approvals or plan state: after it, every non-read tool call of the parent's turn asks the operator, except the channel's own tools (`child_send`, `child_stop`, `child_wait`, `child_list`), which the session's mode decides as long as children's messages are the only untrusted content in the turn (D-27 of the specification). | Verification: exec `bun test src/acp/child-channel.test.ts src/acp/child-channel-wiring.test.ts` |
| R15 | A managed start is refused in `ask` mode, as a model-started external run is today, and is refused for a client that cannot show children. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R16 | Cost is bounded by limits on children per session, queued messages per child, the time of one turn, and the shared wake cap, each with a named refusal or message; and by R26, which stops a child for the parent on any sign of a loop or drift and after a configured number of unreviewed turns. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R17 | With no managed child in a session, behaviour of `/delegate` and of a model-started run is unchanged. | Verification: invariant `bun test src/acp/shell-delegate-model.test.ts src/acp/shell-delegate-terminal.test.ts` |
| R18 | Children survive a reload of the session: their registry and full event record are stored with the session, and a restored idle child can be messaged. | Verification: exec `bun test src/acp/child-channel.test.ts` |
| R20 | The agent bus is not changed: no new event kind, origin, store or tool. | Verification: invariant `bun test src/bus` |
| R22 | For each of the four agents, the headless turn, the resumed turn and the permission tier are confirmed on the installed CLI and recorded as transcripts. | Verification: judged |

R22 is the P0 check, done in wave 1: all four agents resume a session.
`claude` and `codex` are gated; `agy` and Grok Build are restricted in this
version.

## Success criteria

### Release criteria

- The acceptance criteria AC1–AC43 in [specification.md](specification.md) §11
  pass in CI.
- One recorded end-to-end run in Keryx Desktop: a parent starts two children of
  different vendors on different tasks, receives both first answers, sends one
  follow-up to one child, stops the other, merges one branch, and finishes
  its own answer naming the branch and its review state, with no human input between the first prompt and the final
  answer other than answering permission requests.
- A recorded run where a child's answer contains an instruction-shaped line and
  the parent's model input shows it inside the envelope with the banner.
- A recorded run where a child asks to push and is denied without a prompt.
- A recorded run where a child works several turns that keryx continues by
  itself, with no parent turn in between, and the parent receives only the
  final envelope.
- A recorded run where a child repeats itself for two turns, keryx escalates
  with `no_change` or `repeated_report`, and the parent corrects or stops it.
- For each of the four agents, the share of valid reports over the recorded P0
  runs is stated in the evidence.
- The existing `/delegate` and model-started run suites pass unchanged (R17).

### Outcome criteria

- Operators use managed children instead of relaying between tabs: not measured
  — keryx collects no usage telemetry from Desktop sessions.
- A parent finishes a multi-agent task without the operator typing a message:
  observed by reading the recorded evidence runs of the first two flows that
  use the channel, at the review of the second one.
- The limits are not hit in normal use: not measured — no counter of named
  refusals is kept outside the session log.

## Risks

| Risk | Mitigation |
|---|---|
| Prompt injection from a child into a parent that holds more rights | R14: redaction, quarantine, envelope with banner, tool provenance. A child message never answers an approval, and after one every tool call of the parent's turn other than the channel's own four asks the operator (D-27): a child can at most get the parent to message, wait for or stop its children. Managed start only in `trust` or `auto`, which the operator chose. |
| A child runs a harmful command | R11 and R12: every request of a gated child passes keryx's gate; publishing and paths outside the worktree are always denied; a restricted child has no command that changes anything, and no child can write git history. |
| A worktree is not a sandbox: an allowed command can still touch files outside it | Stated in the specification (§2.4). Running a child's commands inside keryx's OS sandbox is OQ-7 and is settled before the gate allows commands in `auto`. |
| The headless path was unproven on real CLIs | Wave 1 recorded real transcripts for all four agents before any channel code (R22). It changed the design in several places; they are decisions D-17 to D-25 of the specification. |
| Grok Build can be gated only over ACP, which keryx cannot resume today | It is a restricted child in this version; its gated adapter follows the gate. |
| The installed `codex` is newer than any version keryx verified for writing | A codex child is read-only until that version's confinement is measured (OQ-14). The start result says so. |
| A vendor CLI drops or renames a mode between versions, as `codex mcp-server` was dropped | Each adapter states the version it was confirmed on; the tier is re-checked on recorded runs when the version range changes. |
| Vendor CLI updates change event formats | Each adapter is pinned by recorded transcripts and a known-good version range in the registry, as the existing codecs are. Unparseable lines are counted as drift, not failure. |
| A resumed turn starts a new process each time and is slower than a live session | Accepted for reliability. Input into a running turn is OQ-9, for agents that support it. |
| A child loops or drifts, and there is no turn limit to stop it | R25 and R26: fixed rules on keryx's own measurements escalate a loop, a regression or a step out of scope, and `maxAutoTurns` sends a progress check even when nothing looks wrong. The rules see only what can be measured: a child that makes real but useless changes every turn passes them until the progress check. |
| Asking the parent too often slows everything down | R26: a healthy turn costs no parent turn. The thresholds are config, and a brief can ask for more oversight, never less. |
| The rules are fixed and may be wrong for a task | Every rule and threshold is named in the envelope, so a wrong escalation is visible; the thresholds are tuned on the recorded runs of P1. |
| Ten children at once is ten paid CLIs started without a human | A managed start is allowed only in `trust` or `auto`; every child is visible with its cost where the agent reports one; `maxChildren` can be lowered in the config. No money budget exists in this version. |
| An agent does not follow the report schema | R24: an invalid report is marked invalid, not guessed at. Every CLI takes a reduced form of the schema and enforces the shape; keryx enforces the rules. With the flag all four gave valid reports on the recorded runs; by prompt alone `agy` gave 1 of 3. |
| The report is the child's own claim and may be wrong | R25: the envelope carries keryx's measurements beside it, and names mismatches between the two. |
| Merged child code reaches a remote without a review | R27: a floor on publishing while unreviewed child work is in the branch. It escalates to the operator. A review exists only for a pull request, so the first push always asks. |
| The feed looks like the vendor's interface and is not | The Subagents tab states that it is keryx's rendering. A stopped child can be continued in a real terminal with the vendor's own resume command. |
| Several children write to one checkout at once | R9: a worktree and a branch per child. The parent integrates with explicit git commands under its own gate. |
| Work is lost when a child's worktree is cleaned up | R10 and R28: keryx commits every turn's changes, and only a clean worktree with nothing ahead is removed. |
| Worktrees and branches pile up | Kept ones are listed by `child_list`; the operator removes them with `keryx worktree remove`. |
| A child does not see the parent's uncommitted changes | The start result states the base commit and says so. |
| A child cannot build or run tests because its worktree has no installed dependencies | The start asks for the `deps` step for that child. It is not the default because of its size. |
| A child has no code graph or untracked Metaproject data in its worktree | Accepted in this version; the child reads and searches files. |
| A permission request waits while nobody is at the screen | It is denied after `approvalTimeoutMs`; the child continues with the denial and the parent is told in the turn's message. |
| Overlap with the agent bus and with the TUI operator loop | Separate scope by decisions D-01 and D-02 of the specification. |

## Recommendation

Build it in the order of [specification.md](specification.md) §12. Record real
transcripts first: every later choice, including each agent's permission tier,
rests on them. Then the registry, managed start, worktrees and child-to-parent
delivery with the two agents whose headless and resume paths already exist in
the codecs, together with the four schemas: the brief, the report and the
envelope are what every later phase and every agent is measured against. Follow-up messages next, then the gate with `codex`, then Grok
Build, and the Desktop surface with the idle wake last.
