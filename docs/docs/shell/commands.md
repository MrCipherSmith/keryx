# Slash commands

Inside `keryx shell`, a line that starts with `/` is a command for the shell, not
a message for the model. This page groups the commands by what you want to do.
The generated page [Commands by task](../commands-by-task.md) lists every one.

## Find a command

Type `/` to open the menu and keep typing to filter it. `↑` and `↓` choose,
`Enter` runs, `Esc` closes. `/help` opens the full list in tabs:

![The help window with tabs from Start to Maintain and the list of commands in the first tab](../images/shell/help.png)

`←` and `→` change the tab, `Enter` shows the details of a command. From a
terminal, `keryx help /rewind` explains one command.

!!! tip "The menu runs the highlighted line"
    A command typed in full comes first: `/mode` runs `/mode`. With only a part of
    the name, such as `/mo`, `Enter` runs the first match, `/model`.

## The ones to learn first

| Command | What it does |
|---|---|
| `/help` | All commands by task. |
| `/model` | Switch the model. |
| `/mode` | Decide what needs your approval. |
| `/rewind` | Undo the files, the conversation, or both. |
| `/new` | Start a fresh session; the old one is kept. |
| `/sessions` | Open another session of this project. |
| `/status` | Session, context window, limits, workspaces, flows. |
| `/settings` | Every setting in one window. |
| `/exit` | Leave. |

## The conversation

| Command | What it does |
|---|---|
| `/new`, `/clear` | Start a new session. |
| `/sessions`, `/resume` | Open the session list. |
| `/compact [focus]` | Shorten the model's context. The focus says what to keep in the summary. |
| `/history` | Read and search the whole conversation (`Ctrl+Shift+H`). |
| `/trail` | List the tool calls of this session. |
| `/notes [key]` | Read the notes the model keeps for itself. |
| `/copy`, `/expand` | Copy the newest block, open the last output. |
| `/queue` | Change or remove messages that wait. |
| `/interrupt` | Stop the running turn. |

`/trail` answers "what did the agent do?". It takes filters:

```text
/trail 20                        the last 20 calls
/trail tool=shell_exec           only commands
/trail file=notes.ts from=5      calls about a file, from step 5
```

`/notes` answers "what does it remember?". In a long session, old tool output
leaves the model's context. The agent writes down the facts it still needs, and
`/notes` shows them.

## Models and providers

`/connect`, `/model`, `/models`, `/reasoning`, `/think`, `/routing` and `/route`
are described in [Models and routing](models-and-routing.md).
`/search-provider` and `/search-connect` choose the engine for
[web search](../guides/web-search.md). `/external` blocks listed providers and
models for private work.

## Safety

| Command | What it does |
|---|---|
| `/mode [ask\|trust\|auto]` | Show or change the permission mode. |
| `/plan [on\|off]` | Read-only mode: nothing can be changed. |
| `/permissions` | List and remove the commands you allowed for good. |
| `/guard [on\|off]` | After each turn, check that the answer matches what the tools did. |
| `/rewind` | Go back to an earlier turn. |

See [Approvals and modes](approvals-and-modes.md).

## Background work and other agents

| Command | What it does |
|---|---|
| `/tasks` | List background commands, read their output, stop them. |
| `/demote <id>` | Move a running command to the background. |
| `/goal <text>` | Start a goal the agent works on in steps. See [Goals](../guides/goal.md). |
| `/delegate <agent> <task>` | Give a task to another agent CLI. See [External agents that write](../guides/external-agent-write.md). |
| `/external-diff` | Review and apply what such an agent wrote. |
| `/mcp` | MCP servers: status, connect, disconnect, trusted tools. |
| `/bus` | Talk to other keryx shells in the same repository. |

## Linked projects

`/ref` lets one session work with several folders, for example an API and its
client in sibling repositories:

```text
/ref add ../notes-api
/ref list
/ref remove notes-api
```

The agent sees the name and a short summary of each linked project and can start
a helper agent inside one. Starting it always asks you first. The list is saved in
`.metaproject/linked-projects.json`, so your team gets it with the repository.
`/ref-list`, `/add-ref` and `/ref-remove` are the same actions. The CLI form is
[`keryx ref`](../cli/several-shells.md#link-projects).

## Project work

These need a project prepared with `keryx init`:

| Command | What it does |
|---|---|
| `/flows`, `/task`, `/ac`, `/flow` | Browse managed work, start it, check acceptance criteria. |
| `/review`, `/reviews`, `/autoreview` | Items that wait for a person, pull request reviews, autonomous review. |
| `/ci`, `/risk`, `/conform`, `/contract`, `/scenarios`, `/staledocs`, `/jevrules`, `/triage`, `/opencomments` | Advisory checks of the current change. |
| `/projectctx`, `/editguard`, `/jevprofile` | Settings of the project rules and the advisory checks. |
| `/workspace` | The shared workspace of this session. |
| `/governance`, `/decisions`, `/product` | Reports about finished work and past choices. |

The advisory checks send redacted parts of the change to the Jev service and need
its credential. [Jev in review](../jev-in-review.md) explains them.

## Automation and remote control

| Command | What it does |
|---|---|
| `/schedule`, `/schedules`, `/triggers` | Create and manage scheduled tasks. See [Automate work](../guides/automate-work.md). |
| `/remote-control`, `/channels`, `/approvals`, `/remote-policy`, `/rendering` | Drive the session from Telegram or the Team Hub. See [Drive keryx remotely](../guides/drive-keryx-remotely.md). |
| `/intake` | Work cards from GitHub. See [Work intake](../guides/work-intake.md). |
| `/assistant` | The operator assistant and its requests. |

## Look, help and diagnostics

| Command | What it does |
|---|---|
| `/theme [name]` | Choose the colours. |
| `/doctor` | Check the installation. |
| `/setup` | Prepare or repair the project's metaproject. |
| `/diag` | Write a diagnostics file for a bug report. |
| `/integrate` | Connect this project to an editor over MCP. |
| `/game` | Play against the model while you wait. |

## Where commands work

- **Full screen:** all commands.
- **Line mode (`--no-tui`):** most of them, as text instead of windows. `/help`
  lists what is there.
- **Chat mode (`--chat`):** `/help`, `/model`, `/models`, `/connect`, `/new`,
  `/clear`, `/status`, `/flows`, `/doctor`, `/setup`, `/history`, `/compact`,
  `/theme`, `/bus` and `/exit`.
- **The prompt on the command line:** `keryx shell "/status"` sends the text to
  the model. A leading `/` is not read as a command there.
