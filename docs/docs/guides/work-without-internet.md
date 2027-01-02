# Work without internet

`keryx lab` starts a closed working environment on your computer: keryx, a copy of your project and a local model, in a Docker network with no way out. Use it to let an agent work on code that must not leave the computer, or to try how keryx behaves in a closed corporate network.

This page goes from a fresh installation to a branch with the agent's work.

## What you need

- **keryx**, [installed](../onboarding.md#install), on macOS or Linux. If `keryx lab --help` says the command is unknown, [update keryx](../metaproject/updates.md).
- **Docker** Engine 28 or newer, running on the same computer. On a Mac, OrbStack is tested and Docker Desktop is not.
- **A project in git** with at least one commit.
- **Memory and disk space** for the model. See [Choose a model](#choose-a-model).
- **Internet for the first start.** It downloads the model and the tools. Later starts need none.

## 1. Start the lab

Commit your work, so that the copy has it. Then, in the project folder:

```bash
keryx lab up --with-deps
```

`--with-deps` prepares the packages of an npm, pnpm or Bun project, so that its tests can run inside. Leave it out for other projects.

keryx lists the models that fit in memory. Type a number, or press Enter for the one in brackets:

```text
Project: /home/demo/price-list
Docker:  Ubuntu 24.04.5 LTS, Engine 29.10.2, 16.9 GB of memory
Model:   in a container, on the CPU
Models that fit in memory:
  1. qwen3-1.7b                 1.3 GB file   5.2 GB memory  apache-2.0, downloaded
  2. qwen3.5-4b                 3.0 GB file   7.6 GB memory  apache-2.0
  3. gemma-4-12b                7.2 GB file  13.5 GB memory  apache-2.0
Model [1]:
```

Then it shows what it will download and from where, and asks once. After your yes it downloads the parts, copies the last commit, closes the network and looks for a way out. If the check finds one, or the model cannot call a tool, the lab stops and says why.

## 2. Give the agent a task

keryx shell opens inside the lab. The first time it shows the help; `Esc` closes it. Describe the task and ask for a commit, because only commits come back to your project:

```text
Run npm test. Fix the bug in total.js, run the tests again and commit the fix.
```

The agent asks before it changes files and runs commands, as it does outside. It works on a copy here, so `/mode trust` is a reasonable choice: see [Approvals and modes](../shell/approvals-and-modes.md).

To leave the shell, type `/exit`. The lab goes on running, and `keryx lab shell` opens it again.

## 3. Bring the work back

In the project folder, outside the lab:

```bash
keryx lab changes
```

```text
The work is in the branch lab/price-list (4898821bbb0b): 1 changed files. Your folder and current branch did not change.
An agent wrote this code. Read it before you switch to the branch or run anything in it:
  git diff 91736ea442e6...lab/price-list
```

Your folder and your current branch stay as they were. Read the branch before you switch to it: an agent wrote it, and after a checkout your tools may run scripts from it by themselves. `keryx lab changes` lists such files. When you agree with the work, merge the branch as you would any other.

You can go on in the lab and run `keryx lab changes` again. It asks before it writes over the branch.

## 4. Stop or go on

```bash
keryx lab down                 # stop; the copy and the models stay
keryx lab up                   # go on with the same copy, no internet needed
keryx lab down --delete-work   # delete the copy; asks first, and names work you did not take
```

The lab keeps the commit it was made from. To give it newer commits of your project, take the work, delete the copy and start again.

## Choose a model

`keryx lab models` shows the list, and what does not fit in your memory.

| Model | Download | Memory | Good for |
|---|---|---|---|
| `qwen3-1.7b` | 1.3 GB | 5 GB | Checking that the lab works. Too weak for real tasks. |
| `qwen3.5-4b` | 3 GB | 6 GB | Small tasks with clear steps |
| `gemma-4-12b` | 7 GB | 12 GB | Between the small and the large ones. Not measured in the lab yet. |
| `gpt-oss-20b` | 12 GB | 16 GB | The same |
| `qwen3.8-27b` | 19 GB | 25 GB | The same |
| `qwen4-35b-a3b` | 33 GB | 36 GB | Real work. In our check it found and fixed a bug in a large open-source project in half a minute. |

With more free memory keryx gives a model a larger context, so the numbers on your screen can be higher.

**The processor matters as much as the model.** On a Mac with Apple silicon the model runs on the GPU. Everywhere else it runs on the CPU, and the first answer takes about six to ten minutes, because the model first reads the instructions of keryx. That is enough to try the lab, and too slow for a day of work.

To use your own model file in the GGUF format, add it with `keryx lab pull --file <path.gguf>`. It runs only in a container.

## What stays closed

`keryx lab check` repeats the check at any time. It tries internet names and addresses, DNS, and your own computer from inside the lab:

```text
  works               Docker settings of the network          from keryx
  closed              Internet names (DNS)                    from keryx
  closed              Internet, IPv4                          from keryx
  closed, not proven  Internet, IPv6                          from keryx
  ...
  closed              This computer, host.docker.internal     from keryx
  ...
  works               The model calls a tool                  from keryx
No problems found.
```

`not proven` means that the same attempt failed outside the lab too, so it says nothing about the lab. IPv6 often looks like this. The check also asks the model for an answer, so it waits while the agent is at work.

What goes in and out:

| Direction | What passes |
|---|---|
| Into the lab | The last commit of the project with its history. Uncommitted changes and files outside git, such as `.env`, stay out. |
| Out of the lab | Only commits, and only when you run `keryx lab changes`. |
| To the internet, before the lab starts | Requests for the model and the tools. With `--with-deps`, also requests for the packages, only to the servers you were shown. The container that makes them has the package manifests without scripts, the lock file and patches, and none of your code. |

An agent cannot start, open or empty a lab: those commands work only in a terminal of a person.

The lab depends on Docker for its isolation. It does not protect from a fault in Docker or the kernel, and it does not close the internet for other programs on your computer.

## When something goes wrong

| What you see | What to do |
|---|---|
| `Docker does not answer` | Start Docker Desktop, OrbStack or the Docker service. |
| `No model of the list fits` | Give Docker more memory in its settings, or close other programs. |
| `git` says the project is a shallow clone | Run `git fetch --unshallow` in the project. |
| The package manager did not download the packages | A private registry, packages from git and yarn are not supported. Start without `--with-deps`. |
| `not their install scripts: one of them failed` | The packages are there. Read the log that the message names; often the script needs the internet. |
| `The lab … is running` | It is already up. Open it with `keryx lab shell`. |
| The agent goes in circles or looks for files that do not exist | The model is too weak. Stop the lab and start it with a larger one: `keryx lab up --model <id>`. |
| `keryx lab changes` finds no commits | Ask the agent in the lab to commit its work. |

## Limits

- Not supported yet: a GPU inside a container, the project folder mounted directly, submodules.
- The lab has git, Node, npm, pnpm, Bun and ripgrep. Projects that need other tools, such as Python or a compiler, can be read and changed there, but not built.
- Web search, GitHub and everything else that needs the internet do not work inside.

## Where to go next

- [`keryx lab` in the CLI reference](../cli-reference.md#lab): all commands, options and exit codes
- [Keep private work in-house](keep-work-in-house.md): block outside providers without a closed network
- [Run an agent without giving it your machine](contain-an-agent.md)
