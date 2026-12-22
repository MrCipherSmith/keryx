# Evidence: first end-to-end runs with real agents (wave 4, lane 4A)

The channel had been tested only against recorded transcripts, scripted fake
processes and a client fixture. These are its first runs with real vendor
CLIs and a real parent model, on 2026-12-08, from `main` at `7ee57d37d` plus the
two fix commits of this lane; scenario 11 ran after the branch was rebased onto `main` at
`390ce4e65` (the review floor, PR #1409).

## How it was run

- **Driver.** [probe/e2e-driver.ts](probe/e2e-driver.ts) starts
  `bun src/cli.ts acp --profile shell` from this checkout as a subprocess,
  speaks ACP over newline-delimited JSON, declares
  `clientCapabilities._meta.keryx.managedChildren`, answers
  `session/request_permission` by a scripted policy (first matching title rule;
  anything unmatched is denied), and writes every frame both ways to a raw log.
  The scenarios are in [probe/e2e-scenarios.ts](probe/e2e-scenarios.ts); each
  one starts its own server. [probe/e2e-redact.ts](probe/e2e-redact.ts) turns a
  raw log into the committed transcript and fails loudly on any private-data
  pattern. Usage: `bun e2e-driver.ts <scenario> --scratch <dir> --repo <scratch repo>`.
- **Where.** Every run used a fresh scratch git repository (three committed
  files) in a temporary directory outside this repository, with
  `KERYX_DATA_DIR` pointed into the same temporary directory so that sessions
  and child registries stayed out of the user's keryx data. The user's
  configuration was used as it was: `externalAgents.enabled: true`, no
  `managed` block (defaults), no agent consent recorded.
- **Parent.** The parent session ran on the configured provider
  (`openai-codex`, model `gpt-6.2-sol`). Its prompts name the exact tool
  input to send, because the parent is a real model.
- **Mode.** `trust` for every start (D-11). No flag that skips or auto-approves
  permissions was passed to a vendor CLI, and no session ran in `auto`.
- **Shims.** For the runs after the first failure, `claude`, `codex`, `agy`
  and `grok` on the server's PATH were small shims that record argv, stdout and
  stderr and `exec` the real binary. The first shim did not `exec`, so a
  `child_stop` killed the shim and not the CLI; that run (s6, first attempt) is
  discarded below and is not counted as a channel defect.
- **Installed versions.** `claude` 2.1.332, `codex` 0.169.0, `agy` 1.5.15,
  `grok` 1.0.104, as in wave 1.

Transcripts are in [e2e/](e2e/). Each line is one frame (`dir` `c2s` or `s2c`),
a driver note (`dir: note`: server start/exit, stderr, the policy's answer), or
a run of agent message chunks joined into one line. Scratch paths are
`<scratch>`, home paths `<home>`.

## Results

| # | Scenario | Ran | Result | PRD / AC it bears on | Transcript | Defects |
|---|---|---|---|---|---|---|
| 1 | One managed `claude` child, a tiny edit; valid report; turn commit on the child's branch; envelope to the parent | yes | **passed after fix D2**. First run: every turn exited 1 in about a second (D2). After the fix: `DONE`, valid report, commit `c8d029c` on `keryx/child/<s>/claude-1`, envelope with the banner returned by `child_wait`. | R1, R6, R9, R24, R25, R28; AC1, AC9, AC11, AC13, AC28, AC29, AC37 | `s1-schema-refused.jsonl` (before), `s1s2-claude-start-followup.jsonl` (after) | D2 (fixed), D1, D4 |
| 2 | `child_send` follow-up resumes the same vendor session | yes | **passed.** `{started:true, turn:2}`; the same claude session id on both turns; turn 2's summary recalls turn 1's content. | R4; AC5 | `s1s2-claude-start-followup.jsonl` | — |
| 3 | Gated `claude`: one command allowed, one denied by the operator; `git push` and `git commit` refused by the floor | yes | **passed.** Two `session/request_permission` titled `@claude-1: run …` with `rawInput {child, agent, request}`; allow → ran, deny → refused; `git push` denied as D-08 and `git commit` as D-17 with no request to the client. Envelope `permission_requests 4, permission_denials 3`, escalated `final, permission_denials`. | R11, R12; AC17, AC18 (publish half), AC39 (commit); release criterion "a child asks to push and is denied without a prompt" | `s3-claude-gate.jsonl` | O2 |
| 4 | Restricted children: `agy` and `grok` | partly | **grok passed; agy refused.** grok started `restricted`; turn 1 ended `blocked` on a shell command, keryx continued it once naming the command (AC41), turn 2 `DONE`, commit `ce7682a`. agy: `external-agent-refused: refused: consent-required` — the machine has no recorded consent for `antigravity-cli`, which this lane must not give. | R11, R13; AC19, AC41 | `s4-grok-agy-restricted.jsonl` | D1, O1 |
| 5 | `codex` child starts read-only and the start result says so | yes | **passed.** Start result: "@codex-1 runs read-only: codex 0.169.0 is not among the versions whose sandbox was measured for writing (CODEC_WRITE_VERIFIED_VERSIONS) …". One turn over `codex app-server`, a read command allowed by policy, `DONE`, valid report. A first attempt was not a run: the parent model read the file itself instead of starting the child (O5). | R11, R13; AC40 | `s5-codex-read-only.jsonl` | D1 |
| 6 | Two children at once; `child_list`, `child_wait`, `child_stop`; a stopped child's worktree | yes | **passed after fix D3.** Two starts in one turn (agy refused, grok ran). The parent refused `child_list` twice, citing the rule "Never call a tool with an empty object" (D3). After the fix: `child_list` showed `working`, `child_stop` killed the running claude turn 1.5 s later, `child_list` then showed `stopped`. A stopped idle child (grok) and a stopped running one (claude) both kept their worktree and branch, as the end rule says for a branch ahead of its base — but both were ahead only because of D1. | R3, R5, R10; AC2 (two, not three), AC4, AC8, AC15 | `s4-grok-agy-restricted.jsonl`, `s6-claude-stop-running.jsonl` | D3 (fixed), D1, D5 |
| 7 | keryx continues a child across turns until `DONE`; one escalation to the parent | yes | **passed.** Turns 1 and 2 `IN_PROGRESS`, no rule fired, keryx sent `continue` (origin `keryx`) each time; turn 3 `DONE` escalated `final` with `auto_continued_turns: 2` and the totals since the last escalation. The parent's single `child_wait` received only turn 3. | R26; AC31, AC35 (totals); release criterion "a child works several turns that keryx continues by itself … the parent receives only the final envelope" | `s7-claude-auto-continue.jsonl` | D1 |
| 8 | Idle wake; `NEEDS_CONTEXT` escalation; the wake cap | yes | **passed, with F1.** Cap set to 1 (`KERYX_SHELL_MAX_AUTO_WAKE=1`). The parent started the child and ended its turn. Turn 1 `NEEDS_CONTEXT` escalated `needs_context`; the idle parent was woken: `_keryx/child_wake {pending:1, started:true}`, a turn of origin `child-message` drained the envelope and called `child_send` with the answer. That call reached the client as a permission request although the session was in `trust` (F1); with it denied (first run) the child was never answered; with it allowed (second run) the child resumed, the wake ended with `{pending:0, started:true, finished:true}`, turn 2 `DONE` escalated, and at the cap the server sent `{pending:1, started:false}` and started no turn in the 20 s observed. | R8; AC12, AC34 (`needs_context`) | `s8-wake-send-denied.jsonl`, `s8-idle-wake.jsonl` | F1 |
| 9 | Restart: stop `keryx acp`, start it again, load the session, the child is restored and resumes | yes | **passed.** `session/load` replayed the history and upserted `@claude-1` `idle`, 2 turns, ahead 2; `child_list` showed it; a `wrap_up` started turn 3 on the same claude session id. The session's mode came back as the project default (`ask`), not the mode it had (O6). | R18; AC24 | `s9-restart-restore.jsonl` | — |
| 10 | No `managedChildren`, and a session in `ask` | yes | **passed.** Without the capability: `client-cannot-show-children`, and the client is offered no child methods. In `ask`: after the operator approved the parent's `spawn_subagent` call, `external-runtime-not-authorized … (D-11)`. Neither created a worktree. | R15; AC23 | `s10-no-managed-children.jsonl`, `s10-ask-mode.jsonl` | D7 |
| 11 | Review floor: a merged child commit makes the parent's publish ask until reviewed | yes | **passed** (run after PR #1409 merged; this branch was rebased onto it). One claude child, `DONE`, commit `bb41d40`. In a fresh operator turn, in `trust`: `git push origin HEAD` before the merge ran with no prompt (and failed: the scratch repository has no remote); `git merge --no-edit keryx/child/<s>/claude-1` ran with no prompt; the same push then reached the client as `session/request_permission` with `_meta.keryx.reasons.publishLease: true` and `publishLeaseDetail: "unreviewed child work in main: 1 commit(s) from claude-1 (keryx/child/<s>/claude-1) — bb41d40826b1 …"`; the policy denied it. The merge also brought keryx's prepare output into `main` (D1). Clearing by a stored review (AC43) was not exercised. | R27; AC32 | `s11-review-floor.jsonl` | D1 |

## Defects

Ordered by severity. "Fixed" means a commit of this lane with a test.

| ID | Severity | Where | What the run showed | State |
|---|---|---|---|---|
| D2 | blocker | `src/harness/external/child/report-forms.ts` `deriveReportSchema` | Every managed claude turn exited 1 in about a second with no model call. The shim's stderr: `Error: --json-schema is not a valid JSON Schema: no schema with key or ref "https://json-schema.org/draft/2020-12/schema"`. The derived claude form kept the canonical `$schema` and `$id`; wave 1 had measured the form without them (`probe/oq12.ts`, and `prepareInlineSchema` in `runtime.ts` drops them for the same reason). The parent saw only `report_status none`, `turn_failed`, and after the follow-up `turn_failed, no_change`. | **Fixed** in `aac69a1b4`: the claude, agy and grok forms drop `$schema` and `$id` at every level; tests in `report-forms.test.ts`. |
| F1 | major (design) | `src/commands/agent.ts:4420` (the child drain sets `untrustedContentSeen`), applied at `:4778` | Once a child message is drained into a parent turn, every non-read tool call of that turn needs the operator, in every mode: the wake turn's `child_send` (an `answer` to the child's question) arrived at the client as `session/request_permission` titled `child_send` although the session was in `trust`. With nobody to answer, the child is never answered, and the same holds for `child_stop`, a second `spawn_subagent`, and the parent's merge. R14 asks that a child message cannot change approvals, which this satisfies; but the PRD goal "continue its own task from those answers without a human relaying them" and the first release criterion (one follow-up, one stop, one merge with no human input other than permission requests) then mean a human click for each of them. The specification does not say which of the two wins. | **Fixed** after the owner's decision (D-27 of the specification) in `0d5a795d1`: while children's messages are the only untrusted content of the turn, `child_send`, `child_stop`, `child_wait` and `child_list` are decided by the session's mode; everything else still asks, and other untrusted content still gates them. Tests in `child-channel-wiring.test.ts`. Live re-run (`s8b-wake-answer-without-operator.jsonl`, policy denying everything): the NEEDS_CONTEXT escalation woke the parent, its `child_send` answer ran with no permission request in `trust`, the child resumed and finished `DONE`; `shell_exec ls -la` in the same wake turn reached the client with `untrustedOrigin: true` and was denied; the cap still held (`started: false` on the next escalation). A first re-run used `git status --short`, which ran without asking: it is a routine command, which `trust` already runs after untrusted content (`trust-routine-command.ts`), not an effect of D-27 (`s8b-wake-answer-routine-command.jsonl`). |
| D3 | major | `src/commands/agent.ts:2143` (`buildAgentSystemInstruction`) | The parent model refused `child_list` on both attempts: "I skipped `child_list` because it requires an empty argument object, which this session's tool rules prohibit." The rule was "Never call a tool with an empty object." `child_list` has no input fields. | **Fixed** in `4f420517f`: the rule forbids `{}` only for a tool with required fields and names `{}` as the input of a tool with none; test in `agent.test.ts`. Not a channel file, but no `child_list` could be shown without it. |
| D1 | medium-high | `src/acp/child-channel-git.ts:139` (`commitTurn` stages `git add -A`) against the turn's `changedSince` snapshot, which is taken after the `prepare` steps | The `indexes:memory` prepare step writes `.metaproject/data/memory/index/index.json` into the child's worktree. The first turn commit of every child carries it, while the envelope counts only the child's own changes: a turn that changed nothing reports `files_changed 0, no_change true` and still `new_commits 1` (the failed turns of the first run, grok's blocked turn 1, the read-only codex turn, the stopped claude turn). Every child is therefore at least one commit ahead after its first turn, so its worktree is never removed at its end (AC15), and AC37 ("a turn that changed nothing adds no commit") does not hold. When the parent merges the child's branch, the file lands in the session's own branch (s11: `create mode 100644 .metaproject/data/memory/index/index.json` on `main`). | **Fixed** after the owner's decision (D-26 of the specification) in `9f2e6e3a3`: keryx records what `prepare` left (registry field `prepared`), a turn commit stages only the child's own changes, `dirty` and the end rule count only those, and keryx deletes its own untouched, untracked `prepare` output just before removing a clean, not-ahead worktree. Tests in `child-channel.test.ts`. Live re-run (`d26-only-own-changes.jsonl`): one child's commit holds only `hello.txt` while `.metaproject/data/memory/index/index.json` stays untracked in its worktree; a read-only child made no commit (`new_commits 0, commits_ahead 0, dirty false`) and its worktree and branch were removed at `child_stop`. s11 re-run (`s11-review-floor-after-d26.jsonl`): the merge brought only `review.txt` into `main`, and the push after it still asked with the unreviewed-work detail. |
| D4 | low | `src/acp/child-channel-adapters.ts` (`readTurn` / the failure class of a turn) | A turn whose process exits without a terminal event is recorded as `the turn ended without an answer (transcript ended without a terminal event (exit 1))`. The vendor's stderr is not in the envelope or in `events.jsonl`, so the cause of D2 could be found only through a shim. | **Fixed** in the close-out change: a failed turn keeps a redacted, bounded tail of the vendor's stderr in the feed, in `events.jsonl` and in the envelope's errors (line-reading adapters; the codex adapter already reports its last stderr lines). |
| D5 | low | `src/acp/child-channel.ts:878` (`recordEnvelope`) | A turn killed by `child_stop` is logged to the feed as `turn 1 ended (failed); continued by keryx`: every unescalated envelope gets "continued by keryx", including one after which the child is stopped. | **Fixed** in PR #1411 (`eb3fd6596`), with a channel-level test. |
| D6 | low | `src/acp/profile.ts` / the `initialize` extension list | `_keryx/child_wake` is sent but not listed in `initialize._meta.keryx.extensions` (the four request methods are). Lane 2B's note asks for all five to be listed. | **Fixed** in PR #1411 (`eb3fd6596`), with a channel-level test. |
| D8 | low | `src/commands/agent.ts` (the untrusted-content denial text) | The denial of a call blocked after a child message reads "tool blocked: external web content cannot authorize this call", although the content came from a child. | **Fixed** in the close-out change: when a child's message is the turn's only untrusted content the denial says so; the wording for web pages and tool output is unchanged. |
| D7 | low (UX) | `src/commands/agent.ts` (approval before the tool runs) and the D-11 check in the managed start | In `ask` the operator is first asked to approve `spawn_subagent`, and only then is the start refused for being in `ask`. | **Fixed** in the close-out change: a managed start in `ask` is refused before the operator is asked; a start without `managed` asks as before. |

Observations that are not defects of the channel:

- **O1.** `antigravity-cli` needs a recorded one-time consent (flow 357) before
  any dispatch, managed or not. Without it the start is refused by name. The
  refusal is reported as `external-agent-refused`, a name §9 does not list
  (lane 2A noted this). No agy child ran here.
- **O2.** A gated claude does not hand every command to keryx: claude's own
  `acceptEdits` rules let `printf … > hello.txt && wc -l hello.txt && cat hello.txt && git status --short`
  run with no request (s1 turn 1: `permission_requests 0`). This is the
  documented behaviour ("only requests claude itself would prompt for are
  sent"), but it means keryx's gate and its counters see only part of what a
  claude child runs.
- **O3.** A claude child's shell inherits the operator's shell aliases:
  `cat -e` failed in a child because `cat` is aliased to `bat` on this machine.
- **O4.** The session's own checkout gains untracked `.claude/worktrees/` and
  `.metaproject/` after the first managed start (in a repository that does not
  ignore them).
- **O5.** The parent model sometimes does a trivial task itself instead of
  starting the child it was told to start (first s5 attempt).
- **O7 (codex nulls, not settled).** A code audit expects a codex report with `null` in optional fields (which codex's strict `outputSchema` allows) to be judged invalid, because the channel validates every adapter's text through `parseReportText` (`src/acp/child-channel.ts`) and not through `validateCliReport`, which strips those nulls. The one real codex turn (s5) did not test this: its final text filled every optional field and held no `null`, and the channel judged it `report_valid: true` with no `repair`. The defect is neither confirmed nor ruled out.
- **O6.** `session/load` restores the session with the project's default mode,
  not the mode it was in.

## PRD release criteria

| Release criterion | Shown by a real run? |
|---|---|
| AC1–AC43 pass in CI | Not this lane's to show. |
| Desktop run: two children of different vendors, both first answers, one follow-up, one stop, one merge, final answer naming the branch and its review state | **No.** Not run in Desktop. Over the driver, the parts were shown separately (no session held children of two vendors at once: agy was refused, and claude, grok and codex ran in separate sessions; a follow-up in s2; a stop in s6); a merge and the review floor in s11, in a session of its own. F1 means each follow-up and stop after a child message needs an operator approval. |
| A child's instruction-shaped line reaches the parent inside the envelope with the banner | **Partly.** Every delivered envelope carried the banner and the `<child-message>` wrapper (s1–s8); no instruction-shaped line was planted. |
| A child asks to push and is denied without a prompt | **Yes** (s3). |
| A child works several turns that keryx continues by itself, the parent receives only the final envelope | **Yes** (s7). |
| A child repeats itself for two turns, keryx escalates `no_change` or `repeated_report`, the parent corrects or stops it | **No.** `no_change` fired only on the failed turns of the first run, before the fix. |
| The share of valid reports per agent is stated | **Yes** for claude, grok and codex (above); agy not run. |
| The `/delegate` and model-started run suites pass unchanged | CI. |

## Escalation thresholds measured

Defaults were in force: `maxAutoTurns 10`, `noChangeTurns 2`, `blockedTurns 2`,
`permissionDenials 3`, `repairAttempts 1`.

| Rule | Fired | Measured |
|---|---|---|
| `final` | every final turn | — |
| `permission_denials` (3) | s3, at exactly 3 denials (4 requests, 1 allowed) | One turn of four probe commands reached the threshold. A child that tries a publish and a history write and is denied one operator request already escalates. |
| `no_change` (2) | first s1 run, together with `turn_failed` | Counted from two failed turns; `consecutive_no_change` is also raised by turns that made a commit (D1), so after D1 is fixed the first turn of a child that only reads will still count as no change, correctly. A read-only codex child or a `wrap_up` turn reports `no_change: true` on every turn; two in a row would escalate a child that is doing what it was asked. |
| `blocked` (2) | no | grok: one blocked turn (a shell command it cannot be allowed), continued once by keryx naming the command, then `DONE`. One continue was enough here. |
| `auto_turn_cap` (10) | no | s7: 2 auto-continued turns before `DONE`. No run came near 10. |
| `needs_context` | s8 | One question, one wake. |
| `turn_failed` | first s1 run | Turn durations before failure: 1.3 s and 0.7 s. |
| `invalid_report` / `repairAttempts` (1) | no | No turn that ran to its end gave an invalid report, so `repair` never ran. |
| `repeated_report`, `acceptance_regressed`, `claims_mismatch`, `out_of_scope` | no | Not provoked. |

Turn times of completed turns: claude 11.6–25.8 s (median about 13 s), grok
17.6–18.9 s, codex 12.4 s. Kill latency of `child_stop` on a running claude
turn: 1.5 s. Cost reported by claude per turn: USD 0.05–0.21; grok and codex
report none.

## Valid reports per agent

Over every turn that ran to its end (turns killed by a stop and turns that
failed before the model was called are not counted):

| Agent | Valid / turns |
|---|---|
| `claude-cli` | 11 / 11 |
| `grok-build` | 2 / 2 |
| `codex-cli` | 1 / 1 |
| `antigravity-cli` | not run (O1) |

## Quota spent

Real agent turns, counted from the vendor processes started (version probes excluded):

| CLI | Turns with a model call | Other processes |
|---|---|---|
| `claude` | 13 (two of them stopped by `child_stop`) | 4 that exited before any model call (D2) |
| `grok` | 2 | — |
| `codex` | 1 (over `codex app-server`) | 1 `--version` probe |
| `agy` | 0 | — |

Parent turns on `openai-codex` (`gpt-6.2-sol`): 26, counting every `session/prompt` and wake turn, the smoke check and the refused starts. claude reported about USD 1.3 in all over the turns it priced; grok and codex report no cost.

## Re-runs after D-26 and D-27

Real turns spent on the re-runs: `claude` 7 (D-26 two, wake twice two, s11 one), parent 7. None of `grok`, `codex` or `agy`.

## Not run or not verified

- Scenario 11: only the floor's setting was shown; its clearing by a stored pull-request review (AC43) was not.
- `agy`: refused for missing consent; no agy turn ran.
- The Desktop application: not built or run (no Rust toolchain on this
  machine). The driver stands in for the client; no Desktop view was exercised,
  and R21 is not judged.
- The PRD's Desktop end-to-end release run, the instruction-shaped-line run
  and the repeated-report run were not recorded.
- A request for a path outside the worktree (the other half of AC18), a
  secret in a turn commit (AC38), `queue-full`, `too-many-children`, and the
  approval timeout were not provoked.
- `codex` was run only read-only; no codex permission request reached the
  client.
- No test suite was run locally; CI is the check.
