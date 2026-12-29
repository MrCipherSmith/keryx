# The keryx shell

`keryx shell` is an interactive agent in your terminal. You describe a task, the
agent reads and edits files, runs commands and tests, and asks you before
anything that changes your machine. This section is for people who work in the
terminal. For the graphical app, see [Keryx Desktop](../desktop-app.md).

![The keryx shell after start: an empty transcript, the message field at the bottom, and a sidebar with the model, folder, work, reviews and policy cards](../images/shell/start.png)

## Start it

```bash
npm install -g @mrciphersmith/keryx
cd your-project
keryx shell
```

You need [Bun 1.3.14 or newer](../onboarding.md#bun-version) and one model
provider: an API key, a subscription login, or a local model server such as
Ollama. The first start asks for the provider and the model.
[Your first session](first-session.md) goes through every step.

Bare `keryx` does not start the shell. It prints the command list.

## What it can do

- **Work on code.** Read, search, patch, run commands and tests, keep a plan.
- **Ask before it acts.** Three permission modes and a read-only mode decide
  what runs without a question. See [Approvals and modes](approvals-and-modes.md).
- **Undo.** `/rewind` puts files, the conversation, or both back to the start of
  an earlier turn. See [Undo a turn](../guides/rewind.md).
- **Remember.** Every session is saved for its project. You can resume, fork,
  export and sync it. See [Sessions](sessions.md).
- **Use the model you choose.** Switch provider and model at any time, and send
  different kinds of work to different models. See
  [Models and routing](models-and-routing.md).
- **Run without a person.** `--print` runs one task and exits. See
  [One-shot runs](automation.md).

The shell works in any folder. In a project prepared with `keryx init` it also
uses the [metaproject](../workspace-and-lifecycle.md): the code graph, wiki,
memory, rules and skills.

## Two interfaces

| Interface | How to start | Use it for |
|---|---|---|
| Full screen (default) | `keryx shell` | Daily work: sidebar, dialogs, mouse, live plan. |
| Line mode | `keryx shell --no-tui` | Plain terminals, screen readers, logs, terminals where the full screen misbehaves. |

![Line mode: the proposed patch as a coloured diff, followed by a y/N question](../images/shell/readline.png)

Both run the same agent with the same tools and permissions. In line mode,
approvals are `[y/N]` questions, or `[y/N/A=always]` when the answer can be
remembered. Dialogs and some commands exist only in the full screen; `/help`
lists what the current interface offers. When the full screen cannot start, keryx
falls back to line mode by itself.

`keryx shell --chat` is a plain conversation without tools: the model cannot read
files or run commands, and only the basic slash commands work.

## Pages in this section

| Page | What you find there |
|---|---|
| [Your first session](first-session.md) | Connect a provider, give a task, approve a change, resume later. |
| [Screen and keys](interface.md) | Parts of the screen, shortcuts, the message queue, questions. |
| [Slash commands](commands.md) | The commands by task, with the ones you need most first. |
| [Approvals and modes](approvals-and-modes.md) | What asks, what does not, and how to change it. |
| [Sessions](sessions.md) | Resume, fork, compact, rewind, export, sync. |
| [Models and routing](models-and-routing.md) | Providers, accounts, reasoning effort, routing table, model profiles. |
| [Settings](settings.md) | `/settings`, themes, where each value is saved. |
| [One-shot runs](automation.md) | `--print`, transcripts for scripts, tool limits. |
| [Troubleshooting](troubleshooting.md) | Provider errors, a frozen screen, diagnostics for a bug report. |

For the other `keryx` commands, see [The keryx command line](../cli/index.md).
Every flag of `keryx shell` is in the [CLI reference](../cli-reference.md#shell).
