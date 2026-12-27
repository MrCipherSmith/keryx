# The agent harness

The harness is keryx's own agent runtime: the loop that lets a model operate on a
project through controlled tools, with a policy engine above it, an OS sandbox
below it, and an append-only record of what happened beside it.

This page is the feature-level tour. [Architecture](./architecture.md#the-agent-harness-and-the-two-tool-systems)
has the internals and the seam-by-seam citations; [CLI reference](./cli-reference.md#harness)
has every flag.

## Four doors, one set of rules

| Door | Command | Shape |
|---|---|---|
| CLI | `keryx harness run\|exec\|extension\|wave\|replay` | Scriptable, CI-facing, one prompt or one contained command per invocation |
| JSONL / RPC | `runViaRpc` (`src/harness/rpc.ts`) | The same assembly framed as JSON envelopes, for embedding rather than a CLI verb |
| Loopback HTTP | `keryx serve` | Authenticated, loopback-bound; a bot or another product drives turns |
| Interactive | `keryx shell` | A TUI with its own interactive tool set (`InteractiveTool`) under the same policy profile |

CLI and RPC delegate to the same `runOffline`, so a transport cannot upgrade a
decision — framing carries data, the policy engine decides policy. The
interactive shell runs its own turn loop over its own tool set
(`src/harness/tool/builtin/interactive-tools.ts`, not the `ToolRegistry` that
`harness run` and `serve` use) under the same policy profile; it is a different
loop and a different tool system, not a different rulebook.

## Providers

`anthropic`, `openai`, `gemini`, `ollama`, the local `rapid-mlx`, a
deterministic offline `fake`, the subscription-login providers `openai-codex`
(ChatGPT) and `github-copilot`, and the OpenAI-compatible gateways:
`openrouter`, `deepseek`, `zai`, `zai-coding`, `cerebras`, `groq`, `moonshot`,
`grok`. `keryx shell` offers the same set through its picker, listing each with
the environment variable it reads (or its sign-in method).

Swapping the model changes neither the loop, the tools, nor the policy.
The `fake` provider replays a recorded transcript, which is what makes the loop
testable with no network at all.

Every full adapter (`anthropic`, `openai`, `gemini`, the OpenAI-compatible
engine behind the gateways above) normalizes to the same event stream, and a
shared contract test (`stream-contract.test.ts` in the harness provider directory) pins
three cases identically across all four: a stream that ends mid tool-call
(a `provider_error` naming the pending call, never a synthesized result), an
in-stream error envelope (classified into the same retry taxonomy a pre-2xx
failure gets), and a tool call the provider sent with no id (a synthetic id,
unique within the response, so two same-named calls never collide).

## Sessions

Sessions are **per project** — isolated by git root, or by absolute cwd outside a
repository — and durable on disk as JSONL:

- `context.jsonl` — the model window a resume loads
- `archive.jsonl` — the full audit log, which survives `/compact`

User messages and tool results are checkpointed immediately; streamed assistant
text is journaled at most every 300 ms and is flushed when a turn ends or is
interrupted. An interrupted turn therefore remains resumable with its latest
partial answer.

```bash
keryx shell -c                 # continue the last session in this project
keryx shell -r <id>            # resume by id, short id, or title
keryx sessions list            # newest first; forks are marked ↳
keryx sessions fork <id>       # branch a conversation
keryx sessions export <id>     # Markdown transcript
keryx sessions path            # where they live on disk
```

**Forking** creates a new session that starts from the source's context *and*
archive, with `parentSessionId` recording where it came from. The copy is a copy:
writing to the fork never touches its source, so you can take a conversation in a
second direction without losing the first. Merging branches is deliberately out of
scope.

Compaction (`/compact`) shortens the model window and keeps the archive intact —
an entry never disappears; the compactor raises `EvidenceDeletionError` if one
would.

## The policy engine — three answers, not two

`allow`, `ask`, `deny` over seven risk classes: read, write, shell, network,
credential, delegate, destructive. Path and command rules sit underneath. Shell
and destructive actions are default-deny.

Four properties are worth knowing before you rely on it:

1. **A hard deny is terminal.** No approval, role, or interactivity flips it.
2. **An approval authorizes exactly one action**, bound to that action's
   fingerprint, and a single-use grant is spent once consumed.
3. **Headless never silently allows.** An `ask` with no live approver becomes a
   `deny`, which is why a remote turn's recorded denial is correct rather than
   incidental.
4. **Structural safety runs before policy.** `guardAction` refuses malformed or
   unsafe shapes ahead of any allow/ask/deny question.

## Interactive session: ask / trust / auto

The properties above are unconditional — they hold for `keryx harness run`,
`keryx harness exec`, and `keryx serve` no matter what. `keryx shell` sits on
top of that same approval gate and adds a **session-level convenience layer**
with three modes: `ask` (default, unchanged), `trust` (safe calls run without
asking; a destructive one still asks), and `auto` (nothing asks except a
credentials-touching command, which no mode ever auto-approves; it also answers
the agent's own questions by picking the recommended option and saying so, while
questions about irreversible or untrusted actions still ask you). Set it with
`keryx shell --trust`/`--auto`, or the `/mode` command once inside a session.
Full reference, including exactly where the per-project default is stored:
[Choose an approval mode](guides/permission-modes.md).

This layer never reaches `harness run`/`harness exec`/`keryx serve` or the
MCP server — property 3 above (**headless never silently allows**) is
untouched by it.

## Containment underneath

The OS sandbox sits *below* the policy engine — Seatbelt on macOS, bubblewrap on
Linux — and is reached through `keryx harness exec`:

```bash
keryx harness exec --allow-env HOME --max-runtime-ms 30000 \
  --allowed-domains api.example.com --mask-env TOKEN@api.example.com \
  --tls-terminate -- ./script.sh
```

| Capability | macOS | Linux |
|---|---|---|
| Filesystem containment | yes | yes (`bwrap` on `PATH`) |
| Network off/on | yes | yes |
| Domain allowlist, credential masking, TLS termination | yes | **refuses to run** |

The Linux refusal is the point. A domain allowlist that quietly became "all
network" would be worse than one that says it cannot run, so a
`network: "restricted"` profile fails closed there — and it does so at the spawn
point, which means `KERYX_SANDBOX_ALLOW_UNSANDBOXED` cannot reach it. That escape
hatch still covers the case it was written for: a missing launcher, where running
uncontained is a degradation an operator knowingly accepts.

See [Limitations](./limitations.md#platform-support) for the full platform matrix.

## Evidence, redaction, and the completion gate

Every recorded tool result is scanned and redacted **before** it is persisted. A
failed scan blocks persistence entirely and emits only a reason — no preview, no
hash, no category. The scanner is the same deterministic floor `keryx security
scan` reports from: rules plus entropy, over the committed evaluation corpus.

Session history is append-only and content-addressed; entries are deep-frozen.

The completion gate is the single authority on whether a run passed. It reaches
`pass` only when **all** of these hold:

- every required gate reports `pass`
- every required evidence ref is present
- no undisposed blocker remains
- a final message was emitted

A final message alone never passes. The caller supplies the first two — a run
driven by a flow with frozen acceptance criteria states what it must show — and a
run with no requirements stated evaluates the last two, which is the right default
for an ad-hoc run with no flow behind it.

The gate **reports**; it never advances flow state itself. The single route from a
gate verdict into Task Manager is `ManagedFlowPort.completeFromGate`, and the
harness never writes `flow.json` — the policy engine denies that target even with
a matching approval.

## Child agents with budgets

Dispatch runs over the canonical `subagent-dispatch` / `subagent-result`
contracts, with a token budget per child and bounded parallel scheduling. The
child path accepts no `FlowService` and no filesystem handle, so nothing in it can
reach flow state structurally.

```bash
keryx agents monitor <events-file>    # offline fleet report over a recorded log
```

## External children: a vendor CLI as a child agent

keryx can hand a bounded, **read-only** piece of work (or, for `claude-cli` and `codex-cli`, a
[reviewed write](guides/external-agent-write.md)) to a coding CLI you already
have installed — `codex exec`, `claude -p`, or Google's Antigravity CLI (`agy -p
--output-format stream-json`) — as a child of this same harness. The vendor's own
client authenticates itself from its own configuration and does the work on your
subscription; keryx supplies the isolation, the budget, the supervision and the
completion. Three line-stream agents ship this way, plus one ACP agent (below),
described as data in one registry, with a pure codec each owning that CLI's argv,
its event vocabulary and its failure classification.

The layer is verified offline against recorded transcripts in
`fixtures/external/`, which need neither CLI installed. Real runs are also
committed under `fixtures/external/live/` for `antigravity-cli`
(`2026-09-28`, produced through `keryx agents external run antigravity-cli`
itself, not by hand), `claude-cli` and `codex-cli` (`2026-09-29`; the `codex-cli`
capture is a usage-limit failure, not a successful run).

#### `agy` — install, login, consent, data collection

Google's Antigravity CLI is a third one-way line-stream agent, reached through
its own documented headless print mode. It needs three things beyond the
generic switch above before its first dispatch:

1. **Install `agy`** and complete **one interactive login** — exactly the login
   an operator would do to use it by hand. keryx never opens `~/.gemini/` or any
   other Google credential store, not even to check whether a login exists; the
   subscription is reached only by running your own logged-in binary.
2. **One-time consent.** Google's Antigravity CLI sends prompts and agent
   actions ("Interactions") to Google **by default**. The first dispatch, at a
   real terminal, shows this plainly and asks you to accept it; the answer is
   recorded once at `externalAgents.consent["antigravity-cli"]` in the keryx
   user config and never asked again. A non-interactive dispatch with no
   recorded consent is refused (`consent-required`) rather than assuming "yes"
   on your behalf.
3. **`antigravity-cli` ships on the `/external` block-list by default**
   (`external-providers.json`), for the same reason as the consent text: Google
   collects prompts and agent actions by default. `/external off` (or `keryx
   external off`) refuses a dispatch to it before anything spawns, with the
   same `ExternalBlockedError` a blocked LLM provider already gets.

Both gates hold on every path that starts `agy`: `keryx agents external run`
and a model-initiated dispatch (`/delegate`, `spawn_subagent`) alike. Only
`run` at a real terminal can ask for consent; every other path refuses until
it has been given once there.

**Tools need an allow-rule in `agy`'s own settings.** Headless mode cannot ask
you to approve a tool call, so `agy` auto-denies one (a shell command, for
example) and still reports success, often with an empty answer. keryx reads
the denials `agy` lists on its final result and reports the run as `Denied`,
naming each denied action. To let a tool through, add a
`permissions.allow` rule for it in `agy`'s `settings.json`. keryx never passes
`--dangerously-skip-permissions`, even though `agy` suggests it.

**Read-only only.** `worktree-write` is a registry-valid contract value `agy`
itself supports, and keryx refuses it with `not-implemented`. A live test showed
that `agy`'s file-edit tool writes outside the working directory (to `/tmp` and
into `.git/hooks`), and that its headless shell is auto-denied only for commands,
not for file edits. Of the line-stream agents only `claude-cli` and `codex-cli`
can write (see [Write mode for `claude-cli` and
`codex-cli`](#write-mode-for-claude-cli-and-codex-cli)), plus the ACP agent below.

### Off by default, hard disabled where it matters

The switch that always applies is `externalAgents.enabled: true` in the user
config (`~/.local/share/keryx/auth.json`) — user-global, because a subscription
belongs to a person rather than to a checkout. Inside a `.metaproject/`
workspace the project must also have opted in, with `keryx init
--external-agents`; outside one — and `keryx shell` runs anywhere — the
user-global switch is the whole story, because a workspace that does not exist
cannot hold an opinion.

Above both sits a **hard disable** no configuration can flip: the capability
refuses outright on a remote transport, or when a CI marker is set. A
subscription reachable over a channel that reaches other people is the one thing
the vendors' terms unambiguously forbid, so that check runs before the config is
even read. Every refusal, on every layer, carries its own sentence — a silent
no-op would leave you believing an agent ran.

### keryx does not know whether you are logged in

It never opens a vendor credential store — not `~/.codex/auth.json`, not
Claude's, **not even to test whether a login exists**. Availability comes from
`--version` and exit codes and nothing else, so it has three states — installed,
not installed, and *not probed* — and the third is a real answer rather than a
placeholder. There is no tick and no "ready": `keryx agents external list` reads
*"installed, 0.147.0 (within the recorded range); login not verified — keryx
cannot know"*, and that last clause is the load-bearing half of the line.

A version outside the range the fixtures were recorded against is a **recorded
warning, never a refusal** — neither CLI publishes a stable event schema, so
hard-failing would break the feature on the vendor's next release. The count of
transcript lines the codec did not recognise is the real drift signal, and it is
reported per run.

**No vendor sanction is claimed.** keryx starts a client you installed and
already logged into, in the same relationship a terminal multiplexer has with it;
it obtains, stores, forwards and proxies no token, and consumes no subscription
tokens of its own. Whether a vendor considers headless third-party orchestration
of its own CLI acceptable is **not addressed by either vendor's published
terms**, and it is carried as an open risk rather than a settled question — see
the package's decisions (`docs/requirements/keryx-external-agent-runtime/decisions.md`
D-01) and security policy (`docs/requirements/keryx-external-agent-runtime/security-policy.md`
§7).

### What the child gets, and how it is asked for

The child runs in a **disposable git worktree** checked out at `HEAD`, removed on
every terminal path including a thrown error. Your uncommitted work travels in
the prompt as a diff, since that worktree does not contain it; on overflow the
diff is what gets cut — never the directive, never the task — and the cut is
stated inside the prompt. The environment is copied from the parent and then
stripped: `ANTHROPIC_*`, `CLAUDECODE`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and the
whole `CLAUDE_CODE_*` and `KERYX_*` namespaces, then every credential-shaped
variable by the same shape rules an MCP server child gets (`SSH_AUTH_SOCK`,
`GIT_ASKPASS`, cloud credential files, `GITHUB_TOKEN`, other providers' keys) —
except the key the target CLI signs in with (`OPENAI_API_KEY` for Codex,
`GEMINI_API_KEY`/`GOOGLE_API_KEY` for Gemini). `agy` gets no exemption at
all — it has no API-key auth path, only its own subscription login under
`HOME`, so there is nothing to exempt it FROM. Plus a nesting-depth marker added
afterwards and honoured **on entry**, so a keryx started from inside an external
child refuses to start another. The tool roster is restricted: `claude` runs with
`--tools Read Grep Glob`, an allow-list over the built-in roster rather than a
permission rule, and an empty strict MCP config. (A `--write` run of `claude-cli`
adds `Edit` and `Write` to that roster and nothing else. `codex` has no roster; a
`--write` run of `codex-cli` is confined by an operating-system sandbox instead,
described under [Write mode](#write-mode-for-claude-cli-and-codex-cli).)

`ANTHROPIC_API_KEY` is stripped to make the subscription *work*, not for secrecy:
with a key present the CLI initialises normally, retries, and then fails in a way
that looks like a network problem rather than a configuration one.

Execution is requested through an optional `runtime` block on the canonical
`subagent-dispatch` contract, which `spawn_subagent` also accepts as an optional
`runtime` parameter. An absent block means the native runtime, so every dispatch
authored before this existed stays valid.

```json
{ "kind": "external", "agent": "claude-cli", "sandbox": "read-only" }
```

A fail-closed validator enforces the three constraints the JSON Schema cannot —
the agent resolves in the registry, the sandbox is one that agent's own CLI
supports, and `read-only` does not contradict the dispatch's `allowed_actions` —
with distinct refusal codes, because *"this agent cannot"* and *"keryx does not
do this yet"* are different facts about the world. The hook runs **after**
admission: the budget ledger and the depth and child caps have already applied,
so there is no second spawn path and no second ledger.

### From the shell

```
/delegate <agent> <task>
keryx agents external list [--json] [--no-probe]
keryx agents external probe <id> [--json]
keryx agents external run <id> --task "<text>" [--unattended] [--write]
keryx agents external review <run-id>
keryx agents external apply <run-id> [--allow-flagged]
keryx agents external discard <run-id>
```

`list` and `probe` are read-only and spend no quota — the only process either
starts is `--version`. `run` drives EITHER transport on the same spawn seam,
worktree and gates: a line-stream (codec) agent (`codex-cli`, `claude-cli`,
`antigravity-cli`) through its own codec, or an ACP agent (`transport: acp`,
today `gemini-acp`) with keryx as its ACP **client** — a third transport beside
the line-stream codecs and the codex MCP supervisor. Its permission questions go
through keryx's approval gate
with the mode lowered to `ask`, its `fs/*` requests are served by keryx inside
the worktree, and its own internal tools stay outside keryx's view — see the
[ACP client guide](./guides/acp-client.md). Full reference:
[CLI reference](./cli-reference.md#agents-external).

External children appear in the subagent sidebar with a `⤳` marker and open a
modal with three tabs: **Work** (the live structured transcript, folded from the
vendor's own event stream), **Meta** (agent, model, sandbox, session handle,
cost, turns, tokens, worktree path, parse skips, warnings) and **Command** (the
exact launch argv, a copy-pasteable shell form, and how to detach). Missing
figures render as missing and never as zero; a run that announced no session
handle says so rather than offering a command that cannot work. The Work tab also
shows the run's warnings and, while it runs, a **Stop** button that ends the
vendor's process.

Messages to a running child use the existing queue semantics — `remove`, `edit`,
`force` — per addressee, and every delivery reports which route it actually took.
`claude` accepts messages on an open stdin channel, and `keryx shell` launches
its runs steerable so that channel exists; `codex` has no mid-run input channel
at all, so its messages can only travel by resume. Steerability is a spawn-time
decision and cannot be revisited: the flag that accepts a later message also
forbids the positional prompt a one-shot run starts with, so there is no
conversion afterwards.

`force` is **kill-plus-resume**, not an abort. Writing to a live stdin would
queue the message behind the turn already in flight, which is the opposite of
what `force` asks for, so the run is terminated instead and the resume command is
recorded. It costs a restart, not the accumulated work — and where no resume
handle was ever announced it degrades to a plain kill and says plainly that the
message was not delivered.

**keryx never spawns a resume itself.** It builds the exact resume argv through
the agent's own codec and shows it in the Command tab; running it in a real
terminal is yours to do. The worktree is gone by then, and the tab says so.

### Write mode for `claude-cli` and `codex-cli`

`keryx agents external run claude-cli --task "<text>" --write` (or `codex-cli`)
runs the agent in a throwaway git worktree cut from the current commit. `claude`
gets only the tools `Read Grep Glob Edit Write` — no shell, no network, no MCP
server. `codex` has no allow-list; keryx runs it with `-s workspace-write -c
sandbox_workspace_write.exclude_slash_tmp=true -c
sandbox_workspace_write.exclude_tmpdir_env_var=true -c
sandbox_workspace_write.network_access=false --ignore-rules`. Measured live on
`codex` 0.159.2 in a scratch repository: writes outside the worktree fail
with "read-only file system", a DNS lookup fails and `.git` is read-only. Without
the two `exclude_*` flags the default sandbox lets `codex` write to `/tmp`, and
without `--ignore-rules` the exec-policy rules in your own `codex` configuration can
run commands outside the sandbox, so keryx always passes all of them. The difference that remains: `codex` keeps a sandboxed shell and can read any
file your account can read; the network is closed as far as was measured, but the
content can appear in the run's output, so review the diff and the output before
applying. keryx refuses a `codex` write run unless the installed `codex` is 0.159.2
or newer but older than 0.160.0 (an unknown `-c` key is ignored silently, so a newer
release is refused until keryx has measured it), and a follow-up turn re-asserts the
same flags. The worktree's diff is
captured, secret-redacted, hashed (sha256 of the redacted patch) and stored as a
pending review; nothing reaches your checkout. `keryx agents external review
<run-id>` shows it. `apply <run-id> [--allow-flagged]` needs a real terminal, shows
the diff and asks you to type the first 12 hex digits of the patch hash, then
creates a NEW local branch `external/<run-id>` with one commit, cut from the
recorded base commit in a second throwaway worktree. Your current branch, index and
working tree are never touched, a run lands at most once, and nothing is pushed and
no pull request is opened. `discard <run-id>` drops it. There is no flag or
environment variable that skips the confirmation, and a caller without a terminal
lands nothing. In the TUI, `/external-diff` opens a review modal and a sidebar row
`External diffs: N pending` shows while a diff waits.

The full flow, the refusals and the limits are in
[Let an external agent write](guides/external-agent-write.md).

### What this deliberately does not do

- **Write mode is `claude-cli` and `codex-cli` only, and a human is the only
  review.** `antigravity-cli` still refuses `worktree-write` (its file-edit tool
  was seen writing outside the working directory) — distinguishable from an agent
  that cannot do it; Gemini write is not planned. A model review of the diff is not
  built, there is no auto-approve, and keryx never pushes or opens a pull request
  from the landed branch. Neither write path has a long live history: the
  `claude` narrow-permission flags were probed against `claude` 2.1.280, and the
  `codex` sandbox was measured live on `codex` 0.159.2 in a scratch repository.
  A read-only `codex` child is launched without `--ignore-rules`, so an exec-policy
  rule of yours that allows a command can still run it outside the sandbox there.
- **Supervision reaches the operator, not the parent agent.** A `claude-cli` or
  `codex-cli` run that goes quiet, nears its cost or time limit, seems to ask a
  question, or works outside its worktree is reported as a warning, once per
  reason. The parent agent receives the child's result and nothing before it.
- **`/delegate` does not pass the policy engine or the subagent admission
  ledger.** A recorded, reasoned amendment rather than an oversight; the model's
  own `spawn_subagent` path passes both.
- **No resume is ever spawned.** The argv is built and displayed for detaching by
  hand.
- **Live-verified, with limits.** A real `claude` 2.1.280 process ran end to end
  through `keryx agents external run` on 2026-09-29 and ended `Completed`;
  `antigravity-cli` (`agy` 1.2.12) did the same on 2026-09-28 and again on
  2026-09-29 (it denies any tool call it cannot ask about, so give it a task that
  needs no tools). `codex-cli` 0.159.0 was run for real on 2026-09-29 but hit its
  subscription usage limit, so only the failure path is recorded, not a successful
  answer. Gemini has never been run. The raw transcripts live in
  `fixtures/external/live/`, each with its vendor version, and the default tests
  replay them offline. `KERYX_LIVE_EXTERNAL=1` runs live tests that assert against
  real processes; they record nothing.

## Record and replay

```bash
keryx harness run --provider anthropic --model <m> --record run.json "<prompt>"
keryx harness replay --record run.json --write-fixture fixture.json
keryx harness replay --record run.json --fixture fixture.json
```

`--record` writes a run's replayable surface: five recomputable hashes — session
manifest, event log, tool registry, provider transcript, expected terminal state —
plus the run id, status and time. `replay` builds a fixture from a record and
validates it, or compares against a fixture you kept. A divergence prints a typed
mismatch naming the field and exits non-zero.

**This is `validate-log`, and the distinction matters.** It answers "does this
fixture still describe the run it was built from" — an integrity check. It does
**not** re-execute anything and cannot tell you whether the same prompt would
behave the same way today. Nothing is contacted: no provider, no tool, no network.
Re-execution against recorded results (`simulate-recorded-results`) is not
implemented.

## Extensions and waves

```bash
keryx harness extension --spec <path>    # one declared extension
keryx harness wave --spec <path>         # a declared multi-agent wave
```

Extension dispatch is the one path that reaches `checkApproval`, so a mutating
extension needs a grant bound to its action fingerprint.

## What the harness does not do yet

Stated here rather than left to be discovered:

- **No shipped path registers a tool.** Both production executors are refusals, so
  `keryx harness run` and `keryx serve` are single text turns today. The
  interactive shell is where tools actually run.
- **Remote approvals need a tool registry.** A `keryx serve` turn whose decision is
  `ask` becomes a durable approval a person answers once, for that call, over HTTP or
  `keryx approvals`; but the stock listener registers no tools, so it raises none. See
  [Answer a remote approval](guides/answer-remote-approvals.md).
- **No real replay.** See above — `validate-log` only.
- **No branch merge.** Reconcile by forking again from a shared ancestor.
- **Limited mutating external children, and no supervision of a running one.** The
  external runtime is read-only except `claude-cli --write` and `codex-cli --write`
  (reviewed by a human, landed only as a new local branch; little live write
  history), off by
  default, and live-verified only for
  `claude` 2.1.280 and `agy` 1.2.12 (codex-cli: failure path only; Gemini: not at
  all) — see
  [what this deliberately does not do](#what-this-deliberately-does-not-do).

## Shell smoke fixes (flow 406)

- `/tasks` lists this session's supervised shell tasks in both TUI and readline.
  `/tasks output <task_id> [cursor]` reads retained output without consuming the
  agent's cursor and reports `next_cursor`; `/tasks kill <task_id>` stops the
  process group. Unknown or already-finished tasks report registry errors.
- Unknown slash commands in the TUI show available commands in a collapsible
  block with an eight-line preview. Use Ctrl+O, then Enter to expand.
- Routing reports a manual `/model` pin or fallback instead of silently using
  the session model. These notices do not change external-provider policy.
- Usage lines show reported cache-read/cache-write counters. `uncached` is
  derived only when both counters are present; missing counters mean unknown,
  not zero. Token counts alone are not a price calculation.
- Subagent preparation is visible before configuration/model setup awaits;
  setup failures terminate the fleet row. Startup latency reduction is not
  claimed without measurement.
