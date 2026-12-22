# ADR-0003: An audit journal of the assistant chat's shell commands

- **Status:** Accepted (2026-12-20), assistant v2 P4 slice 1; owner decisions on refused commands and subagents 2026-12-20;
  slice 2 (subagents' `shell_exec`) 2026-12-20
- **Scope:** `src/assistant/shell-audit.ts`, `src/acp/assistant-shell-audit.ts`, `src/acp/server.ts` (the shell audit
  journal per connection, `askPermissionFor`'s `cardRaised`, the turn io's tap), `src/harness/tool/builtin/shell-exec-tool.ts`
  and `interactive-tools.ts` (`ShellRunFacts`, slice 2: `SubagentToolObserver`), `spawn-subagent-tool.ts` (slice 2: the
  child reports its calls to `parentGate.observeTool`), `src/commands/assistant.ts` (`keryx assistant audit`)
- **Relates to:** assistant v2 PRD P4 (AV-4.3), owner decision Q2 (2026-12-20: keep the unconfined `shell_exec` in
  trust and auto for the chat, add an audit journal, revisit after the P4 typed-tool inventory), ADR-0001 (the request
  registry, whose journal conventions this follows)

## Context

The assistant chat (`keryx acp --profile assistant`) runs `shell_exec` like any shell session: in `trust` and `auto` a
command the gate allows runs unasked, otherwise the owner answers a card (in Desktop, or through the assistant's
Telegram leg). Afterwards nothing says which commands the chat ran, where, under which mode, who let them run and how
they ended. Q2 keeps the unconfined shell for now on the condition that this becomes reviewable.

## Decision

### What is recorded

One record per `shell_exec` call of the chat's turn (its own, or a subagent's under its gate: slice 2, below) that was
let run or refused on a card:

| Field | Source |
|---|---|
| `command` | the call's `command`, through `redactSensitiveText` (the security facade), clipped to 4000 characters |
| `cwd` | the `shell_exec` tool's working directory (the chat's workspace; a subagent's own folder) |
| `turnId` | the chat turn the command ran in (a subagent's: the turn that spawned it). Slice 2; absent on older records |
| `subagent` | slice 2, a subagent's command only: `{id, label, mode, spawnToolCallId?}`: its worker id (`sub:<n>`, per process), the label the chat gave it, its mode, and the `spawn_subagent` call the client was shown |
| `project` | the folder a leading `cd <dir> &&` / `;` moves to, resolved against `cwd` (`~` expanded), else `cwd`. A best effort for the `--project` filter, not a boundary |
| `mode` | the turn's permission mode when the call was judged (`ask` for a turn Telegram or the Hub started) |
| `approval` | `{via:"mode"}`, or `{via:"card", requestId, recordId?, by?, where?, decision?, at?}` |
| `startedAt` / `endedAt` | when it was let run (the approval) / when its result came back |
| result | `status` (`exited`, `killed`, `timed-out`, `aborted`, `running`, `not-started`, `unknown`, `refused`), `exitCode`, `killReason`, `taskId` |
| output | `outputBytes` (both streams as the tool counted them, else the result's bytes) and `outputTail`: the last 2000 characters, redacted over a 4× wider window first so a secret cut at the window's edge is still matched |

The output is never stored in full.

### Who approved it (the link to the request registry)

A card is a `session/request_permission` the server raised. `askPermissionFor` now reports the client request id of
every card it raised (`cardRaised(tool, input, requestId)`); the tap finds the registry record through
`ClientRequestBridge.states(sessionId, [requestId])`, which keeps answering after the record settled. The record gives
`recordId`, who settled it, where (`desktop`, `telegram`, `hub`, `assistant-chat`, …), when and the decision (slice 5).
The card is read when the command is let run; if it is still `open` then (a race settles its record right after the
claim), it is read again at the end and the end line carries the settled card. (Until ADR-0001 slice 7 removed the
switch, a registry turned off with `KERYX_REQUEST_REGISTRY=0` recorded only `requestId`.)

### Two lines per command (decision)

`{v:1,type:"start",record}` when the command is let run, `{v:1,type:"end",id,end}` when its result comes back, keyed
by a fresh audit id (UUID). Chosen over one line written at the end so that a command that never ends (the process
dies, the turn hangs) is still on record (listed as "no end recorded"), and over rewriting a line, which an append-only
journal cannot do. A card refused by the owner writes both lines at once, the end with status `refused`; nothing ran.
Replay: the first `start` per id and the first `end` per id win; an `end` whose `start` is missing (torn) is skipped
and counted, like every unreadable line.

### The journal

`<keryx config dir>/assistant/journal/shell-audit.jsonl`, beside `requests.jsonl` and `decisions.jsonl`, written
through `appendOwnerOnlyLine` (0600, the directories 0700), one JSON document per line so a torn write damages one
line, read through `readTurnFile` (64 MiB bound). No rotation yet (as ADR-0001).

### Additive, never in the way (decision: no flag)

The journal only listens: the tap wraps the turn io's `onToolCall`, `onAutoApproved`, `requestApproval` and
`onToolResult`, runs each original first and unchanged, and never alters an answer or a result. A write that fails is
reported through `logError` (`acp: shell audit: the journal write failed (…); the command was not affected`) and the
command goes on. Because nothing it does can change what runs, it ships on, with no switch.

### Where it hooks (decision)

The ACP turn io, not the tool and not the agent loop. The io is where the approval outcome (mode or card, and the card's
client request id) and the result meet for one call, and the server builds it per profile, so only the `assistant`
profile's connections construct a journal: project sessions (the `shell` profile) and the TUI shell are not audited.
Calls are paired the way `agent-io.ts` pairs them (its F-3 note): by tool name and the exact argument string, oldest
first; an approval that arrives before its `onToolCall` (the untrusted-content gate) opens the entry, which the call
then adopts.

`shell_exec` results carry the facts as a structured `shellRun` field (`ShellRunFacts`) set at each of the tool's
return sites, so nothing parses the output's words. The model never sees the field; a result without it (a tool that
threw, a test runner) is recorded `unknown` when it is an error, else `exited` without a code.

### Subagents (slice 2, decision)

A `general` subagent the chat spawns runs under the chat's gate: its asks reach the chat's io (`requestApproval`,
`onAutoApproved`) marked `meta.subagent`, but its own `onToolCall` / `onToolResult` go to the child's io, which
`spawn_subagent` builds. Slice 1 therefore left them out. Slice 2 closes that:

- The parent gate a child receives (`InteractiveToolContext.parentGate`) has an optional `observeTool`
  (`SubagentToolObserver`). A child under the gate reports every tool call and result to it with who it is
  (`SubagentIdentity`: worker id, label, mode, folder, the host's `spawn_subagent` call id), before its own
  `closed` check, so a call an abandoned child still makes is heard too. A throwing observer is swallowed. A child not
  under the gate (`read_only`, `review`, a host-built roster) never reports: it has no `shell_exec`.
- The child names itself on the asks it sends through the gate: `ApprovalMeta.subagentId` and the same on
  `onAutoApproved`'s meta. The tap pairs a subagent's approval with that child's call by id and argument string, so two
  children running the identical command at once cannot swap approvals. Nothing else reads the field.
- In the ACP server (assistant profile only, where the tap exists) the turn's `spawn_subagent` is wrapped
  (`withSubagentToolObserver`) to hand the turn's tap in as `observeTool`, the same way `withHostToolCallId` hands in
  the call id. The server re-wraps its tools every turn; an observer an outer (newer) wrapper already set is kept, so
  the current turn's tap wins.
- The tap keeps the subagents' calls apart from the chat's own (a child's result never closes the chat's call), writes
  the same two lines with `subagent` set and `cwd` the child's folder, and records the approval as the chat's: `mode`
  (the chat's permission mode, which the child shares) or the card the chat's gate raised. A subagent's answer is
  judged like the chat's own: an approval (`true`, or "allow always" `{approved, fingerprint}`) is allowed, anything
  else is recorded `refused`, as the owner decided for the chat's own (see "Allow always on a subagent's card" below).
- Hooked at the gate rather than by wrapping the child's io from outside: the child's io is built inside
  `spawn_subagent`, and the gate is already the one channel the parent hands the child; an observer there adds no new
  path for the child to reach the parent.

Project sessions (the `shell` profile) build no tap, so neither their own nor their subagents' commands are recorded.

### Allow always on a subagent's card (fix, flow 555, owner decision 2026-12-20)

Slice 2 found that `childApprove` (spawn-subagent-tool.ts) let a child's call run only on an answer of exactly `true`.
"Allow always" is the object `{approved: true, fingerprint}` (ACP `allow_always`, and any approver that echoes the
call's fingerprint), so the person allowed the command, it did not run, and the journal recorded it `refused`. The
owner decided to fix it in a separate PR. `childApprove` now hands an approval back as the parent's approver gave it,
and the child's own gate judges it with `isApprovalFor` against the child's call's fingerprint, exactly as the chat's
gate judges the chat's calls: "always" runs the command, an answer naming another call does not, and whatever the
approver remembers for "always" (in ACP the client keeps it) is remembered as for the chat. An answer asked or arriving
after the child was abandoned or aborted is still refused unseen. Calls never offered "always" (a linked project's
`foreignRoot`, escalated calls) are unchanged. The tap now uses one approval rule for the chat and its subagents.
External-runtime children (`runtime.kind = "external"`) run outside keryx's tools and are not audited.

### Out of scope / limits

- **Refused before a card.** A call `/plan` (read-only) or a policy hook denies before any approval is not recorded:
  nothing was asked and nothing ran.
- **Background tasks.** A command left running records `status: running` and its `taskId`; its later end (through
  `shell_job_output` / the drain) is not followed. `shell_job_kill` and `shell_task_*` calls are not audited.
- **`project`** is a reading of the command text; a command that changes directory any other way is listed under `cwd`.

## `keryx assistant audit`

`keryx assistant audit [--since <iso|30m|24h|7d|2w>] [--project <folder|name>] [--from chat|subagent|<label>] [--json]`
reads the journal and lists records newest first. `--since` takes an ISO date or time or a duration back from now;
`--project` a folder (the record's `project` or `cwd` is it or inside it) or a bare name (the project folder's name);
`--from` (slice 2) keeps the chat's own commands (`chat`), every subagent's (`subagent`), or one subagent's (its label
or worker id; the two keywords win over a subagent labelled so). Text: one block per command (start time, result,
approval, duration, output size, folder, command, and for a subagent's `by subagent <label> (<id>, <mode>) from
spawn_subagent call <id> in turn <id>`); `--json`: `{records, problems}`, each record with its `end.outputBytes` and
redacted `end.outputTail`. Unreadable lines are reported as problems, not hidden.

## Owner decisions (2026-12-20)

- **Refused commands stay in the journal.** A command the owner refused on its card is recorded (a `start` and an `end`
  with status `refused`), although AV-4.3 names only the commands the chat runs: a refusal is part of what the owner
  reviews when Q2 is revisited. No longer provisional.
- **A subagent's `shell_exec` is audited in the next P4 slice**, as a separate small PR after this one. Done in slice 2
  ("Subagents", above).

## Next slices

1. ~~**Subagents' `shell_exec` (P4 slice 2).**~~ Done (2026-12-20): see "Subagents (slice 2, decision)".

## Open questions (conservative choice taken)

- **Tail size.** 2000 characters; enough to see an error, small enough to keep the journal small. No per-line cap
  beyond that.
- **Retention.** No rotation or expiry; the journal grows by about 3 KB per command at most.
- **Task follow-ups** (a background task's later end, `shell_job_kill`) are the next gap after the subagent slice if
  Q2 is revisited with this journal as evidence.
- **A subagent's worker id is per process** (`sub:<n>` restarts with the server). The record also keeps the label, the
  spawn call id and the turn id, which together identify the dispatch; a durable dispatch id was not added.
