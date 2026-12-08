# Evidence: Grok Build (`grok`) as a managed child — OQ-5

Lane 1D of [implementation-plan.md](../implementation-plan.md). Settles OQ-5 of
[specification.md](../specification.md) §10, and OQ-12 for Grok Build.

| Field | Value |
|---|---|
| CLI | `grok 1.0.104 (c886b8920efa)`, Homebrew, macOS |
| Recorded | 2026-12-07 |
| Where | A scratch git repository outside this project; ACP probe in a second one |
| Turns spent | 13 model turns: 2 first/resume, 1 resume from another directory, 3 permission, 6 report, 1 ACP. Plus 2 that spent nothing: an argv rejection, and an unknown model that failed before any model call |
| Permission flags passed | None that skip or auto-approve. `--allow` rules (one run), `--trust` (one run; folder trust for the scratch repo's own hook file, it approves no tool call) |
| Transcripts | [`fixtures/external/live/grok-build/2026-12-07/`](../../../../fixtures/external/live/grok-build/2026-12-07/), redacted: scratch paths are `/tmp/grok-probe`, the home directory is `~`, ACP machine ids and the response signature are `<redacted>`, the ACP model catalogue and tips are dropped. Each transcript has a `*.versions.json` with its argv and prompt |

Source of truth: `grok --help`, the docs grok carries inside its own binary
(read with `strings`; quoted below as "embedded docs"), and the recorded
runs. Where they disagree the run wins. xAI's published documents were not
used.

## Verdict

- **Managed child: yes.** A second headless turn resumed the first turn's
  session by id and remembered it (`turn2-resume`). keryx can assign the id
  itself (`-s <uuid>`).
- **Tier of the adapter shipped here (print mode, `grok -p`): `restricted`.**
  A headless print-mode turn cannot hand a permission request to anyone: the
  first call that needs one ends the turn.
- **A `gated` path exists, over ACP, not over print mode.** `grok agent
  --no-leader stdio` speaks the Agent Client Protocol, sends each permission
  request to the client as `session/request_permission` with allow and reject
  options, and resumes a session in a new process with `session/load`
  (`acp-permission-reject`, `acp-session-load`). keryx already has an ACP
  client (`superviseAcpRun`), but it is one-shot and not resumable today, so a
  `gated` Grok Build needs an ACP adapter with `session/load`. That adapter is
  not part of this lane. Only the reject half of the request path was
  exercised: the probe never approves.
- A `PreToolUse` hook is a second, partial path: an outside program sees every
  call and can **deny** it, and the turn goes on. Its **allow** does not
  approve anything, so a hook alone cannot gate a print-mode child
  (`hook-gate`).

## 1. Headless turn and its event stream

Flags, from `grok --help` and every recorded run:

```text
grok -p <prompt> --output-format stream-json [-s <new session uuid>] [-m <model>] [--json-schema '<schema>']
```

- `-p, --single [<PROMPT>]`: one turn, then exit.
- `--output-format` takes `plain`, `json`, `streaming-json` (ACP session
  updates, one per line), `streaming-messages-json` (Anthropic Messages wire
  format) and `stream-json`. `stream-json` is the one used: one event per
  line, switch on `type` then `subtype`.
- `--include-partial-messages` adds chunked `assistant` lines. It is not used:
  without it every `assistant` line is a whole message.
- No stdin input format exists for print mode, so `streamingInput` is false.

Event shapes, all recorded except where marked:

| Event | Shape | Recorded in | Canonical event |
|---|---|---|---|
| start | `{"type":"system","subtype":"init","apiKeySource":"login","cwd":…,"session_id":…,"model":"grok-4.7","permissionMode":"default"}` | every run | `child_started { sessionRef: session_id }` |
| prompt echo | `{"type":"user","message":{"role":"user","content":[{"type":"text","text":…}]},"session_id":…}` | every run | none (recognised) |
| assistant text | `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":…}]},"session_id":…[,"timestamp_ms"]}`. One whole message; text before and after a tool call are separate lines | every run | `assistant_text` |
| reasoning | `{"type":"thinking","subtype":"delta","text":…}` then `{"type":"thinking","subtype":"completed"}` | `allow-rules`, `hook-gate`, `report-*` | `thinking`; `completed` recognised, unmapped |
| tool call | `{"type":"tool_call","subtype":"started","call_id":…,"tool_call":{<key>:{"args"…}}}`. `<key>` is `shellToolCall` (`args.command`, `args.description`), `readToolCall` (`args.path`, `args.limit`) or `function` (`name`, `arguments` as a JSON **string**: `search_replace`, `write`) | `allow-rules`, `hook-gate`, `report-*` | `tool_call` |
| tool result | the same line with `subtype":"completed"` and `tool_call.<key>.result`: `success`, `failure` (shell, non-zero exit), `spawnError {command, error}` (refused or not started) or `error` (a list of content blocks for a function) | same | `tool_result` |
| usage | inside `result`: `usage: {inputTokens (uncached), outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens}` | every finished run | `usage`, input = uncached + cache read + cache write |
| cost | **absent** from every recorded stream-json `result`. The embedded docs put `total_cost_usd` only on `streaming-messages-json`, and only when the server reports a complete cost. ACP's prompt result carries `costUsdTicks` (recorded) | — | none: `reportsCost: false` |
| end | `{"type":"result","subtype":"success","duration_ms":…,"is_error":false,"result":…,"session_id":…,"request_id":…,"usage":{…}[,"structured_output":{…}]}` | every finished run | `usage`, then `child_finished` |
| retry | `{"type":"retry","subtype":"starting","attempt":n,"is_resume":false}` — embedded docs only, **not recorded** | — | `retry` |
| failure, as a result | `subtype` `error`, `error_max_turns`, `error_during_execution` or `error_max_structured_output_retries`, `is_error: true`, `errors[]` — embedded docs only, **not recorded** | — | `child_failed` |
| failure, without a result | the stream stops, the error is on stderr. Unknown model: `init`, then `Error: Couldn't set model …` on stderr, exit 1 (`unknown-model`). Unknown flag: nothing on stdout, a clap usage error on stderr, exit 2 (`argv-rejected`) | recorded | classified from stderr |
| permission stop | the stream stops after the refused `tool_call/completed`, **exit 0**, stderr `permission required: <Action> \`<target>\` was not run, as a headless run cannot ask for approval` | `permission-needed`, `allow-rules`, `hook-gate` | classified `(blocked on approval)` |

`result.result` is every assistant message of the run joined with nothing
between them. It is not the final message (see §4).

## 2. Resume

- **Where the id comes from: either side.** `-s, --session-id <uuid>` names a
  *new* session; the `init` line echoes it (`turn1-ok`: assigned id =
  `init.session_id`). Without `-s`, grok assigns a UUIDv7 and the `init` line
  carries it (`unknown-model`). `--help` says `-s` "does not resume existing
  sessions"; with `--resume` it is valid only together with `--fork-session`.
- **How a second turn resumes:** `grok -p <message> --output-format
  stream-json -r <session id>`.
- **Proof:** turn 1 asked to remember `PELICAN` and answer `OK`
  (`turn1-ok`); turn 2, a new process in the same directory, asked for the
  word and answered `PELICAN` (`turn2-resume`). Its `usage` shows 19 328 cached
  input tokens against 95 uncached: the first turn's context was reloaded.
- **Another directory:** the same resume started from a different directory
  also answered `PELICAN`, ran in the session's *original* directory
  (`init.cwd`), and said so on stderr: `Session "…" found locally (originally
  in /tmp/grok-probe)` (`resume-other-dir`). Sessions are stored under
  `~/.grok/sessions/<url-encoded cwd>/<id>/`. A child's session is therefore
  tied to its worktree path: a worktree that moves leaves its session behind.
- **ACP:** `initialize` reports `loadSession: true` and
  `sessionCapabilities: {list, resume, close}`; `session/load` of the probe's
  session succeeded in a new process (`acp-session-load`).

## 3. Permissions

**Without a permission (default mode, no rules, headless):**

- File reads run (`report-*`: `readToolCall` of `README.md`).
- Read-only shell commands run with no rule: `pwd && ls -la` ran
  (`allow-rules`). The embedded docs list read-only commands, and `mkdir` and
  `touch`, as approved by grok itself.
- An edit or a write does **not** run. `search_replace` and `write` came back
  `User cancelled the execution for tool …` and the run stopped at once, with
  no `result` line and exit 0 (`permission-needed`, `hook-gate`).
- A shell command grok does not class as read-only does not run either: a
  compound `/bin/ls … ; echo … ; …` stopped the run the same way
  (`allow-rules`).

**When one is needed:** the turn ends at the first such call. Nothing is
asked, nothing waits. The only signal is the stderr line naming the action,
`Edit`, `Write` or `Execute`, and its target. The exit code is 0, so exit 0
without a `result` line must be read as "did not finish", as the embedded docs
say of any stream without `result`.

**Allow and deny rules that exist:**

- `--allow <RULE>` (aliases `--allowedTools`, `--allowed-tools`) and
  `--deny <RULE>` (alias `--disallowedTools`), repeatable. Rule syntax is
  Claude Code's: `Edit`, `Write`, `Read(src/**)`, `Edit(**/*.rs)`,
  `Bash(git *)`, `Bash(git commit:*)`, MCP rules as `mcp__server__tool`
  (embedded docs). Recorded: `--allow Edit --allow "Bash(ls)"` let
  `search_replace` create `note.txt` and `ls` run (`allow-rules`).
- `--tools` and `--disallowed-tools`: allow-list or remove built-in tools.
- `--permission-mode default|acceptEdits|auto|dontAsk|bypassPermissions|plan`.
  The embedded docs: `dontAsk` denies whatever it would have to prompt for;
  headless `plan` rejects every edit except the plan file. Neither was
  recorded.
- Rules also load from `.grok/config.toml` and from Claude Code's
  `.claude/settings.json` and `settings.local.json`. Project-level sources
  load only in a trusted folder; for a headless start the embedded docs
  require `--trust` or a prior grant.
- The embedded docs add two warnings that matter for a child: allow rules are
  not a closed allow-list (an unmatched command falls through to the mode),
  and with any Bash deny or ask rule, or any Read or Edit deny rule,
  configured, a non-interactive session refuses a shell command it cannot
  check against them.

**Handing a request to an outside program:**

- **Print mode: no.** There is no permission-prompt tool or callback flag in
  `--help`, and the recorded runs end instead of waiting.
- **`PreToolUse` hook: deny only.** A hook in the scratch repo's
  `.claude/settings.local.json` (`failClosed: true`) received every call before
  it ran, as JSON on stdin: `tool_name` (`run_terminal_command`, `write`),
  `tool_input`, `session_id`, `cwd`, `permission_mode`
  (`hook-gate.requests.jsonl`). Its `deny` reached the model as
  `spawnError: "Hook denied: <reason>"` and the turn went on to the next call.
  Its `allow` did **not** approve the write: the write still went to the
  default mode and the run stopped as in `permission-needed`. The embedded
  docs say the same: "An `allow` means only 'not blocked'". So a hook can
  gate a child only together with rules or a mode that approve what the hook
  lets through. That combination was not recorded, because it needs a broad
  allow rule or `--always-approve`.
- **ACP (`grok agent --no-leader stdio`): yes.** The edit arrived as
  `session/request_permission` with `toolCall` (`kind: "edit"`, `rawInput`
  with path and new text) and three options: `allow-edits-session`
  (`allow_always`), `allow-once` (`allow_once`) and `reject-once`
  (`reject_once`). The probe answered `reject-once`. The tool failed with
  `User rejected the execution for tool \`search_replace\``, no file was
  written, and the prompt ended with `stopReason: "cancelled"`
  (`acp-permission-reject`). `initialize` also advertises
  `x.ai/hooks.blockingEvents: [pre_tool_use, stop, subagent_stop]`, client-side
  hooks over ACP; those were not exercised.

## 4. Output schema and the report contract (OQ-12)

- **Enforcement exists:** `--json-schema <SCHEMA>`, the document inline as a
  JSON string. `--help` says it "implies `--output-format json`"; recorded,
  with `--output-format stream-json` also given, the run stays stream-json and
  the `result` line carries `structured_output`. The report schema was passed
  whole (with `$schema`, `$id`, `allOf`/`if`/`then`) and was accepted.
- **Runs:** the same brief (read `README.md`, report its first line, AC1)
  three times with `--json-schema`, three times with the schema in the prompt
  only. Each final answer was validated against
  [child-report.schema.json](../schemas/child-report.schema.json) with Ajv
  (draft 2020-12).

| Contract | Valid reports | What was validated |
|---|---|---|
| `--json-schema` | **3 of 3** | `result.structured_output` |
| prompt only | **3 of 3** | the last `assistant` message |
| prompt only | **0 of 3** | `result.result` |

The difference between the last two rows matters for the channel: in
stream-json, `result.result` joins every assistant message of the run, so a
preamble such as `I'll read README.md and report its first line.` comes
before the JSON and the whole does not parse. A prompt-only adapter must take
the last `assistant` message, not `result.result`. The codec's
`child_finished.text` is `structured_output` when present and `result.result`
otherwise. The last message alone is the last `assistant_text` event.

## 5. What the adapter in this lane sets, and why

| Field | Value | Evidence |
|---|---|---|
| `id`, alias | `grok-build`, `grok` | — |
| `detect`, `versionPattern` | `--version`, `^grok (\d+\.\d+\.\d+)` | `grok 1.0.104 (c886b8920efa)` |
| `knownGoodRange` | `min: 1.0.104` | the only version recorded |
| `resumable` | `true` | `turn2-resume` |
| `streamingInput` | `false` | no stdin input format in `--help` for print mode |
| `reportsCost` | `false` | no price in any recorded stream-json `result` |
| `budgetFlag` | `false` | none in `--help`; embedded docs: "grok has no budget feature" |
| `sandboxModes` | `read-only`, `worktree-write` | default mode leaves an edit unapplied (`permission-needed`); `--allow Edit` let one land (`allow-rules`). keryx still refuses `worktree-write` for this agent (`CODEC_WRITE_AGENT_IDS`) |
| `interactiveArgs` | absent | no interactive run recorded |
| `turnHook` | `none` | grok has hooks, keryx has no injector for them |
| launch argv | `grok -p <prompt> --output-format stream-json [-s <uuid>] [-m <model>] [--json-schema <inline>] [--allow Edit --allow Write]` | `turn1-ok`, `report-enforced-*`, `allow-rules` |
| resume argv | `grok -p <message> --output-format stream-json -r <id> [-m …] [--json-schema …] [--allow …]` | `turn2-resume` |

## 6. Where the evidence contradicts the specification

1. **§5.6, `grok-build` row, "Tier".** It says `restricted` "unless a request
   path is found". One is found, over ACP (`grok agent stdio`,
   `session/request_permission`), and a deny-only one through a `PreToolUse`
   hook. The print-mode adapter of this lane stays `restricted`; a `gated`
   Grok Build needs an ACP adapter with `session/load`, like the one the row
   already plans for codex over `codex mcp-server`. The row's "Nothing exists"
   is out of date: the registry entry and codec now exist.
2. **§2.4, "A denial goes back to the vendor CLI as a denial; the turn
   continues."** Not for Grok Build. Over ACP the only reject option is
   `reject_once`, named "No, and tell Grok what to do differently", and the
   prompt ended `cancelled` after it. In print mode any call that needs a
   permission ends the turn. Only a hook's deny let the turn continue.
3. **§2.4, `restricted` tier: "Read the worktree and edit files in it. No
   commands."** Grok Build in its default headless mode is the reverse on both
   points: it may **not** edit without an `--allow Edit`/`Write` rule, and it
   **does** run read-only shell commands with no rule. Giving it the tier as
   written needs `--allow Edit --allow Write` plus a way to block commands.
   The embedded docs say `--deny Bash` would also block the read-only
   commands; this was not recorded.
4. **§6.1, `blocked` and `failed` kinds.** For Grok Build a blocked turn
   **exits 0** and has no `result` line; the reason is only on stderr. An
   adapter that reads exit 0 as success misreports it. The codec classifies it
   `(blocked on approval)`.
5. **§5.7, output schema.** The list of CLIs with an output-schema flag
   (`claude --json-schema`, `codex --output-schema`) is missing grok's
   `--json-schema`: inline, enforced, 3 of 3 valid.
6. **§2.5 and §2.2, session in the worktree.** A grok session is bound to the
   directory it was created in: a resume from elsewhere runs there anyway. The
   spec's per-child worktree satisfies this as long as the worktree path does
   not change.
7. **§2.5, a worktree of this repository.** It has `.claude/settings.json`,
   which grok treats as project configuration needing folder trust. The
   embedded docs say a headless start with such sources needs `--trust` or a
   prior grant; with `--trust`, grok would also load the project's Claude
   hooks and permission rules. Neither was recorded in a keryx worktree. It is
   an open item for the adapter, not settled here.
8. **§5.6 header and §13, "Grok Build's … flag names disagree".** Two
   examples the installed CLI settles: `--help` lists `--always-approve`, and
   the embedded docs also accept `--yolo` (as `bypassPermissions`). `-s` names
   a new session and never resumes; `-r` resumes. Neither permission-skipping
   flag is used.

## 7. Observed, not explained

- Two probe shells, both after a run that ended on a refused tool call, did
  not return for minutes after `grok` itself had exited 0 with its output
  complete. A later `ls` and `git status` in the same repository returned at
  once. The cause was not found. A supervisor should not wait for stdout EOF
  alone after grok exits; it should also kill the process group.
- The ACP probe's stderr shows grok uploading a `session_state` archive of the
  turn to xAI, which failed (`HTTP 403`). Whether print mode does the same
  was not checked. It bears on whether `grok-build` should need the one-time
  consent `antigravity-cli` needs (`EXTERNAL_AGENTS_REQUIRING_CONSENT`), which
  is not decided in this lane.

## 8. Not obtained, and why

- An approved request over ACP, and a hook-gated print-mode run that writes:
  each needs approving a call, by the client or by a broad allow rule or
  `--always-approve`, which these probes do not do.
- A `retry` line, an error `result` subtype, a login failure, a rate limit:
  not produced on a healthy, signed-in machine. Their codec rows rest on the
  embedded docs and are tested against synthetic lines, named as such.
- `--permission-mode dontAsk` and `plan`, `--deny` rules, `--sandbox`
  profiles: not needed to settle OQ-5, not recorded.
