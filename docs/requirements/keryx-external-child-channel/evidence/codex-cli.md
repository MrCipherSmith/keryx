# Evidence: `codex-cli` (lane 1B)

Recorded 2026-12-07 on macOS, **codex-cli 0.169.0**, keryx 0.4.69. Scratch
git repositories outside this project. Argv from
`src/harness/external/codec/codex-cli.ts` (`buildCodexArgv`,
`buildCodexResumeArgv`) and `buildCodexMcpServerArgv()`
(`src/mcp-client/client.ts`, re-exported by `supervise-mcp.ts`). Redacted
transcripts: `fixtures/external/live/codex-cli/2026-12-07/`; the argv of each
is in `child-channel.versions.json` there.

## `codex mcp-server` does not exist on 0.169.0

`buildCodexMcpServerArgv()` returns `["codex","mcp-server"]`. On 0.169.0 that
is not a subcommand. `codex help mcp-server` says
`unrecognized subcommand 'mcp-server'`. The top-level parser reads
`mcp-server` as a **prompt** for the interactive TUI, which exits 1 with
`Error: stdin is not a terminal` (`mcp-server-absent.stderr.txt`). The command
list has `mcp` (managing external servers) and `app-server`, but no MCP server
of codex itself. `superviseCodexMcpRun` cannot start on this version.

So the OQ-2 questions about `codex mcp-server` cannot be answered on this
machine. They were answered for its successor on this version,
**`codex app-server`**: stdio JSON-RPC, marked experimental. The probe client
is `probe/codex-app.ts`. The protocol schema comes from
`codex app-server generate-json-schema`.

## Headless turn and resume

| Run | Transport | Result | Fixture |
|---|---|---|---|
| exec turn 1 | `buildCodexArgv`, `worktree-write` (confinement flags) | exit 0; `printf … > notes.txt` ran in the sandbox; `thread.started.thread_id` read | `exec-launch-write.stream.jsonl` |
| exec turn 2 | `buildCodexResumeArgv(threadId, …)`, spawned with cwd = the repository | exit 0; remembered the code word from turn 1; appended to `notes.txt`; `git add` failed: `.git/index.lock: Operation not permitted` | `exec-resume-write.stream.jsonl` |
| app-server turns 1 and 2 | `codex app-server --listen stdio://` spawned in an **unrelated** directory; `thread/start {cwd: <repo>, approvalPolicy: "untrusted", sandbox: "workspace-write"}`; two `turn/start` on that thread | both `turn/completed` `completed`; turn 2 named the code word from turn 1 | `app-server-two-turns.wire.jsonl` |
| app-server turn 3 | a **new** app-server process; `thread/resume {threadId, cwd, …}` | `completed`; remembered the code word | `app-server-resume-approvals.wire.jsonl` |

**Resume works**, both through `codex exec resume` and through app-server
threads, including after the server process is restarted.

## OQ-2 on `codex app-server`

- **Second turn in the same thread:** yes, a second `turn/start` with the same
  `threadId` in the same process. A new process continues it with
  `thread/resume`.
- **A given directory as working directory:** yes. `thread/start.cwd` decides
  it, not the server's own cwd. Every approval request carried
  `cwd: <repo>` while the server ran elsewhere, and the files landed in the
  repository. `turn/start` also takes `cwd`. That was not exercised.
- **What a permission request looks like on the wire:** with
  `approvalPolicy: "untrusted"`, every non-trivial command arrives as a
  **server-to-client JSON-RPC request**
  `item/commandExecution/requestApproval`, with params `threadId`, `turnId`,
  `itemId`, `approvalId`, `command` (for example
  `/bin/zsh -lc 'git add notes.txt'`), `cwd`, `kind: "command"`, `reason`,
  `proposedExecpolicyAmendment`, `networkApprovalContext`, `startedAtMs`. The
  answer is the JSON-RPC result `{ "decision": "accept" | "acceptForSession" | "decline" | "cancel" | … }`.
  The turn waits for it; each answer here came after 3 s. A declined command
  does not run, and the model is told. The server also declares
  `item/fileChange/requestApproval`, `item/permissions/requestApproval`,
  `mcpServer/elicitation/request` and `item/tool/requestUserInput`. Only the
  command request occurred here. This is **not** the MCP `elicitation/create`
  shape `superviseCodexMcpRun` handles.
- **An approved command still runs inside the sandbox.** Approving `git add`
  did not let it write `.git`: it failed on `.git/index.lock`, as in `exec`.
  Approval and sandbox are separate layers in codex.
- **Which versions may write:** keryx's write gate
  (`CODEC_WRITE_VERIFIED_VERSIONS` in `src/harness/external/dispatch.ts`)
  admits `0.159.2` up to `0.160.0`, and exactly `0.164.0`. **0.169.0 is outside
  it, so keryx refuses a codex write run on this machine today.** These runs
  were probes, not keryx dispatches. They show workspace writes allowed and
  `.git` read-only under the codec's confinement flags on 0.169.0. They do not
  re-measure the rest of the confinement (`/tmp`, `$HOME`, sibling directories,
  network). 0.169.0 stays unadmitted until that is measured.

**Tier: `gated`, through `codex app-server`**, not through `codex mcp-server`.
The adapter of specification §5.6 needs a new client for this protocol. Write
admission stays closed on 0.169.0.

## OQ-12: report validity (3 turns each: brief, `continue`, `wrap_up`, over app-server)

| Mode | Valid | Notes |
|---|---|---|
| `turn/start.outputSchema` = `toStrictOutputSchema(report schema)` (the same transformation the runtime applies for `codex exec --output-schema`) | **3/3** | The `final_answer` agent message validates against the **full** schema (IN_PROGRESS, DONE, DONE) (`app-server-output-schema.wire.jsonl`). The strict form drops the top-level `allOf`, `minLength` and `pattern`, so codex enforces only the shape; keryx's validation is what checks the rest. |
| Contract in the prompt only | **3/3** | (IN_PROGRESS, DONE, DONE). |

`codex exec --output-schema` with this schema was not run; the app-server
field is the same mechanism.
