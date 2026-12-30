# tasks (Task Manager)

Version: 0.1.0

## Purpose

Agent-first flow lifecycle: initialization with frozen acceptance criteria,
strict status state machine, reviewed-and-merged PR completion gates, and
tracker reporting.

## Commands

- `keryx flow init (--issue <url> | --title "<t>")`
- `keryx flow list | status <id>`
- `keryx flow freeze <id>` / `flow start <id>`
- `keryx flow task add|done ...`
- Task lanes, delivery `task-prs` (each code task lands through its own pull request into the flow branch):
  `keryx flow delivery set <id> single-pr|task-prs --reason "<why>"` (or `flow init --delivery`),
  `keryx flow branch set`, `keryx flow task plan <id> <Tn> --files <a,b>` (tier and model),
  `keryx flow next <id> --ready` (what can start now), `keryx flow task lane <id> <Tn>`; `task done`
  refuses a task with a lane until its pull request is merged. The default is `single-pr`
- `keryx flow owner set <id> --owner "<name>" --reason "<why>"`
- `keryx flow ac confirm|update ...` (`ac update` also takes `--criterion ACn
  --text "<criterion>"` to rewrite/append one line)
- `keryx flow implemented <id> --pr <url>`
- `keryx flow complete <id> [--comment] [--signed-by "<name>"] [--confirm-token <token>]`
- `keryx flow confirm <id> [--merged]` (in keryx shell the `flow_confirm` tool
  does this as an operator card; mints a short-lived, single-use
  confirmation token; only for a flow created with
  `flow init --require-confirmation` or `completion.require_confirmation:
  true`)
- `keryx flow close <id> --kind <landed|abandoned|superseded> --reason "<why>"
  [--pr <url>] [--superseded-by <flow-id|url>] [--signed-by "<name>"]` (in keryx shell the `flow_close`
  card; the operator confirms; the flow becomes `closed` and takes no work: `flow next` says so, and the task
  verbs, `ac confirm|update|reseal` and `base set` refuse it) and `keryx flow reopen
  <id> --reason "<why>" [--signed-by "<name>"]` (restores the status it was closed from)
- `keryx flow recover <id> --reason "<why>"` (moves a flow stuck in
  `completing` back to `in-progress`)
- `keryx flow block <id> --reason "<why>"` / `keryx flow unblock <id>` / `flow check` (duplicate ids, including a
  number the default branch holds, warns about a number another remote branch holds and, unless
  `flow.package_storage` is `local`, about a flow folder that is not committed) / `flow renumber <dir> --to <id> --reason "<why>"` (refuses an id a
  known remote branch uses)

The flow folder is committed in the same PR as the code; the commit at closing is
a rule to follow, not one the gate checks. `flow complete` fails the
`folder-committed` gate only when the folder's `flow.json` is not in `HEAD`
(flows created from 0.3.53 on). A project that keeps `.metaproject/` out of git
sets `flow.package_storage: "local"` in `.metaproject/tasks.config.json`;
packages created then skip the gate, and an older package skips it only while
git ignores its folder. Never commit the package to a side branch, edit
`flow.json`, or `git add -f` it.

Spend, confirmations, signatures and gate outcomes across flows:
`keryx governance report`. Recurring or one-off unattended agent turns:
`keryx schedule add|edit|list|show|pause|resume|run|remove`.

## Entry

- `flows/` (flow packages)
- `skills/flow/SKILL.md`
