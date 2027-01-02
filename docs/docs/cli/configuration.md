# Configuration

Where keryx keeps its settings, which value wins, and the environment variables you can
use. It is for people who want to change a setting outside the shell, back up a setup, or
run keryx on a server.

## Two places

| Place | What belongs there | Share it? |
|---|---|---|
| Your keryx folder on this machine | Keys, logins, personal choices, sessions | Never |
| The project folder | Rules, module settings, hooks, routing for the team | Commit it |

As a rule, a flag wins over an environment variable, the project wins over your personal
setting, and the built-in default is last. A few settings differ; the tables say so.

!!! note "Project files that can run or redirect something need your approval"
    A cloned repository must not decide what runs on your machine. keryx ignores project
    hooks, project MCP servers and the project routing table until you approve them:
    `keryx hooks trust`, `keryx mcp trust <name>`, `keryx routing trust`. A change to the file
    needs a new approval.

## User files

| System | Folder |
|---|---|
| macOS, Linux | `~/.local/share/keryx`, or `$XDG_DATA_HOME/keryx` when it is set |
| Windows | `%APPDATA%\keryx` |

| File or folder | Content | Change it with |
|---|---|---|
| `auth.json` | API keys, logins, the last provider and model, theme and other saved shell settings, your routing table | `/connect`, `/settings`, `keryx auth`, `keryx routing` |
| `llm-providers.json` | Your own OpenAI-compatible providers | `/connect` → **Add provider** |
| `external-providers.json` | Providers and models that `/external off` blocks | `keryx external` |
| `permissions.json` | Commands you allowed for good | `/permissions` |
| `permission-mode.json` | Default permission mode of each project | `/mode <mode> save` |
| `mcp-servers.json`, `mcp-credentials.json` | MCP servers and their logins | `keryx mcp` |
| `model-profiles.json`, `provider-catalog.json` | What keryx knows about models and providers | `keryx routing profile`, `keryx providers status --refresh` |
| `projects.json` | Projects registered on this machine | `keryx projects` |
| `sandbox.json` | Defaults of the command sandbox | [Contain an agent](../guides/contain-an-agent.md) |
| `sessions/` | Conversations, one folder per project | `keryx sessions` |
| `diagnostics/`, `debug/` | Logs for bug reports | delete when you do not need them |

keryx creates these files readable only by you. `auth.json` and `mcp-credentials.json`
contain secrets: do not copy them into a project, an image or a ticket.

Your own lifecycle hooks are in `~/.keryx/hooks.json`.

## Project files

| File | Content |
|---|---|
| `.metaproject/metaproject.json` | Which modules are on. Use `keryx modules enable <name>`. |
| `.metaproject/<module>.config.json` | Settings of one module: `gdgraph`, `gdctx`, `wiki`, `memory`, `health`, `testing`, `security`, `tasks`. |
| `.metaproject/hooks.json` | Lifecycle hooks of the project. See [Hooks](../hooks.md). |
| `.metaproject/triggers.json` | Triggers and scheduled tasks. |
| `.metaproject/linked-projects.json` | [Linked projects](several-shells.md#link-projects). |
| `.keryx/mcp-servers.json` | MCP servers for everyone in the project. |
| `.keryx/sandbox-policy.json` | What agent commands may read, write and reach. |
| `routing.config.json` | [Routing table](../shell/models-and-routing.md#set-the-table) of the project. |

keryx does not load a project's `.env` and does not run its `bunfig.toml`. See
[Environment isolation](../onboarding.md#environment-isolation).

## Environment variables

### Provider keys

keryx reads the usual names, among them `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `ZAI_API_KEY`, `XAI_API_KEY`,
`GROQ_API_KEY`, `CEREBRAS_API_KEY` and `MOONSHOT_API_KEY`. `keryx providers status` shows
what was found.

A command the agent runs does not receive the keys you saved with `/connect`.
`KERYX_SHELL_PASS_SAVED_KEYS=1` passes them on.

### Folders and identity

| Variable | Effect |
|---|---|
| `XDG_DATA_HOME` | Base of the user folder on Linux and macOS. |
| `KERYX_DATA_DIR` | Another place for sessions and review data only. Keys stay in the user folder. |
| `KERYX_ACTOR` | Name used where keryx records who decided or signed something. |

### The agent

| Variable | Default | Effect |
|---|---|---|
| `KERYX_REASONING_EFFORT` | `off` | Reasoning effort when neither the session nor the model profile sets one. |
| `KERYX_MAX_OUTPUT_TOKENS` | `8192` | Longest answer of one request. Wins over saved settings. |
| `KERYX_SMALL_MODEL` | `auto` | `on` gives the model only the basic tools and a short instruction at the start, `off` gives everything, `auto` decides by the size and window Ollama reports. See [Small models](../shell/models-and-routing.md#small-models). |
| `KERYX_MODEL_SILENCE_TIMEOUT` | 1200 for a local server | Seconds an Ollama or OpenAI-compatible server may send nothing before keryx gives up on the request. For a remote server the default is 600 for the start of the answer and 120 inside it. |
| `KERYX_AGENT_MAX_ROUNDS` | by mode | Rounds per turn, at most 200. |
| `KERYX_SHELL_YIELD_MS` | `10000` | How long a command runs in the foreground before it becomes a background job. |
| `KERYX_SHELL_IDLE_MS` | `120000` | A background job with no output for this long is stopped. `0` turns it off. |
| `KERYX_MAX_BACKGROUND_JOBS` | `3` | Background jobs at the same time. |
| `KERYX_SUBAGENT_TIMEOUT_MS` | – | Shorter time limit for helper agents; `0` removes it. |
| `KERYX_SUBAGENT_MAX_TOOL_CALLS` | no limit | Hard limit of tool calls for a helper agent. |
| `KERYX_SANDBOX_SHELL` | `off` | Run agent commands in the system sandbox: `workspace` or `strict`. |

If the sandbox was requested and is not available, commands are refused. They do not run
without it.

### Switch things off

| Variable | What stops |
|---|---|
| `KERYX_BUS=off` | The [agent bus](several-shells.md#the-agent-bus) |
| `KERYX_HOOKS=off` | Lifecycle hooks |
| `KERYX_LEARNING=off` | Recording of observations for [learning](../learning.md) |
| `KERYX_REWIND=off` | Snapshots for `/rewind` |
| `KERYX_SESSION_SYNC=off` | Background sync with the Team Hub |

### Terminal

| Variable | Effect |
|---|---|
| `NO_COLOR` | No colours in command output and line mode. |
| `FORCE_COLOR` | Colours even when the output is not a terminal. |
| `KERYX_SKIP_BOOT=1` | No start animation. |
| `KERYX_SHELL_STARTUP_TRACE=<file>` | Write [startup timings](../guides/shell-startup.md). |

Variables of single features, such as reviews, the assistant or the Hub, are described
with the feature in the [CLI reference](../cli-reference.md).

## Move to another machine

1. Install keryx and Bun.
2. Clone the project. The project settings come with it.
3. Connect the providers again with `/connect` or `keryx auth login`.
4. Approve the project files you trust: `keryx hooks trust`, `keryx mcp trust <name>`,
   `keryx routing trust`.

Rules, skills and memory you want in several projects can travel as a bundle; see
[Portability](../guides/portability.md).
