# ADR-0003: An audit journal of the assistant chat's shell commands

- **Status:** Accepted (2026-12-20), assistant v2 P4 slice 1; owner decisions on refused commands and subagents 2026-12-20
- **Scope:** `src/assistant/shell-audit.ts`, `src/acp/assistant-shell-audit.ts`, `src/acp/server.ts` (the shell audit
  journal per connection, `askPermissionFor`'s `cardRaised`, the turn io's tap), `src/harness/tool/builtin/shell-exec-tool.ts`
  and `interactive-tools.ts` (`ShellRunFacts`), `src/commands/assistant.ts` (`keryx assistant audit`)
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

One record per `shell_exec` call of the chat's own turn that was let run or refused on a card:

| Field | Source |
|---|---|
| `command` | the call's `command`, through `redactSensitiveText` (the security facade), clipped to 4000 characters |
| `cwd` | the `shell_exec` tool's working directory (the chat's workspace) |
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
claim), it is read again at the end and the end line carries the settled card. With the registry off
(`KERYX_REQUEST_REGISTRY=0`) only `requestId` is recorded.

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

### Out of scope / limits

- **Subagents (this slice).** A `spawn_subagent` child's `shell_exec` is approved through this turn's gate
  (`meta.subagent`) but its result goes to the child's own io, so the tap cannot pair it and leaves it out. Auditing it
  needs the child's io tapped too: the next P4 slice (owner decision 2026-12-20, below).
- **Refused before a card.** A call `/plan` (read-only) or a policy hook denies before any approval is not recorded:
  nothing was asked and nothing ran.
- **Background tasks.** A command left running records `status: running` and its `taskId`; its later end (through
  `shell_job_output` / the drain) is not followed. `shell_job_kill` and `shell_task_*` calls are not audited.
- **`project`** is a reading of the command text; a command that changes directory any other way is listed under `cwd`.

## `keryx assistant audit`

`keryx assistant audit [--since <iso|30m|24h|7d|2w>] [--project <folder|name>] [--json]` reads the journal and lists
records newest first. `--since` takes an ISO date or time or a duration back from now; `--project` a folder (the
record's `project` or `cwd` is it or inside it) or a bare name (the project folder's name). Text: one block per command
(start time, result, approval, duration, output size, folder, command); `--json`: `{records, problems}`, each record with
its `end.outputBytes` and redacted `end.outputTail`. Unreadable lines are reported as problems, not hidden.

## Owner decisions (2026-12-20)

- **Refused commands stay in the journal.** A command the owner refused on its card is recorded (a `start` and an `end`
  with status `refused`), although AV-4.3 names only the commands the chat runs: a refusal is part of what the owner
  reviews when Q2 is revisited. No longer provisional.
- **A subagent's `shell_exec` is audited in the next P4 slice**, as a separate small PR after this one (see "Next
  slices"). This slice keeps leaving it out.

## Next slices

1. **Subagents' `shell_exec` (P4 slice 2).** Tap the io a `spawn_subagent` child runs with in the assistant chat, so a
   child's command is recorded like the chat's own: same journal, same two lines, with the parent's session and the
   subagent named on the record (and its approval: the parent's mode, or the card the parent's gate raised for it,
   `meta.subagent`). Project sessions stay out.

## Open questions (conservative choice taken)

- **Tail size.** 2000 characters; enough to see an error, small enough to keep the journal small. No per-line cap
  beyond that.
- **Retention.** No rotation or expiry; the journal grows by about 3 KB per command at most.
- **Task follow-ups** (a background task's later end, `shell_job_kill`) are the next gap after the subagent slice if
  Q2 is revisited with this journal as evidence.
