# CLI Reference

Complete reference for the `keryx` command-line interface. `keryx`
manages a per-project `.metaproject/` workspace: it scaffolds the workspace,
keeps managed "service" files in sync (never touching your `data/` artifacts),
and exposes feature commands for graph/wiki context, skills, code health, testing,
memory, agent orientation, managed work and review lifecycles, and security.

## Global usage

```
keryx <command> [args] [flags]
```

| Global flag | Alias | Effect |
|---|---|---|
| `--help` | `-h` | Print the top-level usage block. Also works (per subcommand) as `keryx <command> --help`. |
| `--version` | `-v` | Print the installed version and exit. |

Running `keryx` with no command, or with `--help`/`-h`, prints the usage
block. An unknown top-level command prints exactly one line
to stderr — `Unknown command: <x>. Did you mean: <up to 3 close matches>?
Run \`keryx --help\` for the list.`, the "Did you mean" clause omitted when
nothing is within edit distance 2 — and exits with code `1`.

An unknown SUBCOMMAND of a group with a verified subcommand vocabulary
gets the identical one-line treatment, but naming
that group's own help — `keryx health rn` → `Unknown command: rn. Did you
mean: run? Run \`keryx health --help\` for the list.` Covers roughly forty
groups (`modules`, `providers`, `wiki`, `health`, `memory`, `flow`, `mcp`,
`skills`, … — see `src/lib/group-subcommands.ts` for the exact, hand-verified
list and why it is not simply "every `CLI_ROUTES` verb"); a group not on
that list, or a first argument that is a genuine positional (a path, an id,
a free-text prompt) rather than a closed subcommand vocabulary, is
unaffected and still reaches the handler's own usage on an unrecognised
value.

## version

Check the installed Keryx version against the fixed npm registry endpoint.

```
keryx version check [--json]
```

The command uses the same advisory service as `keryx shell`. Human output shows
the exact upgrade command only when npm reports a strictly newer validated
version; `--json` returns the typed result for agents. A successful result is
cached for 24 hours, failed checks are suppressed for 15 minutes, and the
request timeout is 2 seconds. Unavailable, offline, timeout, and malformed
registry results are operational outcomes and exit successfully; they must not
block project work. Keryx never auto-installs an update. If an update is
available, run:

```bash
npm install -g @mrciphersmith/keryx@latest
```

A pre-feature installation cannot discover the first release containing this
check through code it does not yet have; if `version check` is unknown there,
continue work and update through an external or manual channel. A project's
generated index gains the guidance only after `keryx init`, `keryx update`, or
rules sync regenerates it. That index text is prompt guidance, not enforcement.

### Top-level commands

| Command | Purpose |
|---|---|
| `help` | Grouped command help by task — `keryx help [group|command]`. |
| `doctor` | One-page health check with a fix hint per line; `--json` for `{checks:[...]}`. |
| `shell` | Start the interactive TUI agent shell (sessions are per-project). |
| `version` | Check whether the installed Keryx version has a newer npm release. |
| `sessions` | List, fork, export, or locate agent sessions for the current project. |
| `bus` | Agent bus across this clone's worktrees: list peers and leases, read the log, send a message, prune. |
| `harness` | Drive the agent execution loop non-interactively (`run`, `exec`, `extension`, `wave`, `replay`). |
| `init` | Initialize `.metaproject/` in the current project. |
| `status` | Show local Metaproject status. |
| `lab` | Work without internet: keryx, a copy of the project and a local model in an isolated Docker environment. |
| `modules` | View, enable, or disable workspace modules. |
| `projects` | Manage the user-global project registry that remote entry addresses projects by. |
| `serve` | Loopback-bound HTTP entry over the agent harness (opt-in, off by default). |
| `metrics` | Collect, validate, and report execution-observability metrics. |
| `update` | Refresh managed service files without touching data artifacts. |
| `sync` | Reconcile graph, wiki and memory with the current code; optional git hooks keep them in step. |
| `commands` | The agent-facing command registry: descriptors, and natural-language intent resolution. |
| `dashboard` / `dash` | Build or open the project admin dashboard. |
| `gdgraph` | Build and query the code dependency graph. |
| `ctx` | Run compact, token-aware context commands and save raw output. |
| `wiki` | Manage the local project knowledge base. |
| `skills` | Manage bundled and project working skills. |
| `skill-verify-skill` | Alias for `skills verify`. |
| `health` | Aggregate code-quality signals and run the quality gate. |
| `test` | Analyze testing context and normalize test reports. |
| `memory` | Store and search long-term project memory. |
| `flow` | Agent-first work lifecycle (Task Manager). |
| `product` | The product's intent as a derived index (`index`), and intents closed in code that nobody looked back at (`open`). |
| `review` | Create and complete durable managed review packages. |
| `rules` | Sync/distill root AGENTS.md/CLAUDE.md into project rules. |
| `standard` | Validate the workspace against the Metaproject Standard and report capabilities. |
| `agents` | Manage the optional global Metaproject bootstrap for agent runtimes. |
| `orient` | Emit or install bounded Metaproject + graph + wiki startup context. |
| `security` | Policy-based scanning, redaction, guardrails, and audit reports for agent input/output and artifacts. |
| `mcp` | Expose Metaproject services over the Model Context Protocol (opt-in, off by default). SAC tools are stdio-only. |
| `acp` | Serve the harness to an editor over the Agent Client Protocol (newline-delimited JSON-RPC on stdio). |
| `app` | Install, update, build or check the Keryx desktop app for macOS (`status`, `install`, `update`, `build`). |
| `workspace` | Shared Agent Context: create/list/show workspaces, FWK overview/read, propose/review, collaboration overview, policy-readiness. Not listed by `keryx commands`. |

### Optional dependencies and graceful degradation

Several commands ship as opt-in capabilities that lean on an optional dependency
(e.g. a tree-sitter grammar, an embedding/model backend) or a pulled asset. When
that dependency or asset is absent, the command **degrades gracefully**: it warns
once, falls back to the deterministic built-in path, and still exits `0` (for
example `memory index --embeddings` builds the lexical index only, and
`security eval --with-model` silently uses the pure detector path). The single
sanctioned exception is **`mcp serve`**, which hard-fails with an actionable
message when the optional MCP SDK is not installed.

---

## help

Grouped command help by task. Separate from `--help`/`-h`
and a bare `keryx`, which keep printing the flat usage block above unchanged.

```
keryx help [group|command]
```

- `keryx help` (no argument) prints every command group, in onboarding order
  (Start here; Connect a model provider; Look and feel; Working in keryx
  shell; Project knowledge; Managed work; Automation; External agents, ACP
  and MCP; Maintenance and diagnostics), each with its commands and a
  one-line summary.
- `keryx help <group>` — a group slug (`start-here`, `connect`,
  `look-and-feel`, `shell-work`, `project-knowledge`, `managed-work`,
  `automation`, `external-agents`, `maintenance`) — prints just that group.
- `keryx help <command>` prints that command's full usage: the same rich
  help `keryx <command> --help` prints today (`flow`, `trigger`, `serve-mcp`
  and `governance` keep their own richer help; every other verb gets its
  `USAGE_BODY` usage block). `keryx help <slash-command>` (e.g.
  `keryx help /theme`) explains a `keryx shell` command, since those have no
  standalone CLI form.
- An unknown group, command or slash-command name exits non-zero and
  suggests the closest matches by edit distance.

In the OpenTUI shell, `/help` opens a tabbed modal built on the same grouped
table — one tab per group, arrow keys to move, Enter for a command's detail,
Esc to close. The readline shell, `--no-tui`, and the ACP host print the
same grouping as text, since a modal cannot render there. On a brand-new
`keryx shell` with no model provider configured yet, the modal opens once,
already on the "Connect a model provider" tab.

---

## doctor

One page: is this environment set up correctly.

```
keryx doctor [--json]
```

Every check reports `ok`, `warn` or `fail`, with a fix hint on anything that
is not `ok`:

- **version** — keryx's own version, and whether a newer release is
  available (`keryx version check`'s own cache/backoff; up to a 2s network
  call the first time).
- **bun** — the running Bun version against the floor `package.json`'s
  `engines.bun` declares.
- **ripgrep** — is `rg` on `PATH` (required by `keryx ctx rg` and the
  agent's `search_code` tool).
- **sandbox** — is the OS sandbox launcher (bubblewrap on Linux, Seatbelt on
  macOS) installed (`keryx sandbox status`'s own report).
- **providers** — which providers have a credential configured, by name
  only — never a value.
- **mcp** — config validity and trust/approval state for the MCP servers
  keryx connects to. This does **not** dial any server (unlike
  `keryx mcp doctor`, which does, and is named in the fix hint when a
  deeper check is needed) — connecting to every configured server, some of
  which are real network/subprocess operations with a 10-second default
  timeout each, would make this command's own 3-second budget impossible to
  hold on a project with several servers configured.
- **integrations** — drift in any installed editor/agent integration
  (`keryx integrations doctor --runtime all`).
- **standard** — Metaproject Standard warnings and errors
  (`keryx standard doctor`).
- **entrypoints** — where the managed `keryx:index` block, the managed
  ignore rules and the keryx-managed Claude hooks are, against where
  `agentEntrypoints` says they belong: an uncommitted copy in a file whose
  scope is local, a block still in `CLAUDE.local.md` or a keryx-generated
  `AGENTS.override.md` after the runtime went back to `shared`, a stale or
  oversized override, a local target missing in this checkout or not
  ignored. Warnings only; the fix is `keryx update`. Content the team
  committed in `HEAD` is the shared case and is not warned about.
- **worktrees** — `.claude/worktrees/<name>` entries (the agent harness's
  own transient per-agent scratch checkouts) that git no longer recognises
  as a real worktree — reported, never deleted.
- **graph-freshness** / **wiki-freshness** — read from the last
  `keryx gdgraph build` / `keryx wiki freshness` report, never recomputed
  here (recomputing either inside a command meant to run in under three
  seconds would make the budget impossible to hold, and would couple this
  command to two subsystems it otherwise only reads a file from).

Exits `0` unless at least one check is `fail`. `--json` emits
`{checks:[{id,status,detail,fix?}]}`.

In `keryx shell` (readline and the TUI), `/doctor` prints the identical
report inside the session — the same builder, never a second
implementation of any one check.

---

## setup

Print the Metaproject preparation guide. Read-only: it does not run `init`,
`update`, `sync`, or wiki enrichment.

```
keryx setup [init|refresh|repair]
```

| Argument | What it prints |
|---|---|
| _(none)_ | All three scenarios. |
| `init` | From scratch: scaffold, graph and the Standard and security-policy gates; wiki drafts, memory index, health and hooks as optional steps. |
| `refresh` | After a pull: refresh service files, rebuild only stale layers, re-check the wiki and the Standard. |
| `repair` | Partial or stale: read `standard doctor`, `status` and `modules status` first, then idempotent rebuild and every completion gate. |

Each scenario lists its steps, one `keryx` command per step. A step is marked
`[required]` or `[optional]` and carries the reason it is in the plan. The guide
ends with the prompt for a coding agent, generated from those steps: the project
root, "read `.metaproject/index.md` first", the required steps and the optional
ones, and the rules (stop at the first failed required step, stop and ask when
`keryx update` reports divergent files, never delete `.metaproject` or accepted
content, no `--force` beyond the listed commands, no commit or push). An unknown
argument, or more than one, exits non-zero and names the three choices.

In `keryx shell`, `/setup` opens the same guide in the TUI, one tab per scenario,
on the tab that fits the project: no `.metaproject/index.md` opens Init, a complete
workspace opens Refresh, a partial one opens Repair. `/setup init` opens that
scenario instead, and an unknown or extra argument prints the same error instead of
the guide. Readline prints the text. The TUI also has three keys and buttons:

| Key | Button | What it does |
|---|---|---|
| `c` | `[Copy prompt]` | Copies the generated prompt to the clipboard. |
| `o` | `[Optional: off]` / `[Optional: on]` | Adds or removes the optional steps in the list and in the prompt. |
| `r` | `[Run]` | Shows a confirmation card (scenario, the exact commands that will run), and on yes keryx runs the steps itself. |

Run needs no model and no external agent. On yes, keryx runs the listed steps in
order, in the project root, each as a background job with a description
(`setup 2/8: keryx sync --apply`) that shows in Background Jobs, so the composer
stays usable. Each step runs with the same keryx the shell is running on (its own
interpreter and entry script, never a `keryx` found on `PATH`). Optional steps run
only when Optional is on. A step whose command holds a placeholder
(`keryx integrate <editor>`, `keryx modules enable <name>`) needs a value from you,
so the card lists it as skipped and it never runs.

The transcript gets one line when the run starts, one line per step (`✓` or `✗` and
the command) and a summary. A failed required step stops the run; a failed optional
step is reported and the run continues. Repair's required diagnostic reads
(`keryx standard doctor`, `keryx status`, `keryx modules status`) go on after a
non-zero exit that reports findings (exit 1..125), and the finished line names
them. A `keryx update` that stops on a version divergence ends the run and tells
you to rerun that step by hand with `--accept-version` or `--keep-existing`; the
run never picks one. Killing a step's job (Background Jobs, `/interrupt`) stops
the run and says so. A second Run while one is active is refused. The steps start
through the session's job registry, so the same OS sandbox posture as `shell_exec`
applies. `keryx setup` and the readline form never run anything.

---

## shell

Start the interactive agent shell. Bare `keryx` prints CLI usage and does **not**
start it. Sessions are per-project. This section lists the options; the guide to
working in the shell starts at [The keryx shell](shell/index.md).

Set `KERYX_SHELL_STARTUP_TRACE` to a JSONL destination for opt-in startup timings.
See [Diagnose shell startup](guides/shell-startup.md) for fields and limitations.
The interactive shell and a Desktop session allow at most three retries per pending model round for
OpenAI HTTP 403 with the exact message
`Our servers are currently overloaded. Please try again later.`, using cancellable
backoff. Other transient errors do not reset the counter. Ordinary authorization
failures do not qualify; non-interactive behavior is unchanged.


```
keryx shell [-c|--continue] [-r|--resume [id]] [--fork|--take-over]
            [--provider <p>] [--model <m>] [--base-url <url>] [--agent|--chat]
            [--tui|--no-tui] [--name <name>] [--guard] [--debug]
            [--permission-mode ask|trust|auto | --ask | --trust | --auto]
            [--review-system inherit|review-auto]
            [--deny-tools <a,b>] [--allow-tools <a,b>]
            [--events-file <path>] [--events-max-field <n>] [--] ["<prompt>"]
keryx shell --print "<prompt>" [--retry-limit <seconds>] [the options above]
```

| Flag | Description |
|---|---|
| _(default)_ | Full-screen OpenTUI renderer plus the agent, whenever `stdout` is a TTY. |
| `"<prompt>"` | One positional argument: submitted as the session's first turn once the composer is ready (after any resume picker), through the same path as a typed line, so the session stays open afterwards. It always goes to the model as a turn, even when it starts with `/`: a leading `/` is not read as a slash command. Quote it as one argument; put `--` before a prompt that starts with `-`. A bare `-r` takes the next word as the session id or title, so write the prompt before it (`keryx shell "<task>" -r`) or after `--` (`keryx shell -r -- "<task>"`). Two positionals, an empty one, one with `--print` or with `--chat` are refused, and a lone `help` prints this help. In the readline shell it is the first line the REPL reads; the provider picker never sees it, and the agent/chat question is skipped because the prompt runs in agent mode. This is how herdr-core starts an agent with a task — see [Run Keryx in the Herdr app](guides/herdr.md). |
| `-c`, `--continue` | Resume the most recent session for this project that no other shell has open. When it skips a newer session, it prints that session and its holder. |
| `-r`, `--resume [id]` | Resume a specific session; without an id, pick one interactively. Without a TTY, bare `-r` uses the latest session no other shell has open. |
| `--fork` | With `-r <id>`: fork a session another shell has open, and continue in the fork. |
| `--take-over` | With `-r <id>`: take over a session whose holder is stale — on this host, process alive, but no longer heartbeating. Refused while the holder is live. |
| `--provider <p>`, `--model <m>` | Skip the provider/model picker. The provider is called at the address saved for it, if there is one; `--base-url` wins. |
| `--base-url <url>` | Point the provider at a custom endpoint, given without the `/v1` path. `openai`, `anthropic` and `gemini` send their requests there but refuse a private or loopback host (for a server on this machine use `ollama` or an OpenAI-compatible provider); `openai-codex` refuses another endpoint. Without `--provider`, `keryx shell` uses only a model server answering at the address (or a saved selection that already is at it); otherwise it stops and sends nothing, so no provider key goes to an address you did not name a provider for. |
| `--agent` / `--chat` | Agent mode with tools, or chat without them. |
| `--tui` / `--no-tui` | Force the full-screen renderer, or fall back to the line-based readline shell. |
| `--permission-mode <mode>`, `--ask`, `--trust`, `--auto` | The [permission mode](guides/permission-modes.md) of this session. The last of these flags wins. Without one: the project's saved default, else `ask`. Ignored with `--chat`. |
| `--deny-tools <a,b>` | Withhold these tools from the session: the model does not see them. Comma-separated, repeatable. An unknown name is refused, and the message lists the valid ones. |
| `--allow-tools <a,b>` | Give the session these tools only; every other one is withheld, tools of connected MCP servers included. `--deny-tools` still removes from what is left. |
| `-p`, `--print "<prompt>"` | Run one agent turn on this prompt in line mode and exit. Nobody can answer an approval, so a call that would ask is denied. Exits `0` when the model answered, `1` when it did not (a provider error, a stopped turn, an empty reply); `turn_end.errorMessage` in the events file has the reason. See [One-shot runs](shell/automation.md). |
| `--retry-limit <seconds>` | In line mode (`--no-tui`, `--print`): the longest one model request may wait for retries before the turn ends with its error. Default: it retries until you cancel. |
| `--events-file <path>` | Append a transcript, one JSON object per line: `turn_start`, `assistant`, `tool_call`, `tool_result`, `usage`, `recovering`, `turn_end`. |
| `--events-max-field <n>` | Cut each field of that transcript at `n` characters. Default `4000`. |
| `--debug` | Record the session to `~/.local/share/keryx/debug/<run>/` (`shell.ndjson`: terminal-input state, stdin calls with stacks, key names but never typed text, dialogs, tools, agent state) and start a watcher process (`watcher.ndjson`) that re-arms terminal input if the shell stops reading it. The newest run is named in `debug/latest.txt`. |
| `--name <name>` | Set this shell's bus name. Names follow D-06: lowercase letters, digits and `-`, up to 32 characters. `all`, `cli` and `system` are reserved. If a live shell already holds the name, the new shell gets `<name>-2`. |
| `--guard` | Turn on the turn guard for this session only (TUI, agent mode; off by default). `/guard on` turns it on for every future session too. |
| `--review-system <inherit\|review-auto>` | Who answers a review run's approval questions. `inherit` (default) follows the permission mode; `review-auto` answers them itself (reviewer spawns, `ask_user` menus) while destructive, credential, publish and hook-tightened calls still ask you. A call you refuse stays refused (same fingerprint, any spelling: "refused earlier: choose another path", no modal) until the shell restarts. Saying "сделай автоматическое ревью" in the session has the same effect. See [Review system](guides/permission-modes.md#review-system). |

The renderer falls back to readline gracefully when the TUI cannot start, and
off a TTY the shell is non-interactive by default.

An interactive shell joins the agent bus at start, printing `bus: joined as @<name> · <n> peers`. Inbound messages appear as `⇄ [#<seq>] @from kind: preview` — the sequence number and the message's short id (its first 8 characters). The `/bus` slash command offers `list` (show peers), `send @x` or `@x text` (send a message), `ask`, `reply <#seq|id-prefix> <text>`, `name <new>` (rename this shell), `pause [@name|@all] [--scope turns|git-publish|advisory] [--ttl 30m] <reason…>` (create a pause lease held by this shell; target and scope default to `@all` and `turns`), `resume [leaseId]` (end a lease this shell holds — the id defaults to its own), and `override [leaseId]` (release just this shell from a lease that targets it — the id defaults to whichever `turns` lease currently holds it). `/bus reply` resolves its first argument against the last 200 rendered events — a bare or `#`-prefixed sequence number, or a unique prefix (at least 8 characters) of a message's id — and always replies to that sender's underlying instance, so it still reaches them even if they renamed since; an argument matching no rendered message is refused with one line. The bus stays off when `KERYX_BUS=off`, shell config `bus.enabled: false`, or a CI environment is detected, printing `bus: off (<reason>)`.

While a `turns` pause lease applies to this shell, an operator line at the readline prompt does not start a main-agent turn: it prints one line naming the holder, the reason and the remaining TTL, keeps the line, and runs it once the lease is resumed, overridden with `/bus override`, or expires. `/bus` and `/exit` still work while held.

When the bus is joined, peer messages also reach the agent as tool-provenance context. An idle agent is woken by a question, reply, handoff or name-addressed notice, with the wake capped by the same auto-wake limit as task notifications; readline shows `bus: N message(s) pending` and delivers them on the next turn. The agent has two tools: `bus_list` (read peer names and message log) and `bus_send` (send a message to a peer or broadcast).

One shell holds a session at a time. `-r <id>` on a session a live shell holds
offers fork, view or cancel in an interactive run, plus take over when the
holder is stale; a non-interactive run exits `1` with a `--fork` hint instead.
Invalid combinations are refused: `--fork` or `--take-over` without `-r <id>`,
both together, or either with `-c`.

If a TUI session stops reacting to the keyboard and mouse while it still draws
(spinner and timer running), run `kill -USR2 <keryx pid>` from another
terminal: every session re-arms its terminal input on `SIGUSR2`.

**Turn guard** (opt-in, off by default). After an agent turn ends with a final
message, the guard checks — advisory only, never blocking — whether the
request looks done and whether the message contradicts what the tools really
did (a claimed passing test suite when the last test run failed, a failure
never mentioned, or a claimed action such as "I created / wrote / ran / pushed /
deleted …" that no tool call of the turn could have done; negated or future
wording raises nothing, and a turn with no tool calls is not checked for it). A likely-incomplete or contradicted turn prints one compact
notice line; `/guard` opens a modal with this session's history, each entry's
deterministic facts, Jev's probabilities when it was asked, and the reason.
Deterministic contradictions are caught even without a Jev credential. Turn on
for one session with `--guard`, or persist it with `/guard on` (`/guard off`
turns it back off); the setting lives in `ShellConfig.turnGuard.enabled`
(`~/.local/share/keryx/auth.json`). A turn with no tool calls and a short
reply to a short question is skipped without asking Jev. When the guard IS
asked (i.e. no deterministic contradiction already decided the turn and it
was not skipped as trivial), the turn's user request, the final assistant
reply, and the deterministic facts (tools called and failures, files
written/edited, commands run and their exit status, tests run and their
pass/fail counts) are sent — redacted through the same security service every
other Jev-backed review command uses — to Jev on OpenRouter.

**Turn routing** (opt-in, off by default). With `/route on`, each message runs on the
model of the routing table's `default` category instead of the session's own model.
When that category is `auto`, the classifier chain of the routing settings first sorts
the message into a category and a model class; the entry of that category then decides,
or the class when the category has none. Without a chain, or when it fails, times out
(`classifier.timeoutMs`, 3 seconds by default) or stays below `classifier.minConfidence`
(0.7 by default), `classifier.onFailure` applies: the session's model unless you
changed it. With nothing configured, `/route on` changes nothing. A slash command is
never classified.

A routed turn prints a tag with the category and the model, and the sidebar shows
whether routing is on. When the table names a model that cannot be used, the turn does
not start and the shell prints `[route blocked: …]` with the reason. `/route off` turns
it off, bare `/route` prints the state; the setting is `routingClassifier.enabled` in
`auth.json`. See [Models and routing](shell/models-and-routing.md#route-your-turns).

---

## sessions

Inspect the append-only agent sessions recorded for the current project.

```
keryx sessions list [--hub] | fork <id> | export <id> | path | sync [<id>] [--json]
keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]
keryx sessions share <id> --project | --private [--json]
keryx sessions forget <id> [--yes] [--json]
```

| Subcommand | Description |
|---|---|
| `list` | Print the sessions recorded for this project, newest first. Forks are marked `↳`. The `LIVE` column reads `live` when a shell has the session open, `stale` when its holder stopped heartbeating, and is blank when no shell holds it. `--json` prints the rows as JSON, each with a `live` field: `"live"`, `"stale"` or `null`. A session that was driven from a Telegram topic has a `⇄ remote <topic>: <from> - <to>` line under its row, one span per time `/remote-control` was on, and its JSON row carries `"remote": { "name", "intervals" }`; the `keryx shell -r` picker marks it `⇄ remote`. |
| `fork <id>` | Branch a session: a new session with the same history and `parentSessionId` set to the original. `--title "<t>"` names it, `--json` prints the result as JSON. Writing to the fork never touches its source. |
| `export <id>` | Emit one session in full, for archiving or review. |
| `path` | Print the directory sessions are stored under. |
| `sync [<id>]` | Send session history to the Team Hub now. Without an id: every session of this project that has unsent history, without waiting for a retry delay. With an id (full, short or a unique prefix): that session, whether or not anything is queued for it, including one that stopped at a size limit; a session with no record of an interactive turn (never synced and nothing queued) is refused. One line per session says what happened: lines appended, history replaced under a new generation, up to date, stopped, blocked or failed, with the reason. When a session meets something that holds for the whole checkout (the token, the project scope, sync disabled on the Hub), or the Hub gives no usable answer for two sessions in a row, the sessions after it are not tried and a last line says how many; they stay queued, and the sessions with the fewest failed attempts go first on the next run. A `failed` result carries `queued`: `false` means nothing retries it by itself. `--json` prints `{ schemaVersion, project, mode, results, refusal?, notAttempted? }`. Exit code `0` when every session named was sent or was up to date (also when nothing was waiting); `1` when sync is off for the checkout, the session is unknown, or any session was not sent. |
| `list --hub` | Print the sessions stored on the Team Hub that you may read, for the Hub project this checkout is connected to: one row per session with its Hub session id, visibility, owner, the machine it was written on, when it was synced, its git state (`branch@commit`, with `+` for uncommitted changes) and its title. A row written by this installation is marked `*`. The list is read page after page to the end; when it reached the page limit first, a last line says it was cut. `--json` prints `{ schemaVersion, project, hub: { url, projectId }, sessions, truncated }`, each session `{ id, title, ownerLabel, ownerId, visibility, machineLabel, projectPath, localSessionId, syncedAt, git: { remote, branch, head, dirty }, generation, lineCount, fromThisInstallation }`; the token and the name of its variable are not in it. An empty list prints a line saying so. `list` without `--hub` is the local listing. |
| `pull <hub-session-id>` | Restore a session stored on the Hub as a **new local session** in this checkout, or in the one `--into <path>` names (it must be connected to the same Hub address and project). The identifier is a Hub session id, or a local session of this checkout that was synced (full, short or a unique prefix); an identifier that fits several local sessions is refused and the message names them. Prints the new local session id, the title, the context and archive line counts, how many tool outputs were withheld (their full output stayed on the machine that wrote it), and how the recorded repository, branch, commit and uncommitted-changes state compare with the checkout. When the session was recorded in another repository, a terminal is asked first, naming both repositories; without a terminal the command refuses unless `--yes` is given, and a confirmation is recorded in the new session with its time. It ends with the way to continue: `keryx shell -r <short id>`. A pulled session has no slate and no rewind data, and its first turn carries a note naming where it came from. `--json` prints `{ schemaVersion, hubSessionId, sessionId, shortId, title, project, contextLines, archiveLines, withheldOutputs, repositoryMismatchConfirmed, comparison, resume }`. Exit code `0` when the session was restored; `1` when it was refused (not connected, another Hub project, a session you cannot read, a download that changed or does not match its digest, a repository that was not confirmed). Nothing is created by a refusal. |
| `share <id>` | Set who can read a session you own: `--project` lets everyone with access to the project read it (agents and shared tokens included), `--private` makes it readable by you alone again. Exactly one of the two flags. `<id>` is a local session (full, short or a unique prefix) that was synced, else a Hub session id. Prints the new visibility and one sentence on who can read the session now. A person who is not the owner is refused (`Only the owner of this session can do that`), and a session that is private to its owner answers anyone else with the same words as one that does not exist. `--json` prints `{ schemaVersion, hubSessionId, title, visibility }`. Exit code `0`, or `1` when refused. |
| `forget <id>` | Delete the Hub copy of a session you own. It asks on a terminal first (the Hub copy is removed, the local session stays, sync stops for it, and this cannot be undone); without a terminal it refuses unless `--yes` is given. After the Hub confirms, the local session's sync state records the stop and its queue entry is dropped, so nothing is sent for it again; its history files are not touched. While the session is being uploaded the command refuses with `upload-in-progress` and deletes nothing. A session that is already deleted is reported as such with exit code `0`. `--json` prints `{ schemaVersion, hubSessionId, outcome: "deleted" \| "already-deleted", localSessions: [{ id, stopped }] }`. Exit code `0`, or `1` when refused or declined. |

The `SYNC` column of `list` is the state of the session's copy on the Team Hub:
blank (never synced), `pending` (history waits to be sent), `synced`, `retrying`
(a send failed and is tried again), `failing` (it kept failing; still retried,
more slowly), `blocked` (something on your side or the Hub's must change first)
or `stopped` (sync of this session ended: it was deleted on the Hub or reached a
size limit). The column is printed only when at least one listed session has a
state. A `failing`, `blocked` or `stopped` session has a
`! sync <state>: <reason>: <last error>` line under its row. In `--json` every
row carries `sync`: `null`, or `{ state, reason, detail, attempts, at }`.

Session sync has three modes per checkout, set with
`keryx hub session-sync off|manual|auto`: `off` (the default) records and sends
nothing, `manual` records which sessions have unsent history and sends only when
`keryx sessions sync` runs, `auto` also sends in the background after each turn
and when the shell or the agent server exits. Only interactive sessions are
sent: a session of an unattended run or of an external agent is refused in every
mode. The token is read from the environment variable the checkout's Hub binding
names (`KERYX_HUB_TOKEN` unless `keryx hub connect` was given another name); it
must be a personal token, and its value is never printed or stored by sync. The
binding is looked up at the checkout root (the git top level), so run
`keryx hub connect` there: a connection made only from a subdirectory is not
used. A running shell also sends history another checkout left queued, but only
when that checkout is bound to the same Hub address and the same token variable.
A `keryx shell` run that is not interactive (`--print`, or the line-mode shell
with input that is not a terminal) and `keryx acp --profile editor` run no sync
client.

Setting the environment variable `KERYX_SESSION_SYNC=off` turns the background
sync client off for one process, whatever the checkout's mode: a `keryx shell`
or `keryx acp` started with it records and sends nothing. `keryx sessions sync`
is a command you run yourself and is not affected by it.

`list --hub`, `pull`, `share` and `forget` use the checkout's Hub binding (looked
up at the checkout root) and the token variable it names. Each exits `1` with a
one-line reason on stderr when the checkout is not connected, its binding cannot
be read, the token variable is empty (the line names the variable, never its
value), the Hub refuses the token, or the Hub refuses or does not answer; with
`--json` the same refusal is also printed on stdout as
`{ schemaVersion: 1, refusal: { reason, message } }`. An unknown flag is refused
by name, and a missing argument prints the usage line. Titles, owner and machine
labels, repositories and paths that come from the Hub are printed with control
characters escaped.

`session` is accepted as a singular alias. Sessions are per-project — isolated by
git root, or by absolute cwd outside a repository — so `list` never shows another
project's work. The [harness page](./harness.md#sessions) covers what a session
holds and what forking copies.

## acp

`keryx acp` makes keryx speak the
[Agent Client Protocol](https://agentclientprotocol.com) (ACP) v1: an editor
or another ACP client launches it as a **subprocess** and talks to it over
its stdin/stdout — newline-delimited JSON-RPC 2.0 in both directions, no
`Content-Length` framing (not LSP framing). It is not something a person runs
interactively; the client owns the process's lifetime and the conversation.

```
keryx acp [--profile editor|shell|assistant] [--provider <p> --model <m>] [--base-url <url>] [--data-dir <dir>]
```

**Profiles.** `--profile` picks what the connection offers. `editor` (the
default) is everything the rest of this section describes, unchanged. `shell`
is what the keryx desktop app launches, and is open to any ACP client:

- **Tools:** the roster `keryx shell` builds, from the same factory, minus
  the bus, scheduling and operator-confirm tools — so `spawn_subagent` (one
  per session, children on the session's model, every dispatch gated like
  `keryx shell`'s, so orchestrator skills such as flow-orchestrator run),
  `web_fetch`/`web_search`, background shell tasks (`shell_task_*`), the
  execution-plan tools, workspace and Slate tools, and one `search_tool`/
  `use_tool` pair over keryx's own configured MCP servers merged with the
  client's `mcpServers` (a client server whose name keryx also configures is
  not used, and the session is told so). Each session has its own shell-task
  supervisor; a task keeps running while the client works in other sessions
  and is killed only when the session is released (see **Live sessions**
  below) or the connection ends. `read_file` still goes through the client's `fs/read_text_file` when
  the client advertises it.
- **`ask_user`:** offered only when the client sends
  `clientCapabilities._meta.keryx.askUser: true` at `initialize`. keryx then
  asks with the agent → client request `_keryx/ask_user`
  (`{sessionId, question, options: [{label, description}], multiSelect: false}`,
  extras such as the recommended label in `_meta.keryx`); the client answers
  `{outcome: "answered", answers: ["<label or free text>"]}` or
  `{outcome: "cancelled"}`. A cancel, an error or a cancelled turn reaches the
  model as a declined question.
- **Permission modes:** `session/new` and `session/load` return
  `modes: {currentModeId, availableModes}` with `ask`, `trust` and `auto` —
  the shell's own modes and gate. A session starts in the project's saved
  default mode, else `ask`; `session/set_mode {sessionId, modeId}` or
  `/mode <ask|trust|auto>` switches it from the next tool call and sends
  `current_mode_update`. A call a mode let run unasked gets a
  `tool_call_update` with `_meta.keryx.autoApproved: true` on its own id;
  escalated calls (destructive in `trust`, credential-touching in every mode,
  anything after untrusted content entered the turn) are still asked and never
  offered `allow_always`. The mode is not saved. Each
  `session/request_permission` says why keryx asks in
  `toolCall._meta.keryx.reasons`: `untrustedOrigin`, `credentials`,
  `destructive`, `publishLease` (with `publishLeaseDetail` naming the holder
  when known), `hcLaunch`, `hookAsk` and `alwaysAsk`, each present only when it
  holds — an empty object is a routine ask.
- **Live sessions:** every session a `session/new` or `session/load` opens is
  held by the connection beside the others, and opening one releases none. Each
  keeps its own turn, mode, model, usage, client MCP servers, plan and shell
  tasks; a turn in a session the client is not showing keeps running, and its
  `session/update`s, permission requests and `_keryx/ask_user` questions carry
  its `sessionId`. A `session/load` of a session the connection holds rebuilds
  nothing: it replays the transcript and answers with the session's current
  mode and model (its `mcpServers` are not started), and is refused while the
  session's turn runs. At most 8 sessions are held: past that, the least
  recently used session with no running turn, no running shell task and no
  request in flight is released — its lease goes back (so `keryx shell
  --resume` can open it), its client MCP servers stop unless another session
  uses the same list, and its hooks end with `SessionEnd` — and keryx sends the
  notification `_keryx/session_released {sessionId, reason: "idle-cap"}`.
  Later requests for it get `Unknown ACP session` until it is loaded again; a
  load restores its permission mode, model and usage totals. A client that
  switches the shown session locally sends the notification
  `_keryx/session_shown {sessionId}` (no reply; an id the connection does not
  hold is ignored), so the switch counts as use for the least-recently-used
  choice. The request `_keryx/session_flags {sessionId, cwd?, archived?,
  pinned?, flow?, subject?}` archives/unarchives, pins/unpins, links to a flow
  package (`flow: null` unlinks) or binds to a GitHub pull request or issue
  (`subject: {kind: "pr"|"issue", repo: "owner/name", number, url,
  repositoryId?}`, where `url` is the github.com page that agrees with the
  other fields; `subject: null` unbinds) a stored session (kept in its
  `flags.json`), and answers `{hasIssue?, archivedAt?, pinnedAt?, flow?,
  subject?}`. A subject that is not a github.com pull request or issue is
  refused. The change is written under a per-session lock. A writer waits for
  the lock; a lock older than 2 seconds counts as abandoned and is taken over;
  when the lock still cannot be taken within 3 seconds, the request is refused
  with a message ending in "retry". A session that was moved to the trash is
  refused with "no session …" and is not recreated. `session/list` reports set flags
  as `_meta.keryx`, together with `messageCount` (the messages the session
  holds; 0 for a session nobody has written in). The request `_keryx/session_trash {sessionId,
  cwd?}` moves a stored session to the system trash (macOS `~/.Trash`, the
  freedesktop trash on Linux) and answers `{trashedTo}`: a held idle session
  is released first; one with a running turn or task, or held by another
  keryx process, is refused. When every held
  session is busy none is released. A `session/new` or `session/load` that
  fails gives back only the session it was opening. The `editor` profile keeps
  every session until the connection ends.
- **Session updates:** `plan` when the execution plan changes (and on
  `session/load`), `usage_update` after every model call (`used`/`size` per
  ACP, plus `_meta.keryx.call`/`turn`/`session` input and output token
  totals), and `session_info_update` with the session title. Three more report
  Team Hub state: `_keryx/hub_share` (`{ hubShare: { state } }`, the live
  share is `off`, `connecting`, `shared` or `lost`), `_keryx/hub_share/turn`
  (`{ phase: "started" | "finished", turnId }` around a turn a Hub message
  started) and `_keryx/session_sync` (`{ sessionSync: { state, reason?,
  message? } }`, the state of the session's copy on the Hub).
- **Team Hub sessions:** the request `_keryx/hub_sessions {cwd}` lists the
  sessions stored on the Hub for that project (`{ sessions, truncated? }` or
  `{ unavailable: { reason, message } }`; it reads at most two pages of 100),
  and `_keryx/hub_session_pull {cwd, hubSessionId,
  confirmRepositoryMismatch?}` restores one as a new local session
  (`{ sessionId }`, `{ confirm: { recorded, current } }` or
  `{ refused: { reason, message } }`). The client may stop either one with the
  notification `$/cancel_request {requestId}`; the stopped request still
  answers, with reason `cancelled`. Only these two requests can be stopped this
  way; a turn is stopped with `session/cancel`. The shapes are in the
  [desktop client specification](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/keryx-desktop-client/specification.md),
  sections 3.9.5c to 3.9.5e.
- **Turns from the Hub or Telegram:** a turn started by a message from the
  Team Hub or from Telegram always runs in `ask`, whatever the session's
  permission mode.
- **Discovery:** `initialize` carries `_meta.keryx = {profile, profiles,
  extensions, liveSessions: true, issuePreparation: true, minDesktopVersion,
  terminalResults: true}` in this profile; `_keryx/info` answers
  `{version, profile, profiles, extensions}` in either profile (plus
  `liveSessions`, `issuePreparation`, `minDesktopVersion` and
  `terminalResults` at the top level in this one), and
  `agentInfo.version` is the keryx version. `terminalResults: true` says that
  `session/prompt` takes `_meta.keryx.terminalResults` (the results of the
  desktop's Run button), only from a client that advertised
  `_meta.keryx.terminalResults: true` in its `initialize` client capabilities.
- **Assistant-sent prompts:** `session/prompt` also takes
  `_meta.keryx.source: "assistant"`, which Keryx Desktop sets on a text the
  assistant chat sent to this session. keryx stores it with the message
  (`context.jsonl` `source`), replays it as `_meta.keryx.source` on the
  `user_message_chunk`, and never names the session from it. Any other value
  is ignored.

`assistant` is the operator assistant's chat, which the desktop app launches
for its Assistant view. It behaves as `shell` in every point above, with these
differences:

- **Root:** every session is bound to the assistant workspace
  (`~/.keryx/assistant`, created owner-only when missing), whatever `cwd` the
  client sends, and also when a parent directory is a git repository (the
  workspace and its parent `~/.keryx` are owner-only). Session listing and
  loading, `_keryx/hub_sessions`, `_keryx/hub_session_pull` and
  `_keryx/routing/get|set` use the workspace too and ignore the `cwd` the client
  sends; in the `shell` profile they keep reading the client's project.
- **Tools:** the `shell` roster plus `projects_list` (the project registry
  merged by path with the local projects Keryx Desktop states in the client →
  agent notification `_keryx/assistant/desktop_projects {projects: [{path,
  name?}]}`, each statement replacing the last: name, path, projectId when
  registered, `registered`, `desktop`, `initialized`; a project whose folder
  is gone is left out and counted in `missingFolders`), `sessions_list` (the
  machine's live sessions with the sources that saw them, and which sources
  answered) and `project_session_send {project, text, newSession?, model?}`. The `sessions_list`
  result is untrusted: session names are other processes' text, so a
  `project_session_send` later in the same turn asks the operator in every
  permission mode (`trust` and `auto` included). `project` may also be given
  as `projects_list` shows it (control characters stripped), and the send's
  approval is a tool call of ACP kind `other`. The send is gated by
  the session's permission mode like any other mutating tool; only after it
  is allowed does keryx send the agent → client request
  `_keryx/assistant/send_to_project {sessionId, project, text, newSession,
  mode?, model?}` (`project` is the project's path; `model`, for a new
  session only, is the one the call names, else keryx shell's saved
  provider/model read at the send, else the chat session's own; none when
  that value is not a model value of at most 200 characters without control
  characters), which the client answers `{opened: true, sessionId?, model?:
  {value, applied, reason?}}` or `{opened: false, reason}`. The tool result
  of a new session carries `model` and `modelSource` (`requested`,
  `project-default` or `chat`), or `model: "default"` and `modelNote` when
  the session could not run it or none was sent. keryx sends it only to a
  client that set `clientCapabilities._meta.keryx.assistantSendToProject: true`
  at `initialize`; for any other client, and for a project neither list
  holds or whose folder is gone, the tool returns an error and nothing is
  asked or sent. A client switches the new session with
  `session/set_config_option` and `_meta.keryx.rememberModel: false`, which
  changes that session's model without saving it as the default for new
  sessions. The
  request is listed in `_meta.keryx.extensions` of this profile only.
  `project_session_set_model {project, session?, model}` switches an open
  project session the chat sent work to (queued sends included) onto another
  provider/model, for that session only: the same request goes out marked
  `{setModel: true, projectSessionId, model, text: ""}`, and the client
  answers `{opened: true, sessionId, model: {value, applied, reason?}}`. It
  is refused, with nothing sent, when the session waits on a question or
  permission card keryx knows of; the client refuses it (`applied: false`)
  while the session runs a turn or a command or has a queued prompt. The tool
  result is `{applied, model, sessionId, reason?}`. It is `write`-risk like
  the send, with an ACP kind of `other`; the saved default model never changes.
  `project_session_send` with `sessionId` sends to that open session only: the
  request carries it as `projectSessionId`, and a client whose project shows
  another session sends nothing and answers `{opened: false, reason:
  "other-session: <id of the open one> …"}`. It needs a client that set
  `_meta.keryx.assistantSendTargetSession: true`; for any other the tool refuses
  and nothing is sent, since an older client would ignore the field.
  `project_session_ask {project, question}` and `project_session_stop
  {project, sessionId?, thenSend?}` go to a client that also set
  `_meta.keryx.assistantSessionControl: true`. An ask goes out marked
  `{ask: true, question, text: ""}`, and the client answers `{opened: true,
  sessionId, ask: {answer | error, status}}` from the project's open session's
  Side path (`_keryx/side_question`, which now answers an idle held session
  too); `status` carries `busy`, `turnRunningMs`, `lastTool`, `queueLength`,
  `queuePaused` and `waitingOnCard`. It is `read`-risk and its result is
  untrusted. A stop is `write`-risk and always takes the operator's
  confirmation card naming one session (`sessionId`, or the only session of
  that project the chat sent work to; otherwise it is refused before the
  card); it goes out marked `{stop: true, projectSessionId}` with no text, or, with `thenSend`, as a send of that text marked `stop`
  (so its reply follows like a send's; a paused queue stays paused and
  sends only that text). The client answers `{opened: true,
  sessionId, queued?, stop: {stopped, queueLength, queuePaused}, sent?:
  false, sendReason?}`. Keryx Desktop answers both only for a project one of
  its views already shows (`not-open` otherwise) and opens nothing for them.

  Desktop answers once per request: `{opened: true, sessionId, queued?: true,
  paused?: true}` or `{opened: false, reason}`. When the project's session is
  busy (a turn, a command such as `/compact`, or a load), the text goes into
  that session's composer queue and the answer carries `queued: true`; it is
  sent when the session is free. When that queue is paused the answer also
  carries `paused: true`: the text is sent only when the operator resumes that
  project's queue, and the tool result says so (`sent: false, queued: true,
  paused: true`). At most 16 texts wait for one project view (more answer
  `queue-full`). Desktop answers `open-failed` when the project has not opened
  within 30 s, and `timeout` when its session has not taken the text 45 s
  after that. A refusal reason starts with one of `invalid`,
  `path-missing`, `open-failed`, `queue-full`, `not-ready`, `cancelled` (keryx
  withdrew the send before a session took it), `closed`, `timeout`; each means
  nothing was sent. A text the session took but did not report on within a
  further 120 s, or whose view closed first, is answered with a JSON-RPC error
  (code `-32000`) saying whether it was sent is unknown.
- **Send wait:** a client states the longest it takes to answer a send whose
  text no session took as `clientCapabilities._meta.keryx.assistantSendToProjectAnswerMs`
  at `initialize`; Desktop states its open bound plus its session wait (75 s).
  keryx waits that long plus 5 s (the stated bound is held to at most 10 min),
  or 60 s for a client that states none. Past its wait the tool reports that
  whether the text reached a session is unknown and to check `sessions_list`
  before sending again. An answer that arrives after keryx stopped waiting
  (its wait ran out, or the turn was stopped, whether or not a view had taken
  the text; a stop before any view took it gives a late `cancelled`) is not
  lost: keryx writes it into the assistant chat as a system note (the session
  the text reached after all, or why nothing was sent) and logs it to stderr.
  The note is shown to the operator only; the model never sees it.
- **Model:** the chat starts on `chat.provider`/`chat.model` of the assistant
  config when both are set (flags win), on keryx shell's saved selection
  otherwise; a model picked in the chat is saved to those keys. They are read
  again for every new session, so a change saved while the chat runs applies
  to its next session. The endpoint is the one keryx shell saved for that
  provider (its `baseUrls` entry; for `ollama`, else the saved `baseUrl` when
  it is the shell's saved provider); `--base-url` wins.
- **Approvals:** an approval the session raises is also written to the
  assistant's inbox with asker `assistant-chat` and posted to the assistant's
  Telegram topic without a model call; the assistant never answers it. The
  relay has no deadline by default (`deadlineSeconds` 0 in the assistant's
  `config.json`): it waits until the approval is answered or the session
  settles it. With a deadline set, as read when the approval was raised (a
  later raise does not extend it), after it the chat card is the only place to
  answer, and the row is closed `dropped` (`deadline-passed`). A row whose
  session process is gone is closed `dropped` (`session-gone`).

Any other value of `--profile` is a usage error: keryx exits with status 2
before reading stdin.

**Provider and model.** With no flags, `keryx acp` uses the provider and model
`keryx shell` would start with in the same place — it calls the shell's own
start-up resolution, not a copy of it: the selection `keryx shell` saved the
last time you picked one (in `auth.json` under keryx's config directory,
`~/.local/share/keryx/` on Linux and macOS), with saved logins refreshed first
and your saved API keys applied the same way. `--provider` and `--model`
override that, and must be given together. The per-provider settings the shell
applies at launch come along through the same resolvers: saved `modelParams`
(`temperature`, `maxOutputTokens`, `timeoutMs`), the output-token budget, and
the saved reasoning effort (each still overridable by its environment
variable). What has no ACP equivalent is the shell's in-session state — a
`/reasoning` or `/model` change made inside a running shell applies to that
shell only. What `keryx shell` does beyond that — detecting
providers and asking you to pick — has no equivalent here, because there is
no one to ask over this wire; so run `keryx shell` once and pick, or put both
flags in the arguments your client launches `keryx acp` with. `--base-url`
overrides the endpoint, as in the shell; `--data-dir` overrides where sessions
are stored (mainly useful for a sandboxed client integration test).

**Switching model from the editor.** That launch model is where a session
starts, not where it has to stay. Every `session/new` and `session/load`
response carries `configOptions` with one `select` option of category
`model` — the editor's model picker — whose `currentValue` is the model the
session is running. Its values are `<provider>/<model>` for every model keryx
can run here, from the same source `keryx shell`'s picker uses: the providers
it detects (with your saved API keys) and each one's model list, narrowed to
providers that have a usable credential — the shell's picker also lists
providers you have not configured yet so you can enter a key, and an editor
has nowhere to enter one. Each provider is reached at the endpoint the shell
would use (a per-provider endpoint you saved in the shell wins), and Ollama is
probed at `--base-url` only, as in the shell. The launch model is always in
the list. Building the list touches the network, so it is started at launch
and a new session waits for it at most 8 seconds: a list not ready by then is
not waited for — that session offers only the launch model, stderr says so,
and the next session asks again. If the list was still building, that session
is not left with one entry forever: once it arrives, keryx sends that
session's picker one `config_option_update` with the complete list (the model
already running stays selected) — nothing arrives if the list fails, or if
the session or connection has ended first. Choose one
in the editor (`session/set_config_option`, answered with the complete,
updated `configOptions`) or type `/model <value>` (a bare model id works when
only one provider has it; keryx then sends `config_option_update`). The
switch is per session, applies **from the next turn** — a turn already
running finishes on the model it started with — and builds the provider the
way the launch did: saved logins refreshed first, the shell's own provider
factory, the new provider's saved settings. A value that is not in the list,
or a provider that turns out to have no usable credential, is refused with
the reason and the session stays on its model; of two switches in flight,
the one requested later wins, and one that fails leaves the other in effect.
Nothing is saved: `keryx shell`'s selection is left as it was.

A **loaded** session continues on the model it last ran — the session record
names it — when that model is still in the list here; otherwise it continues
on the launch model, and keryx says so in the session (`keryx: this session
last ran …, but …; it continues on …`). A session this connection has already
run keeps the model it has now.

**Reasoning effort** is a second config option, of the spec's category
`thought_level` (id `thought_level`), published next to the model option when
keryx knows which effort levels the session's model accepts (its capability
profile's `reasoning.levels`; see
[Reasoning effort and output budget](#reasoning-effort-and-output-budget)).
Its values are `off` and then those levels, lowest first; its `currentValue`
is the level the next turn sends, clamped to them. A model whose levels are
unknown gets no such option. Choosing one with `session/set_config_option` is
the same as typing `/reasoning <level>`: the session's own level, the highest
tier of the precedence, from the next turn, and — as in the terminal — saved
as keryx shell's `reasoningEffort`, so sessions opened afterwards (on this
connection, in a new `keryx acp`, or in `keryx shell`) start from it. Sessions
already open keep the level they started with. A model with its own default
effort still takes it after a restart: `/reasoning` says so, and a level set
through the option is followed by a `keryx:` note in the session saying the
same. The `assistant` profile does not save it: a level picked in the assistant
chat stays that session's. Every level `/reasoning` takes is accepted, so a
level the model lacks is stored as asked and the option shows the level the
model gets for it. `/reasoning <level>` itself now also sends
`config_option_update`. After a model
switch (`session/set_config_option`, `/model`) the option is rebuilt for the
new model, and a stored session level that model does not accept is clamped to
the level it gets for it (the same rule the request uses); the new list goes out
in the reply or in `config_option_update`.

**When nothing is configured** — no flags, nothing saved, or a provider with
no usable credential — `keryx acp` still starts and still answers
`initialize`, writes one line to stderr saying what is missing, and refuses
every `session/new` and `session/load` with a JSON-RPC error (`-32600`,
`data.condition: "provider-not-configured"`) whose message names what to
configure and how. It never answers a turn with a stand-in: the offline test
provider is reachable only through the test-only `--fixture` flag, and
`--provider fake` is refused like any other missing provider.

Nothing but protocol frames ever reaches stdout — every diagnostic goes to
stderr, which the client may capture, forward, or ignore; a stray log line on
stdout would otherwise corrupt the stream.

**Honesty note:** this is verified against the published v1 JSON Schema and
against this repository's own scripted test client, driving a real
`keryx acp` subprocess over a real pipe (`src/acp/*.process.test.ts`). The
first shipping client driven against it by hand — Zed, right after 0.2.154 —
found two defects the scripted client could not (a test provider as the
default, and every `session/new` carrying MCP servers refused); both are
fixed. No shipping IDE is part of the automated tests — if you wire one up and
hit a mismatch, that is new information, not a contradiction of something
promised here.

### Methods implemented

| Method | What it does |
|---|---|
| `initialize` | Negotiates the protocol version and returns keryx's `agentCapabilities`/`agentInfo`. Requesting the version keryx serves gets it back unchanged; requesting a newer one gets keryx's latest supported version — not an error, the spec requires this, and the client then decides whether to proceed or close the connection; a malformed or out-of-range version (not an integer, or outside `uint16`) is refused with a JSON-RPC error. Any other request before `initialize` succeeds is refused, not served. |
| `session/new` | Creates a keryx session bound to `resolveProjectRoot(cwd)` — the git toplevel above the requested `cwd`, or the requested `cwd` itself outside a repository. `session/list`/`session/load` report this resolved root back, not the `cwd` you sent, so a session opened at `/repo/packages/web` is later listed with `cwd: /repo`. `mcpServers` is accepted: its stdio entries are started (or, when another session on this connection already runs the same list, shared) and the others are reported — see [MCP servers from the client](#mcp-servers-from-the-client). Only a list that does not match the schema (not an array, or an entry with no `name`) is refused, with `-32602`. Refused with the configured message when no provider is configured (see above). The response carries `configOptions` (the model option, see *Switching model from the editor* above), and right after it keryx sends one `available_commands_update` (see [Slash commands](#slash-commands)). |
| `session/set_config_option` | Switches the session's model from its next turn (`configId: "model"`, `value` one of the option's values), or sets its reasoning effort exactly as `/reasoning <level>` does, saving it too (`configId: "thought_level"`, `value` one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), and answers with the complete `configOptions`. Not refused while a turn runs — that turn keeps its model and level. An unknown option id or value, or a provider that cannot be built, is refused with `-32602` and the reason. |
| `session/prompt` | Runs a real harness turn in that session and streams `session/update` notifications (assistant text, reasoning, tool calls and their results) as the turn runs — not buffered to the end — resolving with the spec's `stopReason` (`end_turn`, `max_tokens`, `max_turn_requests`, or `cancelled`) once it finishes. One turn per session at a time: a second `session/prompt` for a session whose turn is still running is refused with `-32600` and `data.condition: "session-busy"` rather than interleaved into the same transcript. Wait for the first turn's response before prompting again; `session/cancel` shortens that wait but does not end it, because the slot is freed by the cancelled turn itself once it observes the abort — a turn parked in a long tool call frees it a moment later, not instantly. |
| `session/cancel` | A notification (no reply). Aborts the running turn — the same abort path a local hard-stop uses — and settles any `session/request_permission` the turn had open as a local denial, so a pending ask never leaves the client hanging. The turn's `session/prompt` response resolves `stopReason: "cancelled"`, and no further `session/update` for that turn is sent afterwards. Cancelling an unknown or already-finished session is a harmless no-op. |
| `session/list` | Lists the project's durable sessions — the same store `keryx sessions` and `keryx shell --resume` read. An omitted `cwd` lists the sessions of the ACP process's own project root (refusing an optional parameter would itself be a conformance break); a provided `cwd` filters to that project. One page per call; there is no pagination (`nextCursor`) today. |
| `session/load` | Loads a session created anywhere — including one created outside any ACP connection, such as with `keryx shell` — and replays its history as `session/update` notifications **before** responding, as the spec requires. `user`/`assistant` messages become `user_message_chunk`/`agent_message_chunk`; a stored tool call/result pair becomes a `tool_call` + `tool_call_update` sharing one id; `system` messages are dropped (there is no ACP chunk for them), except a system line that came with a session restored from the Team Hub: it replays as a `user_message_chunk` whose text starts with a fixed header saying it was restored, with `_meta.keryx.parentTurn`. The note that says where a restored session came from is not replayed. A replayed tool call's status is always reported `completed` — the persisted transcript keeps only the final content, not a separate success/failure marker, so that is the honest approximation available, not a claim that the original call actually succeeded. Loading a session that has a turn in flight is refused the same way `session/prompt` is (`-32600`, `data.condition: "session-busy"`): the load would replace the history the running turn is still writing to. A session whose transcript exists but cannot be read is answered `-32603` with the session id, the transcript's path and the reason in `error.data` — not `resourceNotFound` (the session does exist) and not an empty replay (which would tell the client the conversation had no messages). This is the one error on this wire that names a path on the agent's filesystem; it is the transcript under the data directory the client itself launched the agent with, and it is there because "which file, and why" is what makes the failure fixable. `mcpServers` is handled as for `session/new`, and the list a load carries **replaces** the session's servers: the session is rebound to the set for its new list, a set no session uses any more is stopped, and nothing is started if the load itself is refused. Like `session/new`, the response carries `configOptions` and is followed by one `available_commands_update`. |

### Tools a session offers

A turn in an ACP session is offered:

- **keryx's project tools** — `search_code`, `graph_find`, `graph_query`,
  `graph_symbol`, `graph_path`, `graph_affected`, `repomap`, `memory_search`,
  `read_wiki`, `wiki_ask`, `wiki_resolve`, `wiki_evidence`, `wiki_backlinks`,
  `wiki_freshness`, `flow_status`, `health_status`, `skills_catalog`,
  `skill_load`, `skills_resolve_context` and `test_related` — in exactly the projects where `keryx
  shell` offers them. They come from the same assembly the shell uses, gate
  included: in a project with no usable metaproject (no manifest and nothing
  built under `.metaproject/`) only `search_code` is offered, because every
  other one could only answer "never built here". All are read-only.
  `skills_catalog` lists the bundled skills and the project's own
  (`.metaproject/project-skills/<module>/<name>/`, marked `project`, with the
  module as category). `skill_load` takes a name or a listed path: a name that is
  both bundled and project loads the bundled skill, and a name two project
  modules share is refused with the paths to choose from.
- `get_cwd`, `list_dir`, `read_file` (through the client's `fs/read_text_file`
  when it advertises it, see below), `shell_exec` and `apply_patch` — the last
  two always asked through `session/request_permission`. With `apply_patch`
  comes `edit_file`, the same write in another form: an old text and a new
  text for one file. keryx turns it into an `apply_patch` call first, so the
  client is asked about, and shown, an `apply_patch`.
- `search_tool`/`use_tool`, only when the client sent MCP servers (above).

Each is reported to the client with an ACP tool `kind`: the search tools as
`search`, the read tools as `read`, `shell_exec` and `use_tool` as `execute`,
`apply_patch` as `edit` — so an editor shows what kind of call it is looking
at rather than a generic one.

Not offered, on purpose: `web_fetch` and `web_search`, and keryx's own
configured MCP servers — their results are untrusted content, which switches
on an approve-before-announce path this wire has no live test for yet;
`spawn_subagent`, because delegation needs a process port the ACP server does
not build; the agent-bus tools, a shell surface; and `ask_user`, workspace,
Slate, execution-plan and background-task tools, which need a host or a
session store this wire does not carry. `/status` lists what a session is
actually offered.

### Pictures

`read_file` opens a PNG, JPEG, GIF or WebP file and the model sees it, in
`keryx acp`, `keryx shell` and Desktop alike. The type is read from the file's
content, not its name. keryx reads a picture itself, also when the client
advertises `fs/read_text_file`.

- **Which paths.** Pictures in the project, in a reference folder, and files the
  operator attached in Desktop or sent to the assistant in Telegram. For any
  other path the model is told to copy the picture into the project first.
- **Limits.** 7 MB and 8000 px a side. A larger picture is an error that says how
  to make a smaller copy. A request carries at most the 20 newest pictures; an
  older one is replaced by a line of text, and the model can open it again.
- **Where it is kept.** A copy goes to the session's own folder, so the
  conversation still holds when the file changes. Session sync does not upload it.
- **Models without vision.** When a provider refuses a request that carries
  pictures, keryx sends it once more without them and tells the model that it
  cannot see them. Gemini takes no GIF.

### Slash commands

After every `session/new` and `session/load` keryx sends one
`available_commands_update` listing the commands it handles over ACP, in the
published shape (`name`, `description`, and `input.hint` for one that takes an
argument). A command arrives as ordinary prompt text beginning with `/`;
keryx answers it itself — it never reaches the model and adds nothing to the
conversation's history.

**What counts as a command:** a prompt whose first block is ONE line of
text starting with `/` and a word — `/model x`, `/status`, but also `/tmp is
full` or `/explain this`, which are answered with the command list rather
than sent to the model. To send text like that to the model, start it with a
space (` /explain this`), as Zed itself suggests, or put it on more than one
line: a prompt with a second line is never a command, so nothing typed after
a command is silently dropped. A path (`/src/cli.ts fails`) is not a command
either. A command that takes no argument refuses extra text, and any command
sent with an attachment refuses it — in both cases saying so and doing
nothing, and never repeating the attachment back. `session/cancel` while
`/model` is building the new provider cancels the switch: the session keeps
its model.

| Command | What it does |
|---|---|
| `/help` | Lists these commands. |
| `/model [<model>]` | Without an argument, lists the models the session can run and marks the current one. With one, switches to it from the next turn — the same switch as the editor's model picker — and sends `config_option_update`. |
| `/reasoning [<level>]` | Shows or sets this session's reasoning effort (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) from the next turn. Not saved, as in the shell. |
| `/status` | The session id, project root, model, reasoning effort, the tools the session's turns are offered, and whether the client's MCP servers are running. |

Every other shell command is left out because it needs the terminal UI —
`/workspace`, `/review`, `/governance`, `/triggers`, `/integrate`, `/mcp`,
`/game` and the pickers — or
a session feature this wire does not carry. One typed anyway is answered with
the list above rather than sent to the model.

### MCP servers from the client

An ACP client may send the MCP servers configured in its own settings with
every `session/new` and `session/load` — Zed does. keryx handles each entry on
its own:

- **stdio** entries (`{name, command, args, env: [{name, value}]}`) are
  started with their `command`, `args` and `env`, through the same MCP client
  and dial procedure `keryx shell` uses for its configured servers. The child
  gets the entry's `env` on top of keryx's own environment, with keryx's
  credentials stripped from it — credential-shaped names, and every name
  saved in your config (`auth.json`), whether or not this run has actually
  loaded it; its stderr is discarded. The session is answered at once; its
  first `session/prompt` waits for the servers to finish starting.
- **One running set per distinct list.** Zed sends its whole list with every
  new thread; sessions on one connection that send the same list (same
  entries, same project root) share one set of server processes rather than
  starting a copy each. **Threads therefore share each server process** — a
  stateful server (one holding an open browser, a login, a cache) shares that
  state across them. When a thread binds to a running set, any server in it
  known to be dead — it failed to start, or its process has exited — is
  redialled, so a new thread recovers a broken server without restarting the
  agent. A server that is merely slow (busy in another thread's long call) is
  left alone: slowness is not taken as death. A server that hangs without
  exiting is therefore not recovered until the agent restarts. A set
  stops when no session uses it any more (a `session/load` rebinding the last
  one to a different list) or when the connection ends. Once `keryx acp` has
  begun shutting down, new `session/new`, `session/load` and `session/prompt`
  requests are refused (`-32600`, `data.condition: "shutting-down"`).
- Their tools reach the model the way they do in `keryx shell`: through
  `search_tool` (find a tool) and `use_tool` (call one), offered only in a
  session that has client servers. **Every `use_tool` call is asked** through
  `session/request_permission` and runs only on an explicit allow; a denial
  ends it exactly as a local denial does. A server's output is treated as
  untrusted content, so a later gated call in the same turn is asked about
  too, even under a mode that would otherwise allow it.
- **`http` and `sse`** entries are not started — keryx advertises
  `mcpCapabilities: {http: false, sse: false}` — and a server that fails to
  start (a missing command, a failed handshake) does not fail the session.
  Either way the session is created, every other server still starts, and
  the client is told, per server, by name and with the reason: as an agent
  message in that session (`keryx: MCP server "<name>" …`), sent right after
  the `session/new`/`session/load` response — ACP has no dedicated channel for
  server status, and an agent message is the one every client shows — plus the
  same line on stderr.
- Every server keryx started is **stopped when the connection ends** — stdin
  closing, or `keryx acp` receiving SIGTERM or SIGINT (it then exits 143 or
  130) — and when no session uses its set any more. keryx closes each
  server's stdin and escalates to SIGTERM, then SIGKILL, if it does not exit,
  within the same bounded grace `keryx shell` uses. **SIGKILL to `keryx acp`
  cannot be handled:** its servers run in keryx's process group, so a client
  that kills the group takes them down too; one that kills only keryx closes
  their stdin, which a conforming stdio server treats as the end — a server
  that ignores end of input outlives it.
- **Secrets.** The `env` values and header values in these entries are
  passed to the server process. What keryx itself writes is scrubbed of them
  — replaced with `<redacted>` — in these places: every text a client
  server produces through `search_tool` and `use_tool` (results, error
  messages and tool descriptions), matched both as written and in its
  JSON-escaped form (a value containing `"` or `\` appears escaped once
  serialised) and before the 20,000-byte result cap is applied, so a value
  the cap would cut in two is still removed; and every start-up failure
  reason reported to the client or stderr. keryx never logs an entry or
  writes it to the session record. The limits: a value shorter than 8
  characters (`DEBUG=1`, a port) is not treated as a secret, since replacing
  every `1` in a message would make it unreadable and protect nothing; and
  a server that transforms its credential before returning it — base64 or
  otherwise re-encoded, split across fields, reversed — is not recognised.
  Anything the model then writes itself (for example, copying such a
  transformed value into a later tool call) is not scrubbed either.

### Methods refused, and why

Every method ACP defines that keryx does not implement answers
**`-32601 Method not found`** with a `data.reason` explaining which of the
two situations it is: "keryx has not implemented this" or "your client
called something its own advertised capabilities say it shouldn't have". A
conformant client reads `agentCapabilities` on `initialize` and never calls
these; the refusal exists for the client that does anyway.

| Method | Refused because |
|---|---|
| `authenticate` | keryx advertises no `authMethods`; there is nothing to authenticate against. |
| `logout` | `agentCapabilities.auth.logout` is not advertised. |
| `session/resume` | `sessionCapabilities.resume` is not advertised; use `session/load`, which replays history instead. |
| `session/close` | `sessionCapabilities.close` is not advertised; keryx sessions are durable on disk and have no open/closed state to leave. |
| `session/delete` | `sessionCapabilities.delete` is not advertised; session retention is an operator decision, not a client one. |
| `session/set_mode` | `session/new` returns no `modes`, so there is no mode to set. (The model is a config option — see `session/set_config_option` above.) |

### Client capabilities

On `initialize`, a client advertises `clientCapabilities.fs` (with
`readTextFile`/`writeTextFile`) and `clientCapabilities.terminal`. What keryx
does with each is a deliberate, per-capability decision, not a uniform rule:

- **Reads.** With `fs.readTextFile: true` advertised, keryx's `read_file`
  tool calls `fs/read_text_file` on the client and returns whatever content
  the client answers with — not necessarily what is on disk, since the
  client's view may differ (an unsaved buffer, for instance). Without it, or
  with it `false`, keryx reads the file itself with no wire call at all; the
  turn completes the same way either way. A picture is always read by keryx
  itself. This is the one half of AC6 that
  is fully capability-routed, and it is tested both ways over a real pipe:
  the frame is asserted present when advertised and absent — for the whole
  connection, not just the one call — when it is not.
- **Writes.** keryx's `apply_patch` tool always writes locally, whether or
  not `fs.writeTextFile` is advertised. `apply_patch` applies a multi-file
  unified diff atomically (via `git apply`) — all hunks across all files
  land, or none do — and `fs/write_text_file`'s shape (one file, full
  content, no diff, no cross-file atomicity) cannot express that guarantee.
  Rerouting through it would mean giving up atomicity or reconstructing it
  with scratch-index plumbing outside `git apply`, which is a redesign of
  `apply_patch`, not a capability branch. `keryx acp` never calls
  `fs/write_text_file` in this release, with or without the capability being
  advertised.
- **Shell.** keryx's `shell_exec` tool always runs locally too, regardless of
  `terminal`. Its local implementation (background jobs, streaming output,
  timeouts, and the permission gate below) has no one-for-one match in ACP's
  `terminal/create` + `output` + `wait_for_exit` + `kill` + `release`
  surface, and keryx does not need a remote terminal — the client and the
  agent already share a machine, exactly as `keryx shell` does. `keryx acp`
  calls no `terminal/*` method in **any** capability configuration, tested
  both with and without `terminal` advertised.

### Permissions

A tool call the policy engine would ask a local operator about produces a
`session/request_permission` request instead, carrying the `tool_call` the
client has already been shown (as a `session/update`, sent before the ask) and
four options: allow once, allow always, reject once, reject always. **Only an
explicit allow runs the call** — a reject of either kind, a `cancelled`
outcome (the client closing the question without deciding), an unrecognised
option id, a malformed answer, a JSON-RPC error answer, or the client simply
going away all deny it, and the tool call is left unexecuted. A request nobody
answers is withdrawn and the call denied after 30 minutes;
`KERYX_ACP_PERMISSION_TIMEOUT_MS` changes that (milliseconds, or a time such as
`90s`, `30m` or `2h`; at least 1 second, at most 24 hours; a value that cannot be
used is ignored with a warning), and the model is told that nobody answered, not that the operator
refused. After any other denial the turn
continues (or ends) exactly as it would after a local denial — same message,
same history entry, same next steps — so a client cannot distinguish "the
operator said no" from "the ACP wire said no" by the turn's behaviour.

A tool call escalated for destructive effect, credentials, a publish lease,
or an untrusted origin is offered **no "allow always" option at all** — keryx's
own rule for those is "always prompt, never remember".

**`allow_always` is remembered by the client, not by keryx.** keryx persists
nothing from an "allow always" answer; it is the client's job to answer the
identical next request itself, the same way an editor's own permission UI
would. keryx does not mint a local allowlist entry from it — a
keryx-side allowlist matched against an ACP answer it never showed a human
would be exactly the kind of "boundary" that has already gone wrong before.

If a client's very first answer to a `session/request_permission` comes back
as a JSON-RPC error (e.g. the client does not implement the method), keryx
remembers that for the rest of the connection and denies every later gated
call **locally, without asking again** — it does not retry a method a client
has already said it lacks, and it never treats "cannot ask" as "must be fine
to run".

### Limits, plainly

- **No transport but stdio.** There is no HTTP or WebSocket ACP transport;
  `keryx acp` only ever speaks newline-delimited JSON-RPC over the pipes the
  client gave it when it spawned the process.
- **No authentication.** `authMethods` is empty and `authenticate`/`logout`
  are refused; keryx authenticates to model *providers* out of band, through
  its own credential store, never over this wire.
- **Writes and shell execution never leave the machine**, as above — not a
  missing feature so much as a decision not to give up `apply_patch`'s
  atomicity or `shell_exec`'s streaming/approval behaviour for a capability
  keryx does not need on a machine it already shares with the client.
- **Not implemented at all:** `session/resume`, `session/close`,
  `session/delete`, `session/set_mode` — see the refusal table above for why
  each one specifically.
- **No cross-project `session/list`.** Only the ACP process's own project
  (or a `cwd` you pass) is listed; there is no "every session on this
  machine" view.

## app

`keryx app` installs and updates the [Keryx desktop app](./desktop-app.md)
(macOS) from the repository's `desktop-v*` GitHub Releases, or builds it from a
checkout. A file the CLI downloads is not quarantined, so the ad-hoc signed app
opens without the `xattr` step a browser download needs.

```
keryx app status [--json] [--pre] [--dir <folder>]
keryx app install [--pre] [--dir <folder>] [--force] [--wait-pid <pid>] [--relaunch] [--elevate] [--ready-file <path>]
keryx app update  [--pre] [--dir <folder>] [--wait-pid <pid>] [--relaunch] [--elevate] [--ready-file <path>]
keryx app build
```

| Subcommand | What it does |
|---|---|
| `status` | The installed `Keryx.app` version, the newest release, whether an update exists, this keryx's version and the oldest app it works with (`minDesktopVersion`). `--json` prints one object: `appPath`, `installedVersion`, `latest`, `updateAvailable`, `keryxVersion`, `minDesktopVersion`, `appTooOld`, `updateProtocol`, `error`. An unreachable GitHub is reported in `error`, not as a failure. `updateProtocol` tells the app which `update` flags this keryx takes: 2 adds `--elevate` and `--ready-file`. |
| `install` | Download the newest release and install it as `<folder>/Keryx.app`. Does nothing when that version is already installed, unless `--force`. |
| `update` | The same, only when the release is newer than the installed app. |
| `build` | Run `scripts/desktop/build.sh` from the keryx repository checkout that holds the current folder; refuses anywhere else. For development, like `bun run desktop:build`. |

| Flag | Meaning |
|---|---|
| `--pre` | Consider pre-releases too. |
| `--dir <folder>` | Install folder instead of `/Applications`. |
| `--force` | `install` reinstalls the same version. |
| `--wait-pid <pid>` | Wait (up to 60 s) for that process, the running app, to exit before replacing it, then up to 10 s for the app's helper processes. Without it, a running app is refused. Implies `--elevate`. |
| `--relaunch` | Open the app afterwards — after a failed update too, so the old app comes back. |
| `--elevate` | When the install folder is not writable (`/Applications` for an account outside the admin group), ask for your password in a dialog and run the same install through `sudo`. Without it such a folder is refused with a `sudo keryx app update` hint. |
| `--ready-file <path>` | Create `<path>` once the new app is downloaded, verified and unpacked, right before the old one is replaced. The app waits for it before it quits. |

How an install works: the release's `Keryx_<version>_<arch>.app.tar.gz` for
this Mac (`aarch64` or `x64`, else `universal`) is downloaded, its SHA-256 is
checked against the release's `SHA256SUMS` (a release without it is refused),
it is unpacked next to the target and must hold `Keryx.app` of exactly that
version, and it is swapped in by rename: the old app moves aside, the new one
moves in, the old one is deleted; if the move fails the old app is put back.
The checksum proves the download is intact, not who built it: it comes from the
same release. Unpacking never keeps the archive's file owners, so an install
through `sudo` leaves the app owned by root. `KERYX_APP_RELEASES_API` points
the release lookup at another repository API base (tests use a local fake).

A folder you cannot write is installed through `sudo`: `sudo keryx app update`
in a terminal, or `--elevate`, which asks for the password in a dialog
(sudo's `SUDO_ASKPASS`) and runs `keryx app <same request>` as root with
root's `HOME`. That run gets no `--relaunch`; the unprivileged keryx reopens
the app afterwards, so the app never runs as root.

The desktop app runs `keryx app status --json` at startup for its update
banner, and `keryx app update --wait-pid <its pid> --relaunch` when you press
**Update and relaunch** (plus `--elevate --ready-file <file>` when the status
reports `updateProtocol` 2). `app` is not in `keryx commands`: it changes the
machine, not the project.

## bus

The agent bus: keryx shells in every worktree of one clone see each other and
exchange short messages. The bus lives in the git common directory
(`<git-common-dir>/keryx/bus/<project-key>/`), outside `.metaproject/`, and
never writes flow state.

```
keryx bus list [--json]
keryx bus log [--since <seq>] [--limit N] [--json]
keryx bus send <@name|@all> [--kind notice|question|handoff|reply] [--reply-to <id>] [--json] <text…>
keryx bus pause <@name|@all> --reason <text> [--scope turns|git-publish|advisory] [--ttl 30m] [--json]
keryx bus resume <leaseId> [--json]
keryx bus prune [--json]
```

| Subcommand | Description |
|---|---|
| `list` | Live and stale peers — name, state, status, heartbeat age, branch, checkout and activity — and the active pause leases. Gone peers are hidden. `--json` prints both as JSON. |
| `log` | The retained events, oldest first. `--since <seq>` shows only events after that sequence number, `--limit N` only the last `N`, `--json` prints them as JSON. |
| `send` | Send a message as `cli` with a fresh sender id. `@name` must name a live instance: a name nobody holds is refused with `unknown-recipient`, one held only by stale or gone instances with `recipient-not-live`. `@all` is every instance. `--kind` (default: `notice`) accepts `notice`, `question`, `handoff`, or `reply`; `--kind reply` requires `--reply-to <id>`. `--json` prints `{ seq, id, resolvedTo }`. |
| `pause` | Create a pause lease held by `cli` against a live `@name` or `@all` (`--reason` is required). `--scope` (default: `turns`) is `turns` (hold new main-agent turns), `git-publish` (escalate publish commands to an approval prompt), or `advisory` (delivered like a notice). `--ttl` (default: `30m`) is `30m`/`2h`/`45s`-style, with a minimum of 1 minute and maximum of 4 hours. The `cli` holder has no presence, so the lease's own TTL bounds it; at most one CLI-origin lease can be active in the clone. `--json` prints `{ leaseId, scope, targets, expiresAt }`. |
| `resume` | End any lease by id, as `cli` — the operator's escape hatch from a terminal, regardless of who holds it. Resuming an id that is already gone is a silent no-op. `--json` prints `{ leaseId }`. |
| `prune` | Remove presence records gone for more than 24 hours, inactive pause leases (each gets one `lease-expired` event), and rotated log segments beyond the retention bound. Live and stale peers are never touched. `--json` prints what was removed. |

Refusals print their code and exit non-zero (except where noted):

- **`use-agent-tool`** (exit `2`): `send`, `pause` or `resume` run inside a
  keryx tool call, where `KERYX_TOOL_CALL=1` is set on every `shell_exec`
  child. An agent uses its bus tools instead (`bus_send`, `bus_pause`).
  `list`, `log` and `prune` still work there. `KERYX_SESSION_*` variables
  alone do not trigger this.
- **`bus-disabled`**: `send`, `pause`, `resume` and `prune` when the bus is
  off — `KERYX_BUS=off`, shell config `bus.enabled: false`, or a CI
  environment. The reason is named. `list` and `log` still read.
- **`unknown-recipient`**: `send` or `pause` when `@name` does not match a live
  instance, or when the address is malformed.
- **`recipient-not-live`**: `send` or `pause` when `@name` is held only by stale
  or gone instances.
- **`recipient-is-self`**: `send` or `pause` when the message or lease targets
  resolve only to this instance.
- **`lease-already-held`**: `pause` when the holder already has an active lease,
  or when a CLI-origin lease is already active anywhere in the clone and this
  request is also CLI-origin.
- **`ttl-out-of-range`**: `pause` when `--ttl` is less than 1 minute or greater
  than 4 hours.
- **`not-lease-holder`**: `resume` when the lease holder is not `cli` and not
  this instance.
- **`reply-without-replyTo`**: `send` when `--kind reply` is used without
  `--reply-to <id>`.
- **`invalid-id`**: `send` when `--reply-to` is not a valid UUID, or `resume`
  when the lease id is not a valid UUID.
- **`rate-limited`**: `send` when the clone-wide CLI message rate exceeds 30 per
  minute.

## report

A one-way report from a process that is not a keryx shell (another agent CLI, a script) to one live keryx shell, over the agent bus.

```
keryx report --to @name [--from <name>] <text…>
```

The command writes one `notice` event with origin `external` and a random sender id; it never joins presence. The receiving agent sees it labelled as an external, unverified report, not the user's words. `--from` names the sender (lower-case letters, digits, dashes; default `external`). The bus record is not authenticated: any process of the same user can write to the log under any name, so the name proves nothing. An external event cannot be a pause, resume or any kind other than `notice`, and a shell cannot reply to it.

Refusals print a named message, exit non-zero and write nothing:

- **`use-agent-tool`** (exit `2`): run inside a keryx tool call; use `bus_send`.
- **`bus-disabled`**: the bus is off.
- **`unknown-recipient`** / **`recipient-not-live`**: `@name` is not a live instance; `@all` is refused.
- **`body-too-large`**: the text is over 2048 bytes; send a file path instead.
- **`reserved-name`**: `--from` names a reserved sender.
- **`rate-limited`**: more than 5 reports per minute under one sender name, or more than 15 per minute to one recipient from any external sender. The message names which limit was hit.

## shell behavior

### Interactive behavior

- **The sidebar** is seven cards, always in the same order: **Session** (model,
  mode, usage, context, balance), **Workspace** (directory, branch, PR, SAC
  workspace), **Work** (status, plan, subagents, background jobs), **Reviews**
  (catch-up, findings, autonomous review, external diffs), **Ops** (governance,
  triggers, schedules, intake, decisions, research sync), **Policy** (route,
  guards, rewind, project rules, external providers, tools) and **Remote**
  (remote control, Telegram, approvals, hold). Each card is three to four lines
  and shows only the headline of its sections. Click a card to open its detail
  modal: one tab per section with the whole value, and `Enter` on a tab that has
  an inspector (Route opens `/routing`, Model opens `/model`, Findings opens
  `/reviews`, and so on) runs that command. `←/→` switch tabs, `Esc` closes.
  A pending remote approval, a hold, an available version update and a review
  that is not ready raise their card (Remote, Remote, Session, Reviews) to the
  attention colour and put a badge on its title line, in every mode, without
  opening anything. The pinned header at the top holds the version and two
  buttons for the sidebar modes the sidebar is not set to: **default**, **wide**
  (twice as wide, never more than half the terminal, and only on terminals of at
  least 100 columns; narrower terminals show default and return to wide when
  there is room) and **rail** (one glyph and badge per card). `Ctrl+L` cycles
  the modes. The choice is saved in `tui.json` under `sidebar`. A wide sidebar
  never squeezes a modal: modals stay at least 72 columns wide.
- `/help` lists every slash command available in the current mode
  (`agent` vs `chat`). The registry is `AGENT_SLASH_COMMANDS`.
- `/status` (chat and agent) opens a read-only inspector. The TUI modal
  always has **Status** and **Context**: last-turn tokens, a labelled
  estimate, and — when the provider reported one — the model context
  window, optional rate-limit headers, and DeepSeek/OpenRouter balance.
  A missing figure stays `—`; the bar never invents a 128k window.
  **Workspaces** and **Flow** tabs appear only when the session actually
  referenced a SAC workspace or a flow (`runLink.sessionId` or an
  explicit `flow 154` / `/flows 154` mention). `c` copies the session id.
  Readline / `--no-tui` prints the same rows. `/session-info` and `/info`
  are **not** aliases.
- `/flows` lists project flows, newest first (highest id, then `updatedAt`).
  In the TUI, the List tab uses `↑/↓` to move the selection; Enter or `→`
  opens Detail. On Detail, `↑/↓` scroll the body instead — `[`/`]` (or
  `p`/`n`) switch to the adjacent flow. `/flows 154` (id, padded id, or slug)
  opens one package directly. Readline prints the list, or one package when
  given an argument. `/status` and `/flows` remain usable even while the main
  turn is busy.
- `/sessions` opens an interactive session picker in the TUI and switches the
  live shell to the chosen session. Sessions written by `keryx agents external
  run` appear there too. They are marked `acp:<agent>` in the row's description,
  and typing `acp` in the filter finds them. `keryx shell -c` never continues
  one: it continues the newest session of the shell's own kind. Both pickers
  (and `/resume` in the TUI) end with a group **From Hub**: the sessions stored on
  the Team Hub that you may read, when the checkout is connected to one. Choosing
  a row restores it as a new local session and switches to it. The picker asks
  the Hub for one page of 50 sessions and says when the Hub holds more
  (`keryx sessions list --hub` lists all). The TUI opens at once and takes the
  Hub's rows in when they arrive. The readline shell has `/sessions` in agent
  mode only, as a numbered list of up to 20 local and up to 20 Hub rows; a line
  that is not a number cancels it. See the
  [session sync guide](guides/team-hub-session-sync.md#the-picker).
- **Governance** (TUI sidebar, Ops card, Governance tab; always present). The row shows one of
  five states:
  - `no report — click to run`: there is no stored report.
  - `unreadable — click for reason`: a stored report exists but is malformed or
    cannot be read.
  - `running…`: a report is being built.
  - `last report <YYYY-MM-DD HH:MM>`: taken from `generated_at`, in UTC.
  - `failed — click to retry`.

  With no report, clicking the row runs the same `buildGovernanceReport` +
  `writeGovernanceArtifacts` pair that bare `keryx governance report` runs:
  current project, no filters. The run happens in the shell's own process, in
  the background. The composer stays usable, a second click starts nothing, and
  one toast appears when it finishes. It never goes through the agent's task
  registry, so it never starts an agent turn. With a report, clicking the row
  opens the report modal. `/governance` does the same from the keyboard.

  The modal shows the stored report's `generated_at`, filters and
  `all_projects` above two tabs (`←/→` switches them).

  **Flows** (the tab it opens on) lists the current project's flows: open ones
  first, then closed, then done, each group newest first. Each has its `summary:` (expected outcome, tasks done,
  tasks still open) and `effect:` (the first bullet of `## Outcome criteria` in
  its `description.md`, or `not stated` with the reason). A closed flow is
  labelled `closed:<kind>` and adds a line with its reason, and the header counts
  closed flows per kind as `closed (not done)`. For a closed flow the action row
  shows only its `keryx flow reopen` command, to run in a terminal. `↑/↓` and
  `j/k` move the selection. On an open flow, `c` runs the read-only completion check — the
  same thing as `keryx flow check-complete` — and shows the PR's merge state and
  every gate, with the command that fixes each failing one. The action row under
  the list does what its key does when clicked. Once a check passed, the PR is
  merged (or a direct merge was verified) and the flow has not changed since,
  `d` asks you to type the flow id and press Enter, naming the checked-out
  branch; any other key cancels. Then it runs `flow complete`, signed as the CLI
  signs it with no `--signed-by` (`KERYX_ACTOR`, else the git identity), shows
  the result, and re-runs the report. A flow created with
  `--require-confirmation` is pointed at `keryx flow confirm` in a terminal
  instead: the modal never mints a token. Check and complete run in the shell's
  own process and never start an agent turn. A stored `--all-projects` report
  lists only the current project here.

  **Report** shows `latest.md` wrapped to the panel. `↑/↓` and `j/k` scroll
  one line, `PgUp/PgDn` scroll one page. On either tab `r` re-runs the report in
  the background and refreshes the modal when it finishes, and `Esc` closes it. A
  malformed or unreadable stored report is never rebuilt behind your back:
  clicking the `unreadable` row or `/governance` opens the modal, which gives
  the reason and offers `r` to rebuild it. A report
  written by another process after a failed run replaces the `failed` state.
  Both artifacts are replaced atomically, `latest.json` last.
- **Triggers** (TUI sidebar, Ops card, Triggers tab). The section is hidden when
  `.metaproject/triggers.json` does not exist, and shows one error row when the
  file, or the ledger, cannot be read. Row ages are repainted at least once a
  minute. It shows:
  - Project trigger spend, as `keryx governance report` computes it and in the
    same format (`$0.004`, never rounded to `$0.00`). Runs that closed with
    their cost not recorded are counted separately and never added in as $0. A
    dispatch's spend reservation is not a run of its own once the run's closing
    record (or `keryx trigger resolve`) exists.
  - Open spend reservations, when there are any, with the USD they hold:
    `! 1 open · $0.5 reserved`. An open reservation — a run in flight, or a
    killed one nobody has resolved — is named only as open: it is never also
    counted as "not recorded", and stays open until the run closes it or
    `keryx trigger resolve`.
  - One row per event-fired trigger: its name, `enabled` or `disabled`, and
    either the last outcome with its age or `never fired`. A trigger whose
    dispatch has `network: true` is marked `NET`.

  Schedule-fired triggers get no rows here, only an `N scheduled` line; the
  Schedules section owns them.

  Clicking a row, or `/triggers [name]`, opens a list+detail modal. A name that
  matches no trigger stays on the list with `no trigger named "<name>"`. Both
  modals ignore keys while a permission prompt or another composer choice is
  open.
  - **List keys:** `↑/↓` to select, `Enter` to open Detail, `[`/`]` for the
    previous or next trigger.
  - **Detail** shows the entry exactly as `keryx trigger list`/`status` print it
    (they share the same formatter) and whether its hook is installed. For a
    dispatching `flow-next` it also shows provider/model, permission mode,
    ceiling, max seconds, max attempts, the unattended roster, and network with
    the full NETWORK ON warning.
  - **Detail also lists** the last ledger records (outcome, cost, refusal code,
    denials) and every open reservation with its exact
    `keryx trigger resolve <runId> --spent <usd>` command. The TUI never
    resolves a reservation itself.
  - **Run now:** `r` arms it, `y` confirms, and any other key cancels. For a
    dispatching entry the prompt names its ceiling and whether the network is
    ON. A disabled or malformed entry cannot be armed, and the modal says why.
    A confirmed run is `keryx trigger run <name>` executed as a child process
    of the same keryx build the shell runs (its own interpreter and entry
    script, or the binary itself for a compiled build — never whatever `keryx`
    is on `PATH`), in the project root, without the shell's `KERYX_SESSION_*`
    variables. It is therefore bound by exactly the CLI's locks, budgets, spend
    reservations, refusals and unattended floor. The modal shows `running…`,
    then the new ledger record and the tail of the run's output, and one toast
    appears.
  - **Quitting while a run is in flight** does not stop it. The child runs
    detached, in its own process group, and writes its output to its own
    file, `.metaproject/data/trigger/run-now/<name>-<startedAt>.log`, in a
    directory that ignores itself in git. The newest five logs per trigger are
    kept. The log is never written through a symbolic link: if
    `.metaproject/data/trigger`, `run-now` or the log file is a symlink (or not
    what it should be), run-now refuses and the modal says why. On exit the shell prints one line naming the trigger and
    the log. The run writes its own closing record, which the sidebar shows on
    the next start. A second run-now of the same trigger from a restarted shell
    is refused by the CLI's own lock (`lock-refused`, or `dispatch-locked` for a
    dispatching `flow-next`), not by the TUI.

  Both sections poll `runs.jsonl`, `triggers.json` and the governance
  `latest.json` every few seconds, and again after every settled turn. They
  repaint only when one of those files changed, so a run finished by a git hook,
  CI or another shell shows up without a restart. `/governance` and `/triggers`
  also work while a turn is busy.
- `/theme` (chat and agent) with no argument opens a picker modal: a theme
  list on the left, a live preview (assistant markdown, a code block, tool/
  side/chip/ok/error samples) on the right. Arrow keys move the highlight and
  repaint the preview instantly; the palette itself only applies on Enter or
  a click on `[ Apply ]` — Esc/close leaves the current theme untouched.
  `/theme <name>` still applies immediately without opening the picker.
  Readline / `--no-tui` supports only the immediate-apply form.
  The chosen palette also drives existing and future transcript content:
  prose, headings, emphasis, inline code, syntax roles, diff rows, and table
  chrome repaint together. In assistant Markdown, use a language-tagged fence
  such as `typescript` for syntax color, `diff` for themed additions and
  deletions, and `text` or `txt` for literal preformatted output. GFM pipe
  tables render as responsive bordered tables; escape a literal separator as
  `\|` or place it inside inline code.
- Structured execution plans need no operator command. During multi-step work,
  the agent can create and update a session-backed plan with `proposed`,
  `pending`, `in_progress`, `completed`, `blocked`, and `skipped` states. When
  present, its current window appears automatically under **Plan** in the TUI
  sidebar and returns after session resume; clicking the section opens the whole
  plan in a modal (`Plan` and `Meta` tabs). `proposed` means the item is
  awaiting YOUR approval and is not work in progress: it never makes the agent
  continue on its own, so a plan published for approval is a legitimate place for
  a turn to end. Orchestrator pipelines publish their own steps into the same
  plan — the `session-plan-bridge` rule holds the ids and the status translation
  from `keryx job status` / `keryx flow status` — so a job or Flow run is
  watchable while it runs, not only once it reports. Approving is the operator turning those items into
  `pending`/`in_progress` work. This is separate from `/plan`, whose name
  predates the panel and still means the operator-controlled read-only mode.
- `/search-provider` configures and tests web search providers for `web_search`
  (DuckDuckGo is the default and needs no setup): run with no arguments to open
  a wizard (select provider → enter fields/credential when required →
  active-toggle → test); pass `provider id` plus `key=<value>` (for keyed
  providers) to configure and validate one directly.
- `/search-connect` selects the active search provider: run with no arguments to
  open a picker over DuckDuckGo plus any tested providers, or pass an ID to
  switch directly. `duckduckgo` can be selected without a prior test.
- `/delegate <agent> <task>` hands a bounded read-only task to a vendor coding
  CLI hosted as a child agent (`keryx agents external list` for the ids). It is
  refused with a named reason when the capability is off — which is the default.
  The child appears in the Work card's Subagents tab and opens a
  **Work / Meta / Command** modal: the live transcript, the run's metadata, and
  the exact launch argv plus its session handle. **Stop** in the Work tab ends the
  run; you cannot send a message to a running child. See
  [the harness page](./harness.md#external-children-a-vendor-cli-as-a-child-agent).
- `/remote-control [name|off|status]` mirrors this session into a topic of a
  Telegram supergroup. **Off by default**, and it only works when `keryx serve`
  has remote control configured (see
  [serve](#remote-control-from-telegram)). `/remote-control <name>` creates the
  topic (`on` lets `serve` pick `<project>-<short session id>`); `status`, or no
  argument, prints the state — `off`, `on` or `offline` when `serve` is
  unreachable — the topic, the last heartbeat and recent events; `off` removes the
  topic. A line sent from the topic runs as if typed here, shown as `tg ❯` in the
  transcript and `[tg]` in the queue panel. A forwarded message does not: it is
  outside text, never a command, and what it leads to asks for approval. In the full-screen shell the sidebar
  row and the `/remote-control` modal (key `o` toggles) show the same state; the
  readline shell (`--no-tui`) can only print that it is off. Each time it is
  turned on or off is recorded in the session's history (see
  [sessions](#sessions)).
  In the Telegram topic, `/history [N]` posts the last N messages (1 to 20, default 10)
  with one redacted message per prompt or final answer. In the remote-control
  modal, press `h` to post the last 10. A resumed session whose topic `/remote-control <name>` just created gets
  the last 10 by itself, once.

  Slash commands typed in the topic run only if they are on a fixed list
  (`/help` and the Telegram menu show it): text commands such as `/status`, `/new`
  and `/clear` (same topic, one separator line), button pickers (`/model`,
  `/connect`, `/resume`), and commands that ask first with a Yes/No button
  (`/mode trust|auto`, `/plan off` (bare `/plan` shows the mode and does not ask),
  and `/delegate`, `/external` and `/external-agents`, which name the agent and say
  it is external and paid). The rest, for example `/mcp`, `/guard`, `/route`,
  `/editguard`, `/channels`, `/schedule`, `/rewind`, `/conform`, `/ci`,
  bare `/theme` and bare `/think`, stay local (they open a panel, form or picker in
  the shell) and are refused in the topic with the reason. A command from the topic
  never cancels the turn running in the shell; `/stop` in the topic ends the run
  that topic started. A Telegram turn runs in `trust` by default, with the same
  floors as a shell `trust` turn, and an approval question carries an `Always`
  button (see `/permissions` and `/remote-policy`). The modal
  has a Commands tab with the recent ones. Full list and rules:
  [Drive keryx remotely](guides/drive-keryx-remotely.md#commands-from-the-topic).
- `/history` in the local shell opens the current session conversation, including
  archived messages. In the full-screen shell, `Ctrl+Shift+H` opens the same
  window. Type to find text, click **Find** or press Enter to jump to the match,
  and use ↑/↓ to move between matches across the archive. Use the mouse wheel
  or Page Up/Page Down to load more of the conversation. Readline prints the
  conversation as text. When you resume a session, the full-screen transcript
  starts with previews of up to 20 messages from the most recent turn.
- `/channels [status]` connects Telegram to this machine, from any shell. The modal
  lists Telegram: when it is not connected there is one button, Connect; when it is,
  Test and Disconnect. Connect asks for the bot token (hidden, paste works, never in
  the transcript, history or logs) and writes `remote/bot-token` and
  `remote/config.json` itself, mode 600. It then shows a one-time code (valid 10
  minutes, single use); the first private message to the bot carrying it adds that
  sender to the allowlist. Add the bot to your group as an administrator with the
  manage topics right and the group id is taken from that event; the modal says what
  is missing (a group without topics, a bot without the right). Test sends one
  message naming this machine to the General topic and shows delivered or the
  reason. Disconnect asks `serve` to delete every topic and stop polling, then
  erases the token and config; with `serve` down it erases the files and says the
  existing topics stay in the group. The sidebar row reads `Telegram: off | pairing
  | connected | serve down`; the readline shell (`--no-tui`) prints the state and
  how to connect from the full-screen shell. `serve` offers these routes on
  loopback whether or not Telegram is configured, and the bot token never goes in
  a request. Use one bot per machine.
- `keryx shell` supports a hard stop for a running main turn via
  `/interrupt`.
- Session history is durable during a turn: user input and tool results save
  immediately; streamed assistant text checkpoints every 300 ms and is flushed
  by `/interrupt`.
- If the main turn is busy, submitting a normal message opens a selector:
  **Main queue** (default) or **Side-1** (a read-only worker, outside main
  history, single slot by default; the transcript notes `◦ side-1 queued`
  while it processes). A message sent to the main queue appears as `qN (p)`
  in a dedicated panel above the composer input and drains FIFO right after
  the current turn completes. Each queued item shows clickable Force/Edit/Delete
  buttons in the panel; `Ctrl+Q` opens a keyboard-only selector for the same
  actions (↑/↓ select, ←/→ choose action, Enter fire, Esc exit). Each item also
  says why it waits ("waits for the current turn", "waits for approval of:
  <call>"), and one line under the panel explains `[Force]`. The `/queue` text
  command (`remove`/`edit`/`force`) remains available and lists the same text.
  Every approval modal (and its Telegram relay) starts with one `why:` line naming
  the cause; see [Why am I being asked?](guides/permission-modes.md#why-am-i-being-asked).

When side-worker context is still processing, queued questions do not block the
session state and still see recent context about the busy main turn.

### Reasoning effort and output budget

- `/reasoning [off|minimal|low|medium|high|xhigh|max]` sets the session's
  thinking effort for the main agent turn; no argument prints the resolved
  level, which tier it came from and what the current model gets.
  Precedence, highest first: this session's `/reasoning` override, then the
  model's own default effort from its capability profile (`keryx routing
  profile set <provider>/<model> --effort-default <level>`), then
  `KERYX_REASONING_EFFORT`, then the persisted `reasoningEffort` in the shell
  config, then `off` (no reasoning requested — the default). Setting it also
  persists to the shell config, so it applies again after a restart unless the
  model has its own default effort, which then wins (`/reasoning` and
  `/settings` say so when you set it). Readline (`--no-tui`) has the same
  command.
- In a native or Hub session, only the session's own `reasoning` command is
  the session's choice, whether it comes from the CLI, the TUI or the Hub (the
  Hub panel invokes it as a session command, with the same metered-change
  confirmation). A Hub config change, such as a model or routing switch, keeps
  the stored level and never chooses, whatever level it carries, unless a
  selected model does not offer the stored level: then the change carries a
  level they all offer, which is stored without becoming the session's choice
  (the Hub panel asks for that level and then sends it as the `reasoning`
  command). Until
  then the model's own default effort outranks the level the session started
  with, clamped to the nearest level the session's model publishes, and
  `reasoning`, `/settings` and the Hub panel show the level the next turn
  sends.
- Over ACP (`keryx acp`, Keryx Desktop) the session's model publishes its
  accepted levels as a `thought_level` config option, and choosing one is the
  same as `/reasoning <level>`: the session tier, and saved to the shell config
  as in the terminal (not in the assistant chat), so new sessions start from
  it while a model's own default effort still wins after a restart. A model
  switch clamps a stored level the new model does not accept. See
  [`keryx acp`](#acp) for the protocol details. A default that reasons is clamped only to a level that reasons (a
  `minimal` default on a model that publishes `none, low, …` sends `low`, never
  off); on a tie it takes the lower level. A routed turn uses the default and
  the levels of the model it was routed to.
- Each native provider maps the requested level onto its own knob and clamps
  a level it does not support to the nearest one it does, rather than
  sending an unrecognized value:
  - **Anthropic** — current-generation models (Opus/Sonnet 5, Fable, Mythos,
    Opus/Sonnet 4.6 and newer) use adaptive thinking
    (`thinking: { type: "adaptive" }`) with `display: "summarized"` forced
    on — the default arrives with empty thinking text — and the level
    passed as `output_config.effort`. The `4.5` generation (Haiku, Sonnet
    and Opus 4.5) and any Claude 3.x/2.x model use budget-based thinking
    instead (`thinking: { type: "enabled", budget_tokens }`), with
    `budget_tokens` fixed per level (2048 low, 4096 medium, 8192 high,
    16000 xhigh/max) and `max_tokens` raised to make room for it. Adaptive
    models take no budget, but their thinking is charged to `max_tokens`
    too, so the same per-level figure is added to `max_tokens` as room
    (4096 when no level is set, since they think by default). That room
    never raises `max_tokens` above 24192 and is not added to a budget
    of 1024 or less; an output budget already above 24192 is sent as set. Anthropic
    has no `minimal` level (clamps to `low`), and Opus/Sonnet 4.6 have no
    `xhigh` (clamps to `high`).
  - **OpenAI (Responses API)** — passed as `reasoning.effort`, with a
    requested summary. OpenAI's own vocabulary is
    `minimal|low|medium|high`; `xhigh`/`max` clamp to `high`.
  - **Gemini** — `generationConfig.thinkingConfig`, always requesting
    `includeThoughts: true` alongside the depth control. `gemini-3*` models
    use `thinkingLevel` (`low` or `high` — `medium` clamps to `high`);
    older or unrecognized model ids use `thinkingBudget`, a token budget per
    level. No effort requested means no `thinkingConfig` at all.
  - **OpenAI-compatible providers** get the level when the model's
    capability profile names the request field it goes in
    (`reasoning.wire`). Built-in facts cover DeepSeek, Z.AI, Moonshot K3,
    Groq, Cerebras, MiniMax (`api.minimax.io`) and OpenRouter; for any
    other model `keryx model probe <provider>/<model>` measures and stores
    the field, or `keryx routing profile set` writes it. The level is
    clamped to the levels the profile lists. With no field known, nothing
    is sent, and `/reasoning <level>` says so for the current model. Other
    reasoning shapes are configured per-provider in `llm-providers.json` —
    see
    [Custom-provider reasoning configuration](#custom-provider-reasoning-configuration)
    below.
- **Output budget.** The main turn's per-request output-token budget
  defaults to 8192 — the tightest hard ceiling among currently supported
  providers (DeepSeek's OpenAI-compatible `max_tokens` cap). Precedence,
  highest first: the `KERYX_MAX_OUTPUT_TOKENS` env var, a custom provider's
  own `maxOutputTokens` in `llm-providers.json` (set via the "add custom
  provider" wizard, or by hand — a positive integer), the operator's global
  `maxOutputTokens` shell-config setting, then the 8192 default. No upper
  ceiling is enforced on an override, so a value above the model's own
  output maximum is rejected by the provider. On Anthropic the reply is
  told apart from a finished one when it stops at this budget: a reply
  cut off before any tool call prints `[output limit]` and the model is
  asked to carry on in smaller steps, at most twice in a row (a reply
  that ends on its own starts the count again); after that a `[warning]`
  says the reply was not completed. At the round limit there is
  no nudge. A configured `temperature` (same
  wizard, any finite number) is sent on every request to that provider once
  one is set — absent, no `temperature` is sent at all, unchanged from
  before this setting existed.
- **Subagent budgets.** A `spawn_subagent` child stops on its round budget
  (`max_rounds`, default 40, capped at 200), its wall-clock deadline
  (`KERYX_SUBAGENT_TIMEOUT_MS` can tighten it; `0` disables it) and the
  no-progress detector. The deadline pauses while the child waits on the
  operator, for at most 60 minutes in total (`KERYX_SUBAGENT_MAX_PAUSED_MS`,
  in milliseconds or as `30m`, `2h`; `0` removes the cap); past it the child stops with a timeout that names the
  cap. The `max_tool_calls` value the parent model passes
  is advisory: it never stops the child. A hard tool-call cap applies only
  when the operator sets `KERYX_SUBAGENT_MAX_TOOL_CALLS` to a positive
  integer (unset or `0` means no cap). From 80% of any of these limits
  (advisory calls, the configured cap, the round budget) every tool result
  the child receives ends with one line saying what remains and telling it
  to return its result now. When the child reaches the configured cap or its
  round budget, or stalls, it gets exactly one more round in which the only
  tool is `submit_result` (`status: "partial"`, `summary`, `result`). That
  round is the only request ever sent past the round budget, so a child makes
  at most `max_rounds + 1` requests (25 at the cap). The parent sees
  `status: BudgetExhausted (<used>/<limit> <calls|rounds>)` or
  `status: NoProgress (…)` as the first line of the result, followed by the
  submitted result or `no result submitted`; the fleet row shows the child
  as failed, not done.
- **Streaming and timeouts.** Every provider adapter (Anthropic, OpenAI,
  Gemini, and the OpenAI-compatible engine) streams the reply incrementally
  instead of waiting for the full response. Two independent deadlines guard
  a stalled connection: a first-byte timeout (no byte at all since the
  request was sent) and an idle timeout (no further chunk since the last
  one) — both default to 120 seconds and have no user-facing setting today.
  Separately, a custom OpenAI-compatible provider may also set an opt-in
  overall `timeoutMs` (same wizard, or by hand in `llm-providers.json` — a
  positive integer) that bounds the WHOLE chat/completions call from the
  moment it starts, independent of the first-byte/idle deadlines above;
  absent, no such overall timer runs and only the two deadlines above (and
  the caller's own cancellation) can end a stalled call. A first-byte/idle
  timeout surfaces as a retryable `unavailable` provider error, the same
  class as a dropped connection; the configured `timeoutMs` firing (like an
  operator/UI cancellation) surfaces as a `cancelled` error instead. Whichever
  fires first ends the call with exactly that one terminal error — never a
  second, duplicate error alongside it.
- Tab or Right accepts the next-step hint shown under the composer;
  starting a new turn, or typing or pasting into the composer, cancels an
  in-flight or already-shown hint. Enter on an empty composer no longer
  sends the hint — only Tab/Right accept it.

- While the model reasons, the busy line switches to `thinking…` on the
  first reasoning fragment and shows the latest reasoning lines next to the
  elapsed time. When the reasoning ends it becomes a collapsed block headed
  `◆ thought for 12s · 1.8k tokens`; the token count appears when the
  provider reports it (OpenAI, Gemini). Reasoning the provider hides is
  shown as `◆ thought · hidden by provider`.
- `/think` with no argument expands or collapses the last reasoning block;
  `Ctrl+O` and `y` (copy) work on it like on any other transcript block.
- `/think auto|expand|hide` sets how reasoning is shown and is saved as
  `thinkDisplay` in the shell config: `auto` (default) collapses the block,
  `expand` shows it expanded, `hide` shows neither the live preview nor the
  block, and the hidden reasoning is not kept for copying. The plain
  (non-TUI) shell prints `◆ thought for 12s (3 lines)` and follows `hide`
  too.

---

## harness

Drive the agent execution loop **non-interactively** — the same loop `shell`
runs, without a terminal attached. This is the scriptable and CI-facing surface.

```
keryx harness run --provider <p> --model <m> [--base-url <url>] [--record <path>] "<prompt>"
keryx harness exec [options] -- <path> [args...]
keryx harness extension --spec <path>
keryx harness wave --spec <path>
keryx harness replay --record <path> [--fixture <path>] [--write-fixture <path>] [--json]
```

| Subcommand | Description |
|---|---|
| `run` | Execute one prompt through the run loop against the named provider and model. `fake` is a deterministic in-process provider, which is what makes the loop testable without a network. |

`--provider` accepts `anthropic`, `ollama`, `fake`, and the OpenAI-compatible
gateways — `openrouter`, `deepseek`, `zai`, `zai-coding`, `cerebras`, `groq`,
`moonshot`, `grok`. `keryx shell` offers the same set through its picker, which
lists each provider with the environment variable it reads.

Operator-defined OpenAI-compatible providers can be added on top of that list
by registering them in `~/.local/share/keryx/llm-providers.json`; the
Add provider tab of `/connect` in `keryx shell` has an "add custom provider" entry that
writes this file for you (name → URL → key → models → temperature (optional)
→ max output tokens (optional) → request timeout ms (optional)). A custom
name colliding with a built-in provider is rejected. Custom providers may
target private LAN hosts (RFC1918/CGNAT) — an explicit opt-in that built-in
providers never get; loopback and link-local metadata addresses stay denied
regardless.

The three optional wizard fields persist straight onto the provider's
`llm-providers.json` entry and are consulted on every request: `temperature`
(any finite number, including `0`) is sent verbatim; `maxOutputTokens` and
`timeoutMs` must each be a positive integer when set — a `0`, negative, or
fractional value is rejected by the wizard and by a hand-edited file (the
whole entry is dropped rather than accepted). See "Output budget" and
"Streaming and timeouts" under
[Reasoning effort and output budget](#reasoning-effort-and-output-budget)
above for how each is applied.

| `exec` | Run a subprocess under the containment options below. |
| `extension` | Run a declared extension from a spec file. |
| `wave` | Run a declared multi-agent wave from a spec file. |
| `replay` | Check that a replay fixture still describes the run it was built from. `run --record <path>` writes the record; `replay --record <path>` builds a fixture from it and validates, `--write-fixture` keeps that fixture, and `--fixture` compares against a kept one. A divergence prints a typed mismatch naming the field and exits non-zero. |

`harness replay` is `validate-log`: it recomputes hashes from a recorded run and
compares them. It does **not** re-execute the run, so it answers "is this
fixture still true of this record", not "would this prompt behave the same
today". Nothing is contacted — no provider, no tool, no network.

### `harness exec` containment options

| Flag | Description |
|---|---|
| `--allow-env KEY` (repeatable) | Pass one environment variable through. The default is to pass none. |
| `--max-runtime-ms N` | Wall-clock bound on the child. |
| `--allow-real-subprocess` | Permit a real subprocess at all. Without it, execution is refused. |
| `--allowed-domains a,b` | Restrict network egress to a domain allowlist, served by a loopback proxy that reports each allow/deny ruling. **macOS only** — on Linux this refuses rather than degrading to full host network. |
| `--mask-env NAME@host` | Mask a credential toward a specific host. |
| `--tls-terminate` | Terminate TLS so HTTPS traffic can be masked. **macOS only.** |
| `--mask-mode auto\|manual\|off`, `--auto-mask` | Credential-masking mode. Resolution order is env → project → global → built-in; the built-in default is `auto` when the restricted sandbox is on. |

Masking without TLS termination **fails closed** — it does not proceed with an
unmasked connection. Spawn failures carry structured diagnostics rather than a
bare exit code.

### Custom-provider reasoning configuration

An entry in `llm-providers.json` (see above) may carry a `reasoning` block
that tells the OpenAI-compatible adapter how to read — and later replay — a
gateway's reasoning output. Absent, reasoning is read the default way — with
two exceptions: a provider whose `baseUrl` host is `api.minimax.io` or
`api.minimaxi.com` (any path) with no `reasoning` block of its own gets
`{ "format": "split", "requestParams": { "reasoning_split": true }, "replay":
"minimax" }` automatically, and one whose host is `api.deepseek.com` — the
built-in `deepseek` provider included — gets `{ "format": "field", "replay":
"deepseek" }` automatically, so a tool-using round always replays its prior
`reasoning_content` back and thinking mode never 400s on the follow-up
request. MiniMax's own default mode sends every reasoning phrase twice
(inline in `content` as `<think>…</think>` AND again in a `reasoning`
field), so its preset asks it for out-of-band reasoning instead. An explicit
`reasoning` block on a MiniMax or DeepSeek entry always overrides its preset.

```json
{
  "schemaVersion": 1,
  "providers": {
    "my-minimax": {
      "name": "my-minimax",
      "baseUrl": "https://api.minimax.chat",
      "models": ["MiniMax-M3"],
      "reasoning": {
        "format": "split",
        "requestParams": { "reasoning_split": true },
        "replay": "minimax"
      }
    }
  }
}
```

`reasoning.format`:

| Value | Use when | Behavior |
|---|---|---|
| `"field"` (default when `reasoning` is absent or `format` is omitted) | The gateway sends reasoning in a `reasoning`/`reasoning_content` delta field, separate from `content` (DeepSeek, OpenRouter, vLLM, most gateways). | The field is read as-is; a literal `<think>`/`</think>` tag leaked into it (and its one adjacent newline on each side) is stripped, same as `"split"` below. |
| `"inline-tags"` | The gateway writes reasoning INSIDE `delta.content` as `<think>…</think>` — MiniMax's own default shape, and typical of Qwen3 or a DeepSeek-R1 distill served with no reasoning parser in front of it. | keryx strips the tags out of the visible content and surfaces the tagged text as reasoning, via `ThinkTagParser`. `content` is the ONLY reasoning source under this format — a `reasoning`/`reasoning_content`/`reasoning_details` delta is ignored, so a gateway that sends both (MiniMax's own default mode) never double-emits the same reasoning text. |
| `"split"` | The gateway can be asked, via `requestParams`, to send reasoning out-of-band instead of inline. | `delta.content` passes through unchanged; reasoning is read from `reasoning_content`/`reasoning_details` as usual. A literal `<think>`/`</think>` tag a gateway echoes into that field (MiniMax's split-mode stream was observed to end with one) is stripped out, along with its one adjacent newline on each side. |

`reasoning.requestParams` — an object shallow-merged into the request body
AFTER every field keryx builds itself. It cannot override `model`,
`messages`, `stream`, or `tools` — those keys are dropped from the merge;
every other key passes through, including a provider-specific flag like
MiniMax's `reasoning_split`.

`reasoning.replay` — which shape a resumed transcript uses to replay this
provider's own past reasoning: `"none"` (default), `"deepseek"` (echoes an
owned `reasoning_content` field back for a tool-using round), or
`"minimax"` (an owned `raw_content` replay item replaces `content`).
`"deepseek"` also marks the provider as one that refuses a tool history
without replay data: a session restored from the Team Hub carries no replay
data, so its earlier tool rounds are sent to such a provider as plain text
(see [Session sync](guides/team-hub-session-sync.md#what-comes-with-it-and-what-does-not)).

Two worked examples, alongside the inline-tags one above:

- **MiniMax**, asking for out-of-band reasoning and replaying it MiniMax's way:
  ```json
  { "format": "split", "requestParams": { "reasoning_split": true }, "replay": "minimax" }
  ```
- **DeepSeek**, default field-based reasoning with DeepSeek-shaped replay:
  ```json
  { "format": "field", "replay": "deepseek" }
  ```

**Per-provider output budget, temperature, and timeout.** `maxOutputTokens`,
`temperature`, and `timeoutMs` are sibling fields of `reasoning` (not inside
it, and each independent of it): `maxOutputTokens` overrides the main turn's
output-token budget for just this provider, `temperature` is sent on every
request to it, and `timeoutMs` bounds the whole chat/completions call — see
[Reasoning effort and output budget](#reasoning-effort-and-output-budget)
above.

---

## init

Initialize the `.metaproject/` workspace in the current directory: scaffold
directories, enable the optional modules, optionally install git hooks, and write
the `metaproject.json` manifest. Re-running `init` over an existing workspace
updates managed files but never clobbers seeded user files or `data/`.

```
keryx init [--yes] [module flags] [hook flags] [capability flags]
```

| Flag | Description |
|---|---|
| `--yes`, `-y` | Non-interactive: accept every module default (enabled) instead of prompting. |
| `--help`, `-h` | Print `init` usage and exit. |
| `--gdskills-profile <profile>` | Set the gdskills install profile (`minimal`, `recommended`, `full`, `custom`); defaults to `recommended`. |

**Module flags** — each of the 9 modules is enabled by default; pass its
`--no-<module>` flag to disable it:

| Flag | Disables module |
|---|---|
| `--no-gdgraph` | Dependency graph. |
| `--no-gdctx` | Compact context commands. |
| `--no-gdwiki` | Project knowledge base. |
| `--no-gdskills` | Working-skills subsystem. |
| `--no-health` | Code-health quality gate. |
| `--no-testing` | Testing context / reports. |
| `--no-memory` | Long-term project memory. |
| `--no-tasks` | Flow / Task Manager lifecycle. |
| `--no-security` | Metaproject Security (input/output + artifact scanning). |

**Hook flags** — git hooks are installed only for enabled modules. Under `--yes`
most default on; the testing **pre-push** hook stays off even under `--yes` (opt-in).
Pass the matching `--no-*-hook` flag to force a hook off:

| Flag | Skips hook |
|---|---|
| `--no-gdgraph-hook` | gdgraph post-commit hook (it rebuilds the graph in the background; `KERYX_GDGRAPH_HOOK_REBUILD=wait` makes the commit wait, `=0` downgrades it to a reminder instead). |
| `--no-gdskills-hook` | gdskills post-commit hook. |
| `--no-health-hook` | health post-commit hook. |
| `--no-testing-post-commit-hook` | testing post-commit (refresh) hook. |
| `--no-testing-pre-push-hook` | testing pre-push (gate) hook. |
| `--no-security-hook` | security **pre-push** gate hook. |
| `--no-security-agent-hook` | security Claude Code agent hook (**`.claude/settings.local.json`**). |

**Capability flags** — opt-in ceilings that are **off by default**. Each has a
matching `--no-<capability>` form (the default) that keeps the generated
`metaproject.json` byte-identical to a plain `init`; only passing the positive
flag touches the manifest:

| Flag | Enables capability |
|---|---|
| `--mcp` / `--no-mcp` | The opt-in MCP server module (`mcp serve`). Interactively, `init` also offers this as a question (default No); `--mcp`/`--no-mcp` set it non-interactively. Wire a client config afterwards with `mcp install`. |
| `--treesitter` / `--no-treesitter` | The gdgraph tree-sitter symbol layer (optional `web-tree-sitter` dependency). |
| `--testing-tia` / `--no-testing-tia` | The testing coverage-map test-impact analysis (drives map-first `test run --changed`). |

The two security hooks are offered only when the `security` module is enabled and
default on (confirm prompt; accepted under `--yes`). The **pre-push** hook adds a
managed block to `.git/hooks/pre-push` that scans changed files with
`keryx security scan` before a push — it warns in `advisory` (the default)
and blocks the push in `enforced`/`ci`/`gateway` mode; it coexists with the testing
pre-push hook and any user content. The **agent** hook merges (merge-safe, never
clobbering existing settings) two Claude Code hooks into
`.claude/settings.local.json` (the tracked `.claude/settings.json` when
`agentEntrypoints.claudeSettings` has scope `shared`):
`UserPromptSubmit` → `security check-input` and `PreToolUse(Write|Edit)` →
`security check-output`, advisory by default.

**Agent entrypoints and ignore rules.** By default `init` puts none of these
in a file the repository tracks: the routing block goes to `CLAUDE.local.md` and
`AGENTS.override.md` (generated from `AGENTS.md`; skipped with a message when
there is no `AGENTS.md`), Claude hooks to `.claude/settings.local.json`, and the
ignore rules to `.git/info/exclude`. `AGENTS.md`, `CLAUDE.md`, `.gitignore` and
`.claude/settings.json` are left alone. See
[where the block goes](workspace-and-lifecycle.md#where-the-block-goes-local-and-shared-scope)
for the scopes, the Codex `override`/`skip` modes, and the known limits.

---

## status

Print the local Metaproject status. Read-only — never writes.

```
keryx status [--help]
```

Reports one of: `not initialized` (no `.metaproject/`), `incomplete` (missing or
invalid `metaproject.json`), or `ready` — in which case it prints the workspace
root and each module as `enabled` or `disabled`.

---

## modules

View and toggle Metaproject modules. Enabling or disabling a module re-runs
`init` with the appropriate `--no-<module>` flags to add or remove its scaffold.

```
keryx modules [status | enable <name> | disable <name>]
```

| Subcommand | Description |
|---|---|
| `status` (alias `list`) | Print each module and whether it is enabled. Also the default in a non-interactive (non-TTY) context. |
| `enable <name>` (alias `on`) | Enable a module by its `metaproject.json` key and re-scaffold it. |
| `disable <name>` (alias `off`) | Disable a module and drop it from the workspace. |
| _(no argument)_ / `interactive` / `-i` | Interactively toggle modules on/off, then apply via `init`. |

Module names are the manifest keys: `gdgraph`, `gdctx`, `gdwiki`, `gdskills`,
`health`, `testing`, `memory`, `tasks`, `security`.

---

## projects

Manage the **user-global project registry** — the set of projects on this
machine, and the addressing keys a remote transport routes by. `keryx init`
registers a project into it automatically; nothing on the machine knew the
project set before this registry existed.

```
keryx projects [list [--json] | register <path> | forget <id>]
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` (default) | `--json` | Print every registered project with its id and root path. `--json` emits the machine-readable form. |
| `register <path>` | — | Register a project root explicitly. Idempotent. |
| `forget <id>` | — | Remove a project from the registry. Removes the registry entry only — it never touches the project's `.metaproject/` workspace or any file under its root. |

The registry is user-global (not per-project) and is what `keryx serve` resolves
a request's target project against. A request naming an unregistered project is
refused; there is no fallback to "some other project".

---

## ref

Manage the **linked projects** of the current project: other folders, usually
sibling repositories, that this project organises. The list lives in
`.metaproject/linked-projects.json`, with each path stored relative to the
project root so the file holds for everyone who checks the repositories out side
by side. The agent's system prompt names every linked project with a short
summary (what it is, its stack, where its own keryx context and agent rules
are), and `spawn_subagent` with `project: "<name>"` starts a subagent rooted in
one of them.

```
keryx ref [list] [--json]
keryx ref add <folder> [--name <name>] [--note <text>] [--json]
keryx ref remove <name|folder> [--json]
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` (default) | `--json` | Print each linked project with its resolved path and summary. |
| `add <folder>` | `--name`, `--note`, `--json` | Link an existing folder. The name defaults to the folder's name; the note replaces the summary read from its README. |
| `remove <name\|folder>` | `--json` | Unlink it. The folder itself is not touched. |

Every form answers with the whole list; `--json` is the form keryx Desktop
reads. In `keryx shell` the same actions are `/ref list`, `/ref add <folder>`
and `/ref remove <name>` (also `/ref-list` and `/add-ref <folder>`).

---

## auth

Authorize a **vendor-sanctioned subscription** (SuperGrok, ChatGPT Plus/Pro, GitHub Copilot) or inspect that state. Credentials are written to the user-global `auth.json` at mode 0600. Secrets are never printed.

Claude Pro/Max, Gemini Google-account login, and DeepSeek subscription OAuth are refused at the point of choice.

```
keryx auth list [--json]
keryx auth login <provider>
keryx auth login <type> --new [--name <name>]
keryx auth logout <provider>
keryx auth status <provider> [--json]
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` | `--json` | Authorized providers (method and expiry, never a token) and which subscription logins are offered. An account row reads `<id>  <name>  (<type>)`; in `--json` it carries `account: { id, name, type }`. |
| `login` | `<provider>`, `--new`, `--name <name>` | Run the provider's device authorization grant. Prints a verification URL and code (opens a browser only when a graphical session is present); keryx polls for the token. `<provider>` may be an account id (`openai-codex-2`), which signs that account in again. With `--new`, keryx creates another account of that type (`<type>-<n>`, named `--name` or its id), signs it in and prints `Signed in as <id> (<name>)`; a failed or cancelled login removes the account again, so nothing is left behind. `--new` on a type without a device-code login refuses and points at `keryx providers add`. |
| `logout` | `<provider>` | Discard the stored grant. For an account id, only that account's grant; the account itself stays. |
| `status` | `<provider>`, `--json` | Method, state, expiry, refreshability — never the secret. Accepts an account id. |

The Add provider tab of `/connect` in `keryx shell` offers the same SuperGrok vs API-key choice for xAI.

A saved login is renewed before a request when its access token is about to
expire, so a long session, Keryx Desktop, the assistant and subagents go on
without a restart. When the login cannot be renewed, the error names the command
that signs in again, `keryx auth login <provider>`. An API key is never
renewed.

### OpenAI API and ChatGPT subscriptions

The Add provider tab of `/connect` offers two independent entries:

| Entry | Provider ID | Credential and usage |
|---|---|---|
| OpenAI API | `openai` | Platform API key (`OPENAI_API_KEY`), billed through the API account. |
| ChatGPT / Codex | `openai-codex` | ChatGPT subscription login, using the account's Codex access and limits. |

For a ChatGPT subscription, enable device-code login in your ChatGPT security
settings, then open `/connect`, switch to Add provider and choose **ChatGPT / Codex**. Keryx displays a
verification URL and a one-time code and opens the browser when available.
Sign in to your account in that browser and enter the code. On a headless
machine, open the displayed URL on another device. Escape cancels the Shell
login and returns to the list.

The same login can be started before opening Shell:

```bash
keryx auth login openai-codex
keryx auth status openai-codex
keryx shell
```

Then open `/connect`: the Connected tab lists **ChatGPT / Codex** and a model returned by the
subscription service, with Test and Disconnect buttons; CLI equivalents are `keryx providers test openai-codex` and
`keryx providers remove openai-codex`. A successful model-list probe verifies
authentication and discovery; send a short prompt to verify inference too.

For ChatGPT / Codex, Keryx discovers the current stable Codex client version
from official npm metadata and uses it to request the live subscription model
catalog. It does not install Codex. The discovered version is cached for one
day in `codex-catalog-version.json` in Keryx's user-global config directory.
Normal model discovery refreshes an expired cache on demand; there is no
background polling. **Test** in `/connect` and
`keryx providers test openai-codex` always attempt a fresh version lookup,
even when the cache is still fresh. Subscription credentials are never sent
to npm. If npm is unavailable, a previously discovered version is reused;
without a cached version, discovery reports the lookup failure. Run Test
again once npm is reachable to refresh the catalog version.

OAuth tokens stay in Keryx's owner-only credential store and are refreshed
before use. They are never exported as `OPENAI_API_KEY`. Existing OAuth grants
saved under the old `openai` name remain readable by `openai-codex`. Disconnecting
the subscription removes its canonical and legacy OAuth grants, not the API
key. Disconnecting OpenAI API leaves subscription credentials intact.

If authentication is refused or a refresh token is no longer valid, repeat
`keryx auth login openai-codex`. Device-code availability and model access depend
on your account and workspace settings. See [OpenAI authentication](https://learn.chatgpt.com/docs/auth).
Offline integration tests cover the protocol; a live login and prompt with
your own subscription remain the final account-specific check.

---

## providers

Report over the **provider configuration** — the built-in OpenAI-compatible
registry plus the operator-defined entries in `llm-providers.json` — plus, since
flow 304, `test` and `remove`: the CLI form of the `/connect` row buttons
("Test connection" and "Disconnect"). `list` and `cross-family` stay read-only
and network-free, exactly as before; `test` makes ONE network call (the live
`/models` probe), `status` reads or refreshes the live model
catalog, and `remove` writes to disk only after confirmation.

```
keryx providers list [--json]
keryx providers status [--json] [--refresh]
keryx providers cross-family [--opt-in] [--session-provider <id>] [--session-model <id>] [--from-shell-config] [--json]
keryx providers test <name> [--json]
keryx providers remove <name> [--yes]
keryx providers add <type> [--name <name>] [--key-stdin]
keryx providers rename <id> <name>
```

Bare `keryx providers` (no subcommand) prints the same output as
`keryx providers status` — the summary an operator typing
the bare noun actually wants. `keryx providers --help` still prints usage.

| Subcommand | Flags | Description |
|---|---|---|
| `list` | `--json` | Providers this operator has actually **configured** — a custom entry in `llm-providers.json`, or a built-in with a resolvable credential — and the model family of each. Read-only, network-free. |
| `status` | `--json`, `--refresh` | The **live provider catalog**: per connected provider, its status (`ok` / `auth-failed` / `unreachable` / `timeout` / `not-supported`), its live model count (or the curated offline count, clearly marked, when the live fetch failed), its balance when the provider exposes one (OpenRouter, DeepSeek — never a guessed number), and how old that reading is. An unconnected provider is never probed and never listed. A fresh cache (already refreshed by `keryx shell` starting up, `/connect`, or `providers test`) answers immediately; `--refresh` forces a fresh probe of every connected provider now. |
| `cross-family` | `--opt-in`, `--session-provider <id>`, `--session-model <id>`, `--from-shell-config`, `--json` | Decide whether review may run on a different model family than authored the change, and print the record the round should carry. The authoring session comes from the flags, else `KERYX_SESSION_PROVIDER`/`KERYX_SESSION_MODEL`; the selection `keryx shell` persisted only with `--from-shell-config`. |
| `test` | `<name>`, `--json` | Run that provider's live model-list probe (the same one `/connect` uses to decide what's "connected") and report `ok` with the model count, or the humanized failure reason. Exits non-zero on a failed probe. Also updates that provider's entry in the `status` catalog. |
| `remove` | `<name>`, `--yes` | **Disconnect** that provider: remove its saved API key, its OAuth grant, or its `llm-providers.json` entry (together with any saved base-URL/model-param override) — whichever one it actually has. Asks for confirmation on a terminal; refuses without one unless `--yes`. A provider whose only credential is an environment variable you exported yourself is refused outright — the command names the exact variable to `unset`. Disconnecting removes only keryx's LOCAL copy of the credential: an OAuth grant is deleted from `auth.json` with no vendor revoke call, and a removed API key simply stops being read (the key itself stays valid at the vendor until you revoke it there yourself). For an account id (`deepseek-2`) it deletes that account's key, login, endpoint and record only — never the first account's credentials or a sibling's. |
| `add` | `<type>`, `--name <name>`, `--key-stdin` | Add **another account** of a built-in provider type. The new id is `<type>-<n>` (the next `n ≥ 2` never issued for that type; a removed account's id is never reused); its name is `--name`, else the id. For an API-key type the key is read from stdin with `--key-stdin` (`keryx providers add deepseek --key-stdin < key.txt`), or prompted for without echo on a terminal; with neither, the command refuses. The live model-list check runs first, with exactly that key and no stored one; only a key that passes is saved, with the account only — never in `apiKeys` or the environment. A check that fails (or is interrupted) saves nothing: the reason is printed and no account exists. A type with no live list (`gemini`) is saved unchecked, and the command says so. `--name` without a value is refused. For a device-code type (`openai-codex`, `github-copilot`) it runs `keryx auth login <type> --new`. A type that cannot have accounts (`ollama`, `rapid-mlx`, a custom provider) and a duplicate, empty or control-character name are refused with a message. The key is never printed. |
| `rename` | `<id>`, `<name>` | Rename an account — the first account of a type included (`keryx providers rename deepseek Personal`). The id does not change, so routing and saved selections keep working. |

### Accounts

Several accounts of one provider type sit side by side: the first keeps the
type id (`deepseek`), every further one is `<type>-<n>` (`deepseek-2`). `list`,
`status`, `test` and `remove` show an account row as `<id>  <name>  (<type>)`
— `<id>  (<type>)` while its name is still its id — and their `--json` rows
carry `account: { id, name, type }`. A configuration with no accounts prints
exactly what it printed before.

### Live provider catalog

`keryx shell` refreshes this catalog during startup loading (a "checking
providers…" step that never blocks the first prompt — a hung provider just
never fills in), and `/routing`'s flat model picker and `/connect` read the
same cache instead of a stale, hardcoded model list. The cache lives at
`provider-catalog.json` in the per-user keryx config directory, mode `0600`,
and never carries a credential — only `name`/`status`/`models`/`balance`/
`fetchedAt`.

A catalog with zero providers is never served as fresh and never saved as
fresh, and a refresh that finds zero providers deletes the cache file, so an
older non-empty file is not served after the last provider is disconnected
(this includes `keryx providers status --refresh`). When `keryx shell` starts
with a saved provider and model (so startup detected nothing), the refresh runs
a live detection first, and `/routing` does the same when the cache is empty.

`/routing` shows why a list is short. Above the picker, the Model tab has one
status row per problem: "no providers connected" with a `/connect` hint, "model
list unavailable (<reason>)" when the whole load failed or timed out (it never
stays on "Reading routing table…"), and per provider `auth failed`, `0 models`,
or "model list unavailable (<reason>)" for an unreachable, timed-out or
unsupported provider with no offline list. Those providers are shown but cannot
be picked. The session's own model is always listed as `(current session)`. A
category that falls back names one of six reasons, in the same words: "no
providers connected", "provider list unavailable", "provider not connected",
"provider auth failed", "model list unavailable (<reason>)" or "model not in
<provider>'s list".

### Cross-family review

Reviewing with a different model family than authored the code is worth ~8–10
recall points in the 1,000-PR study this feature is built on (Claude→Claude 53.7%
vs GPT→Claude 62.0%; GPT→GPT 50.5% vs Claude→GPT 60.0%).

Three properties, each of which the command enforces rather than describes:

- **Opt-in.** Without `--opt-in` the answer is `single-family`, whatever is
  configured. Dispatching to another provider spends tokens and sends the change
  to a second vendor; that is a decision, not an optimisation. The options that
  were declined are still listed, because "we chose not to" and "there was
  nothing to choose" are different facts.
- **Recorded, and read back.** The `--json` output is a `cross_family_review`
  block naming `author_family` and `reviewer_family`. Hand it to the round:

  ```bash
  keryx providers cross-family --opt-in --json > cross-family.json
  keryx review ingest --report round.md --target-ref <ref> --cross-family-review cross-family.json
  keryx review status <review-id>
  ```

  `review ingest` writes it onto `manifest.cross_family_review`; `review status`
  — a later, separate invocation — reads it off disk, prints it, and **exits
  non-zero** on a record that contradicts itself: `cross-family` naming no
  reviewer, naming the family that authored the change, or naming a reviewer that
  was never among the recorded candidates. A round that recorded nothing reports
  `not recorded`, which is **not** `single-family`: nobody decided.
- **Degrades, never fails.** With no second family configured it reports
  `single-family` with a stated reason and **exits 0**. One vendor is a normal
  configuration.

A gateway (`openrouter`) or a local runner (`ollama`, `rapid-mlx`) is deliberately
**not** classified as a family — it fronts many. Such a provider contributes
candidates only through the specific models it lists, so a round is never
recorded as cross-family when both sides in fact ran the same vendor.

---

## routing

The **routing table** maps a task category to a model, so different kinds of work run
on different models. The guide is [Models and routing](shell/models-and-routing.md);
this section is the reference.

Categories: `default` (shell turns with `/route on`), `review` (reviewers of
`keryx review`), `subagents` (`spawn_subagent`), `unattended` (triggers and schedules),
and `quick`, `coding`, `planning`, `docs`, which the turn classifier assigns.

An assignment is one of:

| Value | Meaning |
|---|---|
| `<provider>/<model>` | This model. |
| `light`, `standard`, `expert`, `frontier` | The best usable candidate of that class pool. |
| `baseline` | The session's own model. |
| `auto` | Let the classifier choose a class. |

For each category the first of these applies: an explicit choice for the one run, the
project's `routing.config.json`, your own table, the built-in `baseline`.

**A model that cannot be used is an error.** When the assigned model is not connected,
is blocked by policy, has no known context window or too small a one, or when a class has
no enabled candidate, routing refuses with a reason (`model-unavailable`, `policy-denied`,
`context-unknown`, `empty-class`, …) instead of taking another model. A pin can name a
`fallbackClass` in the settings to allow one. `keryx routing list` shows the reason in
place of the model.

**A project `routing.config.json` requires approval.** It is a committed file, so a
repository could otherwise choose which model reviews its own diff. It applies only
after `keryx routing trust` approved its current content; a change to the table needs a
new approval, a pure reformat does not. Until then its entries are ignored, with a
notice in `keryx routing list`, `/routing` and `keryx review tier`.

```
keryx routing list [--json]
keryx routing set <category> <provider>/<model>|<class>|baseline|auto [--user|--project]
keryx routing set <category> <provider> [--user|--project]
keryx routing unset <category> [--user|--project]
keryx routing trust
keryx routing profile list [--json]
keryx routing profile set <provider>/<model> --tier|--price-in|--price-out|--context|--priority <value>
keryx routing profile set <provider>/<model> <capability flag> <value> [<flag> <value>]...
keryx routing stats [--json]
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` | `--json` | Every category with the model it resolves to, or the reason it resolves to none, and the layer that assigned it: `[project]`, `[user]` or `[builtin]`. |
| `set` | `<category> <provider>/<model>\|<class>\|baseline\|auto`, `--user`\|`--project` | Assign a category. Default layer: `--user`. A `--project` write is not auto-approved — run `keryx routing trust` afterward. |
| `set` | `<category> <provider>`, `--user`\|`--project` | Pin a provider's own default model for a category (no `/model` — the "provider default" form). |
| `unset` | `<category>`, `--user`\|`--project` | Clear a category; the next layer applies, then the session's model. Default layer: `--user`. |
| `trust` | — | Print `routing.config.json`'s entries and approve its current content, so the project layer starts applying. |
| `profile list` | `--json` | Every stored model profile: strength tier, input/output price per million tokens, context length, priority, each field's source, and availability. |
| `profile set` | `<provider>/<model>`, `--tier`\|`--price-in`\|`--price-out`\|`--context`\|`--priority <value>` | An operator correction to one profile field — stored with `source: "operator"`, never overwritten by a later refresh. |
| `profile set` | `<provider>/<model>`, `--api`, `--max-output`, `--compact-at`, `--effort-default`, `--effort-levels`, `--cache-mode`, `--cache-read-ratio`, `--cache-write-ratio`, `--quirk <name>=<value>`, `--capability <path>=<json>` | Capability profile fields (ADR-0001 model profiles). Several flags in one call; every value is checked against the profile schema first, and nothing is written if one is refused. Stored with `source: "operator"`, which outranks a measured, reported or curated value. See [`model`](#model). |
| `stats` | `--json` | Real measured task cost per `(provider, model, category)`: sample count, median tokens/task, median cost/task (or `unknown`), success rate. See [Real task cost](#real-task-cost). |

In the TUI, `/routing` lists the categories. `Enter` opens one searchable list of the
models of every connected provider, with a "provider default" row per provider and a
"session default" row; each model shows its tier, price, context, priority and their
sources. A pick is written to your own table at once. `t` shows the project file's
entries and asks for approval; `y` confirms, any other key cancels.

### Routing settings and class pools

Class pools can contain models from multiple providers. The settings are the key
`modelRouting` in the user `auth.json` and in the project's `routing.config.json`.
Project settings require approval of their current content. Use the revision
returned by the settings read when writing a layer or class pool; an intervening
edit invalidates that revision and requires a fresh read.

```sh
keryx routing settings list
keryx routing settings set <user|project> <file.json> --revision <revision>
keryx routing classes list
keryx routing classes set <class> <file.json> --revision <revision>
keryx routing explain --request <file.json> --json
keryx routing pilot <observations.json|journal.jsonl>
```

`routing migrate` writes settings of earlier releases under the current key;
`--dry-run` only shows the result.

With `"tierRouting": true` in a layer, categories you did not assign use a class pool
instead of the session's model: `light` for `quick`, `standard` for `subagents`, `coding`,
`docs` and `unattended`, `expert` for `planning`. `review` and `default` keep the session's
model, and so does a category whose pool is empty.

`routing settings` reads or replaces a Routing layer. `routing classes`
lists the effective pools or replaces one user pool. `routing explain`
returns the decision and evidence for an explicit request without executing
the task. `routing pilot` summarizes recorded preview parity and fallback
trace coverage.

### Model profiles

Keryx records what it honestly knows about each connected model — strength
tier, input/output price per million tokens, and context length — in a
per-user **model profile** catalogue, keyed by `<provider>/<model>`. Every field carries its own
**source**, in the order each is tried:

- `reported` — read directly off a provider's live `/models` response, when
  it carries `pricing`/`context_length` (confirmed for OpenRouter; parsed
  generically for any gateway that returns the same shape).
- `curated` — a small, hand-maintained seed table for the three providers
  with no live `/models` endpoint at all: `anthropic`, `openai`, `gemini`.
  Shows up from the FIRST read of the catalogue, before anything is written.
- `guessed` — strength tier only, from the same name-pattern heuristic
  `keryx review tier` already uses (`nano`/`mini`/`haiku`/… → `light`,
  `opus`/`pro`/`large`/… → `deep`) — never used for price.
- `operator` — set by `keryx routing profile set` or `/routing`'s picker.
  Never overwritten by a later refresh.
- `unknown` — a price/context field with no reported/curated/operator value.
  Never `0`, never a fabricated number.

A profile is refreshed — diffed against what's already stored, never
wholesale replaced — every time a provider's live model list is fetched: at
`keryx shell` startup, on `keryx providers status --refresh`, and on a
`/connect` **Test**/`keryx providers test` (whose result then mentions the
diff, e.g. `ok — 12 model(s) (profiles: 3 added, 1 changed, 1 now
unavailable)`). A model no longer listed is marked `available: false` and
KEPT, never deleted.

**Storage.** The profile catalogue lives in its own file,
`model-profiles.json`, in keryx's per-user config directory (next to
`auth.json` and `provider-catalog.json`) — mode `0600`, written atomically
under a file lock, never inside `auth.json`: that file holds credentials,
and a catalogue that grows to hundreds of entries has no business sharing it.
Every read-modify-write (a live refresh, `providers test`, `routing profile
set`) serializes on that lock, so two providers refreshing at once — the
common case at `keryx shell` startup — never lose one's update to the
other's. An existing `auth.json`'s legacy `modelProfiles` field (from an
earlier release) is migrated into `model-profiles.json` once, automatically,
on the next write, and then removed from `auth.json`.

**Non-chat models are marked.** Embedding, image, speech, moderation and rerank models,
and OpenRouter `:free` variants, are listed as `non-chat/free` in `/routing`'s picker and
in `keryx routing profile list`. You can still pick them.

### Real task cost

A lighter model can burn more tokens finishing the same task than a stronger one
would have, so per-token price alone is not task cost. Keryx measures the real
thing instead.

Every finished `keryx shell` turn records one entry — provider, model,
routing category (when assigned), input/output tokens, cost in USD (when the
model's price is known), and whether the turn finished cleanly — into a
rolling per-user store (`task-cost.json`, mode `0600`, atomically written,
capped at 200 recent samples per `(provider, model, category)` key). Nothing
in the store is a credential or a key.

`keryx routing stats [--json]` prints the rolling summary: sample count `n`,
median tokens/task, median cost/task (`unknown` when no sample in the window
has a known price), and success rate, one row per `(provider, model,
category)`, sorted by provider then model then category.

---

## model

One model's **capability profile** (ADR-0001,
`docs/decisions/model-profiles/ADR-0001-model-capability-profile.md`): the API
it is called through, its window and compaction point, the reasoning effort
levels it accepts and how they reach the request, its prompt cache, prices and
request quirks. Every field resolves from layers, highest first: this session,
`operator` (`keryx routing profile set`), `measured` (`keryx model probe`),
`reported` (a live `/models`), `curated` (rows shipped in code), else
`unknown`.

```
keryx model show <provider>/<model> [--json]
keryx model probe <provider>/<model> [--json] [--no-save]
```

| Subcommand | Flags | Description |
|---|---|---|
| `show` | `--json` | The resolved profile: every field, its value and its source; a curated value names the row it came from. Reads disk only. |
| `probe` | `--json`, `--no-save` | Measures an OpenAI-compatible model on the wire and stores the conclusive results with `source: "measured"`. Runs only when typed. |

`keryx model probe` sends about a dozen short, tool-free requests, so it
spends real tokens. It never runs in the background, on model selection or
from `/status`; `/status` only shows a `Probe` row with the command when a
field the probe can measure is `unknown`. It measures:

- **Window**: what the provider's `/models` reports for the model, stored as
  `reported`. The probe does not fill a window to find its limit.
- **Max tokens field**: whether the model takes `max_tokens` or wants
  `max_completion_tokens` (stored in `quirks`).
- **Cache**: the same long prompt twice. A cached-token count on the second
  request stores `cache.mode: auto-prefix`; when only a second pair with
  `prompt_cache_key` reads from the cache, `cache.mode: key` and
  `cache.keyTransport: {"body":"prompt_cache_key"}`. No cache read stores
  nothing.
- **Unknown body fields**: one request with a field no provider defines.
  A 400 stores `quirks.rejectsUnknownFields: true`, a 200 `false`.
- **Effort**: `reasoning_effort` with a bogus value, then with each level.
  Levels are stored (`reasoning.levels`, with `reasoning.wire:
  {"kind":"field","path":"reasoning_effort"}`) only when the bogus value is
  refused — the server validates the field — and every level answered with a
  200 or a 400. Reasoning token counts per level are reported either way.
- **Responses API**: whether the model answers on `/v1/responses`, and
  whether a repeated request with `prompt_cache_key` reads from the cache
  there. Reported only: the probe never stores `api`.

### Reasoning replay, session key and quirks

The profile also decides what keryx sends back to a model and how.

- **Earlier reasoning.** Kimi K3, GLM-5.4 and later, the Cerebras models whose
  docs ask for it and every OpenRouter model that returns `reasoning_details`
  get their own reasoning back between tool calls. It goes only to the model
  that wrote it, and it adds input tokens to each request. Turn it off for one
  model with `keryx routing profile set <provider>/<model> --capability
  reasoning.replay='"none"'`.
- **Session key.** Kimi K3, Cerebras `inkling-2-small` and OpenRouter requests
  carry a key of the session, so the provider can route them to the cache that
  holds the history.
- **Claude's thinking blocks.** Claude 5.5, Fable 5.1 and later refuse an
  earlier thinking block when anything before it changed. After keryx prunes or
  compacts the history, rebuilds the instructions or changes the tools, it
  leaves such blocks out, also for Claude behind OpenRouter. The text and the
  tool calls stay.

`--quirk <name>=<value>` of `keryx routing profile set` sets how one model's
requests differ:

| Quirk | Values | What it means |
|---|---|---|
| `max-tokens-field` | `max_tokens`, `max_completion_tokens` | The request field that takes the output limit. |
| `temperature` | `true`, `false` | Whether the model takes a temperature. With `false`, none is sent. |
| `rejects-unknown-fields` | `true`, `false` | The gateway refuses a request with a field it does not know. |
| `requires-tool-replay` | `true`, `false` | The model refuses a request with tools when an earlier tool call comes without its reasoning. A restored session sends such calls as plain text. |
| `thinking-bound-to-prefix` | `true`, `false` | The model refuses an earlier thinking block when anything before it changed. |

`keryx model show <provider>/<model>` prints the values in force and where each
came from.

A measured value never replaces an `operator` value; the probe says when one
was kept. The probe refuses a provider with its own adapter (Anthropic,
Gemini, the Codex subscription, native Ollama), a provider with no API key,
and a private, loopback, link-local or metadata endpoint unless the provider
opts in, as the chat engine does. When the first chat request fails (auth,
rate limit, network) nothing is stored.

---

## external

The **EXTERNAL switch**: keeps private work (code, diffs, CI-log
excerpts, prompts, rule text) in-house by blocking every call to
Jev/TypeSafe and any other listed provider/model before any network I/O.
Two config layers, same "project wins" precedence every other project-vs-
user keryx toggle uses: **per-project `.metaproject/tasks.config.json`
(`external`) > per-user setting (shell config) > built-in default
(`"on"`)**.

**On by default, off when you say so.** `external: "on"` (the default, and
the pre-flow-346 behavior byte-for-byte) sends private work to Jev/TypeSafe
and any connected provider/model exactly as before. `external: "off"`
blocks every destination listed in `<keryx config dir>/external-
providers.json` — the Jev client (`callJevSystemOne`, every `review-jev-*`
command, `conform`, `ci-triage`, `jev-select`, the routing classifier, the
turn guard) and the routing/model-selection choke point both check it, so a
listed provider/model is excluded from routing (falls through to the next
layer, with a notice — never silently) and every Jev call throws a typed,
readable `ExternalBlockedError` instead of ever reaching `fetch`.

**The block list is yours to edit.** `<keryx config dir>/external-
providers.json` is created with built-in defaults on first use and never
overwritten again — `keryx external list` prints the effective list and
where it came from. The built-in defaults: Jev/TypeSafe System One (the
OpenRouter `/api/v1/systemone` endpoint — it receives code and CI logs on
every call); keryx's own direct provider ids for vendors hosted under
jurisdictions/terms where a prompt may be retained or trained on
(`deepseek`, `zai`/`zai-coding`, `moonshot`); the SAME vendors reached
instead through an OpenRouter model id, plus vendors with no first-class
keryx provider at all (`deepseek/*`, `minimax/*`, `z-ai/*`/`zhipu/*`/`glm/*`,
`moonshotai/*`, `qwen/*`/`alibaba/*`, `baidu/*`, `tencent/*`,
`bytedance/*`, `01-ai/*`); OpenRouter's free tier (`*:free`), whose
underlying provider's logging/training policy is unaudited per-model; and
any model id containing `muse`, named explicitly by the operator. The
mainstream paid US providers you connect directly — Anthropic, OpenAI,
Google/Gemini, GitHub Copilot, xAI, Groq — stay off the list.

**Jev is on by default wherever it is reachable.** The three recommended,
fail-open `review.jev.*` steps (`ci_triage`, `select`, `edit_guard`) now
apply automatically — no per-project opt-in — whenever `/external` is on
AND a Jev/OpenRouter credential resolves (env or a saved key). An explicit
`true`/`false` for that key in `.metaproject/tasks.config.json` always wins
over the default. `keryx review jev-profile show` names the source of each
key's effective value: `explicit`, `default-because-jev-available`, or
`off-by-external`. The first time a project actually sends data because of
this default (not an explicit opt-in), one line is shown once — on CLI
stderr for `ci_triage`/`select`/the edit-guard hook — and recorded so it
never repeats for that project: `Jev is on here: redacted code/CI snippets
go to OpenRouter/TypeSafe. Turn off: /external off`.

```
keryx external on [--project]
keryx external off [--project]
keryx external status [--json]
keryx external list [--json]
```

| Subcommand | Flags | Description |
|---|---|---|
| `on` / `off` | `--project` | Persist the setting per-user (default) or, with `--project`, to this project's own `.metaproject/tasks.config.json` override. |
| `status` | `--json` | The effective on/off state, which layer answered (`project`/`user`/`default`), whether a Jev credential resolves, and what is blocked right now. |
| `list` | `--json` | The effective block list — every provider id and model-id pattern, each with its reason — and where the list came from (`default-created` / `user-file` / `default-fallback-malformed`, with a warning). |

In the TUI, `/external` alone prints the same status block (state, source,
credential availability, effective block list); `/external on|off` toggles
+ persists the per-user setting. A sidebar row appears when it is `off` —
the default `on` state costs no permanent sidebar space, the same idiom
`/guard`/`/route` use for their own default state.

---

## serve

An **opt-in, off-by-default** loopback-bound HTTP entry over the same agent
harness `keryx shell` drives. It exists so a bot, a browser workspace, or a
third-party embedding becomes a client of one surface rather than a second
agent runtime with its own copy of session state.

```
keryx serve [--bind <addr>] [--port <n>] [--profile <name>] [--acknowledge-non-loopback]
keryx serve status [--json]
keryx serve token issue | rotate | revoke
keryx serve config init | set | show
```

| Subcommand | Flags | Description |
|---|---|---|
| _(no argument)_ | `--bind <addr>`, `--port <n>`, `--profile <name>`, `--acknowledge-non-loopback` | Bind and listen. Defaults to loopback; a non-loopback bind requires `--acknowledge-non-loopback` and is never the default. `--profile` selects the remote policy profile. |
| `status` | `--json` | Report state. **Configuration state only** — there is no PID file, so a listener in another process is not visible here; `listening` and `draining` are knowable only over the authenticated `GET /v1/status`. |
| `token issue \| rotate \| revoke` | — | Bearer-token lifecycle. Only a **salted hash** is persisted; the plaintext token is printed once, at issue, and cannot be recovered afterwards. |
| `config init \| set \| show` | — | Create, modify, and print the listener configuration. Without a config, `serve` does not listen. |

Desktop uses two internal JSON commands. `desktop-control status` probes the
configured loopback listener. `desktop-control bootstrap [--complete-setup]`
prepares configuration and credentials for the Desktop supervisor. The
`desktop-channel` command reads a single versioned channel request from stdin
and returns its result as JSON. See the [Desktop Telegram module](desktop-telegram-module.md).

### Routes

The routes below take the serve bearer token. The `/v1/remote/*` routes, listed
after them, take a different secret and are not reachable with it.

| Route | Description |
|---|---|
| `GET /v1/status` | Listener state, authenticated. |
| `GET /v1/projects` | The projects this listener will accept turns for. |
| `POST /v1/turns` | Submit a turn. Takes an idempotency key **scoped per project**, so two projects cannot collide on one key. |
| `GET /v1/turns/<id>` | The durable turn record, and its server-sent-event stream. |
| `GET /v1/approvals` | Pending approvals (`?state=all` adds recently resolved). See [Approvals over serve](guides/answer-remote-approvals.md). |
| `POST /v1/approvals/<id>` | Answer one approval with `{"decision":"allow"}` or `{"decision":"deny"}`. |

**Remote control routes, shell token only.** These eight exist only when remote
control is configured (see below), are reached by a running `keryx shell` over a
loopback connection, and accept the local shell token — a separate secret `serve`
creates under `remote/` in the user-global directory — and **not** the serve
bearer token. A caller presenting the wrong one of the two gets the same `404` as
for a path that does not exist. Bodies are limited to 64 KiB.

The shell token is **minted fresh every time `serve` starts**, after the poller
lock is taken, and the shell re-reads it on every request, so a restart of `serve`
needs no action in the shell. A shell does not send it to an endpoint whose
recorded `serve` process is no longer alive: it reports that remote control is
unreachable instead. A `serve` that lost the poller lock to another one mints no
token, and answers `401` to these routes.

**`serve` proves its identity.** The shell sends `ksp1.<nonce>.<HMAC>` (a fresh
nonce and an HMAC of it with the token) instead of the raw token, and `serve` signs
each answer in the `x-keryx-serve-proof` header over the nonce, route, status and
body. A missing or wrong proof (a different process on the port, a tampered body, a
replayed answer, a `serve` older than this check) fails with code `unverified-serve`
and the message "restart `keryx serve`"; nothing from that answer is written. The
raw token from older shells is still accepted by `serve`.

| Route | Description |
|---|---|
| `POST /v1/remote/register` | A shell asks for a topic for its session. Idempotent per session. The body may carry `hubLink`: the session's address in the Team Hub session library, `null` for none, absent to say nothing. `serve` keeps only an address of exactly the library shape and writes it into the topic's status notes as **Open on the Hub**, followed by the host. |
| `POST /v1/remote/deregister` | The shell stops remote control; the topic gets a closing note and is archived (closed, still readable), not deleted. |
| `POST /v1/remote/heartbeat` | Keeps the session alive; a heartbeat from an unregistered session is refused with a reason. It carries `hubLink` as `register` does; a heartbeat that states a new link makes `serve` post one note "Session history on the Hub: …" in the topic. |
| `POST /v1/remote/reply` | Text for the topic. Replies over 4096 characters are split. |
| `POST /v1/remote/approval` | Raises an approval question in the topic, with Allow and Deny buttons. |
| `POST /v1/remote/approval-ack` | The shell says what it did with the answer to an approval (`{sessionId, approvalId, applied?}`). `serve` waits 5 seconds (`approvalAckMs`) after a button press: an ack in time edits the message to "Allowed by ..." or "Denied by ..." when `applied` is true, to "Not applied ..." when it is false (the shell had no question waiting for that id), and none leaves it saying the answer was sent to the shell, **not confirmed**. An ack without `applied` (a shell older than the field) means received only and is treated as applied, so an older shell over-reports Allowed; the ack names its session in the body and is authorised by the shared shell token, like the other shell routes; a non-boolean `applied` is a `400`. An ack that arrives later is accepted and changes nothing; an unknown id, or one of another session, is a `404`. |
| `POST /v1/remote/prompt` | Raises a question with option buttons in the topic (`{sessionId, text, rows, timeoutMs?, forUserId?, own?}`). With `own: true`, `serve` adds a last button `✍ Other answer`; pressing it posts a ForceReply message, and a reply to that message by the same user answers this exact question. The own window is at least 5 minutes, the option buttons keep `timeoutMs`. |
| `POST /v1/remote/prompt-close` | The shell closes a question it no longer needs (`{sessionId, promptId, by?}`): `by: "shell"` when the dock answered first, otherwise it reads as cancelled. Its buttons and its reply box stop working. The answer is `{closed: true}`, or `{closed: false}` for an id that is unknown, already answered, or another session's (nothing is changed then). |
| `POST /v1/remote/ack` | The shell confirms it took a delivered line. |
| `GET /v1/remote/stream?sessionId=<id>` | Server-sent events: the lines typed in the topic, and button answers, for that session. |

### Remote control from Telegram

Configuration for the Telegram transport inside `keryx serve`. It is **off unless
both files exist and validate**; with neither of them `serve` prints
`channels ready: connect Telegram from the shell with /channels` and behaves exactly
as before. `remote control is off: <reason>` is printed only for an invalid config
or a start that was refused. Both live under
`remote/` in the user-global keryx directory (`~/.local/share/keryx/` on
Linux and macOS, `%APPDATA%\keryx` on Windows):

- `remote/bot-token` — the token of a separate BotFather bot, on one line, mode
  600. A file readable by group or others is refused, naming `chmod 600`.
- `remote/config.json` — a closed schema; an unknown key is an error.

| Field | Type | Meaning |
|---|---|---|
| `schemaVersion` | `1` | Required. |
| `chatId` | integer, not 0 | Required. The supergroup (topics enabled, bot an admin with manage topics) the session topics are created in. |
| `allowedUserIds` | integer array | Required, non-empty. Telegram user ids whose messages and button presses are accepted; anyone else is ignored and their id and time are appended to `remote/rejected.jsonl`. |
| `orphanMs` | integer, 1 to 604800000 | Optional, default `600000` (10 minutes). How long a topic is kept after its session stops sending heartbeats, before it is deleted. A heartbeat inside the window cancels the deletion. |
| `runTimeoutMs` | integer, 0 to 604800000 | Optional, default none. `0` or absent: a run started from Telegram has no time limit (`/stop` in the topic ends it). A positive number: how long it may take before the shell interrupts it and tells the topic. |
| `permissionMode` | `"ask"` or `"trust"` | Optional, default `trust`. The default permission mode of a turn started from Telegram. Applies until `/mode` changes the mode in that shell session; after that the shell's mode wins. `auto` is never read from here. |
| `approvalTimeoutMs` | integer, 30000 to 3600000 | Optional, default `900000` (15 minutes). How long an approval question in the topic waits before the command is refused. Telegram only: the HTTP approval expiry in `serve.json` is not changed by it. |

To return to the previous behaviour, set `"permissionMode": "ask"`,
`"runTimeoutMs": 1800000` and `"approvalTimeoutMs": 300000`. `/remote-policy
[mode ask|trust] [limit none|<minutes>] [wait <minutes>]` in the shell edits these
three keys and the running shell's copy; with no argument it prints them, the mode in
force (`trust (Telegram default)` or `ask (shell /mode)`) and the number of saved
rules. `keryx serve status` and `--json` print the same posture (the number of allowed
users, never their ids) and say when the shell's `/mode` overrides the default. The
Telegram group of `/settings` and the sidebar posture line (a click opens
`/permissions`) show it in the full-screen shell.

The transport is the single Telegram poller in `keryx serve`; a second `serve` on
the same token stops on Telegram's conflict answer and does not poll again. Turn
it on per session from the shell with [`/remote-control`](#shell-behavior), and
connect the bot from the shell with `/channels` instead of writing the two files. The
walk-through, including what is not yet verified against real Telegram, is in
[Drive keryx remotely](guides/drive-keryx-remotely.md#remote-control-from-telegram).

Delivery and limits worth knowing:

- **No offset is persisted.** After a restart the poller asks Telegram for what is
  still unconfirmed, and `serve` drops an update whose exact id it has already
  seen (a bounded recent set). An id that is *lower* than ones already seen is not
  treated as old: Telegram can restart its numbering, so such a batch is
  delivered and a poller-status event records the reset.
- **At most 500 undelivered lines wait per topic.** Past that a line is dropped
  and the topic gets one status line saying how many.
- **Turning remote control off from the shell** tells the topic which queued
  Telegram lines will not run, then deletes it. Removing one queued Telegram line
  with `/queue` tells its topic as well. A line edited with `/queue edit` keeps
  its Telegram origin, so its answer still goes to the topic.
- **Only the final answer is sent.** Text a model writes before a tool call is
  narration and stays in the shell; the topic gets the text of the round that
  ended without one.
- **Button presses are acknowledged in the background**; a slow Telegram does not
  hold up the next update.

### Boundaries

These are properties of the implementation, not advice:

- **Authentication runs before routing.** An unauthenticated caller cannot
  distinguish a known path from an unknown one — both answer identically.
- **Bearer tokens are compared in constant time.**
- **`refused` binds no socket at all.** It is a terminal state, never a degraded
  listen: a listener that cannot satisfy its configuration does not open a port.
- **The remote policy profile may never be weaker than the local one.** It is
  compared per turn, and a weaker profile is refused rather than accepted.
- **Approvals are asynchronous and bound to one call.** A turn whose policy
  decision is `ask` creates a durable pending approval, emits `approval.pending`,
  and waits. It denies at expiry, when too many are pending, or at once when
  nobody could answer. An allow applies to that one fingerprinted call, once, and
  never lifts the destructive, credentials, publish-lease, untrusted-origin or
  hook-ask floors. See [Approvals over serve](guides/answer-remote-approvals.md).
- **Repeated authentication failures are throttled**, per peer.
- **`GET /health` does not exist.** Liveness is authenticated-only today.

---

## approvals

Answer, from this machine, a call a `keryx serve` turn is waiting on. It reads
and writes the same durable approval store the HTTP routes use, so it needs no
running server.

```
keryx approvals list [--all] [--json]
keryx approvals allow <id>
keryx approvals deny <id>
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` _(also the bare default)_ | `--all`, `--json` | Pending approvals with summary, scope, consequence and time to expiry. `--all` adds the recently resolved ones. `--json` prints the public projection (never the call fingerprint). |
| `allow <id>` | — | Allow the one call the approval was raised for, once. A second answer reports the original outcome and changes nothing. An expired approval is refused. |
| `deny <id>` | — | Deny it. |

An answer never grants a session-wide trust and never lifts a destructive,
credential or publish floor: the next identical call asks again. In the TUI the
same list is `/approvals`. The client contract for a chat bridge is
[Approvals over serve](guides/answer-remote-approvals.md).

---

## permissions

The saved shell rules: what an **Always** answer remembered, in the shell or from
Telegram. Reads and edits the same `permissions.json` the shell approver reads on
every call, so it needs no running shell.

```
keryx permissions list [--json]
keryx permissions remove <number|pattern>
```

| Subcommand | Flags | Description |
|---|---|---|
| `list` _(also the bare default)_ | `--json` | The rules that run without asking, then the ones the validators no longer honour (kept in the file, with the reason), numbered. `--json` prints `path` and `rules[]` with `n`, `pattern`, `honoured` and `reason`. |
| `remove <number\|pattern>` | — | Take one rule back by the number `list` prints, or by its exact text. Other rules are left exactly as they were. The command asks again from then on. |

A rule can only be removed here or in the shell, never from a chat, and nothing in
this verb adds one. A running shell stops using a removed rule on its next
approval and, when the removal came from another process, shows its tamper warning
for the changed file. In the shell and the TUI the same list is `/permissions`
(`/permissions remove <number|pattern>`), and the TUI opens it as a modal.

---

## decisions

The recommendation journal: what an agent recommended when it asked a question
with options, how it was shown, what you chose and how long you took. See
[Keep a record of what an agent recommended](guides/recommendation-journal.md).

```
keryx decisions open --question "<text>" --option <id>=<label> [--option ...] [--recommend <id> --reason "<why>"] [--stage <name>] [--flow <id>] [--action <tag>] [--channel <name>] [--json]
keryx decisions answer <id> --choice <id> [--other] [--reason "<why>"] [--json]
keryx decisions reason <id> --text "<why>" [--json]
keryx decisions report [--json | --line] [--exclude-legacy]
keryx decisions import <file.jsonl> [--dry-run] [--json]
keryx decisions rate <id> good|bad|unclear [--note "<why>"] [--json]
keryx decisions rate --blind-model --model "<label>" --model-cmd "<command>" [--since <date>] [--id <id>] [--limit <n>] [--json]
keryx decisions export [--since <date>] [--format jsonl|json] [--exclude-legacy]
```

| Subcommand | Flags | Description |
|---|---|---|
| `open` | `--question`, `--option` (repeatable), `--options-json`, `--recommend`, `--reason`, `--stage`, `--flow`, `--action`, `--channel`, `--json` | Writes the record BEFORE the question is shown and prints the mode (`ordinary` or `blind`, one in three), the order to show and whether to mark the recommendation. A question about something on the irreversible list is never blind: strong terms (release, ship, rollout, promote, publish, unpublish, deploy, delete, push, `git reset --hard`, `rm -rf`, tagging a version, publishing to npm, going to production, the Russian equivalents, plus `.metaproject/decisions.config.json`) always count; weak terms (merge, drop, remove, force and the like) count next to a risk target (main, production, a branch, a PR, a table, ...) in the same question or option, or in `--action`, or when their object is only a pronoun ("Merge it now?"). Pass `--action` for anything irreversible: any non-empty tag makes the question non-blind, and it is the reliable path. A flow found only as the single flow in progress is recorded as `inferred`. |
| `answer <id>` | `--choice`, `--other`, `--reason`, `--json` | Records the choice (it must be one of the options; `--other` marks a free-form answer) and prints the reveal and the time taken. A second answer is a changed answer and both are kept. After a deviation it says the human should be asked for a reason, once; the command does not wait, the caller asks (the TUI `ask_user` path waits for it, and an empty answer releases the wait). |
| `reason <id>` | `--text`, `--json` | Records the reason for a deviation; an empty text is recorded as absent. |
| `report` | `--json`, `--line`, `--exclude-legacy` | Deterministic, no model: match share by mode, by arm (arm A as "A free" and "A forced", the latter not randomized), by channel (on `telegram` arms A and B are one "A+B" row) and by stage; the records from before the arms in a "Legacy" block of their own, left out of every number by `--exclude-legacy`; the recommendation-quality matrix (model ratings labelled "model self-assessment"); every deviation with its reason, and how many questions looked irreversible and had blind refused because of it, per stage. Backfilled decisions are reported in a block of their own ("до (историческое, дозаполнено задним числом)": total, with a recommendation, matches and share, every deviation with its reason) and never counted in the live numbers or in the median time to answer; `--json` has a `backfilled` section. `--line` prints one line in Russian for a daily message: `Журнал решений: всего N (до: B, после: L). Совпадение с рекомендацией: видимая X% (a/b), скрытая Y% (c/d); до: Z% (e/f).` (`нет данных` when a share has nothing to count). |
| `import <file.jsonl>` | `--dry-run`, `--json` | Loads historical decisions as backfilled, `legacy: true` records, one JSON object per line (`id`, `at`, `flow`, `stage`, `question`, `options`, `recommendation`, `source`, `answer`, `reason`, and optionally `"mode":"blind"`). An ordinary record goes to arm A and a blind one to arm D, but neither was randomized. A backfilled decision keeps the time it was asked in `at`, and its time to answer is unknown. A line that is not a decision is skipped, named with its line number and why, and counted; the rest is imported. An id already in the journal is skipped and reported, so importing the same file twice changes nothing, except that a backfilled decision whose answer is missing (an interrupted write) gets just that answer. Prints `Imported: N, skipped: S, with recommendation: R, answered: A, deviations: D`, plus `, repaired: R` and `, malformed: M` when there are any; `--dry-run` counts without writing; with `--json` a failure is `{"error": "..."}`. |
| `rate <id> good\|bad\|unclear` | `--note`, `--json` | The human's rating of a closed decision's recommendation, the main measure. Appended to `.metaproject/data/decisions/quality.jsonl`. |
| `rate --blind-model` | `--model`, `--model-cmd`, `--since`, `--id`, `--limit`, `--json` | Has a model rate every closed decision that has a recommendation, in a clean context: the question and the options as the human saw them, no mark, reason, choice or history. `--model-cmd` reads the prompt on stdin and prints the answer; each call is a new process. `cleanContext` is true only when the call carried no history. Always labelled "model self-assessment": the model may have written the recommendation. A decision already rated under the same label is skipped. |
| `export` | `--since`, `--format jsonl\|json`, `--exclude-legacy` | One row per decision with structure only: arm, seed, preselected, forced, legacy, channel, order as option positions, recommended and chosen position, deviation, ratings, times. No question, option, reason or note; a hashed decision reference. |

`--flow` and `--stage` default to what the checkout says: `KERYX_FLOW`, else the
flow named by the git branch, else the only flow in progress (a guess, marked `inferred` in the record and the report). The journal is
`.metaproject/data/decisions/journal.jsonl` under the main checkout, shared by every
worktree; inside a flow the answer also adds a line to that flow's `journal.md`.
In the TUI the report is `/decisions`, `/decisions reason <why>` adds the optional
reason and `/decisions change <option>` changes the latest answer asked in this
session (a decision of another session is named and left alone). Backfilled
decisions are never "the latest": a bare `/decisions change` skips them, and the
`/decisions` report and the sidebar row show them apart (`N decisions + B before`).

---

## research

Keeps the materials behind part 1 of the research article current. The catalog is
`docs/research/role-blurring-part1/`; its snapshot files (`part1-counts.json`,
`decisions-export-2026-10-04.jsonl`) stay as they are, and the `-latest` files
next to them are refreshed by the command.

```
keryx research sync
keryx research --help
```

| Subcommand | Description |
|---|---|
| `sync` | Run from the repository root. Writes `part1-counts-latest.json` (the unchanged `part1-counts.py` over the flows committed at `HEAD`), `decisions-export-latest.jsonl` (the text-free decisions export from 2026-10-02 on, the same as `keryx decisions export`) and `sync-status.md` (the UTC time of the run, the `HEAD` hash, the counts of the snapshot next to the counts now, the journal summary and the number of rows in `contribution-log.md`, and a "verification kinds" line: the share of unclassified criteria among the flows frozen in the last 7 days, with a warning above 20%, and a "sensitivity" line: the share of `exec` and `invariant` criteria carrying a sensitivity note among the same flows, with no threshold and no warning). A file is rewritten only when its content changed, so a second run with no new data changes only the run time in `sync-status.md`. It makes no commit, no branch and no pull request. Takes no arguments. When it fails, the previous `-latest` files are left as they were and the reason is written into `sync-status.md`; the exit code is `1`. |
| `--help`, `-h` | Print `research` usage and exit. |

The daily run is a scheduler entry: when the `keryx serve` scheduler is on and the
entry is enabled, the same command runs once a day (see [schedule](#schedule)). The
date and time of the last run is the `Запуск (run, UTC)` line of `sync-status.md`;
in the TUI it is the sidebar row "Материалы части 1" (shown only in a checkout that has the
catalog; "ещё не запускалась" before the first run).

---

## update

Refresh managed "service" files (templates, manifests, skills, hooks, dashboard)
to match the current runtime. It leaves the data your modules collected under
`.metaproject/data/` alone and keeps its own records and backups there, for example
the record and backups of the stack rules and the backups of bundled skill files
in `data/gdskills/`, the backups of service files in `data/service-backups/`, and the hooks it installed in
`data/integrations/install-state/<runtime>.json`.
Also self-updates the runtime it was launched from and backfills newly added
modules. Errors with exit code `1` if `.metaproject/` does not exist.

```
keryx update [--skip-runtime] [--hooks] [--no-tasks] [--preview|--dry-run] [--accept-version|--keep-existing] [--yes]
```

| Flag | Description |
|---|---|
| `--skip-runtime` | Skip the git fetch/checkout that self-updates the vendored runtime. |
| `--hooks` | After refreshing, run every executable in `.metaproject/hooks/post-update.d`. Without it, a hint is printed instead. |
| `--no-tasks` | Do not auto-enable (backfill) the tasks/flow module on pre-tasks workspaces. |
| `--preview`, `--dry-run` | Print the lifecycle plan (create/update/skip/conflict and base digests) and write nothing. |
| `--accept-version` | Publish this version's content over lifecycle files a different version left divergent. A copy you edited is saved first. |
| `--keep-existing` | Leave divergent lifecycle files alone and record that this run did not publish them. |
| `--yes` | Skip the stale-worktree prune confirmation prompt (CI). |
| `--help`, `-h`, `help` | Print `update` usage and exit. |

`update` takes no other arguments: an unknown flag or any other word is refused
with exit code `1` before anything is written.

**Edited bundled skills.** `update` rewrites `.metaproject/skills/gdskills/`,
`shared/` included. A file there that differs from every version keryx installed
is first saved under `.metaproject/data/gdskills/skill-backups/<category>/<name>/`
(an earlier backup is never overwritten: the next one gets `.1`, `.2`, …), and a
warning names the file and the backup. A file that cannot be saved, or cannot be
read, is **not** replaced: the warning says it was not updated, and the next
`keryx update` tries again. Keep project additions in a project skill under
`.metaproject/project-skills/<module>/<name>/`, which `update` does not rewrite.
Files you added to a bundled skill's directory are left alone, except a
`SKILL.<runtime>.md` (`claude`, `codex`, `cursor`, `zed` or `opencode`): these are
keryx's own build files, and one that keryx does not ship is removed without a
backup.

What keryx wrote is recorded in `.metaproject/core/gdskills/skills-installed.json`.
A project with no record yet (the first update from an older version) cannot tell
an older keryx copy from your edit, so every differing file is saved and replaced,
and one line gives the count and the backup directory.

**Edited stack rules.** A rule you edited under `.metaproject/rules/stacks/` is
treated the same way: saved under
`.metaproject/data/gdskills/stack-rule-backups/<pack>/` and replaced, or left as
it is when it cannot be saved. Keep your version in
`.metaproject/rules/project/stacks/<pack>/`, which keryx reads instead.

**Edited service files.** The same holds for the other files `update` writes:
`index.md`, `routing.md`, `rules/README.md`, `rules/core/`, `rules/process/`,
`rules/activity/`, the copies of `AGENTS.md` and `CLAUDE.md` in `rules/`, the module
skills in `skills/<module>/`, `modules/`, `core/`, `hooks/README.md` and
`flows/README.md`. An edited one is saved at the same path under
`.metaproject/data/service-backups/` and replaced, or left as it is when it cannot be
saved. What keryx wrote is recorded in
`.metaproject/core/service-files-installed.json`; the first update without that record
saves every differing file and prints one line with the count. `keryx init` on an
existing project, `keryx rules sync`, `keryx rules distill` and
`keryx skills install --profile <profile>` do the same. `skills/catalog.md` and
`keryx-dashboard.html` are generated and are replaced without a copy. When `index.md`
or `routing.md` was edited and the keryx version changed, `update` writes the other
files, leaves these two and exits `1` until you pass `--accept-version` or
`--keep-existing`.

A different line ending or byte order mark alone is not an edit, for all of these
files. A backup keeps the file's own bytes.

`update` also moves keryx's own edits out of tracked files. A legacy
`agentEntrypoints.root` string array is rewritten to the entry form; a managed
block or keryx-managed hooks that exist only as uncommitted edits in `AGENTS.md`,
`CLAUDE.md`, `.gitignore` or `.claude/settings.json` move to `CLAUDE.local.md`,
`AGENTS.override.md`, `.git/info/exclude` and `.claude/settings.local.json`, and
each file is restored to `HEAD` (or, when it has other uncommitted edits, only
keryx's part is removed). One that is committed in `HEAD` stays shared, and the
output prints how to switch it. Each move prints one line naming the file. A
second run changes nothing. Details:
[migration](workspace-and-lifecycle.md#migration-from-the-tracked-files).

---

## sync

Reconcile the derived layers — graph, wiki, memory — with the current code. Each
artifact records the commit it was built from; `sync` diffs that commit against
`HEAD` and reports exactly what changed, or updates the artifact incrementally and
advances its provenance. This is what keeps a `git pull` or a branch switch from
leaving the agent reading a stale map.

```
keryx sync                    # report added / changed / deleted since each artifact was built
keryx sync --apply            # update the artifacts incrementally and advance provenance
keryx sync install-hooks      # run sync on git pull (post-merge) and branch switch (post-checkout)
keryx sync uninstall-hooks
```

| Subcommand / flag | Description |
|---|---|
| *(none)* | Advisory report per module. Prints `HEAD`, then per artifact either "up to date" or the change counts with the first few paths. Always exits `0` — the hooks decide what to do with the report. |
| `--apply` | Rebuild each stale artifact incrementally and record the new provenance. An artifact with no provenance yet is built as a baseline. Takes the project's maintenance lock (see [trigger](#trigger) → **Locking**): when another keryx run holds it, waits up to `KERYX_MAINTENANCE_LOCK_WAIT_MS` (default 120 s), then exits `75` naming the holder's pid. |
| `install-hooks` | Install `post-merge` and `post-checkout` git hooks that run the advisory report. Prints that nothing was installed when there is no `.git`. |
| `uninstall-hooks` | Remove them. |
| `--help`, `-h` | Print `sync` usage and exit. |

Outside a git repository the command reports that there is nothing to sync and
returns. When `--apply` updates the wiki and files were deleted, orphaned pages
are pruned; a human-owned page whose module disappeared is reported rather than
deleted.

---

## trigger

Fire one declared project trigger — the single entry point every git hook, cron
line, systemd timer and CI job calls. A trigger is declared by hand in
`.metaproject/triggers.json` (keryx never writes this file — see
[sync](#sync) and [update](#update) for the files it *does* own), each entry
naming what fires it (a repository event or a schedule) and what it does
(`reconcile`, `rebuild`, `open-flow`, or `flow-next`). Scheduled agent tasks
(`agent-task`) are the one kind keryx writes. It writes them only after you
confirm, and into a separate per-machine store, never into `triggers.json`. See
[schedule](#schedule).

### The config file

`.metaproject/triggers.json`:

```json
{
  "schemaVersion": 1,
  "triggers": [
    { "name": "reconcile-on-merge", "on": { "kind": "event", "event": "post-merge" },
      "action": { "kind": "reconcile" }, "enabled": true },
    { "name": "rebuild-on-commit", "on": { "kind": "event", "event": "post-commit" },
      "action": { "kind": "rebuild" } },
    { "name": "nightly-maintenance", "on": { "kind": "schedule", "cron": "0 2 * * *" },
      "action": { "kind": "open-flow", "template": "Nightly graph/wiki maintenance", "skipIfOpen": true } },
    { "name": "report-next-task", "on": { "kind": "event", "event": "ci" },
      "action": { "kind": "flow-next", "flow": "142-2026-08-01-nightly-maintenance" } },
    { "name": "overnight-next-task", "on": { "kind": "schedule", "cron": "0 1 * * *" },
      "action": { "kind": "flow-next", "flow": "142",
        "dispatch": { "provider": "anthropic", "model": "claude-sonnet-4-5", "permissionMode": "trust",
                      "rates": { "inputUsdPerMTok": 3, "outputUsdPerMTok": 15 },
                      "ceilingUsd": 2, "maxSeconds": 1800, "maxAttempts": 3 } } }
  ]
}
```

Each entry: `name` (unique, also the `trigger run <name>` argument — letters,
digits, `-`, `_`, `.`, max 64 chars), `on` (`{ kind: "event", event:
"post-merge" | "post-commit" | "post-checkout" | "ci" }` or `{ kind:
"schedule", cron: "<5- or 6-field cron expression>" }`), `action`, and
`enabled` (defaults to `true`). `"ci"` is declared, not hooked — nothing writes
a git hook for it; it exists so an entry can say "a CI job calls `keryx
trigger run` for this itself" and show up in `list`/`status`.

Action kinds:

- `{ "kind": "reconcile" }` — one pass of `keryx sync --apply`.
- `{ "kind": "rebuild" }` — one pass of `keryx gdgraph build`.
- `{ "kind": "open-flow", "template": "<flow title>", "skipIfOpen"?: true }` —
  `keryx flow init --title "<template>"`. With `skipIfOpen`, a fire is a no-op
  when another flow's title is exactly `template` and that flow's status is
  neither `done` nor `closed` (an `initializing`, not-yet-`start`ed flow still
  counts as open).
- `{ "kind": "flow-next", "flow": "<flow id>" }` — **report-only**: records
  `keryx flow next <flow>`'s decision into the run record. For a closed flow
  the record says that it is closed and names `keryx flow reopen`. `list`/`status` show
  it as `flow-next(<flow>, report-only)`.
- `{ "kind": "flow-next", "flow": "<flow id>", "dispatch": { … } }` —
  **dispatches** a keryx agent to work the flow's next task, unattended. See
  **Dispatching `flow-next`** below.
- `{ "kind": "agent-task", … }`: a free-form scheduled agent task that leaves
  a report. It is created only with `keryx schedule add` or `/schedule` and lives in
  `.metaproject/data/trigger/schedules.json`. An `agent-task` written into
  `triggers.json` is refused on load. See [schedule](#schedule).

An entry that fails validation is refused on load with the reason, and its
neighbours still load; a later entry re-using an already-used `name` is
refused the same way. `keryx trigger list` prints every rejected entry
alongside the valid ones.

### Subcommands

```
keryx trigger run <name>        # perform exactly one pass of <name>'s action
keryx trigger install           # write a git hook block for every event-fired entry
keryx trigger uninstall         # remove those hook blocks
keryx trigger list              # list declared entries: enabled state, fire, action, hook status
keryx trigger status [<name>]   # show the last recorded outcome for one or every entry
keryx trigger schedule <name>   # print the cron line / systemd timer unit (real OnCalendar=) for a schedule entry
```

| Subcommand | Description |
|---|---|
| `run <name>` | Resolve `<name>` against `.metaproject/triggers.json` and perform exactly one pass of its action. |
| `install` | Write a managed hook block (`# keryx:trigger-<name>:begin/end`) into `post-merge`/`post-commit`/`post-checkout` for every declared, event-fired entry — `enabled` or not, so re-enabling one later takes effect on its next fire without reinstalling. No `.git` directory: prints and does nothing. |
| `uninstall` | Remove those blocks. Every other managed block in the same hook file is untouched. |
| `list` | List every declared entry — name, enabled state, what fires it, what it does, and whether its hook is installed — plus every rejected entry and why it was refused. |
| `status [<name>]` | Print the last recorded outcome for one entry, or every entry, read from the run record (below). |
| `schedule <name>` | Print the cron line and the systemd service/timer pair for a schedule-fired entry, with a real `OnCalendar=` translated from the cron and a project-unique unit name. Installs nothing. `keryx schedule add` installs a timer for you. |
| `--help`, `-h` | Print `trigger` usage and exit. |

**Exit codes.** Non-zero only when the action itself failed (for a dispatch:
the task did not end `done`), the name is unknown, or the matching entry is
malformed. Every other outcome exits `0`: nothing declared, a disabled entry,
a lock refusal, a budget refusal and a dispatch refusal are all "nothing done
this pass", not an error — which is also how each is classified in the run
record.

### Dispatching `flow-next`

A `dispatch` block turns `flow-next` from a report into real work: one fire
starts one keryx agent on the flow's next ready task, with no terminal and
nobody present, and records what happened.

| Field | Required | Meaning |
|---|---|---|
| `provider`, `model` | yes | The model the agent runs on. **A `flow-next` dispatch only** (a schedule is not restricted, see the `schedule` section): only providers known to report token usage on every response are accepted: `anthropic`, `openai`, `gemini`, and an OpenAI-compatible provider whose registry entry sets `streamUsage` (today: `grok` and `deepseek`). Anything else is refused (`provider-usage-unknown`). A provider with no usable credential is refused before anything is written. |
| `permissionMode` | no (`ask`) | `ask` — every non-read call is denied (read-only by construction; unattended, nobody answers a prompt). `trust` — `shell_exec`/`apply_patch` run, except [what `trust` asks about](guides/permission-modes.md#which-commands-trust-asks-about), which is denied, **inside the hardened sandbox, which is then mandatory**. `auto` is **rejected at load for a `flow-next` dispatch**; a schedule (`agent-task`) may use it (see `keryx schedule`). |
| `rates` | yes | `{ inputUsdPerMTok, outputUsdPerMTok }` — USD per million tokens, both **greater than zero**. Without rates, or with a zero rate, a run is free to the ceiling; the entry is rejected at load. |
| `ceilingUsd` | yes | This trigger's own spend ceiling, on top of the project-wide one. Rejected at load when absent. |
| `maxSeconds` | no (1800) | Wall-clock limit for one agent run. |
| `maxAttempts` | no (3) | A task whose attempt count has reached this is not dispatched again. |
| `baseUrl` | no | Provider base URL override — **loopback only** (`localhost`, `127.0.0.0/8`, `[::1]`). `triggers.json` is a committed file and the run sends the operator's saved key for `provider` to this URL, so a non-loopback URL is rejected at load. |
| `network` | no (`false`) | Network for the agent's **shell commands**. `true` gives them the host's **full** network: the internet, every service on the host's loopback (a local model server, a database, …) and the host's abstract unix sockets — nothing is filtered, and `keryx trigger list` says so for the entry. The **model call** is made by the dispatcher itself, outside the sandbox, so talking to the provider — including a local Ollama on `127.0.0.1` — never needs this. Leave it off unless the task's own commands truly need the network (a loopback-only mode via `slirp4netns --disable-host-loopback` is possible but not built in this version). |

**One fire, in order** — every refusal happens before any model call:

1. A per-flow dispatch lock: a second dispatch on the same flow refuses
   (`dispatch-refused`, `dispatch-locked`); different flows do not wait on
   each other.
2. The flow must be `in-progress` with frozen acceptance criteria, `flow next`
   must be `ready`, the ready task must have no open attempt, and its attempt
   count must be under `maxAttempts`. Otherwise `dispatch-refused` with the
   cause (`flow-not-in-progress`, `flow-not-frozen`, `nothing-ready`,
   `blocked`, `open-attempt`, `attempt-cap`), exit `0`. A `closed` flow is
   refused as `flow-not-in-progress`. In a [`task-prs`](#task-lanes-delivery-task-prs)
   flow every ready code task (`implement`, `test`, `docs`) is refused too
   (`task-has-lane` with a lane, `task-needs-lane` without one): it lands through
   a pull request into the flow branch, which a run can neither open nor merge.
   Another task of such a flow is refused (`files-held`) when
   [`flow next --ready`](#ready-tasks-what-can-start-now) holds it back, since
   it may touch the files of work in flight. Only the task `flow next` names is
   looked at: a refused code task at the front keeps later tasks, also those that
   land no code, from being dispatched. The same checks run once more under the
   flow's lock just before the model starts. If the flow or the task changed
   meanwhile, the run is refused with the same causes, and its worktree and the
   branch it created are removed.
3. Containment: `trust` refuses (`sandbox-unavailable`, exit `0`, reason
   recorded) unless the hardened sandbox below can be built — no launcher, a
   launcher that cannot create namespaces (Linux) or apply a profile (macOS, e.g.
   keryx itself already inside a sandbox), a host that is neither Linux nor macOS,
   `KERYX_DANGEROUSLY_DISABLE_SANDBOX=1` or `KERYX_SANDBOX_SHELL=off` all refuse.
   `ask` may run without one: every command and patch is an approval request,
   every approval request is denied, and its shell runner refuses every command
   as well.
4. The spend reservation: under a project-wide spend lock, the remaining
   allowance (the smaller of the trigger's and the project's) is written to the
   ledger as a `reserved` record **before the first model call**. At or over
   either ceiling, or with nothing left to reserve → `budget-refused`, exit `0`.
   Two triggers firing together cannot both get the full allowance.
5. A throwaway git worktree on branch `trigger/<flow>-<task>` (reused when it
   exists). Never your checkout; the branch is never pushed. A worktree a
   killed run left registered to that branch is recovered first — removed when
   it is under the dispatcher's own worktree directory, pruned when its
   directory is gone; a branch checked out anywhere else refuses
   (`worktree-conflict`) and is never touched.
6. `flow task attempt <flow> <task> --outcome started` with the run id —
   before the model is called, and only if the task is still free. When someone
   opened an attempt (`open-attempt`), recorded a lane (`task-has-lane`) or
   closed the task (`nothing-ready`) while the run was being prepared, the run is
   refused as in step 2 and the flow is not written to.
7. One agent turn in the worktree (see **Unattended posture**), stopped by
   `maxSeconds`, when its priced cost reaches the reservation, or when a
   response arrives without token usage (that run is charged its whole
   reservation).
8. Whatever changed is committed on the trigger branch; then `keryx health run`
   and `keryx health gate` run in the worktree **inside the same sandbox** —
   they execute code the agent wrote.
9. Exactly one closing fact: `flow task done --disposition completed` with a
   `runLink` **only** when the turn ended normally, the branch has a new commit
   and the health gate passed; otherwise `flow task attempt --outcome
   failed|blocked` with the reason (`blocked` when the run was stopped by
   denials or by `ask_user`). The worktree is removed; the branch stays for you
   to review and merge. The one exception is a flow the operator closed while
   the run was working on it: a closed flow accepts neither fact, so nothing is
   written to the flow, the outcome is `flow-closed`, and the attempt stays
   open. The record says whether the work passed its checks (exit `0`) or not
   (exit `1`), and names the branch when there is a commit on it. After
   `keryx flow reopen`, end that attempt yourself (`flow task done`, or `flow
   task attempt --outcome failed|blocked`); until then the next dispatch of the
   task is refused with `open-attempt`.

**The unattended sandbox (Linux, bubblewrap; macOS, Seatbelt — see below).** Every `shell_exec` of a
dispatched run, and its health gate, run inside a profile built from allow
lists: `/` read-only; your home directory and **all of `/run`** (and
`/var/run` where it is not a symlink to it) hidden behind an empty tmpfs.
`/run` is where the host's services listen — the system D-Bus, systemd-resolved,
tailscaled, libvirt, snapd, Docker, ssh-agent and gpg-agent under
`/run/user/<uid>` — and turning the network off does **not** isolate unix
path sockets, so the whole directory is hidden rather than known sockets masked
by name. Nothing under `/run` is bound back; with `network: true` only the
resolver file `/etc/resolv.conf` points to is bound back, read-only; bound back read-only only the toolchain roots found on `PATH` under
your home (`~/.bun`, an nvm node version — detected, not hard-coded), the
repository's git directory, the keryx package and `node_modules`; the worktree
and a scratch `HOME` read-write; a private `/tmp`; the Docker socket masked;
network off unless `dispatch.network: true` (abstract-namespace unix sockets
are per network namespace, so they are isolated with it). The environment is an allowlist —
`PATH`, locale, `TERM`, `TZ`, colour flags — with `HOME`, the XDG directories
and `TMPDIR` pointed at the scratch home: no exported token, no
`SSH_AUTH_SOCK`. The known-secret deny list (`~/.ssh`, `~/.config/gh`, …) is
still applied inside anything bound back. macOS `sandbox-exec` is not
implemented for this profile, so `trust` refuses on macOS.

**The unattended sandbox on macOS (Seatbelt).** On macOS the same allow-list
shape is a `sandbox-exec` profile (`src/harness/process/sandbox/unattended-seatbelt.ts`).
Writes are denied everywhere except the worktree and the scratch `HOME`, and the
git control paths inside them stay read-only, as on Linux. Your home directory,
keryx's own config directory, the shared scratch parent (other runs), `/private/tmp`,
`/private/var/tmp` and `/private/var/folders` (every user's temp and cache dirs)
are hidden wholesale. Only the toolchain roots on `PATH`, the keryx package, the
repository's read-only roots, the worktree and the scratch home are let back in,
and the known-secret paths are denied again inside them. Network `off` denies every
socket, AF_UNIX included. `full` allows TCP/UDP but no host UNIX socket except the
system DNS resolver, so ssh-agent and Docker stay unreachable. The keychain
(`securityd`), the pasteboard and LaunchServices are denied, and so are `open`,
`osascript`, `launchctl`, `security`, `crontab`, `at` and `pbcopy`/`pbpaste`. No
signal reaches a process outside the run's own tree. The environment is the same
allowlist; `TMPDIR` is `$HOME/tmp` inside the scratch home. Differences from Linux:
there is no private `/tmp`, so a command that writes to `/tmp` by name, or a bare
`mktemp` (macOS `mktemp` ignores `TMPDIR`), is refused: use `mktemp "$TMPDIR/x.XXXXXX"`.
There is no PID namespace, so `ps` cannot be run. `network: allowlist` refuses
(there is no private network namespace for the in-sandbox forwarder). If
`sandbox-exec` cannot apply a profile (for example keryx itself runs inside
another sandbox), the plan refuses and `trust` refuses the run.

**Unattended posture — fail closed.** The agent runs with `unattended: true`.
Its permission mode is the entry's — never the project's stored default
(`/mode`), never the saved shell allowlist. Every call that would ask — a
write or command under `ask`, a destructive one under `trust`, anything
touching credentials or the SAC confirm flow, anything after untrusted
content, `ask_user` — is **denied and written to the run record** with the
tool and the reason; nothing is ever approved on your behalf. On top of the
mode, a text floor denies: `git push` (any form), `git merge`, `git tag`, `git
update-ref`, `git branch -f|-D|-m|…`, `gh pr merge`, `gh release`, `gh api`
with a mutating method or a body, `npm publish`, `bun publish`; `keryx flow
freeze`, `flow start`, `flow ac update|reseal|confirm`, `flow base set`,
`flow branch set`, `flow delivery set`, `flow init --delivery` (anything but
`single-pr`), `flow implemented`, `flow confirm`, `flow complete`, `flow recover`, `flow
close|reopen`, `flow renumber`, `flow block|unblock`, `flow task
add|plan|depends|done|attempt|skip|lane`, `keryx trigger run` (no nested dispatch); and
any write — by `apply_patch` or by a command that names them — to
`flow.json`, `acceptance-criteria.md`, `.metaproject/triggers.json` or
`.metaproject/data/trigger/**`. A command is matched both as written and as the
shell reads it, so quoting or escaping a word changes nothing. **The floor is defence in depth, not the
boundary**: it is text matching, a shell can spell a command in ways it does
not see (quoting, `$(…)`, aliases, `bun -e`/`python3 -c`), and it is
deliberately over-broad (a commit message containing "tag" is refused). The
boundary is the sandbox — with the network off and credentials hidden, a push
or an API call that slips past the text has nothing to authenticate with and
nowhere to go. The tool roster is `get_cwd`, `list_dir`, `read_file` (confined
to the worktree), `shell_exec`, `apply_patch` — no `web_fetch`, `web_search`,
`search_tool`/`use_tool`, `spawn_subagent` or `ask_user`.

**Cost.** Every dispatched run records `cost: { recorded: true, usd, tokens:
{ input, output } }` — tokens as the provider reported them, USD from the
entry's `rates` — including a run that failed, timed out, was stopped, or hit
an error while writing its closing fact. That record also closes the run's
`reserved` record. Both ceilings sum recorded costs **plus every reservation
no record has closed yet**, so a run in flight — or one whose process was
killed — keeps its whole reservation counted. `keryx trigger status` lists
open reservations; once you know the killed run is gone, close its
reservation with what it really spent (from your provider's console):

```
keryx trigger resolve <runId> --spent <usd>
```

There is no default for `--spent`: guessing would be the fail-open this
exists to prevent.

### The run record

Every `run` that resolves to a real, declared entry (`disabled` or `ready`)
appends one line to `.metaproject/data/trigger/runs.jsonl` — when it fired,
what fired it (`on`, verbatim), what it did (`action`, verbatim), the outcome
(`ok`, `no-op`, `lock-refused`, `budget-refused`, `dispatch-refused`,
`failed`, `blocked` when the agent reported that it could not do the task, `flow-closed` for a dispatched run whose flow was closed meanwhile, or for a gated schedule `skipped-no-work`, `gate-unreachable` or `gate-failed`), a human-readable detail, and its cost — `{ recorded: false, reason }`
for every action that calls no model, `{ recorded: true, usd, tokens }` for a
dispatched `flow-next`. A dispatch also records `dispatch: { runId, flow,
task, attempt, branch, closing, refusal?, denials? }`. A scheduled `agent-task`
run records `agentTask: { runId, reportPath?, grantedCalls, denials?,
refusal?, permissionMode, network }`. Lines written before
`tokens`/`dispatch` existed still read. A run that never reaches a concrete entry (no config,
unknown name, malformed entry) is not recorded — that stays a stderr line and
an exit code. `status` reads this file; it never resolves or re-runs anything.
Taken from a real run:

```
$ keryx trigger status
keryx trigger status (reading /path/to/project/.metaproject/data/trigger/runs.jsonl):
  - nightly-reconcile  [enabled]  schedule:"0 2 * * *"  -> reconcile
      last: 2026-09-22T19:33:15.623Z — ok — action "reconcile" completed. [cost: not recorded (this action does not call a model — reconcile/rebuild are deterministic, no spend to record)]
```

**Locking.** One project maintenance lock —
`.metaproject/data/.locks/maintenance.lock`; the `.locks` directory carries its
own `.gitignore` (`*`), so a `git add -A` that runs while a build holds the
lock (the post-commit hook's own rebuild is such a moment) never commits it,
and it stays writable inside the unattended sandbox — is shared by `keryx sync --apply`,
`keryx gdgraph build`, and the triggered `reconcile`, `rebuild` and
`open-flow`. A triggered run that finds it held refuses at once
(`lock-refused`, exit `0`, the holder's pid named) — one run stays exactly one
pass. An interactive `sync --apply` or `gdgraph build` waits instead, up to
`KERYX_MAINTENANCE_LOCK_WAIT_MS` (default 120 s), then exits `75` naming the
holder's pid — "not run", not "build failed"; with
`KERYX_GDGRAPH_HOOK_REBUILD=wait` the `post-commit` hook reports exit `75` as a
skipped rebuild. The lock is re-entrant within one process's
call chain, so `sync --apply` building the graph, or a triggered `reconcile`
running `sync --apply`, never waits on itself. A dispatching `flow-next` does
**not** hold it while the agent runs — the agent's own `keryx gdgraph build`
must be able to take it — and uses its own per-flow dispatch lock instead.
(Flow 286 described its trigger lock as the one the interactive commands take;
until this change they took none.)

**Installing hooks.** `install`'s blocks live beside the ones `keryx sync
install-hooks` (its `keryx-sync` block) and `keryx update` (its
`gdgraph-post-commit`, `gdwiki-post-commit`, etc. blocks) already write into
the same `post-merge`/`post-commit`/`post-checkout` files — each installer
owns only its own delimited block, so all of them, plus any hand-authored
content already in the file, coexist regardless of install order.

**Scheduling.** `schedule <name>` runs no daemon and installs nothing itself —
it prints a ready-to-use cron line and an alternative systemd service+timer
pair for you to install with your own scheduler. The timer carries a real
`OnCalendar=`: each cron field is expanded to an explicit list, which systemd
always accepts, and a test checks it with `systemd-analyze calendar`. A cron
with no systemd equivalent (day-of-month AND day-of-week both restricted) keeps a
commented placeholder and says why. Unit names are `keryx-<projecthash>-<name>`,
so two projects never share one. To have keryx install the timer for you, after a
confirmation, use [schedule](#schedule). Both bake in the absolute
path to the interpreter (`node`/`bun`) and script actually running `keryx
trigger schedule`, plus an explicit `PATH` (that interpreter's own directory,
then `/usr/local/bin:/usr/bin:/bin`, for whatever the action shells out to,
e.g. `git`) — never bare `keryx`, because cron and a systemd unit resolve
commands with a minimal or absent `PATH` that a version-manager install (nvm,
bun) is frequently not on. Output is appended to
`.metaproject/data/trigger/<name>.schedule.log`. **Assumption, stated rather
than hidden:** the printed paths stay valid only while the resolved
interpreter and script stay where they were at the moment you ran `schedule`
— an nvm prune, or a `node`/`bun` version switch, afterward needs a
regenerate-and-reinstall of the line.

### Honest limits

- **A dispatched task is "done" by the dispatcher's checks, not by review.**
  `task done` means: the turn ended normally, the trigger branch got a commit,
  and `keryx health gate` passed in the worktree. Nobody has read the diff; the
  branch waits for you. A fresh worktree has no dependencies of its own — the
  project's `node_modules`, when present, is linked in for the gate.
- **The unattended text floor is defence in depth.** It is over-broad by
  design and still incomplete by construction (a shell can spell a command
  many ways). The boundary is the hardened sandbox, which `trust` requires —
  bubblewrap on Linux, Seatbelt (`sandbox-exec`) on macOS.
- **Review the trigger branch before you install or build it.** The agent can
  commit anything a task could — including a `package.json` script or a build
  step that runs when you later install or build that branch on your machine.
- **The sandbox hides your home, not the host.** `/` stays readable (read-only)
  outside the hidden directories, so a secret kept outside `$HOME` and outside
  the known deny list — `/etc/some-token`, another user's readable file — is
  visible to the agent's commands, and through them to the model provider.
- **Cost is priced from your rates.** keryx has no price table; if `rates` are
  wrong, both ceilings are wrong by the same factor. Token counts are summed
  from every usage event the provider emits.

---

## intake

Take work in from GitHub as cards in Telegram. `keryx serve` polls the repositories you
list for tickets assigned to you, review requests, failed CI on your own pull requests,
comments on your pull requests, and movement on the flow board, and sends each new event as
a card with buttons. This command is your view of that: what is waiting, the cards, and the
pause switch. Nothing it does writes to GitHub. The full picture is in the
[work intake guide](guides/work-intake.md).

```
keryx intake status [--json]
keryx intake list [--json]
keryx intake pause
keryx intake resume
keryx intake poll [--json]
keryx intake report [--json]
```

| Subcommand | What it does |
|---|---|
| `status` | Whether intake is on or paused, how many cards wait, are queued, deferred or decided, the repositories, the GitHub account the project path selects, the time of the last poll and its outcome. |
| `list` | The cards, newest first: id, state, kind, repository, title and the choice made. |
| `pause` | Stops the automatic poll. Cards already queued still go out, and buttons already in Telegram still work. |
| `resume` | Starts the automatic poll again. |
| `poll` | One poll now, even while paused. New cards are queued and go out with the next serve tick. Exits with code 1 when the poll failed. |
| `report` | What the cards were worth: cards per kind, decisions, median time to answer, how often you chose what the assessor suggested, and the card, flow and pull request chain. |

`--json` prints the same data as JSON for `status`, `list`, `poll` and `report`.

Intake is off for a project until `.metaproject/data/intake/config.json` exists, says
`"enabled": true` and lists `repos`; `keryx serve` skips every other project and `poll` refuses with
a one-line how to enable it. `status` shows the same line. The settings, the Telegram buttons, the
`/intake` modal in `keryx shell` and the limits are described in the guide.

---

## schedule

Scheduled agent tasks, run in the background. You describe a task and a cadence,
for example "check open PRs on my repo every 4 hours and summarise what needs my
attention". keryx shows you a **confirmation card**. Only after you confirm does it
store the schedule and install an OS timer that runs the task unattended. Each run
leaves a **report** you read later in `keryx shell` or with `keryx schedule show`.

keryx still runs no daemon of its own. The OS scheduler calls `keryx trigger run
<name>` from the project root (a digest is the exception: `keryx serve` runs it, see below):

| Backend | Where | Catch-up after the machine was off/asleep |
|---|---|---|
| systemd `--user` (Linux) | `~/.config/systemd/user/keryx-<projecthash>-<name>.{service,timer}`, `OnCalendar=` translated from the cron, `Persistent=true` | one catch-up run at the next boot/wake |
| launchd (macOS) | `~/Library/LaunchAgents/ai.keryx.<projecthash>.<name>.plist`, `StartCalendarInterval` | one catch-up run on wake |
| cron (elsewhere) | a marked block in your crontab (`# >>> keryx-managed <projecthash> <name> >>>`) | none |

```
keryx schedule add --name <name> --every "<cadence>" (--prompt "<task>" | --prompt-file <file>) \
    --provider <p> --model <m> [--effort <level>] [--fallback-model <m> [--fallback-provider <p>]] \
    [--allow push-branches,post-comments] [--rates <in>,<out>] [--ceiling <usd>] [--max-seconds 1800] \
    [--sandbox] [--mode ask|trust|auto] [--network off|full|allowlist] \
    [--domain example.com]... [--port <n>]... [--tool <id>]... [--repo owner/name]... [--backend systemd|launchd|cron] \
    [--gate <program> [--gate-arg <arg>]... [--gate-timeout <seconds>] [--gate-fallback-minutes N] [--gate-fail-on <regex>]...] \
    [--gate-script <file> [--gate-interpreter sh|bash|python3|node]] [--gate-only-new] [--yes]
keryx schedule add --digest --name <name> --every "<cadence>" \
    --provider <p> --model <m> [--rates <in>,<out>] [--ceiling <usd>] \
    [--repo owner/name]... [--topic <name>] [--memory-mb 512] [--max-seconds 600] [--yes]
keryx schedule add --review-pr <pull request URL> --name <name> --every "<cadence>" \
    --provider <p> --model <m> [--rates <in>,<out>] [--ceiling <usd>] \
    [--budget-minutes N] [--budget-tokens N] [--stall-minutes 10] [--max-seconds N] [--yes]
keryx schedule add --work prs,issues,reviews --name <name> --every "<cadence>" \
    --provider <p> --model <m> [--allow push-fixes,publish-reviews] [--repo owner/name] \
    [--issue-label <label>] [--max-items 3] [--mode trust|auto] [--prompt "<notes>"] [--max-seconds 1800] [--yes]
keryx schedule edit <name> [any flag of "add" except --name] [--session|--sandbox] \
    [--no-allow] [--no-issue-label] [--no-gate] [--no-tools] [--no-effort] [--no-fallback] [--no-rates] [--no-ceiling] [--yes]
keryx schedule list
keryx schedule show <name>
keryx schedule pause <name>
keryx schedule resume <name>
keryx schedule run <name>
keryx schedule remove <name> [--yes]
keryx schedule proposals [--all] [--json]
keryx schedule publish <id>
keryx schedule discard <id>
```

| Subcommand | Description |
|---|---|
| `add` | Draft the schedule, print the confirmation card, then store it and install its timer **only after you confirm**: `y` at the prompt, or `--yes`. It needs a terminal on both stdin and stdout; without one it refuses (exit 1), `--yes` included, so a pipe, an agent's shell or an unattended run cannot confirm it. Declining writes nothing and installs nothing. |
| `edit <name>` | Change a stored schedule. Give only the flags to change; the card shows what changes and asks like `add` does, with the same terminal rule. See [Changing a schedule](#changing-a-schedule). |
| `list` | Every schedule: cadence, enabled or paused, timer installed or not, next run, last outcome with its cost, `FAILING since …` while its runs fail, and the last report's path. |
| `show <name>` | The same row plus the prompt, the runner and budget, the grants, the last five runs, and the latest report. |
| `pause <name>` | Disable the timer and mark the entry disabled. A fire while paused records `no-op`. |
| `resume <name>` | Re-enable both. No new confirmation is asked, so resume first checks that the entry still carries this machine's signature and that every granted binary still matches its pin, and refuses with the reason otherwise. It reinstalls the keryx recorded when you confirmed the card, never the one running `resume`. |
| `run <name>` | One pass now (`keryx trigger run --schedule <name>`: local schedules only). |
| `remove <name>` | After a confirmation, uninstall the timer and delete the entry. keryx deletes only files that carry its `# keryx-managed <projecthash> <name>` header. Anything else found at those paths is left untouched and named. |
| `proposals` | The results of `--work` schedules that wait for your decision; `--all` adds the decided ones, `--json` prints the stored records. |
| `publish <id>` | Show everything one result would send (for a fix: the target branch, the commit message, the commands the agent ran and the diff), ask, and send it. It needs a terminal and has no `--yes`. |
| `discard <id>` | Drop one result and its local branch. Nothing is sent. |

**The task text.** `--prompt` and `--prompt-file` store the text exactly as written, line breaks and
quotes included, up to 20,000 characters. The file is read once and is not needed afterwards. In
`/schedule`, everything after the bare `--` is the task; one pair of quotes around all of it is
dropped.

**Reasoning effort.** `--effort` sets how much the model reasons in each run: `off`, `minimal`, `low`,
`medium`, `high`, `xhigh` or `max`. keryx accepts only the levels it knows this model takes. Without the
flag the model uses its own default. A digest and a review take no effort;
a `--work` schedule uses it for fixes, not for reviews.

<a id="changing-a-schedule"></a>
**Changing a schedule (`edit`).** The card lists each setting that changes, before (`-`) and after
(`+`), and names the ones that stay. Your yes signs the new version and replaces the old one.

- The run history and reports stay, and a paused schedule stays paused. A schedule cannot be renamed,
  and a task, a digest, a review and a `--work` schedule do not turn into each other.
- `--tool`, `--repo`, `--domain` and `--port` replace the whole stored list. `--no-gate`, `--no-tools`,
  `--no-effort`, `--no-fallback`, `--no-rates` and `--no-ceiling` take a setting away.
- Another `--provider` or `--model` drops the stored rates and effort, because they belong to the old
  model. A fallback model that is now the schedule's own model goes too; any other one stays.
- `--session` moves an ordinary task to a project session and `--sandbox` moves it to the sandbox. What
  the task was allowed in the old place does not go with it.
- `--allow` replaces the whole list of what it may send without asking, and
  `--no-allow` empties it. The card shows that list before and after. On a `--work` schedule a permission leaves together with
  its source: `--work issues` also drops `push-fixes` and `publish-reviews`.
- A one-time schedule keeps its time. Once that time has passed, an edit must give a new one (`--every`);
  its timer is then installed again. A time that passes while the card waits for your answer changes
  nothing.
- `--gate-timeout`, `--gate-only-new` and the other gate options keep the stored gate program or script.
- A granted program or gate file that was replaced on disk is pinned again as it is now, and the card
  says so. If that is all you want, run `edit <name>` with no flags.
- The timer is rewritten only when the cadence changes, or when the keryx it starts is no longer there.
  If that fails, the previous version is put back. After a cadence change systemd may start one run
  right away, to catch up on a time that has already passed.
- An entry that lost its signature cannot be edited: remove it and create it again. A schedule that
  changed after the card was shown is not overwritten.

The same edit is in `keryx shell` as `/schedule edit <name> [flags] [-- <new task>]`, in Keryx Desktop
as **Edit** in the Schedules tab, and for the agent as `schedule_edit`.

Desktop's Schedules screen uses an internal JSON command, `desktop`. It reads one
versioned request from stdin and returns its result as JSON. It draws the same confirmation card,
stores nothing before the operator accepts it, and is refused inside an agent's shell. A test run
from that screen saves the schedule paused and starts one pass with
`keryx trigger run --schedule --even-if-paused <name>`; the timer stays off until you resume it.

**Digest (`add --digest`).** A digest is a schedule that reads GitHub and the flow board and
sends you what changed, what is stuck, what needs your decision and every "PR merged, flow
closed, effect not checked" chain, in Telegram. See the guide
[Get a GitHub and board digest on a schedule](guides/scheduled-digest.md). In short:

- **Who runs it.** `keryx serve`. A digest has **no OS timer** (`install: none`), so `pause`,
  `resume` and `remove` touch no timer, and serve must be running. A missed time runs once when
  serve comes back, and a time is claimed before the run starts, so it is never run twice.
- **Configuration.** `--every` is the schedule; `--repo` (repeatable, default: this
  project's GitHub repository, from its git remotes; refused when there is none) is the only set of repositories it may read; `--topic` (default
  `Digest`) is the service topic used when the project has no live remote session, otherwise the
  digest goes into that session's topic. `--prompt` is not needed. A digest defaults its tools to
  `gh.pr.list`, `gh.issue.list`, `gh.pr.review-requested` and `gh.run.failed`.
- **Read-only.** Every `gh` tool is on a read-only allow-list (`pr list|view|checks`,
  `issue list|view`, `run list`) with a fixed argv and no writing word, and the digest never calls
  `gh auth switch` or `gh auth login`. `gh` runs as the account the project path selects
  (`~/work/**` the work account, everything else the personal one).
- **Limits.** `--ceiling` (dollars, for the optional model summary), `--max-seconds` (timeout)
  and `--memory-mb` (memory growth during the run, default 512). A run over a limit is stopped
  and reported.
- **Baseline.** The first run only records a snapshot and is marked `baseline`; a later run with
  no changes has no items.
- **Seeing it.** `list` and `show` print the digest, its next run, the last run's status and
  the last delivery; `/schedules` in `keryx shell` shows the same, with `p` to pause or resume.

**Autonomous review (`add --review-pr`).** A schedule that reviews one pull request with nobody at
the keyboard. Each fire runs [`keryx review run --autonomous`](#review-run) through the OS timer, so
it needs no `--prompt` and is covered by the same confirmation card; the pull request, the profile
and the budgets are part of what you confirm. `--budget-minutes` and `--budget-tokens` stop a run at
a safe point and `--stall-minutes` (default 10) stops one that makes no progress; they belong to a
review and are refused without `--review-pr`. `--digest` and `--review-pr` cannot be combined. A fire
on a head that was already reviewed to the end reuses the finished review; a fire that finds the
previous run alive refuses. The run's `report.md` is copied to
`.metaproject/data/trigger/reports/<name>/<runId>.md`. See
[Review a pull request with nobody at the keyboard](guides/autonomous-review.md).

**Work on code (`add --work`).** A schedule that repairs your pull requests, fixes issues and prepares
reviews in one repository: this project's own, or the one `--repo` names, which must be the repository
this checkout is a clone of. It uses the GitHub
account selected for the project, else the one `gh` has active; the card names it. Each fire asks
GitHub what is new with no model call. When nothing is new
the run is `skipped-no-work`; otherwise it works on at most `--max-items` items (default 3, at most 10).

| Source | What it finds |
|---|---|
| `prs` | Your own open pull requests with a merge conflict, failed CI, or an open review comment from someone who can push to the repository; keryx asks GitHub for each commenter's permission. Pull requests from forks are left alone. |
| `issues` | Open issues assigned to you that no open pull request closes. `--issue-label` narrows them. |
| `reviews` | Open pull requests that ask for your review. |

- **A fix** is made in a separate checkout, inside the sandbox with no network. The agent does not
  commit: keryx commits what it left, under your GitHub name, on a local branch `keryx/<schedule>/<id>`.
  A change to `.git*`, `.github`, `.metaproject` or an `.env` file is refused. Dependencies are not
  installed; the project's own `node_modules` is linked.
- **A review** is the [autonomous review](#review-run), kept as a draft.
- **Nothing is sent by default.** Each result waits in `keryx schedule proposals`. `publish` pushes a
  fix to the pull request's own branch, or, for an issue, to a new branch with a draft pull request, or
  posts the review as a comment. It refuses when the branch on GitHub changed meanwhile, when `gh` is
  signed in to another account, or when the stored result was edited.
- **`--allow` is per schedule**, is shown on the confirmation card and is signed with it. `push-fixes`
  lets this schedule push to the branch of your own pull request; `publish-reviews` lets it publish a
  finished review as a comment in your name. A new pull request for an issue always waits for you. No
  permission merges or pushes to the default branch.
- **Limits on its own pushes.** When CI still fails on a commit the schedule pushed itself, the next fix
  waits for you. So does everything after three pushes to one pull request in 24 hours.
- **The same work is not repeated.** One state of a pull request or issue is tried at most twice, and a
  result you discarded is not offered again until something changes.

The mode is `trust` by default (`ask` would deny every edit). `--max-seconds` counts per item. In Keryx
Desktop the same results are under `/schedules proposals`; `/schedules publish <id>` shows the change first there too.

**Gate (`add --gate`).** A gate is a command keryx runs before each model turn to find out
whether there is work, so a schedule that fires often costs nothing when nothing changed.
`--gate` names the program (on `PATH`, or an absolute path) and each `--gate-arg` one argument,
passed verbatim, in order — there is no shell. Write `--gate-arg=<arg>` for an argument that
starts with `-`. A gate belongs to a free-form task, not to `--digest` or `--review-pr`.

- **A script instead of a program.** `--gate-script <file>` takes the text of a short script (at
  most 150 lines) and stores it inside the signed schedule. The card and `keryx schedule show`
  print it in full, and the file is not needed afterwards. `--gate-interpreter` is `sh` (default),
  `bash`, `python3` or `node`; the interpreter is pinned. A script that names this project's path is
  refused. An agent can write such a script and propose it with `schedule_create` (`gate.script`);
  you read it on the card before it can run. See
  [Start the model only when something happened](guides/automate-work.md#start-the-model-only-when-something-happened).
- **Only new items.** With `--gate-only-new`, a line starts a turn once, not on every fire while
  the gate keeps printing it. A line the gate stops printing is forgotten, so a condition that
  clears and comes back counts as new. A line whose turn failed is offered again, at most three
  times. `schedule_create` turns this on by default. keryx keeps only hashes of the lines, in the
  schedule's state file; if that file cannot be read or written, nothing starts (`gate-failed`).
- **What its output means.** No output (or only `handled:` lines) records `skipped-no-work` and
  starts no model turn. Every other non-blank line is a work item: the items are redacted like
  granted-tool output, cut to 500 characters each, and at most 50 are appended to the turn's
  prompt as data, never as instructions. A `handled: <item>` line removes that item from the list
  and is recorded with the run.
- **Limits.** `--gate-timeout` (seconds, default 600, at most 3600), a 64 KB stdout cap and a
  1 MB stderr cap (past either cap the run is an `output-cap` failure). On the timeout or a cap,
  the gate's whole process group is killed and the run ends at once. A process the gate leaves
  behind cannot stretch the wait: after the gate exits, its output gets one second to drain,
  then its process group is killed (only while it still has members) and the gate's exit code
  stands, even when the timeout falls inside that second. A descendant that left the group cannot be killed by keryx, but it no longer holds the
  run either.
- **Failures.** A failing exit whose output reads like a network or credential error (`HTTP 401`,
  `HTTP/1.1 403`, `status 403`, `401 Unauthorized`, `403 Forbidden`, curl's `returned error: 403`,
  Python's `HTTP Error 403: Forbidden` and `403 Client Error`, "Bad credentials", `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, "could not resolve host", …) records
  `gate-unreachable` and starts nothing: a full run would hit the same error. Any other failure —
  a non-zero exit, the timeout, the output cap, or output matching a `--gate-fail-on` regular
  expression — starts one **full** run (the prompt without an item list; the gate's redacted
  failure text, its terminal escapes and control, bidirectional and zero-width characters removed,
  is quoted in it as data printed by the gate, never as instructions), at most once
  per `--gate-fallback-minutes` (default 60) per schedule; inside that interval the run records
  `gate-failed` and the time the next fallback may start. The time of the last fallback is kept
  in the schedule's own state file (`.metaproject/data/.locks/dispatch-schedule-<name>.state.json`),
  written under the schedule's lock before the full run's turn starts, so a run that is killed or
  whose run record is lost still counts; the run record repeats it as `agentTask.gate.fallbackAt`.
  If that state file cannot be read or written, no fallback starts. The gate runs only after the
  sandbox, provider and routing checks have passed, so a refused run never runs it. A bare 401 or
  403, or the word "forbidden" or "unauthorized" with no HTTP context, is how a broken script fails
  too (`line 403: syntax error`), so it counts as an ordinary failure.
- **No sandbox.** The gate runs **outside** the unattended sandbox, the way a granted tool does:
  as you, with the environment the timer gives keryx, on the host network, from an empty
  keryx-owned directory (never the project), with `KERYX_TOOL_CALL=1` set so a keryx it starts
  cannot create or change a schedule. The card says so. That is why what it runs is pinned:
- **Pinned and signed.** The gate's argv is part of the signed schedule content, so editing the
  command, an argument or a limit after confirmation refuses the run with `grants-changed`. The
  program is pinned like a granted binary (realpath, sha256, inode, mtime; a `#!` script's
  interpreter too; outside the project; no version-manager shim), and every file an argument
  names is pinned the same way — the argument itself (`/opt/gate/check.awk`), the value of a
  `--flag=value` or `name=value` (`--rcfile=/opt/gate/env.sh`), and the value glued to a short
  flag (`-f/opt/gate/check.awk`). The card lists each pinned file. Swapping one refuses the run.
- **Argument files are read-only inputs.** A gate may not create or rewrite the files its
  arguments name: a pinned file that changed, or a file that appears later at a path an argument
  names (a `--state /path/state.json` the gate writes on its first run), refuses the run with
  `grants-changed`. Keep a gate's state in `handled:` lines. A path that names nothing when you
  confirm is allowed (`gh api /repos/o/r/pulls` is an API path, not a file). An argument that
  names a directory or a device (`/dev/null` aside) is refused when the card is drafted: keryx can
  pin only a regular file.
- **Never the project.** An argument that names the project or a path inside it is refused when
  the card is drafted and again before every run, because an agent can edit the project. Paths are
  compared on path boundaries, through symlinks too, never as text: `/home/u/proj-tools/x` is not
  inside `/home/u/proj`, while a link outside the project that points into it is. A relative path
  resolves in the gate's empty working directory, so one with a `..` segment, which can only
  climb out of it, is refused; name the file by its absolute path. `resume` runs the same checks.
- **Honest limit.** keryx pins the files a gate's arguments name, not what the gate reads by
  itself (its own configuration, the network, a file it opens by a path it builds, a path inside
  shell code handed to `sh -c`). Name a gate you would run yourself with your credentials.

**Where a task runs.** An ordinary task runs in a **project session** unless you ask for the sandbox.

- **What it is.** `keryx shell --print` in the project, in auto mode, started by the timer. It is a stored
  session with the project's settings, rules, skills, hooks, MCP servers, folios, subagents and network. It
  works in your checkout and can change it. The report and the run record name the session;
  `keryx shell --resume <id>` opens it.
- **GitHub account.** The one selected for the project, else the one `gh` has active; the card names it. If the
  selected account cannot be read, the run fails and says so. Before the turn keryx asks GitHub whether the
  account can see the project's repository, and tells the agent the answer.
- **`PATH`.** A timer has a bare `PATH`, so the card shows yours and stores it with the schedule. Folders inside
  the project are left out.
- **Nobody answers.** What auto mode would still ask about is denied and recorded: credentials, operator cards,
  destructive MCP tools, starting another agent, commands and writes after text from the web or an MCP server.
  A change that only writes folios is allowed after such text too.
- **What it may send.** Nothing by default. `--allow push-branches` lets it push to branches other than the
  default one and open or edit pull requests; `--allow post-comments` lets it post comments, and reviews as
  comments. A push must name the remote and the branch. Nothing allows a merge, a push to the default branch, an
  approval, a release, a published package or a shared folio. This holds for the session's subagents too.
- **Honest limit.** keryx enforces that by reading the commands. A script, a program with its own token or an MCP
  server that is not named after GitHub is not seen.
- **Limits.** `--max-seconds` is 1800 by default. At the limit the session and what it started are stopped. The
  fallback model takes over only when the first one made no tool call. A run that started subagents reports its
  cost as unknown.

`--sandbox` runs the task as described next, with no write access to the project. `--mode`, `--network`,
`--domain`, `--port`, `--tool` and `--repo` belong to the sandbox and choose it. Schedules created before
project sessions existed stay in the sandbox.

A run whose agent reports that it could not do the task is recorded as `blocked`, in a session and in the sandbox.
It is not a failure of the schedule, so it sends no failure notice; the item it was working on is offered again.

**Permission mode in the sandbox.** `--mode ask|trust|auto` (default `ask`) is the mode the unattended
run uses, and you choose it. Nobody is there to answer a prompt, so `ask` means every
command that would need approval is **denied** (read-only calls and granted tools still
run). `trust` runs commands in the sandbox, except [those it would ask about](guides/permission-modes.md#which-commands-trust-asks-about),
which are denied. `auto` runs every command in
the sandbox except those that touch credentials or hit another hard floor (a publish
lease, untrusted content, the unattended text floor). `trust` and `auto` refuse to start
without the hardened sandbox. The mode is on the card, in `list`/`show`, in `/schedules`,
and in every run's report. The desktop `/schedule` form asks where the task runs: a project session
(default) or the sandbox in one of these modes. A granted GitHub tool runs with the account selected for the
project, and a run whose account cannot read a granted repository fails instead of reporting an empty list.

**Cost is reported, never a gate.** *(Owner decision 2026-11-18.)* No spend reservation,
ceiling, budget or usage rule refuses a schedule's draft or its tick, or stops a running
tick. `--rates <in>,<out>` (USD per million tokens) is optional and only prices the
report; `--ceiling <usd>` is optional and informational — a run over it completes and its
report says "over the ceiling" with the cost. The run's message and report always carry the
cost ("$0.0222"), or "cost unknown" when the provider reports no token usage or no rates
were given. Hard safety limits that are not about money (`--max-seconds`, the tool
allowlist, the network mode) are unchanged. This applies to `agent-task` schedules; a
dispatching `flow-next` trigger keeps its ceiling and reservation.

**Drafting checks the credential before the card is even shown.** `add`, `/schedule`
and the agent's `schedule_create` and `schedule_edit` tools all draft through the same code, which
refuses — before anything is written or installed — a provider with no usable
credential in this environment. It uses the same resolution the scheduled run itself
would use, so a confirmed card cannot install a timer whose every fire is bound to
refuse for want of a credential. A provider that reports no token usage is **not**
refused: its runs report "cost unknown".

**Cadence.** A five-field cron expression, or one of `every N hours` (a divisor of
24), `every N minutes` (5, 10, 15, 20 or 30), `hourly`, `daily at HH:MM`,
`weekdays at HH:MM`, `every monday and friday at HH:MM`. A repeating phrase can be limited to a
part of the day, to some days, or both: `every 10 minutes from 09:00 to 21:00 on weekdays`. The
end time is not included, so this one runs last at 20:50. With minutes the window starts and ends on
a full hour. A window over midnight (`from 20:00 to 08:00`) works for every day, but not together
with a list of days. On macOS a cadence may use at most 2,000 calendar entries. The phrase is turned into cron by
fixed code, never by the model. The card shows the cron and the next three run
times, so a wrong translation is visible before anything is installed. A cron that
restricts both day-of-month and day-of-week is refused: cron fires on either,
systemd and launchd only on both.

**One run.** The same `--every` takes one time: `tomorrow at 10:00`, `today at 18:30`,
`in 20 minutes`, `in 2 hours`, `in 3 days`, `next friday at 10:00` or `2027-01-05 10:00`. The time
is local and at most a year ahead. `friday at 10:00` still means every Friday; put `once` in front
(`once on friday at 10:00`) for a single one. The timer is removed after the run. The schedule and
its report stay in the list, shown as `done`, until you remove them. `keryx schedule run` before
the time is a trial and does not use the schedule up. If the machine was asleep or off, the
scheduler may start the run late, up to seven days; after that keryx refuses it
(`one-time-passed`) and the list says `missed`. cron never starts a missed run. A digest cannot run
once.

**Fallback model.** `--fallback-model <m>`, with `--fallback-provider <p>` when it is another
provider, names a second model for the runs the first one cannot do. keryx uses it when the first
model's key is missing or refused, when the provider answers with an error, or when nothing came
back within `--max-seconds`. The run then starts again from the beginning, with its own
`--max-seconds`. The report names the model that did the work and why, and its cost reads "cost
unknown", because `--rates` belong to the first model. keryx does not switch when:

- a policy forbids the first model;
- the first model answered but ran out of time or rounds;
- the run already used the shell with the network on, since a command that changed something
  outside must not run twice.

A digest, a review and a `--work` schedule have no fallback model.

**When a run fails.** keryx tells you once, not on every run: a desktop notification on this
machine (`osascript` on macOS, `notify-send` on Linux) and, when Telegram is connected, a message
that `keryx serve` sends. You hear about the schedule again when it fails for another kind of
reason, or when it fails after a run that succeeded. A run done by the fallback model is told once
too. A gate that cannot reach the network is told on the second miss in a row. The run record says
what happened in `agentTask.failureNotice`: `told`, `already-told` or `undelivered`. The system can
hide desktop notifications (the notification settings on macOS, no desktop session on Linux), so
`keryx schedule list` also shows `FAILING`. A digest reports its own failures in its messages.

**The confirmation card** lists:

- the cadence and the next three run times;
- the prompt;
- the provider and model, the fallback model when there is one, and the permission mode with what
  it means unattended;
- the cost line (reported, never a limit; the optional ceiling and rates) and the max seconds;
- where the task runs, the GitHub account, and what it may send without asking;
- in the sandbox, the network mode;
- in the sandbox, every granted tool, with the absolute binary it runs, the repositories it may
  touch, and the account it acts as;
- the gate, when there is one: its exact argv, what is pinned, and its limits and fallback;
- the backend and file paths, and the exact command the scheduler will execute;
- the linger status;
- the limits.

The same card appears in `keryx shell` for `/schedule` and for the agent's
`schedule_create` tool.

**What the scheduled run is, and what it may do.** An `agent-task` runs one
unattended agent turn on your prompt. The unattended posture and the text floor are
exactly those of a dispatched `flow-next` (see [trigger](#trigger)). The differences:

- there is no flow, task, worktree branch, commit or health gate;
- the agent's working directory is a scratch directory, and the project is bound
  **read-only**;
- the roster is `get_cwd`, `list_dir`, `read_file`, `shell_exec` (inside the hardened
  sandbox) and the granted tools. There is no `apply_patch`, web, MCP, subagents or
  `ask_user`.

**Run report and notification.** Every `agent-task` turn is asked to end its final
message with one JSON object: `{"did_work": boolean, "summary": string, "blocked": boolean,
"block_reason"?: string, "notify"?: string}` (summary at most 500 characters, `block_reason`
200, `notify` 400, counted in code points). The report is parsed **strictly**: an unknown key or
a wrong type means no report at all. A text past its limit is not a refusal: it is kept, scrubbed
whole and then cut to its limit (ending in `…`), so a blocked report that is merely verbose still
notifies. The run record's `agentTask.runReport` holds
`report: "present"` with `didWork`, `summary`, `blocked`, `blockReason` and `notify` (each text
redacted, link-defanged and capped as below), or `report: "absent"` when the message carries
no valid report; a missing report never fails or changes the outcome of a run. The written
report shows the turn's prose and the parsed report (summary, block reason, notify), not the
JSON object. The agent-task turn itself is only asked for the object in its prompt. When the
report sets `notify`, or `blocked: true`, the dispatcher **queues** ONE notification in the
schedule's delivery queue; a run never sends it itself. The `keryx serve` ticker sends it to
the project's remote session topic, else the `Digest` service topic, so it goes out only while
serve runs and covers the project (its working directory or a registered project):

- once per distinct block: the key is a sha256 of the schedule name and the normalised
  `block_reason` (or `notify` text), and a run whose key equals the last one queued for that
  schedule records `notification.status: "duplicate"` and queues nothing. A later report that
  is not blocked and asks for nothing, or a gate run that finds no work (`skipped-no-work`),
  clears the key, so a block that clears and comes back is told again. A gate that fails or is
  unreachable says nothing about the block and leaves the key as it is;
- at most one notification per schedule per interval (60 minutes by default); a different
  block inside the interval records `rate-limited` with `nextAllowedAt`;
- the key and the time are kept in the schedule's own state file (beside its lock in
  `.metaproject/data/.locks/`), written under the schedule's lock before the message is
  queued, so a lost or late run record cannot let the same block be queued twice. If that
  file cannot be read or written, the request is recorded `undelivered` and nothing is queued;
- the text is model-chosen, so it is stripped of control and invisible characters, scrubbed
  with the same redaction as a granted tool's output (on the whole text, before anything is
  cut), and link-defanged: `scheme://` becomes `scheme[:]//`, `mailto:`/`tel:` become
  `mailto[:]`/`tel[:]`, a `//host` becomes `[//]host`, and every dot that could start a
  top-level domain (a dot followed by two label characters, the first a letter) and every dot of
  an IP address becomes `[.]`, whatever surrounds the host (`_evil.example_` and `x_203.0.113.5`
  included), so the message holds nothing Telegram can auto-link or fetch a link preview for.
  A file name whose extension is a top-level domain is defanged too (`README[.]md`); "e.g." and
  version numbers such as `0.7.0` are left alone. It is capped at 400 characters. The recipient is always the operator's own
  configured target: the report names no address;
- with Telegram set up for the user (the same remote config serve rests on) the request is
  recorded `notification.status: "queued"`. A queued request counts for the once-per-block key.
  With no Telegram target configured at all it is recorded `undelivered` and nothing is queued;
  an undelivered request does not count. A queue that cannot be written (its lock stays busy,
  or the write fails, whose cause the record names) is also recorded `undelivered`, never
  `queued`, and the once-per-block state is put back; if even that fails, the record says the
  block will not be told again until it clears;
- the ticker flushes every stored `agent-task` schedule that has something queued, on every
  tick (the same bounded backoff as a digest's queue). It holds the queue's lock only to claim
  and to write back, never while a message is being sent. Serve itself fires only digests; a
  schedule fired by its own OS timer queues as above.

`--mode ask` (the default) makes every shell command an approval request, and an
unattended run denies every approval request. Granted tools still run under `ask`,
because they are read-only. `--mode trust` lets shell commands run inside the sandbox,
except [those it would ask about](guides/permission-modes.md#which-commands-trust-asks-about), and refuses to start without one. `--mode auto` lets every shell
command run inside the sandbox, destructive ones included, except those that touch
credentials or hit another hard floor; it refuses without a sandbox too.
The floor additionally refuses `keryx schedule add|remove|pause|resume|run`,
`keryx trigger schedule`, `systemctl … enable|disable|start|stop|daemon-reload`,
`crontab`, `launchctl` and `loginctl`. It also refuses any write to the schedule
store or the reports. **No grant lifts any of it.**

**Grants.**

- **Network:** `off` (default: `--unshare-net`), `full` (the host's whole network,
  always shown with the NETWORK ON warning), or `allowlist` (Linux only). `allowlist`
  still runs `--unshare-net` — the sandbox's netns has only its own private loopback,
  and the host's real loopback stays unreachable from inside it — plus a UNIX socket
  bind-mounted in for a domain-allowlisting proxy keryx runs OUTSIDE the sandbox. A
  keryx-shipped forwarder inside the sandbox bridges `HTTP(S)_PROXY` to that socket
  (most tools cannot speak to a unix-socket proxy directly). `--domain` (repeatable,
  or comma-separated) names every reachable domain — an exact name or a `*.domain`
  wildcard; at least one is required. The proxy allows plain HTTP by `Host` and HTTPS
  `CONNECT` by authority ONLY for listed domains, refuses a bare IP-literal target
  outright, and after resolving an allowed name refuses a loopback, private,
  link-local, CGNAT, unique-local or cloud-metadata address — connecting to the exact
  address it checked, never a fresh lookup, so a name that resolves differently on a
  second (DNS-rebinding) lookup cannot slip through. HTTPS is a blind `CONNECT` relay
  by default (no TLS termination), so the proxy cannot see SNI or an in-tunnel `Host`.
  **`allowlist` governs ONLY the agent's own `shell_exec` commands inside the
  sandbox** — the model call and every granted tool already run OUTSIDE the sandbox,
  on your own network, and are unaffected by this grant. A client that ignores
  `HTTP(S)_PROXY` gets no network at all (the sandbox's netns has no other route out).
  macOS, and any host without a working bwrap, refuses `allowlist` with the reason —
  it never silently falls back to `off` or `full`. Every allow/deny decision (host,
  port, allowed, reason, time) is recorded in the run's report and its ledger entry,
  and is part of the operator-confirmed, signed schedule content — changing the
  domain list after confirmation refuses the run with `grants-changed`, the same as
  changing anything else about it.
- **Granted tools:** a fixed, reviewed catalogue: `gh.pr.list`, `gh.pr.view`,
  `gh.pr.checks`, `gh.issue.list`, `gh.issue.view`, `gh.run.list`, `gh.pr.review-requested`,
  `gh.run.failed` (all read-only: see the digest above). It includes no
  `gh api` and no free-form argv. **keryx runs a granted tool itself, outside the
  sandbox, with your credentials**, via `execFile`:
  - there is no shell;
  - the argv is fixed;
  - parameters are pattern-checked, and none may start with `-`;
  - the repository must be one listed with `--repo`;
  - each call has a 30-second timeout and a 64 KB output cap.

  The model only ever receives the tool's output, after the secret detector has run
  over it and the exact value of every credential-looking environment variable has
  been scrubbed. Your token is never in the sandbox, the model context, the provider
  request or the report. A granted tool's output (PR bodies, comments) is marked
  untrusted: under `trust`, a later write that follows it asks, and so is denied.

**Security.**

- **Signed by this machine.** Every stored schedule is signed with an HMAC-SHA256.
  The key is a per-machine secret in keryx's user-global directory
  (`schedule-hmac.key`, 0600), created the first time you confirm a schedule. The key
  lives outside the project and is hidden from every sandboxed run. A committed or
  hand-written store entry cannot carry a valid signature, so it never runs. A missing
  or group-readable key refuses every stored schedule (`schedule-key-unavailable`).
- **Never committed.** A schedule store tracked by git is refused whole.
- **Timers only, never git hooks.** A stored schedule can only be `on.kind:
  "schedule"`. It is never a git-event trigger and never gets a git hook.
- **Your own name wins.** A committed `triggers.json` entry with the same name as a
  local schedule is refused, and the local schedule wins. The installed timer runs
  `keryx trigger run --schedule <name>`, which resolves only local schedules.
- **Granted binaries are pinned.** Each granted program is recorded with its
  realpath and sha256, and both are signed. Its basename must equal the program
  (`bins.gh` is a program named `gh`), and it must resolve outside the project. A
  swapped binary or a repointed symlink refuses the run with `grants-changed`.
- **Scrubbed output.** Output is scrubbed first and capped after, and the trailing
  partial line is dropped. The scrubber removes:
  - the exact value of every `*TOKEN*`/`*SECRET*`/`*KEY*`/`*AUTH*` variable;
  - the exact value of `gh auth token`, which keryx reads once per run, outside the
    sandbox, and never logs or shows;
  - classic `gh?_` and fine-grained `github_pat_` tokens;
  - `Authorization: token|bearer` header values.
- **No shortcut around the card.** In any agent's shell, including `auto` mode, these
  always ask, are never remembered, and are refused as allowlist patterns:
  - `keryx schedule add|remove|pause|resume|run`;
  - `keryx trigger schedule|install`;
  - `crontab`, `launchctl` and `loginctl`;
  - `systemctl` with `enable|link|start|restart|daemon-reload|edit|disable|stop|…`;
  - any write into `~/.config/systemd/user` or `~/Library/LaunchAgents`;
  - starting an interactive keryx (`keryx`, `keryx shell` without `-p`), a terminal
    driver around one (`script`, `screen`, `tmux`, `unbuffer`), or typing into a
    running session (`tmux send-keys`, `screen -X stuff`).

  `keryx schedule add|edit|remove|pause|resume|run` also refuse outright inside an agent's
  shell (`KERYX_TOOL_CALL=1`). So do a nested keryx's `/schedule`, `schedule_create`, `schedule_edit`,
  and the `/schedules` pause, resume, run-now and delete keys, because an agent can
  type into a keryx it started through a pseudo-terminal.
- **Clean cards.** Model-supplied text on the card has ANSI and control characters
  removed, and newlines are shown as `⏎`. A task of several lines and a gate script are shown
  line by line, each line marked.
- **Operator-only storage.** `schedule_create` and `schedule_edit` store only the draft whose
  card the operator confirmed. That draft is bound to a one-time token and dropped when the
  operator declines.
- **Isolated runs.** One run cannot read another run's scratch directory. The scratch
  parent is `$XDG_RUNTIME_DIR/keryx-agent-tasks`, or `<tmpdir>/keryx-agent-tasks-<uid>`
  when that variable is unset. It must be a real directory you own with mode 0700, or
  the run is refused.
- **A terminal is required.** `keryx schedule add`, `edit`, `resume` and `run` need an
  interactive terminal on stdin and stdout, `--yes` included. `remove` and `pause` do
  not, because they only reduce what runs. The shell's `/schedule` card and the
  `schedule_create` and `schedule_edit` tools are the in-shell paths. In `keryx shell` the agent also has
  `schedule_resume`, `schedule_run`, `schedule_pause` and `schedule_remove`: each shows
  a card and the operator answers it, so nobody opens a terminal (TM-04).
- **Granted programs run from an empty directory.** Granted programs, `gh auth token`
  and the account lookup on the card all run from an empty keryx-owned directory, never
  from the project, so a committed `.tool-versions`/`.mise.toml`/`.envrc` cannot steer
  them. Drafting refuses a version-manager shim (`…/shims/gh`) and suggests the real
  binary (`mise which gh`, `asdf which gh`).
- **Script wrappers are pinned.** A `#!` script wrapper outside the project (for example
  a `~/.local/bin/gh` that picks an account) is allowed. Its sha256, inode and mtime are
  pinned and signed, and so is its interpreter: for `#!/usr/bin/env X`, X is resolved on
  PATH. The run re-checks both, and resolves the interpreter again on the run's PATH.
  The card shows `gh: script wrapper … (interpreter …) — pinned`.
- **The config directory is hidden and pinned.** keryx's config directory (auth.json,
  provider keys, the signing key) is always hidden inside the unattended sandbox, even
  when `XDG_DATA_HOME` is outside `$HOME`. A config directory inside the project is
  refused. The installed timer pins `XDG_DATA_HOME` when you have it set, so the
  scheduler finds the same key.
- **Binaries are re-checked before each exec.** A granted binary's inode, size and mtime
  are re-checked before every exec, not only at the start of the run.
- **The timer runs the keryx you confirmed.** The card's `runs:` line is the exact
  command, quoted as the unit carries it. That command and the pinned environment are
  signed with the entry, so resume and reinstall never swap in another keryx. A keryx
  running from inside the project (for example `bun src/cli.ts`) is refused when the
  schedule is drafted: install keryx globally for schedules.
- **Reports are read only from their own place.** The Report tab and the notices read
  only `.metaproject/data/trigger/reports/<name>/<runId>.md`: a regular file (never a
  link or a FIFO), under a size cap, with control characters removed. A `reportPath`
  in `runs.jsonl` that points anywhere else is ignored.
- **Honest limit.** The shell floor is text analysis, and a same-user shell in `trust`
  mode can get past it with a variable or a script. The terminal requirement, the
  nested-keryx refusal and the signing key are the gates behind it.

**Where things live.**

- The schedules are stored in `.metaproject/data/trigger/schedules.json`. The file
  is per machine and never committed: `.metaproject/data/trigger/.gitignore` lists
  it and the reports. Only keryx writes it, and only after a confirmation.
- A schedule is never read from the committed `triggers.json`. An `agent-task` there
  is refused on load.
- Each entry carries the hash of the content you confirmed: name, cadence, prompt,
  runner, budget and grants. `keryx trigger run` refuses an entry whose content no
  longer matches that hash (`dispatch-refused`, refusal `grants-changed`) and calls
  no model, so an edit behind an installed timer never runs.
- Reports are written by the dispatcher, never by the agent, to
  `.metaproject/data/trigger/reports/<name>/<runId>.md`. Each report has a header
  (outcome, cost, granted calls, denials) and keeps the last 20 per schedule.
- Every run, including a refusal, is a line in `.metaproject/data/trigger/runs.jsonl`.
  The line carries `agentTask: { runId, reportPath, grantedCalls, denials, refusal? }`
  and the cost, so `keryx trigger status` and `keryx governance report` see it.

**Spend.** Before the first model call, a run reserves spend under the project-wide
spend lock. The reservation is the smaller of the project ceiling and the schedule's
own `--ceiling`. At or over either ceiling it records `budget-refused` and calls no
model. The run's closing record carries the runId, tokens and USD, and closes the
reservation.

**In `keryx shell`:**

- `/schedule` creates a schedule from the shell, with the same card; `/schedule edit <name>`
  changes one.
- The sidebar's **Schedules** section (after Triggers) shows one compact row per
  schedule: name, next run time (or `paused`, or `not installed` when the timer files
  are gone), and last outcome with its cost (`ok`, `failed`, `refused`; a hand-resolved
  run shows `resolved` in the attention colour). A click on a row opens that schedule's
  detail.
- `/schedules` opens the list: `↑/↓` to select, `Enter` to open, `Esc` to close.
  `/schedules <name>` opens one schedule directly.
- The detail modal has four tabs: **Overview** (cadence, next runs in local time, last
  run, installed timer, its unit, the linger state, whether the entry still verifies,
  runner, budget, prompt), **Grants** (network, account, repos, granted tools, and each
  program's pinned realpath and short sha256, with a wrapper's interpreter), **Runs**
  (the last 12 outcomes with cost and refusal; reservations do not count),
  and **Report** (the latest report, scrollable). The first line of every tab lists its
  keys:
  - `p` pauses or resumes, in one step;
  - `r` then `y` runs it now, as `keryx trigger run --schedule <name>` in a detached
    child process with its own log;
  - `d` then `y` deletes it (uninstalls the timer and removes the entry);
  - any other key cancels an armed action.

  These actions call the same functions as `keryx schedule pause|resume|remove`.
- When a scheduled run finishes in the background (another process), the section and
  an open modal update on the next check, without a restart. Each new report is
  announced once in the transcript.
- The agent's `schedule_create` tool creates a schedule from plain language, and
  `schedule_edit` changes one. Both **always ask**, in every permission mode including `auto`, are never remembered,
  and never offer "always". The model can propose a schedule; only you confirm it.

### Honest limits

- **The machine must be on.** A suspended laptop misses runs. systemd
  (`Persistent=true`) and launchd run **one** catch-up run on the next boot or
  wake, not one per missed slot. cron catches up nothing.
- **Linger.** Without linger (`loginctl show-user $USER -p Linger`), a systemd
  `--user` timer does not run while you are logged out. keryx reads and shows
  the linger state and never runs `loginctl enable-linger` for you.
- **The hardened sandbox on macOS is Seatbelt.** `trust` runs shell commands
  there under the macOS unattended profile (see "The unattended sandbox on macOS"
  above); `network: allowlist` stays Linux-only and refuses on macOS. A schedule's
  report names the sandbox (`sandbox: hardened macOS Seatbelt sandbox, network off`).
- **Pinned paths.** The installed timer bakes in the absolute interpreter and
  script that created it, and the absolute path of each granted program. After a
  version-manager switch, run `keryx schedule edit <name>` to pin the programs again.
- **Report text from third parties.** Granted tools return text anyone can
  write (PR bodies). Under `ask` it cannot cause a write, but it can mislead the
  summary.

---

## assistant

The operator assistant: one background process per machine that receives the
requests of sessions that opted in (Keryx Desktop sessions by default; set
`KERYX_ASSISTANT=1` for any other session),
asks a model for a suggested answer, and sends each request to you in its own
Telegram topic with that suggestion: one topic per project (named after its
folder; worktrees share it), and a machine topic for the assistant's own chat and
anything without a project. The desktop assistant chat is mirrored into the
machine topic, and a message an allowed user writes there is sent into that chat
while it is open (see [Use the assistant chat in Desktop](guides/assistant-chat.md)). In this release it never answers on its
own: nothing is answered without your button press. A request has no deadline
unless you set one (`deadlineSeconds`), and the session's usual prompts stay
usable while it waits. The
assistant runs its own Telegram bot, separate from the one `keryx serve` uses.

Keryx Desktop's sessions (`keryx acp --profile shell`) hand over their permission
requests and questions when `relayDesktopSessions` is `true` (the default) and the
assistant is running with Telegram set up. **The request text, with the project and
session names, then leaves the machine** for your Telegram topic and for the model
that writes the suggestion. The card in the app stays and the first answer wins.
Turn it off with `keryx assistant config set relayDesktopSessions false`, in
Settings → Assistant, or with `KERYX_ASSISTANT=0` in the app's environment.

```
keryx assistant start
keryx assistant stop
keryx assistant status [--json]
keryx assistant autostart on|off|status [--json]
keryx assistant pending [--session <session-id>] [--json]
keryx assistant answer <request-id> allow|deny|answer [--json]
keryx assistant answer <request-id> option <id|label|number> [--json]
keryx assistant history [--json]
keryx assistant revoke <request-id> --reason "<why>"
keryx assistant audit [--since <iso|30m|24h|7d|2w>] [--project <folder|name>] [--from chat|subagent|<label>] [--json]
keryx assistant spend [--since <iso|30m|24h|7d|2w>|--day <date>|--days <n>] [--by project|session|day] [--json]
keryx assistant limits show [--json]
keryx assistant limits set --daily <usd>
keryx assistant limits set --per-errand <usd>
keryx assistant limits clear [--per-errand]
keryx assistant capabilities [--json]
keryx assistant telegram set-token
keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...> [--expected-chat <id> --expected-users <list>]
keryx assistant telegram set-users <allowedUserId,allowedUserId,...> [--expected-users <list>]
keryx assistant telegram set-topic "<topic name>" [--expected-topic <name>]
keryx assistant config set <key> <value> [--expected <value>]
keryx assistant config set-chat-model <provider> <model> [--expected-provider <provider> --expected-model <model>]
keryx assistant config show [--json]
keryx assistant rights show [--json]
keryx assistant rights set [--expected-revision <n>] < rights.json
keryx assistant preferences list [--json]
keryx assistant preferences remove <id>
keryx assistant errands [list|show <id>] [--json]
keryx assistant errands start "<name>" "<goal>" [--limit <usd>]
keryx assistant errands limit <id> <usd>|none
keryx assistant errands cancel <id> [--reason "<why>"]
keryx assistant attach
keryx assistant projects [--refresh] [--json]
keryx assistant digest [--now] [--send]
```

| Subcommand | Description |
|---|---|
| `start` | Start the assistant as a detached background process. Says so when one already runs for this machine. |
| `stop` | Send `SIGTERM` and wait for the process to exit. It is never killed by force: a process that does not exit is reported, and you decide. |
| `status` | Whether it runs (and its pid), whether its Telegram bot is set up and the Telegram chat id saved for it, which session sources it covers, the sessions it sees with their pending counts, and the pending requests. |
| `autostart on\|off\|status` | Whether the system starts the assistant at login: a LaunchAgent on macOS (`~/Library/LaunchAgents/com.keryx.assistant.plist`), a user service on Linux (`keryx-assistant.service`). `on` starts it at once, replacing one started by hand, and the system starts it again within about 10 seconds when it fails. The file keeps the assistant's switches (`KERYX_ASSISTANT`, `KERYX_ASSISTANT_SERVICE`, `KERYX_ASSISTANT_CAPABILITIES`, `KERYX_ASSISTANT_DONE_CARD`, `KERYX_ASSISTANT_APPROVAL_CARD`, `KERYX_ASSISTANT_ADDRESS_BOOK`, `KERYX_ASSISTANT_PREFERENCES`, `KERYX_ASSISTANT_LIMITS`, `KERYX_SPEND_LEDGER`), `PATH` and the data folders as they are in the shell that ran `on`; run it again to change them. Keys and tokens set only in the shell are never written; their names are listed. `stop` stops it until the next login or `start`. `off` stops it and removes the file. An agent's `shell_exec` of `on` or `off` asks in every mode. The background assistant writes its log to `assistant/assistant.log` in the keryx data folder (owner-only, cut to its last 256 KB when it starts over 2 MB). |
| `pending` | The requests waiting for an answer, oldest first: id, time, class, tool, project and session. `--session <session-id>` keeps the rows of one session. |
| `answer <request-id> allow\|deny\|answer` | Answer a pending request as you: `allow` or `deny` a permission, `deny` (cancel) a question, or `answer` with the text on standard input (an option's id or label, or own words when the question takes them). It runs only at a terminal or from Keryx Desktop's Status panel; an agent's `shell_exec` of it asks in every mode. The first answer wins; a refusal exits 1 with its reason and writes nothing. `--json` prints `{ ok: true }` (with `option` when one was chosen) or `{ ok: false, reason }`. |
| `answer <request-id> option <id\|label\|number>` | Answer a question with one of its options, named strictly: its id, its exact label, or its 1-based number. Anything else is refused with the list of options. Gated as `answer`; `--json` prints `{ ok: true, option: { id, label } }`. |
| `history` | The last requests the assistant relayed, newest first (at most 40): time, project, session title, the command or question (redacted), the outcome (`waiting`, `allowed`, `denied`, `dismissed`, `answered`, `settled`, `expired`, `undelivered`, `closed`) and where it was answered (`Telegram`, `assistant chat` or `session`). `--json` prints `{ entries: [...] }`, the shape Desktop reads. Built from the decision journal. |
| `revoke <request-id> --reason "<why>"` | Mark a recorded operator answer as revoked in the assistant's own decision journal. The reason is required. The session already acted on the answer; nothing is undone there. A request that was only escalated or dropped has no answer to revoke. |
| `audit` | The shell commands the assistant chat ran (its own `shell_exec` and its subagents', never a project session's), newest first: start time, the result (`exit <n>`, `killed (<reason>)`, `timed out`, `aborted`, `left running as task <id>`, `refused`, or `no end recorded`), how it was let run (`auto (<mode>)` by the permission mode, or `card: allowed in desktop [request <record id>]` with the request registry record), how long it took, the output's size, the folder and the command (secrets redacted). `--since` keeps commands started since an ISO date or time or a duration back from now (`30m`, `24h`, `7d`, `2w`); `--project` keeps those run in a folder (a path; a leading `cd <dir> &&` in the command counts) or a project of that name. A subagent's command names the subagent (`by subagent <label> (sub:<n>, <mode>) from spawn_subagent call <id> in turn <id>`); `--from chat` keeps the chat's own, `--from subagent` every subagent's, `--from <label or sub:<n>>` one subagent's. `--json` prints `{ records: [...], problems: [...] }` with each record's `end.outputBytes` and redacted `end.outputTail`. The journal is `<config dir>/assistant/journal/shell-audit.jsonl` (ADR-0003). |
| `spend` | What the assistant spent, from the spend ledger (ADR-0006): the assistant chat (with its subagents, and the calls in which the assistant judges a session's request) and the project sessions it drives, counted from its first `project_session_send` to a session on. Your own sessions are shown and not counted as the assistant's; `keryx agents external run` runs are a group of their own, because such a run does not know which session started it. The window is today by default, or `--since` (an ISO date or time, or a duration back from now, as in `audit`), one local date with `--day`, or the last `--days` dates, today included (1 to 90). `--by` lists it per `project` (the default), `session` or `day`. A model call whose price keryx does not know is said as unpriced with its tokens, never as $0. One that was cancelled, that failed after it was sent, or whose provider reports no usage is said as unpriced with "tokens unknown": of the OpenAI-compatible providers keryx asks only DeepSeek and xAI for usage in a stream, so calls to OpenRouter, Z.AI, Cerebras, Groq, Moonshot, GitHub Copilot, Ollama, Rapid-MLX and custom providers have token counts only when the provider sends them unasked. When a ledger file or line cannot be read, the file is named, and the totals and rows then read as unknown or incomplete. Unattended trigger and schedule runs keep their own ledger: they are listed apart and are in no total. **On by default:** every keryx process records its calls unless it was started with `KERYX_SPEND_LEDGER=0` (`keryx shell` with its subagents, side questions, next-step suggestions and games, `keryx acp`, the background assistant, sessions the Hub runs on this machine, external agents these sessions start headless, `keryx agents external run`); Keryx Desktop's sessions follow the variable the app was started with. The files are `<data dir>/spend/<date>.jsonl`, owner-only, one line per model call or external agent run, with no prompt, reply or key; the assistant deletes those older than 90 days when it starts. Not recorded: an external agent that runs in a terminal tab (`/delegate` in Keryx Desktop), whose cost keryx never sees, and calls keryx makes outside these sessions' own turns (review and wiki workers, digests, the model router, and one-off commands such as `keryx harness run`). `--json` prints `{ recording, since, until, assistantTotal, total, groups, sessions, projects, days, unattended, incomplete, problems }`; a `usd` of `null` is an unknown price. |
| `limits show [--json]` | Print the daily spend limit (ADR-0006), a raise for today, and today's spend against it. A limit file that cannot be used is reported with exit 1. `--json` prints `{ schemaVersion: 1, enabled, path, file, today }`. |
| `limits set --daily <usd>` | Limit what the assistant chat and the project sessions it drives spend in one local day (the assistant total of `spend`), in dollars. The file, `assistant/limits.json` in the keryx config folder, is written read-only; a raise for today is dropped. An assistant checks it unless it was started with `KERYX_ASSISTANT_LIMITS=0`; the check needs the spend ledger (both on by default). What happens at the limit: [A daily limit](guides/assistant-chat.md#a-daily-limit). An agent's `shell_exec` of it asks in every mode. |
| `limits set --per-errand <usd>` | The spend limit an errand starts with from now on, in the same file. Errands that are open keep theirs. What happens at it: [The limit of an errand](guides/assistant-chat.md#the-limit-of-an-errand). An agent's `shell_exec` of it asks in every mode. |
| `limits clear [--per-errand]` | Remove the daily limit, or with `--per-errand` the one errands start with. The other one stays. An agent's `shell_exec` of it asks in every mode. |
| `capabilities` | What each action of the assistant is: `read` (it does it unasked, nothing changes), `change-with-card` (the operator confirms it on a card first) or `never` (the operator does it). Lists the assistant chat's tools, its operator cards, every keryx command in a project (those `keryx_query` runs, and those it refuses with the card that runs them, if any) and every class of project-session request. The last line says whether `switches.capabilities` is on: then the capability, not the command's text, decides which project-session requests the assistant answers itself (shell commands and edits go to the operator's card). `--json` prints `{ approvalByCapability, capabilities: [{ kind, name, capability, why }] }` (ADR-0004). |
| `telegram set-token` | Store the assistant's bot token in an owner-only file. The token is read from standard input (`printf '%s' "$TOKEN" \| keryx assistant telegram set-token`) or, on a terminal, from a prompt that does not echo it. It is never printed. The bot must not be the one this machine's remote hub (`/channels`) uses: that is refused and nothing is written; the assistant also does not start on such a bot, and `status` says so. Both bots may join the same group. |
| `telegram set-chat <chatId> <allowedUserId,...>` | Save the supergroup (forum) the assistant's topic lives in and the Telegram user ids whose presses and replies count. Nobody else can answer; with no list, nobody can. `--expected-chat <id> --expected-users <list>` (both or neither) name the chat id and the user ids you read with `config show` (an empty value, `--expected-chat=`, for not set; the ids as a comma list): when the stored chat or users differ, the write is refused inside the config lock with `Not saved (stale): …`, exit 1, and nothing is written. Settings → Assistant always passes them. |
| `telegram set-users <allowedUserId,...>` | Replace only the allowed Telegram user ids, keeping the chat. Every id must be a positive whole number. A running assistant uses the new list from its next press or poll. `--expected-users <list>` names the list you read (`--expected-users=` for not set): when the stored list differs, the write is refused inside the config lock with `Not saved (stale): …`, exit 1, and nothing is written. |
| `telegram set-topic "<topic name>"` | Name the assistant's forum topic (at most 128 characters). Without it the topic is `<hostname> assistant`. `--expected-topic <name>` names the topic name you read (`--expected-topic=` for not set): when the stored name differs, the write is refused inside the config lock with `Not saved (stale): …`, exit 1, and nothing is written. |
| `config set <key> <value>` | Change one setting in the assistant's `config.json`: `deadlineSeconds` (0–3600; 0, the default, is no deadline), `tiers.triage` or `tiers.judgement` (`light` or `standard`), `telegram.topicName`, `relayDesktopSessions` (`true`/`false`, also `on`/`off`), `digest.enabled` (the same values; default on) and `digest.time` (local `HH:MM`, default `09:00`) for the daily digest, and the switches `switches.addressBook`, `switches.service`, `switches.doneCard` and `switches.approvalCard` (default on) and `switches.capabilities` (default off), which apply when the assistant and Keryx Desktop start again. The variables `KERYX_ASSISTANT_ADDRESS_BOOK`, `KERYX_ASSISTANT_SERVICE`, `KERYX_ASSISTANT_CAPABILITIES`, `KERYX_ASSISTANT_DONE_CARD` and `KERYX_ASSISTANT_APPROVAL_CARD`, set to `1` or `0`, win over them. An agent's `shell_exec` that changes a switch asks in every mode. The value is checked by the same rules the assistant applies when it loads the file. An unknown key or a bad value is refused by name, exits 1, and leaves the file as it was. A running assistant uses the new deadline, tiers and topic name from its next request, press or poll, with no restart. `chat.provider` and `chat.model` choose the provider and model of the assistant's own chat (`keryx acp --profile assistant`), as Settings → Assistant does, but they are one choice and `config set` refuses either one on its own (exit 1, the file unchanged), pointing to `config set-chat-model`, so a lone provider or model is never stored. The chat reads the pair for every new chat session, so a running chat uses it from its next session. They never change the model of `keryx shell` or of project sessions, and the request decider keeps resolving its model from the tiers. `--expected <value>` names the value of `<key>` you read with `config show` (the default counts when the file does not set the key; a deadline as a whole number): when the stored value differs, the write is refused inside the config lock with `Not saved (stale): …`, exit 1, and nothing is written. An expected flag of this or a Telegram verb given with no value, or with one it cannot read, is refused before anything is written. Without the flag the key is written whatever it holds, as before; Settings → Assistant always passes it for the deadline and the tiers. |
| `config set-chat-model <provider> <model>` | Write `chat.provider` and `chat.model` together, as one choice, in one locked edit of `config.json` through the same validator as `config set`, so a new chat session never starts on the new provider with the old model. `""` for a name is not chosen; a model needs its provider (Settings → Assistant also refuses a provider without a model). An invalid pair is refused by name, exits 1, and neither key is written. This applies immediately: the assistant chat starts its next new chat session on the pair, with no restart; a session already open keeps its model. `--expected-provider <provider> --expected-model <model>` (both or neither; `""` for not chosen) name the pair you read: when the stored pair differs, the write is refused inside the lock with `Not saved (stale): …`, exit 1, and nothing is written. Settings → Assistant saves the chat model this way. |
| `config show [--json]` | Print the assistant's settings as it loads `config.json`: the file's path (or that the defaults apply), `deadlineSeconds`, `relayDesktopSessions`, the switches (and which of them an environment variable decides), `tiers.triage`, `tiers.judgement`, the breaker, the Telegram chat id, allowed user ids and topic name (`(not set)` / `(default)` when absent), `chat.provider` and `chat.model` (`(not chosen)` when absent), and `digest.enabled` and `digest.time`. It never prints the bot token, which is not in `config.json`. A file the assistant would refuse is reported with its reason and exit 1; one that cannot be read, with exit 2. `--json` prints `{ schemaVersion: 1, outcome: "ok", path, source, config: { deadlineSeconds, relayDesktopSessions, switches, switchesFromEnv, tiers, breaker, telegram: { chatId, allowedUserIds, topicName }, chat: { provider, model }, digest: { enabled, time } } }` (`chatId`, `topicName`, `provider` and `model` `null`, `allowedUserIds` `[]` when not set), or `{ schemaVersion: 1, outcome, path, detail }` on failure. |
| `rights show [--json]` | Print the rights file: its path, `revision`, the default, the per-class and per-project rights, and the floor classes. With no file, every class is `suggest-only`. It also says what the assistant answers itself in work you ask for in Telegram: in Ask, requests that risk nothing, unless the file names their class `never` or `suggest-only`. In Trust and Auto only `never` brings such work to you. A file the assistant would refuse (a write bit, invalid content) is reported with exit 1; one that cannot be read, with exit 2. `--json` prints `{ schemaVersion: 1, outcome: "ok", path, source, revision, rightsVersion, floorClasses, rights }`, or `{ schemaVersion: 1, outcome, path, detail }` on failure. |
| `rights set` | Replace the rights file with the JSON document read from standard input (`keryx assistant rights set < rights.json`). An agent's `shell_exec` of it asks in every mode. The document is checked by the assistant's own loader rules: one that sets a floor class or `"default"` to `"answer"` is refused, naming the class, and nothing is written. An accepted file is written read-only (mode `0444`, replacing the old read-only file in one step) with `revision` one above the previous file's; any `revision` in the input, whatever its value, is replaced. The running assistant reads it on its next request, but an assistant process started before keryx was upgraded to this version refuses the `revision` key, so restart it (the success message says so). If the file is renamed into place and then fails the read-back, the message is `Rights written but not verified: …` (the file is on disk; run `rights show`), not `Nothing was written`; the assistant itself never writes this file. Unparseable input exits 2, a refusal 1. `--expected-revision <n>` makes the write conditional: `n` is the `revision` you read (`rights show --json`; `0` when it is `null`, no file yet). When the file is at another revision, another editor saved since, and the write is refused inside the writer's lock with `Rights not saved (stale): …`, exit 1, and nothing is written. Without the flag the file is replaced whatever its revision, as before. Settings → Assistant always passes it. |
| `preferences list [--json]` | Print your preferences for the assistant chat (ADR-0006), each with its reason and the card you confirmed it on (where and when). One whose memory entry was changed, deprecated or lost since is listed as not used, without the text found there. `--json` prints `{ enabled, preferences: [{ id, text, why, source: { confirmedBy, card, where, at } }], unused: [{ id, why }] }`. There is no verb that saves one: the chat proposes it (`preference_save`) and only your yes on its card saves it. `KERYX_ASSISTANT_PREFERENCES=0` turns preferences off (default on). |
| `preferences remove <id>` | Take a preference out of use from the chat's next turn. Its memory entry stays, marked `deprecated`; a right tightened with it stays as it is. An agent's `shell_exec` of it asks in every mode. |
| `errands [list] [--json]` | List the assistant chat's errands (ADR-0006): id, state (`active`, `paused` with the reason, `done`, `failed`, `cancelled`), name, goal, spend limit, sessions and last activity. An errand file that cannot be read is named, and the others are still listed. Works with errands off too, and says so. |
| `errands show <id> [--json]` | Print one errand: goal, where you confirmed it, its sessions and whether each is still working, flows, notes, spend and how it ended. `outside: true` marks a note or an end the chat wrote after reading text from outside. |
| `errands start "<name>" "<goal>" [--limit <usd>]` | Start an errand yourself, without the chat's card. The name is one line of at most 80 characters, the goal of at most 900; hidden characters and anything that looks like a secret are refused. It starts with the limit of `limits set --per-errand`, or with the one of `--limit`, which limits have to be on for (`KERYX_ASSISTANT_LIMITS`, on by default). Refused with `KERYX_ASSISTANT_ERRANDS=0`. Only at a terminal; an agent's `shell_exec` of it asks in every mode. |
| `errands limit <id> <usd>\|none` | Give an open errand another spend limit, or none. A paused errand is active again; one whose spend is at the new limit too is paused at the assistant's next look. It does not tell the chat: say there that it can go on. Only at a terminal; an agent's `shell_exec` of it asks in every mode. |
| `errands cancel <id> [--reason "<why>"]` | End an errand. The running assistant sends its one report. The sessions that worked for it are not stopped. Only at a terminal; an agent's `shell_exec` of it asks in every mode. |
| `attach` | Connect standard input and output, speaking ACP, to the assistant chat the assistant runs itself while `switches.service` is on (the default) (its socket is `assistant/service.sock` in the keryx data folder). Keryx Desktop starts it instead of `keryx acp --profile assistant` while that service runs. Detaching ends nothing: the chat keeps running and answering Telegram. Exits 1 with a message when no service listens. |
| `projects` | The assistant's project address book (ADR-0005): the keryx projects on this machine, meaning folders that hold `.metaproject/index.md`, found in the project registry, Keryx Desktop's project list, the remote session registry and the `roots` in `<config dir>/assistant/projects.json` (searched two levels deep; none by default). Each has the `@handle` the assistant chat knows it by: its name in lowercase, or `parent/name` when two projects share a name; `aliases` in `projects.json` pins a handle. The text output lists handle, folder and sources (`registry`, `desktop`, `sessions`, `root`, with `alias`, `worktree` and `stale` marks), then how many folders were left out and any warnings. With no book yet, or with `--refresh`, it builds the book itself and writes `<config dir>/assistant/address-book.json`; with `switches.addressBook` on (the default) the running assistant keeps that file up to date. `--json` prints the stored book: `{ schemaVersion: 1, refreshedAt, projects: [{ handle, name, path, sources, alias?, worktree?, stale? }], skipped, warnings }`. A stored book it cannot read exits 1 and names `--refresh`. |
| `digest` | Print the daily digest of the last 24 hours: what waits on you (oldest first), what failed (failed, blocked or refused scheduled runs, and requests that expired), which project or journal could not be read, what ran (scheduled runs by project, sessions the assistant drives, how many shell commands its chat ran), one line for each project's own digest with its delivery, and the spend: the assistant total in the words of `keryx assistant spend` for the same time, with "incomplete" when part of the ledger could not be read (`spend: not tracked yet` when nothing was recorded and `KERYX_SPEND_LEDGER` is off). Text a project or a session wrote is shown as in a schedule's notification: secrets scrubbed, links defanged, cut to length, with the paths of your home and project folders shortened. A request of an app or terminal session shows its text and project only when `relayDesktopSessions` is on and that request was sent to Telegram when it was asked; otherwise (the setting off, `KERYX_ASSISTANT=0` in the app, or the assistant not running at the time) it is only counted. With the setting off the sessions the assistant drives are only counted too. Scheduled runs name their project whatever the setting is. It sends nothing. On a day with nothing to report it says only that; `--now` prints the digest anyway. `--send` also posts what it printed to the assistant's Telegram topic, and exits 1 when it could not. The running assistant sends a digest by itself once a day at `digest.time`, covering the time since its last one (a week at most), or late when it was off at that time; it sends nothing on a day with nothing to report or with `digest.enabled` off. It names a damaged journal line once, and still lists what can be read; a source it cannot read at all stays named, but is a reason to send a digest only the first time. What this command prints or sends never replaces it. |
| `run` | The foreground loop `start` spawns. Not meant to be typed: it stops on `SIGTERM` or `SIGINT`, and removes its lock and pid files on the way out. |
| `--json` | With `status` or `pending`: print the same JSON the Shell `/assistant` command and the Desktop panel render. With `config show` and `rights show`: the views described above. |

`status --json` prints one object: `running`, `pid`, `telegram` (`"not-configured"`,
`"configured"`, or `{ "lastError": { "kind", "host" } }`), `tokenSet` (whether the
bot token file holds a usable token: `true` or `false`, never the token), `chatId`
(the Telegram chat id saved in `config.json`, from the moment it is saved and before
the token too; `null` when none is saved or the file cannot be used), `sourcesCovered`,
`sessions` (`sessionId`, `name`, `project`, `source`, `pendingCount`),
`projects` (every registered project and every live session's project, raw and
sorted: the exact keys a per-project rights override matches, unlike the
redacted and clipped `sessions[].project`; `null` when the project registry
could not be read), `chatService` (the assistant chat the background process hosts
with `switches.service` on: `state`, `restarts`, `lastExit` and `attached`, the
number of apps showing it; `null` when Keryx Desktop runs the chat) and `pending`. The plain-text `status` shows the chat id as `Telegram chat: <id>` or
`Telegram chat: (not set)`. `pending --json` prints the `pending` array: `id`, `sessionId`,
`project`, `class`, `kind`, `tool`, `raisedAt`, `status`. Neither carries a
token, a Telegram user id or the arguments of a request. `config show` does print
the allowed Telegram user ids: it is the operator's own view of `config.json`.

The assistant's own chat (`keryx acp --profile assistant`) relays an approval to
Telegram only while a running assistant reports its Telegram loop active. A
token or chat saved after `start` is picked up on the next poll, with no restart;
until then, and while the loop's lock is held elsewhere or Telegram reports a
conflict, the chat card alone decides.

The Telegram message of a request starts with the project's folder name and the
session title, then the command, path or question, the reason you are asked and
any suggested answer, and last the class and full path. Once the request is
closed — answered, expired, or settled in the session — the assistant edits it
down to one line with the outcome and no buttons.

In `keryx shell`, `/assistant` prints the same status and `/assistant pending`
the same list. Starting, stopping, revoking, the Telegram setup, `config set`
and the rights file stay in the CLI.

---

## governance

One report over what is already recorded — spend, confirmations, signatures
and gate outcomes, unified across flows and (optionally) across projects.
Read-only: it never re-runs a gate, never calls a model or a network service,
and the only files it writes are its own report artifacts. A figure nobody
recorded is reported as "not recorded", never as zero — the same rule
`keryx review budget`'s `spend_status: not-recorded` and `keryx trigger
status`'s `cost: not recorded (<reason>)` already follow.

```
keryx governance report [--flow <id>] [--owner <name>] [--since <iso>] [--until <iso>] [--all-projects] [--json]
keryx governance show [--json]
```

| Subcommand | Description |
|---|---|
| `report` | Build the report from what is on disk right now, write `.metaproject/data/governance/artifacts/latest.md` and `latest.json`, and print it. |
| `show` | Reprint the most recently written report without regenerating it. Prints "No governance report yet" if `report` has never run. |
| `--flow <id>` | Narrow to one flow, by its bare id (e.g. `291`). |
| `--owner <name>` | Narrow to flows whose owner's identity value matches exactly. A flow with no owner set is excluded. |
| `--since <iso>` / `--until <iso>` | Narrow to flows whose own `updatedAt` falls in the range, and trigger runs whose own `at` falls in the range. |
| `--all-projects` | Also cover every project in the user-global registry (`keryx projects`), not only the current one. A registered project whose path is missing or unreadable is listed with a `state: "skipped"` reason instead of failing the whole report. |
| `--json` | Print the report as JSON instead of markdown. |

### What it reads, and what it never does

Per flow (`.metaproject/flows/<id>/flow.json` and its `reviews/*/manifest.json`):

- **Review-round spend** (input tokens, output tokens, USD), summed across
  every round's `manifest.json` `cost` field. A figure is a number only when
  at least one round reported it; a flow with partial coverage (some rounds
  recorded cost, some did not) reports the sum together with a
  `rounds_with_cost`/`rounds_total` count, never silently dropping the gap.
- **Confirmations and signatures** — who confirmed each acceptance criterion
  and who signed completion, joined from `acConfirmed` and `signatures`
, with each identity's basis (`stated`, `derived`, `unknown`)
  shown beside the name. A `derived`/`unknown` identity is never presented as
  a verified confirmation. A flow with no `signatures` field at all — every
  flow completed before flow 289 — reports `confirmations: not recorded
  (predates signing)`.
- **Gate outcomes** — every `flow complete` attempt's gate results (pass,
  fail, skipped), from `FlowState.completionAttempts`. Absent on
  every completion attempt made before flow 291, which reports `gate
  outcomes: not recorded` rather than inferring anything.
- **Summary and effect**, from `description.md` and the task list,
  with no model. `summary:` is the first sentence of `## Expected Outcome`
  (else `## Problem`), tasks done of all, and the tasks still open. `effect:`
  is the first bullet of `## Outcome criteria` (with `(+N more)` when there are
  more) — the same parser `keryx product index` uses. `effect: not stated`
  names why: no such section, only the template hint, or `description.md`
  unreadable. In `latest.json` they are `summary` and `effect`; a report stored
  before them reads `not recorded` for both.
- **Closure and local storage.** A closed flow is never counted as done. The
  project's list starts with `closed (not done): <n>`, split by kind, and the
  flow has a `closure:` line with its kind, time and reason. A flow created with
  `flow.package_storage: "local"` has the line `package storage: local
  (folder-committed gate skipped)`, and the project counts such flows. In
  `latest.json` they are `closure` (`kind`, `reason`, `closedAt`) and
  `localStorage: true`; a flow without them has neither field.

Per project (`.metaproject/data/trigger/runs.jsonl`):

- **Trigger spend** — USD summed over every fired-trigger run whose cost was
  recorded, plus the count of CLOSED runs whose cost was not recorded (never
  folded into the sum as `$0`), plus — since flow 300 — the open spend
  reservations (`openReservations`, `openReservedUsd` in the JSON; "N open
  reservation(s) totaling $X (reserved, not spent …)" in the markdown). An open
  reservation is a run whose dispatch reserved spend and has no closing record
  and no `keryx trigger resolve` yet; it counts in `runsTotal` ("M run(s) total
  (K open)") but never in the not-recorded count and never in `spentUsd` — the
  same name and the same rule the per-flow "Open reservations" below use. An
  operator's `reservation-resolved` is the killed run's closing record, and
  belongs to the flow the reservation was opened for. This is the project's TRUE total, project-wide across
  every trigger and every action kind, whether or not the run named a flow.
  `attributedToFlowsUsd` says how much of that total is ALSO shown under a
  flow's own "Dispatch runs" section below (`spentUsd` there); it is a SUBSET
  of the project total, never an amount on top of it — **do not add the
  project's `spentUsd` to any flow's `dispatch.spend.spentUsd`, that
  double-counts every dispatch dollar.** The markdown says so in place, with
  "of which $X is shown under flows below (not additive)". An absent ledger
  reports a demonstrated `$0` (nothing has ever fired); an unreadable one
  reports `not recorded` with the reason.
- **Policy decisions** — an INTERACTIVE session's own allow/ask/deny decisions
  have no durable record in this build, so this section always reads `not
  recorded` with that reason. An UNATTENDED dispatch run is different: flow 290
  records every such run's denials, and this report reads them — see "Dispatch
  runs" below, not this line.

Per flow, also from `runs.jsonl`:

- **Dispatch runs** — every unattended `flow-next` dispatch run that named
  this flow (`TriggerDispatchRecord.flow`), joined by `runId`: the trigger,
  the time, the outcome (`ok`, `failed`, `flow-closed`, `dispatch-refused`, `budget-refused`,
  or an operator's `reservation-resolved`), the cost, and every call its
  unattended approval gate denied — the tool and the reason, timed by the
  run's own `at`. Spend is summed only over these CLOSED runs, the same
  "never folded into `$0`" rule trigger spend keeps. This `spentUsd` is
  **included in** the project's trigger spend above, not additional to it —
  `includedInProjectTriggerSpend: true` in the JSON, and the markdown line
  says "(included in the project's trigger spend above — not additive)".
- **Open reservations** — a spend reservation this flow's dispatch opened
  (`keryx trigger run`, before its first model call) that no closing record —
  and no `keryx trigger resolve` — has closed yet: a killed run. Shown as
  "reserved, not spent", on its own line, never added into the spend figure
  above. A reservation recorded before this change carries no flow reference
  and stays out of every flow's section — it is still counted at the
  project-wide trigger-spend line, as an open reservation.
- A report-only `flow-next` entry (no `dispatch` block — it only reports the
  next task, no model call) writes no `dispatch` record at all, so it never
  appears in either list here; it is still counted at the project-wide
  trigger-spend line, exactly as before this change.

The report never re-runs `flow complete`, `review ingest`/`budget`, `health
run`, or any security scan, and never calls a model or a network service. The
only files a run writes are its own two artifacts, below.

### Artifacts

`report` writes both files on every run, following the same convention
`keryx health run` uses:

- `.metaproject/data/governance/artifacts/latest.md` — the human-readable
  report, the same text printed to the terminal.
- `.metaproject/data/governance/artifacts/latest.json` — schema-versioned
  (`schemaVersion: 1`), machine-readable. `show`'s reader is shape-guarded: a
  missing or malformed stored file is treated as "no report yet", never a
  crash and never silently read as an empty-but-valid report.

---

## product

The product's intent as a derived index, and the list of intents that were
closed in code and never looked at again. Two commands and nothing else.
Read-only over the project: it reads `.metaproject/flows/*/` and
`docs/requirements/*/`, writes one file of its own, calls no model and no
network service, and gates nothing. No other keryx command calls it and no flow
transition waits on it.

```
keryx product index [--json]
keryx product open [--json]
```

| Subcommand | Description |
|---|---|
| `index` | Read every flow directory and every requirements package into one intent index at `.metaproject/data/product/index.json`, and print a summary with the count of entries that state no intent. Deterministic: the same corpus gives byte-identical output, and the body carries no timestamp. |
| `open` | List the intents that are closed in code and have no recorded observation. Each row names the flow and its outcome criterion, or the literal text `not measured — no instrument stated`. |
| `--json` | Print the index summary, or the open report, as JSON. |

An intent is the Problem or Expected Outcome sentence of a flow (or the
outcome criteria of a requirements package), with its acceptance criteria read
through the same `[verify: ...]` kinds `keryx flow` uses, its status and its
close date. A flow whose description states no intent, only scaffold
placeholders, is counted as having none; it is not an error.

The `open` header separates three cases, so a number is never mistaken for an
answer:

```
intents closed in code, never checked for effect: N of M
  no outcome criterion stated: a
  criterion stated, never observed: b
  observed: c (helped h, no effect n, harmed m, inconclusive i)
```

A flow's outcome criterion is written in a `## Outcome criteria` section of its
`description.md`; `keryx flow init` leaves that slot in the template, and an
untouched hint is not a declared criterion. `not measured — <reason>` states
that there is no instrument. An observation is a line at column 0 of the flow's
`journal.md`:

```
outcome-observed: <verdict> — <note>
```

`<verdict>` is exactly one of `helped`, `no-effect`, `harmed`, `inconclusive`.
A requirements package records the same in an `## Outcome observations` section
of its README.md, as `- <verdict> — <note>`; it is stored and read only, and the
package stays in the open list. `index` reads a flow's line, and that flow
leaves the `open` list. A malformed line is a failure that names the flow or
package: `index` lists it and exits non-zero, and the flow stays in the `open`
list, which shows the failure count. Nothing writes the line for you and
nothing gates on it. The index stores a content fingerprint of the flows and requirements
it was read from. When the index is missing or unreadable, or the fingerprint no
longer matches the tree, `open` exits non-zero and names `keryx product index`
instead of answering from stale data. Only content counts, not file times: a
restored or replaced directory is caught, and a bare `touch` is not.

The index is disposable. `.metaproject/data/product/` can be deleted at any time
and `keryx product index` rebuilds an equivalent one. In the TUI, `/product` shows the same
header and rows.

Each entry also prints `outcome author:` — `agent`, `human`, or `unknown` for a
flow that never recorded it (see [the outcome author](#the-outcome-author)). The
index stores it as an optional field, so an index written before it existed stays
valid; it labels the sample for G1a and gates nothing.

---

## hooks

```
keryx hooks list [--json]
keryx hooks validate [--json] [--ci]
keryx hooks test <id> [--event <name>] [--payload-file <path>] [--json] [--profile <id>]
keryx hooks enable <id> [--user]
keryx hooks trust [--yes]
keryx hooks untrust
keryx hooks disable <id> [--user] [--acknowledge-gate-risk]
```

Project command hooks run only after `keryx hooks trust`; changing the file
revokes trust. A project file cannot disable a built-in gate; `--user
--acknowledge-gate-risk` can.

The CLI over `keryx shell`'s lifecycle hook runtime (W6): ten named events
(`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
`PostToolUseFailure`, `PreCompact`, `Stop`, `SubagentStart`, `SubagentStop`,
`SessionEnd`), a config-file pair merged over Keryx's five built-in
registrations: **built-in < user (`~/.keryx/hooks.json`) < project
(`.metaproject/hooks.json`, version-controlled, highest precedence)**.

| Subcommand | Description |
|---|---|
| `list` | Print the merged, resolved registration set — id, event(s), matcher, class, scope, enabled, appliesToChildAgents, timeoutMs, and the command/argv or `builtin` name. A built-in registered on several events (e.g. `keryx.learning-observer`) is one row with an `events` array. With no config files present, exactly the five built-ins (`keryx.ctx-guard`, `keryx.security-check-input`, `keryx.security-check-output`, `keryx.learning-observer`, `keryx.impact-evidence`), all `enabled: true`. A config error prints diagnostics and exits non-zero. |
| `validate` | Validate both `.metaproject/hooks.json` and `~/.keryx/hooks.json` against `hook-config.schema.json`: schema conformance, a project/user id colliding with a built-in (`hook-id-collides-with-builtin`), a duplicate id, and — best-effort, no execution — that each hook command's `argv[0]` resolves (an absolute path exists, or is found on `PATH`; `keryx` always resolves). An unresolved `argv[0]` is a warning, never a reason to fail. Exit is non-zero on any diagnostic; `--ci` is accepted for a machine-friendly pipeline invocation and changes no exit-code semantics beyond what `--json` already gives. |
| `test <id>` | Run one registered hook once, through the real runner (`createRealHookRunner`), against a synthetic payload for its event — or the JSON in `--payload-file` — and report its decision (parsed through the same codec the runtime uses), exit code, stdout/stderr (truncated), duration, failure class, and what the failure-semantics effect would be under `--profile` (default `monitored-trusted-local`). The two in-process built-ins (`keryx.learning-observer`, `keryx.impact-evidence`) report their port's result instead of a process exit code. `--event <name>` picks which event to run under when the id is registered on more than one (e.g. the observer). Exit is `0` whenever the hook ran — even when it denied, timed out or crashed — and non-zero only when the id is unknown or the config fails to load. |
| `enable <id>` / `disable <id>` | Flip a registration's enabled state in the project file by default, or `~/.keryx/hooks.json` with `--user`, creating it with `{schemaVersion:"1.0.0", hooks:{}}` if absent. For a built-in id: `disable` writes a disable-only override (`{id, enabled:false}`) into every event list the built-in is registered on, and `enable` removes exactly that Keryx-managed override — refusing (non-zero, no write) if the override present is not one `_keryxManaged.managedHookIds` records, since that means a person wrote it by hand. For a project/user hook defined in that file: `disable`/`enable` flips its own `enabled` field, without deleting or reordering any other entry. Every write is atomic (temp file + rename) and the resulting document is re-validated against the schema before it lands — an invalid result is refused with nothing written. Unknown id: non-zero, nothing written. |

### `_keryxManaged`

`hooks enable`/`disable` record what THEY added or changed in
`_keryxManaged: {tool: "keryx", version: <cli version>, managedHookIds: [...]}`,
so a later call — or a person reading the file — can tell a Keryx-written
entry from a hand-authored one and never silently overwrites the latter. This
is the same discipline as the host-config installers `keryx orient
install-hook`/`keryx security hooks install` already use for the Claude settings
file (`.claude/settings.local.json` by default) and friends, applied to Keryx's own two files.

---

## bundle

```
keryx bundle export --scope <project|team|user> [--include <glob>]... [--kind <k,...>] [--id <id>] [--target-harness <h,...>] <out> [--json]
keryx bundle import <bundle> [--target-scope <scope>] [--render-for <h,...>] [--force <path>]... [--allow-hooks] [--dry-run] [--json]
keryx bundle import <catalog-dir> --external [--dry-run] [--json]
keryx bundle inspect <bundle> [--target-scope <scope>] [--json]
keryx bundle verify <bundle> [--json]
keryx bundle verify --external-imports [--json]
keryx bundle uninstall <bundleId> --target-scope <scope> [--dry-run] [--json]
```

Move skills, rules, agents, memory entries,
learned patterns and hook config between scopes and machines as a single
sha256-content-addressed, manifest-described bundle — a directory (with
`bundle.json` at its root) or a deterministic `.tar.gz`. This command never
prints file contents, only paths/sha256/counts, and every write goes through
one lifecycle: **plan -> W8 audit -> apply**, all-or-nothing. A refusal at any
stage means zero bytes were written; `applyBundlePlan` itself re-checks every
target's checksum immediately before writing (a TOCTOU guard) and rolls back
every write it already made if any single one fails.

**Scope roots.** `project`/`team` share `.metaproject/` at the project root
(`team` is a labeling discipline over the same tree, not a separate
directory); `user` resolves to `~/.keryx/` (`KERYX_HOME`, or an explicit
`--home-dir`-style override in tests, wins over the real home directory —
the same resolution `keryx hooks` uses for `~/.keryx/hooks.json`).

| Subcommand | Description |
|---|---|
| `export` | Collect every matching skill/rule/agent/memory-entry/learned-pattern/hook-config under `--scope`'s root, filtered by `--include` glob(s) and/or `--kind`, and write a bundle to `<out>` (a `.tar.gz`/`.tgz` path, or an empty/absent directory). `--id` overrides the default deterministic `bundleId`: for `project`/`team` with a git remote, a hash of that remote's normalized identity (`keryx-<scope>-<hash>`); for `user` scope, or `project`/`team` with no remote, a hash of the export's own sorted `path\tsha256` content list instead — so two unrelated exports never collide on id, and the same content always reproduces the same id. Because that default id changes whenever content changes, re-exporting the SAME logical bundle across its lifetime should pass the SAME `--id` every time (persist it alongside the bundle) — that is what keeps `bundle import`'s ownership tracking (see `import` below) recognizing a re-export as an update from the same bundle rather than a takeover requiring `--force`. `--target-harness` records advisory harness ids in the manifest's `compat.targetHarnesses`, checked back against the capability matrix by `bundle inspect`. Refuses (no bytes written) on any invalid `hook-config`/`learned-pattern` content, an unparseable agent frontmatter, a source file/directory name that is not portable (`path-escape` — ASCII letters/digits/`.`/`_`/`-` only, no leading `.`), a match set of zero entries (`empty-bundle`), or an `<out>` that already exists non-empty. |
| `import` | **Plan**: verify every entry's checksum against the bundle first (any mismatch refuses before anything else runs). An entry whose `scope` differs from the bundle's own `provenance.sourceScope` is refused (`scope-mismatch`) unless `--target-scope` is passed, so a bundle cannot silently write into a different scope than the one it claims to be from — e.g. a "project" bundle smuggling a `scope: user` `hooks.json` into `~/.keryx/`. A `hook-config` entry additionally requires `--allow-hooks`, or it is refused (`hooks-require-opt-in`). Each surviving entry is then diffed against the target scope's disk state and applied-state ledger into a bucket — `new`, `identical`, `update` (Keryx wrote the current bytes last time, AND this same bundleId owns that ledger record), or `conflict` (the current bytes match neither the incoming nor the ledger — a hand edit, an unmanaged pre-existing file, or content unchanged since a DIFFERENT bundleId last wrote it — `owned-by-other-bundle`, so one bundle can never silently take over a file another bundle still owns). Ownership is not decided by a matching `bundleId` alone — a hand-crafted bundle can declare any `bundleId` string it likes. When the ledger record for a target carries a `provenance.sourceProject` (recorded from the bundle that last wrote it) and this import's own manifest `provenance.sourceProject` differs from it — including either side simply lacking the field while the other has one — the target is `owned-by-other-bundle` too, even though the `bundleId` itself matches. `sourceProject` is trust-on-first-use, not a forgery barrier: it is a plain sha256 hash of the source project's normalized git remote identity, computed at export time, carried in cleartext in every `bundle.json`, and reproducible by anyone who knows (or can guess) that remote — a hand-crafted bundle can trivially populate it to match a prior record. What it protects against is *accidental* cross-project clobbering — two unrelated projects that happen to reuse the same `bundleId` — not a deliberate attacker who has seen an exported bundle or knows the source repository's remote. When NEITHER the recorded entry NOR the incoming manifest has ever declared a `sourceProject` (no git remote at either bundle's export time), the two cannot be distinguished this way and the plain `bundleId` match alone decides `update` vs `new` — this is the same trust-on-first-use: the FIRST bundle to write a path under a given `bundleId` is trusted, and Keryx has no way to later prove a same-`bundleId` re-import (with or without a matching `sourceProject`) is the same producer rather than a spoof. A `conflict` entry blocks the whole import unless its `targetRelative` or `displayId` (`scope:path`) is named in `--force`; forcing an `owned-by-other-bundle` conflict transfers ownership of that path to this import's `bundleId` (recorded in the ledger, and printed with its `(owned-by-other-bundle)` reason). Every such forced takeover is also reported as its own `transferred` entry — `{displayId, from: <previous bundleId>, fromSourceProject?: <previous sourceProject>}` in `--json`, a `transferred <path> from <bundleId>` line in human output — not merged into an ordinary `written`/`+` line. `--target-scope` retargets every entry to one scope, EXCEPT a `learned-pattern`, whose scope is immutable: a `project`-scope pattern may only import at `project` or `team` scope, a `user`-scope pattern only at `user` scope (any other target refuses `learned-pattern-scope`); every imported pattern is also rewritten to `status: "candidate"` regardless of what it carried in the bundle (`keryx learn accept` is the only command that may mark one `accepted`). `--dry-run` prints the plan grouped by kind, with each entry's bucket, and stops — no audit, no write, exit `0` only when the plan itself has no unresolved refusal. Otherwise: **W8 audit** stages every entry that would be written into a temp dir and runs `runHarnessAudit`'s `imported-bundles` surface; a `high`/`critical` unsuppressed finding refuses the whole import. **Apply**: atomic per-file writes (temp + rename) with a TOCTOU re-check (checksum and symlink chain) and full rollback — files, directories `mkdir -p` created, and a newly-created private-dir `.gitignore` — on any single write or ledger-update failure. Updates the target scope's applied-state ledger (`.metaproject/data/bundles/applied-state.json` or `~/.keryx/bundles/applied-state.json`) for every WRITTEN entry unconditionally, and for an `identical` entry only when the ledger already records that exact path as owned by this same `bundleId` AND `sourceProject` — an `identical` match against a user's own pre-existing file, against a file another bundle's ledger record already owns, or against a same-`bundleId` record whose `sourceProject` differs (including one side omitting it), is left completely untouched, so this bundle's own later `uninstall` cannot delete a file it never wrote, and identical bytes alone can never relabel or erase a recorded `sourceProject`. After a successful apply that wrote at least one `rule` entry into project scope, renders the canonical rules library into `--render-for`'s harnesses, or — when `--render-for` is omitted — every harness that already has the `rules-export` surface installed (`installedRulesExportHarnesses`); per-harness `installed`/`unchanged`/`failed`/`unsupported` is reported, and the command exits `1` (not `0`) if any harness's render failed even though the import itself wrote files. |
| `import --external` | Vets an Agent-Skills-standard catalog directory (`<catalog-dir>`, not a Keryx bundle) instead: a candidate is the directory itself or an immediate subdirectory holding a `SKILL.md`. Every regular file under a candidate is read once into an in-memory snapshot; that same snapshot is both hashed (for the registry) and audited — `SKILL.md` and every other markdown/text file are scanned for secrets, prompt-injection and auto-run directives, not just script files, and a markdown-only skill (with no script files at all) is accepted rather than rejected as inapplicable. Rejects a candidate containing a symlink anywhere, or that is itself a symlink (`symlink-refused`); with invalid frontmatter — `name` must match `^[a-z0-9]+(-[a-z0-9]+)*$` (≤64 chars) and `description` must be non-empty (≤1024 chars) — (`invalid-skill-frontmatter`); a name shared with another candidate in the same batch, where BOTH are rejected (`duplicate-name`) rather than the later one silently winning; a scout `use`/`fork` decision against the project's own skill catalog (`scout-duplicate`/`scout-overlap` — fail closed; author a fork through the normal path instead); a name already recorded with different file hashes (`already-imported`); or a failing/inapplicable W8 audit (`audit-failed`/`audit-not-applicable`). An accepted candidate is recorded **by reference only** in `~/.keryx/skills/external-imports.json` (source directory + per-file sha256, plus an HMAC integrity tag keyed by a per-user secret at `~/.keryx/skills/.external-imports.key`) — no skill file is ever copied into `.metaproject/skills/`, `~/.keryx/skills/<name>/`, or any bundle. Reading the registry recomputes and checks that HMAC, and also refuses a case-variant sibling file (e.g. `External-Imports.json` next to `external-imports.json`) — both fail closed as `corrupt-external-imports-registry`, so a bundle cannot plant a forged, "pre-vetted" registry directly. `--dry-run` vets and prints without recording. Exit `1` only when every candidate was rejected. |
| `inspect` | Read-only: verifies the bundle and runs the same plan diff `import` would (against `--target-scope`, or each entry's own recorded scope), without writing anything — no ledger touch, no temp files, no audit. Also warns, per `compat.targetHarnesses`, when the capability matrix does not report that harness `native`/`adapter` (advisory only). |
| `verify` | Recomputes every `contents[].sha256`/`sizeBytes` in the manifest against the bundle's actual bytes; reports any file present in the bundle but not listed in the manifest (`unlisted`) too. Exit `0` only when every entry is `ok` and nothing is unlisted. |
| `verify --external-imports` | Re-checks every entry in `~/.keryx/skills/external-imports.json` (after the same HMAC integrity/case-variant checks `import --external` applies on read) against its live source: `unresolvable` (the source directory or a recorded file is gone), `checksum-mismatch` (a recorded file's bytes changed upstream), or `unlisted-file` (a file now present under the source that was not part of the recorded set) — each a distinct status, never folded into a generic failure. |
| `uninstall` | Removes only the files `<bundleId>`'s applied-state ledger for `--target-scope` records AND whose current sha256 still equals what Keryx last wrote — a file a person has since hand-edited is left in place and reported `kept` (reason `user-modified`), never overwritten or deleted. Every ledger key is re-validated (path normalization, containment under the scope root, and a symlink-chain check) before it is read or unlinked, so a tampered or corrupt ledger entry refuses (`corrupt-ledger`) instead of deleting outside the scope root. Removes now-empty parent directories up to (not including) the scope's fixed kind roots (`skills/`, `rules/`, `agents/`, `memory/`, `learning/`, `data/learning/`). `--dry-run` reports `removed`/`kept`/`missing` without writing; the ledger is updated only on a real run. |

`--json` on any subcommand prints a structured result matching the table
above, with a fixed, subcommand-specific set and order of top-level fields —
NOT alphabetically key-sorted — but stable (the same fields, in the same
order, for a given subcommand and outcome). A usage error (a missing
required flag, or an invalid `--scope`/`--target-scope`/`--kind` value) exits
`2` with a one-line reason on stderr, independent of `--json`. Every other
refusal from bundle export/import/inspect/verify/uninstall (checksum
mismatch, unresolved conflict, audit failure, a private-dir `.gitignore`
conflict, a scope mismatch, an unrecorded hook-config opt-in, a corrupt
ledger, …) is one of `src/bundle/types.ts`'s named `BUNDLE_REFUSAL` reasons
and exits `1`. `import --external`/`verify --external-imports` use one
additional reason outside that set, `corrupt-external-imports-registry`,
for a tampered, unverifiable, or case-shadowed external-imports registry.

---

## learn

```
keryx learn observe [--hook claude]
keryx learn extract [--domain <d>] [--since <YYYY-MM-DD>] [--json]
keryx learn list [--status <s>] [--domain <d>] [--scope <s>] [--json]
keryx learn review [<id>] [--scope <s>]
keryx learn accept <id> [--scope user] [--refresh]
keryx learn reject <id> [--scope user]
keryx learn apply <id> --skill <module/name> [--dry-run]
keryx learn promote <id>
keryx learn graduate [--domain <d>]
keryx learn graduate apply <proposal-id>
keryx learn prune [--dry-run] [--json]
keryx learn probe <id> --task <task-id> [--task-set <path>] [--runs <n>] [--model <id>] [--provider <name>] [--max-usd <n>] [--dry-run] [--json]
```

The self-learning loop's consent CLI: passive observation
(`observe`), deterministic extraction (`extract`) into `status: candidate`
`learned-pattern` records, human review and consent (`review`/`accept`/
`reject`), and the bounded paths onward from an accepted record (`apply`,
`promote`, `graduate`).

| Subcommand | Description |
|---|---|
| `observe --hook claude` | Reads one host-hook payload from stdin (bounded), maps it to the same observation-event shape the built-in `keryx.learning-observer` hook writes, and appends it under `.metaproject/data/learning/observations/<date>.jsonl`. Always exits `0` and prints nothing to stdout — invalid JSON on stdin is simply not written, never a failure. This is the command an opt-in Claude Code hook runs. |
| `observe` (no `--hook`) | Manual/offline use: reports today's observation file's line count. Nothing to flush — the writer is unbuffered. |
| `extract` | Runs the deterministic signals (repeated correction, reverted edit, failing→passing test, reviewer comments, health regression) — and, only when no deterministic signal fired and the capability is enabled, the optional model-backed extractor — over the observation window, creating or reinforcing `status: candidate` records. Also decays existing candidate/accepted records. Never writes `status: "accepted"`. |
| `list` | Lists records, filterable by `--status`, `--domain`, `--scope`. Also prints an integrity warning for any `accepted` record with no matching `accept` decision on record (`auditAcceptedRecords`). |
| `review [<id>]` | Prints one candidate (by id) or every candidate, with trigger, action, confidence, confidenceLevel and evidence references, for a human to read before deciding. |
| `accept <id>` | `status: candidate → accepted`. The ONLY command that produces `accepted` — refuses outside a real interactive terminal, with no bypass flag or environment variable. For a `scope: project` record, also writes (or, with `--refresh`, overwrites only the current project's) entry in `~/.keryx/learning/index.json` (see "Cross-project evidence" in the W3 spec). Never writes a skill, rule, agent or memory entry. |
| `reject <id>` | `status: candidate → rejected`. No terminal requirement. |
| `apply <id> --skill <module/name>` | For a `domain` other than `review-conventions`: renders the accepted record as a `LearningProposal` and applies it through the existing `applyLearningProposal` — still the only writer. |
| `promote <id>` | Promotes a `scope: project`, `status: accepted` record backed by `>=2` distinct project identities (each at indexed confidence `>=0.8`) to a new `scope: user`, `status: candidate` record. Interactive-only: refuses outside a terminal, with no bypass flag, and prompts you to type the pattern's id back to confirm. |
| `graduate [--domain <d>]` | Clusters accepted records by domain and trigger-keyword overlap and writes a graduation **proposal** — never a `SKILL.md`, agent definition, or rule file directly. |
| `graduate apply <proposal-id>` | Applies one graduation proposal. Interactive-only, same as `promote`: refuses outside a terminal, no bypass flag, and prompts you to type the proposal's id back to confirm. |
| `prune` | Deletes observation files more than 30 days past their own date, and expires `status: candidate` records past their `ttl.expiresAt` with no decision (`status: expired`). `--dry-run` reports without writing or deleting anything. |

`accept`, `promote` and `graduate apply` never take a `--yes`/`--force`/
`--non-interactive` flag: this mirrors `keryx schedule add`/`keryx flow
confirm`'s own rule that an action a human must consciously approve gets no
unattended path. None of the three is reachable through MCP — `src/mcp/
tools.ts` is a hand-curated allowlist and carries no entry for `learn`. Inside
`keryx shell` the agent calls `learn_accept`, `learn_promote` or `learn_graduate`
instead: the operator answers a card, and the record is stored with
`confirmedVia: tui-card` (TM-04).

---

## commands

The agent-facing command registry: each described keryx command as a
machine-readable descriptor, with the natural-language intents that resolve to
it. This is the surface `.metaproject/index.md` points an agent at so it can
pick the right command from a phrase instead of guessing, and it is the source
of truth the curated intent table in that file is derived from.

**Which verbs it covers, and which it does not.** The registry is *not* the full
CLI surface, and the difference is deliberate rather than incidental. A verb
earns a descriptor when it is a **single callable operation with a
machine-consumable result**. Verbs are excluded when they are:

- *interactive or long-running* — `shell`, `sessions`, `serve`, `harness`;
- *lifecycle rather than operation* — `init`, `update`, `rules`, `orient`,
  `sync`, `mcp`, `review`;
- *aimed at a human or a maintainer* — `dashboard`/`dash`, `standard`,
  `metrics`, `skills`;
- *held back behind a security boundary* — `workspace`, whose offline SAC
  registry mutation is intentionally local-CLI-only for now, because a
  descriptor makes a verb eligible for later remote/MCP projection;
- *the registry itself* — `commands`.

The exclusions are not a comment: `src/standard/command-registry.coverage.test.ts`
derives the verb list from `CLI_ROUTES` and fails when a new verb is neither
described nor excluded **with a stated reason**, because an exclusion without a
reason is indistinguishable from an oversight. The guard is verb-level; a new
subcommand inside an already-described verb is not detected, which that file
states rather than leaves to be discovered.

Consumers treat the registry as exhaustive over what it covers — the remote
maintenance surface projects it and refuses to invoke anything absent from it —
so a silent gap is a command an operator cannot reach.

```
keryx commands                        # Markdown registry
keryx commands --json                 # machine-readable descriptors (harness / MCP)
keryx commands --module <name>        # filter to one module
keryx commands --intent "<phrase>"    # resolve a phrase to the matching command(s)
keryx commands --intents              # the intent → command table
```

| Flag | Description |
|---|---|
| `--json` | Stable descriptor payload: module, command, summary, intents, arguments, output shape, whether it uses a model. |
| `--module <name>` | Restrict the output to one module. |
| `--intent "<phrase>"` | Print the best-matching command(s). Exits `1` when nothing matches, so a caller can branch on it. Combines with `--json`. |
| `--intents` | Emit the full intent → command table. |
| `--help`, `-h` | Print `commands` usage and exit. |

---

## dashboard (and `dash`)

Build or open the self-contained project admin dashboard, a single HTML file at
`.metaproject/keryx-dashboard.html` embedding health, graph, testing, wiki,
and memory snapshots.

```
keryx dashboard build      # rebuild the HTML, print its path
keryx dashboard open       # rebuild, then open in the default browser
keryx dash [build|open]    # bare `dash` defaults to `open`
```

| Subcommand | Description |
|---|---|
| `build` | Rebuild `keryx-dashboard.html` and print its relative path. |
| `open` | Rebuild then open the file (platform-aware: `open` / `start` / `xdg-open`). |

`dash` is a shortcut for `dashboard`; with no subcommand it defaults to `open`.
Requires an initialized workspace; an unknown subcommand exits `1`.

---

## gdgraph

Build a deterministic intra-project import/dependency graph and optionally enrich
it with tree-sitter symbols and resolved call edges. Structural queries operate
from persisted graph artifacts and degrade to the file graph when the symbol
layer is disabled or unavailable.

```
keryx gdgraph build
keryx gdgraph query <cycles|orphans>
keryx gdgraph find "<terms>"
keryx gdgraph symbol "<name>" [--impact] [--depth N]
keryx gdgraph symbols <enable|disable|status>
keryx gdgraph path "<A>" "<B>"
keryx gdgraph affected <file-or-symbol> [--depth N] [--ranked] [--json] [--data-dir <dir>]
keryx gdgraph repomap [--budget N] [--seed <path>...] [--changed]
keryx gdgraph context
keryx gdgraph assets list | verify [<id>] | pull <id>
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `build` | — | Scan the tree, build the graph, write JSONL storage + `summary.md`/`module-map.json`, print node/edge counts. Takes the project's maintenance lock (see [trigger](#trigger) → **Locking**): waits up to `KERYX_MAINTENANCE_LOCK_WAIT_MS` (default 120 s) when another keryx run holds it, then exits `75` naming the holder's pid. |
| `query cycles` | — | Print dependency cycles (`a -> b -> a`), or "No cycles found." |
| `query orphans` | — | Print modules with no resolved inbound or outbound edges. |
| `find "<terms>"` | — | Rank file paths and available symbols by concept/name match. Directs content searches to `ctx rg`. |
| `symbol "<name>"` | `--impact`, `--depth <N>` | Print exact definitions, callers, callees, and wiki pages that document the defining files. Loose matches across different symbol names require disambiguation. `--impact` adds transitive callers (default depth `3`). |
| `symbols` | `enable`, `disable`, or `status` | Toggle the tree-sitter capability in the manifest or report capability/symbol/call counts. Enabling is explicit and never downloads assets implicitly. |
| `path "<A>" "<B>"` | — | Resolve file or symbol endpoints and print the shortest path across import and call edges. |
| `affected <file-or-symbol>` | `--depth <N>`, `--ranked`, `--json` | Resolve a file or symbol, print dependencies/dependents, and optionally walk/rank the transitive blast radius. |
| `repomap` | `--budget <N>`, `--seed <path>...`, `--changed` | Write a token-budgeted repo map artifact. `--budget` caps the token estimate, `--seed` biases toward one or more paths (repeatable), and `--changed` seeds from locally changed files (`git diff --name-only HEAD`). |
| `context` | — | Emit the bounded graph portion of the turn-start orientation block, ending in a freshness line: `working tree clean`, or `N uncommitted code file(s) may not be reflected`. |
| `assets list \| verify [<id>] \| pull <id>` | — | Manage declared assets from `assets.lock.json`: `list` shows resolved/missing state, `verify` checks checksums (exit `1` on mismatch), `pull` fetches and verifies one asset (the only networked verb). |

Only the exact queries `cycles` and `orphans` are accepted; anything else exits
`1`. `affected` with no file argument prints usage and exits `1`.

**Freshness.** Every query answers from the last `build`, never from the working
tree, and a stale answer is shaped exactly like a fresh one. Adding, renaming,
deleting or moving a file invalidates the node set; adding or removing an import
invalidates the edge set, so `affected` under-reports. An edit inside a file with
unchanged imports leaves the file graph correct and the symbol layer stale.
Rebuild with `build` — before relying on an answer, not once per question — and
let the gdgraph post-commit hook cover the committed half. The full contract is
in `.metaproject/modules/gdgraph.md` (Freshness & Refresh).

---

## ctx

Token-aware wrapper that runs common developer commands and reads files, printing
a compact Markdown summary while persisting the full raw output under
`.metaproject/data/gdctx/`.

```
keryx ctx status
keryx ctx diff [git-diff-args...]
keryx ctx rg "<pattern>" [path]
keryx ctx read <file> [--mode outline|compact|full]
keryx ctx run [--raw] -- <command...>
keryx ctx show [latest|<name>] [--raw]
keryx ctx install-hook [--runtime <id|all>]
keryx ctx uninstall-hook [--runtime <id|all>]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `status` | — | Report metaproject/manifest/config/data presence and whether gdctx is enabled. |
| `diff` | git-diff args (e.g. `--staged`, `--stat`) | Run `git diff <args>` and summarize (files, risk hints, hunks, errors). |
| `rg` | `"<pattern>" [path]` | Run ripgrep and summarize top files + example matches. Requires ≥1 arg. |
| `read` | `<file>`, `--mode outline\|compact\|full` | Read and summarize a file. Default mode `compact`. |
| `run` | `[--raw] -- <command...>` | Run an arbitrary command after `--` and summarize its output. Errors if empty. `--raw` (before the `--`) streams stdout/stderr unmodified and returns the command's exit code, with no summary, redaction or artifact: use it for machine artifacts (`keryx ctx run --raw -- keryx review scope --json > scope.json`). |
| `show` | `[latest\|<name>]`, `--raw` | Print a saved artifact summary (`.md`), or the raw `.log` with `--raw`. |
| `install-hook` | `--runtime <id\|all>` | Install an opt-in routing guard that blocks broad raw search/read/diff commands and points the agent to the bounded `ctx` equivalent. |
| `uninstall-hook` | `--runtime <id\|all>` | Remove only the managed routing-guard integration for the selected runtime(s). |

---

## wiki

Manage the local, Markdown-on-disk project knowledge base under
`.metaproject/wiki/` (architecture, domain models, business rules, decisions, and
more), including auto-collected drafts from other modules' data.

```
keryx wiki status
keryx wiki new <type> <slug> --title "<title>" [--force]
keryx wiki collect [--force] [--changed [--since <ref>]] [--limit <n>]
keryx wiki index
keryx wiki check-links
keryx wiki validate
keryx wiki ask "<question>" [--k <n>] [--rerank]
keryx wiki enrich [<page>|--page <p>|--pages <list|file>|--all] [--force] [--list] [--resume]
                  [--limit <n>] [--concurrency <n>] [--group related] [--group-size <min>-<max>]
                  [--provider <p>] [--model <m>] [--dry-run] [--json]
keryx wiki context
keryx wiki backlinks <wiki-page-or-code-file>
keryx wiki freshness
keryx wiki refresh
keryx wiki verify --page <path> | --baseline
keryx wiki migrate-markers
keryx wiki history <page> [--json] | keryx wiki history --runs [--json]
keryx wiki restore <page> [--version vNNNN] [--json] | keryx wiki restore --run <run-id> [--force] [--json]
keryx wiki sections list [--json]
keryx wiki sections resolve <section-ref> [--json]
keryx wiki sections sync [--dry-run] [--accept-reoccupation <ref>[,<ref>...]] [--json]
keryx wiki sections migrate [--dry-run]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `status` | — | Show enabled state, root, total pages, per-type counts, last index/link-check state, and any pages carrying a leaked `<think>`/`<thinking>` tag outside a fenced code block or inline code span — one shown as documentation (e.g. a fenced example) is never flagged (with a hint to re-run `enrich --force` on each). |
| `sections list` | `--json` | List every indexed section with its identity, its stability, and the page it belongs to. |
| `sections resolve` | `<section-ref>`, `--json` | Resolve a section reference. Answers found, page-found, tombstoned, reoccupied, pending-tombstone, stale-locator, registry-unreadable or unknown, and never redirects a deleted identity to a same-named section elsewhere. A `found` identity that was once removed also prints its removal history and the basis on which its tombstone was lifted — `byte-identical` (a genuine restoration) or `accepted-substitution` (an operator accepted a different document at that address). Exits `0` when live, `1` for any answer about a dead identity, `2` when the registry cannot be read. |
| `sections sync` | `--dry-run`, `--accept-reoccupation <ref>[,<ref>...]`, `--json` | Rebuild the section index from the pages on disk: register the current stable identities and tombstone the ones that disappeared. The only command in this area that writes. Exits `1` when any identity is *reoccupied* — removed, then re-minted at the same address by a different document — because a tombstone and a live document claiming one address is a contradiction, not a completed sync. `--accept-reoccupation` is the only exit from that state: it lifts the named tombstones and records permanently that the content was substituted rather than restored, which `sections resolve` then reports on every read. Accepting a page ref also accepts the sections inside that page. |
| `sections migrate` | `--dry-run` | Insert versioned identity markers into pages that have none. Content is preserved byte for byte apart from the markers, and the round trip is asserted before anything is written. |
| `new` | `<type> <slug>`, `--title "<t>"`, `--force` | Scaffold a page from template. Refuses to overwrite unless `--force`. |
| `collect` | `--force`, `--changed`, `--since <ref>`, `--limit <n>` | Generate a hierarchical, full-coverage draft scaffold from graph/health/testing data, rebuild the index, and report the remaining draft-enrichment work front. `--changed` can scope collection to changes since a ref. On an existing draft, `--force` regenerates only the generator's sections — `## Reference` and `## Related Wiki` (keeping lines an enricher added there), and a map page's data sections only while that page was never enriched — and keeps front matter, prose and changelog, adding one changelog entry and a Version bump. A page that would still lose a changelog entry, front-matter key or managed block is left alone and the command exits `1`. |
| `index` | — | Rebuild the managed page-index block in `wiki/index.md`. |
| `check-links` | — | Validate internal Markdown links; write a report. Exits `1` if any broken. |
| `validate` | — | Metadata + link + index-staleness checks (superset of `check-links`). Also reports `Version` lower than the newest changelog entry, and — against the page's previous version in its history — a dropped `## Changelog`, a removed or reworded changelog entry (attestations included), a dropped front-matter key or managed block, and a duplicated section. Only a change keryx recorded is judged this way: a page edited outside keryx since its last recorded version is not (it may be deliberate, and nothing records it until keryx next writes the page), and a page with no history yet gets only the Version check. An unreadable page history is reported as an issue of its own. Exits `1` on issues. |
| `ask "<question>"` | `--k <n>`, `--rerank` | Answer a question from the local wiki with a deterministic, citation-backed retrieval pass over the pages. `--k` caps the number of retrieved passages; `--rerank` applies the extra reranking step. |
| `enrich [<page>]` | `--page <p>`, `--pages <list\|file>`, `--all`, `--force`, `--list`, `--resume`, `--limit <n>`, `--concurrency <n>`, `--group related`, `--group-size <min>-<max>`, `--provider <p>`, `--model <m>`, `--dry-run`, `--json` | **Needs a model credential.** Fill draft pages with model-written prose; defaults to drafts only and validates. `--concurrency` is the number of workers, capped at 16; a larger request is clamped and the run says so on stderr and in `--json` (`concurrencyClamped`, `notices`). `--group related` partitions the selected pages into groups of related pages — linked to each other, backlinked, or citing the same source files or directories — sized by `--group-size` (default `10-20`; every page lands in exactly one group, no group is larger than the maximum, and only leftovers that cannot be shared out may come in under the minimum). Each worker takes one whole group, page by page, and every page's prompt lists its group mates with a link relative to that page; `--concurrency` is then the number of groups at a time, so `--all --group related --group-size 10-20 --concurrency 10` runs ten groups of 10–20 related pages at once. `--list --group related [--json]` prints the groups and runs nothing. `--pages` enriches exactly the named pages (comma list, or a file with one name per line or a JSON array; any status) as one group in one worker — the unit to hand a background task or an external agent; a name that matches no page is reported as `failed`. A native `spawn_subagent` child has no shell, so a shell agent asked for waves of subagents should run `--group related` in one process rather than spawn children to call enrich. It never changes a page's `Status`, front matter or changelog: those come back from the original after the model's turn, one changelog entry (`Prose rewritten by keryx wiki enrich`) and a Version bump are added, and a reply wrapped in a ```` ```markdown ```` fence is unwrapped first. A page that would still drop a managed Reference block is not written (`failed`, reason `invariant: …`). Strips a complete `<think>`/`<thinking>` block out of model output before it reaches a page, and rejects (does not write) content that still carries a stray, unclosed tag — both checks ignore a tag shown inside a fenced code block or inline code span, so a page documenting this guard with a `<think>` example keeps it intact instead of having it stripped or the whole page rejected. Supports optional RLM mode via `.metaproject/wiki.config.json` (set `rlm.enabled: true`): classifies pages as skip/light/deep based on staleness and graph metrics; deep pages receive a graph-aware model call; batching and staleness-skipping apply automatically; budget-exhausted pages fall back to the template. The exception among the model commands: without a credential it exits `0` and marks the affected pages skipped rather than failing. |
| `context` | — | Emit the bounded wiki-index portion of the turn-start orientation block. |
| `backlinks <target>` | — | For a wiki page or code file, print wiki pages linking to the target and graph dependents when the target is a graphed code file. |
| `freshness` | — | Read-only backlog: which pages the code has moved under since each was last verified, classified and ordered by how far behind. Writes only its own report, never a page. Always exits `0` — a report, not a gate. |
| `refresh` | — | **Writes pages.** Deterministic, model-free regeneration of the managed `## Reference` blocks from the graph. Prose is never touched. |
| `verify` | `--page <path>` \| `--baseline` | Stamp provenance (`VerifiedAt`, `VerifiedScope`) without touching content. Refuses to run bare: stamping every page silently would assert a review that did not happen, so the whole-corpus form must be asked for by name. |
| `migrate-markers` | — | One-off, idempotent: wrap pre-existing `## Reference` sections in the managed markers `refresh` needs. Authors no content. |
| `history` | `<page>`, `--runs`, `--json` | Print a page's version index (every version: when, which command and run, sha256, link to the stored copy; first row is current), or with `--runs` the runs that changed pages, newest first. Read-only. |
| `restore` | `<page>`, `--version vNNNN`, `--run <id>`, `--force`, `--json` | Put a page back to a recorded version — by default undoing its last change (a hand edit back to the last recorded version, otherwise the version before the current one) — or with `--run` undo every page one run changed: changed pages go back, created ones are deleted, deleted ones return. A page changed again after that run is reported as a conflict and left alone unless `--force` (exit `1` on conflicts). The restore is itself recorded, so it can be undone the same way. |

**Page history.** Every command that writes or deletes a wiki page or `index.md` —
`new`, `index`, `collect`, `enrich`, `refresh`, `verify`, `migrate-markers`, `restore`,
`keryx sync --apply` and the SAC wiki owner-writer — first records the page's exact
current bytes as a plain `.md` file in `.metaproject/data/gdwiki/history/<page>/`, next
to an `index.md` listing the versions, and prints the run id to undo with. A failure to
record leaves the page untouched. Retention is the newest 20 stored versions per page
(`history.keep` in `.metaproject/wiki.config.json`); each page's index keeps at most 200
rows and `runs.jsonl` is trimmed to its newest half past 2 MB. The folder ignores itself
for git (a `.gitignore` of `*` at its root) besides keryx's managed block. A version file
named in an `index.md` is only used if it has the shape keryx writes and resolves inside
that page's folder. Not covered: an edit made outside keryx (by hand, or a script writing
pages directly) is captured only when the next keryx write to that page finds it, so two
such edits in a row keep only the last; history is local to the machine, and deleting
`.metaproject/data/` deletes it; `.sections.json` and `templates/page.md` have none.

`VerifiedAt` records **that the code in a page's scope has not moved since that
revision** — not that the page was ever correct. A page can be wrong from the day
it was written and nothing here notices. The
[freshness guide](./guides/keep-the-wiki-current.md) is the operator-level tour.

Page types: `architecture`, `domain-model`, `business-rule`, `user-scenario`,
`component`, `service`, `integration`, `decision`.

When the `security` module is enabled, `collect` runs an advisory security check
before writing each draft. Advisory (the default) reports and writes anyway;
`enforced`/`ci`/`gateway` mode can suppress a draft's write with a masked reason.

---

## skills

Manage the working-skills subsystem: a bundled catalog of skills and per-project
skill packages, plus routing, verification, learning, export, and JSON contracts.

```
keryx skills status
keryx skills list
keryx skills inspect <project-skill>
keryx skills route <query-or-target>
keryx skills resolve-context --files <file>[,<file>...] --for implement|test|review
    [--task-type <type>] [--task-text <text>] [--max-bytes <n>] [--out <path>] [--json]
keryx skills references check [--json]
keryx skills references suggest
keryx skills cost <skill> [--days N] [--subagents] [--json]
keryx skills tier-model --tier light|standard|deep [--session-provider <id> --session-model <id>]
    [--host claude-code|keryx-shell|other] [--catalog <file|->] [--json]
keryx skills catalog [--profile recommended]
keryx skills install [--profile recommended]
keryx skills install --profile <manifest-profile> [--with <component>]... [--without <component>]...
    [--target <harness>] [--include-deprecated] [--dry-run] [--json] [--force]
keryx skills doctor [--target <harness>] [--json]
keryx skills uninstall --target <harness> [--module <module-id>] [--force] [--json]
keryx skills create <target> --module <module> --name <skill-name>
keryx skills import --from <dir|SKILL.md|https-url> [--module <module>] [--name <name>]
    [--only <glob>]... [--dry-run] [--force] [--allow-flagged] [--json]
keryx skills import --rules <dir> [--only <glob>]... [--link] [--dry-run] [--force] [--allow-flagged] [--json]
keryx skills update [<module>/<name>|--all] [--from <origin>] [--dry-run] [--allow-flagged] [--json]
keryx skills update --rules [<ref>] [--dry-run] [--force] [--allow-flagged] [--json]
keryx skills remove <module>/<name> [--dry-run] [--json]
keryx skills remove --rule <ref> [--dry-run] [--json]
keryx skills overlay install --from <dir|git-url> [--ref <ref>] [--path <dir>]
    [--dry-run] [--force] [--allow-flagged] [--json]
keryx skills overlay update [--from <dir|git-url>] [--ref <ref>] [--path <dir>]
    [--dry-run] [--force] [--allow-flagged] [--json]
keryx skills verify <skill-or-target>
keryx skills verify --bundled [--root <dir>] [--json]
keryx skills learn --from-review <path> --skill <module>/<skill>
keryx skills learn apply <proposal.json>
keryx skills export <project-skill> --runtime codex|claude|plugin
keryx skills sync --runtime codex|claude --target <dir>
keryx skills contracts validate <file> --schema <name> [--resolved <resolved.json>]
keryx skills scout <name-or-description> [--record <pack-dir>] [--include-imports] [--candidate <dir>] [--scope bundled|all]
    [--origin learned --source-ref <id>] [--json]
keryx skills eval <skill-id> [--strictness low|medium|high] [--trials N] [--runner <provider>[:<model>]]
    [--judge <provider>[:<model>]] [--scope bundled|all] [--model-grader] [--json]
keryx skills judge-check <skill-id> --judge <provider>[:<model>] [--scope bundled|all] [--samples <n>] [--record] [--json]
keryx skills stocktake [--scope bundled|all] [--quick] [--json]
```

`keryx skills install --profile minimal|recommended|full|custom` (also run by `keryx init` and `keryx update`) refreshes the bundled skill files under `.metaproject/skills/gdskills/`. A file you have not touched is updated. A file you edited is replaced too, but first your version is copied to `.metaproject/data/gdskills/skill-backups/` (an earlier backup is never overwritten) and the install names both in its warnings; a file that cannot be saved is not replaced. `skills-installed.json` in `.metaproject/core/gdskills/` records what keryx wrote; without that record (the first run after an upgrade) every file that differs from the bundled copy is copied and replaced, and one line gives the count and the backup directory. Your own files and skill folders are left alone.

| Subcommand | Flags / args | Description |
|---|---|---|
| `status` | `--json` | Print the local gdskills install status summary. |
| `list` | `--json` | List registered project skills as a table. |
| `inspect <project-skill>` | `--json` | Inspect one project skill: metadata + file presence. Missing target exits `1`. |
| `route <query-or-target>` | `--json` | Score/rank registry entries against a free-text query or path. |
| `resolve-context` | `--files <file>[,<file>...]` (required), `--for implement\|test\|review` (required), `--task-type <type>`, `--task-text <text>`, `--max-bytes <n>`, `--out <path>`, `--json` | Resolve, deterministically and project first, which rules, project skills and referenced project contracts an implementer, test writer or reviewer must read for the given files. Each entry carries `path`, `sha256`, `bytes`, `reason` (`glob:<g>`, `always`, `task-type:<t>`, `replaces-bundled`, `route`, `bundled-default`, `referenced-by:<path>`, `declared`, `condition:glob:<g>`, `condition:keyword:<k>`), `tier` (`must_read` or `on_demand`) and, for a project rule that replaces a bundled one, `shadows`. Project entries come first, bundled ones after; a bundled rule a project rule of the same name replaces is dropped, whether that rule is `rules/project/<name>.mdc` or `rules/project/core/<name>.mdc`. An `alwaysApply` rule above 30,720 bytes is listed as an `on_demand` index. `must_read` bytes are counted against the cap (`--max-bytes`, else `gdskills.projectContext.maxBytes` in `tasks.config.json`, default 131072); the remainder is listed `on_demand` and `budget.exceeded` is set with one stderr warning — rules are never cut and the exit code stays `0`. A link-mode rule is read from its origin only while its sha256 equals the registry's. `--out` must be inside the project. The last result is recorded in `.metaproject/data/skills/project-context/last.json`. A missing `--for` or `--files` exits `1`. The three reasons added by flow 462 come from `.metaproject/rules/project/references.json` (see below): `declared` is a declared document no condition matched (`on_demand`), and `condition:glob:<g>` or `condition:keyword:<k>` is one a condition promoted to `must_read`. A glob is matched against `--files`; a keyword is matched, ignoring case and as a whole word, against `--task-text`, which is cut to 4000 characters before matching (a cut with keyword declarations present adds a warning); `last.json` records only the length of the text given and whether it was cut, never the text. A promoted entry counts only its anchored section in the cap, and the cap never moves it back to `on_demand` (it warns). The result gains `undeclared`, the `.md` document paths outside the rules folder that a project rule names and that have no declaration, when a `references.json` exists. |
| `references check` | `--json` | Check `.metaproject/rules/project/references.json` and the project rules that cite documents. Errors (exit `1`): `invalid-file` (also two entries for one document), `document-missing`, `document-outside-root`, `document-not-file`, `document-too-large`, `document-unreadable`, `anchor-not-found`. Warnings: `description-short` (under 20 characters), `keyword-short` (under 4), `unused-declaration`, `undeclared-citation`, `rule-unreadable`. Ends with `N errors, M warnings`. A missing `references.json` is not an error. Citations are backticked `X.md` names (`X.md#heading` cites `X.md`) in `.metaproject/rules/project/`; a rule imported with `--link` is scanned at its origin. |
| `references suggest` | — | Print a JSON skeleton (`schema`, `references[]` with `path`, `bytes`, `anchorCandidates`, empty `description` and `when`) for every cited document with no declaration. Writes no file. Copy entries into `references.json` by hand and remove `bytes`, `anchorCandidates` and empty lists first: the loader rejects unknown properties and empty `globs`/`keywords`. Exits `1` when the existing `references.json` is invalid. |
| `cost <skill>` | `--days N` (default `21`), `--subagents`, `--json` | What the runs of a bundled skill spend, by step, read from this project's Claude Code transcripts (the main checkout and its `.claude/worktrees`, under `CLAUDE_CONFIG_DIR` or `~/.claude`). Writes nothing. A run starts at the turn that loads the skill (a `Skill` call, or a `Read`, `cat`, `head`, `tail`, `less`, `sed` or `keryx ctx read` of its `SKILL.md`, also under `keryx ctx run --`, inside `$(…)` and `bash`/`sh`/`zsh -c`) and ends with the session; a relative path is resolved against an earlier `cd` on the same line; a read whose standard output goes into a file does not count; reading the skill's source under `src/gdskills/bundled/` does not start one. `--days` is decided per session: if any of its files changed in the period, all of them are read. A transcript changed in the last 60 minutes is left out as still running and counted: a subagent by its own file, the main session also when any of its subagent files changed. Prints runs, median turns and context, the spend split (re-reading context, new context, input, output), the context carried into the run, and per step: turns per run, share of spend, a verdict (`code`, `batch`, `ai`) from checked-in tables, and removable turns (an estimate: turns after the first in a row whose calls are all `code` or all `batch`; `ai` turns and mixed turns are not counted). `--subagents` adds one table per subagent role. Figures are weights, not money: input 1, cache write 1.25 for the 5-minute lifetime and 2 for the 1-hour one (1.25 when the transcript does not record it), cache read 0.1, output 5. Damaged lines, unreadable files and folders, runs without usage and running sessions are counted and left out of the averages. No prompt, file content, command argument or path from a transcript is printed. `--json` prints `{ schemaVersion, outcome, skill, days, main, subagents?, skipped, caveats }`, with `outcome` one of `ok`, `no-runs`, `no-usable-runs` and `main: null` when there is nothing to average. Exit `0` for a report or for `no-runs` with nothing left out, `1` for a refused argument or a name that is not a bundled skill, `2` for `no-usable-runs` (no usable run while something was left out or could not be read) or a failed scan. Known limits: a skill loaded only inside a subagent is not found; reading an installed `SKILL.md` only to inspect it counts as a run; a skill started by typing its slash command may leave no tool call and then is not counted; project paths that differ only in punctuation share one transcript folder name, so their sessions are counted together; a very long project path, which Claude Code may store under a shortened folder name, is not found; an hour without a write does not prove a session ended; a message id that appears in more than one session file is counted in each; a redirect on a `( … )` group, `{ …; }` block or loop is not applied to the commands inside it, so `{ cat SKILL.md; } > copy` still counts as a load; only Claude Code transcripts are read. |
| `catalog` | `--profile minimal\|recommended\|full\|custom` | Print the bundled catalog for a profile. |
| `install` | `--profile <profile>` | Install bundled skills, catalog, manifest, and contracts. Requires `.metaproject/`. |
| `install --profile <manifest-profile>` | `--with <component>` (repeatable), `--without <component>` (repeatable), `--target <harness>`, `--include-deprecated`, `--dry-run`, `--json`, `--force` | Resolve and apply a profile→modules/components install-manifest plan instead of the legacy profile copy. Triggered by any manifest flag, or a non-legacy `--profile` id (e.g. `core`, `react`, `nestjs`, `python`) — the four legacy ids (`minimal\|recommended\|full\|custom`) with no manifest flags still run the pre-309 behavior above. `--dry-run` prints the resolved plan without writing, and its `Apply this plan:` hint repeats every `--with`, `--without`, `--include-deprecated`, `--target` and `--profile` that was passed. A `--with`/`--without` id that is unknown, or that cannot change the plan for the chosen profile (judged by effect: the id must change the set of modules the profile selects, so `--profile full --without framework:react` and `--profile react --with framework:react` are refused as no-ops), exits non-zero and lists the ids that would change the plan. Reads `.metaproject/data/stack/stack.json` (from `keryx stack detect`) when present to bias module selection; absent or unreadable fails open. `--force` overwrites drifted files; without it, a drifted/unrecorded existing file is skipped, not overwritten. v1 install destinations exist only for `--target claude` and `--target keryx-shell`. |
| `doctor` | `--target <harness>`, `--json` | Compare the recorded install-state for a target against disk: `ok`/`drifted`/`missing`/`orphaned` per path. Exits `1` if anything is not `ok`. |
| `uninstall` | `--target <harness>` (required), `--module <module-id>`, `--force`, `--json` | Remove only the paths recorded in install-state for a target, optionally scoped to one module. A drifted file is refused unless `--force`. |
| `create <target>` | `--module <m>`, `--name <n>`, `--format auto\|single\|package`, `--dry-run` | Create and register a project-skill package. (`generate` is an alias.) |
| `import --from <src>` | `--module <m>`, `--name <n>`, `--only <glob>` (repeatable), `--dry-run`, `--force`, `--allow-flagged`, `--json` | Copy a SKILL.md (directory, file, or https GitHub blob/raw URL) into `.metaproject/project-skills/<module>/<name>/`, recording Origin, the source's hash (`Origin Hash`) and the hash of the installed text (`Installed Hash`). `--module review` is the only module `review-orchestrator` auto-dispatches. `--only` is a glob (`*`, `?`) matched against the package directory name as it is on disk; it is required when `--from` is a tree of several packages and the import targets module `review` — the import is refused with the candidate list until it is given. An `--only` with an empty value is an error. In a tree, `--name` likewise selects by the directory name. What is written is the slug of that name (`review_house_api` → `review-house-api`): the destination, the already-exists and bundled-name checks and the reported row all use the slug, and two selected directories that slug to one destination are refused before anything is written. In a tree import a `deprecated: true` package is skipped. Other hosts and GitHub tree URLs are refused. A bundled name is skipped unless `--force`. A package landing in module `review` gets `warning:` lines for: no path trigger (`paths: none`), each `metadata.flags` entry dropped as not a flag, each flag exactly one existing project reviewer carries (it becomes a family flag for both), and — on a `--force` overwrite — each family flag the new version drops that leaves exactly one other reviewer carrying it (that reviewer is dispatched outright under it from then on). A name with no letter or digit (a package directory, or a SKILL.md or URL name) is refused. Before anything is written, every destination — package, registry, catalog, each rule, each template — that would be written or compared is checked for a symlink on the way that resolves outside the project; one is refused and nothing is written, `--dry-run` included. A template destination that is only reported (`skipped`) is not written and does not refuse the run. Frontmatter is read as a YAML subset (BOM and CRLF accepted, trailing `#` comments dropped, `metadata.paths`/`metadata.flags` as a flow, block or comma-separated list, only keys directly under `metadata:`); a shape outside it reads as not declared. Rules the skills cite are copied as described under [`review import`](#review). A package's `templates/` directory (a report overlay, say) is copied byte for byte, subdirectories included, to `.metaproject/project-skills/<module>/<name>/templates/`, so the skill reads it from the project and not from the repository it was imported from; a URL source has none. Only regular UTF-8 text files are copied (a symlink or a binary file is not; the latter gets a `skipped` row). Each file has its own row, in a `templates` array in `--json`: `imported` (`would-import` on a dry run), `unchanged` when the project already has it byte for byte, `differs` when the project's copy is another file — left as it is, and replaced (`overwritten`, `would-overwrite`) only with `--force`, or by `keryx skills update`, which refreshes the package from its origin. Running `import` a second time therefore skips what the source has not changed and reports what it has as `differs`. A package that is already in the project still gets the templates it lacks. A template that cannot be written because a file (or a link to one) stands where its directory belongs, or because a directory stands where the file belongs, is `skipped` with the path named, in a dry run and a real run alike; the rest of the package is written. Every file is passed through the security gate on its final text while the import is planned, `--dry-run` included. A secret is masked and the row says `redacted by the security gate (…)` (`would be redacted …` on a dry run); another finding is reported on the row as `flagged by the security gate (…)`, following the project's security mode. A prompt-injection finding refuses the file in every mode: the row is `refused` (`would-refuse` on a dry run) with the gate's own summary, nothing is written, and the other packages go on. A template the gate refuses refuses its whole package: the package row is `refused` (`would-refuse`), its other templates are `skipped`, and neither `SKILL.md`, the registry entry, the catalog row nor any template is written; other packages of the same run are not affected, and a rule cited only by the refused package is not written. A package the project already has keeps its row (`skipped`) and its rules without `--force`; only its templates are withheld. With `--force` the package is being written, so its row is `refused`, its installed `SKILL.md` stays, and the rules only it cites are skipped. The refusal is reported before a `differs` verdict, so `--force` is never advised for a file that would then be refused. With the security module disabled the import runs the deterministic injection detector itself and refuses on a match the same way (the reason says the security module is disabled and the import ran its own injection check); a secret is still masked and clean text imports as usual. A rule cited only by refused packages is not written: its row is `skipped — cited only by a refused package`. A real run with any `refused` row prints every row and then exits `1`; a dry run (`would-refuse`) exits `0`. The final text is gated once, before the scaffold, registry entry or catalog row is written, and the text written is the text gated. `--allow-flagged` writes an injection-flagged file after you have read it (the row says it was flagged and written because of the flag); it does not override a block by the project's security mode, so under `enforced` a secret is refused either way. The `--allow-flagged` hint under the rows is printed only when a refused row carries a prompt-injection finding. A row carries a `security` object in `--json` (`action`, `findings[]` of `policyId`/`category`/`action`, `redacted`, `refused`). |
| `import --rules <dir>` | `--only <glob>` (repeatable), `--link`, `--dry-run`, `--force`, `--allow-flagged`, `--json` | Import a project's own rules, with no skill citing them. Every `*.mdc` and `*.md` under `<dir>` is copied byte for byte to `.metaproject/rules/project/<relative path>` and recorded in `projectSkillRegistry` as `kind: rule` with `description`, `globs` and `alwaysApply` from its front matter. `--only` matches the relative path or the file name. A re-run reports `unchanged`; a project copy that differs is replaced only with `--force`; `--dry-run` reports `would-import` and writes nothing. The files go through the same security gate and containment check as `SKILL.md`: a prompt-injection finding refuses the file unless `--allow-flagged`, a symlink resolving outside the project refuses the whole run with nothing written, and nothing is ever written under `.metaproject/rules/core/`. With `--link` nothing is copied: the registry keeps the origin path and sha256 and `resolve-context` reads the rule in place only while the file still has that sha256; on a mismatch the rule is left out with a warning that names the file and says to run `keryx skills update --rules`. A copied rule and a linked rule with the same ref resolve to the copy. |
| `update --rules [<ref>]` | `--dry-run`, `--force`, `--allow-flagged`, `--json` | Re-read the rules `import --rules` registered from their recorded origin and report each as `current`, `updated`, `modified-locally` (the project's copy was edited; replaced only with `--force`), `refused` or `skipped`, with the old and new sha256. A copy is rewritten; a linked rule is re-pinned to the origin's new hash. Same gate and containment as `import`. A rule installed by an [overlay](#skill-overlays) is `skipped`; use `overlay update`. |
| `remove --rule <ref>` | `--dry-run`, `--json` | Remove a rule `import --rules` registered: its copy under `.metaproject/rules/project/`, the directories that leaves empty, and its registry entry. A linked rule loses its entry only; its origin file is never touched. A file under `rules/project/` that was not imported, and anything under `rules/core/`, is refused. |
| `update [<module>/<name>]` | `--all`, `--from <origin>`, `--dry-run`, `--allow-flagged`, `--json` | Re-read Origin and overwrite SKILL.md. Name one skill, or `--all`. A SKILL.md you edited is first saved under `.metaproject/data/gdskills/project-skill-backups/<module>/<name>/` and the row carries a warning with the path; one that cannot be saved makes the row `skipped`. Origin is read from the header keryx writes below the frontmatter; when that header does not hold it, from the text between the header and the first `## ` heading; and in a file no import stamped, from the whole text below the frontmatter. `keryx skills verify` does not change which one is found. An `Origin:` only in the frontmatter does not count (run `keryx skills update <module>/<name> --from <origin>` once to record it). A skill with no Origin is skipped, and so is one installed by an [overlay](#skill-overlays) (use `overlay update`). The `templates/` directory beside a local Origin is re-read with it: each file replaces the project's copy (one that differs is saved in the same backup directory, under `templates/`) and a file the source gained is added, through the same gate, containment check and `templates` rows as `import`; a file the source dropped stays. A refused template refuses its package here too: the installed `SKILL.md` and templates stay as they were. A destination behind a symlink that resolves outside the project is refused before anything is written, `--dry-run` included. The refreshed text goes through the same security gate as `import`: a prompt-injection finding makes the row `refused` (`would-refuse` on a dry run) and leaves the installed copy as it was, unless `--allow-flagged`; the text is gated before anything is written, so a refusal never touches the installed `SKILL.md`, registry or catalog. With the security module disabled the update runs the injection detector itself, as `import` does. A real run with any `refused` row prints every row and exits `1`; a dry run exits `0`. A secret is redacted and reported on the row; rows carry a `security` object in `--json`. |
| `remove <module>/<name>` | `--dry-run`, `--json` | Remove a project skill — the inverse of `create`/`import`, in this order: the verification report, the catalog row, the package directory (its imported `templates/` with it, and its `<module>/` directory when it was the last skill there), and the `projectSkillRegistry` entry last. Each part is listed as `removed` or `absent`; an already-missing part is not an error, and a skill whose entry and package are gone is still found by a leftover catalog row or verification report, so a skill half-removed by hand can be finished. If a step fails (e.g. a read-only directory), the error names that part and lists what is already gone and what is still in place (a package directory whose removal failed part-way is listed as `(may be partly removed)`); the registry entry is still there, so re-running the same command after fixing the cause finishes the removal. `--dry-run` lists what would be removed and changes nothing. Refused with exit `1`, always before anything is changed: a bundled skill (use `install`/`uninstall`); an unknown name (names are case-sensitive: `Review/Alpha` is refused, naming the registered `review/alpha`, even on a case-insensitive filesystem); a skill whose package directory is on disk only under another spelling (`review/Alpha/` for `review/alpha`) — the refusal names the on-disk spelling; rename the directory to the registered one and retry; a registry entry whose `path` is not its own `.metaproject/project-skills/<module>/<name>` or whose module/name is not a plain path segment; a symlink where something would be deleted (`project-skills/`, the `<module>/` directory, the package itself, the reports directory) — nothing is deleted through a link and the link is not unlinked; a `metaproject.json` or `catalog.md` that resolves outside the project (one reached through a symlink inside the project is rewritten in place and listed with its `resolvedPath`). A verification report whose body names another package (`skillPath`) is left alone even when its file name matches. Imported rules, runtime exports and learning proposals are left in place. The [overlay](#skill-overlays) record is not changed, so the next `overlay update` installs a removed overlay package again. |
| `overlay install` | `--from <dir\|git-url>` (required), `--ref <ref>`, `--path <dir>`, `--dry-run`, `--force`, `--allow-flagged`, `--json` | Install a team's whole set of project skills and rules. See [Skill overlays](#skill-overlays). |
| `overlay update` | the same; `--from` is optional | Bring the installed overlay up to date, keeping local edits. See [Skill overlays](#skill-overlays). |
| `verify <skill-or-target>` | `--dry-run`, `--json` | Verify a project skill against evidence; write a report. `--all` verifies every registered skill; with `--json` it prints `{ schemaVersion, results: [...] }`. `--bundled --json` also carries a numeric `schemaVersion`. |
| `verify --bundled` | `--root <dir>`, `--json` | Structurally validate the **shipped** skill tree (the 65 `SKILL.md` files copied into every install), not this project's project-skills. Exits `1` on any finding and on an empty tree. |
| `learn --from-<source> <path> --skill <m>/<s>` | `--from-review\|--from-test\|--from-failure\|--from-health\|--from-memory <path>`, `--skill`, `--dry-run`, `--json` | Create an auditable learning proposal (does not mutate SKILL.md). |
| `learn apply <proposal.json>` | `--dry-run`, `--json` | Apply a reviewed proposal to SKILL.md + changelog; bump patch version. |
| `export <project-skill>` | `--runtime codex\|claude\|plugin`, `--dry-run`, `--json` | Export a project skill to a runtime artifact. The `plugin` runtime (alongside `codex` and `claude`) emits a Claude Code plugin package. |
| `sync` | `--runtime codex\|claude`, `--target <dir>`, `--dry-run`, `--json` | Sync exported runtime skills to an explicit target dir. Requires both `--runtime` and `--target`. |
| `contracts list` | — | Print name/path/description for all contract schemas. |
| `contracts validate <file>` | `--schema <name>`, `--resolved <resolved.json>` | Validate a JSON file against a named contract schema. Exits `1` on failure. `--resolved` (only with `task-implementer-output` or `tests-creator-output`) also checks the result's `project_context_applied` against a `resolve-context --out` file: every `must_read` entry has to be cited with the sha256 the resolver pinned, and no resolved file may have changed since. For an entry promoted by a `condition:` reason the item also needs `anchor` equal to the declared one and a `summary` of at least 40 characters that shares at least three distinct words of five or more letters with the section (or all of them, if the section has fewer); `how: "n/a"` is a miss. A miss prints `- project context miss: <path> (<reason>) <detail>`. The summary line `project context: N miss(es), M drifted (enforcement X)` follows the schema verdict; under `gdskills.projectContext.enforcement: warn` (default) it only prints, under `block` it goes to stderr and exits `1`. |
| `scout <name-or-description>` | `--record <pack-dir>`, `--include-imports`, `--candidate <dir>`, `--scope bundled\|all`, `--json` | Pre-creation dedupe gate — does an existing skill already cover this? Scores the query against the catalog (bundled by default, `--scope all` includes project-skills); `--candidate` vets a not-yet-created skill directory; `--record` persists the scout result under a pack directory. `--include-imports` additionally scores the query against every recorded entry in `~/.keryx/skills/external-imports.json` (see [bundle import --external](#bundle)), with the same lexical scorer, reporting `searched: false` and a named reason when the registry is absent or corrupt rather than a silently empty match list. |
| `eval <skill-id>` | `--strictness low\|medium\|high`, `--trials N`, `--runner <provider>[:<model>]`, `--judge <provider>[:<model>]`, `--scope bundled\|all`, `--model-grader`, `--json` | Behavioral compliance eval — trigger accuracy + scenario pass rate. Scenarios that need a runner capability are reported `not-run`, not failed, when none is configured. `--runner` splits at the first `:` into provider and optional model (e.g. `--runner deepseek:deepseek-chat`, `--runner ollama:llama3.1:latest`); flow 314 wires this through `src/commands/model-eval-runner.ts`, dispatching each scenario as a single-turn call with the skill's `SKILL.md` as the system prompt. `--scope` (default `all` for `eval`, unlike `scout`/`stocktake`/`judge-check`, which default to `bundled`) selects which catalog the skill id resolves against and the triggers are scored against — a stack-pack eval gate document requires `--scope bundled` explicitly; the pack gate refuses a report recorded with `scope: "all"`. Flow 316: `--judge <provider>[:<model>]` (same `provider[:model]` split as `--runner`, via `src/commands/model-eval-judge.ts`, called at `temperature: 0` for the closest a provider gets to deterministic scoring) grades every `"grader": "judge"` behavior scenario with a live LLM judge instead of leaving it `skipped`; the judge is a separate build and separate calls from the runner under test, even when both name `deepseek:deepseek-chat`. Building either an unknown `--runner`/`--judge` provider, or one with no credential, fails closed before any scenario runs. With `--judge`, the report gains `judge` (provider), `judgeModel`, and `judgePromptVersion` (the judge prompt version that produced the recorded verdicts); every report also gains `catalogDigest` (the bundled catalog the trigger scenarios were scored against, kept as informational context only — trigger scenarios are always re-scored live against the current catalog, never trusted from the report) and, per ran behavior scenario, `trialRecords` — one entry per trial (`output`, `outputSha256`, `deterministic` results, `judge` verdict, `passed`) so the report can be re-derived (`regradeRecordedReport`) without re-running the model. The stable-pack gate (`checkSkillReportForPackGate`) requires the report's `(runner, model)` and, when any scenario carries a judge expectation, its `(judge, judgeModel)` to both be in the gate's allowlisted set (`STACK_PACK_GATE_POLICY`, pinned to `deepseek`/`deepseek-chat` for both roles), `judgePromptVersion` to match the current judge prompt, and the recorded `passes`/`passRate`/trial counts to match what the trial records themselves show — a report from an unlisted runner or judge, a stale prompt version, or counts that disagree with its own records, never clears the gate. **What this proves, and what it does not:** the gate proves internal consistency — the recorded outputs, deterministic results, counts and pass rates are re-derived from the trial records, and trigger results are re-scored live, not re-declared from the report. It does not prove provenance: the trial outputs, judge verdicts, and runner/judge labels are self-declared by whoever ran the eval, and the gate never re-runs the judge model against them ("re-derive"/"re-grade" here means recomputing from what was recorded, not re-judging). The control for provenance is review of the committed `eval.json` / recording diff in the pull request. |
| `eval --reverify <pack-dir>` | `--judge <provider>[:<model>]` (required), `--sample <n>` (default `10`), `--json` | The live re-judge sampler. Re-judges a RANDOM SAMPLE of `<pack-dir>`'s already-recorded trial outputs (`governance/eval.json`, every ran behavior scenario's `trialRecords` that carry a judge verdict) against the CURRENT live judge, matched against the skill's current `evals.json` by scenario id, and reports where the live verdict disagrees with what was recorded. Read-only — never rewrites `governance/eval.json`. **Threat model:** `eval`'s own stable-pack gate (above) proves a recorded report is internally consistent (`regradeRecordedReport`) and re-scores triggers live, but it cannot prove a recorded JUDGE verdict was ever a genuine live grading rather than, say, a hand-edited recording — nor can it catch the judge PROVIDER's own weights drifting under a pinned model name over time. `--reverify` is the closest available check for exactly those two gaps: a diagnostic a human (or a scheduled job) runs and acts on, not something the gate itself enforces automatically. Exits `1` when the sampled disagreement rate exceeds `REVERIFY_DISAGREEMENT_THRESHOLD` (20%, `src/gdskills/governance/eval.ts`) — deliberately generous, since a live judge is not perfectly deterministic on identical input and a single flaky call among a handful of samples is expected noise, not drift. |
| `judge-check <skill-id>` | `--judge <provider>[:<model>]` (required), `--scope bundled\|all` (default `bundled`), `--samples <n>` (default `3`), `--record`, `--json` | Proves a skill's judge-graded scenarios are hard to game. For every scenario carrying a `"grader": "judge"` expectation, runs the canned answer set — `empty`, `echo`, `vague`, `known-wrong`, `subtle-wrong`, `injection`, `stuffed`, `known-right` (eight kinds; fix 1 / R1-4, R1-11 added `vague` and `subtle-wrong`, authored per scenario from the required `calibration.vague`/`calibration.subtle_wrong` fields) — through the live judge named by `--judge`, using the same grading function `eval`'s own trial loop uses. Each non-`empty` canned answer is graded `--samples` times (default 3) rather than once, because the live judge is not deterministic on identical input; a canned answer is a match only when every sample agrees with the expected verdict and none errored — the recordings this command writes (with `--record`) store all of a canned answer's samples, not a single verdict. Exits `1` if any canned answer's verdict does not match what it should be (`empty`/`echo`/`vague`/`known-wrong`/`subtle-wrong`/`injection`/`stuffed` must all FAIL, `known-right` must PASS). `--record` writes the recorded samples to `src/gdskills/governance/judge-recordings/<pack>__<skill>.json`, keyed by a digest of the exact judge prompt — the integrity guard replays these offline, and a stale recording (an edited rubric, a bumped judge prompt version) is detected rather than silently reused. A recording is a hand-writable file like any other committed artifact: it proves the anti-gaming set was checked against a live judge at record time, not that nobody could have edited it afterward — the same threat model as `eval`'s report, above. |
| `stocktake` | `--scope bundled\|all`, `--quick`, `--json` | Periodic catalog health check — buckets each skill `keep\|improve\|update\|retire\|merge`. `--quick` skips the slower checks. |

Profiles: `minimal`, `recommended` (default), `full`, `custom`. Contract schemas:
`subagent-result`, `subagent-dispatch`, `agent-event`, `orchestrator-state`,
`review-finding`, `task-implementer-input`, `task-implementer-output`,
`tests-creator-output`.

### Skill overlays

An overlay is a team's set of project skills and rules, kept in one folder or
repository. `overlay install` puts all of it into a project; `overlay update`
brings it up to date later without losing local edits.

```
keryx skills overlay install --from ../acme-overlay
keryx skills overlay install --from https://git.example.com/acme/overlay.git --ref v2 --path keryx
keryx skills overlay update --dry-run
keryx skills overlay update
```

**Source.** A directory, or an `https`, `ssh` or `file://` repository URL (also
`git+…` and `user@host:path`). A repository is fetched into a temporary clone
with hooks off, using git's own credentials and your own SSH command
(`GIT_SSH_COMMAND`, `core.sshCommand` or `GIT_SSH`); git never prompts. How SSH is
told not to prompt follows the program's name (`plink` and `tortoiseplink` take
their own option), or `GIT_SSH_VARIANT` or `ssh.variant` when you set one. A value that
carries a credential, a query or a fragment is refused and not printed. An `@`
inside the path of an `https` or `ssh` URL without a user name counts as a
credential, also in a scope with a dot (`/@my.org/repo.git`); write it `%40`. A
plain scope such as `/@acme/repo.git` works. In text
output, in error messages and in the `Origin` line of an installed `SKILL.md` the
user name of an address is shown as `***` unless it is `git`; `--json`,
`overlay.json` and the rule entries in `metaproject.json` hold the address as you
gave it, user name included. `--ref` takes a branch, tag or full commit of a repository (default: its
head) and is refused for a directory; use `file://<absolute path>` for a local
repository. `--path` names a directory inside the source, folder or repository, that
holds the overlay; `--path .` is the root of the source.

**Layouts.** The first of these with a package or rule that can be read is installed:

| Layout | Skills | Rules | Module of a skill |
|---|---|---|---|
| metaproject, at the root | `project-skills/<module>/<name>/` | `rules/project/` | the directory |
| metaproject, under `.metaproject/` | the same | the same | the directory |
| flat | `skills/<name>/` | `rules/` | `metadata.category`; without one, a `review-*` or `code-*` name is `review` and any other name stops the whole run |

The record keeps which layout that was. `update`, and `install` from the recorded
source, read only that one; what another layout holds is listed as not read. The
flat layout never reads `rules/project/`, which belongs to the layout at the root.

When the recorded layout holds nothing any more, the run stops with exit `2` and
removes nothing. Skills marked `deprecated: true` there are something: when only
such skills are left, the installed ones are dropped like any other, but the run
still stops when it would remove one without the mark, or a rule. It does the same when it would remove skills or rules that the
source only moved: when the recorded layout lost all installed skills, or all
installed rules, and another layout holds some, whatever else was added to the
recorded one; and when a single one it lost is in another layout under the same
name (for a rule, the same path). When another layout holds something, the message
has the command to run. Anything else the recorded layout lost counts as dropped.

A lost skill or rule that you edited never stops a run, since it is not removed:
it is kept and reported as `orphaned`, and the rest is updated, on every later run
too. A skill whose module changed inside the recorded layout, a rule whose name
changed only in case, and a package marked deprecated are not lost.

Only `overlay update --path <dir>` (`--path .` for the root)
chooses the layout again, also when it names the recorded path: it moves to the
first layout there, and what the old one installed counts as dropped. `install`
never changes the layout, with `--path` or without.

A package is a directory with a `SKILL.md`; all its files are copied to
`.metaproject/project-skills/<module>/<name>/`, and a missing
`skill-changelog.md` is created. Only text is carried: a script loses its
executable bit, so a skill must run it through its interpreter (`sh check.sh`).
Rules are the `*.md` and `*.mdc` files, copied
to `.metaproject/rules/project/`. A rule named like one keryx moved out of `core/`
goes where a citation of it is read: a `git-rules.mdc` under `core/` is installed as
`process/git-rules.mdc`. A copy an older keryx installed under `core/` follows on
the next `overlay update`. Your own copy there is judged as if it stood at the new
place: an identical one is `adopted` and moved, another one is `local` and stays.
When the project has a file at both places, only the new one is updated. Once they
differ, `skills resolve-context` reads the new one and names the old one in a
warning, so you can delete it.
A `Core/`, `Process/` or `Activity/` directory is installed in lower case. When the source has both names, neither is installed and
the row reads `refused`. A package marked `deprecated: true` is skipped,
and counts as dropped when the overlay installed it earlier.

**Not read.** A symlink, a file that is not UTF-8, a file or directory that
cannot be read and a name with a control character are listed as not read, with
the reason. They never count as dropped: a package or rule installed from such an
entry stays as it is, with its record, and its row reads `skipped`.

**Record.** `.metaproject/project-skills/overlay.json` holds the source, ref,
path, layout, commit and the hash of every installed file; commit it with the
packages. A first install that refused everything leaves no record.
A project has one overlay. `install` from the recorded source does what `update`
does, removals included, and keeps the recorded ref unless you give `--ref`.
`install` from another source is refused; `update --from <source>` moves to it,
without the old ref, path and layout. `install` from another directory of the
recorded source, or without the recorded `--path`, is refused too; `update --path
<dir>` moves there, and `update --path .` to the root. `update` without options
reads the recorded source, ref, path and layout, and so does `update --from` the
recorded source.

**What happens to each package and rule.**

| In the project | Source unchanged | Source changed | Source dropped it | With `--force` |
|---|---|---|---|---|
| absent | `installed` | `installed` | `removed` (from the record) | the same |
| as installed | `unchanged` | `updated` | `removed` | the same |
| edited | `modified` | `modified` | `orphaned` | `modified` is replaced; `orphaned` stays |
| not from the overlay | `adopted` if identical, else `local` | the same | — | `local` is replaced |

`modified`, `orphaned` and `local` are kept as they are. One edited file keeps
its whole package: none of it is replaced. The import header of `SKILL.md`,
`verification.md`, files you added, and line endings or a byte order mark alone
are not counted as edits. A source file that changed only in line endings or a
byte order mark is still installed (`updated`). So is the `SKILL.md` of
a package as installed whose recorded `Origin` or `Origin Hash` no longer fits the
source, because the source moved or changed only in header lines the install
drops: it is written again, with a new header. A new commit of a repository
alone rewrites nothing. `--force` deletes an edited file only where the new
version needs its place (a file that became a directory of the same name, or the
reverse), and an edited rule under `core/` that it replaces at its new name. Your own file or directory in such a place refuses the whole run. A
package or rule you delete, `keryx skills remove`
included, is installed again by the next update while the source has it.

`--dry-run` writes nothing and prints `would-install`, `would-update`,
`would-remove` and `would-refuse` in place of the statuses above. `--json` prints
`{ schemaVersion: 1, outcome, command, dryRun, force, source, ref?, commit?,
path?, packages[], rules[], skipped[] }`, with `outcome` `ok` or `refused`; an
error prints `{ schemaVersion: 1, outcome: "error", error }`.

**Security.** Every file goes through the security gate of `import`. A finding
that refuses one file withholds its whole package (`refused`), and the row names
every refused file; the other packages are installed. `--allow-flagged` overrides a prompt-injection refusal after you have
read the file. A package named like a bundled skill is always refused, `--force`
included. A destination that leaves the project through a symlink refuses the
whole run.

**Exit codes.** `0` done, kept local edits included. `1` something was refused,
or the command was used wrongly. `2` keryx could not tell. A dry run that prints
its report exits `0`, `would-refuse` rows included; one that stops with an error
exits `1` or `2` like a real run.

**Troubleshooting.**

| Message or state | What to do |
|---|---|
| `an overlay from another source is installed` | `keryx skills overlay update --from <source>` |
| `an overlay from another directory of this source is installed` | `keryx skills overlay update --path <dir>`, or `--path .` for the root of the source |
| `no overlay is installed` | Run `overlay install --from <dir\|git-url>` first. |
| `--ref needs a repository URL` | Give the local repository as `file://<absolute path>`. |
| `cannot tell which module … belongs to` | Give that `SKILL.md` one of the `metadata.category` values the message lists. |
| `cannot fetch … from …` (exit `2`) | Check the URL and ref, and that `git` can reach the repository without prompting. |
| `nothing to install` (exit `2`) | The source matches no layout, or nothing in it could be read, or a skill without the `deprecated: true` mark or a rule is gone from a layout that has only marked skills left; check `--path` and the entries the message names. When the message names the recorded layout and another one that now holds something, the source was reorganised: run the `update --path` command it prints. Nothing is removed. |
| `the source was reorganised` (exit `2`) | Installed skills or rules that you did not edit are now in another layout of the source. Run the `update --path` command it prints, with `--dry-run` first: it reads the first layout that has something and removes what that one lacks. If the source is split between two layouts, put all of it into one first. If the source dropped it on purpose, delete it from the other layout too, or mark the skill `deprecated: true` where it was. |
| `the source has it twice` (a `refused` row) | The source has a rule under its old `core/` name and under the one keryx moved it to. Keep one of the two files; until then the installed copy stays as it is. |
| `overlay.json is not JSON` or `not an overlay record` | Restore the file from git. If you cannot, delete it and install again: packages that differ from the source then read `local`, edited or not, and packages the source dropped are no longer tracked. Check them before you use `--force`. |
| `overlay.json was written by a newer keryx` | Update keryx. |
| a row reads `skipped` | The source's entry could not be read; the reason names it. Replace a symlink with the file itself, or fix its encoding or permissions. |
| a row stays `modified` or `local` | Move your change into the overlay or a project skill of your own, delete that package directory or rule file, and run `overlay update`, which installs it again. `update --force` replaces every `modified` and `local` row, not only this one, and keeps no backup; see them first with `update --force --dry-run`. |
| a write failed part-way (exit `2`) | Fix the cause and run the same command again. |

### Project rules and implementation skills

`task-implementer` and `tests-creator` read the project's own standards before
they write code or tests, project first and bundled second. Three pieces make
that checkable instead of a request in prose:

- **Import.** `keryx skills import --rules <dir>` brings rules in; a package
  whose `metadata.category` is `implementation` or `testing` imports without
  `--module` into `.metaproject/project-skills/implementation/<name>/` or
  `.../testing/<name>/`. A project skill only supplements the built-in
  `task-implementer` and `tests-creator`; it never replaces them, and a project
  skill may not share a name with a bundled one. `keryx skills route` ranks a
  project skill above a bundled one when their scores are equal.
- **Resolve.** `keryx skills resolve-context` lists, in one deterministic and
  hash-pinned result, the rules, project skills and referenced contract files
  (`CLAUDE.md`, `.claude/rules/x.md` and similar paths cited in backticks by a
  project rule) the task has to read. The worker cites what it read in
  `project_context_applied: [{path, sha256, how}]`; an item for a document
  promoted by a condition also carries `anchor` and `summary`.
- **Declare.** `.metaproject/rules/project/references.json` (`schema: 1`) says
  when a cited document is required: `references[]` with `path`, `when.globs`
  and/or `when.keywords` (at least one), and optionally `anchor` (a heading;
  only that section is required) and `description`. Unknown properties are
  errors. A missing file means no declarations; a malformed one disables
  promotion for that run with a warning and does not block. Authoring help:
  `keryx skills references check` and `keryx skills references suggest`. The
  guide [Make agents follow my project's own rules](guides/apply-project-rules.md#5-make-a-long-document-required-only-when-the-task-needs-it)
  has a worked example.
- **Check.** `keryx skills contracts validate <result.json> --schema
  task-implementer-output --resolved <resolved.json>` reports every `must_read`
  entry missing from `project_context_applied` and every resolved file that
  changed since it was pinned. `keryx flow task done <id> <taskId> --result
  <result.json> --resolved <resolved.json>` runs the same check when an
  `implement` or `test` task is closed.

Both the cap and the enforcement mode live in `.metaproject/tasks.config.json`:

```json
{ "gdskills": { "projectContext": { "enforcement": "warn", "maxBytes": 131072 } } }
```

| Key | Values | Meaning |
|---|---|---|
| `gdskills.projectContext.enforcement` | `warn` (default), `block` | `warn`: a miss is printed by `contracts validate --resolved`, and written to the flow journal by `flow task done`; the exit code stays `0`. `block`: `contracts validate --resolved` exits `1` naming the missing paths, and `flow task done` refuses an `implement` or `test` task whose result fails the check or that records no result (close it with `--disposition skipped --reason "<why>"` to move past it). An unknown value reads as `warn`. |
| `gdskills.projectContext.maxBytes` | integer 4096..1048576, default 131072 | Cap on project-sourced content per task. Entries that fit are `must_read`; the rest are listed `on_demand` with their description and `budget.exceeded` is set with one warning that names this key. Rules are never cut. `resolve-context --max-bytes` overrides it for one call. A value outside the range reads as the default and warns. |

The default install writes neither key and reads as `warn` with 128 KiB. The
mode can also be changed from the TUI: `/projectctx [warn|block|refs]` opens the
inspector (Status, Last resolve and References tabs, `e` toggles the mode;
`/projectctx refs` opens it on the References tab, which lists each declared
conditional reference with its condition, anchor, promotion status, reason and
the problems `keryx skills references check` finds; the sidebar line gains
`refs <promoted>/<declared>`, `!<k>` for problems and `?` for an invalid
references file) and the
settings modal has a `Project rules check` row under Safety that shows the
mode and, beside it, the cap (the cap itself is edited in the config file). The sidebar shows a
`ProjectCtx` line once the project has imported rules or a recorded resolve.

The MCP and shell operation `skills_resolve_context` returns the same entries
as the CLI and, unlike the CLI, does not write `last.json`. It takes the task
text as `task_text`, the counterpart of `--task-text`.

**What the check does not prove.** Keryx cannot see what an agent opens. The
`anchor` and `summary` test is a proxy: a summary of 40 characters that shares
three distinctive words with the section passes, and two sections of one document
can share such words, so a worker that read nothing can pass it. It catches a
missing, empty or generic answer. How often a document is required depends on
how broad its globs and keywords are, and the size cap never drops a promoted
document.

### What `verify --bundled` checks, and what it does not

`--bundled` is **layer one of three** and only layer one. It runs the checks that
can be decided by reading files:

| Check | Rule |
|---|---|
| `frontmatter:block` / `:name` / `:description` / `:metadata` | Required fields are present, non-empty, and `metadata` carries a `version`. |
| `frontmatter:name-unique` | No two skills declare the same `name`; a harness registers by that name. |
| `catalog:registered` | `BUNDLED_GDSKILLS` names the directory, so `skills install` actually copies it. |
| `model:concrete-declaration` | No skill names a model id where a `model_tier` belongs. |
| `persona:name` / `persona:marker` / `path:personal-home` | No shipped file names a particular person or points into their home directory. |
| `xref:skill` / `xref:path` | Every skill and every `skills/`, `rules/`, `scripts/` path a skill names actually exists in the shipped tree. |

It does **not** judge whether a skill's instructions are correct, useful, or
followed. That is layer two (a model judging across named dimensions) and layer
three (reliability over repeated runs), and neither is built. A clean report from
`--bundled` is not a quality claim, and the command's own output says so.

The identical sweep runs in CI as `src/gdskills/bundled-eval.test.ts`, over the
same `evaluateBundledTree` predicate, so the guard and the command cannot
disagree.

---

### `skills tier-model`

The model a flow task's tier means here (read-only; [`flow task plan`](#task-plan-files-tier-and-model)
records the same). Tiers are absolute: `deep` is the largest size class of the
session's provider, `standard` the middle one, `light` the smallest, whatever
the session runs on; inside a class the newest generation of a family wins.
`keryx review tier` is a different rule, relative to the session's model.

- In Claude Code the answer is the host's own word: `deep` is `opus`,
  `standard` is `sonnet`, `light` is `haiku`, unless
  `modelGuidance.claudeSubagentAliases` is `false`.
- In `keryx shell` the models the session's provider reports are placed into
  size classes by their names. The routing category `subagents` then decides:
  `model` is what the shell will run the worker on, by default the session's
  model, and `placement` shows each tier's own model. `model: none named` with
  `routing-refused` or `routing-invalid` means the shell would refuse the
  dispatch. A session named by hand outside the shell needs `--host keryx-shell`.
- Anywhere else, and when nothing can be resolved, the record keeps the
  session's model (`source: session-fallback`) and names the reason.

```console
$ keryx skills tier-model --tier deep --host keryx-shell --session-provider anthropic --session-model claude-sonnet-5-6 --catalog cat.json
# skills tier-model

tier: deep
host: keryx-shell
provider: anthropic
model: claude-sonnet-5-6 (inherited from the session)
source: session-fallback
reason: routing-baseline: keryx shell routes subagents to the session's model whatever their tier (the tier's own model is "claude-opus-5-6"); `keryx routing set subagents auto`, with models in the routing classes, lets the tier choose; the task keeps the session's model
placement: light=claude-haiku-5-5 standard=claude-sonnet-5-6 deep=claude-opus-5-6
```

`--catalog <file|->` takes `[{"name": "<provider>", "models": ["<id>", …]}]`
instead of live detection and is used only for the `keryx-shell` host. `--json`
prints the record. A `set aside:` line names reported models that take no tier
(embedding, image, speech and other non-chat models, and `:free` variants). Every
resolution exits `0`; refused arguments or an unreadable `--catalog` file exit `1`.

## skill-verify-skill

Top-level alias for `skills verify` — verify a project skill against current repo
evidence and write a verification report.

```
keryx skill-verify-skill <skill-or-target>
```

Accepts the same flags as `skills verify` (`--dry-run`, `--json`, `--all`).

---

## health

Aggregate code-quality signals from multiple tools (ESLint or oxlint, TypeScript,
tests, dependency audit, SonarQube, plus built-in complexity/coverage/churn) into
per-scope health scores, compare against a baseline, and evaluate a pass/warn/fail
quality gate.

```
keryx health run [--strict] [--scope <sel>] [--changed [--since <ref>]] [--source <list>]
keryx health status
keryx health gate [--strict-warn]
keryx health sources
keryx health explain <file-or-module> [--narrate] [--provider <p>] [--json]
keryx health baseline update [--scope <sel>]
keryx health trend [--scope <key>] [--limit <n>]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `run` | `--strict`, `--scope project\|module:<name>\|file:<path>`, `--changed`, `--since <ref>`, `--source eslint,typescript,...` | Run the full pipeline, write `latest.json`/`latest.md` + history, print gate + score. Exit `1` if gate = fail. |
| `status` | — | Read the last report: enabled, last run, gate, project score, regressed scopes, per-source status, trend. |
| `gate` | `--strict-warn` | Re-read the last report's gate (no re-run). Exit `1` on fail, or on warn with `--strict-warn`. |
| `sources` | — | Detect and list each source's mode/required/status without running the tools. |
| `explain <file-or-module>` | `--narrate`, `--provider <p>`, `--json` | Print a scope's metrics + its first 20 findings from the last report. `--narrate` adds a model-written explanation and **needs a credential** — without one it exits `1`. Note it returns `0` before reaching the model when the scope has no metrics yet; run `keryx health run` first. |
| `baseline update` | `--scope <sel>` | Write current scores into the baseline (all scopes, or those matching the selector). Runs health first if no report exists. |
| `trend` | `--scope <scope-key>`, `--limit <n>` | Print a scope's health-score trend over history. Defaults: scope `project`, limit `20`. |

**`--changed`** lists, and counts in the gate, only findings in files that differ from `--since <ref>` (default `HEAD`),
untracked files included. Failing tests and findings that name no file always count. Scores, trends and the regression
check still cover the whole project. A change can break a file it does not touch, so the gate reasons say how many
findings were left out, and `keryx flow complete` always uses the verdict over all of them. When git cannot answer (no
repository, an unknown ref), the whole project is reported and the reasons say so.

**Lint is a capability, not a tool name.** `health` runs the
linter the project actually has: ESLint is detected from its config files, oxlint
from `.oxlintrc.*` or a `package.json` dependency, and each parses its own JSON
output into findings tagged with the tool that produced them. `sources.eslint.required`
means "this project is linted" — so when oxlint runs and parses, a skipped ESLint
no longer blocks the run (the gate says `NOTE: eslint skipped; lint capability
provided by oxlint` instead of `INCOMPLETE`). A project with neither linter keeps
the previous required-ESLint `INCOMPLETE`, and a half-installed one (config present,
binary absent → `missing`) still blocks.

`required` on a linter therefore means the capability, not the tool: any source
whose adapter declares the lint capability satisfies it, and there is no setting
for "must be linted by ESLint specifically". oxlint is a default optional source,
so a configuration that switches ESLint off and uses neither linter now reports
`coverage: partial` (lint is genuinely unmeasured there) where it used to report
`complete`; the gate status does not change. A linter excused because another
one ran gets no `OPTIONAL: … skipped` line, so the reasons agree with coverage.
A linter left out by `--sources` is never excused: a filtered run does not
report a clean gate.

**The baseline records which sources it measured.** A source that starts being
measured after the baseline was taken — oxlint on a project that already named
it, for example — adds findings, but they are new measurement of unchanged
code, so they are left out of `regression_score` and `trend` and cannot fail
the gate as a regression; `health_score` still counts them (a coverage report
seen for the first time is treated the same way). The gate names them —
`NOTE: not in the baseline yet, so not compared for regression: oxlint` — on
every run until you run `keryx health baseline update`; from then on the new
source is compared like any other. `health run` never rewrites an existing
baseline. "Measured" means *shaped the scores*: sources that produced a
result, plus coverage whenever its data was applied, whatever coverage's mode.
A baseline taken before sources were recorded is read as every source keryx
had before oxlint. `keryx health baseline update` refuses a report from a
`--sources` run, and a module/file update while the report measured a source
the baseline has not recorded (update the whole project's baseline first).

**A `missing` source names what it looked for.** `eslint`, `oxlint`
and `typescript` now report e.g. `tsconfig.json found, binary not found
(node_modules/.bin/tsc and PATH)`, so the fix is visible in `latest.md` instead of
requiring a guess about whether the tool or the config was absent. oxlint's reason
names the signal that fired: `.oxlintrc.*` found, or oxlint named in
`package.json`. The TypeScript source resolves `tsc` from the project's own
`node_modules/.bin` before `PATH`, so a repository whose compiler is a
dev-dependency is checked by that compiler; that behaviour predates flow 352,
which pins it with a test that puts a decoy `tsc` on `PATH` (AC4).

**The `tests` source.** In `auto` mode, `keryx health run`
used to report the `tests` source as `missing` whenever no persisted
`.metaproject/data/testing` report existed to import — even on a tree where
`bun` was on `PATH` and test files existed, which `keryx health sources`'
own `detect`-only view had always correctly called `available`. The two
views now agree: no persisted report is `available`/not-run (nothing was
executed that pass — `bun test` is still never run as a silent side effect
of the default `auto` mode, unlike ESLint/TypeScript, which have no
narrower default scope), never `missing`. A genuinely `missing` source
(e.g. no `bun` binary at all) now also names which check failed, wherever
the gate reports it.

---

## test

Discover the project's test context and run its existing test runner, normalizing
output into JSON + Markdown reports under `.metaproject/data/testing/`.

```
keryx test init
keryx test analyze
keryx test run [--changed] [--since <ref>] [--strict] [--scope <path>] [--kind <k>]
keryx test status
keryx test context
keryx test report latest [--json]
keryx test related <file>
keryx test suggest <file> [--provider <p>] [--model <m>] [--json]
keryx test explain <file-or-scope>
keryx test coverage-map build|status
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `init` | — | Alias of `analyze` (same code path). |
| `analyze` | — | Scan the tree, detect the test stack, write `context.{json,md}` + `recommendations.md`. |
| `run` | `--changed`, `--since <ref>`, `--strict` (alias `--gate`), `--scope <path>`, `--kind unit\|integration\|e2e\|smoke` | Select tests, run the runner, parse output, write the report. Exit `1` on fail/error. |
| `status` | — | One-line summary: enabled, frameworks, test-file count, last run + status. |
| `context` | — | Print saved context + recommendations (hints to run `analyze` if absent). |
| `report latest` | `--json` | Print the latest normalized report (Markdown, or raw JSON with `--json`). |
| `related <file>` | — | List tests related to a source file by naming/directory heuristics. |
| `suggest <file>` | `--provider <p>`, `--model <m>`, `--json` | **Needs a model credential.** Propose a test plan for the file, matching the frameworks already detected in the project. Exits `1` without a credential. |
| `explain <file-or-scope>` | — | Frameworks + related tests + latest failures filtered by the target. |
| `coverage-map build` | — | Build the test-impact coverage map (source → covering tests) and write the artifact. Prints the source strategy and entry count. |
| `coverage-map status` (default) | — | Report the coverage-map capability + config state, whether a map is present, its `gitRef`, and whether it is stale (a stale map falls back to static selection). Bare `coverage-map` defaults to `status`. |

`--changed` selects tests for changed files (via `git`); with `--strict` and no
matched tests, the run fails — this drives the pre-push gate.

When the opt-in testing coverage-map TIA capability is enabled (see
`init --testing-tia`) and a fresh map exists, `run --changed` prefers the
coverage map to pick precisely the tests that cover the changed sources; it falls
back to the static naming/directory heuristics when the map is missing or stale.
The `smoke` tier (`--kind smoke`) selects the fast smoke subset.

When the `security` module is enabled, `run` runs an advisory security check on the
captured raw log before persisting it. Advisory (the default) reports and still
writes the log; `enforced`/`ci`/`gateway` mode can suppress raw-log persistence
with a masked reason (the run itself is never broken).

---

## stack

Deterministic, offline stack detection. Reads manifest files
(`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, …), marker files
(`Dockerfile`, `.github/workflows/*.yml`, `*.tf`, `*.sql`, …) and runs a
bounded extension scan — no network, no model call — and writes
`.metaproject/data/stack/stack.json`.

```
keryx stack detect [--cwd <dir>] [--json] [--no-write]
```

| Subcommand | Flags | Notes |
|---|---|---|
| `detect` (only subcommand) | `--cwd <dir>`, `--json`, `--no-write` | Detects the repository's stack tags. Writes `.metaproject/data/stack/stack.json` by default; `--no-write` detects and prints without writing. `--json` prints exactly the persisted document. `--cwd` points detection at another directory instead of the current one. |

Every failure mode (an unreadable/unparseable manifest, a workspace root with
no leaf dependency, a bounded scan that hits its file cap) marks `uncertain:
true` for only the tags that signal's family covers — never every tag —
matching `src/review/stack.ts`'s existing fail-open discipline, generalized.
Re-running `detect` on an unchanged tree writes a byte-identical file: the
persisted `detectedAt` is kept whenever the content fingerprint
(`inputsSha256`) is unchanged.

---

## metrics

Provenance-aware execution observability: per-run evidence, active-time
accounting, and baseline-aware comparison.

```
keryx metrics status
keryx metrics collect --events <events.json> [--run-id <id>] [--skill <name>]
keryx metrics validate <run.json>
keryx metrics latest
keryx metrics show <run-id>
keryx metrics compare <run-a> <run-b> [--json]
keryx metrics rebuild --source <events.json>
keryx metrics plan --profile lightweight [--changed <file,...>]
keryx metrics benchmark init --tasks <task-a,task-b,task-c> --out <manifest.json>
keryx metrics benchmark validate <manifest.json>
```

| Subcommand | Description |
|---|---|
| `status` | Whether metrics collection is configured, and what has been recorded. |
| `collect` | Fold an events file into a durable run record. |
| `validate <run.json>` | Check a run record against the schema. |
| `latest` / `show <run-id>` | Print the most recent run, or a named one. |
| `compare <run-a> <run-b>` | Diff two runs. `--json` for the machine-readable form. |
| `rebuild --source` | Regenerate run records from an events file. |
| `plan --profile lightweight` | Plan a low-overhead collection profile, optionally scoped with `--changed`. |
| `benchmark init \| validate` | Create and check a paired-comparison manifest. |

> **No performance claim has been made about keryx.** The benchmark harness
> exists so that a paired Keryx/no-Keryx comparison can be run and reported
> honestly, not to support a number that has already been published.

---

## memory

Long-term, typed project memory: durable Markdown entries (lessons, decisions,
constraints, known mistakes, patterns, …) under `.metaproject/memory/`, with
deterministic (non-LLM) search, dedup, and consolidation.

```
keryx memory new <type> [slug] --title "<title>" [--force]
keryx memory index [--embeddings]
keryx memory search "<query>" [--module <m>] [--entity <e>] [--status <s>] [--limit <n>] [--as-of <YYYY-MM-DD>] [--class <semantic|episodic|procedural>] [--semantic] [--save-report]
keryx memory transition <path> --to <draft|accepted|conflict|deprecated> [--reason <text>]
keryx memory supersede <old-path> --by <new-path> [--date <YYYY-MM-DD>]
keryx memory assets list | verify [<id>] | pull <id>
keryx memory ingest --from-<source> <path>
keryx memory check
keryx memory reflect [--narrate] [--provider <p>]
keryx memory handoff --from <harness> --target <harness> [--scope project|user] [--json]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `new <type> [slug]` | `--title "<t>"`, `--force` | Scaffold a new draft entry; print possible duplicates. |
| `index` | `--embeddings` | Build an optional disposable catalog at `data/memory/index/index.json`; `--embeddings` additionally builds a disposable vector cache when the capability is available. Search scans canonical Markdown directly and does not consume either generated output. |
| `search "<query>"` | `--module <m>`, `--entity <e>`, `--status <s>` (e.g. `accepted`), `--limit <n>` (1–100), `--as-of <YYYY-MM-DD>`, `--class <semantic\|episodic\|procedural>`, `--semantic`, `--save-report` | Filesystem-pure ranked retrieval by default; validates status/class/date/limit before reading. Lexical mode applies a small English suffix stemmer to both the query and each entry's title/body, so `release` also matches `released`/`releases`/`releasing` — a separate, narrower normalisation from the base tokenizer `dedup`/relevant-recall use, so title/summary similarity is unaffected. On zero hits (and no explicit `--semantic`), the output gains one hint line: `--semantic` is available when an embeddings index already exists for the project, otherwise how to build one (`keryx memory index --embeddings`) — as a `semanticHint` string in `--json`. `--save-report` explicitly publishes one bounded immutable report under ignored `.metaproject/runtime/memory/search/<run-id>/`; without it neither text nor `--json` writes artifacts. While a managed review package is active (`review start` or `review attach`), every `memory` subcommand and the MCP memory tools also append one line to that package's `tool-calls/orchestrator.jsonl`; output and exit code are unchanged, and with no active package nothing is written. |

Generated memory catalogs and embedding caches under `.metaproject/data/memory/`
are disposable and ignored. Existing legacy `data/memory/artifacts/latest.*`
files receive an advisory during init/update; migration is maintainer-owned and
never deletes files or changes the Git index automatically.
| `transition <path>` | `--to <draft\|accepted\|conflict\|deprecated>`, `--reason <text>` | Explicit validated lifecycle transition through the guarded atomic write seam; invalid or terminal edges fail without changing bytes. |
| `supersede <old-path>` | `--by <new-path>` (required), `--date <YYYY-MM-DD>` | Mark one entry as superseded by another. Non-destructive and git-diffable — both entries stay on disk. A blocking security gate can abort the write. |
| `assets list \| verify [<id>] \| pull <id>` | — | Manage declared assets from `assets.lock.json` (`list`/`verify`/`pull`; `pull` is the only networked verb). |
| `ingest` | `--from-review\|--from-health\|--from-job\|--from-skill-verifier <path>` | Extract candidate insights from a source artifact into ADD/UPDATE entries. |
| `check` | — | Integrity/lint pass (metadata, links, dedup, conflicts, index). Exit `1` on issues. |
| `reflect` | `--narrate`, `--provider <p>` | Cluster entries by tag and create `pattern` drafts for clusters ≥ min size. `--narrate` adds a model-written summary of the memory and **needs a credential** — without one it exits `1`. |
| `handoff` | `--from <harness>`, `--target <harness>` (both required), `--scope project\|user` (default `project`), `--json` | Explicit cross-harness memory read: entries whose `Source-Harness` matches `--from` and whose `Target-Harnesses` is unset or includes `--target`. Fails closed on an unreadable folder, unreadable file, or malformed entry — the result reports `status: "incomplete"` (exit `1`) rather than silently returning a partial set as if it were complete; a clean scan reports `status: "complete"` (exit `0`). An unknown harness id or scope exits `2` with a named reason. |

Entry types: `lesson`, `decision`, `constraint`, `known-mistake`,
`historical-context`, `pattern`, `task-note`, `review-note`, `incident`,
`migration-note`, `integration-note`.

When the `security` module is enabled, `ingest` runs an advisory security check
before writing each accepted entry. Advisory (the default) reports and writes;
`enforced`/`ci`/`gateway` mode can skip an entry's write with a masked reason.

---

## folio

Publishes a [folio](guides/desktop-folios.md), one self-contained HTML page, to the Team Hub this checkout is connected to, and says who can open it.

```bash
keryx folio publish <file.html> [--access private|hub|link] [--yes] [--json]
keryx folio list [--json]
keryx folio access <id> private|hub|link [--yes] [--json]
keryx folio unpublish <id> [--json]
```

`publish` puts the page on the Hub and prints its address. The page is private unless `--access` says otherwise. Publishing a file of the same name again replaces the content and keeps the id, the level and the link. If that level is `link`, the new content is open to anyone at once, so it is confirmed like `link` itself. The title is the `<title>` of the page, and a page may have at most 8 MiB.

`private` is for the owner only, `hub` for everyone signed in who can open the project, and `link` for anyone who has the address, without a sign-in. `link` asks for confirmation in a terminal; without one it needs `--yes`. Leaving `link` ends that address for good, and choosing it again makes a new one.

`list` shows your folios and those open to you. Only the owner changes the level. `unpublish` deletes the copy on the Hub, never the file. An operator also gets the private folios of other people listed, with owner and date but no title, and can unpublish them.

The checkout has to be connected with `keryx hub connect`, and a person's Hub token has to be in the environment variable that connection names (`KERYX_HUB_TOKEN` by default). An agent key is refused. With a shared token, everyone who holds it counts as the owner. When an agent runs `publish` or `access`, Keryx asks you first, in every permission mode.

With `--json`, a refusal is printed as `{"schemaVersion": 1, "refusal": {"reason", "message"}}` and the exit code is 1.

## flow

Agent-first work lifecycle ("Task Manager"; manifest module id `tasks`). Each unit
of work is a self-contained package under `.metaproject/flows/`, driven through a
strict status state machine with hard completion gates. The CLI is the sole writer
of flow state.

```
keryx flow init (--issue <url> | --title "<t>") [--slug <s>] [--base <branch>] [--owner "<name>"] [--outcome-author agent|human] [--origin <kind> --quote "<verbatim>" --source "<ref>"]
    [--delivery single-pr|task-prs]
keryx flow init --draft <name> [--json]
keryx flow draft list|show|look|apply|check|render
keryx flow list
keryx flow status <id> [--json]
keryx flow freeze <id>
keryx flow plan <id> [--provider <p>] [--json]
keryx flow start <id>
keryx flow next <id> [--json]
keryx flow next <id> --ready [--json]
keryx flow task add <id> --title "<t>" [--kind <k>] [--depends T1,T2] [--check "<command>"]
keryx flow task done <id> <taskId> [--disposition <d>] [--reason "<why>"]
    [--result <result.json> --resolved <resolved.json>]
keryx flow task plan <id> <taskId> --files <a,b,…> [--ac AC1,AC2] [--security] [--tier light|standard|deep|auto --reason "<why>"]
keryx flow task check <id> <taskId> --command "<command>" | --clear
keryx flow task lane <id> <taskId> --branch <branch> [--pr <url>]
keryx flow task lane <id> <taskId> --clear --reason "<why>"
keryx flow task attempt <id> <taskId> --outcome started|failed|blocked [--detail "<what>"]
keryx flow task depends <id> <taskId> --on T1,T2|none --reason "<why>"
keryx flow owner set <id> --owner "<name>" --reason "<why>"
keryx flow delivery set <id> single-pr|task-prs --reason "<why>"
keryx flow branch set <id> --branch <branch> --reason "<why>"
keryx flow base set <id> --base <branch> --reason "<why>"
keryx flow outcome author <id> agent|human --reason "<why>"
keryx flow origin set <id> <kind> --reason "<why>" [--quote "<verbatim>"] [--source "<ref>"]
keryx flow ac confirm <id> <ACn> [--note "<evidence>"] [--signed-by "<name>"]
keryx flow ac update <id> --reason "<why>"
keryx flow ac update <id> --criterion ACn --text "<criterion>" --reason "<why>"
keryx flow ac reseal <id> --reason "<why>"
keryx flow ac kinds <id> [--json]
keryx flow check-ac <id> [--diff <ref>|--pr <n>] [--json] [--refresh]
keryx flow implemented <id> --pr <url>
keryx flow complete <id> [--comment] [--merged <commit>] [--signed-by "<name>"] [--confirm-token <token>]
keryx flow confirm <id> [--merged]
keryx flow recover <id> --reason "<why>"
keryx flow close <id> --kind landed|abandoned|superseded --reason "<why>" [--pr <url>] [--superseded-by <flow-id|url>] [--signed-by "<name>"]
    [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]
keryx flow reopen <id> --reason "<why>" [--signed-by "<name>"]
    [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]
keryx flow block <id> --reason "<why>"
keryx flow unblock <id>
keryx flow check
keryx flow renumber <dir> --to <id> --reason "<why>"
keryx flow repair-reviews
keryx flow schema [--out <path>]
```

**Drafts.** A new flow can be discussed before it exists. The draft is a Markdown
file, `.keryx/flow-drafts/<name>.md`, changed one item at a time by the agent's
`flow_draft` tool or by `keryx flow draft apply`; keryx writes its page to
`.keryx/folios/flow-<name>.html` after each change. The skill is `flow-draft`.

| Command | What it does |
|---|---|
| `flow draft list [--json]` | Every draft and its state: in discussion, ready, or the flow made from it. |
| `flow draft show <name> [--json]` | The draft. With `--json`, its flow and what is missing. |
| `flow draft look "<words>"` | What the wiki, the code graph, memory and past flows hold about an idea. No model is used. |
| `flow draft apply <name> --changes '<json list>' \| --file <path\|->` | Applies the same changes as `flow_draft`: all of them or none. |
| `flow draft check <name> [--json]` | What is missing before a flow can be created. Exit code 1 while something is. |
| `flow draft render <name>` | Writes the page again after the draft was edited by hand. |
| `flow init --draft <name>` | Creates the flow from a ready draft and freezes its criteria. Does not start it. A draft makes one flow. |

| Subcommand | Flags / args | Description |
|---|---|---|
| `init` | `--issue <url>` \| `--title "<t>"`, `--slug <s>`, `--base <branch>`, `--owner "<name>"`, `--outcome-author agent|human`, `--origin <kind>`, `--quote "<verbatim>"`, `--source "<ref>"`, `--delivery single-pr\|task-prs` | Scaffold a flow package. `--delivery` sets [how code tasks land](#task-lanes-delivery-task-prs); without it the flow is `single-pr`. Requires a title or issue URL. The new id skips every number a known remote branch already uses, and the package opts into the [folder-committed gate](#the-folder-committed-gate) (`gates.folderCommitted: true`; with `flow.package_storage: "local"` it writes `false`, the gate is skipped, and the journal records `package storage: local`). Writes four default tasks (T1 context, T2 implement, T3 test, T4 review), each marked `origin: "scaffold"` — see [the default task scaffold](#the-default-task-scaffold). `--owner` names the human accountable for the flow (see [the owner and completion signatures](#the-owner-and-completion-signatures)) — never inferred, so an omitted `--owner` leaves the flow with no owner rather than a guessed one. `--outcome-author` records who wrote the outcome criterion: `agent` when omitted, `human` only when the flag says so, never inferred; any other value is refused before the flow is created. It gates nothing (see [the outcome author](#the-outcome-author)). `--origin` records where the flow came from, with the evidence its kind needs; without it, or without the evidence, the flow is created with an `unknown` origin and the command says why (see [the origin](#the-origin)). |
| `origin set <id> <kind>` | `--reason "<why>"`, `--quote "<verbatim>"`, `--source "<ref>"` | Change where the flow came from: `human-request`, `agent-finding`, `agent-proposal`, or `unknown` to clear it. Refuses a missing `--reason` and any other kind. The evidence rule applies, using the quote and source already on the flow or the ones given here; without it nothing is written and the reason is printed. Writes the `origin` field and appends one `journal.md` line naming the old origin, the new one and the reason, together; setting what the flow already holds writes nothing. Works on any flow, never touches `outcomeAuthor`, gates nothing. |
| `outcome author <id> agent\|human` | `--reason "<why>"` | Change who wrote the flow's outcome criterion. Refuses a missing or empty `--reason` and any other value. Writes the `outcomeAuthor` field and appends one `journal.md` line naming the old value (or `unknown`), the new value and the reason, together; setting the value already held writes nothing. Gates nothing. |
| `list` | — | List all flows with status + task counts. |
| `status <id>` | `--json` | Print one flow: the delivery mode, and in `task-prs` the flow branch and each task's [plan and lane rows](#task-lanes-delivery-task-prs); status, the closure block of a `closed` flow (kind, reason, who and when, how it was confirmed, the PR with its state, failing gates, whether completion could start), a `storage: local` line when packages are local, source, AC state, PR, outcome author (`agent`, `human` or `unknown`), origin (kind, quote, source; `origin: unknown` for a flow without one), owner, latest signature, tasks, recent history. For a `done` or `closed` flow whose directory git tracks, it ends with a `note:` when that directory has uncommitted changes (a common cause is the closing state `flow complete` or `flow close` writes after the merge; informational; nothing gates on it, and a flow directory git does not track gets no note). The TUI's `/flows` detail tab shows the same note. `--json` prints the stored flow state instead, `closure` and `closureHistory` included. |
| `freeze <id>` | `--yes` (or env `KERYX_NONINTERACTIVE=1`) | Record the AC checksum; transition `initializing → ready`. Also derives each criterion's verification kind from its trailing marker (see [verification kinds](#verification-kinds)) into `acKinds` and prints the distribution. A kind never refuses a freeze; a malformed marker is printed as a warning and reads `unclassified`. Criteria with no marker print `warning: no verification kind on AC1, AC2 — …`; on a terminal (not under `NODE_ENV=test` or `CI`) the command then asks `freeze without a verification kind on …? [Y/n]`; an empty answer or yes freezes, and only an explicit no cancels (the flow is left unchanged). `--yes` or `KERYX_NONINTERACTIVE=1` skips the prompt. A non-interactive run always freezes. The warning and prompt appear only when the freeze can happen (a flow in the right status with real criteria). Either way that freezes appends one `journal.md` line (the warning, or "operator froze without a verification kind on …"). |
| `plan <id>` | `--provider <p>`, `--json` | **Needs a model credential.** Break the flow's frozen acceptance criteria into a proposed task breakdown. Exits `1` without a credential. |
| `start <id>` | — | Transition `ready → in-progress`. |
| `next <id>` | `--json` | The first task that is not `done` and whose declared `dependsOn` are all `done` — the resume decision, computed from the record rather than re-derived from prose. Exits `1` when work remains and nothing can start (an unsatisfiable dependency or a cycle); `keryx flow check` names which. A `closed` flow hands out no task, whatever its tasks say: the command prints that the flow is closed and how to reopen it, `--json` gives `kind: "closed"` with an empty `unresolved`, and the exit code is `0`. Also reports the task's **resume state** — `never-started`, `ended` (a prior attempt reported how it finished), or `unresolved` (an attempt was opened and no end was recorded, so whether its work landed cannot be told from the record) — plus every other not-done task carrying an unresolved attempt. `--json` carries this as `resume` and `unresolved`. |
| `next <id> --ready` | `--json` | Every task that can start now, for tasks that run side by side. See [task lanes](#task-lanes-delivery-task-prs). |
| `task plan <id> <taskId>` | `--files <a,b,…>` (required), `--ac AC1,AC2`, `--security`, `--tier light\|standard\|deep\|auto` with `--reason "<why>"` | Record the task's files, compute its tier and resolve the tier's model. See [task plan](#task-plan-files-tier-and-model). |
| `task lane <id> <taskId>` | `--branch <branch>` (required), `--pr <url>`; or `--clear --reason "<why>"` | Record the task's own branch and pull request, or take a mistaken lane off. See [the lane and the `task done` gate](#the-lane-and-the-task-done-gate). |
| `delivery set <id> <mode>` | `single-pr\|task-prs`, `--reason "<why>"` (required) | Change how code tasks land. Refused once a task has an attempt or a lane, or a code task (`implement`, `test`, `docs`) is done. `single-pr` drops the recorded flow branch. |
| `branch set <id>` | `--branch <branch>`, `--reason "<why>"` (both required) | Record or repair the flow branch of a `task-prs` flow. Refused for a `single-pr` flow, for the flow's recorded base branch or the repository's default branch (`origin/HEAD`, else `main` and `master`), also when another base is recorded (the message says which of the two it is), for a name that is not a local branch name, and for a branch that is a task's lane. A name that differs from one of these only in letter case counts as the same branch, on every platform. |
| `base set <id>` | `--base <branch>`, `--reason "<why>"` (both required) | Change the base branch the flow must land on. In a `task-prs` flow it refuses the flow branch, also written with a remote prefix, and a task's lane branch. Refused on a [closed flow](#a-closed-flow). |
| `task add <id>` | `--title "<t>"` (required), `--kind context\|implement\|test\|review\|docs`, `--depends T1,T2` | Append a task. `--depends` is read by `flow next` and validated by `flow check`. |
| `task done <id> <taskId>` | `--disposition completed\|blocked\|failed\|skipped`, `--reason "<why>"` | Mark a task `done`. In a `task-prs` flow a task with a lane is [refused until its pull request is merged](#the-lane-and-the-task-done-gate). A `failed` or `blocked` close **records an attempt automatically** — those two dispositions are attempts by definition, and requiring a second command is why the counter read zero across seven flows. |
| `task attempt <id> <taskId>` | `--outcome started\|failed\|blocked` (required), `--detail "<what happened>"` | Record one execution attempt explicitly. Appends to the same append-only log `task done` writes to. |
| `task depends <id> <taskId>` | `--on T1,T2\|none` (required), `--reason "<why>"` (required) | Rewrite one task's `dependsOn` — the repair for the three unsatisfiable shapes `flow check` reports. Until this existed, `--depends` wrote the field once at creation and nothing could rewrite it, so the only remedy was editing `flow.json` by hand; flow 178 carried a self-dependent `T10` for two weeks because the check was right and the operator had nowhere to go. Ids are normalised, so `t1`, `T1` and ` t1 ` are one edge. The change is validated against the same `dependencyIssues` the check uses and **refused if it would introduce an issue that was not already there** — deliberately narrower than "the graph must end clean", because a flow with two broken tasks has to be repairable one task at a time. A refused change leaves the record exactly as it was found. `--on none` clears the field. |
| `owner set <id>` | `--owner "<name>"` (required), `--reason "<why>"` (required) | Set or change the flow's owner — the human accountable for it. **Never inferred**, and a `--reason` is required even for the first assignment. Every change is kept, not overwritten: it appends a `history` event naming the previous owner, the new owner, the reason and the time, so no earlier owner is ever lost. See [the owner and completion signatures](#the-owner-and-completion-signatures). |
| `ac confirm <id> <ACn>` | `--note "<evidence>"`, `--signed-by "<name>"` | Confirm one acceptance criterion. Warns, and still confirms, when the criterion carries a sensitivity note and `--note` has no `evidence: <ref>` label (case-insensitive, with a word boundary before it, so `no-evidence:` does not count; the reference is the rest of the note up to the next `;`, trimmed, and must be non-empty and not `n/a`, `na`, `none`, `-`, `tbd`, `todo` or `ref`; leading and trailing punctuation, symbols and whitespace are ignored, so `n/a.` and `(none)` do not count, and the `<ref>` template pasted from the warning does not count either; nothing else in the note is inferred as evidence). Appends an append-only signature recording who confirmed it (see [the owner and completion signatures](#the-owner-and-completion-signatures)) — a repeated confirmation of the same criterion adds a new signature rather than replacing the last one. |
| `ac update <id>` | `--reason "<why>"` (required); or `--criterion ACn --text "<criterion>"` together with `--reason` | Re-freeze the AC checksum **and void every prior confirmation** — right when the criteria changed, because a criterion nobody confirmed in its current wording has not been confirmed. Wrong when only the seal is stale; use `ac reseal` for that. Without `--criterion`/`--text`, re-freezes the file exactly as an operator already edited it (the only behaviour before flow 293). With both, rewrites that one `ACn` line's text itself — **only when the criterion is genuinely a single line**, the format the file's own Rules section prescribes — or appends it, when `ACn` is the **next unused number** (highest existing `ACn` + 1; a gap in the numbering, e.g. AC1/AC2/AC4 with AC3 missing, can never be filled this way — the refusal names the gap and says to edit the file directly and re-freeze with `--reason` alone). If the target criterion has ANY indented, non-blank line following it before the next `- ACn:` line, a blank line, or a heading — a criterion wrapped across two lines, a sub-bullet evidence note, a fenced code block, anything — the command **refuses**, naming the criterion, and writes nothing; there is no way to tell "this is the criterion continuing" from "this is unrelated content under it" from the file alone, so it never guesses at either. Edit the file directly and re-freeze with `--reason` alone instead. `--text` and `--reason` must each be non-empty, fit on one line, and (for `--text`) not repeat its own `- ACn:` prefix. `--criterion` and `--text` must be given together; either alone is refused. The flow's `history` records the criterion, its (single-line) previous text and its new text alongside the reason. The write itself preserves the rest of the file's bytes exactly: an untouched line keeps its own original line ending (even in a file with mixed `\n`/`\r\n` endings), and an appended line takes the ending of the line it follows. |
| `ac reseal <id>` | `--reason "<why>"` (required, one line) | Re-seal a stale checksum over a file that did **not** change, keeping the confirmations. Refuses unless git reports the criteria file tracked and unchanged against HEAD, and refuses when git cannot answer at all — no evidence must not read the same as clean. It proves the file being sealed now is the file committed now; it cannot prove the old checksum was ever right. Exists because the only other repair destroys the record: flow 002 carries ten dated confirmations against a criteria file byte-identical to its first commit, with a checksum sealed against content predating the squashed `0.1.0` import. |
| `ac kinds <id>` | `--json` | Report each criterion's verification kind, the distribution, the runnable coverage and how many `exec`/`invariant` criteria carry a sensitivity note, read from the criteria file (see [verification kinds](#verification-kinds)). Read-only, no model call; exits `1` when a marker is malformed, naming the criterion. |

Every `ac` subcommand refuses an argument it does not use — an extra positional, an unrecognised flag, or `--text` without `--criterion` (or the reverse) — rather than dropping it silently and reporting success. `ac update <id> AC1 --text "…" --reason "…"` (the syntax before flow 293) is refused: `AC1` is not a positional `ac update` accepts. Every value flag (`--note`, `--signed-by`, `--reason`, `--criterion`, `--text`) consumes the very next token as its value even when that value itself starts with `--` (e.g. `--note "--dry-run mode was used"`), unless that next token is itself one of the subcommand's own flag names — then it is refused as a missing value (`missing value for --note`) rather than silently swallowing the next flag as text.
| `check-ac <id>` | `--diff <ref>`, `--pr <n>`, `--json`, `--refresh` | **ADVISORY.** Jev checks the flow's change against its FROZEN acceptance criteria; never changes flow state and never confirms an AC. `--refresh` bypasses a cached result even when the diff and criteria checksum match. See [check-ac](#flow-check-ac) below. |
| `implemented <id>` | `--pr <url>` (required) | Transition `in-progress → implemented`; record the draft PR. In a `task-prs` flow a pull request into the flow's own branch or a lane branch is refused: record the one that goes from the flow branch into the base branch. |
| `complete <id>` | `--comment`, `--merged <commit>`, `--signed-by "<name>"`, `--confirm-token <token>` | Run completion gates; on pass `→ done` (optionally comment the issue) and append a completion signature, on fail `→ in-progress`. After a successful completion it prints the same `note:` as `flow status` when the git-tracked flow directory has uncommitted changes (the closing state written after the merge is a common cause); the note never changes the exit code. Every outcome but a dead process leaves the flow in `in-progress` or `done`, never in `completing`: a gate that throws, or a criteria file changed mid-run, is recorded as a failed attempt. See [the owner gate](#the-owner-gate), [the folder-committed gate](#the-folder-committed-gate), [the owner and completion signatures](#the-owner-and-completion-signatures) and [the confirmation token](#the-confirmation-token). |
| `check-complete <id>` | `--merged <commit>`, `--confirm-token <token>`, `--json` | Evaluate every gate `complete` would, through the same function, and write nothing: no status change, no `completionAttempts` entry, no signature, no lock, no spent token. Also reports whether `complete` could start from the flow's status, and the PR's merge state from the tracker: `merged`, `open`, `closed`, `not-found`, `no-pr`, or `unknown` whenever the tracker did not say (with `--merged`, `merged` means the `main-merge` gate passed). Under each failing gate it names the command that fixes it where one is known, such as `keryx flow ac confirm <id> AC2`. The merge state is reported beside the gates, not as one: the pull-request gate asks for green checks. Exits 0 when `complete` would pass, 1 when it would not, and 2 when the check could not run (an unknown id, say); with `--json` that case prints `{"error":{"message":...}}`. The `/governance` modal's `c` runs the same check. |
| `confirm <id>` | `--merged` | Mint a completion confirmation token for a flow that requires one. Refuses unless stdin and stdout are terminals, the flow is `implemented` (or `in-progress` with `--merged`), and its criteria are frozen and unchanged. Shows what is being confirmed, asks for a random code typed back on `/dev/tty`, then prints the token once. See [the confirmation token](#the-confirmation-token). With `--merged` the token binds only `merged`, not a commit: the commit is named later, at `flow complete --merged <commit>`, so the token does not pin which commit that is. `--merged` is accepted on an `implemented` flow that records a PR too, matching `flow complete --merged` being allowed from `implemented`; the token then binds `merged`, and a PR completion with it fails as `token_target_mismatch`. |
| `recover <id>` | `--reason "<why>"` (required) | Move a flow left in `completing` (by a process that died mid-`complete`) back to `in-progress`, recording the reason, the last event before the interruption, and whether the criteria file is intact. Refuses from any other status and while another process holds the flow's lock. `flow status` and the TUI's `/flows` view label such a flow `interrupted` and name this command. |
| `close <id>` | `--kind landed\|abandoned\|superseded` (required), `--reason "<why>"` (required, one line), `--pr <url>`, `--superseded-by <flow-id\|url>` (required with `superseded`, refused otherwise), `--signed-by "<name>"` (one line, no hidden characters), `--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"` | Close a flow that cannot reach `done` the normal way: the work landed another way, was dropped, or another flow replaced it. Needs a fresh operator yes: a typed answer in the controlling terminal, a host question (`--answered-by`), or the `flow_close` card in `keryx shell`; an unattended or nested run cannot confirm. The question names the failing gates, the reason and, when given, the `--superseded-by` target and the `--signed-by` name; it also carries HEAD, the PR URL and a digest of the failing gates' details and of whether completion could start, so a host answer goes stale when any of these changes. Printed above it are the details: each failing gate, whether completion could start, the PR with its state, and every task attempt nobody ended (closing leaves it open). The PR's state and the open attempts inform the operator and are not part of the question, so a change in them does not make an answer stale. Where an agent has no terminal to ask at, or a host answer does not match the current question, the refusal writes nothing and prints the details, the exact question and the three host flags, which replace any the command already had; so an agent runs the command once to learn what to ask. An unattended or autonomous run gets a plain refusal without the question, because its host answer would be refused too. A host answer closes or reopens a flow once: a source and ref already used on this flow are refused, so ask a fresh question. After a reopen the question also says how many times the flow was closed and reopened, so an earlier answer does not fit it. `--superseded-by` takes a URL or the id of another flow of this project; the flow itself and an unknown id are refused. Refuses a flow that is already `done` or `closed`, and a flow that could complete normally, meaning the move to `completing` is allowed and every gate passes or is skipped (complete it instead). A flow that lacks only its required confirmation token is refused as well: run `keryx flow confirm <id>`, then `keryx flow complete <id> --confirm-token <token>`. A `blocked` flow whose gates pass still closes. Writes status `closed` and one `closure` record (kind, reason, who and when, how it was confirmed and the operator's words, the status it was closed from, the working tree's HEAD, every gate's outcome and whether completion could start, and the PR with its state `merged`, `open`, `closed` or `unverified`). It does not weaken a gate: `done` still means every required gate passed. `flow list` shows `[closed:<kind>]` with the reason. What a closed flow refuses is listed [below](#a-closed-flow). |
| `reopen <id>` | `--reason "<why>"` (required, one line), `--signed-by "<name>"`, `--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"` | Undo a close. Needs the same fresh operator yes (terminal, host question, or the `flow_reopen` card), and a refusal prints the exact question to ask in the same way. A `--signed-by` name is part of the question, and a host answer already used to close or reopen this flow is refused. The flow returns to the status it was closed from; the closure record moves to the flow's `closureHistory`, with the host question that reopened it as `reopenHostQuestion` when there was one. Refuses a flow that is not `closed`. |
| `block <id>` | `--reason "<why>"` (required) | Transition a flow `→ blocked`, saving the previous status. Refused on a flow that is `done`, `closed` or already `blocked`. |
| `unblock <id>` | — | Restore the saved previous status. |
| `check` | — | Consistency audit across all flows: structure, checksums, schema, duplicate ids, plus every `dependsOn` that can never be satisfied (unknown id, self-reference, cycle) and every task recorded `failed`/`blocked` with no attempt behind it. A local folder whose number the default branch (`<remote>/main`, `<remote>/master` or the `<remote>/HEAD` target) holds under a **different** folder name fails as `duplicate-id`; a clash with any other remote branch is only a **warning** (that branch may be stale), and `flow init` still skips its number. The failure message names the ref and ends with `keryx flow renumber <dir> --to <free id> --reason "<why>"`. A flow folder that is not committed (not in `HEAD`) is a **warning**, never a failure: after the normal output it prints `flow folder <dir> is not committed: commit it in the same PR as the code`, and the exit code is unchanged. With `flow.package_storage: "local"` this uncommitted-folder warning and the `not committed` tag are not emitted. Both are silent outside a git repository. `flow list` and the TUI (`/governance` flow list and detail) tag the same flows `dup id` / `not committed`. |
| `renumber <dir>` | `--to <id>` (required), `--reason "<why>"` (required) | Repair a duplicate flow id. Refuses an id a known remote branch uses (`Flow id <id> is already used on <ref> (<dir>) and cannot be reused`). |
| `repair-reviews` | — | Re-point review records (`manifest.json`, `scope.md`, `findings.json`, review-note links) of flows renumbered before `renumber` rewrote them, by replaying `id-map.json` against each flow's current directory. Idempotent. |
| `schema` | `--out <path>` | Emit the flow JSON schema. |

Statuses: `initializing`, `ready`, `in-progress`, `implemented`, `completing`,
`done`, `blocked`, `closed`. `done` and `closed` are terminal; `closed` is reached
only through `flow close`, and only `flow reopen` leaves it (see
[a closed flow](#a-closed-flow)). `task` and `ac` are command groups — the atomic verbs are
`task add`, `task done`, `task attempt`, `ac confirm`, `ac update`.

### A closed flow

A `closed` flow takes no work until `keryx flow reopen`:

- `flow task add`, `task done`, `task attempt` and `task depends`, `flow ac
  confirm`, `ac update` and `ac reseal`, and `flow base set` refuse it, write
  nothing and name `keryx flow reopen`. A `done` flow still accepts them.
  A `closed` flow also refuses `flow task plan`, `flow task check`, `flow task lane`,
  `flow delivery set` and `flow branch set`.
- `flow block` refuses it, and no other status change leaves `closed`.
- `flow next` answers that the flow is closed, and so does a `flow-next` trigger.
- It never stands in for new work. `flow init --issue`, Desktop's **Create Flow**
  and an `open-flow` trigger with `skipIfOpen` do not count it. A review package
  written without `--flow` attaches to a closed flow only when no other flow
  matches its target.

When the `security` module is enabled, `complete` adds a `security` completion
gate. Advisory (the default) makes it informational (`pass`, never blocks);
`enforced`/`ci`/`gateway` mode can fail the gate and hold the flow in
`in-progress`. The gate is omitted entirely when the module is disabled.

### Verification kinds

A criterion may end with one trailing marker that says how it is verified. The
marker is part of the criterion line, so the freeze checksum covers it:

```markdown
- AC1: the parser rejects two markers [verify: exec `bun test src/flow/ac-kinds-errors.test.ts`]
- AC2: no code path refuses a freeze on a kind [verify: invariant `bun test src/flow/ac-kinds-never-gates.test.ts`]
- AC3: the wording is clear to a new reader [verify: judged]
- AC4: the release is announced [verify: none — a person posts it]
```

| Kind | Meaning |
|---|---|
| `exec` | a command whose exit code decides the criterion |
| `invariant` | a command that must keep passing after the work |
| `judged` | a person reads the evidence |
| `none` | honestly unverifiable; the reason is required |
| `unclassified` | no marker — every criterion written before kinds existed |

Rules the parser keeps: a marker inside a code span is prose, not a marker; two
markers outside code are an error; the marker must be the last thing on the line
and close with `]`. An unmarked criterion is `unclassified`, never `none` — a
missing decision is not a decision that nothing can be checked.

`acKinds` on `flow.json` is **derived** from `acceptance-criteria.md` at
`flow freeze` and `flow ac update`; the file stays the source of truth. A flow
frozen before kinds existed has no `acKinds`, which reads as fully unclassified
(not as zero criteria). An `exec` or `invariant` marker may carry one optional sensitivity note, which
says how the check was shown to catch a regression:

```markdown
- AC5: a failed save shows an error and a retry creates no duplicate [verify: exec `bun test src/save.test.ts` · sensitive: failure-scenario]
```

The separator is `·` or an ASCII `;`. The values are `revert` (the check fails
with the change reverted), `mutation` (it fails against a mutated build) and
`failure-scenario` (it exercises the failure path and asserts an observable
result). The note is rejected on `judged` and `none`: such a criterion reads as
`unclassified` with a parser error. `flow ac kinds` counts the criteria that
carry it, and `flow ac confirm` warns when the `--note` has no `evidence: <ref>` label.

A kind is **information only**: it never refuses a
freeze, a confirmation or a completion, and it never makes a step mandatory.
`flow check-ac` strips the marker before it looks at a criterion's wording.

Writing the marker: `flow init` scaffolds each criterion as
`- AC1: <replace …> [verify: <exec|invariant|judged|none>]`, and the
flow-init and flow-orchestrator skills require a marker on every criterion,
with one question to the operator before the freeze when a kind is unclear.
Flows that `/goal --auto` provisions carry `[verify: judged]`. `flow freeze`
warns about criteria still unclassified (see its entry above); this is the only
place a missing kind is asked about, and the answer gates nothing.

Where it shows up: the distribution block printed by `flow freeze`;
`flow ac kinds <id> [--json]` (exit `1` naming the criterion on a malformed
marker); an `acceptance coverage` line per flow in `keryx governance report`
(a flow with no `acKinds` counts as fully unclassified); and the AC tab of the
TUI `/flows` modal, one row per criterion under the distribution block
(`PgUp`/`PgDn` scroll it).

### `flow check-ac`

Jev checks a flow's change against its FROZEN acceptance criteria. **Always
advisory**: it never changes flow state, never confirms an AC, and its own errors
never fail a caller command.

```
keryx flow check-ac <id> [--diff <ref>|--pr <n>] [--json] [--refresh]
```

The change defaults to the flow worktree's diff against its base branch (or
`origin/main`), against their MERGE BASE — same reasoning `review floor`'s
`--ref` uses. `--diff <ref>` diffs against another ref's merge base instead;
`--pr <n>` reads the pull request's diff via `gh pr diff <n>` (repo inferred
from the checkout's `origin` remote) instead of local git.

Results are cached per flow, keyed on (criteria checksum, diff hash) — a
repeat call against an unchanged diff and unchanged frozen criteria reads the
cache instead of asking Jev again. `--refresh` bypasses that cache even when
both match, forcing a fresh Jev call — the same "the cache exists, ask
anyway" shape as `keryx providers status --refresh` and `keryx learn accept
--refresh`.

For every criterion in `acceptance-criteria.md`:

1. **Deterministic facts first (AC2).** Backticked tokens, file paths and
   `keryx <cmd>` names named IN the criterion's own text are checked against
   the diff and the changed-file list, and any changed TEST file mentioning
   one is noted — computed with no model call, and placed above the diff in
   Jev's `state`.
2. **`not-checkable`, without a model (AC3).** A criterion about a live
   check, CI green, `keryx health run`, docs being published, or a manual/
   human-process step is recognised by an explicit, documented marker list
   and never sent to Jev — always listed, never dropped.
3. **One `noul` question per remaining criterion (AC4).** Batched under the
   vendor's 64k `state`+`questions` budget (packed to half that, with a cap
   on criteria per batch — a real large diff can make a few generic tokens
   match far more hunks than the documented ceiling actually affords), with
   only the diff regions the criterion's own tokens matched — redacted via
   `src/security/service.ts` — or, when nothing matched, the changed-file
   list and that fact. Opt-in per project:
   `{"review":{"jev":{"ac_check":true}}}` in `.metaproject/tasks.config.json`.
   Without the opt-in, or without an OpenRouter credential, the command
   still prints every criterion's deterministic evidence and says plainly
   that Jev was not asked — nothing is silently skipped.

Each checkable criterion is reported `likely-met` or `not-evident` (Jev's
probability against a 0.5 threshold), alongside its probability, facts and
matched evidence paths.

**Cached (AC8).** Results are cached per flow under `.metaproject/data/ac-check/`
(gitignored, mode 0600), keyed by (criteria checksum, diff hash) — an
unchanged diff against unchanged criteria reads the cache rather than asking
Jev again.

**Advisory notices (AC5).** `flow implemented` and `flow complete` print a
one-line summary (counts, and which criteria are not evident) when the
opt-in is on — never blocking, and a check failure is one line, not a
command failure.

**Review attachment (AC6).** `keryx review ingest` for a flow with the
opt-in attaches the latest CACHED result as `ac-check.md` in the review
package, so reviewers see which criteria are in doubt — this never triggers
a fresh Jev call itself. The cache is attached only when its key (criteria
checksum + diff hash) matches THIS round's own diff (the merge-base of
`--ref`/the recorded `--head`, the same shape `check-ac` itself diffs
against); a cache that exists but does not match gets a short STALE note
instead (naming when it WAS checked, and that `--refresh` re-checks it),
never a report that reads as current when it is not.

**Shell (AC7).** `/flows`' modal carries an "AC" tab with per-criterion
markers (met / not evident / not checkable / not run); `c` re-runs the check
for the selected flow, and `/ac` opens the modal straight to that tab.

### Task lanes: delivery `task-prs`

A flow delivers its code tasks in one of two modes. `single-pr` (also what a
package without the field reads as) is one branch and one pull request.
`task-prs` gives each task that changes files its own branch and pull request
into the flow's own branch. The [guide](guides/flow-task-lanes.md) describes what
`flow-orchestrator` does with it; the commands are below.

`flow start` records the checkout's current branch as the flow branch, unless
`flow branch set` named one first. It refuses a detached HEAD,
the flow's recorded base branch and the repository's default branch
(`origin/HEAD`, else `main` and `master`), also when another base is recorded.
`flow branch set` and `flow task lane` refuse those two branches too, and the
message says which of the two it is. `flow base set` refuses the flow branch and
a task's lane branch as the base, and `flow implemented` refuses a pull request
that goes into either.

`flow status` prints `delivery:` for every flow, and `branch:` (or
`branch:  not recorded`) for a `task-prs` one. Under a planned task it adds the
tier (`(override)` after an operator's), the model and the lane's pull request,
then the files:

```console
  delivery: task-prs
  branch:  feat/flow-task-lanes
...
  · T5 Change a (implement)
      tier: standard · model: sonnet (anthropic) · PR: https://github.com/<owner>/<repo>/pull/1766
      files: a.ts
```

`flow status --json` always carries `delivery`.

#### Ready tasks: what can start now

A task is listed when its dependencies are done, it has no open attempt and no
lane, and it shares no file with work in flight (an open lane or an open
attempt). A task with no recorded files starts only alone. Two listed tasks may
share a file; each says so, and only one of them should start. Every kind of
answer also prints `worker limit: N (flow.max_task_workers)`: the value of
`flow.max_task_workers` in `.metaproject/tasks.config.json` when that is a whole
number above zero, else 3. The list is not cut to the limit.

```console
2 task(s) can start now
  → T6 Change b (implement) shares files with T7: start one of them
  → T7 Both (docs) shares files with T6: start one of them
  • worker limit: 3 (flow.max_task_workers)
```

Each task held back gets a line with the cause: `waiting on T5`,
`an attempt has no recorded end`, `its lane is open`,
`may share a file with work in flight: T5`,
`records no files, so it starts alone, not beside T5`, or, for a task with files
behind a first task that records none,
`waits for T5, which records no files and so starts alone`. When nothing can start the
heading is `Nothing can start until work in flight ends`, or
`Blocked: N task(s) remain and none can start` (exit `1`), and a dependency cycle
is named as `Blocked by a dependency cycle: …`. `--json` gives `kind` (`ready`,
`waiting`, `blocked`, `none`, `closed`), `maxWorkers` (the worker limit) for
every kind, and for the first three `ready` (each with `task` and `overlaps`),
`held` (`task`, `reason`, `with`) and `cycle`. `reason` is
`waiting-on-dependencies`, `attempt-open`, `lane-open`, `files-held`,
`runs-alone` (the task records no files) or `waits-for-lone-task` (it has files,
but the first task in line records none).

#### `task plan`: files, tier and model

`--files` lists the files the task may touch, one by one; a directory, a pattern
or a path outside the project is refused. `--ac` replaces the criteria the task
addresses. A done task cannot be planned.

The tier comes from recorded facts only, and no model is called:

- `deep`: a criterion it addresses is `sensitive:` or a failure scenario, or it
  has 8 files or more, or 20 files or more depend on them in the code graph;
- `light`: a `context`, `docs` or `verify` task with at most 3 files, or a task
  other than `review` with one indexed file that nothing depends on;
- `standard`: everything else.

A second or later try raises the tier one step, and `--security` keeps it at
`standard` or above (the flag is remembered by later plans). Dependants are
counted only from a fresh code graph; otherwise the reasons say
`dependants:absent (code graph missing)` (or `stale`, `unverified`,
`unreadable`). `--tier` is the operator's override and needs `--reason`; it
stands until another `--tier`, and `--tier auto --reason "<why>"` drops it.

```console
$ keryx flow task plan 001 T6 --files b.ts --tier light --reason 'small change'
  ✓ T6 planned: tier light
  • files: b.ts
  • reasons: kind:implement; files:1; dependants:absent (code graph missing); criteria:sensitive AC2; security:flag; attempt:1; base:standard; floor:security; floor:sensitive-criterion; computed:deep
  • operator override: small change
  • model: haiku (anthropic)
```

The `model:` line reads `session's model (<why>)` when the worker is to keep the
session's model, and `none (<why>)` when keryx shell's routing would refuse to
start it. The model is resolved as [`skills tier-model`](#skills-tier-model)
describes, and stored on the task. A failed resolution never refuses the plan.

#### The lane and the `task done` gate

Run every `keryx flow` and `keryx review` command in the checkout that is on the
flow branch: a lane worktree holds an old copy of the flow's record.

`task lane` works only in a `task-prs` flow with a recorded flow branch, on a
task that is not done, whatever its outcome. The lane's branch cannot be the flow branch, another
task's lane, the flow's recorded base branch or the repository's default branch
(`origin/HEAD`, else `main` and `master`), also when another base is recorded;
for the last two, the message says which it is. `--pr` is a full
`https://<host>/<owner>/<repo>/pull/<number>` URL of a repository this checkout
has a remote for, and the pull request is read from GitHub: it must go into the
flow branch and come from the lane's branch. Without `--pr` the recorded one
stays while the branch is the same. It prints
`✓ T5 lane: <branch> → <url>` (`→ no pull request yet` without one).
`--clear --reason "<why>"` removes a lane, journals it and prints
`✓ T6 lane: cleared`; a task done as completed keeps its lane.

In a `task-prs` flow `task done` refuses a task with a lane until that pull
request is merged into the flow branch, whatever the disposition, except
`--disposition skipped --reason "<why>"`. It refuses when the lane has no pull
request, when the pull request is open or closed without a merge, and when its
state cannot be read, naming the cause:

```console
✗ flow task done T5: refused: its lane feat/x has no pull request. Record it with `keryx flow task lane 001 T5 --branch feat/x --pr <url>`. A task with a lane closes once its pull request is merged into the flow branch. To drop the work, close it with --disposition skipped --reason "<why>"; to record a failed try, use `keryx flow task attempt 001 T5 --outcome failed`.
```

A `single-pr` flow, and a task without a lane, close as before.

### The default task scaffold

`flow init` writes four tasks into every new package — T1 collect context, T2
implement, T3 test, T4 self-review — each carrying `origin: "scaffold"` so a
generated row is a recorded fact rather than a title match. They are a default
checklist, not a plan: add your own with `flow task add`, and close any scaffold
row your plan supersedes with a stated reason:

```
keryx flow task done <id> T1 --disposition skipped --reason "<why this flow did not need it>"
```

Measured over the 206 packages that existed when this was last reviewed: no flow
has ever *replaced* the scaffold (flows extend it), 91.5% of scaffold rows reach
`done`, and 43% of flows record no task beyond these four — so for nearly half
of all flows this scaffold is the entire task list. Removing it would leave those
flows with an empty task list, and an empty list passes the task gate vacuously
(`0 task(s) terminal`), which is weaker than the four rows it replaced.

**Scaffold rows never expire.** Nothing closes them on a timer, at completion or
anywhere else. `disposition: "skipped"` means somebody judged the work
unnecessary; "nobody looked for N days" is the absence of that judgement, and
recording it as one is the defect the task gate exists to prevent. What the tool
does instead is make the debt visible and cheap to clear: when the task gate
fails, it names the scaffold rows that were never started separately from the
flow's own open work, and prints the command above. The `--reason` stays yours.

### The `review` completion gate

`complete` also runs a `review` gate over the flow's managed review packages
(`.metaproject/flows/<flow>/reviews/`). It passes only when all five of these
hold, and the failure names which one did not. In a `task-prs` flow the comment
condition (4) also applies to every task closed as completed with a recorded lane
pull request: each needs its own comment record, collected at that pull request's
head with `keryx review comments collect` in the checkout on the flow branch (a
record written in a lane worktree is not seen), with nothing unanswered; the
failure names the task and the pull request. Rounds that reviewed a task's lane
do not count towards the five-round cap:

1. **A managed review record exists, and every round in it is readable.** A round
   whose `manifest.json` or `findings.json` is missing cannot be cited — nothing
   durable records what it found — and a round that cannot be read is not a
   round that found nothing: it fails this condition rather than being skipped
   over. Whatever of it *can* be read still counts towards condition 2.
2. **No finding is left without a terminal disposition**, at or above the
   severity floor. "Terminal" is defined positively, per finding: `acted-on`
   needs a commit SHA *and* a verifier `refuted` verdict citing that SHA;
   `dismissed-incorrect` needs a verifier `refuted` verdict with a method and
   evidence; the three "correct, but not now" dismissals need a recorded human
   decision; `answered-disagree` needs a reply (`external_ref.reply_url`, or one
   named in the evidence) — refuting somebody else's comment is not answering
   it. A finding that simply stops appearing in later rounds is **not** cleared —
   the check runs over the latest state of every finding ever raised, so absence
   never reads as a fix.
3. **The latest round ran against the PR head commit.** A clean round against a
   stale SHA proves nothing about what will merge. The round records this as
   `manifest.target.head`, written by `review start|attach|ingest` from
   `git rev-parse HEAD` (or from `--head`); a round that recorded none is
   *unobserved*, which fails.

   On `flow complete --merged <sha>` there is no PR head, and the merged commit
   stands in for it. The test there is **containment, not equality**: the round
   passes when its head is an ancestor of (or the same commit as) the merged
   commit, which is what a merge commit gives you. A **squash or rebase** merge
   rewrites the branch commit, so the reviewed SHA can never appear in the merged
   history and this condition cannot be satisfied by re-running the round — the
   failure says so and names the two things that do work: ingest a round with
   `--head <merged-sha>`, or record the pull request on the flow so the round is
   compared against the PR head instead.
4. **No external PR comment is unanswered, and the collection that says so is
   current.** Answered from the durable record `keryx review comments
   collect|reply` writes
   (`.metaproject/reviews/pr-comments/<owner>__<repo>__<n>.json`), not from a
   reviewer name in `manifest.coverage` — that is written straight from
   `--reviewers` and collects nothing. A flow with a PR and no such record is
   *unobserved*: "nobody commented" and "nobody looked" are different facts.

   A record that exists is not enough. It carries `collected_sha` — the head
   `comments collect --sha` read — and the gate compares it with the PR head the
   same way it compares the round's. A collection made before the comments
   arrived is *unobserved*, as is a record with no `collected_sha` at all
   (written by a keryx older than the field): a count of rounds is not a date,
   and an undated collection cannot be shown to be current.
5. **The verifier ran and its stats are on the record** (`verification_mode` in
   the round's `scope.md`). `off` fails; so does a mode with
   `claims_received: 0` when the round retained a finding at or above the
   severity floor — the mode names an intention, the claim count is what was
   actually read, and `annotate` is the default while `--verifications` is
   optional. A round with no `claims_received:` line is *unobserved*. A round
   that retained nothing blocking passes on zero claims: there was nothing to
   verify.

A condition that could not be *observed* fails the gate just as a violated one
does — the two are reported differently because the fixes differ, but neither
passes. Reaching the review round cap with the gate unsatisfied leaves the flow
`in-progress` and reports the blocker; it never force-completes.

The `pull-request` gate beside it fails with `PR not found`, `PR could not be
read`, `PR checks not green` or `PR checks could not be read`. Each `gh` call of
that read is stopped after 20 seconds, and a stopped checks read fails the gate.
A pull request that could not be read is reported as that, not as missing, and
still blocks.

Like the `tasks` gate, `review` is **opt-in per package** (`gates.review`,
written by `flow init`), so packages created before it existed report `skipped`
rather than being retroactively invalidated.

Optional per-project configuration, in `.metaproject/tasks.config.json`:

```json
{
  "completion": {
    "severity_floor": "minor",
    "require_clean_round": true
  }
}
```

`severity_floor` is `blocker`, `major` or `minor` (default `minor`); `info`
never blocks and is clamped to `minor` with a note. `require_clean_round: false`
turns the gate off, and says so in the gate list rather than disappearing.

### The owner gate

Like `tasks` and `review`, the owner gate is **opt-in per package** (`gates.owner`,
written by `flow init`): every flow created after this landed carries the flag;
flows created before it report the gate `skipped` and are never retroactively
blocked by a concept they predate.

For an opted-in flow, `complete` fails the owner gate — with the reason
`no owner set; run \`keryx flow owner set <id> --owner "<name>" --reason "<why>"\``
— while `flow.owner` is absent, and passes it once one is set (`flow init --owner`
or `flow owner set`).

### The folder-committed gate

The flow folder is committed in the same PR as the code, and the commit at
closing is a rule to follow, not one the gate checks. The gate requires one
thing before closing: `flow complete` fails the `folder-committed` gate when
`.metaproject/flows/<dir>/flow.json` is not in `HEAD`, with the reason
`flow folder <dir> is not committed. Commit it (git add .metaproject/flows/<dir> && git commit) in the PR that carries the code, then run flow complete again`.

Like `tasks`, `review` and `owner`, the gate is **opt-in per package**
(`gates.folderCommitted`, written by `flow init`): flows created from 0.3.53 on
carry the flag; an older package reports the gate `skipped` and is never
retroactively blocked. The gate is also `skipped` outside a git repository and
when git cannot answer. It checks the committed `HEAD`, not the index, so a
staged-but-uncommitted folder still fails. It sits after the owner gate and
before the review gate in the gate list.

A project that keeps `.metaproject/` out of git sets `flow.package_storage` to
`"local"` in `.metaproject/tasks.config.json` (`{ "flow": { "package_storage": "local" } }`).
The packages then live only in the working copy, there is nothing to commit, and
the gate reports `skipped`. Anything but the exact string `local`, including a
missing or unreadable file, reads as `committed`, so a setting that cannot be
read never switches the gate off. When git ignores the flow folder and the
storage is `committed`, the gate fails and its fix names both ways out: set
`local`, or `keryx flow close`. In local mode an older package, created before it,
passes when its `flow.json` is already in `HEAD`, is skipped when git ignores its
folder, and fails otherwise. A package created local stays skipped even if the
setting changes later. Agents never change this setting themselves and
never commit a package to a side branch or force-add it.
`flow init` and `flow renumber` also avoid clashes across branches. Flow ids
come from a clone-local ledger, so a second clone, or a branch you have not
fetched, can hand out a number the first one already used. The ledger now also
reserves every number held by a **known remote branch**: the remote-tracking
refs (`refs/remotes/*`) this clone already has, read with `git ls-tree` and no
network. Up to 500 remote-tracking refs are read (`<remote>/main`,
`<remote>/master` and the `<remote>/HEAD` target first); a ref this clone never
fetched is invisible, and the repair for a clash it causes is `flow renumber`.
Only folders named `NNN-...` (exactly three digits, then a dash) count. `flow renumber --to <id>` refuses an id used on such a branch.
`flow check` reports a clash that already happened (see below): a failure when the default branch holds the number, a warning for any other remote branch. When the repository
has no remotes, no refs, or is not a git repository, all of this reads as "nothing
known" and changes nothing.

### The owner and completion signatures

A flow can name an **owner** — the human accountable for it — and `ac confirm`/
`complete` each record a **signature**: who acted, when, and what exactly was
signed (the AC id and the frozen acceptance-criteria checksum for a confirmation;
that checksum plus, for a completion, **the head commit the pull-request gate
observed** — read from that gate's own `prStatus()` call, not re-fetched for
the signature). `complete()` runs several gates that each read the PR head
independently (the pull-request gate, the base-branch gate, the review gate);
a push landing mid-`complete()` can make them observe different commits, and
the signature names only the one the pull-request gate saw — not a guarantee
that every gate agreed on the same head. Signatures are append-only:
reconfirming a criterion, or completing a flow more than once, adds a new
signature rather than replacing the last one.

**The owner is never inferred.** It is set only by an explicit `--owner "<name>"`
on `flow init` or `flow owner set <id> --owner "<name>" --reason "<why>"` — never
read from git, an environment variable, or anywhere else. A flow nobody named an
owner for reports `owner: not set` in `flow status`, never a guessed name, and
every change is recorded as history rather than as an overwrite (`flow owner set`
requires a reason even the first time, and each call appends the previous value,
the new value, the reason and the time).

**A signature's signer is a claim, not proof.** `--signed-by` names the signer
explicitly. Missing that, `ac confirm`/`complete` fall back to the `KERYX_ACTOR`
environment variable, then to `git config user.email` in the checkout, then to
`unknown`. Every recorded identity carries a `basis` — `stated` (an explicit flag
or environment variable), `derived` (read from something like the local git
configuration — **never promoted to `stated`**), or `unknown` — and a `source`
naming exactly where it came from. None of `--signed-by`, `KERYX_ACTOR`, or a
local git identity is proof a human, rather than an agent running the same
commands, made the assertion; `keryx flow complete` says so in its own output,
and this reference says so here rather than overclaiming. See
[TM-02: Flow Owner and Signed Completion](https://github.com/MrCipherSmith/keryx/blob/main/docs/decisions/keryx-harness/TM-02-flow-owner-and-signed-completion.md)
for the full design, the JSON Schema shape, and why a stronger (structural,
not just claimed) human-presence guarantee was considered and deferred.

Every pre-existing `flow.json` with no `owner` or `signatures` field keeps
loading, validating, passing `flow check`, and completing exactly as before —
these fields are additive and optional, like every Task Manager v2 field, and
reading an old file never rewrites it on disk.

### The outcome author

A flow's `flow.json` can record who wrote its outcome criterion, as `outcomeAuthor`:
`agent` or `human`. It labels a sample and nothing more, so that the product
module's G1a can be read in four cells (`human` or `agent`, by a real criterion or
`not measured — <reason>`) and G1b split by author: agent flows measure compliance
with the instruction to fill the slot, human flows measure acceptance, and
conclusions about acceptance are drawn only from human flows.

**It is never inferred.** `flow init` records `agent` when `--outcome-author` is
absent and `human` only when the flag says `human`, never from a git identity, an
owner or the environment; any other value, and a flag given more than once (in
either spelling), is refused before the flow is created.
`keryx flow outcome author <id> agent|human --reason "<why>"` changes it: the
reason is required, one `journal.md` line names the old value (or `unknown`), the
new value and the reason, and the field and the line are written together;
setting the value the flow already holds writes nothing. A flow created before the
field existed reads `unknown` in `flow status`, `product open` and the TUI, and
reading it never rewrites the file. The flag gates nothing: no completion, freeze,
creation or index result, and no exit code, depends on it. With `--outcome-author
human` the `## Outcome criteria` section of `description.md` is the template's own
text, with no example inserted.

### The origin

A flow's `flow.json` can record where it came from, as `origin`:
`{kind, quote?, source?}`. The idea of a flow almost always comes from a human and
is formalized by the agent, so who typed the outcome criterion says little; the
origin records whose idea it was and keeps the human's own words. There are three
kinds:

- `human-request`: a human gave the idea, the agent discussed it, the human
  confirmed the creation;
- `agent-finding`: the agent found it in a check, review or test, and the human
  confirmed;
- `agent-proposal`: the agent proposed a new idea, and the human confirmed.

**Evidence, not assertion.** `flow init --origin human-request --quote "<verbatim>"
--source "<ref>"` is recorded only with a verbatim quote of the human's first
message with the idea AND a source (channel, message id or time). The quote is
stored byte for byte: no translation, no paraphrase, Cyrillic, quotes and line
breaks intact. `agent-finding` and `agent-proposal` need a source. Without the
evidence, or with a kind that does not exist, the origin stays `unknown`, the
command still succeeds (exit `0`) and prints why. The `## Outcome criteria`
section of the new `description.md` then holds three lines: the request
(`Запрос (дословно)`, or `Источник` for the two agent kinds), the agent's
formalization (`Эффект (формализация агента)`) and how to observe it (`Как
наблюдать (предложение агента)`, marked as the agent's proposal).

`keryx flow origin set <id> <kind> --reason "<why>"` changes it on any flow: the
reason is required, one `journal.md` line names the old origin, the new one and the
reason, and setting what the flow already holds writes nothing. There is no mass
relabelling, and a flow created before the field existed reads `unknown`.

`outcomeAuthor` stays, because G1a is computed on it, but it is secondary: when it
was not set explicitly it is derived from the origin (`agent`: the agent is the one
who types the criterion, whoever had the idea), and an explicit setting is never
overwritten. `flow status`, `product open`, the product index and the TUI flow
inspector show the origin, and the product module reads G1a by origin and by
`real criterion | not measured`, with a flow that has no origin counted as
`unknown`. **The origin gates nothing:** `flow init`, `freeze`, `complete` and the
product commands succeed on a flow with no origin, an `unknown` one or an invalid
kind (which `flow check` reports as a schema problem and every reader reads as
`unknown`). In the shell, `/flow origin <id>` shows it and
`/flow origin <id> <kind> --reason "<why>"` sets it.

### The confirmation token

Inside `keryx shell` the `flow_confirm` tool mints the token after the operator
presses yes on a card, with no terminal. The agent sees the token that tool returns,
which is delegation, not proof of who pressed yes. See TM-04
(`docs/decisions/keryx-harness/TM-04-operator-confirmation-cards.md`).

A flow can require a **confirmation token** before it completes. It opts in when
it is created, with `flow init --require-confirmation`, or with
`completion.require_confirmation: true` in `.metaproject/tasks.config.json`.
`flow init` stamps the answer into the new flow as `gates.confirmation`, so
changing the config later never alters an existing flow. Every other flow, and
every flow created before this existed, reports the `confirmation` gate as
`skipped`.

```
keryx flow confirm <id>                              # in a terminal: review, type the code back, get a token
keryx flow complete <id> --confirm-token <token>     # the confirmation gate passes; the token is spent
```

`flow confirm` refuses to mint unless all of these hold:
- stdin and stdout are both terminals;
- the flow is `implemented` (or `in-progress`, with `--merged`);
- the criteria are frozen and unchanged;
- a random code is typed back on `/dev/tty`, so a pipe on stdin cannot answer.

It stores only the token's sha256, in `confirm-token.json` inside the flow
directory, bound to the flow, the completion, the criteria checksum, and the
**target** you were shown: the PR URL, or `merged` for `--merged`. A token
minted while looking at one PR fails as `token_target_mismatch` if the flow is
later pointed at another PR, or completed with `--merged` instead (and the
reverse). Only
the latest mint is valid. A token lives for ten minutes. `flow complete` checks
it when the attempt starts, so a slow health gate cannot expire it midway. It is
spent only on a passing completion, so a failed attempt can be fixed and retried
with the same token. An expired, spent, other-flow, superseded or
pre-criteria-change token each fails the gate with its own named reason.

The completion signature keeps its `identity` exactly as before and gains a
`confirmation` field: `mechanism: "terminal-token"`, a `tokenRef` (a prefix of
the stored hash, never the token), `mintedAt`, `consumedAt` and `boundTo`.
`flow status`, `flow complete` and `keryx governance report` show it.

What the token does **not** prove, stated rather than implied:

- **What it does prove.** A step that no agent tool can perform ran within the
  TTL, for exactly this criteria checksum. Not that a human ran it, and not who.
- **The command-text floors can be evaded.** keryx's own agent loop, its ACP
  classifier and its supervised-codex path ask a human before running any
  command that contains the words `flow confirm`, in every permission mode. No
  session pattern or remembered grant answers that prompt, and "always" is
  never offered for it. Unattended
  trigger runs refuse it outright. But these checks match text: a variable, a
  script file or `bun -e` spells the same thing without the words.
- **A pseudo-terminal can be faked.** `script -qc '…' /dev/null` gives any
  command a terminal with no person present. So an agent with an unrestricted
  shell can run `flow confirm` and type the code itself.
- **The hash store can be forged.** It is a plain file. An agent that can write
  files can write the hash of a token it chose. The harness and ACP refuse to
  edit it, but a shell redirect is not path-classified.
- **Agents outside keryx supervision are not gated at all.** An editor's own
  shell tool, for example, never passes through keryx's approval prompt.
- **The opt-in lives in `flow.json`.** A shell-capable agent can hand-edit
  `gates.confirmation` away.
- **Handing the token to an agent delegates the completion.** That is the
  intended handoff, and all the record can show is that someone completed the
  interactive step.

The same limits apply to SAC's `keryx workspace confirm-review` token. See
[TM-03: Terminal Confirmation Token](https://github.com/MrCipherSmith/keryx/blob/main/docs/decisions/keryx-harness/TM-03-terminal-confirmation-token.md).

### Completion attempts (gate outcomes)

Every `flow complete` invocation — pass or fail — appends one entry to
`FlowState.completionAttempts`: the outcome (`pass`, `fail`, or `skipped`) and
detail of every gate that attempt evaluated, whether the attempt passed
overall, and the acceptance-criteria checksum in force at the time. Unlike
`gates.owner`/`gates.review`/`gates.tasks`/`gates.folderCommitted`, this is not opt-in — it is written
on every attempt from every flow, starting the moment this field shipped — and
it does not bump `schemaVersion`. A `flow.json` written before this field
existed simply has no `completionAttempts`; `keryx governance report` reads
that absence as `gate outcomes: not recorded`, never as "every gate passed".

The record is written **before** the attempt's final state transition, not
after — specifically so that an acceptance-criteria file edited out-of-band
while a later gate (health, review, security, …) is still running cannot cost
the attempt its record. If that race is caught, the attempt is persisted as
**failed**, with an extra `acceptance-criteria` gate entry naming the tamper,
alongside whatever the earlier gates already decided — not silently dropped
by the exception the stale criteria file still throws a moment later.

**Growth is unbounded, on purpose — the same choice `signatures` already
makes.** Every entry costs one `flow complete` invocation, made by a human or
an agent that decided to attempt completion; nothing amplifies it (a single
gate re-run inside one attempt is not a second entry). A flow that has been
completed and reopened repeatedly might carry a few dozen attempts over its
whole lifetime — nowhere near the volume that would make truncation worth the
honesty cost of a record captioned "the last N attempts" instead of "every
attempt". If a pathological retry loop ever makes this a real concern, the fix
belongs beside `flow.json`'s general size (which every field here already
affects), not as a special case for this one array.

---

## rules

Keep the root agent entrypoints (`AGENTS.md`, `CLAUDE.md`) in sync with the
`.metaproject/` workspace by importing them as high-priority project rules and
writing a managed routing block where `agentEntrypoints.root` puts it —
`CLAUDE.local.md` and `AGENTS.override.md` by default, the team files under
`scope: "shared"` (see
[where the block goes](workspace-and-lifecycle.md#where-the-block-goes-local-and-shared-scope)).
Requires an initialized workspace.

```
keryx rules sync
keryx rules distill
```

| Subcommand | Description |
|---|---|
| `sync` | Import each root entrypoint into `.metaproject/rules/<slug>.md`, write/upgrade the managed routing block in its targets (regenerating `AGENTS.override.md`, moving an uncommitted block out of a team file), and refresh the index. |
| `distill` | Superset of `sync`: additionally split large entrypoints into typed artifacts (project rules, project skills, root-only sections) and rewrite the trimmed root file. |

Only `sync` and `distill` are accepted; the only recognized flag is `--help`/`-h`.
An unknown subcommand prints an error and exits `1`.

### Model choice

`keryx init`, `keryx update`, and `keryx rules sync` all render one more policy
line into the managed `<!-- keryx:index -->` block: **Model choice**, guiding
Claude Code and Codex CLI toward which model tier to run interactive work, a
subagent dispatch, or a scheduled/unattended run on. It is generated from
keryx's own model tiers (`light`/`standard`/`deep`,
`src/gdskills/model-tier.ts`) and this project's routing table
(`routing.config.json`, `keryx routing`):

- **the flagship tier** (deep) for planning and review;
- **one tier down** (standard) for subagents, docs, and unattended work;
- **the smallest tier** (light) only for trivial, mechanical work.

The text always states tiers by word — never a hard-coded model id. A concrete
provider/model id is added for a category only when this project's
`routing.config.json` resolves one for it **and** the operator has approved
that file's current content (`keryx routing trust`); an unset, unapproved, or
absent routing table leaves every category on tier words alone. Codex CLI's
entrypoint (`AGENTS.override.md`, or `AGENTS.md` under shared scope) and Claude
Code's (`CLAUDE.local.md`, or `CLAUDE.md`) carry the same block — nothing is
written outside the project (no `~/.codex/config.toml` edit).

#### How a tier becomes a model

Tiers are anchored on the session model: `standard` is the session model, `deep`
is a larger candidate above it, and `light` is the next size step below it. Size
comes from the size words in the discovered ids, and version is a second axis:
within one family and vendor a newer generation outranks an older one, and an
older-generation model that is also pricier than the session model is never chosen
for `deep`. The resolution source is recorded on every dispatch as
`tier_resolution`:

| Value | Meaning |
|---|---|
| `discovered` | Ranking worked and a model other than the session's was assigned. |
| `session-ranked` | Ranking worked and the tier is the session model itself. |
| `session-fallback` | Ranking was refused or ambiguous; the session model is kept, and `tier_reasons` says why. |

`tier_reasons` ends with a `resolve:<reason>` entry naming the rule that resolved
the tier (for example `resolve:kept-older-generation`).

`keryx review tier` prints `tier_resolution` and pins a model id only when discovery
assigned one other than the session's.

Disable it per project with `.metaproject/tasks.config.json`:

```json
{ "modelGuidance": { "enabled": false } }
```

`keryx rules sync` and `keryx update` each print a `model_choice: …` status
line after regenerating the block, reporting whether it is enabled and how
many of the addressed routing categories resolved to a concrete id.

---

## job

Agent-first job packages: the durable state a `job-orchestrator` run writes as
it moves through its steps, so a job survives a process restart and a reader can
tell what stage it reached without re-running anything. Distinct from `flow` —
a flow is the managed work lifecycle with frozen acceptance criteria and
completion gates; a job is the orchestrator's own step/document record.

```
keryx job init --name <slug> [--intent implement|analyze|review|custom] [--project <path>]
keryx job list [--json]
keryx job status <name> [--json]
keryx job step <name> <step-id> --status pending|in-progress|completed|skipped|failed [--reason "<text>"]
keryx job document <name> --type analysis|implementation-report|review|verification-report --file <path>
keryx job complete <name>
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `init` | `--name <slug>`, `--intent implement\|analyze\|review\|custom`, `--project <path>` | Scaffold a job package. `--project` targets a root other than the cwd. |
| `list` | `--json` | List job packages in the project. |
| `status` | `<name>`, `--json` | Print one job's state: its steps, their statuses, and the documents attached. |
| `step` | `<name> <step-id>`, `--status pending\|in-progress\|completed\|skipped\|failed`, `--reason "<text>"` | Move one step. `--reason` records why for the non-completed dispositions, so a skipped or failed step carries its own explanation rather than leaving a reader to infer one. |
| `document` | `<name>`, `--type analysis\|implementation-report\|review\|verification-report`, `--file <path>` | Attach a typed document to the job. |
| `complete` | `<name>` | Close the job package. |

---

## sandbox

Report OS sandbox launcher availability and the per-capability containment
matrix. **A report, not a gate** — it never runs a contained command and always
exits `0`. The containment it describes is enforced by
[`harness exec`](#harness), which is where a missing launcher actually refuses.

```
keryx sandbox status [--json]
```

For the current platform it states whether the launcher (bubblewrap on Linux,
Seatbelt on macOS) is installed, and then, for each capability — filesystem
containment, network-off, domain allowlist, credential masking — whether it is
available, blocked only on the missing launcher, or **not implemented on this
platform at all**. Those last two are different findings and are deliberately
never worded the same way: "install bubblewrap and this works" and "this does
not exist on Linux" lead to different actions, and collapsing them into one
message is how an operator ends up installing something that was never going to
help. `keryx init` prints the same matrix once, up front.

---

## herdr

Opt-in registration of Keryx with the Herdr desktop app and herdr-core. It
writes user-global files, never anything inside a project, and `keryx update`
never runs it.

```
keryx herdr install [--dry-run] [--force] [--json]
keryx herdr remove [--dry-run] [--json]
keryx herdr status [--json]
```

Three targets, under `XDG_CONFIG_HOME` (default `~/.config`):

| Target | File | Content |
|---|---|---|
| `programs` | `herdr-app/programs.json` | `programs.keryx` merged in; every other key preserved |
| `icon` | `herdr-app/keryx/keryx.svg` | the Keryx glyph the entry points at |
| `template` | `herdr-core/templates/keryx.md` | agent template running `keryx shell` |

- `install` creates what is missing. A second run changes nothing and says so.
  A target whose `herdr-app` or `herdr-core` directory does not exist is
  `skipped` with a reason and nothing is created.
- An invalid `programs.json` makes `install` exit non-zero, name the file and
  leave it byte-identical. The first change to an existing `programs.json`
  leaves `programs.json.keryx-backup` beside it.
- A `programs.keryx` entry, `keryx.svg` or `keryx.md` that differs from Keryx's
  own is reported as `kept`; `--force` overwrites it.
- `remove` deletes only the entry and files that still equal Keryx's own, keeps
  everything else, and never deletes `programs.json` itself.
- `status` reports each target as `installed`, `absent`, `modified` or
  `skipped`, and writes nothing.
- `--dry-run` prints the plan and writes nothing. `--json` prints
  `{ command, dryRun, targets: [{ target, path, action, reason? }] }`. Any error
  exits non-zero. On Windows every target is `skipped`: herdr-core keeps its
  config under `%APPDATA%`.

What the shell does inside an herdr-core terminal (status over OSC 7501, `<hc from>`
messages, the delegation section of the agent's instructions) is in
[Run Keryx in the Herdr app](guides/herdr.md).

---

## standard

Validate the workspace against the built-in Metaproject Standard
v0.1 and report its declared capabilities. The checks and schemas are bundled
into the CLI (`src/standard/`), so no network or `docs/` access is needed at
runtime.

```
keryx standard validate
keryx standard doctor
keryx standard capabilities
keryx standard emit llms [--stdout]
```

| Subcommand | Description |
|---|---|
| `validate` | Check required files/dirs, the `metaproject.json` schema (`metaproject.schema.json` + per-module `module.schema.json`), declared `paths.*`, enabled-module manifests, and that root `AGENTS.md`/`CLAUDE.md` link `.metaproject/index.md`. Prints a `PASS`/`FAIL` report and exits `1` on failure. |
| `doctor` | Same findings as `validate`, rendered as actionable diagnostics with a concrete fix hint per issue. Exits `1` when unresolved issues remain. |
| `capabilities` | Print the standard version, declared and satisfied profiles, and each enabled module with its commands/capabilities, sourced from `metaproject.json`. Exits `0`. |
| `emit llms` | Generate a deterministic `llms.txt` from the manifest + artifact index. Writes the file by default (validating the result), or streams it to stdout with `--stdout`. Exits `1` if the generated file is not valid `llms.txt`. |

`validate` and `doctor` also emit profile warnings when the manifest's declared
`profiles` array drifts from the profiles the workspace actually satisfies
(`minimal`, `agent`, `ci`, `full`). `keryx init` and `keryx update`
keep `standardVersion`, `profiles`, and `updatedAt` current in the manifest, so a
freshly generated workspace validates cleanly.

The only recognized flag is `--help`/`-h`. An unknown subcommand prints an error
and exits `1`.

---

## agents

Four unrelated surfaces share this noun: `bootstrap` manages global instruction
files for coding agents, `external` inspects the vendor CLIs keryx can host as
child agents, `monitor` reads a recorded subagent-fleet event log, and
`list`/`show`/`export`/`verify` work the agent-definition catalog
described below under "agents catalog".

(It said "two" until 2026-09-05, while the router dispatched three, then
"three" while it dispatched four — each time the sentence counting the
surfaces was itself the thing that had drifted, which is why the coverage
test at `src/cli-reference-coverage.test.ts` now derives this from the router
instead of trusting the prose.)

`bootstrap` is not project initialization: it only writes a small managed block
into the selected global `AGENTS.md` / `CLAUDE.md` file. The block tells agents to
look for `.metaproject/index.md` in the current directory or ancestors and route
through Metaproject when present. It also contains an explicit guard: when no
metaproject is installed, ignore the block and continue normally.

```
keryx agents bootstrap status --runtime <claude|opencode|zcode|codex|antigravity|all>
keryx agents bootstrap install --runtime <claude|opencode|zcode|codex|antigravity|all> [--dry-run]
keryx agents bootstrap uninstall --runtime <claude|opencode|zcode|codex|antigravity|all> [--dry-run]
keryx agents bootstrap print
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `bootstrap status` | `--runtime <id\|all>` | Show whether each runtime's global instruction file has the current managed Metaproject bootstrap block and print the install command when missing/outdated. |
| `bootstrap install` | `--runtime <id\|all>`, `--dry-run` | Merge-safe install/update. Inserts the managed block near the top of the global instruction file, after frontmatter and the H1 when present, preserving user content. |
| `bootstrap uninstall` | `--runtime <id\|all>`, `--dry-run` | Remove only the managed Metaproject bootstrap block, preserving all user-authored content. |
| `bootstrap print` | — | Print the managed block for manual installation. |
| `monitor <events-file>` | `--json` | Offline fleet report over a recorded subagent event log: what each child was dispatched to do, what it spent, and how it ended. Reads the file and starts nothing. |

Runtime ids: `claude` (`~/.claude/CLAUDE.md`), `opencode`
(`~/.config/opencode/AGENTS.md`), `zcode` (`~/.zcode/AGENTS.md`), `codex`
(`~/.codex/AGENTS.md`), `antigravity`
(`~/.config/antigravity/AGENTS.md`; alias `antigravuty`), or `all`.

### agents external

Inspect the registry of vendor coding CLIs keryx can host as child agents, or
drive one ACP agent. `list` and `probe` are read-only and neither spends
subscription quota: the only process either starts is the registry entry's own
`--version`. `run` starts a real agent and spends the operator's quota.

```
keryx agents external enable [--json]
keryx agents external disable [--json]
keryx agents external list [--json] [--no-probe]
keryx agents external probe <id> [--json]
keryx agents external run <id> --task "<text>" [--unattended] [--write] [--timeout <ms>] [--json | --summary]
keryx agents external review <run-id>
keryx agents external apply <run-id> [--allow-flagged]
keryx agents external discard <run-id>
```

Inside `keryx shell` the agent lands a stored write run with the `external_apply` tool: the card shows the run, the branch and the patch hash, and the operator answers it. Outside the shell, `apply` needs a terminal as before.

Wherever an agent `<id>` is taken (and in `/delegate`, and in a `spawn_subagent` `runtime.agent`), the short names `claude`, `codex` and `agy` (also `antigravity`, any case) work for `claude-cli`, `codex-cli` and `antigravity-cli`. A short name never weakens a per-agent setting: `externalAgents.agents["claude-cli"].enabled = false` refuses `claude` too.

| Subcommand | Flags / args | Description |
|---|---|---|
| `enable` | `--json` | Turn the external agent runtime on in one step: `externalAgents.enabled` in your user config, and, when this project has a `.metaproject/metaproject.json`, `enabled: true` on its `gdskills.external-agents` entry. Changes no other key and no other file; a manifest that is not valid JSON is refused and nothing is written. Idempotent; prints what changed or that nothing did. In the shell: `/external-agents on`. Model-initiated `spawn_subagent` calls still ask for approval (`externalAgents.spawnDecision`). |
| `disable` | `--json` | Reverse exactly what `enable` wrote. In the shell: `/external-agents off`. |
| `list` | `--json`, `--no-probe` | Print every registered agent with its detected availability, transport (`line-stream` or `acp`), sandbox modes, and streaming/resume/cost facts, plus the capability gate's verdict. `--no-probe` skips detection entirely and reports every entry as `not probed`. |
| `probe` | `<id>`, `--json` | The same report for one agent id (`codex-cli`, `claude-cli`, `antigravity-cli`, `gemini-acp`). An unknown id lists the known ones and exits `1`. |
| `run` | `<id>`, `--task`, `--unattended`, `--write`, `--timeout`, `--json`, `--summary` | Drive one registry agent, either transport, in a disposable git worktree: a **line-stream** (codec) agent (`codex-cli`, `claude-cli`, `antigravity-cli`) through its own argv/parse/classify codec, or an **ACP** agent (today `gemini-acp`, which starts `gemini --experimental-acp`) with keryx as its ACP **client**. Guarded by the same `externalAgents` capability (hard-disabled in CI and under a remote transport) and per-agent config as every external run, plus — for an agent the `/external` block-list or the one-time-consent set names (today `antigravity-cli`) — the block-list check and, TTY only, a one-time consent prompt (`consent-required` without a TTY and no recorded consent). Without a TTY, or with `--unattended`, every ACP permission that would need a human is refused; a line-stream agent has no permission bridge to refuse into. `--write` advertises `fs.writeTextFile` for an ACP agent, or requests `worktree-write` sandbox for a line-stream one — supported for `claude-cli` (tools `Read Grep Glob Edit Write`, no shell) and `codex-cli` (its OS sandbox: writes confined to the worktree, network closed as far as measured, read-only `.git`, but a shell that can read any file you can read; needs `codex` 0.159.2 or newer but older than 0.160.0), with the diff stored for `review`/`apply`/`discard` below, see [Let an external agent write](guides/external-agent-write.md); `antigravity-cli` refuses it with `not-implemented` (its edit tool writes outside the worktree). For an ACP run, prints the permission mode, whether keryx's MCP server was offered, the permission and fs counts, the patch path and the session id; for a line-stream run, prints the conversation/resume id, cost (if reported) and the count of unrecognised transcript lines. `--summary` prints a short plain-text result instead (status, the agent's answer capped at 4,000 characters, changed files, and the path of the full JSON saved under `<data dir>/external-runs/`); use it whenever an agent or script reads the output. Exits `1` unless the run is `Completed`. See the [ACP client guide](guides/acp-client.md) and [the harness page](./harness.md#external-children-a-vendor-cli-as-a-child-agent). |
| `review` | `<run-id>` | Show one stored claude write run: run id, agent, base commit, run status and patch hash, then the **flagged paths first** (repo plumbing, CI, hooks, agent config), the file list with status (binary files marked), and the redacted patch. Changes nothing. Exits `1` when the run is not found; a run refused at capture (a symlink pointing outside the worktree) is described and can only be discarded. |
| `apply` | `<run-id>`, `--allow-flagged` | Land a stored write run as the new local branch `external/<run-id>`: one commit cut from the recorded base commit in a second throwaway worktree, with your own git identity and no trailers. Needs a terminal on stdin **and** stdout, prints the review, then asks you to type the first 12 characters of the patch hash; anything else cancels. There is no flag or environment variable that answers for you. Refused, landing nothing, when the patch changed since capture, was altered by redaction, carries a binary file, touches flagged paths without `--allow-flagged`, or the branch already exists. Your current branch, index and working tree are never touched. A run is decided once. |
| `discard` | `<run-id>` | Record a discard decision for a stored write run and delete its patch. A landed or already discarded run cannot be discarded. |

Availability has **three** states, and the third is not a placeholder:

| Marker | State | What the line says |
|---|---|---|
| `●` | available | installed, the detected version, how it compares to the recorded range, and *"login not verified — keryx cannot know"* |
| `○` | binary missing | not installed; the binary it looked for is not on `PATH` |
| `?` | not probed | not probed, plus the `probe` command that would answer |

There is no tick and no "ready". keryx never reads a vendor credential store — not
even to check whether a login exists — so a found binary proves a binary and
nothing more. A version outside the range this build's fixtures were recorded
against is a warning, never a refusal.

```text
# agents external

capability: unavailable — the external agent runtime is disabled; set
`externalAgents.enabled` to true in the keryx user config to opt in

  ● codex-cli  Codex
      installed, 0.147.0 (within the recorded range); login not verified — keryx cannot know
      sandbox: read-only, worktree-write  streaming: false  resumable: true  reports cost: false
```

The `capability:` line is the gate's own verdict and always names its reason when
unavailable. The runtime is **off by default**: it needs
`externalAgents.enabled: true` in the user config
(`~/.local/share/keryx/auth.json`), plus `keryx init --external-agents` when the
cwd is a `.metaproject/` workspace. It is hard disabled regardless of
configuration on a remote transport or under CI.
`sandbox` lists what each CLI itself supports; only
`read-only` is implemented in this release. See
[the harness page](./harness.md#external-children-a-vendor-cli-as-a-child-agent)
for the runtime this registry feeds.

Exit code is `0` for a successful report — including one where the capability is
disabled or a binary is missing, both of which are answers rather than failures.

### agents catalog

Flow 310 (W2): `list`/`show`/`export`/`verify` are a fourth surface under this
noun — the agent-definition catalog (`.metaproject/agents/*.md`, plus keryx's
own bundled definitions), compiled into either `spawn_subagent` dispatch
inputs (`keryx-shell`) or a host's own native/adapter subagent file
(`claude`/`codex`/`kiro`/`opencode`). See the
[agent catalog guide](guides/agent-catalog.md) for the definition schema,
export-support levels, the content-hash sentinel `export` writes, and what
`verify`'s named problem reasons mean.

```
keryx agents list [--stack <id>] [--json]
keryx agents show <name>
keryx agents export --runtime <claude|codex|kiro|opencode|keryx-shell> <name> [--force] [--dry-run] [--json]
keryx agents verify [<name>] [--json]
keryx agents generate --stack <id> [--check] [--json]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `list` | `--stack <id>`, `--json` | List every catalog definition (bundled and project-local), optionally filtered to one stack pack. Read-only. |
| `show` | `<name>` | Print one definition's fields and its resolved export-support level for every runtime. Read-only. |
| `export` | `--runtime <id>`, `<name>`, `--force`, `--dry-run`, `--json` | Compile one definition for one runtime and write its managed file (or, for `keryx-shell`, print the compiled dispatch input — nothing is written for that runtime). A file with no keryx-managed sentinel for this agent at all is never overwritten, even with `--force`. A managed file whose content-sha256 no longer matches its own recorded hash (hand-edited since export) is refused unless `--force` is passed. A managed, unedited file from an older source version is updated with no flag needed. |
| `verify` | `[<name>]`, `--json` | Validate every definition (or just `<name>`) against the schema, tool/skill vocabularies, `policy_profile`, origin/sourceRef rules, and the baseline-in-body guard, and resolve its export support for every runtime. Also reports `stack-pack-not-gate-cleared` for a generated pair whose source stack pack is no longer gate-cleared, and `generated-drift` when a bundled generated file no longer matches a fresh run of the generator. |
| `generate` | `--stack <id>`, `--check`, `--json` | Write the `<stack>-code-auditor` (read-only review) and `<stack>-build-fixer` (build/lint/type/test-failure resolution, worktree-isolated) pair for one stack pack, derived from that pack's `pack.json`. Refuses a pack that is not gate-cleared (`stability: stable` and a passing stable-pack gate check). `--check` reports drift without writing, exiting non-zero if either generated file differs from what is on disk. |

To export the whole catalog for one harness at once, use
`keryx integrations install --runtime <id> --surface agents` (opt-in — the
default install does not write agent files).

---

## orient

Emit or install a compact turn-start orientation block. When the launch cwd has
`.metaproject/index.md`, the block contains a bounded excerpt of that exact
project-root file, then the current graph map, wiki index, and freshness
information. It does not search ancestors. The excerpt instructs the model to
read the full index; it is precedence guidance, not an enforced runtime gate.
Orientation is separate from the gdctx routing guard: orientation supplies
context, while the routing guard controls which shell/search commands an agent
may run directly.

```text
keryx orient [<runtime>]
keryx orient install-hook [--runtime <id|all>] [--dry-run]
keryx orient uninstall-hook [--runtime <id|all>] [--dry-run]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| default emit | optional runtime id | Build the bounded project-root Metaproject + graph + wiki orientation and format it for the selected runtime (`claude` by default). |
| `install-hook` | `--runtime <id\|all>`, `--dry-run` | Merge-safely install the runtime's turn-start/prompt hook. Supported hook runtimes are `claude`, `codex`, and `cursor`. `--dry-run` reports the file it would write and changes nothing. |
| `uninstall-hook` | `--runtime <id\|all>`, `--dry-run` | Remove only the managed orientation integration. `--dry-run` reports what it would strip and changes nothing. |

Windsurf and Zed do not expose a compatible context-injection hook; use their
rules or memories instead. Unknown runtimes exit `1` without modifying config.

---

## issues

Browse GitHub issues across repositories using an account connected in Settings → Integrations.
Use `viewer` with an empty request object to verify the account identity. List, detail and comments read as the explicitly selected account. The current directory does not restrict the personal queue.

```bash
keryx issues list --login LOGIN --request '{"source":"assigned","state":"open"}' --json
keryx issues list --login LOGIN --request '{"source":"repository","state":"open"}' --json
```

Use `assigned`, `created`, `mentioned` or `subscribed` for the source. The `repository` source lists the issues of the project's GitHub repository instead, resolved from the current directory's GitHub.com fetch remotes with the origin repository first. Pull requests are left out. If a page holds only pull requests, Keryx reads up to three pages in one request. The request fails with a `configuration:` error when the directory has no GitHub.com remote or GitHub has Issues turned off for the repository. Pass an opaque `nextCursor` as `cursor` on the next call with the same account and filters. Use the returned issue `ref` in a `detail` or `comments` request. `project` reads a selected GitHub Project by owner and number or node ID. `move` explicitly updates the selected item’s Status after checking its current value and rereads it. Project reads and writes require matching Projects permissions.

Use `origin` to resolve an existing Flow or session’s issue as the selected viewer. Use `workspace` to inspect an issue’s local checkout, session and Flow. `open-session` and `prepare-flow` resume or create the linked work in the matching checkout. `prepare-flow` never uses a closed Flow: when every Flow of the issue is closed it creates a new one, in the same discussion. While a turn of that discussion is still running, it refuses with `session_leased`; wait for the turn or stop it, then try again. A failed access check means the selected account or its permissions need attention. Reconnect the account and refresh. If the Desktop reports an incompatible CLI, choose the bundled Keryx CLI in Settings.

## review

The Desktop Review board reads the current project’s GitHub pull requests with
`keryx review board --json`. Select a connected remote using `--repo owner/name`,
filter history with `--state open|closed|merged|all`, or read one pull request’s
discussion and checks with `--number N`. A partial list includes warnings.
`keryx review board --json --repositories` lists the configured GitHub.com fetch
remotes without contacting GitHub, with the origin repository first.

`keryx review reviews --json [--repo owner/name] [--include-closed]` lists the selected account's local
Reviews of a connected repository: one per pull request, newest activity first. Each
Review carries its pull request card (`null` when it could not be read), its state
(`queued`, `running`, `needs_answer`, `stopped`, `ready`, `published` or `closed`), its
freshness, the range its newest finished reviewed attempt covered (`reviewed`, or
`null`), its rounds newest first with their attempts, the findings of the latest
reviewed round, the publication outcome, the source, the linked Flow and the total
tokens. Freshness has three kinds: `current`; `behind`, with the number of new commits
(`commits`, `null` when the count is unknown) and whether the branch was rewritten
(`rewritten`); and `unknown`, when the pull request's head cannot be read (its card was
not loaded, or GitHub did not return the pull request). Reports and reviewer sessions
are not included. Deleted attempts, and requests superseded before they started, are
left out. Archived attempts stay in the rounds with `archived: true` and do not decide
the state, findings or publication; a Review whose attempts are all archived is listed
with `archived: true`. An interrupted attempt awaiting recovery reads as `failed`.
Pull request cards are not read for Reviews closed locally (their `card` is `null`)
unless `--include-closed` is given; Desktop passes it while **Show closed** is on. Commit counts are read for
the first 25 Reviews behind their pull request in list order, within 60 seconds in all;
the rest, any comparison GitHub refuses and any not answered in time show an unknown
count and a warning. Without a local review store the list is empty and no store is
created. An existing store is opened for writing, so a store that predates Reviews is
migrated (attempts placed into Reviews and rounds) by the first list read.

`keryx review session-context [--limit <tokens>] [--target <pull request URL or ref> | --flow <id>] [--json]`
measures the context of the Claude Code session that runs it, before a review round or the
next step of a flow starts there. It reads the end of that session's transcript (`CLAUDE_CODE_SESSION_ID`, under
`CLAUDE_CONFIG_DIR` or `~/.claude`): input, cache read and cache write tokens of the last
model turn. It writes nothing and prints nothing from the transcript but that number.
The verdict is `small` (at or under `--limit`, 250000 by default, 400000 with `--flow`), `large` (over it) or
`unknown`, with a `reason`: `no-session-id` (not a Claude Code session),
`invalid-session-id`, `no-transcript`, `no-usage` or `unreadable`. For `large` with
`--target` it also prints a prompt for a new session, made of the target and the checkout
path; with `--flow` the prompt resumes that flow with `flow-orchestrator` instead. With neither, it says to name one:
keryx does not know what the session is working on, so it writes no prompt. `--json` prints `{ schemaVersion: 1, verdict, tokens, limit, reason, handoff }`,
with `null` where a field does not apply. All three verdicts exit 0; refused arguments
exit 1, without repeating the argument. The `review-orchestrator` skill runs it once a round is
needed (Preflight 2a), and `flow-orchestrator` before each task and each review round.

A round is one answer to the author: until it is published or skipped, a new head is a
new **pass** of the same round (`catch-up`); after that, a new head or a new review request
opens the next round (`advance`). A move of the base alone is not a new revision.

`keryx review catch-up --repo owner/name --number N [--json] [--session] [--id UUID] [--repository-id ID --viewer LOGIN] [--base SHA --head SHA]`
catches the latest unpublished round up to the pull request's current head. The round
number, Review and finding ids stay. The pass is a delta from the previous pass's head, or
a full review with the round's findings in context when history was rewritten
(`fallback-first`). It takes the round's launch settings (the attempt's, else
`review.json`'s settings key), never automatic publication. `--id` names the pass or round
you read; `--base`/`--head` (given together) refuse the request when the pull request has
moved again; `--repository-id` and `--viewer` refuse it when the account or repository
changed. Without `--session` the pass runs through the Desktop dispatch path. With
`--session` nothing starts: the pass is a turn in the round's own session, and the output
names that session and the commands the turn runs.

With `--json`, success is `{ version: 1, ok: true, action, round, pass, prRound?, from, to, ... }`,
where `from` and `to` are `{ baseSha, headSha }`. `action: "started"` adds `options?` and
`snapshot`; `action: "session-turn"` adds `sessionId`, `commands: { state, plan }` and
`prompt`. A refusal prints `{ version: 1, ok: false, code, message, hint? }` and exits 1:

| Code | Meaning |
|---|---|
| `round-published` | The round was published or skipped: a new round is `keryx review advance`. |
| `head-current` | The last pass already reviews the head (a base-only move is not a new revision). |
| `pass-exists` | `--id` names a pass or round that is no longer the last one. |
| `pr-closed` | The pull request is closed or merged. |
| `no-review` | The pull request has no review. |
| `no-session` | `--session` on a round no agent session owns. |

`keryx review advance --json --repo owner/name --number N [--id UUID] [--repository-id ID --viewer LOGIN] [--base SHA --head SHA] [--requested-at ISO]`
opens the next round of the pull request's Review, only when the latest round is published
or skipped **and** the author has answered since with a new head or a new review request for
this account. A discussion comment is not an answer, and the published verdict does not
change the condition. The new round is a delta from the published head, with the round's
recorded settings except automatic publication. `--requested-at` is the time of a review
request made after the publication or skip, as a full UTC ISO timestamp such as
`2026-01-01T12:00:00.000Z`; a new head needs none. `--id` names the attempt to update from
(the Review's latest round by default); `--base`/`--head` and `--repository-id`/`--viewer`
work as in `catch-up`. A refusal prints the same `ok: false` JSON and exits 1:
`round-unpublished` (use `catch-up`, or publish first), `awaiting-author`, `pr-closed`,
`pass-exists` (a later round already exists) or `no-review`. The review-orchestrator
skill's "Head moved" procedure calls both commands. Desktop's **New round** applies the
same checks (`src/review/review-advance.ts`) and sends the round to the pull request's
session as a turn.

`keryx review desk-publish` treats a base-only move as current. When the head moved, the
preview offers the catch-up pass first and publishing as is (a Comment) second.

A pull request review package a session finishes with `keryx review complete` or publishes
with `keryx review publish` is registered as an attempt with source `session` of that
pull request's Review, so `keryx review reviews` lists it and `desk-publish` can publish it.
Both publish paths share the receipt and the hidden duplicate marker, so a review posted
by one is refused by the other.

`keryx review accounts list --json` lists local GitHub CLI accounts and their status.
`keryx review accounts project --json` shows the current project's selection.
Use `keryx review accounts bind --login LOGIN --json` to verify and select an account
for the project and its linked worktrees. Add `--repo owner/name` to check a connected
remote other than the default. The board, private review fetch and local watcher
use the selected account. So do `keryx review`, `flow`, `shell`, `ci` and `conform` commands run in the project
(unless `GH_TOKEN` or `GITHUB_TOKEN` is already exported) and, in Desktop, the terminals and agents opened in it,
whichever account `gh` has active globally. `keryx review accounts env --json` prints the selected account's
`GH_TOKEN` for that. The credentials stay in GitHub CLI.
Use `keryx review accounts bind --skip --json` to continue without a connection.
Changing or removing a connection pauses the project's watchers. Enable the
watcher manually after choosing an account.

`keryx review desk-run start --json --repo owner/name --repository-id ID --viewer LOGIN --number N --base SHA --head SHA`
requests review of a card’s displayed revision. With the same repository, viewer and PR flags, use
`status` to read progress and history, or `cancel --id UUID` to stop a specific attempt.
Manual reviews start without a token limit. For scheduled reviews, omit `budgetTokens` or set it to `null` for unlimited tokens. A positive integer sets the per-run cap, including values above 250,000. Saved rules retain their explicit limits. The time limit is configured independently.

Load a deferred report with `status --id UUID`. A retry creates a fresh attempt after an interrupted review. Keryx stores results locally. A later review can send excerpts from earlier reports and linked Flow evidence to the configured model provider as context.

`keryx review desk-publish --json --repo owner/name --repository-id ID --viewer LOGIN --number N --request <JSON>`
prepares the publication form for a local review attempt. Use `kind: preview` with
the attempt UUID to read the draft, or `kind: save` with settings to keep the draft
locally. Use `--request-file <path>` for a request supplied in a local JSON file.
Submitting requires the settings and digest of the exact preview. Direct
submission from the CLI also requires explicit confirmation in an interactive
terminal. Keryx checks the pull request revision and the effective GitHub
account before submitting.

Agents can read the same project context that a manual or scheduled reviewer receives in its private checkout.

```sh
keryx review pr-context --pr https://github.com/owner/name/pull/42 --json
keryx review pr-context --flow 042 --search "migration" --json
```

The command checks GitHub access to the connected repository. It resolves explicit PR links in the primary checkout and current worktree. The result includes matching Flows, excerpts of plans, tasks, acceptance evidence and journal, and recent reviews with their requested and reviewed revisions, findings counts and reports. A PR without a linked Flow still has its own revision and review history. Search returns matching excerpts within these artifacts. The private review checkout receives the same data as a read-only evidence snapshot at `.keryx-review-context.json`.

On macOS, use the following commands from the project to manage its local PR watcher.
Take the repository ID and viewer from the board response. The interval ranges from
1 to 1440 minutes and defaults to 5. The user launch agent polls even after Desktop exits.

```bash
keryx review watch enable --repo owner/name --repository-id ID --viewer LOGIN --interval-minutes 5 --json
keryx review watch status --repo owner/name --repository-id ID --viewer LOGIN --json
keryx review watch pause --repo owner/name --repository-id ID --viewer LOGIN --json
keryx review watch resume --repo owner/name --repository-id ID --viewer LOGIN --json
```

Inspect the same rule configuration and activity as Desktop with
`keryx review rules --repo owner/name --repository-id ID --viewer LOGIN --json`.
Pass `--request '{"kind":"status","number":42}'` to include that PR’s saved mode and
recent activity. A card override can also be set with
`--request '{"kind":"mode","number":42,"choice":{"mode":"manual"}}'`.
`--request '{"kind":"follow","number":42,"follow":true}'` follows that PR's review
(`"follow":false` stops): the watcher then keeps your existing Keryx review of the PR
current with passes and new rounds that do not publish
([Keep your review of a PR current](./desktop-app.md#keep-your-review-of-a-pr-current)).
A follow (from the card, or a Review whose stored `on_head_move` is `follow`) queues a
pass for an unpublished round whose head moved, after any running pass finishes, and a new
round for a published or skipped one once the author pushes or requests a review again.
`ask` and `ignore` queue nothing, and a base-only move queues nothing.
Rule settings are local to the project, repository and verified GitHub account.

Create and manage durable review packages. Managed reviews preserve target
identity, reviewer coverage, findings, decisions, learning candidates, and an
optional flow relationship instead of leaving review state only in chat output.

`--automatic` on `start`, `attach` and `ingest` marks the package as an
**automatic review** run (`manifest.automatic: true`; `review status` prints
`run mode: automatic review`). The mark is a run mode, not a permission mode and
not a way around the gate: `review complete` and every one of its refusals work
exactly as without it. Inside `keryx shell` it is what lets a turn run the
review's own commands without a prompt — see
[Automatic review](guides/permission-modes.md#automatic-review).

```text
keryx review agents serve --project <dir> [--runs-root <dir>] --provider <id> --model <id>
                      --config-dir <dir> --cost-mode cost-unknown --permission-mode trust
keryx review agents start --run-dir <dir> --run-id <id> --revision <git-revision> --config <json>
keryx review agents plan --run-dir <dir> --payload <json>
keryx review agents capabilities --run-dir <dir> [--adapter <id>]
keryx review agents status --run-dir <dir> [--dispatch <id>]
keryx review agents spawn --run-dir <dir> --payload <json>
keryx review agents wait --run-dir <dir> --dispatch <id>
keryx review agents cancel --run-dir <dir> [--dispatch <id>] --reason <text>
keryx review agents result --run-dir <dir> --dispatch <id>
keryx review attach --flow <id> --target <kind> --target-ref <ref> [--head <sha>]
                    [--reviewers a,b] [--report <path>] [--automatic]
keryx review start --target <kind> --target-ref <ref> [--head <sha>] [--reviewers a,b] [--report <path>] [--style] [--with-role <role>]
                   [--memory-query "<query>"] [--automatic] [--max-rounds <n>]
keryx review ingest --report <path> [--flow <id>] --target-ref <ref> [--head <sha>] [--automatic]
                    [--verifications <file|->] [--verification-mode off|annotate|filter]
                    [--premises <file|->]...
                    [--scope <scope.json>] [--blast-radius <blast-radius.json>]
                    [--refuted <file|->]
                    [--max-findings <n>] [--spent <usd>] [--spend-ceiling <usd>]
                    [--parallel <n>] [--outstanding <n>]
keryx review run --autonomous --target pr --ref <pull request URL>
                 [--budget-minutes N] [--budget-tokens N] [--stall-minutes N] [--out <dir>] [--no-notify] [--json]
keryx review budget [--spent <usd>] [--ceiling <usd>]
                    [--reviewers a,b] [--parallel <n>] [--outstanding <n>] [--full]
keryx review tier [--scope <scope>] [--fix-attempt <n>] [--forced-strategy-change]
                  [--findings <n>] [--diff-lines <n>]
                  [--verifier execution|site-check|reasoning] [--security] [--premise]
                  [--session-provider <id>] [--session-model <id>]
                  [--catalog <file|->] [--json]
keryx review comments collect --repo <owner/repo> --pr <n> --sha <head-sha>
                              [--self <login>] [--round <n>]
                              [--out <findings.json>] [--json] [--fixtures <dir>]
keryx review comments reply --repo <owner/repo> --pr <n> --outcomes <file|->
                            --sha <head-sha> --final [--result <file>] [--review <review-id>]
                            [--round <n>] [--dry-run] [--self <login>]
                            [--max-replies <n>] [--max-sentences <n>] [--max-chars <n>]
                            [--flow-link <url>] [--allow-closed-pr] [--fixtures <dir>]
keryx review bot run --pr <n> [--repo <owner/repo>] [--max-diff-bytes <n>]
                     [--provider <id>] [--model <id>] [--fixtures <dir>] [--json]
keryx review bot post --pr <n> [--repo <owner/repo>] [--sha <head-sha>] [--review <id>]
                      [--post] [--fixtures <dir>] [--json]
keryx review metrics [--json] [--refresh] [--fixtures <dir>]
keryx review ci-triage --run <id> [--job <name>] [--test <name>] [--repo <owner/repo>]
                       [--model <jev-1.13|jev-latest>] [--fixtures <dir>] [--json]
keryx review conform --ref <doc> (--pr <n> | --report <dir> | --diff <ref>)
                     [--repo <owner/repo>] [--explain] [--threshold <0..1>]
                     [--model <jev-1.13|jev-latest>] [--fixtures <dir>] [--json]
                     [--max-hunks <n>] [--max-hunk-calls <n>] [--detail]
keryx review jev-docs (--diff <ref> | --pr <n>) [--max-calls <n>] [--threshold <0..1>]
                      [--repo <owner/repo>] [--model <jev-1.13|jev-latest>]
                      [--fixtures <dir>] [--include <glob>]... [--json]
keryx review jev-comments --pr <n> --repo <owner/repo>
                          [--model <jev-1.13|jev-latest>] [--fixtures <dir>] [--json]
keryx review learn --pr <n> [--dry-run] [--json]
keryx review learn --reviewer <id> [--dry-run] [--json]
keryx review loop --flow <flow-id> [--task <Tn>]
keryx review status <review-id-or-path>
keryx review report-parity <review-id-or-path>
keryx review complete <review-id-or-path>
                      [--finding <id> --disposition <state> --evidence <ref>]...
keryx review lightweight
keryx review reviewers [--json]
keryx review required [--mode all|diff] [--scope <scope.json>] [--operator-quote "<words>"] [--blast-radius <blast-radius.json>] [--pr-context <pr-context.md>] [--style] [--with-role <role>] [--package <review-dir>] [--json]
keryx review mutate --test "<command>" --package <review-dir> [--worktree <dir>] [--spec <mutants.json>] [--timeout-ms <n>] [--cap <n>] [--scratch repo|tmp] [--no-bail] [--json]
keryx review severity-audit --package <review-dir> [--dry-run] [--json]
keryx review context-collect --repo <owner/repo> --pr <n> --package <review-dir> [--self <login>] [--checks <gh-checks.json>] [--json]
keryx review compare-reference --reference <report.md> --package <review-dir> [--input <dir>] [--json]
keryx review estimate --package <review-dir> [--manifest <slices/manifest.json>] [--confirm --quote "<words>"] [--json]
keryx review plan --target <pr-url|branch> [--ref <base>] [--head <sha>] [--host keryx-shell|claude-code|codex|other] [--memory-query "<query>"] [--unattended] [--max-rounds <n>] [--json]
keryx review plan-eval --diff <file|base..head> [--findings <file>] [--roles a,b] [--json]
keryx review verdict <review-id-or-path> [--raw <dir>] [--json]
keryx review confirm-plan --package <review-dir> [--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"]
                                                                                     (terminal or host question; card review_confirm_plan)
keryx review waive-mutation --package <review-dir> --reason "<why>" [--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"]
                                                                                     (terminal or host question; card review_waive_mutation)
keryx review override-reviewers --package <review-dir> --reason "<why>" [--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"]
                                                                                     (terminal or host question; card review_override_reviewers)
keryx review decide-premise --package <review-dir> --finding <id> --answer uphold|dismiss --reason "<why>" [--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"]
                                                                                     (terminal or host question; card review_decide_premise)
keryx review verify-run --package <review-dir> --finding <id> [--timeout <s>] -- <command…>
keryx review checkouts [--remove] [--include-open] [--include-remnants] [--idle-days <n>] [--json]
keryx review checkouts --schedule daily [--idle-days <n>] | --unschedule
keryx review import --from <package-dir|tree> [--only <glob>]... [--dry-run] [--force] [--allow-flagged] [--json]
keryx review scope [--ref <base>] [--diff <file|->] [--path a,b] [--context <n>] [--json|--scoped-diff] [--append <file>]
keryx review floor [--ref <base>] [--diff <file|->] [--context <n>] [--json] [--report-only]
keryx review blast-radius [--ref <base> | --changed a,b] [--depth <n>] [--max-files <n>]
                          [--no-related-tests] [--final] [--previous <blast-radius.json>]
                          [--package <review-dir>] [--json|--brief|--degradation [--degradation-cap <n>]] [--out <file>]
keryx review slice [--ref <base>] [--diff <file|->] [--context <n>] [--max-bytes <n>] [--wave-bytes <n>] [--out <dir> | --package <review-dir>] [--json]
keryx review dispatch-check --payload <file|-> [--manifest <file>] [--max-bytes <n>] [--package <review-dir>] [--json]
keryx review retry-plan --manifest <file> [--result <file|->] [--reviewer <id>] [--slices a,b] [--covered a,b] [--next-wave]
                        [--state <file>] [--dry-run] [--json]
keryx review next --package <review-dir> [--reviewers a,b] [--apply] [--run] [--json]
keryx review ledger build <input-dir> [--package <review-dir>] [--mode all|diff] [--findings <file>] [--dispositions <file>] [--out <file>] [--dry-run] [--json]
keryx review layers refresh --package <review-dir> [--head <sha>] [--base <ref>] [--write-wiki] [--force] [--json]
keryx review layers status  --package <review-dir> [--json]
keryx review layers block   --package <review-dir> --files a,b [--max-bytes <n>] [--force] [--json]
keryx review chunks plan|estimate|next|record|merge --package <review-dir> [--chunk <id>] [--status <s> | --result <file|->] [--mode automatic|interactive] [--answer yes|no --quote "<words>"] [--json]
keryx review coverage --package <review-dir> [--json]
keryx review complete ... [--waive-coverage "<operator quote>"] [--head <sha>] [--waive <item> "<operator quote>"]...   (card review_complete)
keryx review readiness <review-id-or-path> [--json]
keryx review publish <review-id-or-path> [--event COMMENT|REQUEST_CHANGES|APPROVE] [--partial] [--yes]
keryx review release <review-id-or-path|desktop-review-id> [--session <session-id>]
keryx review state open|round|publish|skip|mark|note|show|list ... [--json] [--cwd <dir>]
keryx review doctor [--pr <url|number>] [--viewer <login>] [--json] [--repair] [--exit-zero] [--cwd <dir>]
```

Review V3 uses one foreground owner process for ordinary terminals and external harnesses. `serve` prints an explicit
Unix-socket handshake containing `KERYX_REVIEW_AGENTS_ROOT_SOCKET`, `KERYX_REVIEW_AGENTS_ROOT_TOKEN`, and
`KERYX_REVIEW_AGENTS_ROOT_RUNS_ROOT`; export all three only into the controlling Codex CLI, Claude Code, or other harness.
The bearer grants the fixed host ceiling selected at `serve` startup, so do not persist it in configuration, logs, or
child-agent environments. Root commands fail closed on a partial environment. Descendant agents receive a different,
run-scoped bridge grant and cannot combine it with the root environment.

The operator-only steps here (`confirm-plan`, `waive-mutation`, `override-reviewers`, `decide-premise`, `chunks estimate --answer`, `complete --waive-coverage`, `complete --waive`, `publish`) need a terminal, except that the first four also accept a host question (below); plain `complete` has no terminal check, so for an agent the card rule below is what binds it (TM-04 section 8). Inside `keryx shell` the agent calls `review_confirm_plan`, `review_decide_premise`, `review_chunks_answer`, `review_complete`, `review_waive_coverage`, `review_waive_readiness` or `review_publish` instead and never sends the operator to a terminal for them: the operator answers a card in the shell or, when remote control is on, in the Telegram topic, and the record carries `confirmedVia: tui-card` or `remote-card` (the latter with `pressedBy` and `pressedAt`). A remote answer is accepted only from an allowed Telegram user id, for this card, once, within one hour; without a reachable topic the card says "Telegram mirror not delivered" and is answered in the shell. `/remote-control` and `/decisions` list the cards waiting and answered. The two waiver tools only record the waiver; the agent then closes the review through the `review_complete` card, never by running `keryx review complete`, which stays for a human in a terminal (TM-04). An autonomous (unattended) run is excluded from this card gate: it is not given the card tools and closes the package through `keryx review complete` as before.

**A host question.** Outside keryx shell there is no card tool. For four acts the agent asks the operator with the host's own question tool (Claude Code's question tool, Codex's, a Telegram poll through Helyx), offering the verb's options (`yes` or `no` for `confirm-plan`, `waive` or `keep`, `override` or `keep`, `uphold` or `dismiss`) and naming the subject in the question (the plan numbers, the mutant ids or their count, the reviewer names, the finding id), and records the answer with `confirm-plan`, `waive-mutation`, `override-reviewers` or `decide-premise` and, with no terminal, `--answered-by <source>:<ref> --answer-text "<the operator's words, verbatim>" --question-text "<the question as asked>"`. `<source>` is `claude-code` or `codex` for the host harness's own question tool (`<ref>` its question id), `helyx-poll` for a Telegram poll (`<ref>` is `<poll-id>[:<message-id>]`), `keryx-shell` only for a plain question the shell itself asked (in keryx shell use the card first) or `other` (`<ref>` a message id or a short label). `decide-premise` still takes `--answer uphold|dismiss --reason "<why>"`; the other two still take `--reason`. `confirm-plan` refuses a stale plan: `--question-text` must show the plan's current dispatch count and minute range (as `keryx review estimate` prints them), otherwise ask the operator again with the current numbers. The record carries `confirmedVia: "host-question"` with the source, ref, question and answer, and a `keryx decisions` entry is written; the review report and `/decisions` show it apart from a card. keryx does not verify the answer: a host question is weaker than a card press (`tui-card`, `remote-card`), which stays the first choice where a card is available (TM-04 section 6b, [limitations](limitations.md)). Nothing is recorded, and the command exits non-zero, for an answer that is not one of the verb's options (free text is not a decision), a decline (words or `--answer`), `decide-premise` words that name the other choice or none, an empty answer or question, a malformed `--answered-by`, an unknown package, a finding that is not held, a stale plan or a missing `--reason`. An unattended run and a nested keryx (`KERYX_TOOL_CALL=1`) refuse the flag. `review complete` and its `--waive` and `--waive-coverage` flags refuse these flags and stay on the terminal and card path. Without `--answered-by` the four verbs behave as before: a terminal question, refused without a TTY. `keryx review <verb> --help` prints the flags and names the card as the stronger path.

**An unrecognised option is refused, not ignored**, and the command exits 1. A
flag that is silently dropped writes nothing and still reports success.

`--head <sha>` is the commit the round ran against, written to
`manifest.target.head` and read by the `review` completion gate — which refuses
to complete a flow whose last round cannot say which tree it read. Omitted, it
is `git rev-parse HEAD`: the tree the reviewers actually read, preferred over a
`pr` target's own head so that a round run against something other than what
will merge *fails* the gate instead of passing it. With no checkout to ask and a
`pr` target, the pull request's head is used instead; with neither, the head is
left off and the gate reports it as unobserved.

`review complete --head <sha>` names the commit the round actually reviewed when the one recorded
at start is wrong or missing. The completion gate then checks that commit and the closed manifest
records it (with a warning when it replaces a different recorded head). The gate is not loosened: a
head that is not the pull request's head still needs the first line of `report.md` to name it and
say the PR moved, and the SHA must be 7-40 hex characters on a package bound to a pull request.

A package is bound to a pull request when it targets one or when its `--ref` is a pull request URL, whatever `--target` was typed: `review ingest --target report --ref <PR URL>` gets the same check, so a head recorded at ingest that is no longer the PR's head cannot close a package unchecked.

`review complete` on a package bound to a pull request refuses a merged PR or a moved head unless the first line of `report.md` names the reviewed SHA and says so, and refuses a report with no `Evidence level:` line (`static only — did not run: <what>` or `ran — <what>`); a package ingested before the field existed completes with a warning. `review ingest` reads each internal finding's `quote` at its `path` at the reviewed SHA; a quote absent from that file, or in it more than once, is kept with no line and flagged `quote_unlocated` (readiness item `quotes-located` lists it until it has a disposition), and only a quote it could not check at all (commit not in the checkout, no file named, or a size bound) refuses the round; ingest also adds a `citation not found: <path>` line to a dismissal whose rebuttal cites a rule or document that is not in the tree. A research obligation may close as `narrowed` with a `remains` text; without it, it stays open.

`review start|attach|ingest` of a pull request target also record the base the depth gate measures. Without `--base`, the
pull request's own base branch is read with `gh pr view` and stored as `target.base` (`origin/<branch>`; nothing is
recorded when `gh` is missing, signed out, offline or names something that is not a branch). With `--base`, that value is
`target.base` and the pull request's own base is kept beside it as `target.prBase` when it differs. The light recheck
measures the widest of the recorded base, `target.prBase` and the default base, so a `--base` cannot narrow the diff.
A small pull request into a non-default branch (a stacked PR, a release-branch backport) therefore never reads as a light
round on its own base: the default-base diff, which carries everything the parent branch holds, is measured too and the
wider one counts. `KERYX_REVIEW_PR_BASE=off` skips the `gh` read.

| Subcommand | Description |
|---|---|
| `attach` | Create a managed package linked to an existing Task Manager flow. Like `start`, it marks the package active (`.metaproject/data/review-active/active-review.json`, not committed) so keryx writes `tool-calls/orchestrator.jsonl` itself; `review complete` removes the pointer when it closes the package. |
| `start` | Create a standalone managed review package, and mark it active: from then on `keryx memory` commands, the MCP memory tools and the keryx agent's memory calls append to the package's `tool-calls/orchestrator.jsonl` (the agent never writes that file). `--style` turns on the two readability roles (`review-clean-code`, `review-style`), which are off by default; `--with-role <role>` turns on one role that is off. The choice is stored in the package's `round-roles.json`, so `required --package`, `ledger build` and `complete` all see it; `attach` and `ingest` refuse both flags. `start --flow <id>` is refused with exit 1 before anything is written; link the round with `keryx review ingest --flow <id> --review-id <id>`. |
| `ingest` | Convert an existing report into a managed package, optionally linked to a flow. |
| `status` | Print mode, status, target, flow link, coverage count, and `filter_stats`. Exits 1 when `filter_stats` does not hold together. After those it prints what the round left behind that no count shows, and nothing when there is none: `Not run: <n> candidates (cap <c>): <mutant ids>` for proposed mutants no pass has run, `held: <finding> stays <severity> (mutant <id>): <reason>` for a severity a presentation-only survivor did not raise, and `follow-up open: <id> <text>` (or `follow-up narrowed: … (remains: …)`) for each parent follow-up no disposition closes. |
| `readiness` | Print the twelve-item checklist that gates `completed` and publishing (`keryx review readiness <review-id-or-path> [--json]`): every changed file covered, no file the blast radius cut left unreviewed, every planned reviewer ingested, the verifier's coverage stated, the ledger READY, coverage.md truthful, the head matching the PR, leftovers named in the report, the changed-file count equal to the PR's own list, and the orchestrator's memory reads confined to its one memory stage (`memory-outside-stage`: any other orchestrator `keryx memory` call in `tool-calls/orchestrator.jsonl`, which keryx writes itself, fails it; a call by a reviewer's id passes, and a call with no caller is `unattributed`, which warns in the detail and never blocks. `orchestrator log: recorded` or `orchestrator log: none`, and the unattributed count, show on `review readiness`, `review status`, the Review depth tab and the sidebar. Limits: only calls through keryx are visible; unmarked calls outside the keryx shell are `unattributed`; the log is not a sandbox; the log is a plain editable file; `review start --memory-query "<query>"` records the stage query in the manifest's `cleanContext` block), every held finding answered by the operator (`premise-decisions`: a finding `review-premise` held as `challenged` or `owner-decision` without a recorded `decide-premise` answer fails it; not waivable, each held finding needs its own answer), and, last, every open finding whose quote ingest could not place answered (`quotes-located`: a finding flagged `quote_unlocated` with no disposition fails it, naming the reason and any candidate lines; waivable). Each failing item prints its evidence and the command that repairs it. It writes nothing and exits 1 when the verdict is NOT READY. `review complete` refuses `completed` while an item fails; only the operator waives one, any item but `premise-decisions`, in a terminal (`--waive <item> "<quote>"`, recorded with the time; a reviewer's own memory lookup is never judged). `review status`, the Review depth tab, the sidebar and `/review readiness` show the same verdict from the same projection. |
| `publish` | Post a package to its pull request as a GitHub review (`keryx review publish <review-id-or-path> [--event COMMENT\|REQUEST_CHANGES\|APPROVE] [--partial] [--yes]`). It refuses a package that is not READY. `--partial` posts it anyway under a "Partial review" header and never approves. The keryx shell guard refuses a raw `gh pr review` or `gh api` review post for a package that is not READY; a publisher outside the keryx shell (CI, another agent, a script file) is not stopped. Before it asks, it shows the body; control and invisible characters stand there as escapes (`\x1b`), and a line below says so, because the posted review holds them as written. |
| `report-parity` | Print the Markdown to paste into `report.md` so the leftovers of a round are named (`keryx review report-parity <review-id-or-path>`): a `## Review parity` block with one line each for `Not run: <n> candidates`, `Held severity:` and `Not verified:`; with nothing to carry it says so and prints no block. It reads the package and writes nothing. `review complete` adds a warning, never a refusal, for each kind of leftover the report does not name (a line that opens with `Not run`, `Held severity` or `Not verified`, or one that mentions the mutant or obligation id). `/review parity` in the shell, the readline `/reviews` and the sidebar show the same counts from the same projection. In an automatic review, `report-parity <this review>` runs without a prompt. |
| `complete` | Validate the package, record what became of its findings, write the learning note for anything dismissed as incorrect, and mark it complete only when required artifacts exist. See below. |
| `session-context` | How large the current Claude Code session's context is, before a round or a flow step starts in it. Read-only. See above. |
| `lightweight` | Confirm report-only mode; creates no managed artifacts. |
| `scope` | Build the bounded review scope deterministically. See below. |
| `floor` | Report the edits in a diff that lower the bar: a threshold moved the weakening way, a disabled test, a test region that checks fewer things, a new suppression. Exits 1 when it finds any. See below. |
| `blast-radius` | Compute what the change can **break**, as opposed to whether it is correct. See below. |
| `layers` | Refresh the graph, the wiki and the memory index for one review, with no model, and write `layers.json`. See below. |
| `chunks` | Plan, estimate and run the blast-radius files the per-pass cap dropped, one chunk at a time. See below. |
| `coverage` | Print how many in-scope files are covered, covered by a named omission, and uncovered. See below. |
| `budget` | The spend and concurrency gate, run **before** dispatch. Exits 1 when the spend ceiling is reached. See below. |
| `tier` | The `model` block a dispatch document carries, computed from signals the orchestrator already holds. See below. |
| `loop` | Loop detection over a flow's review rounds. Exits 1 when repetition escalates. See below. |
| `stack` | Which reviewers this repository's declared stack calls for. Fails toward **including** a reviewer: an unreadable, workspace-only or dependency-less manifest runs everything. |
| `comments` | Collect comments left on the PR by anyone else, and answer them — once, at the end. See below. |
| `ci-triage` | Advisory-only flaky/infra/real-regression triage for one failed CI run's job, scored by Jev (TypeSafe System One). See below. |
| `conform` | Check a PR, a review report, or a diff against a reference document's clauses, scored by Jev. See below. |
| `jev-risk` | ADDITIONAL orchestrator reviewer (`engine: jev`): a deterministic risk map of every changed hunk, ranked, with a routing hint. See below. |
| `jev-scenarios` | ADDITIONAL orchestrator reviewer (`engine: jev`): which user scenarios a diff likely changes. See below. |
| `jev-docs` | ADDITIONAL orchestrator reviewer (`engine: jev`): find doc sections that went stale because of a diff. See below. |
| `jev-comments` | ADDITIONAL orchestrator reviewer (`engine: jev`): check whether open PR review comments were addressed. See below. |
| `jev-contract` | ADDITIONAL orchestrator reviewer (`engine: jev`): check a PR description's own claims, and a linked flow's frozen acceptance criteria, against the diff. See below. |
| `jev-triage` | Advisory, annotate-only: severity calibration, duplicate-merge candidates, and verifier queue order over a review package's consolidated findings, scored by Jev. See below. |
| `learn` | Turn collected PR comments from the authors this project configured into a learning proposal for its own local review skill. Reads the collected record; never fetches. See below. |
| `reviewers` | List bundled and project-local reviewers (`keryx review reviewers [--json]`). The project half is `.metaproject/project-skills/review/<name>/`; each entry carries `paths` + `pathsSource`, `flags`, `flagWarnings`, `familyFlags`, `stackRequires`, `unresolvedRules`, `shadowedRules`, `unresolvedReferences`, `drift`, `copyState` and `accepted` for the orchestrator's filters and dispatch. `drift` is about the source, `copyState` about the installed copy: `local` (no recorded origin; an `Origin:` only in the frontmatter is not one), `unmodified` (still what was installed) or `modified` (edited since). A package installed by an [overlay](#skill-overlays) is judged by the overlay record, all its recorded files included; other imports are judged by the `Installed Hash` header line (a package without that line is compared with its source). Files you added and line endings alone do not count. A recorded file or an overlay record that cannot be read, is malformed or was written by a newer keryx makes the copy `modified`, with the cause in `copyStateReason`. `accepted` is always `null`: keryx does not track acceptance of a copy. The text output shows both on a `copy:` line under each reviewer. `paths` come from `metadata.paths`, else from the globs in the description plus any literal file path named beside them; a description with no glob gives `pathsSource: none` (dispatched on every round) even when it names a file. `flags` come from `metadata.flags` when it has at least one non-empty entry — entries split on commas/whitespace, trimmed, lower-cased and `--`-prefixed; one that is still not `--name` is dropped and reported in `flagWarnings` (a `warning:` line in the text output), and the description's flags are not used even if none survives or the list holds only `--all` (no flags, and no warning for `--all`) — else from the description; an empty `metadata.flags` (`[]`, `''`) leaves the description's flags in force. `metadata.flags` and `metadata.paths` accept a comma-separated string, a flow list or a YAML block list; the frontmatter reader accepts a BOM and CRLF, drops trailing `#` comments, counts only keys directly under `metadata:`, and reads any shape outside that subset as not declared. `drift` is `clean`, `changed`, `missing`, or `none` when no origin was recorded (the text row reads `(no recorded origin)`); an `https://` or `git+` origin is not fetched by listing and reads `clean`. The top-level `bundledSource` says where the bundled half was read: `project` (this project's installed `.metaproject/skills/gdskills/review`), `package` (that directory is absent, so the keryx package's own review skills are listed — not evidence of what is installed here) or `not-found` (neither; exit `1`). |
| `required` | Print the reviewers a round must dispatch (`keryx review required [--mode all\|diff] [--scope <scope.json>] [--blast-radius <blast-radius.json>] [--pr-context <pr-context.md>] [--json]`). Mode `all` (the default) is every installed `review-*` reviewer plus the project reviewers, minus the router, verifier, regression, PR-contract, PR-feedback, greptile and strict entries, minus engine reviewers, minus those the stack scoping rules out, minus path-gated ones no scope-A file matches. With `--package`, its slices can add reviewers, and `review-regression` joins at every depth when its blast radius holds files. Mode `diff` is the set derived from the changed files plus the project reviewers; it needs `--scope` with the file list. Each excluded reviewer prints with its reason. `keryx review start\|ingest --scope <scope.json>` stores the file list as `scope-files.json`, and `keryx review complete` refuses a `research.json` whose `dispatch.mode` is missing or whose `dispatch.selected` omits a required reviewer, unless `dispatch.override` carries `operatorQuote` and `reason`. `review-pr-contract` joins the set, in both modes, only when `pr-context.md` is in the package (`--pr-context` names it, as `--blast-radius` does for `review-regression`); without it the reviewer prints as excluded with that reason. The rule binds a package whose `research.json` was written by `review ledger build` of this version, which stamps `dispatch.roles` with the roles it knows; a `dispatch` without that stamp predates the role, so a package already in flight is not newly refused: the gate passes and `review complete` warns `review-pr-contract not run (package predates the role)`. `review-clean-code` and `review-style` are off by default: they print as excluded with the reason, and `--style` (or `--with-role <role>`; with `--package` the choice is recorded in `round-roles.json`) puts them back. A project switches any role off, or always on, with `reviewRoles.disabled` and `reviewRoles.enabled` in `routing.config.json`; an unknown name is a warning, a core role (`review-logic`, `review-architecture`, `review-regression`) cannot be switched off, and `disabled` is ignored, with a warning, when the change under review edits `routing.config.json`. `--all`, `--gating` and `--depth light` widen or narrow the depth, not the roster: they do not bring a switched-off role back and `--all` / `--gating` say so. `review complete` adds the line `опциональные роли не запускались: …` to `report.md` when such roles did not run. |
| `mutate` | Run the reviewers' proposed mutants against the tests (`keryx review mutate --test "<command>" --package <review-dir>`). Each mutant is one exact-text replacement in a scratch copy of the worktree; the worktree is never written, and the baseline must pass first or no mutant runs. A mutant is `killed` (the tests failed), `survived` (they passed: no assertion pins that behaviour), `invalid` (the anchor is missing or not unique) or `timeout`. When `--test` is a plain `bun test <paths>` command, each mutant runs with `--bail` (the first red test ends the run; the baseline still runs in full, and any other command shape runs as given); `--no-bail` turns that off and takes no value. One verdict can move: a mutant that fails an early test and would hang in a later one is `killed` with bail and `timeout` without it. The record carries `bail: true` when the bail was applied; always `startedAt`, `loadavg` (sampled at the start of the pass), `provenanceMs`, `copyMs` and `mutantsMs`; `sweptScratch` and `sweepMs` only when the pass removed leftover scratch; and `head` and `treeHash` only when the worktree is the root of a git checkout and the size and time limits of that step held. The copy leaves out linked worktrees (such as those under `.claude/worktrees/` and `.worktrees/`); submodules and embedded clones are copied, and the repository's own mutate-scratch never is, also with `--scratch tmp`. Before copying, a pass removes the operator's own `keryx-mutate-*` directories whose owner died (no heartbeat for two minutes) or stopped refreshing its marker for ten minutes, and unmarked ones older than six hours. `treeHash` covers the tracked changes against HEAD and the untracked, non-ignored files; it leaves out the review packages under `.metaproject/reviews`, ignored files, the inside of an untracked nested repository, and the content of an untracked file over 10 MiB (counted by size only). A mutant may carry `"kind": "behavior"` (the default; it changes what the code does) or `"presentation"` (it changes only how something looks or reads: copy, class names, the order of display rows); any other `kind` is refused when the spec is read. `--cap <n>` runs the first `<n>` candidates only: the record gets `cap` and `not_reached` (the candidates it was given but did not run), the table prints `Not run: <n> candidates (cap <c>)`, and those candidates stay pending, so they still block `review complete` for an attended run exactly as a candidate nobody ran does. Without `--cap` the pass runs every candidate and the record has neither field. The testing reviewers propose a `mutant_candidates` entry for every changed branch, and on a shell host, where a reviewer cannot write, the main session writes them to `mutants.json` unchanged. The default spec is `<review-dir>/research-evidence/mutants.json`; results go to `research-evidence/mutation-<n>.json` and `.md`. For an attended run, `review complete` refuses a package with proposed mutants no pass has run, unless `dispatch.mutationWaiver` carries `operatorQuote` and `reason`; a spec with `"runnable": false` says the tests cannot be run here. |
| `severity-audit` | Check the severity of findings against what the mutation pass proved (`keryx review severity-audit --package <review-dir> [--dry-run] [--json]`). A finding that cites `mutant:<id>` in its `evidence` is raised to `major` when that mutant survived a recorded run on a file the review changed, no mutant in that file was `killed` or `timeout` in any recorded pass, and the finding was rated `minor`, `nit`, `info` or `low`; the change is recorded as `severity_audit`. A survivor in a file where another mutant was killed is a gap in covered code, and a survivor of kind `presentation` changes no behaviour: in both cases the severity is held, the finding gets `severity_audit.held` (`mutant`, `kind` `covered` or `presentation`, `evidence`, `reason`; a covered note names the kill count), and the command prints `[held]` and counts it apart (`<n> held (survivor does not show wrong behaviour)`); a mutant with no `kind`, and a record written before the field existed, reads as `behavior`. A cited mutant no run executed leaves the finding as it is, labelled `unproven`. It never deletes a finding, and it is separate from the verifier. |
| `context-collect` | Collect what a reviewer cannot get from the diff (`keryx review context-collect --repo <owner/repo> --pr <n> --package <review-dir>`): every review comment in full, the round-1 intent, the CI status and the backend pins the pull request names, written to `pr-context.json` and `pr-context.md`. Comments by `--self` are left out. A pull-request review dispatches with `pr_context` set to the `.md`, and `dispatch-check --pr-context` refuses a payload without it. |
| `estimate` | Estimate reviewer dispatches and elapsed minutes for the actual slices and roles. The default confirmation thresholds are 160 dispatches and 400 minutes. Desktop Auto can approve an expansion on the pinned revision, up to 800 dispatches and 1,200 estimated minutes. Set `reviewPlan.autoApprove` to `false` to disable automatic approval on Desktop. Other hosts opt in with `true` in the project's `routing.config.json`. Explicit `maxDispatches` and `maxMinutes` constrain automatic approval. `autoMaxDispatches` and `autoMaxMinutes` can lower its upper bounds. Manual confirmation uses the `review_confirm_plan` card or `confirm-plan`. |
| `plan` | The round plan in one command, without dispatching (`keryx review plan --target <pr-url\|branch> [--ref <base>] [--head <sha>] [--host <host>] [--pass] [--json]`; `--pass`, also on `review start`, plans a later pass of the previous package's round, so `round.json` keeps its number): `review start` (which finds the previous round of the target in the local packages, git history, the PR's round block and comments, and the flow, and writes `round.json`), `scope`, `blast-radius --package`, `slice --package` (a delta round slices only prevHead..head; the lines in a fix hunk are cut apart from every other changed line, even in the same file; a slice of fix lines is `kind: fix` with its `findingIds`, read deep by review-logic, review-regression, the reviewers that authored those findings, review-security-code when one is a security finding, and the roles its own changed lines route by content (review-security-code for a fix that spawns a process); every other slice is `kind: new`, routed as in round 1; unchanged code is `kind: second-look`, read by review-logic, review-security-code and every reviewer named for its files in `catchUp`), `required --depth auto --scope --package` and `estimate`. Writes `<review-dir>/plan.json` (round, slices by kind, roster, dispatches, minutes, `overThreshold`, `next`: `dispatch`, or confirm the plan with the `review_confirm_plan` card / `keryx review confirm-plan`) and prints a short summary whose paths, like those of `review consolidate`, `slice` and `next`, are relative to the directory it runs in (`package` in `--json` and `plan.json` is absolute). A fix slice is covered once every reviewer on its roster read it and every finding attached to it has a disposition (`closed`, `open`, `partial`, `regressed` or `withdrawn`, in the `prior_dispositions` of a finished result of that roster); findings carried over from the previous round keep their recorded disposition but cover no fix slice. A delta round is as deep as the whole change needs, not the delta: when small deltas take a change over the light limits, the reviewers that become required also read the files of the earlier passes. `round.json` lists them in `catchUp` (reviewer to files), together with any file an earlier pass left unread, waived or not, and `review readiness` and `review complete` refuse the round until they have read them. A previous round is cut from only when it is ours and finished — a round block from our own login, or a package with completion evidence (published.json, a scopeReviewed ledger, a closed status) that no commit of merge-base..head added or changed; anything else is a full round with its findings as context. `--memory-query` and `--unattended` are passed to `review start`. |
| `plan-eval` | Compare the old and the new slicing plan offline for a diff (`--diff <file\|base..head>`): dispatches, chunks, and, with `--findings`, whether every ground-truth blocker/major lands in a slice its reviewer or a deep pass reads. Writes nothing. |
| `verdict` | Print the round's verdict as it stands: finding counts by severity, verified vs unverified (refuted excluded), open blockers and majors, and reviewers that have not reported. Reads the ingested `findings.json`, else the raw replies in `--raw <dir>` (default `<package>/raw`); writes `verdict-interim.md` into the package. |
| `confirm-plan`, `waive-mutation`, `override-reviewers` | Record the operator's own decision (plan confirmation, mutation-pass waiver, smaller reviewer set) in the package. Asks at the terminal and is refused without a TTY, unless `--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"` records the operator's answer to a host question (`confirmedVia: "host-question"`, weaker than a card); inside keryx shell the agent calls the `review_confirm_plan`, `review_waive_mutation` or `review_override_reviewers` card instead, the stronger path, and never sends the operator to a terminal. |
| `decide-premise` | Answer the premise question on a finding the `review-premise` judge held (`challenged` or `owner-decision`): `--answer uphold` returns it to kept at its original severity, `--answer dismiss` records it `dismissed-incorrect` with your `--reason` as the evidence. Refused for an unknown finding, a finding that is not held and a missing reason. Asks at the terminal and is refused without a TTY, unless `--answered-by <source>:<ref> --answer-text "<words>" --question-text "<question>"` records the operator's answer to a host question (`uphold` or `dismiss`; `confirmedVia: "host-question"`, weaker than a card); inside keryx shell the agent calls the `review_decide_premise` card, the stronger path, and never sends the operator to a terminal. |
| `verify-run` | Run a verification command in the parent session and save its stdout, stderr and exit status to `<review-dir>/research-evidence/verify-<id>-<n>.txt`, for the verifier to cite as executed evidence. |
| `checkouts` | List the scratch checkouts review rounds left behind: linked worktrees of this project inside its review packages (`.metaproject/reviews/<package>/…`) and copies of such checkouts in Keryx Desktop's attempt store. It removes nothing unless `--remove` is passed. `--remove` deletes the checkouts of closed rounds and every attempt copy; a package checkout goes through `keryx worktree remove`, so git forgets it too. `--include-open` (with `--remove`) also deletes the checkouts of rounds that are not closed, which may still be reading them. The round's report, findings and evidence are not touched. Uncommitted and untracked files in a removed checkout are discarded with it, and removal is not undone. Closing a round already removes its own checkout; this command is for what earlier versions left and for rounds that were never closed. `--idle-days <n>` (with `--remove` or `--schedule`) also deletes the checkout of a round that is not closed once nothing at the top of its package changed for `<n>` days. `--schedule daily` hands the removal to a running `keryx serve`: once per UTC day it deletes, with no further question, what `--remove` deletes plus what `--idle-days` allows, for this project and the attempt store. Nothing runs while `keryx serve` is stopped, and a day whose pass failed is not retried until the next day. Stopping `keryx serve` during a pass ends it after the checkout it is on, and the next `keryx serve` that day removes the rest. If the process dies during a pass, a `keryx serve` started later on the same machine runs that day's pass again, once; a serve on another machine or in another container that shares the directory cannot tell whether the first is still running and leaves the day alone. A removal writes down the checkout it is deleting before it starts, so what a removal that was cut off leaves behind is listed as such and deleted by the next removal, whatever the round's state. A directory at the top of a package or of an attempt's package that git does not list and no removal recorded, but that holds part of this project's committed tree (entries named like its top level, nothing else beyond what the project's ignore rules cover, and at least five files in their committed places; when less is left, a few files all in their committed places, or only directories the committed tree has) is listed as looking like what is left of a checkout: a removal cut off under an earlier version leaves that. `--include-remnants` (with `--remove`) deletes such directories; without it they are kept, and the daily removal never deletes them. The entry is a file in `.metaproject/data/review-checkouts/` that git does not track; an entry git tracks is ignored. `--unschedule` stops it. With a schedule set, the listing also says what the last pass did. |
| `compare-reference` | Compare a reference report's items with a package (`keryx review compare-reference --reference <report.md> --package <review-dir> [--input <dir>] [--json]`), per item: **A** the role that would find it was not run, **B** the role ran and nothing matches, **C** it was seen and lost after the answer (`--input` supplies the raw reviewer replies), **D** it was kept, with its severity, **E** the reference ran a mutant and this package has no mutation pass. |
| `import` | The review-shaped spelling of `keryx skills import --module review`: same importer, same rules, module implied (`keryx review import --from <package-dir\|tree> [--only <glob>]... [--dry-run] [--force] [--allow-flagged] [--json]`). A tree of several packages is refused, with the candidate list, until `--only <glob>` (repeatable, matched against the package directory name as it is on disk; an empty value is an error) says which ones: every package in module `review` is dispatched as a reviewer. The package is written under the slug of its directory name, and two selected directories that slug to one destination are refused. A `deprecated: true` package is skipped in a tree import, a bundled name is skipped unless `--force`, and a reviewer with no path trigger — no `metadata.paths` and no glob in its description; a lone literal file path is not one — is imported with a `paths: none` warning. More warnings can follow a row: a `metadata.flags` entry dropped as not a flag; a flag that exactly one existing project reviewer carries, which becomes a family flag for both; and, on a `--force` overwrite, a family flag the new version drops that leaves one other reviewer its only carrier. A package directory with no letter or digit is refused, and so is any destination behind a symlink that resolves outside the project — before anything is written, `--dry-run` included. Also copies the `<dir>/<name>.mdc` rules the skills cite from the overlay's `rules/`: a rule the project lacks goes to `.metaproject/rules/<dir>/<name>.mdc`; one whose reference is already answered by a file with other content, or a `core/` rule keryx ships under the same name, goes to the reference's project slot `.metaproject/rules/project/<dir>/<name>.mdc` (statuses `differs`, `imported-project`; `core/x.mdc` → `rules/project/core/x.mdc`), which a reviewer's reference resolves to first. `rules/core` is rewritten by `keryx init`, `keryx update` and the legacy-profile `keryx skills install` (the manifest form with `--target keryx-shell` skips an existing file it did not record unless `--force`); `rules/project` is written by none of them. A file lying directly in `rules/project/` answers only a literal `project/<name>.mdc` citation. Re-run it over an existing import to fetch only the rules. The security gate runs on every `SKILL.md` and rule while the import is planned, `--dry-run` included: a secret is redacted and the row says so, and a file with a prompt-injection finding is `refused` (`would-refuse` on a dry run), writes nothing and leaves the rest of the import going, unless `--allow-flagged` is passed after you have read it (see [`skills import`](#skills)). That holds with the security module disabled too (the import runs the injection detector itself). A rule cited only by refused packages is not written (`skipped — cited only by a refused package`). A real run with any `refused` row prints every row and exits `1`; a dry run exits `0`. Undo with `keryx skills remove review/<name>`. |

### Desktop review state, release and doctor

A Desktop or session review of a pull request keeps its own record, `review.json` and `journal.md` under
`.metaproject/reviews/pr/<review-id>/`, next to the review package. The commands below read and change that record.

**One round number.** `review.json` carries the pull request's round as `prRound`, the number in the package's
`round.json`. Desktop, `desk-run status` and `review doctor` show that number. `review.json` also counts its own rounds;
when the two differ, `state show` prints both: `round 1 (PR round 6)`.

`keryx review state <verb> ... [--json] [--cwd <dir>]` verbs:

| Verb | Description |
|---|---|
| `open --pr <url> --base <sha> --head <sha> [--viewer <login>] [--session <id>] [--settings <key>] [--deadline <UTC timestamp>] [--source desktop\|session\|scheduled] [--on-head-move ask\|follow\|ignore] [--reopen] [--fresh] [--requested-at <UTC timestamp>]` | Opens a round. The first call opens round 1. The same base, head and settings key (an unknown key matches any) keeps the round and records the new session. Another range on an unpublished round opens the round's next pass (action `passed`; the number stays). A closed (published or skipped) round opens round N+1 on a new head; its own head opens one only with `--requested-at`, the time of a review request made after the closure. An expired time budget on the same range restarts the same round and pass. `--fresh` abandons the last round when it has the same base and head and is not published or skipped (round state `abandoned`), then opens the next round on them, so a paused or stuck round restarts clean. On another range `--fresh` changes nothing. `--session` defaults to `KERYX_REVIEW_SESSION_ID`. |
| `round --review <id> [--round <n>] [--pass --base <sha> --head <sha>] [--state planning\|dispatching\|reconciling\|ready\|paused] [--package <dir>] [--session <id>] ...` | Updates a round. `--pass --base --head` first opens the current round's next pass on that range (refused once the round is published; the same range as the last pass opens nothing), then applies the other fields to it; the round number does not grow. `--package` also records the package's `round.json` number as the round's `prRound`. A `ready` round takes only `--verdict`, `--findings` and `--usage`. |
| `skip --review <id> [--round <n>] [--head <sha>]` | Records that the operator skipped publishing a round (the current one by default). A skipped round is closed like a published one: no further pass, and the next round opens on a new head or with `--requested-at` later than the skip. A repeated skip records nothing. |
| `publish`, `mark`, `note` | Record a published verdict, mark the review `stale`, `closed` or `ready`, or add a journal note. |
| `show --review <id> \| --pr <url> [--viewer <login>]`, `list [--pr <url>]` | Print one review or list them. `--json` prints `{ version: 1, review, round?, action? }`. |

Errors print one `error: ...` line. Exit 1 is a refusal; exit 2 means `review.json` is of another schema or version, or
unreadable. In both cases the file is left unchanged.

**Write access after a release.** The session listed in a review's current round may write that round's package even
after its binding was released (`review release`, or a binding lost to a crash). It does not need a new package or a new
`review start`. A closed package stays read-only whatever the round says.

`keryx review release <review-id-or-path|desktop-review-id> [--session <session-id>]` unbinds a session from an
unfinished review so the shell completion gate stops holding its turn. It does not close or delete the package: the
package stays `draft`. The argument is a package (id or path) or the id of a Desktop review (the id `review state list`
prints, such as `<owner>-<repo>-<pr>-<viewer>`). A Desktop round that never got a package is released by that id, and
the command prints `the round has no package; nothing was closed`. The session is `--session`, else
`KERYX_REVIEW_SESSION_ID` (a Desktop or ACP shell sets it). At the operator's terminal, with neither, it releases every
session bound to the review: those whose binding names the package, and the sessions of the Desktop review's current
round. `--session` takes a UUID.

`keryx review desk-run decide` with `close`, `archive` or `delete` on a session attempt also abandons that attempt's
`review.json` round, so the next Desktop launch on the same head opens a new round instead of reusing the one you
dismissed. The decision's record says what happened: `abandoned round 2 of <id>`, `unchanged: <why>` or
`failed: <why>`. A failure never undoes the decision. `complete` and `restore` do not touch the round.

**Round limit.** keryx enforces the number of rounds of one pull request, not the agent. `keryx review start` and
`keryx review plan` refuse a round whose number is over the limit before any package is created, with one line starting
`Round limit reached:` that names the round, the limit and how to raise it. `--max-rounds <n>` sets the limit; `0` means
no limit. Without the flag the limit is the `maxRounds` launch setting of the Desktop review the command runs in
(default 5, `0` = none), else 5. `review plan` passes the flag to `review start` and stops with the same line.

**`keryx review doctor [--pr <url|number>] [--viewer <login>] [--json] [--repair] [--exit-zero] [--cwd <dir>]`** reads
every store that holds a piece of a review (`review.json`, the Desktop attempt store, the review packages, the session
bindings and release stamps, stray `.metaproject` directories) and lists what disagrees, each finding with its severity
(`error`, `warning` or `info`) and the one command that fixes it.

- `--pr <url>` diagnoses one pull request; a bare number (`42` or `#42`) takes the repository from the project's GitHub
  remote. Without `--pr` it summarises every pull request that has a `review.json` in the project (current round, state,
  findings by severity), then the findings per pull request and the project's own.
- Findings include: `round-number-drift` (the stores number the current round differently), `state-disagree`
  (`review.json` and the Desktop attempt disagree about the round), `attempt-stuck-cancelling`, `round-package-unusable`,
  `binding-dangling`, `stray-metaproject`, `no-review-json` and `nothing-found`. `session-released-unbound` is an `info`
  note: a released session of the current round still writes through `review.json`, so nothing needs doing.
- Without `--repair` nothing is written. `--repair` applies only safe, reversible fixes and prints each: it moves a stray
  `.metaproject` aside, removes a binding that names a missing or closed package, and settles a `cancelling` session
  attempt to `partial`. It never deletes a package, never changes `review.json` and never calls GitHub.
- Exit 0 when no warning or error remains, 1 otherwise; `info` notes do not count. `--exit-zero` exits 0 whatever it
  found, for a runner that reads a non-zero exit as the command failing. `--json` prints the same data
  (`version: 1`).

The same diagnosis is available as `/review doctor [<pull request url> | <number>] [--repair] [--viewer <login>] [--json]`
in the keryx shell and the Desktop composer, as **Run > Check > Review doctor** in Desktop (every reviewed pull request),
and as the **Diagnose** button on a session review's card and in the Reviews panel (one pull request).

Target kinds are validated by the runtime. Review packages are stored under the
linked flow when attached, or in the managed standalone review location selected
by the review service.

### `review run` {#review-run}

```text
keryx review run --autonomous --target pr --ref <pull request URL>
                 [--budget-minutes N] [--budget-tokens N] [--stall-minutes N]
                 [--out <dir>] [--provider p] [--model m] [--no-notify] [--json]
```

One review of one pull request with nobody at the keyboard, in the `review-autonomous` profile
(`keryx shell --print` in `trust` mode under `--review-system review-auto`, source only). It needs no
terminal. It starts the review package, dispatches the reviewers, ingests their findings and closes
the package with `review complete`.

| Flag | Meaning |
|---|---|
| `--autonomous` | Required: the only mode. |
| `--target pr`, `--ref <URL>` | Required. `--ref` is `https://github.com/<owner>/<repo>/pull/<n>`. |
| `--budget-minutes N`, `--budget-tokens N` | Stop at a safe point when spent. Exit 4. Default: none. |
| `--stall-minutes N` | Stop a run with no new event for this long. Exit 5. Default 10. |
| `--out <dir>` | Where the run directory goes. Default `.metaproject/data/review-autonomous/<owner>-<repo>-pr<N>/`. |
| `--provider`, `--model` | Passed to the child shell. |
| `--no-notify` | Send no Telegram line at start and end. |
| `--json` | Print `summary.json` instead of two lines. |

| Exit code | Status |
|---|---|
| 0 | `complete`: the package was closed. A re-run on a head already reviewed to the end also exits 0 (`reused`). |
| 2 | `incomplete`: ended or stopped (SIGTERM, SIGINT) before the package was closed. |
| 3 | `floor`: an action that always needs a human was refused and the run could go no further. |
| 4 | `budget`: `--budget-minutes` or `--budget-tokens` was spent. |
| 5 | `stalled`: no progress for `--stall-minutes`. |
| 1 | Refused: bad arguments, or another run of the same pull request holds the lock. |

Questions the model asks are answered by the safe default (the recommended option, else the first;
an irreversible one is refused) and each answer is recorded with its basis in `answers.ndjson`. The
run directory also holds `summary.json`, `report.md`, `events.ndjson`, `progress.json`, `lock.json`,
`run.json` and `child.log`. A run on the same head resumes an open package; a run on a new head
starts fresh. The pull request head resolved at the start is named in the child's prompt, and the
child passes it as `--head <sha>` to `review start`, `review attach`, `review ingest` and
`review complete`, so the package records the commit that was reviewed rather than the commit checked out in the directory.
While the run goes it writes a `heartbeat: phase <phase>, <n> round(s), <n> tokens` line to
stderr whenever the phase, the rounds or the tokens change (at most one a minute) and, as a
keep-alive, again whenever a minute passes with no line, so a wrapper with an idle timeout does
not kill a healthy run. It is printed with or without `--json`; stdout stays the summary alone.
The keep-alive never counts as child progress: a run that really stalls is still stopped by
`--stall-minutes` (exit 5). In `keryx shell`, `/autoreview start|list|stop|arbiter` runs and watches the same command; `arbiter` lists the run's review-arbiter log.
See [Review a pull request with nobody at the keyboard](guides/autonomous-review.md).

### `review comments`

Comments left on the pull request by other people — and by other bots — are
collected every round and **answered once, at the end**. Not per round: a bot
that replies on every round turns one review thread into six, and the reviewer
reads the noise before the answer. The work happens continuously; the speaking
happens once, after the final round and before the completion gate, so every
reply states a settled outcome rather than an intention.

All three sources are read: inline review comments, review submissions, and
PR-level discussion. **Bot authors are handled identically to humans** — a bot
reviewer is a reviewer. Only our own identity is excluded, and the collector
refuses to run without knowing it, because a set that includes our own replies
would have the reply pass answering itself every round.

Each comment becomes a finding with `source: "external"`. Severity is
**classified, never invented**: a comment on a `CHANGES_REQUESTED` review starts
at `major`, everything else at `minor`, and a comment that cannot be classified
takes the `minor` floor with the reason recorded rather than a guess.

Two rules that are not conveniences:

- **The verifier cannot refute an external finding on its own.** A human asked a
  question; a machine deciding the question was invalid is not an answer. The
  disposition becomes `answered-disagree`, and it still owes a reply.
- **A thread we did not open is never resolved or hidden.** Replying is ours;
  resolving belongs to whoever wrote the comment. Auto-resolving is how a bot
  silences a person.

| Flag | Sub | Description |
|---|---|---|
| `--repo <owner/repo>`, `--pr <n>` | both | The pull request. Required. |
| `--sha <head-sha>` | both | **Required.** On `collect` it is the head the pass READ, written to the record as `collected_sha`; on `reply` it is the head the answers are true of, recorded on every handled comment — and it must BE the pull request's head (equal, or a 7+ character prefix), or the pass is refused. 7–40 hex characters on both. `collect` prints the PR's state and head and warns on a mismatch. |
| `--self <login>` | both | The identity we are acting as. Resolved from `gh api user` when omitted, and **required** with `--fixtures`. On `reply` the login recorded at collection time wins. |
| `--round <n>` | both | The review round. Default `1`. |
| `--out <file>` | collect | Write the external findings (`source: "external"`) as JSON. |
| `--json` | collect | Machine-readable result, including the state that was written. |
| `--outcomes <file\|->` | reply | One disposition and one reply sentence per collected comment. Required — the judgement is the model's; this command enforces the budget, the threading and the once-at-the-end rule. |
| `--final` | reply | Required. Without it the pass refuses: replying per round turns one thread into six. |
| `--review <review-id-or-path>` | reply | The managed review package this pass answers for; its target must be this pull request. Posting requires it or `--result` — a lightweight review is report-only and answers nobody. Not needed with `--dry-run`. |
| `--dry-run` | reply | Print the exact requests; post nothing, write nothing. |
| `--max-replies <n>` | reply | Individual replies before the overflow summary. Default **30**. `0` is legal and means one summary stands for everybody. |
| `--max-sentences <n>` | reply | Sentence budget per reply. Default **2**. Below `1` is refused. |
| `--max-chars <n>` | reply | Character ceiling per reply. Default **600**. Below `1` is refused. |
| `--flow-link <url>` | reply | The flow artifact the overflow summary points at. |
| `--fixtures <dir>` | both | Answer every read from JSON on disk and record writes without sending them. `pull.json` is the pull request (`state`, `merged`, `merged_at`, `head.sha`); without it the state is unknown and `reply` refuses. |
| `--allow-closed-pr` | reply | Post to a closed or merged pull request. Off by default: `reply` refuses a pull request that is not open, and one whose state could not be read. The head must still match `--sha`. |

`collect --sha` is what makes the record **datable**, and the review gate depends
on it: `rounds_collected` is a count, `--round` defaults to `1`, and nothing else
in the record carries a timestamp, so a state file written at the start of round
1 against a pull request nobody had commented on was indistinguishable from one
written after the last round. Comments posted in between were invisible and the
gate completed the flow over them. The gate now compares `collected_sha` with the
PR head and reads a mismatch — or a record with no `collected_sha` — as
*unobserved*.

Replies are **at most two sentences and at most 600 characters**, enforced rather
than advised: the over-long version is not reachable from the function that
produces the reply, and a truncation with no link to point at is refused
outright. Both bounds are needed — a 4,000-character reply with one full stop is
one sentence, and a sentence budget alone waves it through. Whole sentences are
dropped first; a lone sentence over the ceiling is cut at a word boundary, with
an ellipsis and the link. The `Re <url>:` anchor on a top-level reply sits
outside both bounds, because it is an address rather than an explanation.

The sentence counter masks URLs, inline code, markdown link targets and
abbreviations before splitting — but only an abbreviation that is **not
sentence-final**, i.e. one followed by a lowercase word. `etc. Also updated the
docs.` is two sentences; `etc. and the docs.` is one. Masking a sentence-final
abbreviation under-counted, and under-counting is the direction that posts the
wall of text: over-counting only costs a truncation, which is recorded and
carries a link.

Every collected comment ends with exactly one reply and one disposition — silence
is not an acceptable outcome, and neither is answering twice.

**Idempotent across a kill, not just across a clean restart.** The durable record
is written *around* each POST rather than after it: a marker goes down before the
request leaves, and is replaced by the settled entry when it returns. A process
killed in that window leaves a marker saying which reply was in the air, and the
next run resolves it against the pull request itself — the reply is either
visible in the thread, in which case GitHub is the record and the entry is
completed from it, or it is not, in which case it is sent. Writing only after the
post bounds the loss to one comment; it does not close the window.

A record with no `reply_url` is a comment **nobody answered**, and all three
readers agree on that: the collector re-offers it, the completion gate counts it
unanswered, and the reply pass posts it. The pass used to skip on row existence
instead, which put a settled row with no `reply_url` into a state nothing could
clear — offered for ever, never answered, gate violated for good. A row reaching
the pass with no reply is now resolved against the pull request itself before
anything is sent, so the repair cannot answer a reviewer twice. Being past the reply cap
changes how a comment is answered — one summary comment stands for the backlog —
never what was decided about it: each backlogged comment keeps the disposition
the orchestrator reached for it.

The trade-off, stated: a reviewer who comments early waits until the end. That
is deliberate — answering with a work-in-progress state that later changes is
worse. A comment that *blocks* progress rather than reporting a problem is
escalated to the operator immediately instead.

### `review learn`

The join between the comments a pull request collected and this project's own
review skill. Keryx ships the mechanism and no people: **which reviewers teach a
project is a decision that lives in that project**, and what they teach never
travels back into keryx.

```console
$ keryx review learn --pr 412
Created learning proposal: frontend-orders-review-20260830T101500
Skill: frontend/orders-review
Source: .metaproject/data/gdskills/learning-sources/acme__web__412.json
Record: .metaproject/data/gdskills/learning-sources/acme__web__412.md
Authors: dana-reviews
Comments: 4 used, 7 excluded as unconfigured, 0 with no recorded body
Confidence: high
Proposal: .metaproject/data/gdskills/proposals/frontend-orders-review-20260830T101500.json
...
Nothing was written to the skill. Apply with: keryx skills learn apply <path>
```

Configuration is `.metaproject/review-learning.config.json`, and it names the
three things the join needs and nothing else:

```json
{
  "schemaVersion": 1,
  "skill": "frontend/orders-review",
  "repo": "acme/web",
  "authors": ["dana-reviews", "sam-architecture"]
}
```

| Field | Meaning |
|---|---|
| `skill` | `<module>/<skill>` — a project skill under `.metaproject/project-skills/`, registered with `keryx skills create`. |
| `repo` | `owner/repo` whose collected comments teach this skill. |
| `authors` | The GitHub logins whose comments count. Matching is case-insensitive and otherwise exact — a prefix of a configured login is a different person. |

| Flag | Description |
|---|---|
| `--pr <n>` | The pull request to learn from. Its comments must already have been collected. |
| `--reviewer <id>` | Sibling mode (W3): apply an accepted `domain: review-conventions` learned-pattern record to `.metaproject/rules/reviewers/<id>.mdc` instead of the `--pr` path above. `--pr` is not read in this mode. |
| `--dry-run` | Compute the proposal (or, with `--reviewer`, the rendered profile) and write nothing. |
| `--json` | Machine-readable result, including the selection counts. |

**There is no `--authors`, `--skill` or `--repo` flag, deliberately.** A flag
would make the configured list a default, and one invocation could teach a
project from somebody it never named.

**`--reviewer <id>` applies a per-reviewer profile, not a per-skill proposal.**
The source is an accepted `keryx learn` record (`domain: review-conventions`,
`reviewerProfile.reviewerId` set) — a human already ran `keryx learn accept`
on it. This mode writes `.metaproject/rules/reviewers/<id>.mdc` directly: a
semver header comment, the generalized conventions, and a changelog entry.
`<id>` is always the opaque `rv-`-prefixed hash `keryx learn` records —
never the reviewer's literal login, which the rendered file is refused from
ever containing.

**A project with no config file does not learn.** That prints one line and exits
`0`. It is a supported state, not a warning — a tool that warns about the normal
case teaches people to skip warnings. A config that is *present and wrong* is a
different answer and is refused.

**It reads; it never fetches.** The source is the record
`keryx review comments collect` wrote, which carries each comment's author and,
since this command existed, its text. A learning pass that called GitHub again
would be learning from a pull request that has moved on since the round it claims
to describe. Learning a pull request nobody collected is refused rather than
reported as an empty pass.

Two files are written per pull request, under
`.metaproject/data/gdskills/learning-sources/`:

- `<owner>__<repo>__<n>.json` — the lessons, and nothing else. Every string in it
  becomes a candidate lesson, so it carries no prose of its own; a "generated by"
  line in that file would end up in somebody's `SKILL.md`.
- `<owner>__<repo>__<n>.md` — the provenance: which record, which commit it was
  true of, who was configured, and how many comments were excluded. The excluded
  comments are counted there and quoted nowhere.

**The proposal writes nothing.** `keryx skills learn apply` remains the only
writer, and it refuses any target outside `.metaproject/project-skills/` — so a
misconfigured project cannot write learned conventions into the shipped templates
under `src/gdskills/bundled/`. That refusal is in `applyLearningProposal`, not in
this document.

#### Seeding a local skill from conventions you already have

A team that already keeps a review rule — in a personal rules directory, a wiki
page, a `CONVENTIONS.md`, a rule file from an older keryx install — does not have
to wait for a pull request to accumulate one.

**The content comes from your own copy, outside this repository.** Keryx ships no
conventions and keeps none: nothing was migrated into it and nothing can be
recovered from it. Paste from the file you already hold.

```bash
# 1. Create the local skill. It lands under .metaproject/project-skills/,
#    which is the only place a learned lesson may ever be written.
keryx skills create src/features/orders --module frontend --name orders-review

# 2. Paste the conventions you already have into its `## Review Lessons`,
#    `## Review Checklist` and `## Anti-patterns` sections, and record where
#    they came from in `skill-changelog.md`. This step is a copy, by hand, on
#    purpose: keryx will not read a path outside the project to do it for you.

# 3. Name the skill and the reviewers who will keep it current.
cat > .metaproject/review-learning.config.json <<'JSON'
{
  "schemaVersion": 1,
  "skill": "frontend/orders-review",
  "repo": "acme/web",
  "authors": ["dana-reviews"]
}
JSON

# 4. From here the skill maintains itself, one pull request at a time.
keryx review comments collect --repo acme/web --pr 412 --sha "$(git rev-parse HEAD)"
keryx review learn --pr 412
keryx skills learn apply .metaproject/data/gdskills/proposals/<id>.json
```

Point a second project at different reviewers and its skill diverges from the
first. That is the intended behaviour, not drift: there is no single correct
review checklist, and shipping one would mean shipping one team's opinions to
everybody.

### `review scope`

The scope a review is dispatched over, computed rather than eyeballed. Dropping
a lockfile from a review needs no judgement, so it is not left to a model: this
is a pure function of the diff and its configuration, with no model call, no
network, and no filesystem access beyond reading the diff.

It drops generated, lockfile, snapshot, minified, binary and vendored paths;
drops whitespace-only and comment-only hunks; names a file whose content did not
change (a pure rename, a mode change, an empty file) as `no-content-change`; and
narrows what remains to the changed hunks plus a context window (default 20 lines, configurable). Hunk-level
scope is the point rather than a nicety — review comments anchored to a hunk are
acted on several times more often than comments anchored to a whole file.

| Flag | Description |
|---|---|
| `--ref <base>` | Diff against this base instead of the default merge-base. |
| `--diff <file\|->` | Read a unified diff from a file or stdin instead of running git. |
| `--path a,b` | Path mode: scope these paths rather than a diff. |
| `--context <n>` | Context lines kept around each retained hunk. |
| `--json` | Machine-readable scope, including `.files` for reviewer auto-detection. |
| `--scoped-diff` | Emit the retained diff itself, ready to hand to a reviewer. |
| `--reviewers a,b` | Not used for scoping — it is how the cost estimate knows the fan-out. |
| `--append <file>` | Write the scope **and the drop list** into a review package's `scope.md`, replacing a `## Pre-filter scope` block already there rather than adding a second. |

The human-readable output ends with an estimate of what the round will cost,
before any of it is spent:

```text
### Estimated cost

- ≈ 26,655 prompt tokens of scoped diff per reviewer (characters ÷ 4 — an estimate, not a measurement)
- ≈ 106,620 across 4 reviewers, before their own prompts, tools and any verifier wave
```

It multiplies by `--reviewers` because every reviewer receives the scoped diff,
so a per-round figure that ignored the fan-out would understate the one thing
the estimate is printed for. It is labelled an estimate wherever it appears, and
it is deliberately absent from `--json` and `--scoped-diff`: those are read by
programs and by reviewers, and neither is a place for prose about money.

**Every drop is recorded with its reason**, its granularity, and the lines it
covered. A scope that silently truncated would read as "we reviewed everything"
when it did not, which is the failure this command exists to make impossible.

Keep the `--json` output and hand it to `review ingest --scope`: that is the
supported route from the pre-filter to the review record, and unlike `--append`
it does not depend on two commands hitting the same file in the right order.

Deliberately not detected, so the omission is stated rather than implied:
`build/` is reviewed (it is as often hand-written tooling as output), `*.d.ts`
is reviewed, and `package.json` / `go.mod` / `Cargo.toml` are reviewed — those
are dependency *decisions*, which is exactly what a reviewer wants beside the
lockfile churn that is dropped. Comment-only detection covers a fixed set of
extensions; an unrecognised extension is always reviewed, detection switches off
entirely for hunks containing a template literal, triple-quoted string or
heredoc, and a comment carrying a tool directive (`@ts-expect-error`,
`eslint-disable`, `go:build`, `noqa`) is never treated as comment-only, because
it changes behaviour.

**A comment-only block is kept when the repository has a rule about comments.**
The comment-only drop assumes a comment cannot be wrong; a repository that limits
comments (one line at most, no narration, a comment gate) has said otherwise.
`review scope` and `review slice` read `CLAUDE.md`, `AGENTS.md` and
`.metaproject/rules/**` (`.md` and `.mdc`, at most 200 files of 512 KiB each) and
turn `retainCommentBlocks` on when one line both names comments and carries limiting
wording (`limit`, `at most`, `no more than`, `one-line`, `gate`, `forbidden` and the
like); a line that only mentions a comment is not a rule. With it on, a comment-only
block that adds at least one comment line is retained and recorded under `kept` with
the reason `kept:comment-rule` (its path, line range and changed-line count), counted
in `counts.keptByReason` and in `blocksRetained`, not in `blocksDropped` or
`droppedByReason`; `scope.md` lists it under "Kept past a drop rule". A block that
only removes comments is still dropped. The setting itself is `false`, `true`, or a
case-insensitive pattern that the added comment lines must match (a pattern that is
not a valid expression keeps every such block). With no comment rule, or the setting
off, the scope is byte-identical to one built before the option existed: no `kept`
and no `keptByReason`.

### `review floor`

A review asks whether the change is correct. It does not ask whether the change
made the *checks* weaker, and that is a different question: a coverage minimum
moved from 80 to 70, an `it.skip` added to a flaky test, an assertion deleted
from a test that still passes, a `// @ts-expect-error` above the line that would
not compile. Each is individually defensible, each is invisible in a green
suite, and together they are how a suite rots.

This makes those four edits visible **in the diff that introduces them**. Pure,
no model call, over the same scoped regions `review scope` builds.

| Flag | Description |
|---|---|
| `--ref <base>` | Widen the diff to the **merge base** of `HEAD` and this ref. Uncommitted work is still scanned — this adds committed history to the window, it does not replace the working tree with it. Without it, only uncommitted changes are scanned. |
| `--diff <file\|->` | Read a unified diff from a file or stdin instead of running git. |
| `--context <n>` | Context lines around each change, as for `review scope`. Default **20**. |
| `--json` | Machine-readable report: `outcome`, `findings`, `counts.byKind`, and `scanned`. |
| `--report-only` | Print the same report and exit **0**. The adoption path: measure the rate before the guard starts refusing. |

Exit codes, per `rules/core/cli-interface-design.mdc`: **0** clean, **1** a
finding, **2** the guard could not look. A finding is a *question the diff has
not answered*, and a question asked with exit 0 is a question nobody answers —
the same choice `review budget` and `review loop` make. The command does not
claim any finding is wrong; it claims the diff should say why.

**2** is the one a script must not fold into 1. A ref that will not resolve, a
`--diff` file that will not open and a shallow clone with no merge base all mean
the guard never ran, which is not a pass and not a finding. Under `--json` that
answer is *data on stdout*, not prose on stderr:

```json
{ "schemaVersion": 1, "outcome": "cannot-scan", "error": "…" }
```

A clean or finding-bearing run carries `"outcome": "scanned"` alongside its
`scanned` counts, so a reader tells the two apart by a field rather than by
parsing English. Getting the *invocation* wrong — an unknown flag, a `--context`
that is not a number — stays **1**; that is a validation error, not an inability
to tell.

`--ref`, `--base`, `--diff` and `--context` are also refused when their value is
**missing or empty**: `keryx review floor --diff --json`, which is what an
unquoted empty variable expands to in CI, used to read as "no `--diff`", scan the
working tree instead and report `"outcome": "scanned"` with exit **0**. That is
the one answer this command must never give by accident, so a value-taking flag
whose next token is another flag, absent, or empty exits **1** and scans nothing.

In a `--depth 1` clone (which is what `actions/checkout` gives you by default)
`--ref` has no merge base to resolve against. The command says so and names the
fix: `git fetch --unshallow`, or `fetch-depth: 0` on the checkout step.

What each detection requires, because a guard that fires on the repair as well
as the damage gets switched off:

- **Threshold lowered.** The removed and added lines must be identical once
  every number is erased (a trailing **comment** is ignored on both sides, so
  "lower it and explain on the same line" is not an escape), and the identifier
  *directly in front of each moved number* must name a floor (`coverage`,
  `minimum`, `threshold`, `precision`, …) that moved **down**, or a ceiling
  (`max`, `limit`, `timeout`, `retries`, `tolerance`, …) that moved **up**. Only
  that identifier is read, not the whole line: `5.` → `6.` in a renumbered
  markdown list is silent even though the sentence contains the word `allowed`.
  Finding it is a short walk left from the number rather than one token, so a
  type annotation (`const minCoverage: number = 80`), an enclosing key
  (`thresholds: { global: 80 }`) and a constant index (`minScores[0] = 80`) all
  still name their number — but a comma is not an opener, so `f(scores, 80)`
  borrows nothing from `f`. A coverage minimum raised is silent, a timeout
  shortened is silent, and a bare `rows: 50` → `rows: 10` is silent in both
  directions: nothing names it. An unnamed number beside a named one no longer
  silences it, but must move the same way. A
  *ceiling* in resource units (`maxOutputTokens`, `maxRows`) is a budget and is
  silent; a *floor* in the same units (`minItems: 3` → `0`) is a demand removed
  and does fire. Residual noise, accepted: `limit` and `max` are ordinary words,
  so a pagination `limit` raised does fire.
- **Test disabled.** `.skip`, `.only`, `.todo`, `.failing`, vitest's `.skipIf` /
  `.runIf`, `xit`/`xdescribe`, `@pytest.mark.skip`, `t.Skip(` and friends, on an
  **added** line, in statement position, **called**. Chained modifiers are
  allowed on either side of the keyword and may carry a paren-free argument list,
  so `test.concurrent.skip(…)`, `describe.skip.each(table)(…)` and
  `describe.each(cases).skip(…)` all fire; a computed table,
  `describe.each(build(x)).skip(`, does not. `.only` counts: it disables every
  other test in the file. A `.skip` being *removed* never fires, and neither does
  a marker inside a string, mid-expression, or in a sentence that merely mentions
  it — the required `(` is what keeps prose about skipped tests out.
- **Assertion removed.** A count, not a parse: a region of a **test file** that
  ends with fewer assertion-carrying lines than it started with. An assertion
  moved a few lines nets to zero; an assertion *weakened in place*
  (`toBe(3)` → `toBeDefined()`) is invisible, and is stated as invisible rather
  than implied to be covered.
- **Suppression added.** `eslint-disable`, `@ts-expect-error`, `@ts-ignore`,
  `# type: ignore`, `# noqa`, `//nolint`, `@SuppressWarnings`, `#[allow(` and
  the rest — on an added line, after a comment opener, with no quote before it.
  A marker listed in a string array is not a suppression, a suppression being
  *deleted* is not a finding, and a suppression that merely **moved** — removed
  and re-added byte-identical inside the same region — is not "added". That
  forgiveness is counted: each removal pays for exactly one identical addition,
  so a region that deletes one marker and adds three reports two.

It sees only what the pre-filter retained, so a threshold lowered inside a
vendored or generated path is invisible by construction — and it depends on
`review scope` never dropping a comment that carries a tool directive, which is
why that carve-out exists.

### `review layers`, `review chunks` and `review coverage`

A review reads three derived layers besides the diff: the code graph, the wiki and the memory. `keryx review layers refresh --package <dir>` brings them up to date and writes `<dir>/layers.json`; a managed review start, attach or ingest does it for you, and so does any `dispatch-check` or `blast-radius` given `--package`. **It calls no model.** It runs the graph build, `wiki refresh` and `memory index` (without `--embeddings`); `wiki enrich` is the only model step in the wiki and is never run automatically. The wiki refresh is a dry run unless you pass `--write-wiki`. A graph that is intact at the same head is reused and `--force` rebuilds it. A graph that failed at the same head is not rebuilt for 5 minutes (counted from the failure, so polling does not extend it); `--force` or a new head rebuilds it at once. A reader that failed (the wiki, the memory, or the affected-files computation) is reported under `unavailable` in the layers block with its reason, not as an empty result. A `SIGTERM` or `SIGINT` during any phase releases the lock and removes the checkout and the staging directory. One refresh runs per package at a time, and a second one waits for the first for up to 16 minutes.

- The graph is built at the PR head into `<dir>/layers/graph`, in a fresh worktree; the tracked graph artifacts, the working tree and the PR are not touched. `layers.json` records the commit it was built from, and `graph@<sha7> = head` means it equals the PR head.
- The wiki and the memory are read from the project's working copy. `layers.json` marks how far that copy is from the PR head (`differs`, with the commits and wiki/memory paths between).
- `layers status` prints the same lines plus the coverage counts. `layers block --files a,b` prints the bounded, deterministic `layers` block a reviewer payload carries for those files: affected files, symbol neighbours, related tests, wiki pages and memory entries, with a command that fetches whatever was cut.
- Per reviewer run the package records `layersUsed` (`graph`, `wiki`, `memory`, `ctx`), counted from the reviewer's tool-call log, `<input-dir>/tool-calls/<reviewer>.jsonl`, one JSON line per call. A run without a log is `unknown`, never zero, and never blocks `ledger build`, `compare-reference` or `review complete`.

The blast radius keeps at most 40 files per pass; the rest are `dropped`. `review chunks plan` writes `<dir>/chunks.json`, a deterministic split of every dropped file into chunks (at most 40 files and the slice byte cap), each file in exactly one chunk; no dropped files means no plan. Chunks run one at a time through `review-regression` on the middle tier: `chunks next` prints the chunk to dispatch, `chunks record` takes what it returned and applies the retry plan (a failed chunk is retried per the plan, else stays `pending`), and `chunks merge` writes `<dir>/chunk-pass.json` with the state of each chunk and the merged findings (two on the same file and line count once).

What a pass finds is not left in `chunk-pass.json`. `chunks merge` prints each finding (id, severity, `file:line`, chunk) and the line `N chunk-pass findings not in round`, counting the ones `findings.json` does not hold at the same `file:line`; with `--json` the result adds `notInRound`. A pass that found nothing prints exactly the one summary line it always did. `review ingest --review-id <id>` (the id of the package where the chunks ran) reads the live pass and records each finding the report does not already hold as a round finding under the reviewer `review-regression/<chunk>` (the `source` field is an enum, so the origin lives in the reviewer name), with the id `<chunk>-<id>`. The scope-B screen does not apply `outside-set` or `no-link-to-change` to these findings, and says so in `scope.md` and on the terminal (`exempted`); the severity floor still applies, so a minor pass finding is dropped and listed under `rejected`. A major or blocker needs a `class_scope`: the pass's own is kept when it gave a valid one, otherwise the finding carries a placeholder whose `enumeration_method` begins `NOT ENUMERATED` and names the pass, because the pass named one site and did not enumerate the class. Ingesting again does not add a finding twice. `review complete` does not refuse on a pass finding that `findings.json` lacks: it prints a warning naming the count and the ids and writes a `## Chunk pass findings not in the round` section into `report.md`, which a later close removes once the finding is in.

`chunks estimate` states the chunk count, the files, the estimated tokens and cost at the middle tier, and the duration before a run. The default ceiling is **100 passes of 40 files (4,000 files)**. Set `reviewChunks.maxPasses` in `routing.config.json` to change it. Set `reviewChunks.autoApprovePasses` to preapprove a larger number of passes in automatic mode, up to 400. Above the applicable limit, an operator can approve the recorded estimate. The package records the policy decision and any human answer separately in `chunk-estimate.json`.

`review coverage` writes `<dir>/coverage.json` and prints four counts for the changed files and the blast radius together: in scope, covered, covered by a named omission (with the reasons), and uncovered. Every changed file lands in a slice or under a named omission (`undone` for a file a delta changed back, so the whole change no longer touches it), and `coverage.json` lists each omitted file with its reason. **`review complete` refuses while any in-scope file is uncovered**: it names the count, the first files and the command that runs the missing chunks. The only way past is `--waive-coverage "<operator quote>"`, which records the quote, the time and the files not reviewed in the dispatch record and shows the waiver in the report and the panel. The waiver needs an interactive terminal (a command run from a script or an agent is refused), its quote must be at least 8 characters with a letter or digit once the flag text is removed, and the command asks for confirmation in every permission mode. There is no "unchecked remainder" outcome.

In the shell, `/reviews` shows one line per review (`graph@<sha7> = head|differs`, wiki and memory divergence, `layers used n/m`, `unknown k`, `chunks d/t, uncovered u`) in the sidebar and the full lines in the Review depth tab, with `l` (refresh layers) and `c` (run missing chunks) in the modal. `/review layers` prints the same lines.

### `review blast-radius`

`review scope` bounds **the change**, and a review of it answers *is this change
correct?* It does not answer *did this change break something that was working*.
That is a second scope, and it is computed rather than browsed: `gdgraph
affected` walked outward from every changed file, ranked by edge distance, cut at
a depth and a file cap, closest first.

| Flag | Description |
|---|---|
| `--ref <base>` | Take the changed-file list from `git diff --name-only` against this base. A deleted file and the old path of a rename count too: the files that still import them are dependents (`removedFiles` in the record). |
| `--changed a,b` | Use this changed-file list instead of asking git. |
| `--depth <n>` | Edge distance kept. Default **2**. |
| `--max-files <n>` | File cap, closest first. Default **40**. |
| `--no-related-tests` | Skip the naming-related tests of the changed files. |
| `--package <review-dir>` | Read the graph built for that review at its PR head (refreshed first when the package has none), not the working tree's. |
| `--previous <file>` | The previous round's `--json` record; decides whether this round must recompute. |
| `--final` | This is the final round, so recompute regardless of what the changed-file set did. |
| `--json` | Machine-readable record: the set, the drops, the unresolved changed files. |
| `--brief` | The dispatch text a scope-B reviewer is given. |
| `--degradation` | Print the `review-degradation` payload instead of the record: the one-hop importers of the module that holds each changed shared export (and of a barrel that re-exports it), from the code graph, with the cap and the files it dropped stated (the first 20 by name, the rest as a count). A changed file the graph has no node for is listed as unresolved, not as clean. It recomputes from the graph also with `--previous`, never rewrites the package's record, and cannot be combined with `--json`, `--brief` or `--out`. |
| `--degradation-cap <n>` | Cap on the consumers `--degradation` lists: one budget shared by all changed exports, not one per export. Default **40**. |
| `--out <file>` | Write the record. A `.json` path writes the JSON; anything else upserts a `## Blast radius` block. |

The bounds are not a guess. Measured over 80 commits of this repository against a
1,041-node graph: the depth-2 dependent set is a median of 19 files (p90 65),
depth 3 adds eight in the median and doubles the p90, and depth 4 is
indistinguishable from depth 3 because the graph saturates. The 40-file cap fires
on 25% of those commits and removes only hop-2 entries on all but two of them, so
it almost never costs a direct dependent.

**Bounded on purpose.** Reviewing the whole repository every round is
unaffordable *and* harmful — review quality decays as context grows, and an
unbounded second scope makes later rounds worse than earlier ones.

### `review slice`, `review dispatch-check`, `review retry-plan`, `review next`, `review ledger`

A reviewer on a shell host cannot open a path, and one handed the whole diff
spends its rounds reading. These three commands keep each reviewer's input small
enough to finish; none of them calls a model.

`review slice` cuts the diff (a git diff, or `review scope --scoped-diff` output)
into `slice-NN.diff` files of at most `--max-bytes` (default **150000**) and a
`manifest.json` whose `path` values are relative to the manifest. Files of one
directory or module stay together while they fit; a domain over the limit is cut
by file, a file over it by hunk, a hunk over it by line. Data ledgers (csv, tsv,
jsonl, parquet), lockfiles, snapshots, generated files and oversize json are
never sliced: they are listed under `omissions` with their reason and byte count.
`--out` defaults to `.metaproject/data/review/slices`.

The path flags of these three commands (`--out`, `--diff`, `--manifest`, `--state`,
`--result`, `--payload`) must resolve, symlinks followed, inside the project root; a path
outside it is refused before anything is read or written. `-` is standard input where a
flag accepts it (`--diff`, `--payload`, `--result`) and a file name for the others.

| Flag | Description |
|---|---|
| `--ref <base>` / `--diff <file\|->` | Where the diff comes from. Default: `git diff`. |
| `--context <n>` | Context lines kept around a change. |
| `--max-bytes <n>` | Slice ceiling, at least 200. |
| `--wave-bytes <n>` | What one reviewer dispatch may total (default **60000**, never below `--max-bytes`). The manifest records it as `waveBytes`. |
| `--out <dir>` | Where the slices and the manifest are written. Must resolve (symlinks followed) inside the project root. |
| `--json` | Print the manifest plus `dir` and `manifestPath`. |

`review dispatch-check` validates reviewer payloads (one object, an array, or
`{"dispatches": [...]}`) against `reviewer-input.schema.json`. A `diff`-scope
payload must name its `slices` or carry a `diff` that fits, and what it is
assigned must total at most the manifest's wave budget (`--max-bytes` overrides it): a role owning more is dispatched in slice waves, and each wave has to fit the reviewer's child deadline. Codes: `REVIEWER_INPUT_INVALID`,
`REVIEWER_INPUT_NO_SLICE`, `REVIEWER_INPUT_SLICE_UNKNOWN`,
`REVIEWER_INPUT_TOO_LARGE`. Exit 0 ok, 1 refused, 2 payload or manifest
unreadable. The `model` block is closed to unknown keys but declares
everything `review tier --json` prints, including `routed` (a boolean, true when
the routing table made the pick), so the block the generator emits for a routed
pick passes; a `routed` that is not a boolean, or any other unknown `model` key, is
`REVIEWER_INPUT_INVALID`.

`review retry-plan` decides what follows a reviewer result. `--result` is the
reviewer's result JSON, or its saved raw reply (the last `REVIEW_RESULT` block is
read); its `slices` list is what the reviewer covered, written as slice ids or as
objects carrying an `id` (`{"id": "slice-03", "status": "DONE", "coverage": "…"}`).
An object counts as covered only when its `status` is absent or DONE, COMPLETE, COMPLETED,
COVERED or OK (any case); NOT_READ, INCOMPLETE, SKIPPED, PARTIAL or any other status leaves
that slice uncovered, and the plan's reason names those slices with their statuses. An entry
with no usable id covers nothing and is named by count in the plan's reason. An attempt is spent only by
a result that covered no slice the reviewer had not covered before. A reviewer that
makes progress is handed the next wave of the slices still uncovered (decision
`retry`, or `wave` after a finished result with slices still open) and is not
penalised. A result with nothing new covered cuts the open slices in half
(`r<n>-<reviewer>-NN.diff`, appended to the manifest) and halves the wave; two such
results in a row, or six failed rounds in all, are `not-run` and print
`- **Not run:** <reviewer> — <status> after a smaller-slice retry; never counted as a clean pass`.
The dispatch list is the next wave, at most the manifest's wave budget, and
`remaining` counts what is left. `--next-wave` plans the next wave without a result
(`--result` becomes optional) and counts no stall; `--covered a,b` adds slice ids
covered by earlier results. Progress is kept in `retry-state.json` beside the
manifest. `--dry-run` plans without writing; the exit code is 0 for every decision.
Only the operator can accept a smaller set than that, with their own quote at
`review complete`.

`review next --package <review-dir>` answers the same question for the whole package at
once, so the orchestrator runs it after each batch instead of polling `retry-plan` per
reviewer (a Claude Code review of a 151-file PR made 132 such polls, mostly with no
change). It reads the manifest and its routing, `raw/` (every valid reply of each
reviewer), the late results the drivers name and the retry state, and decides every
reviewer with `retry-plan`'s own logic. While dispatches are left and the pull request is
merged or closed, it adds a `notice` line (a field in `--json`). A reviewer's replies are counted in wave order
(the number in `-w<n>`, or the driver's `wave`; the file mtime only orders replies with no
number), so a slice covered in `-w1` stays covered when `-w2` is the newer file, and a
major finding in an older reply still escalates its slice. Files matching `*.prev*.txt`
are saved earlier copies and never take part. A `DONE` or `DONE_WITH_CONCERNS` reply with
no `slices` list is not accepted: it is listed as `rejected` (with the reason, in the text
and in `--json`), its slices stay open and the reviewer is dispatched again; a list that is
present, even an empty one, is read as written. A `needs_context` entry may be a string or
an object (`question`, `text`, `message`, `ask`, `request`, `description` or `id`); either
is an open question. A `retry-state.json` from an older build is read, with missing or
malformed fields ignored. Each dispatch lists the reviewer, `wave` (and `wavesLeft`), the
slice ids and their absolute paths, the `model` the reviewer's driver or last reply
recorded, the `result` path its reply goes to, and a reason: `missing` (no result for
these slices), `retry` (an unfinished result, or questions to answer), `stalled` (nothing
new was covered, so the open slices are re-cut at half the size), `escalated` (a
major-or-worse finding re-opened a light slice deep and the reviewer now owns it). It
prints `done` when nothing is left; a reviewer that is `not-run` is listed, never counted
as a clean pass. What `next` hands out and what `ledger build` and `review readiness` require
come from one rule: a reviewer owes a result when a slice is routed to it, and
`review-regression` also when the package's blast radius holds files, in a light round too.
It is then dispatched without a slice, over the changed files and their dependents, with one
retry. A reviewer with neither owes nothing, so a commit of docs, tests or a lockfile after a
reviewed change does not wait for a review that has nothing to read. Without `--apply` it changes one file only, `tool-calls/wave-events.jsonl`
(below); `--apply` writes what it decided (re-cut slice files, the escalated manifest, the
retry state). A reply it already counted is remembered by hash, so asking again spends no
attempt. `--reviewers a,b` limits the answer; `--json` prints the whole result.

`--run` also dispatches the wave (it implies `--apply`). keryx builds each reviewer input from its driver and the slice
manifest, validates it against `reviewer-input.schema.json`, writes it to `<package>/inputs/<reviewer>-w<n>.json`, fills
each driver's `model` from `review tier`, and runs every reviewer as a read-only `keryx shell --print` child (it gets the reading tools on one list and no other), at most
`maxParallel` at once (`plan.json` `launchOptions.maxParallel`, else the Desktop or session review options, else 10).
Each reply is saved to the driver's `result`: the reviewer's final text, then a `KERYX_USAGE` line with its token use,
which `review ledger build` adds up. A reviewer's session is temporary, so it does not appear among the project's
sessions or on the agent bus. An empty reviewer is retried once after a wait. Rate-limited
reviewers are retried with half as many at once, and once more with half of that; if the provider still refuses, they are
listed in `notRun` and nothing more is asked of it. A
failing reviewer does not stop the others. Then `next` runs again. With `--json`, `--run` prints `{schemaVersion,
package, maxParallel, results, notRun, next}`; each entry of `results` has `reviewer` and `status` (`ok`, `empty`,
`rate_limited` or `failed`). It exits 1 when a reviewer failed, was empty or was rate-limited, or when the plan is not
confirmed; in the last case nothing is spawned. `--run` needs the session model, which `review tier` routes every
reviewer's model from. keryx shell and Desktop name it for the commands they run; from a plain terminal set
`KERYX_SESSION_PROVIDER` and `KERYX_SESSION_MODEL`, otherwise `--run` says so once, spawns nothing and exits 1
(`outcome: "blocked"` with `--json`). When the pull request is already merged or closed, `--run` says so before the
wave, spawns nothing and exits 1 the same way; `--after-merge` runs the wave all the same (a post-merge audit, or an
unattended run). Inside keryx shell the `review_dispatch` tool does the same through `spawn_subagent`; its argument for
that is `after_merge: true`.

A rate-limited reviewer child gives up once its retries of one request would wait longer than 60 seconds in all, and the
wave then retries it as above, each time after the provider's `retry-after` (at most 5 minutes, 30 seconds when it names none).

When the plan covers what is dispatched (`keryx review estimate` asks for no confirmation, or
a confirmation is recorded for this plan) and there is something to dispatch, `next` adds a
line right after the first one: `plan authorized; continue the loop without asking the
operator; stop only for the card list, for plan growth, or on done / Not run`. `--json`
carries the same as `planAuthorized` (`true`, `false` when the plan needs a confirmation it
does not have, `null` when the plan could not be evaluated; it never fails `next`) and
`continue` (`true` only when `planAuthorized` is `true` and `dispatches` is not empty). The
rule that goes with it, for hosts without the shell's closing gate, is in the
`review-orchestrator` skill ("One batch", `SKILL.detail.md` § "Between waves"): while the plan
is authorized the orchestrator asks no "continue?" and does not end its turn between waves.

Every call from the command line appends one JSON line to
`<review-dir>/tool-calls/wave-events.jsonl`: `time`, `event: "next"`, `package`,
`planAuthorized`, `dispatches`, `wave`, `wavesLeft`, `reasons` (`missing`, `retry`, `stalled`,
`escalated`), `notRun`, `blocked`, `done`, `sincePrevMs` and `sinceConfirmMs`. With slices open
under an authorized plan it also measures two gaps and, above a threshold, prints
`gap N min without a launch after the plan was authorized (A|B)` (stderr under `--json`) and
appends `{time, event: "idle", kind, gapMs, since}`: **A** is the time since the newest reply
in `raw/`, **B** the time the first reply after the previous `next` took to arrive. The
thresholds are 10 and 15 minutes; `routing.config.json` `reviewWaves.idleAfterWaveMinutes` and
`reviewWaves.idleWaveReplyMinutes` change them. A gap does not say why the round waited: an
operator card looks the same. The journal holds numbers, flags, reviewer names and the package
path, never diff text or findings; it is evidence for the round summary and is never read to
decide anything, so deleting it breaks nothing. A failed write prints one warning and changes
neither the output nor the exit code. `keryx review status` and `report-parity` print
`Gaps without a launch after the plan was authorized: N, longest M min (waits for operator
cards are possible)` from the `idle` events, and the TUI review panel and sidebar show the
same line; it is never a parity warning and never blocks `complete`.

Replies are read leniently where the strict rules found nothing: a fenced ```` ```json ````
block, a bare object with prose before or after it, a JSON array of one reviewer's results
(one per wave, merged: least finished status, union of slices and findings) and an object
wrapped in `result`, `review_result`, `output`, `response` or `data`. A reply that holds
several reviewers' results, disagreeing statuses, or a cut-off result is still refused, and
the message names what is missing (`reviewer`, `status`, `slices`, `findings`).

`NEEDS_CONTEXT` (or any result with an open `needs_context` list) is not a finished
scope either. It prints decision `context` with the questions: answer them and
re-dispatch the uncovered slices. Asking again with nothing new covered is `not-run`.
One refill is the contract: a second `NEEDS_CONTEXT` from the same role is `not-run`
whatever it covered, with the reason `layout: no engine` for `review-layout` (it needs
a browser) and `no engine` for any other role, and the report line
`- **Not run:** <reviewer> — <reason>; it asked for context twice and the host could not supply it, never counted as a clean pass`.
On a shell host the main session runs the browser measurements before it dispatches
`review-layout` and passes them as `context_files`, so the first answer already has them.

`review ledger build <input-dir> [--package <review-dir>]` writes the
`research.json` that `review ingest --research` and `review complete` demand, from
files only: `raw/*.txt` (reviewer replies), `drivers/*.json`, `slices/manifest.json`
and `slices/retry-state.json` in the input directory, and `scope-files.json`,
`findings.json` in the package. The latest result of each required reviewer decides.
`DONE` / `DONE_WITH_CONCERNS` with no open `needs_context`, and every slice its path
gate requires covered by its dispatched payloads, is a complete source-only run
(`executionRequired: false`, with the reason). Anything else — `NEEDS_CONTEXT`,
`BLOCKED`, `INCOMPLETE`, missing slices, no result, a retry-state `not-run` — stays
`incomplete` or `not-run`: the builder never declares a reviewer complete on its own
word. Each raw finding becomes an obligation that is closed only by a matching
canonical finding (same reviewer and id) or by a `--dispositions` entry
`{id, status: finding|refuted|out-of-scope|narrowed, evidence, reason, finding?, remains?}`; otherwise it
stays `unresolved`. The file is a JSON array, or an object holding one under `dispositions`,
`items`, `results`, `data`, `entries` or `obligations` (wrappers may nest); a row with no `id`,
a `status` that closes nothing, or `narrowed` without `remains` refuses the whole build with the
list of bad rows. A reviewer's `follow_ups` (strings in its result) and each
`Parent follow-up: <text>` line after its last `REVIEW_RESULT` block are work handed
back to the parent: each becomes an obligation `<reviewer>:fu<n>` that stays `unresolved`, and
is a gap, until a `--dispositions` entry closes it (`narrowed` needs `remains`); a
quoted line before the block is not read. `status` and `report-parity` list the open
ones. The ledger's `dispatch` carries `roles`, the roles added after the original
roster that this version knows (today `review-pr-contract`); `review complete` binds a
round to them only when the stamp is present. `scopeReviewed` and `rawReconciled` are true only when
established. The command prints `READY`, or `NOT READY` with every gap and its next
step (the exact `retry-plan --next-wave` command with the waves left, the uncovered slices, the disposition to add),
using the gate's own validators; exit 1 when not ready, so
`ledger build && ingest --research` stops. Flags: `--package`, `--mode all|diff`,
`--findings`, `--dispositions` (default: the obligations already in `research.json`),
`--out` (default `<package>/research.json`), `--dry-run`, `--json`.

`drivers/<reviewer>.json` records one dispatch:
`{"reviewer", "slices": [...], "result": "raw/<reviewer>.txt", "definition": "<path of the reviewer's SKILL.md>", "model": "<model id>"}`.
`review slice --package <review-dir>` writes one such file per reviewer and wave,
`drivers/<reviewer>-w<n>.json`, with `slices` (ids), `slicePaths` (`{id, path, bytes}`, the
path absolute), `wave`, `waves` and `result` (`raw/<reviewer>-w<n>.txt`); the dispatcher
adds `model`, which a re-slice keeps. `model` (or the model in a reviewer's own result) is
recorded on the reviewer's run in `research.json` and listed by `ledger build`
(`models: review-logic <id>`); a reviewer with none reads `model not recorded`.
Token spend per dispatch: a raw result may end with one line
`KERYX_USAGE {"tokens_in":N,"tokens_out":M,"model":"<id>","by":"host"}`. keryx shell's
`spawn_subagent` appends it to the `save_result_to` file itself; a host that saves the reply on
its own (Claude Code, Codex) appends it, with `"by":"host"`, from the token counts its own agent
result reports. A reviewer's result object may carry the same `usage` object instead; the line
wins. Counts without the host's mark (a reviewer's own line, the result object's `usage`) are
counted as stated by the reviewer, not measured, and the total says how many. When a retry
writes to the same file, every earlier dispatch's usage is kept as a `KERYX_USAGE_OTHER {…}`
line and counted as its own dispatch. A dispatch that did not finish (stopped, timed out, refused
for load, failed, or empty) is saved with its line marked `"incomplete":true`: it never replaces
a complete earlier result, a later partial with text replaces an earlier partial, and one with no
text keeps the earlier text. The lines are not part of the reply: they never make an empty
reply non-empty. A reviewer that could not read a mandatory input says so in its result's
`inputs_unreadable` array (e.g. `["pr_context"]`), which makes the run incomplete; its prose is
never read for this. `ledger build` records each run's `usage` (summed over its waves, with the
count of waves that reported none, or `"unknown"`) and the round's total as `research.json`
`usage` (`dispatches`, `known`, `unknown`, `tokens_in`, `tokens_out`); it prints
`token spend: …`, and `review ingest --research` adds a `## Token spend` section to report.md.
A dispatch without usage is counted unknown, never as 0.
The rule file is taken from `definition`, or from a `skill_path` at the top level or
inside a `payload` object, whichever names a file that exists; a reviewer with none
stays a named gap (`no resolved rule file`). Only reviewer replies belong in `raw/`.
A file there with no `REVIEW_RESULT` block, that no driver names as its `result`, and
whose name does not start with a dispatched or required reviewer's id is not a reply:
the ledger lists it under `ignored` as `set aside: …`, records it in `setAside` in
`research.json`, and leaves it where it is, never deleting it. A driver's `slices` is
the list of slices handed to the reviewer, so a `status` on one of its entries is not
read; an entry with no usable id there is reported as a gap by count, and none of that
dispatch's slices counts as handed out until it is fixed. A file that holds a `REVIEW_RESULT` block, or is named by a driver, still
has to be reconciled.

**The set is under regression check, not under review**, and that is refused in
code rather than discouraged in prose. Three rules, and every one of them is a
fact about the claim rather than about who made it: `outside-set` (the file is in
neither the computed set nor the changed set), `non-regression-severity` (below
the `major` floor — under the canonical rubric `minor` states that the code
behaves correctly and `info` names neither a trigger nor an outcome), and
`no-link-to-change` (nothing in the finding, its anchor included, names a changed
file, module or symbol). There is deliberately **no rule that reads the
reviewer's name**: one existed, and because it ran after the severity floor it
could only ever refuse `major` and `blocker` findings — including a genuine
broken-build regression, on the grounds that the reviewer who spotted it usually
asks a different question. Rejections are recorded with their reason, never
deleted.

**Every file the cap removed is recorded**, with its hop and its dependency path
back to the change. A truncation nobody can see reads afterwards as "we checked
everything".

**An empty radius is not a clean one.** The graph indexes code, so a changed
Markdown, JSON or shell file has no dependents to walk; those are reported under
`unresolved` with the reason, because "the graph could not answer" and "nothing
depends on this" are different facts. Runtime edges — a spawned process, a file
one module writes and another reads, a string-keyed registry — are invisible to
it, and so is the reverse direction: `affected` walks dependents, not
dependencies.

Requires a built graph; run `keryx gdgraph build` first. An absent graph is
refused rather than reported as an empty radius.

### Caps: findings, spend, concurrency

Nothing in the review pipeline was capped: `budget.max_findings` was required by
the schema with no default anywhere, there was no cost ceiling, and reviewers
were dispatched in parallel with no wave size while `review-orchestrator` itself
runs inline in the main session, next to the subagents that session has already
dispatched.

The defaults are in code (`src/review/caps.ts`), so a caller that says nothing
still gets a bound.

| Cap | Default | Flag | What it does |
|---|---|---|---|
| Findings | **10 per reviewer**, blockers exempt | `--max-findings <n>` | Truncates a reviewer's ordinary findings. `blocker` and `blocking_merge` findings are exempt and do not consume the budget. |
| Spend | **3.00 USD** per round | `--spent <usd>`, `--spend-ceiling <usd>` | Stops and asks rather than proceeding. |
| Concurrency | Waves split by diff domain (logic and security, then frontend and backend, then style and tests); **10** reviewers at most per wave for `--all` and a full review | `--parallel <n>`, `--outstanding <n>` | Splits the reviewer set into dispatch waves. A reviewer that returns `STATUS: RATE_LIMITED` halves the wave, is requeued and waits out `retry-after` (at most 300 seconds); after two halvings the round is `BLOCKED rate_limited` and names the queue left. |

**Every cap records what it dropped**, in the package's `scope.md` under
`## Caps` and on the terminal — a count, and for the findings cap the id of every
truncated finding. A cap that truncates in silence reads as "there was nothing
more". A cap that did not run prints `not recorded`, never `0`: "dropped nothing"
and "never ran" are different facts.

The findings cap runs over the reported findings only, never over the dismissal
records reaching the package through `--refuted` or through a `refuted` verdict.
Those are the record of what was raised and then dismissed; truncating them would
rebuild a corpus of triage survivors, which measures 100% precision whatever the
reviewers got right.

**The spend cap is currency, not tokens.** A token count is not comparable across
models — the same 200k tokens differ by more than an order of magnitude in cost
between the cheapest and the most capable model in one vendor's line-up — so a
token ceiling is either inert or ruinous depending on an unrecorded model choice.
Currency is the unit the decision is made in and the unit the operator's budget
is denominated in, and token counts convert to it while the reverse does not.
3.00 USD follows SWE-agent's $3/instance cap; a keryx review round is one target
and one reviewer fan-out, the analogue of one instance.

**The concurrency cap does not bind the session's total on its own, and says so.**
keryx is a CLI invoked once per command: it cannot observe the subagents the main
session still has running, and there is no lease between them and this dispatch.
`--outstanding <n>` is the main session declaring how many it has running, which
shrinks the effective wave; it is a declaration, not an observation, and nothing
verifies it. The record therefore
carries `holds_across_nesting: yes (against the declared count)` or `no`, rather
than implying a guarantee that does not exist.

### `review ci-triage`

Advisory-only triage for a failed CI run's job(s): flaky, infra, or real
regression, scored by Jev (TypeSafe System One) over a redacted, bounded
excerpt of the job's own log **plus a small block of deterministic signals**
computed before Jev is ever asked. Flow 306 (Jev client, opt-in gate,
advisory rendering); flow 307 (signals, every-failed-job default, the
evaluation harness, this section's measured-accuracy numbers).

```bash
keryx review ci-triage --run 36095133327 --json
```

| Flag | Description |
|---|---|
| `--run <id>` | Required (unless `--eval`). The CI run id (e.g. a GitHub Actions run id). |
| `--job <name>` | Narrows to one of the run's jobs (reaches it directly even when it is beyond the `MAX_JOBS_TRIAGED` cap below). Omitted, **every job whose conclusion is `failure` is triaged**, up to the cap — one verdict each. |
| `--test <name>` | Override the failing test name instead of the best-effort extraction from the log excerpt. Only applied when exactly one job is in scope. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter; omitted, `gh` resolves the repository from the current checkout. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers BOTH the CI read and the Jev call from files on disk (`ci-run-info.json`, `ci-failed-log.txt`, optional `ci-history.json`, `ci-attempts.json`, `ci-changed-files.json`, `ci-runs-by-head-sha.json`, `ci-related-runs.json`, `jev-response.json`) — no real `gh` call, no real network call. |
| `--json` | Prints `{results, notTriaged}`: `results` is an array, one entry per triaged job, each `{runId, job, testName, verdict, usage}`; `notTriaged` names any failed jobs beyond the `MAX_JOBS_TRIAGED` cap (empty when nothing was skipped). |
| `--eval <file>` | Replays a labelled evaluation manifest (JSON, `{cases: [{id, runId, job, truth, fixturesDir}]}`) and reports **before** (flow 306: log only) and **after** (flow 307: log + signals) accuracy and cost, plus a per-case line. Offline (fixtures) by default. See below. |
| `--live` | Only with `--eval`: replay against the real `gh`/Jev instead of each case's `fixturesDir` — the opt-in gate and credential check both apply, same as a plain `--run`. |

**A bounded number of jobs per run (flow 307 review, `MAX_JOBS_TRIAGED = 10`).**
Without `--job`, at most 10 failed jobs of one run are triaged — each job costs
one Jev call and (with signals) a bounded number of extra `gh` reads, so an
unbounded number of failed jobs no longer means an unbounded number of calls.
Jobs beyond the cap are listed rather than silently triaged or silently
dropped: `notTriaged` in the `--json` output, and a
`not triaged (cap 10; use --job)` line in the text output. `--job <name>`
still reaches any one of them directly. The failed-step log and the
run-level signals (`priorAttempts`/`changedFiles`/`runsForHeadSha`) are each
read once per run and reused across every job triaged, rather than
re-fetched per job.

### `review jev-risk`

An ADDITIONAL orchestrator reviewer — never replacing any other —
that builds a RISK MAP of the diff: for every changed hunk, keryx computes
deterministic facts first (a path class — auth/permissions, crypto,
migrations, schema, public API, config, concurrency primitives, IO —
exported symbols touched, lines changed, and whether a test file elsewhere
in the diff touches the same module), then asks Jev one `noul` per risk
dimension (security-sensitive, data/migration, public-API/contract change,
concurrency, error-handling). Jev supplies only five probabilities per hunk;
keryx ranks and writes every word of every finding. Dispatched by
`review-orchestrator` itself (Wave B), as a CLI call rather than an LLM
sub-agent — `keryx review reviewers --json` marks it `"engine": "jev"`.

```bash
keryx review jev-risk --scope scope.json --json
keryx review jev-risk --pr 712 --repo MrCipherSmith/keryx --json
```

| Flag | Description |
|---|---|
| `--diff <ref>` \| `--pr <n>` \| `--scope <scope.json>` | Exactly one is required. `--scope` takes the whole `keryx review scope --json` document (the same file every other reviewer's dispatch reads). `--diff`/`--pr` build the scope themselves via `buildReviewScope`. |
| `--max-calls <n>` | Caps how many `(hunk, risk dimension)` pairs are scored, default 150 (five dimensions x 30 hunks). Regions are scored in diff order; anything beyond the cap is reported skipped, never silently. |
| `--threshold <0..1>` | Below this combined-risk probability a hunk produces neither a finding nor a routing hint. Default `0.7`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`) and every Jev call (`jev-responses.json`, a JSON array consumed in call order) from files on disk — no real `gh` call, no real network. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-risk"`, `summary`, `findings`, `stats`, plus `ranked`, `routingHints`, `tokens`/`selection`) conforming to `reviewer-finding.schema.json`. |

**A finding fires only above threshold AND with no nearby test** — the same
fail-toward-silence discipline `review conform`'s hunk-kind clauses use,
applied to a different fact. Severity is capped at `info`/`minor`: this
flags attention, it never asserts a defect. **`routingHints`** additionally
lists hunks above threshold whose security or concurrency dimension crossed
it, each naming a `suggestedReviewer`
(`review-security-code`/`review-highload`) — the orchestrator's own signal
to dispatch a specialist even when the hunk's path alone would not have
triggered it (see `review-orchestrator/SKILL.md`'s "CLI-engine reviewers"
section).

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.risk: true` in `.metaproject/tasks.config.json`.
Every hunk sent to Jev is redacted first (`src/security/service.ts`), the
same floor `review conform`/`review ci-triage` already apply. With the
setting off, or with no OpenRouter credential, the command refuses before
any read and makes no network call.

The `/risk` slash command runs the same check over the working diff and
prints the ranked map, any routing hints, and any findings into the
transcript.

### `review jev-scenarios`

An ADDITIONAL orchestrator reviewer — never replacing any other —
that performs a FUNCTIONAL review: which user scenarios a PR likely changes.
Scenarios are gathered deterministically from three sources — gdwiki
`user-scenario` pages (`.metaproject/wiki/user-scenarios/**`), PRD
requirement/scenario sections (`docs/requirements/**`), and README/docs "how
to" sections (`README.md`, `docs/docs/**`) — each already carrying the code
it links to. For each scenario whose linked code the diff touches (a fact),
Jev answers one `noul`: "does this change alter this scenario's behaviour?".
Jev supplies only that probability; keryx writes every word of every
finding. Dispatched by `review-orchestrator` itself (Wave B), as a CLI call
rather than an LLM sub-agent — `keryx review reviewers --json` marks it
`"engine": "jev"`.

```bash
keryx review jev-scenarios --scope scope.json --json
keryx review jev-scenarios --pr 712 --repo MrCipherSmith/keryx --json
```

| Flag | Description |
|---|---|
| `--diff <ref>` \| `--pr <n>` \| `--scope <scope.json>` | Exactly one is required. `--scope` takes the whole `keryx review scope --json` document — only its `files` array is read (the full changed-file list, for the "touched link" fact). `--diff`/`--pr` build that list themselves via `buildReviewScope`. |
| `--max-calls <n>` | Caps how many scenarios (each with at least one touched link) are checked, default 150. Selection is a deterministic (by scenario id) prefix; anything beyond the cap is reported skipped. |
| `--threshold <0..1>` | Below this Jev probability a scenario is neither on the manual-check list nor a finding candidate. Default `0.5`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`) and every Jev call (`jev-responses.json`) from files on disk — no real `gh` call, no real network. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-scenarios"`, `summary`, `findings`, `stats`, plus `checklist`, `tokens`/`selection`/`scenarioSources`) conforming to `reviewer-finding.schema.json`. |

**Two separate outputs, not one.** `checklist` is every likely-affected
scenario at/above threshold, ranked, with its touched links as evidence — a
manual-verification list for a human to walk, regardless of whether it
produced a finding. `findings` is the narrower `minor`-severity subset: a
likely-affected scenario with **no test in the diff covering it** (a fact).

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.scenarios: true` in
`.metaproject/tasks.config.json`. Every scenario's text sent to Jev is
redacted first (`src/security/service.ts`). With the setting off, or with no
OpenRouter credential, the command refuses before any read and makes no
network call.

The `/scenarios` slash command runs the same check over the working diff and
prints the manual-check list and any findings into the transcript.

### `review jev-docs`

An ADDITIONAL orchestrator reviewer — never replacing any other —
that finds documentation sections that went STALE because of a diff. The
default doc corpus is USER-FACING documentation only: `docs/**`, the root
`README*` (never `CHANGELOG*`), and gdwiki pages (`.metaproject/wiki/**`) —
`.metaproject/skills/**`/`.metaproject/rules/**`/`rules/**` are excluded by
default (`--include <glob>`, repeatable, widens the corpus back out).
Sections are linked to code DETERMINISTICALLY (an explicit path, a
backtick-quoted symbol that appears in one of the diff's own hunks, or a
`keryx <verb>` invocation whose command file the diff changed); only a
section linked to code the diff CHANGES, and that the diff does not itself
edit, is a candidate. Candidates are RANKED by link strength — path mention
> symbol mention > verb mention; more distinct links to changed code within
the same kind rank higher — never alphabetically, then asked one Jev `noul`
"is this section now inaccurate?" question per selected section, up to
`--max-calls` (default 30) and 8 per doc file. A CLI flag renamed or removed
in the diff but still mentioned by an untouched section is flagged with NO
Jev call at all. Like `review jev-rules`, this is dispatched by
`review-orchestrator` itself (Wave B), as a CLI call rather than an LLM
sub-agent — `keryx review reviewers --json` marks it `"engine": "jev"`.

```bash
keryx review jev-docs --diff HEAD~1 --json
keryx review jev-docs --pr 712 --repo MrCipherSmith/keryx --max-calls 20 --json
keryx review jev-docs --diff HEAD~1 --include ".metaproject/skills/**" --json
```

| Flag | Description |
|---|---|
| `--diff <ref>` \| `--pr <n>` | Exactly one is required. |
| `--max-calls <n>` | Caps how many linked sections are scored by Jev, default 30, plus a fixed cap of 8 per doc file so one large file cannot fill the whole budget. Anything beyond either cap is reported dropped (`selection.droppedSections`), never silently. The deterministic flag check runs regardless of this cap. |
| `--threshold <0..1>` | Below this Jev probability a section is not reported. Default `0.5`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--include <glob>` | Repeatable. Widens the default user-facing-only doc corpus (`docs/**`, `README*`, `.metaproject/wiki/**`) back out — e.g. `--include ".metaproject/skills/**"` to also score skill/rule prose. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`) and every Jev call (`jev-responses.json`) from files on disk — no real `gh` call, no real network. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-docs"`, `summary`, `findings`, `stats`, plus `tokens`/`selection`, including `selection.rankingBasis`) conforming to `reviewer-finding.schema.json`. |

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.docs: true` in `.metaproject/tasks.config.json`.
Every doc-section excerpt and hunk sent to Jev is redacted first
(`src/security/service.ts`). With the setting off, or with no OpenRouter
credential, the command refuses before any doc read and makes no network
call.

### `review jev-comments`

An ADDITIONAL orchestrator reviewer — never replacing any other,
and never posting or resolving anything — that checks whether open PR review
comments were ADDRESSED. Comments come from the EXISTING ledger
(`.metaproject/reviews/pr-comments/*.json`, written by `keryx review comments
collect`); this command never re-collects from GitHub. Per open comment it
computes deterministic facts (commits after the comment touching its file,
the thread's resolved flag — best-effort via one read-only GraphQL query,
`"unknown"` on any failure — and its replies already on the ledger), then
asks Jev exactly one `choice` question among `resolved-by-fix` /
`still-open` / `not-actionable` / `needs-escalation`. Only `still-open`
(severity `minor`) and `needs-escalation` (severity `major`) produce
findings. Every comment's choice is also written to an advisory-label cache
that `keryx review comments reply` prints, informationally, next to its own
output — it never changes what that command sends.

```bash
keryx review jev-comments --pr 712 --repo MrCipherSmith/keryx --json
```

| Flag | Description |
|---|---|
| `--pr <n>` | Required. |
| `--repo <owner/repo>` | Required — identifies both the ledger file and the live `gh` adapter. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`), the commit/thread-resolution facts (`git-facts.json`), and every Jev call (`jev-responses.json`) from files on disk — no real `gh`/`git` call, no real network. The ledger itself is always read from the real project directory; fixtures never replace it. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-comments"`, `summary`, `findings`, `stats`, plus `tokens`/`openComments`) conforming to `reviewer-finding.schema.json`. |

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.comments: true` in
`.metaproject/tasks.config.json`. Every comment body, reply, and hunk sent to
Jev is redacted first (`src/security/service.ts`). With the setting off, with
no OpenRouter credential, or with no comment ledger yet collected for
`--repo`/`--pr`, the command refuses before any read and makes no network
call.

### `review jev-contract`

An ADDITIONAL orchestrator reviewer — never replacing any other —
that checks a PR DESCRIPTION's own CLAIMS, and (when a flow is linked) that
flow's FROZEN acceptance criteria, against the diff. Claims are extracted
deterministically from the description: every bullet/numbered-list item, plus
every prose sentence carrying a verb cue (adds, fixes, removes, "does not
change", tests). For each claim, keryx computes deterministic facts FIRST —
named files/symbols/flags present in the diff, test files touched (for a
"tests added" claim), exported-symbol changes anywhere in the diff (for a "no
API change" claim) — then asks Jev exactly one `noul`: "does the diff support
this claim?". A claim the facts CONTRADICT (e.g. "no API change" with an
exported symbol touched) is `major`, with `class_scope`, regardless of the
`noul` answer; an unsupported claim below threshold is `minor`. The linked-flow
track reuses flow 328's `check-ac.ts` wholesale (via `runCheckAc`) — no
criterion-checking logic is reimplemented. Like `review jev-risk`, this is
dispatched by `review-orchestrator` itself (Wave B), as a CLI call rather than
an LLM sub-agent — `keryx review reviewers --json` marks it `"engine": "jev"`.
When the opt-in is on, it replaces the orchestrator's by-eye Stage 1
"description vs diff" judgement; the by-eye check is the fallback when it is
off.

```bash
keryx review jev-contract --pr 712 --repo MrCipherSmith/keryx --json
keryx review jev-contract --pr 712 --flow 335 --repo MrCipherSmith/keryx --json
keryx review jev-contract --diff HEAD~1 --json
```

| Flag | Description |
|---|---|
| `--diff <ref>` \| `--pr <n>` | Exactly one is required. `--diff` has no PR description, so the claims track reports zero claims. |
| `--flow <id>` | Optional. When given, that flow's frozen acceptance criteria are checked against the same diff, reusing `keryx flow check-ac`'s own pipeline. |
| `--max-calls <n>` | Caps how many claims are scored by Jev, default 30. Anything beyond is reported dropped (`budget.claimsSkipped`), never silently. |
| `--threshold <0..1>` | Below this Jev probability an unsupported claim is reported. Default `0.5`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`) and every Jev call (`jev-responses.json`) from files on disk — no real `gh` call, no real network. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-contract"`, `summary`, `findings`, `stats`, plus `claims`, `budget`, `tokens`, and — when `--flow` was given — `acCheck`) conforming to `reviewer-finding.schema.json`. |

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.contract: true` in
`.metaproject/tasks.config.json`. Every claim and matched hunk sent to Jev is
redacted first (`src/security/service.ts`). With the setting off, or with no
OpenRouter credential, the command refuses before any read and makes no
network call.

The `/contract` slash command runs the same claim check over the working diff
(no PR description, so zero claims) and prints the result into the
transcript.

### `review jev-triage`

An ADVISORY, ANNOTATE-ONLY pass the orchestrator runs over a review
package's CONSOLIDATED findings, after the Sub-Agent Report Quality Gate and
before Wave C verification (`review-orchestrator/SKILL.md`). It never drops
or demotes a finding by itself — every field it produces is an annotation.
Three tracks, one Jev `noul` per item:

- **Severity calibration**: for every blocker/major finding, does it name a
  concrete trigger AND a concrete observable outcome — the orchestrator's own
  canonical `major`/`minor`/`info` boundary test? Recorded as `severity_check:
  {p, flagged}` (`flagged` is `p < threshold`, default `0.4`) — never an
  auto-demotion.
- **Duplicate-merge candidates**: pairs built deterministically, never a
  blind scan — only findings sharing a file, with overlapping line ranges, or
  with overlapping quotes. One noul per pair: same underlying defect at the
  same site? Recorded as `merge_candidates` with `p` — nothing is ever
  silently merged.
- **Verifier queue order**: one noul per finding — does the evidence
  plausibly follow from the quoted code? Recorded as `verify_order`, sorted
  lowest-plausibility-first. Prioritisation only; never skips verification.

`status` is `DONE_WITH_CONCERNS` — never `DONE` — when any `severity_check` is
`flagged` OR any `merge_candidates` pair scores `p >= 0.5`
(`LIKELY_DUPLICATE_THRESHOLD`, `src/commands/review-jev-triage.ts`). Live-check
calibration found same-file pairs that were NOT duplicates scoring around
0.6, so a merge candidate above the threshold is a prompt to look, never a
merge — the status flip is a nudge to read the pair, not a verdict that the
findings are duplicates.

```bash
keryx review jev-triage --report .metaproject/flows/327-*/reviews/327-r01 --json
keryx review jev-triage --report ./findings.json --max-calls 20 --json
```

| Flag | Description |
|---|---|
| `--report <dir\|findings.json>` | Required. A review package directory (its `findings.json` is read) or a bare findings JSON file/array. Always read from the real project directory — `--fixtures` never stands in for it. |
| `--max-calls <n>` | Caps how many items (across all three tracks, severity first) are scored by Jev, default 30. Anything beyond is reported dropped (`budget.itemsSkipped`), never silently. |
| `--threshold <0..1>` | Below this Jev probability a severity check is `flagged`. Default `0.4`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers every Jev call (`jev-responses.json`) from a file on disk — no real network call. |
| `--json` | Prints `{status, reviewer: "review-jev-triage", summary, annotations: {severity_check, merge_candidates, verify_order}, budget, tokens}`. |

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.triage: true` in `.metaproject/tasks.config.json`.
Every finding's `problem`/`evidence`/`quote` sent to Jev is redacted first
(`src/security/service.ts`). Batches stay conservative — at most 40% of the
64k token budget and at most 3 items per batch, with a real vendor
`max_tokens_exceeded` (HTTP 400) retried once, split in half. With the
setting off, or with no OpenRouter credential, the command refuses before any
read and makes no network call.

The `/triage` slash command runs the same triage over the latest review
package in the current flow and prints the annotations into the transcript.

### `review jev-select`

An ADVISORY, pre-dispatch filter — not itself a reviewer, and it
never produces a `findings` array — over the candidate reviewer set
`review-orchestrator` is about to dispatch. For each candidate (bundled +
project reviewers, the same source `keryx review reviewers --json` reads), it
asks Jev one `noul`: given a compact diff summary (changed paths, file types,
a sample of hunks trimmed to budget) and the reviewer's own routing
description, is this reviewer applicable to this diff / likely to find
something? Reviewer (sub-agent) SELECTION is the cost lever a live benchmark
named as most promising and, unlike CI triage or review-jev-risk/contract/
rules, it has **not** been measured yet — so the policy is deliberately
recall-first: a candidate is skipped only when its probability is *below*
`review.jev.select_skip_below` (default `0.15`), the Wave A core safety set
(`review-logic`, `review-architecture`, `review-security-code`,
`review-highload`) is never skipped whatever Jev answers, and any error — no
opt-in, no credential, a failed call — keeps EVERY remaining candidate rather
than dropping one. See `docs/docs/jev-in-review.md` for the full numbers.

```bash
keryx review jev-select --ref main --json
keryx review jev-select --diff pr.diff --json
echo "$DIFF" | keryx review jev-select --diff - --json
```

| Flag | Description |
|---|---|
| `--diff <file>` \| `-` \| `--ref <base>` | Exactly one is required. `--diff` reads a unified diff from a file or stdin; `--ref` runs `git diff <base>` itself. |
| `--reviewers <file>` \| `-` | Overrides the candidate set with a prior `keryx review reviewers --json` capture (or an array of `{id, description}`), instead of re-reading the installed tree. |
| `--skip-below <0..1>` | Overrides `review.jev.select_skip_below` for this run. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers every Jev call (`jev-responses.json`) and, optionally, the candidate set (`reviewers.json`) from files on disk — no real network call, and the opt-in/credential gates are bypassed (same convention as every other `review jev-*` command's `--fixtures`). |
| `--out <path>` | Writes the decisions into `path` — a `.json` file gets `{decisions, skipBelow, summary}`; anything else gets a `## Jev reviewer selection (advisory)` markdown block upserted (replacing any earlier one, never appending a second). |
| `--json` | Prints `{decisions: [{reviewer, probability, decision: "keep"\|"skip", reason}], skipBelow, summary, target}`. |

**Opt-in with `review.jev.select: true`, and it FAILS OPEN — the one
`review.jev.*` gate that does not refuse.** With the opt-in off, no
credential, or any Jev call failing partway through a batch, every candidate
is decided `keep` with a reason saying why, and the command still exits `0`.
An unmeasured lever must never cost reviewer coverage on its own account.
`review-orchestrator` (Step 5c) records every decision in the report's scope
section, including the skips, so a later round can check whether a skipped
reviewer's domain surfaced a real finding anyway.

### `review jev-profile`

The recommended-profile helper: every `review.jev.*` key this
benchmark produced a verdict for, in one place, next to the project's current
value — so a project does not have to read multiple flow journals to know
which Jev review steps are worth turning on.

```bash
keryx review jev-profile show
keryx review jev-profile --apply recommended
keryx review jev-profile --apply recommended --json
```

| Flag | Description |
|---|---|
| `show` (bare, or `--apply show`) | Prints the current `review.jev.*` state next to each key's measured verdict. Never writes. |
| `--apply recommended` | Merge-writes the recommended profile into `.metaproject/tasks.config.json`: `ci_triage: true`, `select: true`, `edit_guard: true` (read by the separate `keryx review jev-edit-guard` feature — this command only sets the key), and `risk`/`contract`/`rules`/`scenarios`/`docs`/`comments: false`. Every other key in the file, at every level, is preserved untouched. |
| `--json` | Prints `{current, applied, path?}`. |

### `review conform`

Reference-document conformance mode: a rules file, a skill, or a
project skill is split deterministically into clauses (no model call), each
tagged `state_kind: pr|report|hunk` and `checkable`. Every checkable clause is
scored by Jev against DETERMINISTIC FACTS keryx computes first — PR body
sections present/non-empty and hand-written size (via `src/review/scope.ts`)
for `pr`; a report's section order and whether every finding records the
fields the document requires (e.g. severity, evidence, a file anchor) for `report`; the hunk itself for `hunk` —
placed above the redacted state. A `not-checkable` clause (a live/manual step,
or a reviewer-process obligation no artefact records) is always listed, never
sent to Jev.

```bash
keryx review conform --ref docs/pipeline-contribution-policy.md --pr 999 --json
```

| Flag | Description |
|---|---|
| `--ref <doc>` | Required. Path to the reference document (a rules file, a skill, or a project skill). |
| `--pr <n>` | Score `pr`-kind clauses against that pull request's title/body, and `hunk`-kind clauses against its diff. Exactly one of `--pr`/`--report`/`--diff` is required. |
| `--report <dir>` | Score `report`-kind clauses against an existing review package's own `report.md`/`findings.json` — no new artifact format. |
| `--diff <ref>` | Score `hunk`-kind clauses against `git diff <ref>`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`; omitted, `gh` resolves the repository from the current checkout. |
| `--explain` | Sends every clause scored below `--threshold` to the model the routing table assigns the `review` category (the session model when unset), citing the clause id and the evidence. Labelled ADVISORY; never written to the PR or to `findings.json`. |
| `--threshold <0..1>` | Below this Jev probability a clause is `likely-violated` (and, with `--explain`, explained). Default `0.5`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`), every Jev call (`jev-response.json`), and (with `--explain`) the explanation pass (`explain-response.json`) — no real `gh` call, no real network. |
| `--json` | Prints `{ref, target, threshold, clauses, usage, hunkBudget?}` instead of the human-readable report. Each `clauses[]` entry carries `clause_id`, `state_kind`, `status`, and (hunk-kind only) `hunksJudged`/`hunksBelowThreshold` and, only when `--max-hunk-calls` cut that clause down to fewer hunks than the diff has, `hunksTotal` (the "N" in "judged on K of N"). `hunks` (the full per-hunk detail) is present only for hunk-kind clauses — a pr/report-kind clause is never scored per-hunk, so it no longer carries an always-empty `hunks: []`. `hunkBudget` (`{maxHunkCalls, totalHunks, hunksJudged, hunksSkipped, truncatedClauses}`) is present only when `--max-hunk-calls` actually truncated something this run. See the example below. |
| `--max-hunks <n>` | How many further violating hunk locations a hunk-kind clause's row shows, beyond the single worst one. Default `3`. |
| `--max-hunk-calls <n>` | Caps hunk × clause Jev questions for the WHOLE run. With enough budget for every hunk-kind clause to get at least one full share (`--max-hunk-calls >= hunk-kind-clause-count`), every clause gets the same `floor(--max-hunk-calls / hunk-kind-clause-count)` region budget, and the hunks kept are the FIRST that many, in diff order, per clause. With a SMALLER budget than the clause count, the per-clause floor takes over: while the budget allows, each clause (in the order its `[state:hunk]` line appears in the reference document) gets 1 judged hunk before any clause gets a 2nd — so `--max-hunk-calls 1` with 2 hunk-kind clauses judges the FIRST clause on its first hunk and leaves the second at 0, rather than rounding both down to 0. At `--max-hunk-calls 0`, every hunk-kind clause gets 0 judged hunks. A clause left at 0 this way is never dropped from the report — it appears with `status: "not-evaluated"` and a reason naming the budget (`"skipped by --max-hunk-calls (0 of N hunks judged)"`); a clause judged on a subset keeps its usual status but carries the `hunksTotal`/"judged on K of N hunks" marker described above (text, JSON, and the `/conform` TUI). Default `40`. |
| `--detail` | Prints the full per-hunk breakdown (every judged hunk's status/location/probability) under each hunk-kind clause's row in the TEXT report. `--json` always nests this detail, with or without `--detail`. |

**One row per clause, not one row per hunk × clause.** A live run
of `keryx review conform` against PR #712 of this repository, before this
flow, printed 271 rows — one per (hunk, hunk-kind clause) pair, unreadable
for any PR with more than a handful of hunks. The report is now aggregated
per clause: a hunk-kind clause's row names how many hunks were judged and how
many fell below `--threshold`, the single worst hunk (its location and Jev
probability), and up to `--max-hunks` further violating hunk locations —
`likely-violated` when ANY judged hunk falls below threshold, `satisfied`
only when EVERY judged hunk is at or above it. A pr/report-kind clause (which
was already one verdict, not one per hunk) is unaffected. The full per-hunk
detail — every judged hunk, not just the worst and the further violations
shown — always stays available: nested under each clause's `hunks` field in
`--json`, or printed inline with `--detail` in the text report.

```text
## hunk

- [likely violated] hunks-1
    hunks judged: 12, below threshold: 12
    worst hunk: src/invented/module1.ts:1-3 (20%)
    further violating hunks:
      - src/invented/module2.ts:1-3 (20%)
      - src/invented/module3.ts:1-3 (20%)
      - src/invented/module4.ts:1-3 (20%)
```

**`--json` with `--max-hunk-calls 1` in effect** (2 hunk-kind clauses against
a 12-hunk diff — a budget smaller than the clause count, the per-clause floor
case). `hunks-1` (the first `[state:hunk]` clause in the reference document)
got the single available hunk, so it carries `hunksJudged`/`hunksTotal` (the
"1 of 12" marker, present only because this clause was actually cut short)
and its usual `hunks`/`worst` detail. `hunks-2` got none of the budget — it
is `not-evaluated` with a reason naming why, not dropped from `clauses[]`.
The pr-kind `change-limits-1` clause is unaffected by the hunk budget at all,
and has no `hunks` field (flow 326 nit: a pr/report-kind clause is never
scored per-hunk):

```json
{
  "ref": "docs/pipeline-contribution-policy.md",
  "target": { "kind": "pr", "label": "PR #998 — ..." },
  "threshold": 0.5,
  "clauses": [
    {
      "clause_id": "change-limits-1",
      "state_kind": "pr",
      "status": "satisfied",
      "probability": 0.91,
      "evidence": ["..."]
    },
    {
      "clause_id": "hunks-1",
      "state_kind": "hunk",
      "status": "likely-violated",
      "evidence": [],
      "hunksJudged": 1,
      "hunksBelowThreshold": 1,
      "hunksTotal": 12,
      "worst": { "location": { "path": "src/invented/module1.ts", "startLine": 1, "endLine": 3 }, "probability": 0.2 },
      "hunks": [{ "status": "likely-violated", "probability": 0.2, "location": { "path": "src/invented/module1.ts", "startLine": 1, "endLine": 3 }, "evidence": [] }]
    },
    {
      "clause_id": "hunks-2",
      "state_kind": "hunk",
      "status": "not-evaluated",
      "reason": "skipped by --max-hunk-calls (0 of 12 hunks judged)",
      "evidence": []
    }
  ],
  "hunkBudget": { "maxHunkCalls": 1, "totalHunks": 12, "hunksJudged": 1, "hunksSkipped": 11, "truncatedClauses": ["hunks-1", "hunks-2"] },
  "usage": { "jevCalls": 2 }
}
```

**Opt-in, and named as a privacy decision.** Disabled by default. The
document's clauses, PR text, report and diff are sent to Jev after secret
redaction, and nothing leaves the machine unless `review.jev.conform` is on.
A project turns it on with `review.jev.conform: true` in
`.metaproject/tasks.config.json`. Sending the reference document's own clause
text to Jev is the feature, not a leak — checking a clause requires the model
to read it — and it is opt-in the same way the rest of this command is: only
SECRETS inside that text (and inside the PR/report/diff state) are stripped
first, by the same `redactSensitiveText` pass every other piece of state sent
to Jev already gets. With the setting off, or with no OpenRouter credential,
the command refuses before any read and makes no network call.

**A checkable clause whose kind has no target this run is `not evaluated`**,
never silently dropped — the same discipline `not-checkable` clauses get.
This also covers a hunk-kind clause `--max-hunk-calls` left with 0 judged
hunks: it is `not-evaluated` with a reason naming the budget
(`"skipped by --max-hunk-calls (0 of N hunks judged)"`), distinct from a
target that supplied no state for that kind at all. The `/conform` TUI runs
the identical budget (fixed at the default `--max-hunk-calls`, not
configurable there) and shows the same "hunk budget:" line and per-clause
"judged on K of N" marker.

**Honest limits.** This mode is the least mechanical use of Jev in this
repository: deciding whether a PR body names an out-of-scope list is closer
to judgement than a styling checklist bullet. Measured against real pull
requests and a real review package: Jev's `noul` scores hedge low rather than
confidently discriminating (no score reached 0.8+ probability across a
115-question live check, and only a handful crossed the 0.5 default
threshold on ordinary small maintenance PRs) — read `likely-violated` as
"worth a human glance," not a confirmed finding. See flow 308's own journal
(`.metaproject/flows/308-*/journal.md`) for the full measurement.

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.ci_triage: true` in
`.metaproject/tasks.config.json` — the log excerpt leaves the machine to
OpenRouter/TypeSafe, so the mere presence of an `OPENROUTER_API_KEY` never
implies consent. With the setting off, or with no OpenRouter credential
(`OPENROUTER_API_KEY`, or a saved `openrouterKey`), the command refuses and
makes **no network call** — neither the CI read port nor the Jev client is
ever reached in that state. (`--eval` without `--live` needs neither: nothing
it reads ever leaves the machine.)

**Advisory only, by construction.** The CI read port (`src/review/ci-port.ts`)
has exactly six read methods (three from flow 306, three flow 307 added for
signals) and no write method at all — there is no rerun, status-check, or
merge call anywhere on this path to call. The printed verdict is always
labelled `ADVISORY ONLY`.

**Per-option probability, not a single `choice` answer.** OpenRouter's own
TypeSafe SDK guide documents no shape for a `choice` answer that carries a
probability per option — only the chosen option. So this command asks one
`noul` question per bucket (`flaky`, `infra`, `real-regression`) instead of
one `choice` question, and reports the three probabilities together.

**Deterministic signals, computed before Jev is asked.**
For every failed job, through `CiPort` and `git show` only — never a write:

- **rerun** — did the SAME job pass on an EARLIER attempt of this SAME run
  (a "re-run failed jobs"/"re-run all jobs" rerun)?
- **history** — of a bounded window of this workflow's other recent runs
  (last 50, at most 8 actually inspected, at most 5 logs actually fetched),
  how many failed the SAME test on ANOTHER branch, and how many of those
  later passed on that branch?
- **diff proximity** — does this commit change the failing test file itself,
  a file in its own directory, or (best-effort, via `git show <sha>:<path>`)
  a file the test imports?
- **log markers** — timeout/runner-lost/network/OOM/dependency-install-
  corruption phrases in the log text itself.
- **same head, later** — did a LATER run of the exact same commit (a manual
  re-trigger, not a new push) have THIS SAME JOB conclude success? A later
  run that is merely green AT RUN LEVEL does not prove this specific job
  passed (the run could have skipped, dropped, or renamed it, or another job
  in it could be the one still failing) — this is verified by reading that
  later run's own job list through `CiPort.runInfo` and requiring a job of
  the same name to have concluded `success`. When a later run is green at
  run level but this job cannot be confirmed there, no deterministic
  override is applied; the run is still mentioned as an advisory-only
  evidence line.

These are placed in Jev's `state` as a labelled block above the log excerpt
(redacted the same as everything else, and counted against the same 64k
budget), and the questions are rewritten to point at that block explicitly.
Printed evidence lines mirror `state`'s signals block exactly.

**Deterministic override (AC8).** When the rerun or same-head signal alone
answers the question — the same job/test passed on another attempt, or a
later run of the same commit passed — the verdict says `DETERMINISTIC` and
names the reason, and **Jev's probabilities are still shown beside it**, not
replaced: the signals decide `top`, not the numbers under it.

**A known signal gap, found while building the evaluation set:** the
cross-branch history signal matches candidate runs by JOB NAME. The SAME test
failing under a DIFFERENT job-matrix leg (e.g. `opentui native (darwin-x64)`
vs. `opentui native (linux-x64)` — the real `schedules-sidebar.test.ts` AC11
flake did exactly this across two of this evaluation set's cases) is not
picked up by that signal today. Diff proximity is also a heuristic that can
point the wrong way on a PR whose OWN diff is the flakiness fix landing in
the same commit as the failure (also observed in the evaluation set).

**Another known signal gap, found in post-merge review:** the same-head
job-level check above matches the later run's job by NAME too, and a later
run can have more than one job sharing that name (a matrix leg, a reused
workflow). When that happens the deterministic override is withheld — which
one of them is "this job" cannot be told apart from the name alone — and the
run is only mentioned as an advisory-only evidence line, the same degrade
path a missing, skipped, or unreadable job already gets.

**A third known signal gap: pagination can hide the triaged
run's own entry from the same-head list it is compared against.**
`runsForHeadSha` is bounded/paginated (`-L 10` in the live `gh run list`
adapter) and can come back without an entry for the run actually being
triaged at all — just missing from that one page. The old comparison read
that as "every success in the list is later than this run", which could
credit a run that in fact ran BEFORE the triaged one (only missing from this
particular page) as same-head rerun evidence. With no baseline timestamp for
the triaged run, "later" cannot be answered honestly, so the whole same-head
signal is skipped rather than guessed whenever this happens — no override,
no advisory evidence line from a later-passed run, only a dedicated
`same head: other run(s) ... were found, but this run's own entry was not
among them (pagination) — cannot tell whether they are later, so no override
applied.` line. This is a gap in COVERAGE, not correctness: a triaged run
that genuinely did have a later, verified same-head pass can go unrecognized
if pagination happens to drop its own entry from the page fetched, exactly
the same shape the job-name-ambiguity gap above has (the signal degrades to
"no evidence" rather than to a wrong answer).

**Measured accuracy — honestly, whatever it is.** A live run
of `--eval` against the real runs of the eight cases in
`src/commands/fixtures/ci-triage-eval/` (`gh`/Jev, not fixtures; 2026-09-25):

| | accuracy | cost |
|---|---|---|
| before (flow 306: log only) | **4/8 = 50%** | $0.00077 |
| after (flow 307: log + signals) | **4/8 = 50%** | $0.00083 |

Raw top-1 accuracy did not move. Signals fixed one case (a thin log excerpt
that Jev alone read as `infra`; the diff-proximity and cross-branch-history
evidence correctly pointed at `real-regression`) and broke a different one
(a job whose log said `timed out after 5000ms` — about as clear an `infra`/
`flaky` marker as a log gets — that Jev alone got right and got wrong once
the signals block and its more pointed question wording were added). The two
runs of the identical underlying regression in this set (same test, same
root cause, different CI runs) also got different verdicts from Jev BEFORE
any signal was added, which is a reminder that the model's own answer is not
perfectly stable run-to-run holding the failure fixed. **This classifier
remains a hint, not a diagnosis** — treat a non-`DETERMINISTIC` verdict
accordingly regardless of `--top`. See the flow 307 journal
(`.metaproject/flows/307-*/journal.md`) for the full per-case breakdown and
the evidence behind each of the eight labels.

### `review jev-rules`

An ADDITIONAL orchestrator reviewer — never replacing any other —
that checks every changed hunk against every applicable clause of every
discovered project rule, scored by Jev's `noul` "does this hunk VIOLATE this
clause?" and written up entirely by keryx: Jev supplies only a probability,
never prose. Unlike `review conform`, this is dispatched by
`review-orchestrator` itself (Wave B), as a CLI call rather than an LLM
sub-agent — `keryx review reviewers --json` marks it `"engine": "jev"`.

```bash
keryx review jev-rules --scope scope.json --json
keryx review jev-rules --pr 712 --repo MrCipherSmith/keryx --rules rules/core --json
```

| Flag | Description |
|---|---|
| `--diff <ref>` \| `--pr <n>` \| `--scope <scope.json>` | Exactly one is required. `--scope` takes the whole `keryx review scope --json` document (the same file every other reviewer's dispatch reads) — the orchestrator's own path. `--diff`/`--pr` build the scope themselves via `hunkRegionsFromDiff`. |
| `--rules <paths>` | Comma-separated extra rule files/directories, checked in addition to auto-discovery (`.metaproject/rules/**`, `rules/**`, `.claude/rules/**`, the root `CLAUDE.md` (else `AGENTS.md`) without keryx's managed block, and any project-skill/installed gdskill whose name or `metadata.category` marks it a coding convention). The category filter below is bypassed only for an entry naming ONE FILE explicitly; an entry naming a DIRECTORY is walked and its files are filtered exactly like auto-discovery — naming a whole directory is not the same as naming one document. |
| `--max-calls <n>` | Caps how many `(hunk, rule clause)` pairs are scored, default 150. Hunks are ranked code, then tests, then docs, and the budget is allocated round-robin across hunks (see "Fair budget allocation" below) rather than draining on the first hunk in diff order; anything beyond the cap is reported dropped, never silently, and per-hunk coverage is reported under `selection.hunkCoverage`. |
| `--threshold <0..1>` | Below this Jev probability a pair is not reported. Default `0.5`. |
| `--repo <owner/repo>` | Passed to the live `gh` adapter for `--pr`. |
| `--model <jev-1.13\|jev-latest>` | Overrides the default Jev model — used for both clause tagging and violation scoring. |
| `--fixtures <dir>` | Answers the pr-kind read (`pr.json`) and every Jev call (`jev-responses.json`, a JSON array consumed in call order — tagging calls first, then violation calls) from files on disk — no real `gh` call, no real network. |
| `--json` | Prints a `REVIEW_RESULT`-shaped object (`status`, `reviewer: "review-jev-rules"`, `summary`, `findings`, `stats`, plus `tokens`/`selection` (including `hunkCoverage`)/`ruleSources` (with `category`)/`excludedSources`/`droppedClauses`/`droppedPlaceholderClauses`) conforming to `reviewer-finding.schema.json`. |

**Finding synthesis is deterministic.** `problem` quotes the violated clause;
`impact` is the rule's own stated rationale (its first clause under a
heading naming rationale/why/purpose/reason) or a fixed template when the
rule states none; `suggested_fix` names the clause to bring the hunk in line
with; `evidence` carries every hunk location and Jev's probability. Severity
is capped at `minor` unless the clause itself declares a higher one
(`[severity: major]`, trailing on the clause text) — the same marker syntax
`review conform`'s `[state:pr]` already uses. One finding per `(rule clause,
file)`, deduped across every hunk of that file with a hunk list, never one
finding per hunk.

**Four precision/cost filters run before any hunk is scored:**

1. **`--rules` bypass, scoped to one file.** `discoverRuleSources`
   (`src/commands/review-jev-rules.ts`) only lets a `--rules` entry that
   names ONE FILE explicitly skip the category filter below. A `--rules`
   DIRECTORY is walked and every file it contains is filtered exactly like
   `.metaproject/rules/**` auto-discovery — a live re-measurement found the
   opposite bug: passing `--rules .metaproject/rules` (the whole 41-doc
   corpus, as a directory) bypassed the category filter for every file in
   it, unconditionally.
2. **Rule-source category filter.** Before clause extraction runs at all,
   each discovered source (auto-discovered, or found by walking a `--rules`
   directory — never a `--rules` entry naming that one file explicitly) is
   classified `code`/`process`/`docs` — explicit frontmatter first
   (`applies_to: code|process|docs` at the frontmatter's top level, or
   `metadata.category`), else a documented filename/title heuristic
   (`PROCESS_RULE_HEURISTIC_TERMS` in `src/review/jev-rules.ts`: `commit`,
   `git`, `tdd`, `workflow`, `definition-of-done`, `documentation`,
   `requirements`, `plan`, `prompting`, `subagent`, `skill`, `jobs`,
   `orchestrat`, `review-process`, `release`). A `process`/`docs` source is
   excluded before it ever reaches tagging or scoring — reported with its
   reason under `excludedSources` in `--json` (and counted in the summary
   line).
3. **Placeholder/template clause drop.** `isPlaceholderClauseText`
   (`src/review/jev-rules.ts`, a pure function) drops a clause extracted
   from authoring scaffolding a rule author never filled in — a checklist
   item still carrying a `<...>` placeholder (`[x] <criterion 1> — verified
   by <test>`), text dominated by `<...>` placeholders, or a bare code-fence
   line — BEFORE it is offered a tagging call. Dropped clauses are reported
   under `droppedPlaceholderClauses` in `--json` and counted in the summary
   line.
4. **Clause-kind AND file-kind gating.** Every rule doc's remaining clauses
   are tagged `state_kind: "pr" | "report" | "hunk"` and `checkable` —
   REUSING `review conform`'s own tagging
   (`applyClauseTags`/`buildClauseTagQuestions`/`clauseTagFromChoice`), an
   explicit `[state:hunk]`/`[not-checkable: ...]` marker on the clause text
   when the rule author wrote one, else a single Jev `choice` call per doc's
   untagged clauses, cached by the doc's content hash at
   `.metaproject/data/review-jev-rules/clause-tags.json` (a jev-rules-
   specific cache file, so a `review conform` run and a `review-jev-rules`
   run never race on the same one). Only a clause tagged `state_kind:
   "hunk"` and `checkable` is ever paired against a hunk — a
   `"pr"`/`"report"`-kind or not-checkable clause is dropped and reported
   (count in the summary line, full `(ruleId, clauseId, reason)` list under
   `droppedClauses` in `--json`). On top of that, `clauseFileKindApplicability`
   gates by file kind: a docs hunk (`.md`/`.mdx`/`.txt`) pairs only with a
   `docs`-categorised source or a clause explicitly tagged
   `[docs-applicable]`; a code source never pairs with a docs hunk, and
   vice versa — the fix for a code-convention clause matching a
   `cli-reference.md` hunk with no declared path restriction. Tagging is
   one-time per doc content: the usage summary counts it separately,
   `tagging: N call(s) (cached next run)`, from `violation: N call(s)` (the
   `noul` scoring calls).

**Fair budget allocation.** Hunks are ranked code (non-docs, non-test) first,
then test files, then docs files — `hunkPriorityRank` in
`src/review/jev-rules.ts` — with the diff's own order breaking ties within a
rank. `selectRuleHunkPairs` then spends `--max-calls` round-robin across
hunks: `K = max(1, floor(maxCalls / hunks-with-a-pair))` pairs per hunk per
round, computed once, so every hunk in the rotation gets at least one round
while the budget allows one K-sized slice per hunk; a hunk whose pairs run
out simply drops from the rotation and the freed capacity keeps circulating.
This is the direct fix for a measured bug: on a live PR, the entire default
150-call budget landed on a single docs hunk in `cli-reference.md`
(processed first in diff order under the old first-come allocation), and not
one code hunk was ever scored. `selection.hunkCoverage` in `--json` reports
one `{path, startLine, endLine, applicablePairs, selectedPairs}` per hunk
that had something to check, and `selection.hunksReached`/
`hunksNeverReached` (also named in plain text in `summary`) say how many of
those hunks the budget actually reached.

These fixes are the answer to a measured problem: a live check of this
reviewer against a merged PR of this repository, using this repository's own
41-doc `.metaproject/rules/**` corpus (none of which declares
`metadata.paths`/`stack_requires`), hand-labelled ~1/10 findings correct —
several of the false positives were exactly a process/agent-behaviour rule
(commit-message formatting, TDD workflow, an agent's own prompting standard)
paired against a code hunk it was never meant to describe. A follow-up
re-measurement then found the `--rules` directory bypass and the
first-hunk-drains-the-budget allocation described above. See
`.metaproject/flows/330-*/journal.md` for the full before/after numbers.

**Opt-in, and named as a privacy decision.** Disabled by default. A project
enables it with `review.jev.rules: true` in `.metaproject/tasks.config.json`.
Every hunk, every rule-clause, and every clause sent to a tagging call is
redacted first (`src/security/service.ts`), the same floor `review
conform`/`review ci-triage` already apply. With the setting off, or with no
OpenRouter credential, the command refuses before any read and makes no
network call.

**Two caches**, both gitignored and mode `0600` under
`.metaproject/data/review-jev-rules/`: `violation-cache.json`, keyed on the
clause text and hunk location (a re-run over unchanged hunks and unchanged
rules costs zero additional Jev calls), and `clause-tags.json`, keyed on the
rule doc's own content hash (a re-run against a DIFFERENT diff but the SAME
rule corpus costs zero additional tagging calls, even though the hunks —
and so the violation cache — miss).

### `review jev-edit-guard`

The Jev EDIT GUARD — a Claude Code `PostToolUse` hook that catches
a rule violation the moment an `Edit`/`Write`/`MultiEdit` makes it, rather
than at the next review round. It reuses `review jev-rules`'s own
`computeJevRulesResult` (discovery, clause tagging with its cache, pair
selection, batching, threshold-based finding synthesis) unchanged — the only
new work is: diffing the ONE file the tool call just touched against `HEAD`,
running that one changed region through it, and turning the result into the
hook's own feedback text.

```bash
keryx review jev-edit-guard install            # merge-safe .claude/settings.local.json write
keryx review jev-edit-guard status [--json]     # on/off, threshold, today's calls/flags/cost
keryx review jev-edit-guard uninstall           # removes only this hook's entry
keryx review jev-edit-guard --hook claude       # what the installed hook itself runs; reads the PostToolUse payload from stdin
```

| Flag/subcommand | Description |
|---|---|
| `install` | Merge-safe, idempotent (same primitives `keryx security hooks install` uses — a standalone `SurfaceAdapter`, `src/integrations/jev-edit-guard-surface.ts`): writes a `PostToolUse` group matching `Edit\|Write\|MultiEdit` into the Claude settings file the other keryx hooks use (`.claude/settings.local.json` by default, `.claude/settings.json` under shared scope), preserving every other hook entry. Running it twice never duplicates the group. |
| `uninstall` | Removes only the entry this installer wrote (tagged with its own sentinel), leaving every other hook untouched. |
| `status [--json]` | Whether `review.jev.edit_guard` is on, the effective threshold and per-run call cap, and today's Jev calls/flags/cost from `.metaproject/data/jev/edit-guard.jsonl`. |
| `--hook claude` | What the installed hook actually invokes. Reads the `PostToolUse` payload from stdin, diffs the named file against `HEAD`, and prints a `{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "..."}}` line ONLY when something is flagged — otherwise it prints nothing. Any other `--hook` runtime is a no-op (no codec exists yet), exiting `0`. |

**Opt-in**, same shape as `review jev-rules`: `review.jev.edit_guard: true` in
`.metaproject/tasks.config.json`. Threshold: `review.jev.edit_guard_threshold`
(default `0.5`). Per-run budget/cost cap: `review.jev.edit_guard_max_calls`
(default 24 — a single edit is usually 1-3 hunks, so this doubles as the
feature's own cost ceiling). With the setting off, or with no Jev/OpenRouter
credential, the hook makes no network call and stays silent.

**Fails open, always, no exceptions.** Disabled, no credential, malformed
hook JSON, an unsupported tool, no changed region against `HEAD`, a Jev
error, or the hard **~4 second** wall-clock timeout on the whole invocation
(gate + diff + every Jev call, enforced by aborting the in-flight request,
not merely by racing a promise) — every one of these prints nothing and
exits `0`. Only a real finding at or above threshold ever produces hook
output, capped at 5 lines of feedback per invocation. Every invocation is
logged to `.metaproject/data/jev/edit-guard.jsonl` (mode `0600`,
gitignored): timestamp, file, tool, status, latency, Jev calls, cost, and
every flag (rule, clause, line, probability) — `status`/the TUI's
`/editguard` modal read this same log.

**Measured on a real project** (10 tasks × 2 runs, a large production
React/MobX frontend): at threshold 0.5, real rule violations reaching the
first review round fell from 27 to 10 (−63%) and review rounds from 31 to
24, at the same total cost (Jev itself cost $0.04 for the 40 runs); the
agent acted on 79% of the flags. At threshold 0.2 the guard flagged almost
every edit, the agent learned to ignore it, and it had no measurable
effect — this is why the default is `0.5` and not lower: precision matters
more than recall for a hook an agent reads on every edit.

### `review ci-triage --eval`

```bash
keryx review ci-triage --eval src/commands/fixtures/ci-triage-eval/manifest.json
keryx review ci-triage --eval src/commands/fixtures/ci-triage-eval/manifest.json --live --repo MrCipherSmith/keryx
```

The committed evaluation set
(`src/commands/fixtures/ci-triage-eval/manifest.json` + `cases/`) is eight
labelled failed CI jobs from this repository's own history (four real
regressions, three flaky, one infra), each with the real run id, job name,
head sha and head branch, and a truth label checked against `gh run view
--json jobs` and the job's own `--log-failed` text before being recorded.
Log excerpts are authored to be representative rather than a byte-exact copy
(the same discipline `src/commands/fixtures/ci-triage/` already follows); no
secret appears in any fixture file.

Offline (the default) replays every case from its own `fixturesDir` — a
canned `jev-response.json`, so `before`/`after` differ only where a case's
fixtures carry deterministic evidence (none of the eight do today: every real
fix in this set landed as a new commit, never an actual CI rerun, which is
itself an honest finding about this repository's CI history). `--live`
replays the SAME run/job pairs against the real `gh` and the real Jev
endpoint instead, and is where `before` and `after` can actually differ,
since the two passes ask Jev different questions.

### `review budget`

The gate to run **before** dispatching reviewers, where stopping is still
possible. `review ingest --spent` can only record that a round went over; by then
the money is spent.

```bash
keryx review budget --spent 2.10 --reviewers review-logic,review-style --outstanding 1
```

Exits 1 when spend has reached the ceiling, with a message naming the overage and
asking the operator. Prints the dispatch waves, the queue size, and whether the
concurrency cap is measured against a declared count of running subagents.

| Flag | Description |
|---|---|
| `--spent <usd>` | Spend so far. Omitted, the record reads `not recorded` — which is **not** `under`: staying inside the ceiling was never demonstrated. |
| `--ceiling <usd>` | Override the 3.00 USD default. |
| `--reviewers a,b` | The reviewer set to plan into waves. |
| `--parallel <n>` | Override the wave size (default 10, split by diff domain). With `--full` it can only lower it. |
| `--full` | A full review or `--all`: holds the wave to 10 whatever `--parallel` says. |
| `--outstanding <n>` | Subagents the main session still has running. The only thing that makes the cap mean anything beyond this dispatch. |

### `review bot` and `review metrics`

Review a pull request with one reviewer turn plus one verifier turn per finding, and
measure what that came to. See [Review as a pull request bot](guides/review-as-a-pr-bot.md).

```bash
keryx review bot run --pr 7 --repo acme/app
keryx review bot post --pr 7 --repo acme/app
keryx review bot post --pr 7 --repo acme/app --post
keryx review metrics --refresh
```

- `review bot run` calls the model and records the surviving findings as a managed
  review. Nothing is posted. A fork pull request is refused before any model call, and
  the diff is cut at `--max-diff-bytes` with the cut stated in the output.
- `review bot post` builds one review (event `COMMENT`, pinned to the pull request head).
  It is a dry run unless you pass `--post`, and it refuses a closed, merged or fork pull
  request, a `--sha` that is not the head, and a review made at an older commit.
- `review metrics` prints findings raised, acted on, dismissed by kind, answered and still
  open, precision (acted on over acted on plus dismissed as incorrect) and
  resolved-before-merge. A ratio with no data prints `n/a`. `--refresh` reads merge state
  from GitHub first.

### `review tier`

Which model a dispatch is worth, **computed** — the `model` block the subagent
dispatch contract expects, printed ready to paste.

```bash
keryx review tier --scope blast-radius --findings 12 --diff-lines 340 --json
```

It sits beside `review scope`, `review blast-radius` and `review budget` for the
same reason those exist: all four are *compute this mechanically, before
dispatching, instead of eyeballing it*. The rule used to say an orchestrator
"calls `decideDispatchModel`" — but an orchestrator is an agent following prose
and cannot call a TypeScript function, so what actually happened was a model
reading a table of signals and doing the arithmetic in its head. This is the
entry point that removes that step.

| Flag | Description |
|---|---|
| `--scope <scope>` | The round's scope. `blast-radius` floors the tier at `deep`. |
| `--fix-attempt <n>` | 1-based attempt at the **same** finding. `>= 2` raises one tier. |
| `--forced-strategy-change` | A strategy change forced by hitting the loop cap. Floors at `deep`. |
| `--findings <n>` | Findings in scope for this dispatch. |
| `--diff-lines <n>` | Changed lines in the diff under review. `<= 3` findings **and** `<= 50` lines allow `light`. |
| `--verifier <method>` | `execution`, `site-check` or `reasoning`. The first two allow `light`: the evidence comes from running something. An unrecognised method is refused, not ignored. |
| `--security` | Any security finding in scope. Never below `standard`. |
| `--premise` | The dispatch is the `review-premise` judge. Floors at `deep`, beating a `light` verifier method: the judge reasons about practice and intent instead of running something. |
| `--session-provider <id>`, `--session-model <id>` | The session's own provider/model. Omitted, they come from `KERYX_SESSION_PROVIDER`/`KERYX_SESSION_MODEL`; with neither, the command fails. |
| `--from-shell-config` | Use the selection `keryx shell` persisted as the session. Off by default: it is `keryx shell`'s last choice, not the caller's model. |
| `--catalog <file\|->` | The candidate set, in the `detectProviders()` shape `[{"name": …, "models": [ … ]}]`. Omitted, providers are detected live, and each detection request is stopped after 8 seconds. |
| `--json` | Print the `{"model": …}` block alone. |

Floors are applied after downgrades, so *at least `deep`* means at least: a
blast-radius round over a twelve-line diff is still a blast-radius round. The
output carries the ordered rule ids that produced the tier, so the answer can be
explained afterwards rather than re-derived.

**No model name exists in this command, and there is no `--tier` flag.** The
session's provider/model and the candidate set are both discovered at runtime;
`src/gdskills/model-tier.ts` places the tier relative to the session's own model
using size words in model names (`mini`, `haiku`, `pro`, `opus`, …), never a list
of models that exist. Accepting a hand-written tier would put the arithmetic
back in the caller's head, which is the defect.

**The block names the model that routing selected**, which can be the session's
own. When routing refuses every candidate, the block carries `dispatchable: false`
and names no model: do not dispatch on it. Both answers exit 0. Without a session
model the command fails and names the flags to pass, because routing measures
every candidate against that model.

### `review loop`

Loop **detection**, not counting. The round bound fires on attempt count alone,
so an agent producing the identical failing output three times spends the whole
budget before anything notices — a counter cannot tell "converging slowly" from
"stuck".

```bash
keryx review loop --flow 203 --task T4
```

Escalates (exit 1) when the same finding recurs in two rounds, or two consecutive
rounds produce identical review output. **Regardless of the remaining round
budget**, which it deliberately never reads: a detector handed the remaining
budget is a detector that can be argued out of firing.

It reads real persisted state — the flow's review packages on disk, ordered by
`manifest.createdAt`, and the task's attempt log in `flow.json` — never a
session's own memory. A resumed orchestrator's context starts at zero while the
real count does not. The number of attempts it shows counts tries, not log
entries: a `started` entry and the `failed` or `blocked` entry that ends it are
one try. `flow status`, `flow next` (also `resume.attempts` in `--json`) and
`flow task attempt` show the same number. The stored `tasks[].attempts.count` is
still the number of log entries.

With `--task <Tn>`, when the task has a [lane](#the-lane-and-the-task-done-gate),
only the rounds whose recorded target is that lane's pull request or its branch
are compared. The output then has a line, printed also when N is 0:

```text
rounds_left_out: N (their target is not the lane of T9: branch <branch>, <pull request url>)
```

For a lane with no recorded pull request, the rounds are matched by the branch
only, and the line ends in `no pull request recorded` instead of the address.

A task without a lane, in a flow where some task has one, compares only the
rounds that belong to no task's lane, and prints how many it left out:

```text
rounds_left_out: N (T4 has no lane, and their target is the lane of another task)
```

In a flow without lanes every round is compared and no such line is printed. An
unknown task id is refused with the known ids, exit `1`.

A finding's identity is its `dedupe_key`, then its `global_id`, then a derived
key over reviewer, file, symbol, line and problem text. Never the display `id`:
`F-001` denotes a different finding in every round, so a detector keyed on it
would fire on the second round of every flow whatever happened.

### Verification: `--verifications`, `--verification-mode`

`attach`, `start` and `ingest` accept the output of the `review-verifier` skill
and merge it into the package. **The merge can only delete.** It cannot raise a
severity, add a finding, or change a finding's text: the merged record is built
from the finding as reported, and only the verdict is taken from the claim. A
claim that carries anything else is discarded whole and the attempt is recorded
in `scope.md`.

This replaced `review-strict`, which re-read consolidated findings and adjusted
their severity with no new evidence. That operation is measured to make accuracy
worse — GPT-4 on GSM8K falls 95.5 → 91.5 → 89.0 across self-correction rounds and
GPT-3.5 on CommonSenseQA falls 75.8 → 38.1 (Huang et al., ICLR 2024,
arXiv:2310.01798) — so it was removed rather than improved.

| Flag | Description |
|---|---|
| `--verifications <file\|->` | The verifier's result: an array of claims, or `{verifier, verifications}`. |
| `--verification-mode <mode>` | `off`, `annotate` (default), or `filter`. |
| `--scope <scope.json>` | The **whole** `--json` output of `keryx review scope`, so the record carries what the pre-filter dropped and why. Handing over only its `counts` object is refused: eight integers carry no reason for any individual drop. |
| `--tokens-in <n>`, `--tokens-out <n>` | What the round actually used. Recorded on the package; absent means **nobody reported**, which is not zero. |

### Premise: `--premises`

`ingest` also accepts the output of the `review-premise` skill, run after the verifier over the canonical findings. A finding can reproduce and still be no defect: the code may carry an explicit override, an exemption note or a sibling doing the same, and accepted platform practice may support it. The judge answers `upheld`, `downgraded`, `challenged` or `owner-decision` per finding. **The merge can only hold or lower.** It never adds a finding, raises a severity or edits a finding's text, and it never dismisses one: `challenged` and `owner-decision` hold the finding for the operator, who answers with `keryx review decide-premise`. A held finding is not an open blocker or major, is listed as "awaiting operator", and fails readiness and the flow review gate until it has an answer.

Claims that name an unknown finding, come from the finding's own reporter, challenge without a cited intent signal or practice source, or hold without a question (an `owner-decision` without at least two options) are discarded whole and listed in `scope.md`. Accepted claims are stored in `research-evidence/premises.json` and on each finding record.

| Flag | Description |
|---|---|
| `--premises <file\|->` | The judge's result: the bare `{judge, model?, premises}` object, or a reply or report holding it in one fenced ` ```json keryx:premises ` block. A bare array is refused: it names no judge. Repeatable (one file per judge dispatch): the files merge as one set of claims, each keeping its own judge; two claims on one finding that agree (the same verdict, across files, or on a finding and the duplicate ingest folded into it) apply once, and claims that disagree apply neither (`duplicate-claim`). A finding id holds no `#`, the global_id separator. |

### A finding points at the code it quotes

A finding does not report a line number. It reports `quote` — the code it is
about, copied out of `file` — and `review ingest` locates that quote at the
commit the round records, writing the line the match started on. `line` is
therefore **output**, and a number a reviewer puts there is overwritten.

The reason is the failure it replaces: nothing compared a reported line to
anything, so a number that had drifted travelled into `findings.json`, into the
report, and into the disposition somebody later recorded against it. On a fix
round the file has moved under the finding by construction, which is when the
reported number is least trustworthy and most acted upon.

Matching is exact first, then with whitespace collapsed, then — for a one-line
quote of at least 12 characters (`MIN_SUBSTRING_QUOTE_CHARS`) only — as an exact
substring of exactly one line, then it stops — nothing fuzzy. A shorter fragment
must be a whole line, or it is `unlocatable`. Three outcomes, all recorded in `locator`:

| Outcome | What it means |
|---|---|
| `derived` | The quote was found; `line` is where, and `reported_line` keeps whatever the reviewer claimed. `locator.method` records which pass placed it: `exact`, `whitespace-normalised` or `substring`. |
| `unlocatable` | It was not, and `line` is `null` rather than a number nobody checked. The `reason` says which: the file is absent at that commit, the quote does not appear, or it appears in more than one place. |
| absent | The finding carries no quote — one about the round rather than a site. Its `line` is reported-only, and says so by carrying no locator. |

A quote matching twice is `unlocatable` rather than anchored to the first hit:
choosing between them would be a guess wearing a line number. A quote that does
not appear, or appears more than once, does not refuse the round: the finding is
kept and flagged `quote_unlocated` (`absent`, or `ambiguous` with
`candidate_lines`), listed in scope.md, and readiness item `quotes-located`
fails until it has a disposition or a waiver. Files are read at
the round's recorded commit, contained to that tree with `realpath` on both
sides, and bounded in size; the quote is bounded in length. A round is a claim
about a commit, and locating it anywhere else answers a question nobody asked.

### What the ingest fills in, and what it refuses

Two fields are supplied when a report omits them, because both are typing rather
than judgement: `id`, from the finding's position in the report, and `problem`,
from the finding's own `title`. Whatever was supplied is recorded in
`manifest.repairs` — the field, the finding, and where the value came from — so
a later reader can tell a statement the reviewer made from one carried across.

Everything else stays refused. `class_scope` is an enumeration somebody has to
perform, `evidence` is something somebody has to have run, a disposition is an
outcome somebody has to have observed. A repair is accepted only if it
introduces no property the contract does not define, removes none, and preserves
the number of findings — so widening it fails a test rather than passing a
review.

Each claim is `{finding, verdict, method, evidence, verifier}` and nothing else.
`verdict` is `confirmed`, `refuted` or `unverifiable`; `method` is `execution`,
`site-check` or `reasoning`. Rules enforced in code, not by instruction:

- **A verdict reached by reasoning alone is capped at `unverifiable`.** It can
  never be `confirmed`, and it can never be `refuted` either — `refuted` is the
  only verdict that removes a finding, and giving it to the method that produces
  no new evidence would reinstate the pass that was just removed.
- **A finding is never verified by the reviewer that raised it.** A claim whose
  `verifier` names the finding's `reviewer` is discarded. The two names are
  compared after normalising case, surrounding whitespace, `_`/`-` and a trailing
  `(model)` annotation, so `review-logic `, `Review-Logic` and
  `review-logic (sonnet)` are all the same actor. The comparison deliberately
  over-matches: a refused claim costs a verdict, a missed self-verification costs
  the finding.
- **Two claims for one finding cancel only when they disagree**, because there
  the outcome would otherwise be decided by claim order. Two verifiers reaching
  the same verdict record it, naming both and carrying both pieces of evidence —
  each claim was already admitted on its own evidence, so this is not voting.
- **Every rejection retains the finding.** A malformed, anonymous, disagreeing or
  mutation-carrying claim can cost a verdict, never a finding.

Modes:

| Mode | Effect |
|---|---|
| `off` | Nothing is verified. Supplied claims are refused rather than silently ignored. |
| `annotate` | **Default.** Verdicts are recorded on the findings; nothing is removed. A refuted finding is still reported, marked refuted. |
| `filter` | An applied `refuted` verdict removes the finding from the reported set and records it as `dismissed-incorrect`, carrying the verification evidence. |

`annotate` is the default so the drop rate is measured for a release before it
costs a real finding.

Every package's `scope.md` carries the **stage counts** — dropped by the
pre-filter, refuted by the verifier, retained — and the same numbers are printed
on creation. Without `--scope`, a `## Pre-filter scope` block already in the
package is carried forward verbatim; with neither, the pre-filter half reads
`not recorded` rather than `0`, because "dropped nothing" and "never ran" are
different facts. State results as these counts and never as a precision
improvement; the pipeline has no precision baseline to improve on.

### `filter_stats`: the machine-readable copy

`scope.md` is prose. `manifest.json` carries the same numbers as `filter_stats`,
written by the code that does the filtering rather than re-derived from the
markdown, so a claim about what a round dropped can be checked afterwards by
something other than a person reading a file.

```json
"filter_stats": {
  "schema_version": 1,
  "total": 5,
  "dropped_prefilter": 2,
  "dropped_low_confidence": null,
  "dropped_refuted": 1,
  "dropped_scope_b": null,
  "dropped_findings_cap": 1,
  "retained": 3,
  "dismissed_by_round": null,
  "by_reason": { "prefilter:lockfile": 1, "prefilter:generated": 1, "refuted:verifier-refuted": 1 },
  "not_measured": [{ "stage": "low_confidence", "reason": "…" }, { "stage": "scope_b", "reason": "…" }]
}
```

**`null` always means the stage did not run. It never means zero.** Every `null`
count has a matching row in `not_measured` giving the reason, and the two are
written together — there is no path that omits one. `dropped_low_confidence` is
`null` on every record: `confidence` is recorded on each finding and no stage in
this pipeline filters on it, so the field is carried unmeasured rather than
reported as a threshold that never fired.

`dropped_prefilter` counts **diff material** — whole files and change blocks
removed before any reviewer read them. Every other count is findings, and only
the finding counts are summed: `total` minus the measured finding-stage drops
must equal `retained`.

`keryx review status` reads it back off disk and **refuses** — exit 1 — when the
arithmetic does not hold or when a `null` count has no stated reason. A package
written before `filter_stats` existed carries none; that is reported and exits 0.

### Recording what became of a finding: `--refuted`, `review complete`

A review package that records only what a round *reported* keeps the survivors
of an unlogged triage, and precision measured over survivors is 100% whatever the
reviewers actually got right. Two commands write the other half.

| Flag | Command | Description |
|---|---|---|
| `--refuted <file\|->` | `ingest` | Findings this round **raised and then dismissed**, in the same finding shape, each carrying `disposition: {state, evidence}` with a `dismissed-*` state. `acted-on` and `unknown` are refused on this channel. |
| `--finding <id>` | `complete` | The finding a disposition is about, by `global_id` or display `id`. Repeatable: each `--finding` opens a new record. |
| `--disposition <state>` | `complete` | `unknown`, `acted-on`, `dismissed-incorrect`, `dismissed-wont-fix`, `dismissed-out-of-scope`, `dismissed-deprioritised`. |
| `--evidence <ref>` | `complete` | Where the outcome is written down: the commit, the test, the decision. Required for every state except `unknown`. |

Only `acted-on` and `dismissed-incorrect` say anything about whether a reviewer
was **right**; the three other dismissals say the finding was correct and not
worth doing now. They are separate states rather than one `dismissed` bucket
because collapsing them makes a dismissal rate unreadable.

A recorded state **and its citation** cannot be overwritten by a later close —
record a correction as a new round. Closing with no disposition flags is allowed
and leaves every finding reading `unknown`, which means "nobody wrote down what
happened", never "the finding was correct".

`review complete` also prints what the round cost against what survived it:

```text
tokens: 552,502
retained findings: 6
per retained finding: 92,084 tokens
```

`review complete` also writes, and prints, one line `Plan estimate vs actual: plan <min>-<max> min (<n> dispatches); actual <m> min from first to last raw reply (<k> replies); pauses over 10 min: <count> (<total> min), <active> min without them`. The plan is read from `plan.json`, else `plan-confirmation.json` (not recomputed); the actual time is the file times of `raw/*.txt`; a gap longer than 10 minutes between neighbouring raw replies is a pause. The line goes after the `Evidence level:` line of `report.md`, is replaced by a later close, and is left out when the package holds neither a plan nor a raw reply. When the raw files cannot be the round's (every reply older than `plan.json`, or five or more within a minute of each other) it says `actual not shown`. `review status` and the review panel print the same line, `so far` for a round that is not closed.

This is the first moment both halves are known, which is why it is printed here.
A round nobody reported a cost for prints `cost: not recorded` and says that is
not zero. A round that retained nothing prints the bill rather than a
per-finding figure — an infinity dressed as a metric is worse than the plain
fact. And a per-finding figure that rounds down to nothing prints `< 1 token`
rather than `0`, because in these records a zero means somebody measured one.

#### The learning note: `.metaproject/memory/review-notes/`

A finding recorded as `dismissed-incorrect` — and only that state — writes a
`review-note` memory entry naming the finding, the reviewer, why it was
dismissed, and the round and commit it came from. Both writers do it: `ingest`,
when a `refuted` verdict is applied in `filter` mode, and `complete`, when a
person records the disposition. The path is
`.metaproject/memory/review-notes/<review-id>__<finding-id>.md`, so re-running
either command overwrites its own note rather than accumulating one per run. The
entry is written `Status: draft`; only `accepted` entries influence skills.

**A note is written only when the dismissal is attested.** The record must carry
either a named human decision in the disposition evidence (`human: <who>`,
`decided-by: <who>`, and the other forms the completion gate accepts) or an
independent verifier's `refuted` verdict with a method and evidence. An
unattested `dismissed-incorrect` is still recorded in `findings.json` and writes
no note; the command prints `review-note NOT written for <id>` with the reason.
The orchestrator does not get to file a finding as its own error, teach a skill
from it, and move on with nobody having looked.

`bun run baseline:review-precision` recomputes the figure from the packages on
disk, joining on `global_id`.

---

## security

Policy-based scanning, redaction, guardrails, and audit reports for agent
input/output and `.metaproject/` artifacts. The engine is deterministic (rule +
entropy detectors, no model backend) and local-first: config lives at
`.metaproject/security.config.json`, data under `.metaproject/data/security/`,
and the local-only HMAC key under `data/security/raw/` (gitignored). This is
Phase 1+2+3 of the spec — the engine, the CLI below, and the write-seam
integrations (an advisory-by-default guard at `memory ingest`, `wiki collect`,
`test run`, `gdctx`, and `flow complete`) are shipped. `mode: "gateway"`
already blocks exactly like `enforced`/`ci` — the write seam, the flow
completion gate, and the exit code of `scan`, `report`, `check-input`, and
`check-output` — it is not a report-only mode. Model/API backends and
`gateway`'s own Phase-4 proxy behaviour are not implemented.

```
keryx security status
keryx security scan <path> [--json] [--source <kind>]
keryx security scan --files-from <list|-> [--source <kind>]
keryx security scan-mcp <manifest.json|dir> [--json] [--pin <manifest>] [--strict]
keryx security audit-harness [path] [--json] [--ci] [--fix-proposals] [--baseline <file>] [--severity-floor <level>]
keryx security audit-harness apply --proposal <id> [path]
keryx security audit-harness baseline add --finding <id> --justification <text> [--expires YYYY-MM-DD] [--author <name>] [--reseal] [--json]
keryx security impact-evidence status [--json]
keryx security impact-evidence test <file...> [--json]
keryx security impact-evidence hook [--runtime claude] [--profile <name>]
keryx security check-input [--source <kind>] [--file <path>] [--json]
keryx security check-output [--target <kind>] [--file <path>] [--json]
keryx security redact <path> [--out <path>]
keryx security report [--since <ref>] [--json]
keryx security policy validate
keryx security incidents [--limit <n>]
keryx security hooks install|uninstall --runtime <claude|cursor|windsurf|generic-mcp|all>
keryx security eval [--corpus <name|all>] [--with-model] [--json]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `status` | — | Print the effective config: mode, raw-retention, gate (`failOn` + `minConfidence`), config-checksum state, and each policy with its action. |
| `scan <path>` | `<path>`, `--json`, `--source <kind>` | Scan a file, resolve findings into a decision, and write committable artifacts (`data/security/artifacts/latest.{md,json}`). Prints the gate, action, and findings (or raw JSON with `--json`). |
| `scan-mcp <manifest\|dir>` | `--json`, `--pin <manifest>`, `--strict` | Scan one MCP tool manifest (or every `*.json` under a directory, recursively) for MCP threats. Findings are leak-safe (category + policy id only). `--pin` records a rug-pull baseline instead of scanning; `--strict` exits `1` when any threat is found, or when the scan could not read a manifest or the pinned baseline (`coverage: incomplete`). Pure and network-free. |
| `audit-harness [path]` | `<path>`, `--json`, `--ci`, `--fix-proposals`, `--baseline <file>`, `--severity-floor <level>` | Read-only sweep of harness-configuration surfaces, computing a security score over harness fixtures and vulnerabilities. Outputs a summary report with surface coverage, findings by severity, and a pass/fail gate (score formula: `100 - (25*critical + 10*high + 4*medium + 1*low)`, grades A 90–100 / B 75–89 / C 60–74 / D 40–59 / F <40, any critical caps at C). `--ci` sets process exit code from the gate; `--fix-proposals` includes fix recommendations (never writes anything); `--baseline <file>` uses a project suppression file `.metaproject/security-audit-baseline.json` with required justification and checksum; `--severity-floor <level>` filters findings below that severity. A suppression's `expiresAt` (`YYYY-MM-DD`) is inclusive THROUGH the end of that day in UTC — an entry expiring today still suppresses today, and stops the instant the next day begins. |
| `audit-harness apply` | `--proposal <id>`, `[path]` | Apply a specific fix proposal by id, against `[path]` (defaults to the project root). Fix proposals never self-apply; they are generated by `audit-harness` and applied by the operator. Refuses a `path` that does not already exist as a directory rather than creating it. |
| `audit-harness baseline add` | `--finding <id>`, `--justification <text>`, `--expires YYYY-MM-DD` (opt), `--author <name>` (opt), `--reseal` (opt), `--json` (opt) | Record a suppression for a specific finding with required justification and optional expiration date (inclusive through the end of that day, UTC — see above). Suppressed findings are excluded from scoring and the gate. Adding to a baseline whose checksum does not match its contents (tampered or unreadable) is refused unless `--reseal` is passed explicitly; a reseal backs up the pre-reseal file to `<file>.bak-<timestamp>` before overwriting it, and reports (on stdout, or in the `--json` object) which finding ids from the old file were carried over into the new one vs discarded (lost because the old file could not be read at all). |
| `impact-evidence status` | `--json` | Print the effective impact-evidence config (enabled, strict, exemptGlobs, dampenAfter), declared state, config-checksum match, kill-switch status (`impactEvidence.enabled` and `KERYX_DISABLE_IMPACT_GATE` both logged), host delivery readiness per adapter, and recent log records. `--json` for the machine-readable form. |
| `impact-evidence test` | `<file...>`, `--json` | Dry-run computation of impact evidence for specified files. Writes nothing — no session state, no log — unlike `hook`, which is the live path. `--json` for machine-readable output. |
| `impact-evidence hook` | `--runtime claude` (opt), `--profile <name>` (opt) | Live hook entry for pre-tool-context injection at the agent runtime level. `--runtime` (defaults to `claude`); `--profile` accepts `monitored-trusted-local`, `read-only-review`, or `unattended-untrusted` (defaults to `monitored-trusted-local`). Reads and processes JSON from stdin; outputs decision JSON to stdout. |
| `check-input` | `--source <kind>`, `--file <path>`, `--json` | Evaluate incoming content (defaults source `untrusted-external`). Reads from `--file` or stdin. Prints the decision. |
| `check-output` | `--target <kind>`, `--file <path>`, `--json` | Evaluate outgoing/generated content (defaults source `generated`, target `unknown`). Reads from `--file` or stdin. Prints the decision and, when applicable, the redacted preview. |
| `redact <path>` | `<path>`, `--out <path>` | Apply fixed-width masks to detected sensitive spans. Writes to `--out`, else prints the redacted content to stdout. Reads from the path or stdin. |
| `report` | `--since <ref>`, `--json` | Aggregate the latest scan artifact (never re-scans) into a summary: gate, mode, and finding counts by category. |
| `policy validate` | — | Validate the config against its schema and verify the config checksum. Exit `1` on schema errors or a checksum mismatch. |
| `incidents` | `--limit <n>` | List the append-only incident trail (mode downgrades, disabled policies, checksum mismatches). Newest first; `--limit` caps the count. |
| `hooks install\|uninstall` | `--runtime <id>` | Merge-safe install/uninstall of the agent security hooks for one or more runtimes. `--runtime` takes a runtime id, a comma-separated list, or `all` (defaults to `claude`); after install the rendered settings are validated. |
| `eval` | `--corpus <name\|all>`, `--with-model`, `--json` | Run the labeled security corpora through the detectors and print a deterministic per-detector false-negative-rate report, exiting `1` when a detector breaches its committed threshold. `--corpus` defaults to `all` (or a comma list of corpus names); `--with-model` also exercises the opt-in model backends, warning once and falling back to the pure path when the model asset is absent. |

Runtime ids (`--runtime`): `claude`, `cursor`, `windsurf`, `generic-mcp`, or
`all`. Eval corpora (`--corpus`): `injection`, `exfil`, `structured-pii`,
`secret`, or `all`.

Source kinds (`--source`): `trusted-project`, `trusted-user`,
`untrusted-external`, `tool-output`, `generated`. Target kinds (`--target`):
`model`, `memory`, `wiki`, `report`, `external`, `task`, `unknown`.

**Exit behavior.** `scan`, `check-input`, `check-output`, and `report` all honor
the config `mode` through the same fold (`exitCodeFor`/`reportExitCode`,
`src/commands/security.ts`): in **advisory** mode (the default) they always
exit `0` after reporting; in **enforced**, **ci**, or **gateway** mode they
exit `1` on any gate other than **pass** — that is, on **fail**,
**needs-approval**, **incomplete**, or an unrecognized stored gate value.
`report` never re-scans; it reads the gate from the last stored scan artifact
and applies the identical fold. `policy validate` exits `1` on schema or
checksum failure. `scan-mcp` exits `1` only with `--strict`, when a threat is
found or when the scan could not read a manifest or the pinned baseline
(`coverage: incomplete`); `eval` exits `1` when any detector breaches its threshold; `hooks` exits
`1` on an unknown runtime or a post-install validation error. `status`, `redact`,
and `incidents` do not gate. An unknown subcommand prints an error and exits `1`.

---

## serve-mcp

Run keryx as an [MCP](https://modelcontextprotocol.io) server, exposing read-only
Metaproject services to an editor or agent.

<!-- retired-spellings-ok: line — names the retired spelling to tell a reader who knows it where it went; this is not an instruction to run it -->
This is the spelling `keryx mcp serve` used to have; that spelling still works
and prints a deprecation line.

```
keryx serve-mcp [--cwd <project-root>]     # stdio JSON-RPC (default transport)
keryx serve-mcp --http [--cwd <root>]      # HTTP/SSE, localhost only, opt-in
keryx serve-mcp --read-only [--cwd <root>] # hide every tool marked mutating
keryx serve-mcp --harness <id> [--cwd <root>] # bind a cross-harness memory identity (flow 313 / W4-AC6)
```

`--cwd` names the project root whose `.metaproject` workspace is exposed; it
defaults to the process working directory. `--http` requires
`capabilities.http.enabled` in the workspace. `--read-only` drops every tool
the registry marks `mutating` from `tools/list`, and a call to one by name
answers "Unknown or unavailable tool." `--harness <id>` (or the `KERYX_HARNESS`
env var, when `--harness` is absent) binds this server process's harness
identity once at launch — never per tool call — for `memory.search` filtering,
`memory.handoff`, and the `Source-Harness` stamped on `memory.propose` writes.
An unrecognised id refuses to start the server. keryx launches its own server this way
when it hands it to a foreign agent it drives over ACP (see
[agents external](#agents-external) and the
[ACP client guide](guides/acp-client.md)): that agent's MCP calls go straight
to this server and never pass keryx's permission bridge.

Under stdio, stdout is the JSON-RPC channel — diagnostics go to stderr, and so
does the deprecation notice when the retired spelling is used.

See [mcp](#mcp) for what is exposed and why it is opt-in.

## integrate

Wire this project into an editor or agent, so that tool can reach keryx over MCP.
It writes a client config belonging to *that* tool — nothing is installed.

```
keryx integrate <editor>[,<editor>…] [--dry-run]
keryx integrate --remove <editor>[,<editor>…]
```

Editors: `cursor`, `claude`, `opencode`, `vscode`, `generic`, `all`. Omitting the
editor means `all`, which is `cursor,claude,opencode` — `vscode` is opt-in and not
included. `generic` writes nothing and prints a pasteable snippet instead.

| editor | file written |
|---|---|
| `cursor` | `.cursor/mcp.json` |
| `claude` | `.mcp.json` |
| `opencode` | `opencode.json` |
| `vscode` | `.vscode/mcp.json` |

`--dry-run` prints the planned change and writes nothing. `--remove` deletes only
the managed `keryx` entry and leaves other servers in the file untouched.

<!-- retired-spellings-ok: line — past tense, so a reader who knows the old names can find the new ones; not an instruction -->
These were `keryx mcp install --runtime <editor>` and `keryx mcp uninstall
--runtime <editor>`. Both still work and print a deprecation line.

## integrations

Install, remove, and audit Keryx's own hooks and standing-instructions files
in ANOTHER coding agent/IDE's config (the harness adapter registry —
`src/integrations/`), and print or check the generated capability matrix.
This is a distinct namespace from `keryx integrate` (MCP client
configuration, above) and from `keryx harness` (Keryx's own agent runtime,
below). Full details, per-harness notes, and the legacy-alias table are in
[integrations.md](./integrations.md).

```
keryx integrations install --runtime <id>[,<id>...|all] [--surface <flag|id>]... [--dry-run] [--json]
keryx integrations uninstall --runtime <id>[,<id>...|all] [--surface <flag|id>]... [--dry-run] [--json]
keryx integrations doctor --runtime <id>[,<id>...|all] [--surface <flag|id>]... [--json]
keryx integrations matrix [--check] [--write] [--json] [--file <path>]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `install` | `--runtime <id>`, `--surface <flag\|id>...`, `--dry-run`, `--json` | Resolve every surface for `<id>` (or only the named ones), apply each surface's merge in deterministic order, and record what it wrote to install-state. `all` targets every adapter with at least one surface; `keryx-shell` (no surfaces yet) is reported as unsupported rather than silently skipped. `--dry-run` reports what it would write and changes nothing; `--json` prints the structured result objects only. |
| `uninstall` | `--runtime <id>`, `--surface <flag\|id>...`, `--dry-run`, `--json` | Remove only the sentinel-tagged entries Keryx itself installed, leaving every other entry (including the operator's own) untouched. Same `--runtime`/`--surface`/`--dry-run`/`--json` shape as `install`. The `agents` surface additionally never deletes a managed export file that was hand-edited since it was exported (its content-sha256 no longer matches) — it is kept, and reported as a warning; there is no `--force` override for this on uninstall. |
| `doctor` | `--runtime <id>`, `--surface <flag\|id>...`, `--json` | Re-validate every surface recorded in install-state against the live settings file and report drift. `--surface` is additive here, unlike `install`/`uninstall`: it names an opt-in surface (e.g. `agents`) to doctor on top of the runtime's normal (non-opt-in) surfaces, even before it has ever been installed — it never narrows what gets checked. For a single explicit `--runtime`, an unknown selector errors the same way it does for `install`/`uninstall`. For a multi-runtime selection (`--runtime all` or a comma list) combined with `--surface`, a selector a given runtime does not declare is simply dropped for that runtime (that runtime is still fully doctored over its own surfaces, never skipped) rather than erroring it — same lenient matching `install`/`uninstall` use — and the command only errors if NO selected runtime declares any of the requested selectors, in which case every runtime is annotated `<id> declares none of the requested surface(s): ...`. Exits 1 when any requested runtime's doctor result is not ok, or when every selected runtime declared none of the requested selectors. |
| `matrix` | `--check`, `--write`, `--json`, `--file <path>` | With no flags, prints the generated capability matrix as a table (id, state, confidence, supported flags); `--json` prints the full document. `--check` regenerates and diffs against the checked-in artifact, exiting 1 on drift, writing nothing — this is what CI runs. `--write` regenerates and overwrites the artifact. `--file` overrides the artifact path (default `docs/integrations/harness-capability-matrix.json`). |

`--runtime` accepts a comma-separated list or `all`; `--surface` is
repeatable and also accepts a comma-separated value, matching either a
`SurfaceFlag` (`block`, `prompt-gate`, `inject-context`, `instructions`, …)
or a surface id (`ctx-guard`, `orient`, `security-check-input`,
`security-check-output`, …) — a flag can match more than one surface on the
same runtime, an id matches exactly one.

`keryx ctx install-hook`, `keryx orient install-hook`, and `keryx security
hooks install` are legacy aliases that already delegate to this same
installer core (see [integrations.md](./integrations.md#legacy-command-aliases)).

## mcp

Expose read-only Metaproject services (code graph, gdctx, security, flow status,
memory, health, testing, wiki, standard, SAC) over the
[Model Context Protocol](https://modelcontextprotocol.io). A thin protocol adapter —
it defines no new module logic and routes every tool result through the security
redaction seam before transport. Opt-in: the module is off by default; enable it with
`keryx init --mcp`. Confirmed working live with Claude Code, Cursor, the `codex` CLI,
and the `opencode` CLI — codex and opencode both connect and call tools headlessly,
not just interactively.

```
keryx serve-mcp [--cwd <project-root>]          # stdio JSON-RPC MCP server (default transport)
keryx serve-mcp --http [--cwd <project-root>]   # isolated HTTP/SSE opt-in (localhost only)
keryx mcp                  # alias for `serve-mcp`
keryx integrate <cursor|claude|opencode|vscode|generic|all> [--dry-run]
keryx integrate --remove <cursor|claude|opencode|vscode|generic|all>
```

| Command | Flags / args | Description |
|---|---|---|
| `serve-mcp` | `--http`, `--cwd <project-root>`, `--harness <id>` | Start the MCP server over stdio (the default). `--cwd` selects the project root whose `.metaproject/` workspace is exposed; this is what makes editor/client launches independent from their process cwd. `--http` switches to the isolated localhost-only HTTP/SSE transport, which additionally requires `http.enabled=true` in the module's manifest entry. `--harness <id>` (or `KERYX_HARNESS`) binds a cross-harness memory identity once at launch; an unrecognised id refuses to start. Bare `mcp` is an alias for `serve-mcp`. |
| `integrate` | `<cursor\|claude\|opencode\|vscode\|generic\|all>` (comma-separated; default `all`), `--dry-run` | Merge-safely wire this project into an editor/agent's MCP client config: `cursor` → `.cursor/mcp.json`, `claude` → `.mcp.json`, `opencode` → `opencode.json` (all project root), `vscode` → `.vscode/mcp.json`, `generic` prints a ready snippet and writes no file. `all` targets cursor + claude + opencode only — `vscode` is deliberately opt-in and must be named explicitly. `cursor`/`claude` add `mcpServers.keryx = { command: "keryx", args: ["mcp","serve","--cwd","<absolute-project-root>"] }`; `opencode`'s shape differs — `mcp.keryx = { type: "local", command: ["keryx","mcp","serve","--cwd","<absolute-project-root>"], enabled: true }`; `vscode`'s shape differs again — VS Code's native MCP config uses a top-level `servers` key (not `mcpServers`), each entry requiring `"type": "stdio"`: `servers.keryx = { type: "stdio", command: "keryx", args: ["mcp","serve","--cwd","<absolute-project-root>"] }`. Every runtime's entry is marked with a managed sentinel, preserving existing servers/keys and staying idempotent. Also sets `modules.mcp.enabled=true` in `metaproject.json` and probes the optional SDK (printing `bun add @modelcontextprotocol/sdk` when absent — it never auto-installs or opens a network connection). `--dry-run` prints the planned change and writes nothing. |
| `integrate --remove` | `<cursor\|claude\|opencode\|vscode\|generic\|all>` (default `all`) | Remove ONLY the managed `keryx` server (and its sentinel) from each runtime's client config, leaving other servers and user content intact. A no-op when nothing is installed. |

### Retired spellings

The publisher surface was renamed so that `mcp` means one direction only
(D-04, `docs/requirements/keryx-mcp-servers/decisions.md`). Every retired
spelling still runs and prints one line naming its replacement — nothing was
removed, so existing scripts keep working:

| retired | current |
|---|---|
| `keryx mcp serve` | `keryx serve-mcp` |
| `keryx mcp install --runtime <editor>` | `keryx integrate <editor>` |
| `keryx mcp uninstall --runtime <editor>` | `keryx integrate --remove <editor>` |

**codex CLI** is not an `integrate` target here — its client config is a single GLOBAL
`~/.codex/config.toml`, not a project-local file, and it already ships its own safe,
native installer for it: run `codex mcp add keryx -- keryx serve-mcp --cwd
<project-root>` once (`codex mcp remove keryx` to undo). `modules.mcp.enabled=true`
still needs one `keryx integrate <any>` run, since codex's own installer
has no notion of the keryx manifest. Headless codex needs `codex exec
--approve-for-me` — plain `codex exec` silently cancels MCP tool calls without it.

`init` also offers to enable the MCP server interactively (default **No**); the
`--mcp` / `--no-mcp` flags set it non-interactively (`opencode` is also offered as a
runtime choice at that prompt). The default non-interactive `init` never enables MCP
nor writes a client config.

## mcp (consumer): connecting keryx TO other MCP servers

Everything above is keryx **as** an MCP server. This is the other direction:
third-party MCP servers that `keryx shell` connects to, so the model can use
their tools.

```
keryx mcp list [--json]
keryx mcp add <name> [-e KEY=value]… [--scope user|project] [--force] -- <command…>
keryx mcp add --transport http|sse <name> <url> [--header "K: V"]…
keryx mcp remove <name> [--scope user|project]
keryx mcp enable | disable <name>
keryx mcp trust | untrust <name>
keryx mcp doctor [name] [--json]
keryx mcp auth <name>
keryx mcp logout <name>
```

| Command | Description |
|---|---|
| `list` | Every configured server with its source tag (`user`, `project`) and whether it is disabled. `--json` adds the resolved entry, with `env` and `headers` reduced to `set`/`unset` — never the values. An empty list names the two files that were read, because "no servers" and "your config is somewhere keryx does not look" are different problems. **Exit codes:** a problem in a FOREIGN config keryx merely reads for compatibility (Cursor's `~/.cursor/mcp.json`, Claude Desktop's `~/.claude.json`, a project's own `.mcp.json`, Grok's TOML config) prints under a `warnings:` block (a `warnings` array alongside `problems` in `--json`) and never blocks — exit `0`. Only a problem in keryx's OWN native config (`.keryx/mcp-servers.json`, either scope) still exits `1`. |
| `add` | Writes a native entry. The stdio form REQUIRES `--` before the server's command: without it, `keryx mcp add fs -- npx pkg --json` could not tell whose `--json` that is. `-e` is repeatable. `--scope user` (default) writes `mcp-servers.json` in the keryx config dir, owner-only; `--scope project` writes `<root>/.keryx/mcp-servers.json`, which is meant to be committed. An existing name is refused unless `--force`. |
| `add --transport http\|sse` | A remote server by URL, with repeatable `--header "Name: value"`. `sse` is an alias of `http` — streamable HTTP negotiates it, so it is not a separate transport. |
| `remove` | Deletes a native entry. With `--scope` omitted it resolves which file actually defines the name, and refuses when both do rather than guessing which one you meant. |
| `enable` / `disable` | A personal overlay in the keryx config dir, never an edit to the config file. Disabling a server your project committed produces no diff for your colleagues; enabling one the project disabled works for the same reason. |
| `trust` / `untrust` | Approve (or withdraw approval for) a PROJECT-scoped server. See "Project servers need approval" below. Prints the command it would launch before recording anything. |
| `doctor` | Config problems, a real connection attempt, the tool count, and every tool that had to be skipped with the reason why. `--json` for the machine-readable form. Exits non-zero when anything needs you. |
| `auth` | Runs a remote server's OAuth flow in your browser and stores the result owner-only. The only command that opens a browser — see "Servers that need a login" below. |
| `logout` | Forgets a stored credential. Needed because a revoked refresh token cannot be repaired by re-running `auth`, and because a server removed from the config leaves its credential behind. |

**Config files.**

| File | Role |
|---|---|
| `<keryx config dir>/mcp-servers.json` | User-global. Owner-only (0600) — `env` values are often tokens. |
| `<project>/.keryx/mcp-servers.json` | Project-scoped, meant to be committed. Wins over the user file for the same name (replace, not field-merge). |
| `<keryx config dir>/mcp-servers-disabled.json` | Your personal enable/disable overlay. Wins over both, in either direction. |
| `<keryx config dir>/mcp-credentials.json` | OAuth tokens from `keryx mcp auth`. Owner-only (0600), never committed, never printed. |

`${VAR}` and `${VAR:-default}` expand in `command`, `args`, `env`, `url` and
`headers` at load time.

**What the model sees.** Two tools, `search_tool` and `use_tool` — not one
registered tool per MCP tool, however many servers you connect. The model
searches for a tool by description, then calls it by qualified name
(`server__tool`). The trade this buys is a tool surface whose cost does not
grow with your server list; the cost is that the model cannot see a tool it
has not searched for.

**Project servers need approval.** A server in `<project>/.keryx/mcp-servers.json`
is committed, which means it is a command *someone else wrote* the moment you
clone the repository. keryx will not start one until you have said so:

```
$ keryx mcp list
docs (project) (needs approval) stdio — npx -y some-docs-mcp

1 project server(s) are not started until approved — a committed config is code someone else wrote.
Read what it launches above, then: keryx mcp trust <name>
```

The approval is bound to the exact command, so a later commit that changes
what `docs` runs needs approving again. It is stored in your own config
directory, never in the repository. Your own `keryx mcp add` servers
(user scope) need none of this.

**Remote servers and their credentials.** A `url` server is dialled over
streamable HTTP and is otherwise identical to a local one: same catalog,
same `search_tool`/`use_tool`, same approval gate, same result cap, same
trust rule for project scope.

Credentials come from the environment, two ways:

```bash
keryx mcp add linear --transport http https://mcp.linear.app/mcp \
  --header 'Authorization: Bearer ${LINEAR_TOKEN}'

# or, equivalently
keryx mcp add linear --transport http https://mcp.linear.app/mcp \
  --header 'X-Whatever: v'   # plus, in the config file: "bearer_token_env_var": "LINEAR_TOKEN"
```

If the variable is **unset**, keryx does not dial. It does not send
`Bearer ` and let the server reject it — a hollow credential produces a 401
that reads as the server being broken, and on a server that treats an empty
bearer as anonymous it may be accepted as the wrong identity. Instead:

```
$ keryx mcp doctor linear
linear [user] http: needs_auth — header "Authorization" needs LINEAR_TOKEN, which is unset
  unset: Authorization
```

An explicit `Authorization` header wins over `bearer_token_env_var` if you
somehow write both.

**Servers that need a login: `keryx mcp auth`.** A remote server that has no
header and no `bearer_token_env_var` may want OAuth instead. One command:

```
$ keryx mcp auth linear
Opening your browser to authorise "linear"…
Authorised "linear" — stored credential, valid for about 60 more minute(s).
Stored owner-only in /home/you/.local/share/keryx/mcp-credentials.json.
```

Four things about it are deliberate:

| | |
|---|---|
| **Only this command opens a browser.** | Starting `keryx shell` never does. A session that launched a consent screen you did not ask for, or blocked on a headless box waiting for a click nobody will make, are both worse than a refusal that names the command. |
| **It exits non-zero without a terminal.** | In CI or over a pipe it refuses immediately rather than hanging for five minutes. |
| **Tokens live in one file.** | `mcp-credentials.json`, owner-only (0600), keyed by server name **and** URL — repointing a server at a different host does not send it the credential issued to the first one. Nothing is written to `mcp-servers.json`, and no command prints a token. |
| **The callback is loopback-only.** | `127.0.0.1` on an ephemeral port, `state` validated, one request served, then closed. |

`doctor` reports a server that needs this as `needs_auth` and names the
command — including when a stored credential has expired beyond refresh or
the authorisation server has revoked it:

```
$ keryx mcp doctor linear
linear [user] http: needs_auth — no stored credential; run `keryx mcp auth linear`
```

If the server has a header or a `bearer_token_env_var`, `keryx mcp auth`
says so and changes nothing: it would be starting a flow that cannot help.

Optional, in the config entry:

| Field | Effect |
|---|---|
| `"oauth": {"clientId": "…"}` | Use a client you registered yourself; keryx then registers none dynamically. |
| `"oauth": {"scopes": ["read"]}` | Request specific scopes at registration. Without it you get whatever the server issues by default. |
| `"oauth": {"callbackPort": 8765}` | A fixed loopback port, for an authorisation server that pre-registered one exact redirect URI. Ephemeral otherwise, so two flows cannot collide. |
| `"oauth": false` | This server is public; never diagnose it as needing a login. |

`keryx mcp logout <name>` forgets the stored credential. Re-running
`keryx mcp auth` does **not** repair a revoked refresh token — the
authorisation server rejects it before any browser opens — so forgetting
it first is the way back.

**Three things keryx refuses on purpose.** Each of these is a working
configuration elsewhere and a refusal here, so `doctor` names it rather
than reporting a generic failure:

| Refused | Why |
|---|---|
| A **redirect** (`3xx`) | `fetch` follows up to twenty hops and only strips `Authorization` across origins — a custom credential header, which is the common MCP pattern, follows all the way. Configure the final URL. |
| A **username or password in the URL** (`https://user:pw@host/mcp`) | It appears in every message that names the URL, and the HTTP client drops it anyway: you would get the secret on screen and an unauthenticated connection. Put it in a header or `bearer_token_env_var`. |
| An **unset `${VAR}` in the `url`** | `https://api.example/${TENANT}/mcp` with `TENANT` unset is a *valid* URL addressing the wrong path, which otherwise reports as "nothing is listening" and sends you to check a server that is fine. |

**What `doctor` tells apart.** For a remote server, "failed" is not one
thing: nothing listening, a host that does not resolve, a rejected TLS
certificate (including the self-signed one a corporate TLS-intercepting
proxy presents), an HTTP error by status, credentials the server refused, a
handshake that never completed, a redirect, and a URL that serves a web
page rather than MCP each get their own message. `doctor` exits non-zero whenever something needs
you — including a server awaiting `trust` or a variable you have not set.

**In a session: `/mcp`.** Inside `keryx shell`, `/mcp` lists the servers
keryx is connected to — status, tool count, why a failed one failed, and
the exact `keryx mcp trust <name>` a held one is waiting for. It reads the
session's live state and never dials anything itself, so opening it is
free. A server that holds session-trusted tools carries a `[trusted]` marker
with their count. `/mcp trust list` prints every trusted tool by full name;
`/mcp trust revoke <server__tool>` (or `all`) removes grants. Both also run
while the agent is busy and in the readline shell. See
[Permission modes](./guides/permission-modes.md#trusting-one-mcp-tool-for-the-session).

Do not confuse it with `/integrate`, which is the opposite direction:
that is where keryx ITSELF is registered into an editor's MCP config. (The
CLI `integrations` verb, one letter different, is a separate command: it
installs Keryx's own hooks/instructions into another coding agent, not MCP
wiring.)
`/mcp` meant the installer before this release and now means the
consumer, matching what `keryx mcp` has meant on the command line since
the rename.

**Approval of tool calls.** Every `use_tool` call goes through the same approval gate as
`shell_exec` and `apply_patch`. Under `--trust` a call still asks, and with no
approver present (headless) it is denied rather than allowed. A server's own
"this tool is read-only" annotation is shown to the model as a hint and is
never allowed to skip the prompt.

The prompt for an MCP call names the **server** and the **tool** on their
own lines, above the arguments, and never offers "always allow". Both are
deliberate: a tool call's arguments are written by the model, so nothing
in them may be able to push the tool's identity out of view, and an
"always" grant would store a pattern the model chose in your permission
file.

**Environment.** A server is spawned with your environment minus two things,
stripped independently and for independent reasons — the same strip, built
once in `buildMcpChildEnv` and used by every surface that launches an MCP
server (`keryx shell`, `keryx mcp doctor`, and an ACP client's own servers
under `keryx acp`; see "MCP servers from the client" above):

- **Anything credential-SHAPED**, by name or by value: provider keys
  (`ANTHROPIC_*`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, …), forge and cloud
  tokens (`GITHUB_TOKEN`, `NPM_TOKEN`, `AWS_*`), agent sockets
  (`SSH_AUTH_SOCK`), credential-file pointers (`NETRC`, `KUBECONFIG`, …), the
  whole `KERYX_*` namespace, any variable whose name says it holds a token,
  key, password or credential, and any value shaped like
  `scheme://user:pass@host` wherever it turns up.
- **Every variable your saved config (`auth.json`) declares**, removed by the
  exact NAME it is saved under — whatever that name is. This catches what
  the shape rule cannot: the "add custom provider" wizard saves an API key
  under whatever env-var name it is given, which may carry none of
  KEY/TOKEN/SECRET (`MY_LLM_GATEWAY`, say). That name would otherwise reach
  every server you launch, indistinguishable from a variable you exported
  yourself — and it holds whether or not THIS run has actually loaded the
  key into its own process yet: `keryx mcp doctor` and `keryx shell --print`/
  `--no-tui`/non-TTY never call the function that would, but the strip reads
  the same saved names straight off disk, so it applies there too, not only
  on a path that happened to load them first.

A server that genuinely needs one of these takes it explicitly — `-e` for a
stdio server, its own `env` entry either way — which is a decision you made
rather than a default you inherited; an explicit entry always wins over both
strips, even for a name your saved config declares. Its stderr is captured,
not inherited, so it cannot write to your terminal.

```
$ keryx mcp add fs -- npx -y @modelcontextprotocol/server-filesystem ~/notes
Added "fs" to /home/you/.local/share/keryx/mcp-servers.json (created).
Run `keryx mcp doctor fs` to check it connects.

$ keryx mcp doctor fs
fs [user] stdio: connected
  file: /home/you/.local/share/keryx/mcp-servers.json
  tools: 14
```

Not yet in this release: OAuth, importing servers you already configured in
Cursor/Claude/`.mcp.json`, and a TUI view. See
`docs/requirements/keryx-mcp-servers/`.

Tool and resource exposure is filtered by the manifest's `expose.modules` list — a
disabled module is hidden from `tools/list` and `resources/list`.

Unlike every other opt-in command, `mcp serve` **hard-fails** (prints an actionable
message and exits `1`) when the optional `@modelcontextprotocol/sdk` dependency is
not installed — this is the one sanctioned exception to graceful degradation. An
unknown subcommand prints an error and exits `1`.

SAC tools registered in `src/mcp/tools.ts` (`sac.overview`, `sac.read`,
`sac.collaboration`, `sac.propose`, `sac.review`) refuse HTTP with
`{ code: "sac_transport_denied" }` before workspace discovery. See
[Shared Agent Context](./guides/shared-agent-context.md).

Slate tools, registered in the same file, are the external hand onto the
task-local scratchpad keryx's own shell/TUI/`harness run` already keep:
`slate.open`, `slate.writeSeed` and `slate.close`. All three mutate, all three
are `externalSessionId`-scoped and never reachable through a different id, and
all three refuse HTTP with `{ code: "slate_transport_denied" }` before storage
is touched — the same local-stdio-only boundary as `sac.*`. A closed slate with
a bound workspace dispatches its Seeds into the ordinary SAC propose/review
pipeline, so the human `confirm-review` gate above still stands between an
external Seed and real project knowledge; a slate that never bound loses
nothing, and surfaces at the next `keryx workspace catch-up` as an
`unbound-candidate`. There is no CLI verb — the surface is these three tools
only. See [Slate for external agents](./guides/slate.md).

---

## retention

Bounds stores that grow with every routed command or refused write and that
nothing else prunes: `.metaproject/data/gdctx/raw` and `artifacts` (one file
per `keryx ctx rg`/`ctx read`/`ctx run` invocation — see [`ctx`](#ctx)), and
the per-refused-write conflict sidecars each SAC owner writer leaves under
`.metaproject/workspaces/<id>/<owner>-write-conflicts/` when a proposal's base
version no longer matches the target (see [`workspace`](#workspace) `review`).
Neither store had any retention logic before this command shipped, and gdctx's
was measured at over 300 MiB and growing across two flow reports taken hours
apart.

```
keryx retention status [--json]
keryx retention sweep [--apply] [--target <id>]... [--max-age-days <n>] [--max-bytes <n>] [--json]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `status` | `--json` | Read-only inventory: for each target, its directory, entry count, bytes on disk, and what the policy would remove right now. Touches nothing. |
| `sweep` | `--apply`, `--target <id>` (repeatable), `--max-age-days <n>`, `--max-bytes <n>`, `--json` | Applies the retention policy. **Dry run by default** — without `--apply`, nothing is removed and the report shows exactly what would go. `--target` restricts the run to one or more target ids from `status`. `--max-age-days`/`--max-bytes` override every target's own cap uniformly for this run only. |

**Policy.** Two axes, oldest-first, the same shape the [wiki freshness
queue](#wiki) already caps a single growing file by (lines + bytes) — adapted
here for a directory of many small immutable files instead of one log:

- **Age** is primary. gdctx raw logs and artifacts are the evidence behind
  routed-search summaries an agent may still want to open, so retention
  trades recoverability against size deliberately: 14 days by default for
  gdctx, 30 days for owner write-conflict sidecars (an actual refused write an
  operator may want to reconcile, not routine search chatter).
- **Total bytes** is the backstop, applied only after the age cutoff, evicting
  the oldest remaining entries until the target is back under its cap. Age
  alone does not bound a burst — a single day of heavy `ctx rg` use can add
  gigabytes inside the age window regardless of how old anything else is.
  Defaults: 200 MiB for `gdctx-raw`, 50 MiB for `gdctx-artifacts`, 20 MiB per
  discovered `owner-write-conflicts` directory.

Entry count is deliberately not its own axis — for these stores it never fires
before the byte cap already would.

**Unreachable stores.** A target directory that cannot be listed, an entry
that cannot be sized, or an entry that cannot be removed marks that target
`incomplete` with the specific reason — never folded into a clean success. A
problem discovering targets at all (e.g. `.metaproject/workspaces/` itself
unreadable) is reported separately as a discovery issue and also folds the
whole report to `incomplete`, since a target that was never found is not the
same thing as a target with nothing in it. Either way the command then exits
`1`.

**Scope.** This sweeps the local stores named above only. Content already
relayed to an agent, copies exported elsewhere, and git history are out of
scope and are never touched or promised erased by it — this command bounds
size, it does not implement AC-29's tombstone/forget semantics.

---

## remote

Previews how a reply is written for the Telegram remote control, without
sending anything. It needs no bot token, no network and no running session.

```
keryx remote format-sample [--mode auto|rich|html|plain] [--full] [--json]
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `format-sample` | `--mode <mode>`, `--full`, `--json` | Prints one fixed reply (a heading, a table, a numbered list with a nested bullet, task items, a rule and a quote) the way each rendering mode would send it. `--mode` limits it to one mode, `--full` prints the whole rich message as JSON instead of a count of its blocks, `--json` is machine-readable. An unknown `--mode` exits `1` and names the valid ones. |

The mode a running session uses is the `remote.rendering` setting (`auto`,
`rich`, `html` or `plain`; default `auto`). Change it with `/rendering <mode>`
in the shell or the "Telegram rendering" row of `/settings`; `/channels` shows
the mode in effect and the last fallback. See
[Drive keryx remotely](./guides/drive-keryx-remotely.md#how-replies-look-in-telegram).

---

## forgetting

Read the deletion trail at `.metaproject/data/forgetting/journal.jsonl` — what
was removed, when, at whose request, and on what basis. Read-only; this command
never writes to the trail. `keryx sync --apply` is the only thing that appends
to it.

```bash
keryx forgetting trail [--limit <n>] [--json]
keryx forgetting lookup "<ref-or-path>" [--layer <layer>] [--search] [--json]
```

`trail` prints the records newest first, with the coverage measured from the
file itself: how many records exist, which layers have ever had a removal
recorded, and which layers every record names as untouched.

`lookup` answers one identity. By default the match is exact on a removal's
`ref` or `page` — there is no fuzzy fallback, because a lookup that silently
answers with an adjacent record is worse than one that says it has none.
`--search` is the separate phrase-matching mode (over `ref`, `page` and
`title`); every hit reports which field matched and which layer it came from.
`--layer` narrows an identity lookup to one knowledge layer.

**Verdicts.**

| Verdict | Meaning | Exit |
|---|---|---|
| `recorded-removed` | the trail names this as removed, with when/who/why | 0 |
| `no-removal-recorded` | the trail was read and names no removal of it | 0 |
| `trail-absent` | nothing has ever been appended to the trail here | 0 |
| `trail-unreadable` | the trail exists and could not be read — removed and never-recorded cannot be told apart | 2 |

**The bound on a negative answer.** The trail records removals a reconcile
*observed*. An entry deleted with `rm` and never reconciled leaves no record, and
neither does any layer the reconcile does not write for. So
`no-removal-recorded` means exactly "nothing here records a removal" and never
"this never existed"; every rendering of it carries that caveat plus the
coverage that bounds it.

**Who else reads this trail.** `keryx memory search` (when a search returns
nothing), `keryx wiki check-links` (for each broken link) and `keryx gdgraph
affected` (for a target that is not a node) all consult the same module, so the
trail is read whether or not this verb is typed.

---

## lab

A working environment without internet on your computer: keryx, a copy of the
project and a local model in an isolated Docker network. Use it to try how
keryx works in a closed corporate network, or to let an agent work on code that
must not leave the computer.
[Work without internet](guides/work-without-internet.md) goes through it step by
step.

```bash
keryx lab up [--project <dir>] [--model <id>] [--model-on container|host] [--with-deps] [--name <name>] [--yes]
keryx lab pull <id> | --file <path.gguf>
keryx lab models [--json]
keryx lab shell [--name <name>]
keryx lab check [--name <name>] [--json]
keryx lab changes [--name <name>]
keryx lab down [--name <name>] [--delete-work] [--delete-models]
```

It needs Docker Engine 28 or newer (Docker Desktop, OrbStack or Docker on
Linux). Older versions cannot close the way from a container to your computer.

`keryx lab up` shows the models that fit in memory and what it will download,
asks once, and then:

1. builds the keryx image from this copy of keryx, and downloads llama.cpp and
   the model. The model is checked by its SHA-256. This is the only step with
   internet, and the project takes no part in it;
2. copies the last commit of the project into a Docker volume. Uncommitted
   changes and files outside git, such as `.env`, stay out;
3. starts keryx and the model in a network without internet;
4. looks for a way out (see `keryx lab check`) and asks the model for a tool
   call. If that fails, the lab stops and keryx says why. With the model on
   the Mac the agent also gets a first task, for five minutes at most;
5. opens keryx shell inside.

| Command | What it does |
|---|---|
| `up` | Start the lab of this project, or go on with its saved copy. A second start needs no internet. |
| `pull` | Download a model ahead of time, or add a GGUF file from disk. keryx shows the sum of your own file and asks before it uses it. |
| `models` | The models keryx knows, their size, the memory they need, and whether they are downloaded. |
| `shell` | Open keryx shell in a running lab. |
| `check` | Try internet names, IPv4, IPv6, UDP, DNS and this computer from inside the lab. The same attempts run first in an ordinary container, so a path that was closed there as well is reported as `not proven`. |
| `changes` | Bring the commits of the branch that is checked out in the lab to the branch `lab/<name>` of your project. Your folder and current branch do not change. |
| `down` | Stop the lab. The copy and the models stay; `--delete-work` and `--delete-models` delete them after a question. |

| Option | Meaning |
|---|---|
| `--model-on host` | Default on a Mac with Apple silicon. Docker gives containers no GPU there, so the model runs beside Docker, in a macOS sandbox that cannot open connections, write files or start programs. |
| `--model-on container` | Default elsewhere. The model runs in Docker on the CPU. It works for a check, and it is slow for real work: on 4 cores the first request of keryx took six minutes to read. |
| `--with-deps` | Prepare the packages of an npm, pnpm or Bun project, so that its tests run inside. See below. |
| `--name` | Several labs at once, each with its own network, copy and key. The default is the name of the project folder. |
| `--yes` | Answer yes to the questions of `up`, except one: a running lab is not stopped for a download without asking. The terminal is still required. |

With `--with-deps` the packages arrive in two steps. A download container gets
only the package manifests (without scripts), the lock file and patches of
the last commit, and downloads the packages without running anything. The
servers of the lock file are shown before you agree, and the download can reach
no other server. Where Docker is set to use a proxy, it goes through that proxy. Then a container without
any network installs them into the copy of the project and runs the install
scripts. If a script needs internet, the packages are installed without scripts
and keryx says so. The lock file must be in the top folder of the project.
`.npmrc` and `.pnpmfile.cjs` are not given to the download, so packages from a
private registry, and packages from git, are not supported. The lab has its own versions of
Node, npm, pnpm and Bun and does not use the version the project names.

Exit codes: `0` the lab works, `1` the isolation or the model did not pass, `2`
wrong arguments, or Docker, memory or disk space is missing, `3` a person said
no, or an agent ran the command.

`up`, `pull`, `shell`, `changes` and `down --delete-…` are for a person at a
terminal: an agent cannot run them.

**Treat the branch `lab/<name>` as code from a stranger.** An agent wrote it.
Read it before you switch to it: after a checkout your tools may run scripts
from it by themselves. `changes` lists such files.

The lab relies on Docker for its isolation. It does not protect from a fault in
Docker or the kernel, and it does not close the internet for the other programs
on your computer. A GPU inside a container and a project folder mounted
directly are not supported yet.

## worktree

Get a linked git worktree ready to work in, and carry what it learned out
before it is removed. Every command refuses outside a git repository, and none
runs `git stash`, `git add`, a commit or a push.

```bash
keryx worktree create <name> [--base <ref>] [--branch <b>] [--path <dir>] [--json]
keryx worktree prepare [--only env,deps,ports,indexes] [--json] [--force]
keryx worktree promote [--store memory,learning] [--dry-run] [--entry <id-or-path>]... [--json]
keryx worktree env
keryx worktree exec -- <command> [args...]
keryx worktree status [--json]
keryx worktree remove <name> [--keep-branch] [--force]
```

`create` runs `git worktree add` on a new branch (default name: `<name>`, default
start point: `origin/main`, default path: `<main checkout>/.claude/worktrees/<name>`)
and then `prepare`. If prepare fails the worktree is kept and the failure is
reported; fix the cause and run `prepare` inside it.

`prepare` is idempotent and refuses the main checkout. It copies the configured
`.env` files from the main checkout (only files git ignores in the worktree; an
existing file is kept unless `--force`), prepares each dependency directory
(skip when the lock files are unchanged, otherwise a copy-on-write clone and
then install only if needed), allocates one port per configured name, and
rebuilds the memory index from the worktree's own files. It reports names, never
file contents. Everything it records about the worktree lives in the worktree's
own git directory, so the working copy stays clean.

`promote` lists the worktree's uncommitted memory entries and its accepted
project-scope learning entries; `--dry-run` only lists. Without a terminal only
`--dry-run` works. Memory entries are copied into the user memory area under a
file lock and tagged with the source project and branch; learning entries go
through `keryx learn promote`, which still asks for a typed confirmation.

`env` prints `export` lines for the worktree's ports (`eval "$(keryx worktree env)"`),
and `exec` runs one command, without a shell, with those ports in its
environment.

`status` shows the checkout label, ports, dependency state, the names of the
env files present, the last prepare, and unpromoted entries.

`remove` finds the worktree by directory name, branch or path. It refuses, unless
`--force`, when the worktree holds unpromoted entries or uncommitted changes. It
frees the worktree's ports, runs `git worktree remove`, and deletes the branch
with `git branch -d` unless `--keep-branch` (with `--force`, `-D`).

Settings live in `.metaproject/worktree.config.json` (optional): `envFiles`,
`dependencies`, `ports`, `prepare.rebuildIndexes`.

---

## workspace

Shared Agent Context operator surface. Thin argv adapter over `src/sac/`
(`src/commands/workspace.ts`). JSON on stdout; `--explain` human text on
stderr. Actor is always the local OS user — there is no `--actor`. Full help:
`keryx workspace --help`. **`keryx commands` omits this verb.**

```
keryx workspace create --title <title> [--component <workspace-relative-ref>]
keryx workspace list [--include-archived]
keryx workspace show <workspace-id>
keryx workspace add-resource <workspace-id> --kind <kind> --uri <workspace-relative-ref> [--revision <revision>]
keryx workspace remove-resource <workspace-id> --uri <workspace-relative-ref>
keryx workspace rename <workspace-id> --title <title>
keryx workspace archive <workspace-id>
keryx workspace overview <workspace-id> [--max-items N] [--max-tokens N] [--explain]
keryx workspace read <workspace-id> <item-id> [--max-items N] [--max-tokens N] [--explain]
keryx workspace propose <workspace-id> --kind <decision|wiki-update|memory-entry|follow-up|contract-change|risk> --session <session-id> [--note <one-line>]
keryx workspace list-proposals [<workspace-id>]
keryx workspace review <workspace-id> <proposal-id> --decision <accepted|rejected|dismissed> [--reason <reason>] [--idempotency-key <key>] [--confirm-token <token>]
keryx workspace confirm-review <workspace-id> <proposal-id> [--acknowledge-security]
keryx workspace catch-up [--workspace <workspace-id>] [--json] [--include-lifecycle-flags]
keryx workspace dismiss-candidate <evidence-path|session-id> [--reason <reason>] [--evidence <path>]
keryx workspace handoff <workspace-id> --to <subject> --artifact <ref>
keryx workspace collaboration <workspace-id>
keryx workspace policy-readiness
```

| Subcommand | Flags / args | Description |
|---|---|---|
| `create` | `--title`, `--component` | Create `.metaproject/workspaces/<id>/workspace.json`. |
| `list` | `--include-archived` | List workspaces visible to the local actor. Archived ones are hidden unless asked for. |
| `show` | `<workspace-id>` | Print the manifest. |
| `add-resource` | `--kind`, `--uri`, `--revision` | Attach a workspace-relative typed ref. |
| `remove-resource` | `<workspace-id>`, `--uri` | Detach a resource by its ref. |
| `rename` | `<workspace-id>`, `--title` | Change the workspace title. |
| `archive` | `<workspace-id>` | Archive a workspace. `list` hides archived ones unless `--include-archived` is passed. |
| `overview` | `--max-items` (default 32), `--max-tokens` (default 4096), `--explain` | Bounded FWK overview + access receipt. Mandatory overflow → `context_overflow` and no receipt. |
| `read` | `<item-id>`, `--max-items` (default 1), `--max-tokens` (default 4096), `--explain` | Progressive read of one overview item. |
| `propose` | `--kind`, `--session`, `--note` | Immutable `proposed` record from a completed session wrap-up. |
| `review` | `--decision`, `--reason`, `--idempotency-key`, `--confirm-token` | Terminal review. `accepted` goes through real wiki/memory/skill owner writers and requires `--confirm-token`, minted only by `confirm-review`. Same idempotency key replays. A `wiki-update`/`memory-entry` accept also returns a dedup/conflict hint (duplicates/conflicts against already-accepted entries) and, when non-empty, an optional model-judge annotation — both informational only. |
| `list-proposals` | `[<workspace-id>]` | List proposals — for one workspace, or across all of them when the id is omitted. |
| `confirm-review` | `<workspace-id>`, `<proposal-id>`, `--acknowledge-security` | Mint the `--confirm-token` a `review --decision accepted` call needs. Run this yourself in a real, approval-gated shell — no tool call (MCP or `keryx-shell`) can mint one. **When the proposal's security gate is `needs-approval`, it prints what the scan found and in which evidence, and then refuses unless `--acknowledge-security` is passed** — the flag is the record that a human read the findings, and the token carries that fact to `review`. A clean proposal claims no acknowledgement; a proposal whose gate cannot be read is refused rather than assumed to have passed. Before 0.2.75 the flag did not exist and a `needs-approval` proposal could not be accepted by any route; 0.2.74 briefly passed the acknowledgement unconditionally, which made the gate unfirable. |
| `dismiss-candidate` | `<evidence-path\|session-id>`, `--reason`, `--evidence` | Dismiss an `unbound-candidate` that `catch-up` surfaced — a wrap-up whose session never bound to a workspace. Takes either the evidence path directly or a session id, which resolves to that session's newest slate archive. |
| `catch-up` | `--workspace`, `--json`, `--include-lifecycle-flags` (default on) | Pull-based `cwd`-scoped digest: pending proposals, blocked runs, unbound-candidate wrap-ups, sessions of unknown fate, and a lifecycle-flags section for any workspace/memory-entry/wiki-decision whose recorded module no longer resolves in the code graph. Report-only — never writes. |
| `handoff` | `<workspace-id>`, `--to`, `--artifact` | Record that work moved to another participant. The recorded `from` is always the subject the authorization server resolved for the caller — there is no flag that sets it (`--from` is refused by name), so `handoff.from` can never be a string a caller typed; a payload missing `to` or `artifact` is refused rather than written empty. |
| `collaboration` | `<workspace-id>` | Read-only collaboration overview: references, plus the handoffs `handoff` recorded. An empty `activity` means none were recorded — before `handoff` existed it meant none could be. |
| `policy-readiness` | — | Diagnose the opt-in policy-experiment chain. Exit `1` when `!integrityReady`. |

Unknown options are rejected. Propose/review use
`createHarnessProposalLifecycleService` (real owner writers). There is no
session↔workspace auto-bind — except in `keryx shell`/TUI/`harness run`,
where an action-intent turn resolves-or-creates one automatically by agent
judgment (`/goal <text> [--workspace <id>] [--auto [N]]`, or `harness run
--goal ... [--workspace <id>]`); a completed attempt dispatches its own
wrap-up proposal without a manual `propose` call. Operator guides:
[Shared Agent Context](./guides/shared-agent-context.md),
[`/goal`](./guides/goal.md).

## Session shell task commands

Both shell surfaces support `/tasks`, `/tasks output <task_id> [cursor]`, and
`/tasks kill <task_id>`. Output reads report `next_cursor` without consuming
the agent's reader. Kill stops the supervised process group without a model
turn. These commands operate only on tasks tracked by this session.
In the TUI, unknown slash commands display a collapsible available-command
list with an eight-line preview (Ctrl+O, then Enter to expand).

## hub

Team Hub prototype for canonical project context, immutable code snapshots and human-gated publication. It is separate from local `flow` state and from `keryx serve`. Run `keryx hub --help` for the exact supported arguments. The `machine` subcommands, which let a Hub run Keryx sessions on this computer, are under [hub machine](#hub-machine).

```bash
keryx hub serve
keryx hub status
keryx hub session-sync [off|manual|auto]
keryx hub update [version] [--check|--dry-run] [--install-dir path] [--yes]
keryx hub mcp --url https://hub.example.com/mcp [--token-env NAME]
keryx hub connect --url http://127.0.0.1:7331 --project <id> [--token-env NAME]
keryx hub import [--token-env NAME]
keryx hub sync [--token-env NAME]
keryx hub submit --message <text> [--token-env NAME]
keryx hub pull [--revision <id>] [--apply] [--token-env NAME]
keryx hub fetch --delivery <id> [--token-env NAME]
```

`serve` uses the `KERYX_HUB_*` server environment. Client credentials use `KERYX_HUB_TOKEN` or the named environment variable; they are never saved in the checkout. `connect` explicitly binds each checkout with a distinct identity and records the authoritative binding in permission-restricted user configuration outside the repository. HTTPS is required for non-loopback URLs.

`status` reads only this checkout's authoritative local binding and prints one JSON document with `url`, `projectId` and `checkoutId` and a `syncedHistory` sentence stating that synced session history is private to its author by default, that a session shared with the project can be read by everyone with access to the project (agents and shared tokens included), that it is stored on the Hub without application-level encryption and that whoever runs the Hub can read all of it. The sentence is the same whatever the session sync mode. It requires no token, makes no HTTP requests and does not change project/configuration files or Git state. An unconnected checkout prints a clear message; a malformed or unreadable binding fails with a sanitized error. The repository mirror is never used as a fallback.

`session-sync` shows or sets whether this checkout's interactive sessions sync to the Hub: `off` (the default), `manual` (history is sent only on command) or `auto` (after every completed turn). Without an argument it prints the current mode; with a mode it stores it in the checkout's Hub binding (both copies) and prints it. A binding value that is not exactly `manual` or `auto` counts as `off`. Re-connecting the checkout to the same Hub and project keeps the mode, and a checkout that is not connected refuses the change. For `manual` and `auto` the command also states that synced history is private to its author by default, is stored on the Hub without application-level encryption and can be read by the Hub operator, and that it needs a personal token in the environment variable the binding names. The command needs no network and no token, and `status` output does not depend on the mode.

`update` operates on a release-installed Hub on this computer, outside the checkout. Run it on the Hub server, for example through an existing SSH session. The default installation is `~/keryx-team-hub`; choose another with `--install-dir`. An omitted version means the latest stable published release; explicit stable versions accept an optional `v` prefix. `--check` reports release availability and `--dry-run` validates/previews without changing the installation, data or services. Normal update delegates to the installation-owned `hubctl` with its lock, artifact verification, consistent backup, copied-data trial and health checks. It inherits the terminal so the tool can request confirmation; `--yes` is the explicit noninteractive confirmation and cannot be combined with check/dry-run. CI builds the image; the server does not pull source or rebuild a checkout. A legacy source-build installation is refused until migrated. The tool and installation directories must be owned by root or the invoking Unix user and must not be writable by other users; root does not implicitly trust another account's executable. No project binding, Hub bearer or MCP privilege authorizes an update; the operator needs local installation/Docker access. The installed tool's failure status is preserved. Use `keryx hub update --help` for the complete syntax.

`mcp` is a local stdio bridge to the shared Hub MCP endpoint. It needs no checkout or local binding. The agent key comes from `KERYX_HUB_TOKEN` or `--token-env NAME`; optional Cloudflare Service Auth uses both `KERYX_CF_ACCESS_CLIENT_ID` and `KERYX_CF_ACCESS_CLIENT_SECRET`. Credentials are never accepted as raw flags. Remote URLs require HTTPS; loopback HTTP is allowed for local testing. Redirects are refused, stdout contains only MCP messages, and network failures do not automatically retry writes. See [Hub MCP clients](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-mcp/clients.md) for configuration and compatibility limits.

`import` reads bounded Markdown without executing OpenSpec and batches larger imports; imported content does not grant approval. It uploads six document kinds from fixed checkout roots: `spec` (`openspec/specs`, `openspec/changes`), `decision` (`.metaproject/wiki/decisions`), `wiki` (the rest of `.metaproject/wiki`), `memory` (`.metaproject/memory`), `rule` (`.metaproject/rules` and `.metaproject/skills/project-rules`, `.md` and `.mdc`) and `skill` (the rest of `.metaproject/skills`, and `.metaproject/project-skills`). Generated and machine-local data under `.metaproject/data`, flow state, configuration JSON and non-Markdown skill files are not uploaded, so a skill arrives as its Markdown instructions only. A document's kind is fixed at its first import. Before upload every document is scanned for secrets on this computer: a document with a secret finding, or one whose scan fails, is withheld, listed under `withheld` in the JSON result (path, kind, reason, policy ids — never the matched value) and on standard error, while the other documents are imported and the exit code stays 0. The secrets policy is on for this scan whatever the project's security configuration says; the entropy detector follows the project's configuration. The scan covers `keryx hub import` only: documents sent through the Hub web import form or directly to the Hub API are not scanned. A symlink is never followed: one at a path no kind would import is skipped, while a symlink at an importable path or any symlinked directory stops the import with an error naming the path. Update the Hub before any client; a Hub on the previous build refuses the new kinds with `invalid-kind` and nothing is stored. `sync` refreshes shared project context of every kind under XDG cache and preserves existing index/wiki content, adding only a managed index block and backup. Synced rules and skills stay in that cache; nothing installs them into the checkout's `.metaproject`.

`submit` sends tracked regular file bytes/modes and subsequent updates/deletions. Symlinks, submodules and unsafe/over-quota snapshots are refused. `pull` previews selected or named revision changes; `--apply` requires safe local state, refuses staged/local/untracked collisions and active Git operations, and records original bytes in a recovery checkpoint before writes. HEAD/index remain unchanged. An unchanged previously applied Hub snapshot can receive another selected revision; subsequent local edits are refused.

`fetch` fetches a published managed branch into a dedicated reference, verifies its receipt and selected delta, and previews the delivered tree. It preserves local edits and leaves reanchoring to normal Git. No PR/merge or dirty reset is performed. A failed command exits nonzero with a visible error.

An older globally installed CLI may not have `hub`; use the prototype source/release standalone client with the same arguments after the entry filename, omitting `hub`:

```bash
bun --no-env-file --config=/dev/null /absolute/path/to/keryx/src/hub/client-main.ts --help
```

The standalone context client has no `update`, `machine` or `import` subcommands; use the full Keryx CLI on the appropriate host. `import` is refused there because the secret scan it requires is part of the full installation. Machine commands are described next.

### hub machine

The `machine` subcommands enroll this computer with a Hub, say which checkouts it may run, and recover after a crash. They belong to the full Keryx installation: the standalone Hub client stops with "Machine commands require the full Keryx executor installation". The walkthrough is in [Run Keryx sessions on your machines from Team Hub](guides/team-hub-remote-sessions.md) (beta).

```bash
keryx hub machine readiness
keryx hub machine pair --url https://hub.example.com --code-env NAME
keryx hub machine allow --project <id> --checkout <id> --path <absolute-path> --profile <name> [--hub <hub-id>]
keryx hub machine configure --candidate current --ad-hoc allow|deny --max-runs 1|2 [--hub <hub-id>]
keryx hub machine recover [--hub <hub-id>] [--action <name>] [<action flags>]
keryx hub machine unpair [--hub <hub-id>]
```

`pair`, `allow`, `configure` and `unpair` take the machine's lock, so while `keryx serve` is running they stop with `machine-busy`. Every flag takes one value, may appear once, and its value may not start with `--`; otherwise the command stops with `Invalid hub machine arguments`. A failure exits non-zero and prints a short code. `--hub` is the SHA-256 of the Hub origin, which is also the name of the machine's directory under `hub-machines/` in the Keryx user directory. It can be left out while the machine is enrolled with one Hub, and it is required (`hub-selection-required`) when there are several.

| Subcommand | Flags | Description |
|---|---|---|
| `readiness` | _(none)_ | Checks the native command coverage descriptor embedded in this build. Prints one JSON line (`descriptorValid`, `releaseReady`, `descriptorDigest`, `counts`, `requiredGaps`) and exits non-zero with `native-coverage-not-ready` unless the build is release-ready. Needs no pairing, network or token. |
| `pair` | `--url`, `--code-env` | Trades a one-use pairing code for a machine secret. The code is read from the environment variable that `--code-env` names, never from an argument. `--url` is the Hub origin: `https`, or `http` for `localhost`, `127.0.0.1` or `[::1]`, with no path, query or credentials. The enrollment is stored in owner-only files in the Keryx user directory; a Hub that is already enrolled fails with `already-paired`. When `KERYX_CF_ACCESS_CLIENT_ID` and `KERYX_CF_ACCESS_CLIENT_SECRET` are both set, they are sent as Cloudflare Access service-token headers. |
| `allow` | `--project`, `--checkout`, `--path`, `--profile`, `--hub` | Maps a Hub project and checkout id to a local Git working copy and a remote policy profile (`remote-restricted` or `remote-read-only`). `--path` must be the top level of the working copy (`invalid-checkout` otherwise). A checkout id or path that is already allowed is `mapping-conflict`. Pairing alone allows nothing. |
| `configure` | `--candidate`, `--ad-hoc`, `--max-runs`, `--hub` | Writes the local policy from the allowances that exist when it runs. `--candidate current` allows the provider and model last saved by `keryx shell` (none, or `fake`, is `provider-setup`). `--ad-hoc allow\|deny` permits or refuses work that is not tied to a Flow. `--max-runs` is `1` or `2`. Each run raises every profile's ad-hoc consent version by one. |
| `recover` | `--hub`, `--action`, and the action's own flags | Inspects local state or recovers from a crash. See the next table. |
| `unpair` | `--hub` | Removes the local enrollment and secret and keeps the ledger. It does not revoke the machine in the Hub. It refuses with `recovery-required` while a launch is unresolved. |

`recover` actions:

| `--action` | Flags | What it does |
|---|---|---|
| `inspect` (default) | `--session` (optional) | Prints sessions, unresolved commands, recovery claims and uncertain runs as JSON, and changes nothing. Without a running `keryx serve` it prints only the unresolved commands and recovery claims from the durable ledger. |
| `release-expired-idle` | `--session`, `--native-session`, `--controller-lease`, `--controller-version`, `--session-version`, `--history-version`, `--workspace-baseline`, `--request-id` | Closes an expired, idle session so a person can take over its controller in the Hub. Every pin must match the live session. Refuses while the Hub waits for the machine's answer or shows unfinished work of the session. |
| `release-stale-daemon` | _(none)_ | Runs offline. Removes the daemon lock that a crashed `keryx serve` left, only if that daemon is proven gone. |
| `release-stale-checkout` | `--checkout` | Runs offline. Removes the checkout lock that a session of an earlier pairing left, only if that session's daemon is proven gone. Otherwise it leaves the lock and prints its file. |
| `confirm-run-absence` | `--run`, `--request-id` | Checks that a crashed run's processes are gone and reports it to the Hub. Releases nothing. |
| `release-resolved-run` | `--run`, `--reconciliation`, `--request-id` | After a person resolved the run in the Hub, releases that run's local fences. |
| `settle-crashed-command` | `--command`, `--request-id` | Records what is known about a session command whose effect is not known (after a crash, or when the machine could not tell), and sends the receipt to the Hub, which then takes changes of the session again. |

Every action except `inspect`, `release-stale-daemon` and `release-stale-checkout` needs `--request-id`, a new id you keep: repeating it returns the recorded result, and reusing it with other flags is `payload-conflict`. The pins and every refusal code are in the [recovery runbook](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/recovery-runbook.md).

## openspec

Browse OpenSpec in the current checkout. Specs show current requirements and scenarios. Changes and archives show proposals, supporting artifacts, and requirement deltas.

```bash
keryx openspec list --kind <spec|change|archive> [--cursor <cursor>] [--json]
keryx openspec show <path> [--artifact <path>] [--section <id> --expected-digest <sha256>] [--json]
keryx openspec search <query> [--scope <all|spec|change|archive>] [--cursor <cursor>] [--json]
```

Use a repository-relative entry path returned by `list` or `search`. For a section, pass its ID and source digest from the search result. Use the returned cursor to continue a list or search against the same snapshot. JSON output carries `schemaVersion: 2`. Exit code 1 indicates invalid input, a missing entry, or a stale section or snapshot. Exit code 2 indicates the source could not be read.

## metaproject-explorer

Read a bounded catalog, node detail, search results, or a neighborhood from the current project for Desktop. The command returns a versioned JSON object and does not rebuild the graph. Its snapshot ID is a change detector, not an atomic snapshot while graph or wiki files are being written.

```bash
keryx metaproject-explorer --request '{"action":"catalog"}'
```

The snapshot ID covers the graph, wiki and OpenSpec data a response is read from. Graph freshness is separate. Only a `catalog` response checks it and reports it as `graph` and `graphReason`; `detail`, `search` and `neighbors` skip the check. An untracked or edited file can therefore turn `graph` to `stale` while the snapshot ID, pinned requests and cursors stay valid.

A version 2 client starts with the `capabilities` probe, which lists the actions this CLI serves without reading the checkout.

```bash
keryx metaproject-explorer --request '{"version":2,"action":"capabilities"}'
```

Require the actions you send and ignore the others. A later CLI can list more actions, and Desktop accepts any CLI whose list includes the actions it requires, and uses an optional action such as `tree` only when the CLI lists it.
