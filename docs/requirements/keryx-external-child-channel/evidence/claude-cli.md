# Evidence: `claude-cli` (lane 1B)

Recorded 2026-12-07 on macOS, Claude Code **2.1.332**, keryx 0.4.69. Every run
was in a scratch git repository outside this project, with argv built by
`src/harness/external/codec/claude-cli.ts` (`buildClaudeArgv`,
`buildClaudeResumeArgv`, `buildClaudeStreamingArgv`). Where a run changes that
argv, the change is named. Redacted transcripts:
`fixtures/external/live/claude-cli/2026-12-07/`; the argv of each is in
`child-channel.versions.json` there.

## Headless turn and resume

| Run | Argv | Result | Fixture |
|---|---|---|---|
| Turn 1 | `buildClaudeArgv`, `sandbox: worktree-write`, keryx-assigned `--session-id` | exit 0; `Edit`/`Write` created `notes.txt`; `result.session_id` equals the assigned id | `launch-write.stream.jsonl` |
| Turn 2 | `buildClaudeResumeArgv(sessionId, …)`, same cwd | exit 0; answered the code word given only in turn 1 (`PELICAN`); appended to `notes.txt`; `system/init.cwd` is the same directory | `resume-write.stream.jsonl` |

**Resume works.** `claude-cli` can be a managed child.

## File edit, shell command, and a permission

- **Edit:** yes. The codec's write roster (`Read Grep Glob Edit Write`) with
  `--permission-mode acceptEdits` edits inside the cwd with no request.
- **Shell command:** not in the codec's argv. The roster has no `Bash`. With
  `Bash` added to `--tools`:
  - A read-only command (`git status --short`) ran with no permission request;
    claude classifies it as safe itself.
  - `git add notes.txt` and `python3 -c …` each needed approval. Under the
    codec's `--permission-prompts none` both were **denied automatically**. The
    turn went on and ended normally, `subtype: success`, with both listed in
    `result.permission_denials`. The model saw a refusal text saying nobody can
    answer and not to retry (`permission-prompts-none.stream.jsonl`).

## OQ-1: can a headless `claude` hand each permission request to an outside program and wait?

**Yes, in two ways. Only the second keeps `--safe-mode`.**

1. **MCP permission tool.** Use
   `--permission-prompts host --permission-prompt-tool mcp__<server>__<tool>`
   with the server in `--mcp-config`. claude calls the tool with
   `{tool_name, input, tool_use_id}` and waits. The answer is the tool's text
   content: `{"behavior":"allow","updatedInput":…}` or
   `{"behavior":"deny","message":…}`. Recorded with a 3 s delay before each
   answer: the allowed `git add` ran, the denied `python3` did not, and the model
   quoted the deny message (`permission-prompt-tool-mcp.stream.jsonl`, server
   log `permission-prompt-tool-mcp.gate.jsonl`).
   **`--safe-mode` disables the MCP server even when it is passed explicitly:**
   `mcp_servers: []` and exit 1,
   `MCP tool mcp__gate__approve (passed via --permission-prompt-tool) not found`
   (`permission-prompt-tool-mcp-safe-mode.*`). This path therefore loses the
   operator-hook and skill isolation that `--safe-mode` gives the codec.
2. **SDK control protocol on stdio, recommended.** Use the codec's
   `buildClaudeStreamingArgv`, with `--permission-prompts host` instead of
   `none` and `--permission-prompt-tool stdio`. **Works with `--safe-mode`.**
   claude writes
   `{"type":"control_request","request_id",…,"request":{"subtype":"can_use_tool","tool_name","input","tool_use_id","decision_reason","permission_suggestions"}}`
   on stdout and waits. The driver answers on stdin with
   `{"type":"control_response","response":{"subtype":"success","request_id",…,"response":{"behavior":"allow"|"deny",…}}}`.
   Recorded with a 3 s delay before each answer: same outcome as the MCP run
   (`permission-prompt-tool-stdio.stream.jsonl`, `.stdin.jsonl`).

What reaches the outside program is only what claude itself would have
prompted for. Under `acceptEdits`, edits inside the cwd and read-only commands
are decided by claude and are never sent. A gate that wants every request needs
a stricter `--permission-mode`. That was not measured.

Not measured: how long claude waits for an answer that never comes. Every
answer here came after 3 s.

**Tier: `gated`**, through path 2. The adapter must use the streaming,
stdin-driven argv rather than the one-shot argv, and must not pass the codec's
`--permission-prompts none`.

## OQ-12: report validity (3 turns each: brief, `continue`, `wrap_up`)

| Mode | Valid | Notes |
|---|---|---|
| `--json-schema` with the report schema as written | **0/3** | API 400 on every turn: `tools.4.custom.input_schema: input_schema does not support oneOf, allOf, or anyOf at the top level`. stderr also has five `strict mode: missing type …` warnings for the `if/then` branches (`json-schema-top-level-allof.*`). |
| `--json-schema` with the top-level `allOf` removed (`$schema`/`$id` dropped as `prepareInlineSchema` does) | **3/3** | `result.structured_output` and `result.result` both validate against the **full** schema (statuses IN_PROGRESS, IN_PROGRESS, DONE) (`json-schema-report.stream.jsonl`). |
| Contract in the prompt only | **3/3** | The whole final text is the JSON object. |

The brief, the messages and the rendered prompts are in `oq12/`. Validation
used keryx's `validateJson` (`src/gdskills/contracts.ts`). It ignores
`maxLength`, so `maxLength` was checked separately: no violation.
