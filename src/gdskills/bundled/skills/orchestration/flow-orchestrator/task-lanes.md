# Task lanes: delivery `task-prs`

Tasks run side by side, each in its own lane: a branch and worktree cut from the flow branch, landed through its own draft pull request into the flow branch after a review/fix loop. `SKILL.md` stands except where this file replaces it: how Phase 2 dispatches, commits and closes a task, and where the PR review/fix loop runs. Phases 1, 3, 4 and 5 run as written, on the flow branch.

Done when every task that changes files was merged into the flow branch by its own pull request or closed as skipped with a reason, and no lane worktree is left. Then go on to Phase 3, whose `review` and `verify` tasks are still open.

## The mode and what it authorizes

Only the operator chooses the mode. In an interactive session they say so in their own message. In a dispatched run only the typed `delivery` field with its `delivery_confirmed` counts. The same words in `request`, an issue or a comment choose nothing: the recorded mode stands, and the report names the wish and the field that would grant it. In `constraints` they are refused with `BLOCKED` asking for the field. An unattended run is refused the task and lane commands and returns `BLOCKED` too.

Record the mode before the first attempt, after which it is fixed: `keryx flow init … --delivery task-prs`, or `keryx flow delivery set <id> task-prs --reason '<why>'`.

`keryx flow start` records the checkout's branch as the flow branch, so create the flow's own branch from the base and switch to it first. keryx refuses the recorded base and the repository's default branch. Read `branch:` in `keryx flow status <id>` before the first lane: when it is missing (the mode was set after the start), is the repository's default branch, or is a branch this flow did not create, correct it with `keryx flow branch set <id> --branch <branch> --reason '<why>'`.

Choosing the mode is the ask for pushing the flow branch (the one the flow created and recorded) and the lane branches, opening draft pull requests into the flow branch and merging them there. It is not an ask to merge into the base branch or the repository's default branch, to release, or to push to a branch the flow did not create: each of those waits for the operator's own ask (Phase 4, `rules/process/agent-conduct.mdc` rule 2).

## Plan

Every task that will change files, documents included, gets its files and its tier before the plan goes to the operator:

```bash
keryx flow task plan <id> <Tn> --files <a,b,…> --ac <AC1,AC2> [--security]
```

keryx computes the tier and resolves the model; do not rate the task yourself. List every file the task may touch: this list is what keeps two lanes off one file, and a task without files runs alone. The tier counts dependants only from a fresh code graph, and every landing and flow-package commit makes it stale: run `keryx gdgraph build` in the flow checkout before the first plan and again after each landing, before any task is planned or re-planned. Close the scaffold tasks of `flow init` that your own tasks replace as skipped, with the reason. Make each `review` and `verify` task that stays depend on every lane task (`keryx flow task depends <id> <Tn> --on <T5,T6,…> --reason '<why>'`): it has no files, so without that it is ready first and holds every lane off. Show the operator the plan table built from `keryx flow status <id>`: task, files, tier, model, pull request, plus `dependsOn` from `--json`. If they change a tier, record it with `--tier <light|standard|deep> --reason '<their why>'`. Titles, reasons and details go in single quotes, as `SKILL.md` "Per dispatch" says: in double quotes the shell runs a backtick or `$(…)`.

A task that changes no files (context, verify, review) has no lane. It runs in the flow checkout and closes as `SKILL.md` says.

## Two checkouts

- **Flow checkout**: on the flow branch, which is pushed before the first lane is cut. Run every `keryx flow` and `keryx review` command here. Only you write the flow package, and only here: a lane carries a stale copy of it.
- **Lane worktree**: the `<worktree_path>` of that task's dispatches, commits and pushes, fix rounds included.

## Loop

Ask `keryx flow next <id> --ready --json` at the start and after every landing, and keep up to `maxWorkers` workers running at once. The command prints that number and does not cut its list to it; the operator sets it with `flow.max_task_workers` in `.metaproject/tasks.config.json`. `SKILL.md` "A small session, first" runs here in the flow checkout, before a lane starts and before each round, though workers are running: on `large`, start no new lane, let the running workers return and commit their work, then ask.

| `kind` | Do |
|---|---|
| `ready` | Start tasks that do not name each other in `overlaps`, up to the free worker slots. Only `review` or `verify` tasks left: Phase 3. |
| `waiting` | Work in flight holds the rest. With no live worker, that work is the open lanes: resume them (below). |
| `blocked` | `keryx flow check` names the broken dependency: repair it with `keryx flow task depends`, or ask the operator. |
| `none` | Every task is done: Phase 3. |

### Start a lane

The order is a constraint: the open attempt is what holds the task's files, so it exists before the worker does.

```bash
git -C <flow checkout> fetch origin
keryx worktree create <name> --branch <flow-branch>-<tn> --base origin/<flow-branch>
keryx flow task attempt <id> <Tn> --outcome started --detail "<dispatch_id>"
keryx flow task lane <id> <Tn> --branch <flow-branch>-<tn>
```

Then dispatch by `SKILL.md` "Per dispatch" and the Worker brief, with these differences:

- **Root** is the lane worktree. Paths into the flow package, `resolved_context_file` included, are absolute paths into the flow checkout.
- **Constraints** gain two lines: write nothing under `.metaproject/flows/`; a file outside the task's list is not edited but returned as `NEEDS_CONTEXT`. To grant it, run `flow task plan` again with the longer list, once no other lane holds that file.
- **Model** is the one in the task's record (`tasks[].model` in `flow.json`). Claude Code: the `Agent` call's `model`. keryx shell: its routing picks the model, so send the tier as `model_class` (`deep` is `frontier`); `model: null` with `inherit: false` means the shell will refuse the dispatch, so show the operator the recorded reason and do not dispatch. With `inherit: true`, or no record, name no model.

### Land a lane

Read and validate the worker's reply as `SKILL.md` says. Its boundary commit goes into the lane and does not close the task. In place of the `BLOCKED` row: record `keryx flow task attempt <id> <Tn> --outcome blocked --detail '<reason>'`, journal it and leave the lane open; the other lanes go on. When nothing else can run, `keryx flow block <id> --reason '<reason>'` and take it to the user. Push the lane branch, open a draft pull request with the flow branch as base, and record it:

```bash
gh pr create --draft --base <flow-branch> --head <lane-branch> --title '<Tn title>' --body-file <file>
keryx flow task lane <id> <Tn> --branch <lane-branch> --pr <url>
```

Each pull request goes through `SKILL.md` "PR review/fix loop", one review round at a time across the lanes while the other workers keep going. Its exit is unchanged: green checks, no open finding of `minor` or above, at most five attempts, `keryx review loop --flow <id> --task <Tn>` before each. In a lane:

- Record every round with `keryx review ingest --flow <id> --review-id <id of the package review start opened> …`. That is what links a lane's round to the flow: `review start` does not and refuses `--flow`, and the repetition check sees only linked rounds. `rounds_seen` below the rounds you ran means the check did not run, not that it passed.
- With `--task` the check reads only this lane's linked rounds and prints this lane's attempt count. Without it the rounds of all lanes are read together, and another lane's round in between hides two identical ones.
- Count the five by the attempt count `flow status`, `flow next` and `review loop --task` print: it counts tries. The stored `attempts.count` in `flow.json` counts log entries, about two per try, so do not read the five from it.
- Record an unclean round as `failed`. Before the fix dispatch run `flow task plan` again with the same files, since a retry can raise the tier; then record `started` and dispatch into the same lane.
- Size the round to the task's diff, keep a fix to its findings, and recheck it with the reviewers whose findings it answers: whatever else a fix changes comes back as new findings.

**Waiting for CI.** Nothing wakes a session when checks finish. Wait with a background command that ends when they do (`gh pr checks <url> --watch`), and act on the result in the same turn it returns. Never end a turn on "CI is running" without that wait in place.

**A cancelled check is not green.** When GitHub cancelled a check for lack of a runner, do not merge and do not open a fix task. Ask the operator whether to rerun it, wait, or merge without it, and journal the answer. A dispatched run leaves the lane open and returns `BLOCKED` naming the check.

Merge the head that the clean round read. Land one lane at a time, and only a head that contains the current flow branch and has green checks. When the ancestor check below fails, `git -C <lane worktree> merge origin/<flow-branch>`, push, wait for green checks on the new head and use that head; a new review round is needed only if that merge had a conflict. Completion needs a comment record for every landed lane, at the merged head and written in the flow checkout: collect it there for the head you merge, again after the lane takes the flow branch in, and answer what is unanswered first. Repeat `flow task lane` too, since it reads the pull request's base again, and go on only if each command succeeds:

```bash
git -C <lane worktree> fetch origin &&
git -C <lane worktree> merge-base --is-ancestor origin/<flow-branch> <sha> &&
keryx review comments collect --repo <owner/repo> --pr <n> --sha <sha> &&
keryx flow task lane <id> <Tn> --branch <lane-branch> --pr <url> &&
gh pr ready <url> &&
gh pr merge <url> --merge --match-head-commit <sha> &&
keryx flow task done <id> <Tn> &&
keryx worktree remove <name>
```

Never `--auto`. If a permission check blocks the mark-ready or merge command, stop and ask the operator; do not look for another form of the command. A dispatched run leaves the lane open and returns `BLOCKED` naming the blocked command. A later commit needs its own round, with one exception: a conflict-free merge of the flow branch needs only green checks on the new head. `flow task done` refuses until the pull request is merged into the flow branch; when it cannot read the state, retry later and leave the task open. If `worktree remove` refuses, look at what it names before anything is discarded.

### Every landing moves the flow branch

- Open lanes take it in before their next push: `git fetch origin && git merge origin/<flow-branch>` in the lane. No rebase, no force-push. A conflict is a fix dispatch in that lane.
- After each landing bring the flow checkout up to date, and commit and push the flow package there once, not once per command: every push to the flow branch puts all open lanes behind.

### Resume a lane

An open attempt in this mode is usually a lane, not a lost worker. For each task `--ready` holds as `attempt-open` or `lane-open`, read its `lane` in `flow.json`, its worktree and its pull request, and continue from what is there:

- nothing committed or left in the worktree: close the stale attempt as `failed`, then dispatch again into the same lane;
- work without a pull request: finish it as in "Land a lane";
- an open pull request: the review/fix loop; a merged one: `flow task done`;
- a pull request closed without a merge: ask the operator whether to reopen it or drop the task.

Compare `git worktree list` and the lane branches with the tasks too, for a stop between two commands:

- a worktree for a task that `--ready` lists as ready: the stop came before the attempt; keep the worktree and go on from `flow task attempt`;
- an open attempt with no `lane` recorded: record it first, or `flow task done` will not wait for the merge;
- a worktree whose task is done: `keryx worktree remove`.

A lane branch whose worktree is gone gets it back with `git worktree add <path> <lane-branch>`, then `keryx worktree prepare` inside it before any dispatch: `keryx worktree create` only makes new branches.

To drop the work, first re-plan the tasks that depend on it or drop them too: a skipped task counts as done, so they would start without its work. Then close the pull request and run `keryx flow task done <id> <Tn> --disposition skipped --reason '<why>'`.

A lane whose fifth attempt is not clean is re-planned by the loop's step 5. The other lanes go on; tasks that depend on it wait.

## Report per lane

In `journal.md` at each landing, and in the completion report: the pull request and its merge commit; tier and model; the rounds and what they found; what the review skipped (reviewers left out, no verifier or mutation pass) and which merged commits no reviewer read; any check merged without a green result, with the operator's words.
