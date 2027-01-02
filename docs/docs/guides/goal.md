# `/goal`: start a goal, optionally let it continue by itself

`keryx shell`/TUI already binds a session to a Slate and a SAC workspace
implicitly, by watching for an action-intent turn. `/goal <text>` is the
explicit, deterministic alternative: it opens the Slate immediately, skips
the heuristic, and can optionally keep re-driving the
turn on your behalf instead of stopping after one.

```text
/goal <text> [--workspace <id>] [--auto [N]]
/goal --flow <id> [--check "<command>"]
```

Agent-mode only (`keryx shell`, TUI, `harness run --goal ...`). Chat mode has
no tools and no Slate, so `/goal` has no chat-mode meaning.

## The one-shot form

```text
/goal Add rate limiting to the /export endpoint
```

- Opens the Slate and injects Anchors (root, touched files, runtime) into
  history once, so the model doesn't have to re-derive them.
- Resolves-or-creates a SAC workspace binding by the same tool-calling
  judgment `ask_user`/`spawn_subagent` already use — pass `--workspace <id>`
  to skip that judgment and bind explicitly:

```text
/goal Add rate limiting to the /export endpoint --workspace ws_a1b2c3
```

`--workspace <id>` is only recognized at the very end of the line — never
mid-sentence — so ordinary goal text that happens to contain the word
"workspace" is never swallowed as a flag.

- Runs exactly one turn, then stops. Whether the goal was actually achieved
  is left to the model's own narrative — nothing re-checks it.

## Bounded autonomous continuation

```text
/goal Migrate the billing module off the deprecated client --auto
```

`--auto` (optionally followed by a positive-integer round cap — default
`8`) arms a round-capped loop instead of stopping after the first turn:

1. **Durable "is this done" record, reused, not reinvented.** If the Slate's
   Course has no Flow bound yet, `--auto` provisions one — `flow init` →
   `freeze` → `start`, with one acceptance criterion tied directly to the
   goal text, marked `[verify: judged]` — and binds it. An already-bound Flow is reused as-is.
2. **The loop.** After the first turn, while the Flow isn't done and rounds
   remain, `/goal` synthesizes a continuation message naming the Flow's
   live remaining tasks and re-drives the turn. The stop signal is the
   *same* `isCourseDone`/`courseFromSlate` check the ordinary wrap-up path
   already runs on every turn — not a second, parallel "is it done"
   detector.
3. **One verifier call before the final stop, not an evidence catalog.**
   Once the loop's ordinary stop condition is met (or the round budget is
   exhausted), a single `spawn_subagent` (`read_only`) call independently
   checks the stated goal against the current repository state and reports
   `{ achieved, gaps }`. On a rejected verdict with rounds still left, the
   Slate reopens (fresh Anchors, same bound Flow/workspace) for exactly one
   more round — a single second chance, never a re-verify loop.

```text
/goal Migrate the billing module off the deprecated client --auto 5
```

An explicit round cap overrides the default `8`. A non-integer value after
`--auto` is never a parse error — it falls through as ordinary goal text,
matching how `--workspace` already handles the same ambiguity.

### Isolation

The armed round budget lives only on the in-memory session object
(`SlateSessionRef.autoGoalRounds`) — it is **never** written to
`slate.json`. A forked or resumed session gets a brand-new session object
that structurally never has this field set, so an unattended loop can never
silently carry over into a session that never asked for it.

### What still gates every write

`--auto` changes how many turns run before `/goal` stops — nothing else.
Every tool call inside every round still goes through the exact same
`resolveApprovalDecision` gate as a manual turn. Nothing about approval
mode changes.

## Carry out a plan, task by task

```text
/goal --flow 012
```

For a large task with a clear plan, and for a small local model above all.
`--auto` keeps one conversation for the whole goal and ends when the model says
it is done. `--flow` takes the open tasks of a [flow](../modules.md) in order
and does this for each one:

1. **Starts with an empty context.** The model sees the goal, the plan, short
   results of the tasks before, the acceptance criteria and its own task. The
   earlier messages stay in the session's archive.
2. **Runs the task's check.** Each open task needs a command that proves it is
   done. The task is closed only when the command exits with 0, whatever the
   model says. A failed check goes back to the model with the end of its output.
   There are three tries; the last one starts with an empty context again.
3. **Saves the result in the flow**, with the check as evidence, and goes on.

### Prepare the plan

```bash
keryx flow task add 012 --title "Write the CSV exporter in src/export.ts" --check "bun test src/export.test.ts"
keryx flow task check 012 T6 --command "bun test src/button.test.ts"
keryx flow task done 012 T1 --disposition skipped --reason "not part of this plan"
```

The flow must be started (`keryx flow freeze`, `keryx flow start`). Every open
task needs a check, or the run does not begin and names the tasks without one;
`--check "<command>"` at the end of the line covers those. Skip the generated
tasks T1 to T4 if your plan does not use them.

Small tasks work best: one or two files, and a check that fails before the work
and passes after it. A wide check, such as the whole test suite, says little
about one task.

### Stop and go on

Press Esc in the full-screen shell; in `--no-tui` press Ctrl-C, which also
closes the shell. The same command
goes on from the first open task, also after a crash or a restart. It also stops
by itself when a task still fails after three tries, and when the model's server
does not answer for about eight minutes.

If a task is too hard for the model, start keryx with a stronger one and run the
same command: it begins with that task.

### Unattended for hours

Commands and edits still go through the permission mode, and the checks do too.
In `ask` mode the run waits for you at each of them. In `auto` mode it asks only
about risky ones. Without a terminal:

```bash
echo '/goal --flow 012' | keryx shell --no-tui --permission-mode auto
```

### What it does not do

- It does not confirm the acceptance criteria, commit, or open a pull request.
  That stays with you.
- It does not know whether a check is good. A model can still change a test to
  make it pass, so read the diff. The model cannot close its own task or change
  its check through `keryx flow`; the checks are read once, when the run starts.
- It runs in `keryx shell`. Keryx Desktop and other ACP clients answer that the
  command works only there.

## Limits

- No cross-session autonomous resumption of `--auto` — an armed loop does not
  survive a process restart, `keryx sessions fork`, or `/resume`. A `--flow` run
  is started again with the same command.
- Not a general adversarial multi-skeptic committee — one verifier call per
  stop attempt, not several running in parallel.
- No persistent goal-state file or event log: the Flow (`flow.json`)
  is the durable record.

## Where to go next

- [Shared Agent Context](shared-agent-context.md) — the resolve-or-create
  workspace binding and wrap-up dispatch `/goal` reuses unchanged.
- [Slate for external agents](slate.md) — the sibling MCP-exposed surface
  for hands other than keryx's own runtime.
- [Requirements: `/goal` continuation](https://github.com/MrCipherSmith/keryx/tree/main/docs/requirements/goal-continuation) —
  the as-built design of this feature.
