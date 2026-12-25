# Run a flow's tasks in lanes, one pull request per task

**The problem:** a flow with several independent code tasks does them one after
another on one branch, and they are reviewed together at the end, in one large
pull request.

**What you get:** the `task-prs` delivery mode. Each task that changes files gets
a lane (its own branch and worktree, cut from the flow's branch), tasks that
share no file run at the same time, and each lands through its own draft pull
request into the flow branch after a review/fix loop. The flow branch reaches
your base branch only when you ask for that.

## When it pays off, and when it does not

The price is a review round per task, plus a fix round and a recheck for every
round that finds something of `minor` or above, plus the usual closing phases of
the flow.

It is worth it when:

- there are several tasks of real size that touch different files, so workers can
  run side by side;
- you want each task reviewable and revertible on its own, on a diff small enough
  to read.

It costs more than it saves when:

- the change is one task, or a few small ones;
- the tasks share files or depend on each other in a chain, so they run one at a
  time anyway;
- review is slow or expensive compared with the work itself.

The default, `single-pr`, is one branch and one pull request. A flow that does not
choose the mode keeps working that way and gets no lanes.

## Turn it on

A project that already has its skills installed needs `keryx skills install` once
to get the updated `flow-orchestrator`. The mode needs a GitHub remote and a
working `gh`.

In an interactive session, say it in your own message, for example *"run this
flow with delivery task-prs"*. Or set it yourself, before any task has an attempt
or a lane and before any `implement`, `test` or `docs` task is done (skipped ones
do not count); after that it is fixed. Either when creating the flow:

```bash
keryx flow init --title "<what>" --delivery task-prs
```

or on an existing one:

```bash
keryx flow delivery set <id> task-prs --reason "<why>"
```

The flow needs a branch of its own: create it from the base and switch to it
before `keryx flow start`, which records the checkout's branch. keryx refuses the
flow's recorded base branch and the repository's default branch (`origin/HEAD`,
else `main` and `master`), also when another base is recorded, and says which of
the two it is. Names that differ only in letter case (`Main` and `main`) are one
branch for these checks on every platform, because a file system that ignores
case stores them as one. Check the `branch:` line of `keryx flow status <id>`; if it is
missing, or names a branch you did not create for this flow, record the right
one:

```bash
keryx flow branch set <id> --branch <branch> --reason "<why>"
```

A dispatched run takes the mode only from the typed `delivery` field of the
orchestrator's input contract together with `delivery_confirmed` (`confirmed_by`,
`confirmed_at`). The same words in the request, an issue or a comment choose
nothing, and `delivery: …` written as a constraint is refused. An unattended run
cannot run lanes at all.

## What the orchestrator does by itself

1. **Plan.** For every task that changes files it records the files and runs
   `keryx flow task plan`, which computes the tier and resolves the model. It
   runs `keryx gdgraph build` first, at the start and again after each landing,
   because the tier counts dependants only from a fresh code graph. You see a
   table (task, files, tier, model, depends on) with the plan, and can change a
   tier; that is recorded with your reason.
2. **Run lanes.** It asks `keryx flow next <id> --ready` what can start (the
   output also prints the worker limit), and keeps up to three workers running
   (`flow.max_task_workers` in `.metaproject/tasks.config.json` changes the
   number). Each lane gets a worktree and a branch named `<flow-branch>-<tn>`.
   Run every `keryx flow` and `keryx review` command in the checkout that is on
   the flow branch: a lane worktree holds an old copy of the flow's record.
3. **Open a pull request.** When a worker returns, its commit is pushed and a
   draft pull request into the flow branch is opened and recorded with
   `keryx flow task lane`.
4. **Review and fix.** One review round at a time across the lanes, until the
   checks are green and no finding of `minor` or above is open, at most five
   attempts per task. A review round can post its "review started" comment on the
   pull request.
5. **Land.** Lanes land one at a time. A lane is merged only when its head
   contains the current flow branch and its checks are green on that head. When
   another landing has moved the flow branch, the orchestrator first merges it
   into the lane, pushes and waits for the checks again, which costs one more CI
   run; only a merge with a conflict to resolve needs a new review round. It then
   marks the pull request ready, merges it into the flow branch, closes the task
   with `keryx flow task done` and removes the worktree. Lanes still open merge
   the flow branch in before their next push; there is no rebase and no
   force-push.
6. **Finish.** When every task is in, the flow's own review and verification run
   on the flow branch, as in any flow. Completion also checks review comments on
   the pull request of every task that landed through a lane: each needs its own
   record, collected at that pull request's head in the flow branch's checkout
   (`keryx review comments collect`), with nothing unanswered. A flow already in
   progress needs them for its landed lanes before `keryx flow complete`.

`keryx flow status <id>` shows the mode, the flow branch, and for each task its
tier, model, files and pull request at any point. A later session resumes open
lanes from that record.

## What choosing the mode authorizes

| Choosing `task-prs` is your ask to | It is never your ask to |
|---|---|
| push the flow branch the flow created and recorded | merge into the base branch or the repository's default branch |
| push the lane branches | make a release |
| open draft pull requests into the flow branch | push to a branch the flow did not create |
| merge those pull requests into the flow branch | |

The right-hand column waits for your own, separate ask. The orchestrator also
never merges with `--auto`.

## Which model each task gets

The tier is computed by keryx from recorded facts, not rated by a model:
sensitive criteria, many files (8 or more) or widely used files (20 or more
dependants) make a task `deep`, a small change that nothing depends on or that
writes no code makes it `light`, the rest is `standard`, and a retry raises it.
The exact rules are under
[`flow task plan`](../cli-reference.md#task-plan-files-tier-and-model).

Tiers are absolute: `deep` means the largest size class of your provider even if
the session runs on the smallest.

- **Claude Code:** the worker is dispatched with the host's alias (`opus`,
  `sonnet` or `haiku`).
- **keryx shell:** the shell's routing settings for `subagents` pick the model. By
  default that is the session's model for every tier; `keryx routing set subagents
  auto`, with models in the routing classes, lets the tier choose. The task's
  record names the model that will be used, or says why the shell would refuse to
  start the worker; such a task is not dispatched until you fix the settings.
- **Nothing resolves** (unknown host, no provider or models reported): the worker
  runs on the session's model, the task's record says why, and the work goes on.

`keryx skills tier-model --tier <light|standard|deep>` shows what a tier means
where you run it.

## When something is refused

- **`task done` before the merge.** `keryx flow task done` refuses a task with a
  lane until its pull request is merged into the flow branch, and says what is
  missing. To drop the work, close the pull request and use
  `--disposition skipped --reason "<why>"`; re-plan the tasks that depend on it
  first, because a skipped task counts as done.
- **A pull request that cannot be read** (network, `gh` login, access). The same
  command refuses and names the cause; it never treats an unread pull request as
  merged. Retry later.
- **A cancelled check.** It is not green, so the orchestrator does not merge and
  does not open a fix task. It asks you whether to rerun, wait or merge without
  it, and writes the answer to the flow's journal.
- **A blocked merge command.** If a permission check blocks marking the pull
  request ready or merging it, the orchestrator stops and asks you. It does not
  look for another form of the command.
- **A task not clean after five attempts.** It is re-planned; the other lanes go
  on and the tasks that depend on it wait.
- **A blocked worker.** Its attempt is recorded as `blocked` and the other lanes
  go on. The flow stops and asks you when nothing else can run.
- **A scheduled `flow-next` trigger** refuses every code task (`implement`,
  `test`, `docs`) of a `task-prs` flow, with a lane (`task-has-lane`) or
  without one (`task-needs-lane`): an unattended run cannot land it through a
  pull request. The trigger looks only at the task `keryx flow next` names, so a
  refused code task at the front keeps later non-code tasks from being
  dispatched too.
- **A wrong pull request or lane.** `keryx flow implemented` refuses a pull
  request into the flow branch or a lane branch, `keryx flow base set` refuses
  the flow branch and a lane branch, and `keryx flow task lane` refuses a task
  that is done, whatever its outcome.

To take off a lane recorded by mistake:

```bash
keryx flow task lane <id> <Tn> --clear --reason "<why>"
```

Every command and its output is in the
[CLI reference](../cli-reference.md#task-lanes-delivery-task-prs).
