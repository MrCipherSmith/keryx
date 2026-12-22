### Known exceptions are not blocked work

For released work whose remaining refusal is known, show `flow check-complete
<id>` and ask the operator; do not mark it blocked just because clean closure
is impossible. Repair a retargeted base with `flow base set <id> --base
<branch> --reason "<why>"`. Record subsequent fix PRs with `flow implemented
<id> --pr <url> --fix-of <round-ref>`.

Use `flow complete <id> --accept-gate <gate|review:condition>` once per current
refusal, with `--reason "<why>"`. This requests fresh operator confirmation,
not an automatic override. In shell call `flow_complete_exceptions`; elsewhere
use the controlling terminal or the existing host-question protocol
(`--answered-by <host:ref>`). Never invent the operator's words. Nested and
unattended contexts cannot confirm. AC integrity/confirmation, tasks, owner,
committed folder and required completion-token gates cannot be excepted.
Preserve failed outcomes and operator words; report **completed with
exceptions**, not clean. Status/list, journal and product index retain it.

### Closing a flow that will not complete

When the work will not complete cleanly (it landed another way, was dropped, or
another flow replaced it), offer `flow close`, not an exception and not a
bypass. In keryx shell call the `flow_close` card. Elsewhere run it once
yourself: `keryx flow close <id> --kind <landed|abandoned|superseded> --reason
"<why>" [--pr <url>] [--superseded-by <flow-id|url>]`. It writes nothing and
prints the failing gates and the exact question. Show the gates, ask the
operator that text word for word, and run the command again with their answer
in `--answered-by`, `--question-text` and `--answer-text`; or give them the
command for their own terminal. `flow reopen` works the same way. Pick the kind from the facts: `landed` when the change reached
the base branch outside this flow; `abandoned` when the work was dropped;
`superseded` when another flow or PR replaces it (`--superseded-by` is
required). A flow that passes its gates is completed, not closed. Only the
operator's yes closes it; `flow reopen <id> --reason "<why>"` undoes it.

When the folder cannot be committed because the project keeps `.metaproject/`
out of git, suggest to the operator that they set `flow.package_storage` to
`local` in `.metaproject/tasks.config.json`.

Never: commit the flow package to a side branch; edit `flow.json`; `git add
-f` an ignored flow folder; rewrite acceptance criteria to fit the result;
change `flow.package_storage` yourself; ask to commit the package once
`flow.package_storage` is `local`.

