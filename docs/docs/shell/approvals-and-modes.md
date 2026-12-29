# Approvals and modes

The agent can change files and run commands on your machine. This page explains
when it stops to ask, how to change that, and what each mode lets through. The
full rules are in [Choose an approval mode](../guides/permission-modes.md).

## The short version

| Mode | Files and safe commands | Commands keryx knows as destructive | Use it when |
|---|---|---|---|
| `ask` (default) | Ask | Ask | You want to see every step. |
| `trust` | Run | Ask | You work in git and will read the diff. |
| `auto` | Run | Run | The folder is disposable or isolated. |

Reading never asks. Independent of the mode, `/plan on` refuses everything that
could change something.

In every mode keryx still asks before a call that touches its own credential and
permission files, before accepting a shared-workspace proposal, and before a push
or publish while another shell holds a publish lease.

## Change the mode

```text
/mode                  choose from a list
/mode trust            this session
/mode trust save       this session, and the default for this project
/mode clear            forget the project default
```

![The mode picker with ask and trust, and the round limit of each](../images/shell/mode-picker.png)

At the start: `keryx shell --trust`, `--auto`, or `--permission-mode ask`. Switching
to `auto` inside a session asks for one confirmation. Neither the model nor a tool
can change the mode.

The mode also sets how long one turn may run before it stops: 40 rounds in `ask`,
200 in `trust` and `auto`.

## Answer an approval

Every approval has a `why:` line with the reason for the question.

| Answer | What it means |
|---|---|
| **Allow once** / **Approve** | Run this call. |
| **Always allow** `bun test` | Run it, and never ask again for this exact command. |
| **Always allow** `bun *` | Offered for some commands: never ask again for anything that starts with this word. This is much wider. |
| **Deny** or `Esc` | Do not run it. The agent looks for another way. |

`Ctrl+O` scrolls a command that does not fit. A command that keryx recognises as
destructive has no **Always allow**:

![The question "DESTRUCTIVE command, allow?" for a force push to main, with Allow once and Deny](../images/shell/approval-destructive.png)

Commands you allowed for good are listed by `/permissions`, where `d` removes one,
or by `keryx permissions list` in a terminal.

## What trust does not catch

`trust` asks only for commands on a fixed list. Know the difference before you use
it in a folder with work you have not committed.

| Still asks | Runs without a question |
|---|---|
| `rm -rf` on `/`, `~`, `.` or a system folder | `rm -rf ./build`, `rm -rf ../other-folder` |
| `git push --force` to `main`, `master`, `develop`, `development` or `trunk`, and `git push -f` without a branch | `git push --force origin my-feature` |
| `sudo` | `git reset --hard`, `git clean -fd`, `git branch -D` |
| `curl … \| sh` | `npm publish` |
| `docker run --privileged`, `dd` to a disk, `chmod -R 777 /` | `psql -c 'drop table …'`, `kill -9` |

`/rewind` restores files in the project folder. It does not undo anything outside
it: another folder, a database, a pushed branch, a published package.

## Read-only mode

`/plan on` keeps the agent to reading and searching. No command runs, not even
`git status`, and no question is shown: the call is refused. Use it to discuss a
change before it starts. `/plan off` ends it. It is never saved.

## Take tools away

To run a session without a capability at all, name the tools at the start:

```bash
keryx shell --deny-tools web_search,web_fetch     # everything but these
keryx shell --allow-tools read_file,search_code,list_dir    # only these
```

The model does not see a withheld tool. A name that does not exist stops the
session and prints the valid names.

## Check the answers

`/guard on` compares each final answer with what the tools really did, for example
"all tests pass" after a failed run, and prints a notice when they disagree. It
never blocks. When a Jev credential is present, it also sends redacted facts about
the turn to that service. Details: [Turn guard](../cli-reference.md#shell).

## Stronger isolation

The modes are about questions, not about containment. To limit what a command can
reach, use the operating-system sandbox: [Contain an agent](../guides/contain-an-agent.md).
