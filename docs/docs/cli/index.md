# The keryx command line

`keryx` is one program with many commands: they prepare a project for agents,
answer questions about its code, run checks, and manage work. This section is for
people who type these commands or call them from scripts. For the interactive agent,
see [The keryx shell](../shell/index.md).

## Install and check

```bash
npm install -g @mrciphersmith/keryx
keryx --version
keryx doctor
```

keryx needs [Bun 1.3.14 or newer](../onboarding.md#bun-version). Other ways to install
it are in [Onboarding](../onboarding.md).

`keryx doctor` checks the version, Bun, ripgrep, the sandbox, providers, MCP servers and
the state of the project. A line starts with `✓` when it is fine and with `!` or `✗`
when it is not; the `fix:` line below says what to run.

```text
  ✓ version: keryx 1.3.0 is up to date
  ✓ bun: Bun 1.4.5 (floor >=1.3.14)
  ! providers: no provider credentials configured
      fix: keryx auth login <provider>, or set a provider API key
```

## How a command is built

```text
keryx <command> [subcommand] [arguments] [--flags]
```

Run commands in the project folder. Most of them read and write the `.metaproject/`
folder there; `keryx init` creates it. Commands without a project, such as `doctor`,
`auth` and `providers`, work anywhere.

## Find the right command

| You know | Use |
|---|---|
| Nothing yet | `keryx help` lists the commands by task. |
| The topic | `keryx help project-knowledge`: one group. |
| The command | `keryx help gdgraph` or `keryx gdgraph --help`. |
| What you want, in words | `keryx commands --intent "run the tests"` |
| A shell command | `keryx help /rewind` |

A misspelled command prints the closest names:

```text
$ keryx staus
Unknown command: staus. Did you mean: status, stack? Run `keryx --help` for the list.
```

## The commands you use most

| Task | Command |
|---|---|
| Start the agent | `keryx shell` |
| Prepare a project | `keryx init` |
| See what is installed in it | `keryx status` |
| Bring the project data up to date | `keryx sync --apply` |
| Find code | `keryx gdgraph find "<words>"`, `keryx ctx rg "<pattern>"` |
| Ask the wiki | `keryx wiki ask "<question>"` |
| Run the tests with a short report | `keryx test run` |
| Check code quality | `keryx health run`, `keryx health gate` |
| Connect a model | `keryx auth login <provider>`, `keryx providers status` |
| Update keryx and the project files | `npm install -g @mrciphersmith/keryx@latest`, then `keryx update` |

[Everyday tasks](everyday-tasks.md) shows each of them with its output.

## Global options

| Option | What it does |
|---|---|
| `--help`, `-h` | Help for keryx or, after a command, for that command. |
| `--version`, `-v` | Print the version. |

Many commands take `--json`. [Use keryx in scripts](scripting.md) covers it, and the exit
codes.

## Pages in this section

| Page | What you find there |
|---|---|
| [Everyday tasks](everyday-tasks.md) | Prepare a project, find code, test, check, update. |
| [Configuration](configuration.md) | Every file and environment variable, and which one wins. |
| [Use keryx in scripts](scripting.md) | JSON output, exit codes, runs without a terminal. |
| [Several shells and projects](several-shells.md) | Messages and pauses between shells, linked projects. |
| [Commands by task](../commands-by-task.md) | Every command with one line. |
| [CLI reference](../cli-reference.md) | Every command with every flag. |
