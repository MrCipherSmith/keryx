# flow-complete Skill

Finish a flow whose PR has passed review, been merged into the base branch, and
whose status is `implemented`.

## Workflow

1. Re-verify the package: description matches the result; plan followed or
   deviations journaled; all tasks done.
2. Confirm every acceptance criterion after actually checking it:
   `keryx flow ac confirm <id> ACn --note "<evidence>"`. This appends a
   signature (who, when, what was confirmed); pass `--signed-by "<name>"` to
   name the signer explicitly - otherwise it falls back to `KERYX_ACTOR`, then
   local git identity, and is recorded with that weaker basis.
3. Verify that the PR was merged into the base branch recorded for the flow,
   then run `keryx flow complete <id> [--signed-by "<name>"]`. Gates: AC
   confirmed + checksum intact; merged PR exists with green checks; code-health
   gate passes; and, for a flow that opted in (`flow init --owner` set the
   flag), an owner recorded - fails naming
   `keryx flow owner set <id> --owner "<name>" --reason "<why>"` if not; and,
   for a flow created from 0.3.53 on, the flow folder committed (the
   `folder-committed` gate checks only that `flow.json` is in `HEAD`). With
   `flow.package_storage: "local"` there is nothing to commit: a package created
   local skips the gate, and an older one skips it only when git ignores its
   folder. Otherwise, if the gate says the folder is ignored by git, follow its
   hint (suggest `local` to the operator, or offer `flow close`), never
   `git add -f`; if the folder is not ignored, `git add .metaproject/flows/<dir>
   && git commit` in the PR that carries the code. That commit at closing
   is a rule to follow, not one the gate checks. A
   flow created with `--require-confirmation` needs one more gate: get
   a token first: in keryx shell call the `flow_confirm` tool (the operator
   answers it as a card; never send the operator to a terminal), outside it run
   `keryx flow confirm <id>` in a terminal (a typed challenge). The token is
   short-lived and single-use; it proves an interactive step ran, not that a
   human did. Then pass it as
   `--confirm-token <token>`. On pass this also appends a completion
   signature.
4. Gates fail -> flow auto-returns to in-progress with fix notes:
   - small fixes: run a fix agent, then re-run the review/fix loop from step 2;
     the next review round is just `keryx review start` on the new head - it
     detects the round and reviews the delta (fix changes with a small roster
     and the prior findings, new changes as round 1); never pass a whole-branch
     range or `--all` per round;
   - large fixes: describe what is wrong in the journal and relaunch the
     implementor/orchestrator against the updated plan.
   - a flow left stuck in `completing` (a crash or an interrupted attempt,
     never a normal gate failure) is moved back with
     `keryx flow recover <id> --reason "<why>"`.
5. Gates pass -> flow is done:
   - source was an issue: `keryx flow complete <id> --comment` posts a
     short, factual summary comment to the issue;
   - no issue: ask the user whether to create a ticket for the record.

## When the flow will not complete

Work that landed another way, was dropped, or was replaced is not completed:
offer `flow close`. In keryx shell call the `flow_close` card. Elsewhere run
it once yourself: `keryx flow close <id> --kind <landed|abandoned|superseded>
--reason "<why>" [--pr <url>] [--superseded-by <flow-id|url>]`. It writes
nothing and prints the failing gates and the exact question, with the PR's state
and the attempts still open. If it opens a prompt instead, never answer it: stop
the command and ask the operator. Show them what was printed, ask the operator
that text word for word, and run the command again with their answer in
`--answered-by`, `--question-text` and `--answer-text`, in place of any earlier
ones; or give them the command for their own terminal. An answer closes or
reopens a flow once: ask again for the next close or reopen. In an unattended
run both are refused without a question: report it and stop. `flow reopen` works
the same way.

Kind: `landed` when the change reached the base branch outside this flow;
`abandoned` when the work was dropped; `superseded` when another flow or PR
replaces it (`--superseded-by` is required). A flow that passes its gates, or
lacks only its confirmation token, is completed, not closed. Only the operator's
yes closes it; `keryx flow reopen <id> --reason "<why>"` undoes it.

Until it is reopened, a closed flow takes no work: `flow next` answers that it is closed,
and the task verbs, `flow ac confirm`, `flow ac update`, `flow ac reseal` and
`flow base set` refuse it. An attempt left open by the close is ended after a
reopen, before its task is dispatched again.

If the project keeps `.metaproject/` out of git, suggest to the operator that
they set `flow.package_storage` to `local` in `.metaproject/tasks.config.json`.

Never: commit the flow package to a side branch; edit `flow.json`; `git add -f`
an ignored flow folder; rewrite acceptance criteria to fit the result; change
`flow.package_storage` yourself; ask to commit the package once
`flow.package_storage` is `local`.
