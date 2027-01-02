# Your first session

This page takes you from an installed `keryx` to a finished change with a passing
test. It is for anyone who opens `keryx shell` for the first time. The pictures
use a small demo project called `notes-app`.

## 1. Check the installation

```bash
keryx doctor
```

`keryx doctor` prints one line per check and a fix next to everything that needs
attention. For the shell, look at **bun**, **ripgrep** (the agent's code search
needs it) and **providers**.

## 2. Connect a model provider

Start the shell in your project folder:

```bash
cd notes-app
keryx shell
```

On a machine with no provider, the shell first asks which one to use, then for
its address or key, then for the model. The help window may also open once, on
its **Connect** tab; close it with `Esc`.

You can choose between:

| You have | What to do |
|---|---|
| An API key | Pick the provider and paste the key, or export its variable before the start, for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `OPENROUTER_API_KEY`. |
| ChatGPT Plus/Pro, SuperGrok or GitHub Copilot | Sign in with the code the shell shows, or run `keryx auth login openai-codex` first. |
| A local model server | Pick `ollama` and give its address without `/v1`. No key is needed. [Give it a larger context window](models-and-routing.md#a-local-model-in-ollama) first. |

A key you type is saved in an owner-only file in the
[keryx configuration folder](../cli/configuration.md#user-files), not in the project.
The choice is remembered, so the next start goes straight to the message field.

To skip the questions, name everything on the command line:

```bash
keryx shell --provider ollama --model llama3.1:latest
```

## 3. Give it a task

Type what you want in plain words and press `Enter`. Use `Shift+Enter` for a new
line.

```text
Make the tag search ignore letter case and add a test
```

Good tasks name the result and how to check it. You do not need to list files:
the agent searches the project itself. While it works you see each tool call, its
output (folded to one line), the running time and the tokens used.

## 4. Approve the change

In the default mode, `ask`, the agent stops before it writes files or runs a
command. For an edit you see the whole diff:

![The proposed patch with removed and added lines, and a menu with Approve and Deny](../images/shell/approval-patch.png)

Choose with `↑` and `↓`, then press `Enter`. `Esc` denies.

For a command you get one more choice, to remember it:

![The question "Allow shell command?" for bun test, with Allow once, Always allow and Deny](../images/shell/approval-command.png)

**Deny** is selected first for commands, so a stray `Enter` never runs one.
**Always allow** saves this exact command; `/permissions` lists and removes saved
commands.

When you deny a call, the agent is told so and looks for another way. You can also
type a message to explain what you want instead.

## 5. Read the result

![A finished turn: approved calls, test output, a short summary of the changed files, and the suggested next message "Commit this change"](../images/shell/finished-turn.png)

The turn ends with a summary and the working time. The grey text in the message
field is a suggested next step: press `Tab` to accept it, or just type.

Three commands are useful right now:

- `/rewind` puts the files back if you do not like the change.
- `/expand` opens the last folded output.
- `/status` shows the session, the context window and the limits.

## 6. Leave and come back

Press `Ctrl+C` twice, or type `/exit`. The session is saved. Later:

```bash
keryx shell -c          # continue the latest session of this project
keryx shell -r          # choose a session from a list
```

## What to do next

- Prepare the project with `keryx init`, so the agent gets a code graph, a wiki
  and project rules: [Onboarding](../onboarding.md).
- Fewer questions: [Approvals and modes](approvals-and-modes.md).
- Shortcuts and the message queue: [Screen and keys](interface.md).
