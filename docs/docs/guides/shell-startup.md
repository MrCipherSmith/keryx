# Diagnose shell startup

Startup diagnostics are opt-in and separate from `--debug` session recording.
Use a runtime containing the startup trace feature (PR #1035):

```bash
KERYX_SHELL_STARTUP_TRACE=/tmp/keryx-startup.jsonl keryx shell
# Development checkout with Bun and dependencies installed:
KERYX_SHELL_STARTUP_TRACE=/tmp/keryx-startup.jsonl bun src/cli.ts shell
```

The destination's parent directory must exist. Records append; use a new file
for separate runs. Unset the variable to disable diagnostics: no tracing timer
or file output is created. An unwritable destination emits a warning rather
than preventing startup.

## Read the JSONL records

Each completed scope appends one JSON object per line:

| Field | Meaning |
|---|---|
| `scope` | `hooks.build`, `shell.make-agent-deps`, or `tui.loading` |
| `pid` | Process id |
| `durationMs` | Scope wall-clock time, not CPU time |
| `stages[].stage` | Checkpoint, such as `orientation` or `tools-mcp-and-config` |
| `stages[].durationMs` | Time since the previous mark or scope start |
| `stages[].elapsedMs` | Time since scope start |
| `eventLoop.maxLagMs` | Maximum observed timer lateness, with a 25 ms cadence |
| `eventLoop.samples` | Number of timer callbacks observed |

Marks and completion also check for overdue timers before a callback fires.
Lateness is not a task's duration and does not establish why animation stopped.
Compare the largest incremental stages with timer lateness: slow asynchronous
work need not block rendering. Scopes overlap; do not add their totals. They do
not cover all process startup time. The interval after the last mark is in the
total, not a separate stage. Low sample counts do not prove responsiveness.

Records contain timing metadata, not prompts or session content. New files
request mode `0600`; existing permissions are unchanged. Keep traces local.
Orientation reuses one Git status result per preparation, not across launches.
Failed freshness checks remain unknown. Compare cold and warm runs separately;
no fixed speedup or complete animation-stall fix is guaranteed.

## Continuous Shell and review diagnostics

Separately from the opt-in startup trace, every new Shell session writes a
continuous journal, including when running a review. Use `/diag` to see its
path and any write failure. The path is
`<runtime.cacheDir>/diagnostics/<shell-session-id>.events.ndjson`; this internal
Shell ID can differ from the saved conversation ID.

Each `keryx acp` process (Keryx Desktop, or an editor over ACP) writes the same
kind of journal, `diagnostics/acp-<id>.events.ndjson` in the keryx config
directory, for all the sessions it serves. It does not print the path: look for
the newest `acp-*` file; its `session.start` and `snapshot` rows hold the
process id. Files of `acp-*` processes not written to for 14 days are removed when
a `keryx acp` process starts; copy a file you want to keep. There, `session.save_refused` is written for each turn that was not
saved.

The journal records call start, stage and completion events, active-call
snapshots every 30 seconds, and Work modal opening, painting, layout, closing
and errors. Work measurements contain counts, dimensions and flags, not item
labels or results. It does not record prompts, responses or file contents.

Each agent turn is journaled too, at a coarse grain: `turn.begin`, a
`turn.phase` row when a batch of parallel subagents starts and settles and when
a tool batch ends (with the turn id and the batch id `r<round>`), and
`turn.end` with the phase the turn's work ended in and its outcome:
`completed`, `interrupted`, `provider-error` or `error`. These rows,
`turn.stall` and the `session.*` rows below name the saved conversation; a
`call.begin` row names its turn. The finer steps (model request and its end, a
call's execution, result shown, output persisted, result accepted into history)
stay in memory and appear in a diagnostics dump, with each open turn's own last
20 steps, so the turn trace adds no row per tool call. Snapshots list open
turns with the phase each is in, and the saved conversations whose lease this
process has lost. A turn that stays more than 10 minutes in a step that should
take milliseconds, or keeps waiting on its own tool calls after none of them is
in flight, is written as `turn.stall` with a diagnostics dump; a turn waiting
on the operator (the round-limit question, a hook's approval card, a reviewer's
question) gets 30 minutes, and the wait for background tasks has its own limit.
A turn is reported at most three times per phase. `session.lease_lost`,
`session.save_refused` (once per loss) and `session.detached.output_skipped`
mark the moment this Shell stopped saving the conversation.

When another shell takes the session over, this one never writes to it again.
Messages it had not saved yet, results of subagents that had already finished
included, go to a new session, as does everything sent afterwards. The Shell
prints that session's id once; continue it with `keryx shell -r <id>` after
leaving this Shell. Its title ends with "(unsaved turns)", and
`session.unsaved_copied` is journaled. Nothing is created when every message
was already saved. If the new session cannot be written, an operator message is
answered with a "Not saved" notice (a shell command such as `/new` is not).
Subagents still running at that moment are stopped. Output that a tool result
only refers to by file is not copied. Keryx Desktop does not make this copy: it
reports the lost session as an error.

Files are private to the owner and rotate at 1 MB, retaining one `.1` copy.
A write failure warns without stopping the review. A blocked event loop also
stops periodic snapshots: inspect the last persisted events, not an assumed
heartbeat. Restart an older Shell to enable this journal.
