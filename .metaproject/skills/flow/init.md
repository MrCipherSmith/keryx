# flow-init Skill (initialization orchestrator)

Initialize a flow from a problem description or a GitHub issue URL. Runs as
Phase 1 of the gdskills `flow-orchestrator`, or standalone. Non-trivial
initialization is decomposed by dispatching gdskills workers; trivial flows can
be filled inline.

## Worker communication (schema-governed)

Workers inherit no session state - construct each dispatch explicitly
(`.metaproject/rules/process/subagent-context-construction.md`). Every dispatch is
a `subagent-dispatch` object
(`.metaproject/core/gdskills/contracts/subagent-dispatch.schema.json`) and every
worker reply is a `subagent-result`
(`.metaproject/core/gdskills/contracts/subagent-result.schema.json`) whose first
line is `STATUS:` (`.metaproject/rules/process/subagent-status-protocol.md`). Set
`run_id` to the flow id and `dispatch_id` to `<flow-id>-<step>`.
Every dispatch's `constraints` carries the mandatory agent-conduct entry: the
"Dispatch form" line of `.metaproject/rules/process/agent-conduct.mdc`, verbatim
(the schema refuses a dispatch without it).

## Workflow

A flow made from a discussion draft (`keryx flow init --draft <name>`, its
`discussion.html` is in the package) is already filled and frozen: skip this
skill and start it when the person asks.

1. Create the package: `keryx flow init --issue <url>` or
   `--title "<problem>"`, adding `--owner "<name>"` when the accountable human
   is already known (never inferred; set later with `flow owner set` if not).
   Add `--require-confirmation` when completion should need a terminal
   confirmation token (`flow confirm`), not only the CLI gates. The CLI
   scaffolds the package and collects deterministic context (issue body,
   memory search, gdgraph artifacts, health). The new id skips numbers used on
   known remote branches; commit the flow folder in the same PR as the code.
2. Enrich context - dispatch `context-collector` with `context_refs` to the
   flow package; it writes compact findings, not raw dumps. For an issue also
   dispatch `issue-analyzer`; for a described feature, `feature-analyzer`.
   Fold each `subagent-result` into context.md.
3. Formalize description.md: problem, expected outcome, out of scope.
4. Brainstorm approaches - dispatch `brainstorm` (2-3 options, trade-offs);
   record the chosen approach and rejected alternatives in plan.md.
5. If hard requirements are ambiguous, dispatch `interviewer`: focused
   questions with options and a recommendation. Do not guess hard requirements.
6. Break work into tasks: `keryx flow task add <id> --title ... --kind
   context|implement|test|review|docs`. The four `origin: "scaffold"` rows
   T1-T4 already exist as a default checklist — work them, or close the ones
   your plan supersedes with
   `keryx flow task done <id> <Tn> --disposition skipped --reason "<why>"`.
   Nothing closes them on a timer; leaving them open blocks `flow complete`.
7. Write acceptance-criteria.md: hard, verifiable `- ACn:` criteria grounded in
   the collected evidence. Every criterion ends with one marker:
   [verify: exec `<command>`] or [verify: invariant `<command>`] (a
   backticked command), [verify: judged] (a human checks: live run, operator
   decision, text quality), or [verify: none — <reason>]. If a kind is
   unclear, ask the operator ONE question listing the criteria with proposed
   kinds, before `flow freeze`. Behaviour with an external dependency or a
   failure path gets its own failure-scenario criterion with an observable
   result (saved, error visible, retry creates no duplicate); a check claimed to
   catch a regression carries `· sensitive: revert|mutation|failure-scenario`
   and the confirm note carries `evidence: <ref>` (revert/mutation run or failure-scenario reference).
8. Re-verify the whole package, then freeze and hand off:
   `keryx flow freeze <id> --yes` -> `keryx flow start <id>` (the operator
   already answered the kinds question, so the freeze must not prompt).

Read each worker's `STATUS:` first: `NEEDS_CONTEXT`/`BLOCKED` -> enrich and
re-dispatch (do not mark done); `DONE`/`DONE_WITH_CONCERNS` -> fold the result
in and journal any concerns. After freeze, the implementor works the plan and
must not modify acceptance criteria or flow state directly.
