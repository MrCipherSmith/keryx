# Troubleshooting

Start with one command. It checks the version, Bun, ripgrep, the sandbox, your providers, MCP servers, agent hooks, and whether the graph and wiki are fresh:

```bash
keryx doctor
```

Each line that is not `✓` comes with the command that fixes it. In `keryx shell`, `/doctor` prints the same report.

## Install and update

**`keryx: command not found`.** The standalone binary and the managed install go to `~/.local/bin`. Put it on your `PATH`:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

Add the line to `~/.zshrc` or `~/.bashrc` to keep it. For an npm install, check that the folder `npm prefix -g` prints, plus `/bin`, is on your `PATH`.

**`npm install -g keryx` installed something else.** That name belongs to another project. Remove it and install `@mrciphersmith/keryx`.

**`bun: command not found`.** The npm package needs Bun 1.3.14 or newer at run time. [Install Bun](https://bun.sh/docs/installation), or use the [standalone binary](onboarding.md#standalone-binary-no-runtime-dependency), which needs nothing.

**The screen of `keryx shell` freezes when subagents start.** Older Bun versions can close the terminal input. Run `bun upgrade`.

**A project still behaves like the old version after an update.** The command is new, but the project's skills and service files are not. Run `keryx update` in each project.

**Keryx Desktop and the CLI do not fit together.** `keryx app status` says so. Update the CLI and the app together:

```bash
npm install -g @mrciphersmith/keryx@latest
keryx app update
```

## The metaproject

**`Metaproject` is missing or incomplete.** Run `keryx init` in the project root. It is safe to run again: it keeps your pages and data.

**An agent ignores the metaproject.** Its routing files exist per checkout and are not committed by default, so a new clone or worktree does not have them. Run `keryx update` there. For Codex, the project needs an `AGENTS.md`. Then check with `keryx doctor`, in the line `entrypoints`.

**Graph answers are out of date.** The graph shows the last build, not your unsaved work:

```bash
keryx gdgraph build
```

To refresh the graph and wiki after each merge, see [triggers](guides/automate-work.md#react-to-git-events-with-triggers).

**`keryx ctx rg` fails.** Code search needs [ripgrep](https://github.com/BurntSushi/ripgrep): `brew install ripgrep` or `apt install ripgrep`.

**Validation fails.** `keryx standard doctor` names each problem and its fix.

## Models and providers

**No provider is configured.** Run `keryx shell` and choose one, or use `/connect`. To check a saved one: `keryx providers test <name>`.

**A model you expect is missing or replaced.** Look at `keryx routing list` and `keryx external status`. A blocked or disconnected model falls back to the next one with a notice.

**A key from the project's `.env` is not used.** keryx does not read a project's `.env`, because a cloned repository could change your settings that way. Save the key with `/connect`, or export it in your terminal. See [environment isolation](onboarding.md#environment-isolation).

## Agents and permissions

**The agent asks too often.** Change the [permission mode](guides/permission-modes.md) with `/mode`, or choose **Always** on a command you trust. `/permissions` lists and removes these.

**A sandboxed run refuses to start on Linux.** Install `bubblewrap`: `apt install bubblewrap` or `dnf install bubblewrap`. `keryx sandbox status` shows what works on your system.

**A flow does not complete.** `keryx flow check-complete <id>` lists every gate that fails, with the command to fix it.

**A scheduled task did not run.** The machine must be on at that time. Look at `keryx schedule show <name>` and read [the limits](guides/automate-work.md#limits).

**A scheduled task fails.** `keryx schedule list` shows `FAILING` and since when, and the Schedules screen in Desktop shows **Fix**. The report names the reason, such as a refused key. A [second model](guides/automate-work.md#when-a-run-fails) keeps the work going while a provider is down.

**An MCP server does not connect.** Run `keryx mcp doctor <name>`.

## Still stuck

- [Limitations](limitations.md) lists what keryx does not do yet.
- [Open an issue](https://github.com/MrCipherSmith/keryx/issues). Add the output of `keryx doctor` and `keryx --version`, and remove anything private first.
