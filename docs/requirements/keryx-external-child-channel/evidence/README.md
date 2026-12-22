# Evidence: real-CLI behaviour (lane 1B)

Lane 1B of [implementation-plan.md](../implementation-plan.md) settles OQ-1,
OQ-2, OQ-6 and OQ-12 of [specification.md](../specification.md) §10. It ran the
CLIs installed on this machine on 2026-12-07. Grok Build is not installed and
is out of scope (lane 1D). `code-facts.md` belongs to lane 1C and is not part of
this lane.

| File | Content |
|---|---|
| [claude-cli.md](claude-cli.md) | Turn, resume, permissions, OQ-1, OQ-12. |
| [codex-cli.md](codex-cli.md) | Turn, resume, `codex mcp-server` (absent) and `codex app-server`, OQ-2, OQ-12. |
| [antigravity-cli.md](antigravity-cli.md) | Turn, resume, OQ-6, OQ-12, a stalled run, a read-only gap in today's code. |
| [oq12/](oq12/) | The brief, the two messages and the three rendered prompts, every turn's final text, and `results.jsonl`. |
| [probe/](probe/) | The probe drivers, with paths replaced by placeholders. They are not part of the build. |
| [codex-oq14.md](codex-oq14.md) | Lane 3A: OQ-14, codex 0.169.0's sandbox beyond the workspace under `workspace-write` and `read-only`; wires in [oq14/](oq14/). |
| [e2e-runs.md](e2e-runs.md) | Lane 4A: the first end-to-end runs of the channel with real agents and a real parent model, over an ACP driver; transcripts in [e2e/](e2e/), driver in `probe/e2e-*.ts`. |

Transcripts are pinned, redacted, under
`fixtures/external/live/<agent>/2026-12-07/`. The argv and a note for each
transcript are in `child-channel.versions.json` there. They pass the private-data
patterns of `src/harness/external/live-fixtures.test.ts`, checked by the
redaction script.

How it was run. Each probe used a scratch git repository outside this project
and the argv keryx's codecs build, with any change named. Each turn was a short,
trivial task. No flag that skips or auto-approves permissions was passed. A
permission request was answered by a small stand-in program after a 3 s delay.
42 vendor turns in all: claude 16, codex 11, agy 15.

## Verdict per agent

| Agent | Version | Managed child (resume) | Tier, and the transcript that shows it | Valid reports: CLI schema flag | Valid reports: prompt only |
|---|---|---|---|---|---|
| `claude-cli` | 2.1.332 | **Yes.** `--resume` in the same cwd recalled turn 1 (`claude-cli/…/resume-write.stream.jsonl`). | **`gated`.** `--permission-prompt-tool stdio` with `--permission-prompts host` on the streaming argv; each `can_use_tool` request waits for keryx's answer, with `--safe-mode` kept (`permission-prompt-tool-stdio.stream.jsonl` + `.stdin.jsonl`). | **3/3** with the schema's top-level `allOf` removed. **0/3** as written: API 400. | **3/3** |
| `codex-cli` | 0.169.0 | **Yes.** `codex exec resume` and app-server `thread/resume` recalled turn 1 (`codex-cli/…/exec-resume-write.stream.jsonl`, `app-server-resume-approvals.wire.jsonl`). | **`gated`, through `codex app-server`.** `item/commandExecution/requestApproval` waits for `accept`/`decline` (`app-server-resume-approvals.wire.jsonl`). `codex mcp-server` does not exist on this version (`mcp-server-absent.stderr.txt`). Write admission: 0.169.0 is outside keryx's verified range, so it is refused today. | **3/3** (`outputSchema`, strict form) | **3/3** |
| `antigravity-cli` | 1.5.15 | **Yes.** `--conversation` in the same cwd recalled turn 1 (`antigravity-cli/…/resume-auto-mode-commands.stream.jsonl`). | **`restricted`**, only with `--mode accept-edits`: edits run, a command is auto-denied and ends the turn with `denied_actions` (`resume-accept-edits-command-denied.stream.jsonl`, `resume-accept-edits-edit.stream.jsonl`). The codec's argv today gives no restriction: commands run unasked (`resume-sandbox-flag-commands.stream.jsonl`). | **3/3** by `structured_output` with `--json-schema` | **1/3** strict, **3/3** with the last JSON block extracted. A first attempt stalled, 0/3 (CLI failure). |

"Valid" means the turn's report validates against the full
`child-report.schema.json` under keryx's `validateJson`, with `maxLength`
checked separately because `validateJson` ignores it. "Strict" means the whole
final text is the JSON object, optionally in one fence. Three turns per mode:
brief, `continue`, `wrap_up`.

## Open questions

| OQ | Answer |
|---|---|
| OQ-1 | **Yes.** `--permission-prompts host` plus `--permission-prompt-tool stdio` on the stream-json argv: the control protocol works with `--safe-mode`. Or `--permission-prompt-tool mcp__<server>__<tool>`, which only works without `--safe-mode`. Only requests claude itself would prompt for are sent. |
| OQ-2 | `codex mcp-server` is gone in 0.169.0. On its successor `codex app-server`: a second turn in the same thread works, also from a new process through `thread/resume`; `thread/start.cwd` sets the directory, whatever the process cwd; a permission request is a server request `item/commandExecution/requestApproval` answered with a `decision`. Write admission: keryx admits 0.159.2–<0.160.0 and 0.164.0 only. 0.169.0's confinement is not re-measured beyond "workspace writable, `.git` read-only". |
| OQ-6 | Print mode on 1.5.15 runs in **Auto** mode: it edits and runs commands with no approval, inside agy's terminal sandbox (`.git` read-only). With `--mode accept-edits` it edits and every command is denied; in Default mode the first edit is denied. Either denial ends the turn with `denied_actions`. A resumed conversation keeps the same directory. |
| OQ-12 | All three CLIs can enforce a schema: claude `--json-schema` (inline, no top-level `allOf`), codex `outputSchema` / `--output-schema` (strict form, no `allOf`/`pattern`/`minLength`), agy `--json-schema` (read `structured_output`). Prompt only: claude 3/3, codex 3/3, agy 1/3 strict and 3/3 lenient. |

## Contradictions with the specification

1. **§5.6, §13, OQ-2 (`codex-cli` rests on `codex mcp-server`).** The
   subcommand does not exist in codex 0.169.0, so `superviseCodexMcpRun` cannot
   run here. The gated codex adapter has to speak `codex app-server`. That is a
   different JSON-RPC protocol: `thread/start`, `turn/start`,
   `item/commandExecution/requestApproval`, not MCP `elicitation/create`. The
   §13 row "Becomes the `codex-cli` adapter" no longer holds as written.
2. **§5.6 (`antigravity-cli`: "A tool call that needs approval is already
   classified as blocked-on-approval") and §2.4 (`restricted`).** With the
   codec's argv, agy 1.5.15 asks nothing. It runs commands and edits in Auto
   mode, so no blocked state ever arises and the child is not restricted. The
   restricted tier needs `--mode accept-edits` added. A denial ends the turn with
   `status: SUCCESS` and `denied_actions`, not `WAITING`, which is what the
   registry note says.
3. **§5.7 and AC28 ("`claude --json-schema` (inline) … exist in the codecs
   today"; the schema is passed through the flag).** The report schema as
   written makes every claude turn fail with an API 400 (top-level `allOf`). It
   must be passed without the top-level `allOf`. codex's strict form drops
   `allOf`, `pattern` and `minLength` too. In every case the CLI enforces only
   the shape, and keryx's own validation is what enforces the rules. §5.7 should
   say which form each CLI gets.
4. **§5.7 and OQ-12 ("for `agy` … the contract is in the prompt only").** agy
   1.5.15 has `--json-schema`, and with it 3/3 reports validated, against 1/3
   strictly by prompt only. The adapter must read `result.structured_output`;
   the prose can disagree with it.
5. **§5.6 (`claude-cli`: "One process per turn through its codec … later
   turns use `buildClaudeResumeArgv`") and OQ-9.** The gated claude adapter
   cannot use the one-shot argv or the codec's `--permission-prompts none`. It
   needs the stream-json argv (`buildClaudeStreamingArgv` plus `--resume`), with
   keryx holding stdin for the whole turn to answer control requests. Input into
   a running turn (OQ-9) is therefore available on the same channel from P3, not
   only after it.
6. **§2.5 ("What the parent learns": commits ahead), §5.2 `ahead`, the report's
   `commits`.** codex (workspace-write, even with the command approved) and agy
   (terminal sandbox) cannot write `.git`. `git add` fails on
   `.git/index.lock`, so these children cannot commit. In a git worktree the
   metadata lives under the main repository's `.git/worktrees/`, which is
   outside the worktree. The specification assumes a child hands over commits
   on its branch. For these agents, keryx would have to commit for the child, or
   accept uncommitted changes as the deliverable. Only claude, with no OS
   sandbox of its own, staged a file, after keryx's stand-in allowed it.
7. **§5.6 (`codex-cli` "Write admission keeps the registry's version rule").**
   Under that rule the installed codex (0.169.0) cannot write at all until its
   confinement is measured and admitted. A codex child on this machine is
   read-only today.

## Not settled here

- How long claude waits for an unanswered request, and whether codex
  app-server aborts an unanswered approval (the mcp-server notes say about 60 s).
  Every request here was answered after 3 s.
- codex 0.169.0's sandbox beyond the workspace and `.git` (`/tmp`, `$HOME`,
  network), needed before it can be admitted for writing.
- Whether `agy acp` offers a request path that would make agy `gated`.
- The cause of agy's 18-minute stall, and whether SIGKILL ends such a run
  faster than SIGTERM did.
- `codex exec --output-schema` with this schema (app-server's `outputSchema`
  was used instead).
