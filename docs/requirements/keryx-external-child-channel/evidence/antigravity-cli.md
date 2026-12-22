# Evidence: `antigravity-cli` (lane 1B)

Recorded 2026-12-07 on macOS, **agy 1.5.15**, keryx 0.4.69. Scratch git
repositories outside this project. Argv from
`src/harness/external/codec/antigravity-cli.ts` (`buildAntigravityArgv`,
`buildAntigravityResumeArgv`), plus one flag where named. Redacted
transcripts: `fixtures/external/live/antigravity-cli/2026-12-07/`; the argv of
each is in `child-channel.versions.json` there.

## Headless turn and resume

| Run | Argv | Result | Fixture |
|---|---|---|---|
| Turn 1 | `buildAntigravityArgv`, `worktree-write` (no `--sandbox`) | exit 0, `SUCCESS`; `write_file` created `notes.txt` with no approval; `init.conversation_id` read | `launch-auto-mode.stream.jsonl` |
| Turn 2 | `buildAntigravityResumeArgv(conversationId, …)`, same cwd | exit 0; named the code word from turn 1; `init.cwd` is the same directory; appended to `notes.txt` | `resume-auto-mode-commands.stream.jsonl` |

**Resume works, in the same directory.** `antigravity-cli` can be a managed
child. Four more turns resumed the same conversation with other flags; all
kept the directory.

## OQ-6: what print mode does without an approval

**Since agy 1.5.7, headless `-p` runs start in Auto mode.** agy's changelog
says: "sessions with no saved mode, including headless `-p` runs, now start in
Auto". Auto approves edits in the workspace and runs commands in agy's own
terminal sandbox. It asks only before a command that would leave that sandbox,
and an AI review can clear even that. `init.permission_mode` still reads
`request-review` in every mode, so it tells nothing.

| Flags (on the codec's argv) | Edit in the workspace | `python3 -c …` | `touch` | Fixture |
|---|---|---|---|---|
| none (codec `worktree-write`) | ran | **ran, no approval** | — | `resume-auto-mode-commands` |
| `--sandbox` (codec `read-only`) | ran | **ran, no approval** | **ran, no approval** | `resume-sandbox-flag-commands` |
| `--sandbox --settings '{"agentMode":""}'` (Default mode) | **denied**; the turn **ended** at it | — | — | `resume-default-mode-denied` |
| `--sandbox --mode accept-edits` | ran | **denied**; the turn **ended** at it | — | `resume-accept-edits-command-denied`, `resume-accept-edits-edit` |

- `git add` failed under Auto with `.git/index.lock: Operation not permitted`:
  agy's terminal sandbox keeps `.git` read-only.
- A denial does not leave the turn `WAITING`. The run ends at once with exit 0,
  `status: "SUCCESS"`, and `result.denied_actions` (for example
  `[{"action":"command","display_name":"Bash"}]`). The response is empty or
  partial. In Default mode stderr says the permission "headless mode cannot
  prompt for" was auto-denied and suggests a `permissions.allow` rule.
- **There is no way to hand a request to keryx in print mode.** Nothing on the
  wire asks; agy decides by itself. `agy acp` is a separate ACP server with
  permission requests, but it was not probed.

**Tier: `restricted`**, and only with `--mode accept-edits`: edits allowed,
every command denied, and the turn ends with `denied_actions`, which the adapter
maps to a `blocked` message. **The codec's argv today, both shapes, gives an
unrestricted agent:** it edits and runs commands with no approval.

### Outside this package: the existing read-only agy run is not read-only

`keryx agents external run antigravity-cli` with `sandbox: read-only` builds
the `--sandbox` shape. On agy 1.5.15 that shape wrote a file and ran
`python3` and `touch` unasked (`resume-sandbox-flag-commands.stream.jsonl`).
The 2026-09-28 recording on agy 1.2.12 (`tool-denied.stream.jsonl`) showed
`run_command` auto-denied. agy's default changed between the two versions.
The registry entry's `knownGoodRange: { min: "1.2.12" }` has no ceiling, so
this version is accepted today. This needs its own fix: pin `--mode`, or cap
the version.

## A stalled print run

The first prompt-only OQ-12 attempt produced `user_input` and then nothing for
about 18 minutes. That is past `--print-timeout 240s` and past a SIGTERM sent at
300 s. It ended `status: "ERROR"`, `error: "interrupted"`. The two resumes after
it ended at once with `context canceled` and an empty `conversation_id`
(`print-stall-interrupted.*`). A later rerun in a fresh repository
worked. Cause unknown: one stalled turn in 15 agy runs. The adapter cannot rely
on `--print-timeout` or SIGTERM alone to end a turn.

## OQ-12: report validity (3 turns each: brief, `continue`, `wrap_up`)

agy 1.5.15 has **`--json-schema`** ("JSON schema string or path …; for
stream-json, only applicable to the final result"). The codec does not pass it
yet.

| Mode | Valid | Notes |
|---|---|---|
| `--json-schema <inline report schema>`, with `allOf` kept | **3/3** by `result.structured_output` | `result.response` is prose followed by a fenced JSON: 1/3 strictly valid, 3/3 if the last JSON block is extracted. In turns 1 and 2 the prose JSON said `IN_PROGRESS` while `structured_output` said `DONE`: agy finished the work to produce the structured result. The adapter must read `structured_output`, never the text (`json-schema-report.stream.jsonl`). |
| Contract in the prompt only (rerun) | **1/3 strict, 3/3 lenient** | Turns 1 and 2 put prose before a fenced JSON; turn 3 was JSON only. |
| Contract in the prompt only (first attempt) | 0/3 | The stall above; no turn produced text. Counted as a CLI failure, not a contract failure. |

Validation used keryx's `validateJson`, with `maxLength` checked separately:
no violation.
