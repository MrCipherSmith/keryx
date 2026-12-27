# Job Orchestrator - Detail

The step procedures and reference sections of `job-orchestrator`, moved out of
`SKILL.md` so the part read on every run stays short. `SKILL.md` names the section to
read and the moment to read it; a section here is as binding as if it were still
there. Section numbers (`2.6`, `0.2`, `1.3`) are shared with `SKILL.md`: `0.x`, `1.x`,
`2.1` and `3.x` are in `SKILL.md`, `2.2`–`2.10` are here.

## Contents

- Phase 2 step procedures
  - 2.2 Step: ANALYZE
  - 2.3 Step: CONTEXT
  - 2.4 Step: PREPARE
  - 2.5 Step: TESTS-CREATOR + IMPLEMENT
  - 2.5.1 Post-Implementation Checkpoint
  - 2.5.2 Step: IMPLEMENT SANITY CHECK
  - 2.6 Step: REVIEW
  - 2.7 Step: FIX (conditional)
  - 2.8 Step: VERIFY (code-verifier)
  - 2.8.1 Step: VERIFY-POST-FIX (code-verifier, conditional)
  - 2.8.2 Step: PERF-CHECK (optional)
  - 2.8.3 Step: SKILL LEARNING (conditional)
  - 2.9 Step: REPORT
  - 2.10 Step: PR (conditional)
- Plan Extension (Dynamic Planning)
- State Management
- state.json Specification
- Automation Settings
- Dry-Run Mode
- Budget Guards
- Error Handling
  - Error Table
  - Retry Protocol (for `retryable` errors)
- Progress Notifications
- Configurable Jobs Root
- Post-Mortem (for failed/aborted jobs)
- Metrics Collection
- Dry-run plan output example
- Post-mortem document template
- Metrics table in the report

## Phase 2 step procedures

### 2.2 Step: ANALYZE

Dispatch `issue-analyzer` as a sub-agent.

**Prepare prompt:** Read `skills/gdskills/orchestration/issue-analyzer/orchestrator-prompt.md`
and fill in:
- Issue URL or repo+number
- Codebase paths with roles
- Automation settings (skip_confirmation: true, search_depth: focused)

That file ships with the skill. If the read fails, the path is wrong or the skill is
not installed — stop and say so. Do not proceed on an improvised prompt: a missed
template is exactly the failure that hid behind the old "(if it exists)" hedge.

**Launch:**
```
Task({
  description: "Issue analysis: #<N>",
  subagent_type: "general-purpose",
  prompt: <constructed prompt>
})
```

**Parse result:** Extract JSON analysis object:
```
ANALYSIS_RESULT:
  issue_type:     from issue.type
  total_tasks:    from issue.total_tasks (= tasks.length)
  tasks: [{task_id, task_name, task_type, complexity, dependencies,
           description, target_files, acceptance_criteria, context,
           existing_tests, existing_stories, module_patterns}]
  dependency_order: from dependency_order array (already topologically sorted)
```

**Validate:** At least 1 task, no circular dependencies, all dependency references valid. Dependency_order array must contain all task_ids exactly once.

**Document:** write the analysis, then record it:

```bash
keryx job document <job-name> --type analysis --file <path/to/analysis.md>
```

It lands in the package as `analysis.md` (the source extension is preserved, so a
`.json` analysis lands as `analysis.json`) and appears in `documents` on the next
`keryx job status`.

**For `analyze` intent:** After documenting, present analysis to user. Ask:
```
Analysis complete. Found <N> tasks.
Want me to implement this? I'll create a feature branch and run the full pipeline.
○ Yes, implement
○ No, analysis is enough
```
If "Yes" → follow Plan Extension below: create an `implement` package and continue there. Do not rewrite this package's plan.
If "No" → skip to Phase 3 (COMPLETION).

### 2.3 Step: CONTEXT

Dispatch `context-collector` to build the unified context document.

**Prepare prompt:** Use the template from `skills/gdskills/orchestration/context-collector/SKILL.md`:

```
Task({
  description: "Collect context: <job-name>",
  subagent_type: "general-purpose",
  prompt: |
    You are the context-collector agent. Your task is to research and build
    a context document for the current job.

    Load the skill from: skills/gdskills/orchestration/context-collector/SKILL.md

    ACTION: collect
    JOB_NAME: <job-name>
    JOBS_ROOT: <JOBS_ROOT>
    PROJECT_DIR: <project_dir>

    DATA:
      TASK_DESCRIPTION: <from issue or user request>
      FOCUS_AREAS: <derived from analysis — affected areas, libraries>
      ANALYSIS_RESULT: <output from issue-analyzer, if available>
      KNOWN_LIBRARIES: <from package.json scan during analysis>

    Execute all phases and return a CONTEXT_RESULT block.
})
```

**Parse result:**
```
CONTEXT_RESULT:
  status:    success | error
  version:   <document version>
  summary:   <what context was collected>
```

**Validate:** status must be `success`. If `error` → log warning, continue (context is helpful but not blocking).

**After context is collected:** the orchestrator holds the context path and puts it
into every subsequent dispatch prompt:

```
CONTEXT_LOCATION: <JOBS_ROOT>/<job-name>/ai/context.md
```

**Context versioning:** the file lives at this one fixed path and is overwritten in
place on every update — never written to a new, version-numbered filename. Each
collect/update instead increments the `Version` field in the document's own
"Document Metadata" table and appends a line to its `Update Log` section (see
context-collector SKILL.md §4.1, §4.3); that table on disk is the current version.

`state.json` does not carry a context pointer and nothing writes one — do not tell a
sub-agent to look for one. The orchestrator passes the path (Constructing Subagent
Context, below); subagents receive, they do not retrieve.

**Triggering context updates during execution:**

If during later steps (implement, review) a sub-agent reports missing context or a new library is discovered:

```
Task({
  description: "Update context: <job-name>",
  subagent_type: "general-purpose",
  prompt: |
    You are the context-collector agent. Update the existing context.

    Load the skill from: skills/gdskills/orchestration/context-collector/SKILL.md

    ACTION: update
    JOB_NAME: <job-name>
    JOBS_ROOT: <JOBS_ROOT>
    PROJECT_DIR: <project_dir>
    CONTEXT_VERSION: <current version + 1>  ← written into ai/context.md's Version field; file overwritten in place

    DATA:
      TASK_DESCRIPTION: <original task description>
      UPDATE_REASON: <why context needs updating>
      FOCUS_AREAS: <new areas to research>

    Execute update flow and return a CONTEXT_RESULT block.
})
```

### 2.4 Step: PREPARE

Create git worktree for feature branch.

> **CRITICAL**: Feature branches MUST be created via `keryx worktree create`: it runs `git worktree add` and then gives the worktree the project's Metaproject, which a plain `git worktree add` does not.
> **NEVER** use `git checkout -b` or `git switch -c` — this switches the main working directory.
> The worktree is a **sibling directory** to the project directory.

**Determine branch name:**
```
Format: feature/<custom-slug>
Slug: descriptive, lowercase, alphanumeric+hyphens, from issue title/feature
Examples: feature/pipeline-validation, feature/mirror-step-source-column
```

**Create worktree:**
```bash
# Fetch latest base branch
git -C <project_dir> fetch origin <base_branch>

# Create worktree as SIBLING directory
(cd <project_dir> && keryx worktree create <branch-slug> --branch feature/<branch-slug> --base origin/<base_branch> --path ../<branch-slug>)

# Example:
# Project dir: /Users/user/projects/<PROJECT>
# keryx worktree create pipeline-validation --branch feature/pipeline-validation --base origin/develop-2 --path ../pipeline-validation
# Result worktree: /Users/user/projects/pipeline-validation
# Result branch:   feature/pipeline-validation

# Auto-detect package manager and install dependencies
if [ -f <worktree_path>/bun.lock ] || [ -f <worktree_path>/bun.lockb ]; then
  PM="bun"; RUNNER="bun run"; bun install --cwd <worktree_path>
elif [ -f <worktree_path>/pnpm-lock.yaml ]; then
  PM="pnpm"; RUNNER="pnpm run"; pnpm install --prefix <worktree_path>
elif [ -f <worktree_path>/yarn.lock ]; then
  PM="yarn"; RUNNER="yarn"; yarn --cwd <worktree_path>
elif [ -f <worktree_path>/package-lock.json ]; then
  PM="npm"; RUNNER="npm run"; npm install --prefix <worktree_path>
elif [ -f <worktree_path>/requirements.txt ]; then
  PM="python"; RUNNER=""; pip install -r <worktree_path>/requirements.txt
elif [ -f <worktree_path>/go.mod ]; then
  PM="go"; RUNNER=""; (cd <worktree_path> && go mod download)
fi
```

> **IMPORTANT**: After creating the worktree, ALL subsequent operations (implementation, review, lint, test, git) MUST run in the **worktree directory**, NOT in the original project directory.

> **Concurrency**: every subsequent git command MUST use `git -C <worktree_path>`, never a bare `git`, and MUST NOT `git stash` or `git add -A`/`--all`/`.` — see `rules/process/git-concurrency.mdc`. Pin each dispatch to `<worktree_path>` explicitly; a dispatched agent's first action is `cd <worktree_path> && pwd && git branch --show-current`, re-checked before its first write.

**Record state:**
```
BRANCH_STATE:
  name: feature/<branch-slug>
  base: <base_branch>
  worktree_path: <absolute path to worktree>
  project_dir: <original project directory — DO NOT modify>
  created_from_commit: <commit hash>
  package_manager: <PM>
  run_command: <RUNNER>
```

> **Carry `package_manager` and `run_command` into every subsequent dispatch prompt** — all subsequent steps use these instead of hardcoded `npm`. They are not persisted; the orchestrator holds them for the run and states them explicitly in each dispatch.

**Record:** close the step and put the branch on the record:

```bash
keryx job step <job-name> prepare --status completed --reason "feature/<branch-slug> at <worktree_path>"
```

`--reason` is appended to the package's `journal.md` with a timestamp, which is where
"what branch did this job use" is answerable after the session ends.

### 2.5 Step: TESTS-CREATOR + IMPLEMENT

tests-creator runs before task-implementer for every task, with no exceptions.

There is no `wave-executor` agent. Each wave is two dispatches the orchestrator makes
itself — `tests-creator`, then `task-implementer` — and both are real, installed
skills. Nothing is delegated to an intermediary that does not exist.

**CONTEXT BUDGET RULE: instruct every dispatched agent to write its full result to a
file and return only a compact summary line.** The orchestrator's context grows with
what agents *return*, not with what they do; a returned result file path costs a line,
an inlined verification log costs thousands. After 3–4 waves of inlined results the
session freezes on context reload, which is the failure this rule exists to avoid.

---

#### Wave ordering

Waves come from `dependency_order` in `ANALYSIS_RESULT`, which `issue-analyzer` already
returned topologically sorted and which 2.2 validated. Wave 1 is every task with no
unsatisfied dependency; wave N+1 is every task whose dependencies are all in waves 1..N.
Do not re-derive an ordering the analysis already produced.

#### Execution pattern

```
FOR wave_index, wave_tasks in enumerate(WAVES):

  keryx job step <job-name> tests-creator --status in-progress      # wave 1 only
  # Step A — tests-creator (MANDATORY, run first)
  keryx skills resolve-context --for test --files <task target_files, comma-joined> --task-type <task_type> --task-text '<task title and description, each ' written as '\''>' --out <JOBS_ROOT>/<job-name>/results/<task_id>.test.resolved.json
  Dispatch one tests-creator per task in this wave, in a SINGLE turn (parallel), each carrying resolved_context_file.
  Wait for ALL of them. Collect TEST_SPECS[task_id] from each response, then per result:
    keryx skills contracts validate <task_id>-tests.json --schema tests-creator-output --resolved <that resolved file>
  keryx job step <job-name> tests-creator --status completed         # last wave only

  # Parallel safety check, before Step B:
  # if two tasks in this wave share a target_file, dispatch them sequentially.

  keryx job step <job-name> implement --status in-progress           # wave 1 only
  # Step B — task-implementer (after all test stubs are committed)
  keryx skills resolve-context --for implement ... --out <JOBS_ROOT>/<job-name>/results/<task_id>.implement.resolved.json
  Dispatch one task-implementer per task in this wave, in a SINGLE turn (parallel),
  each carrying test_case_specs: TEST_SPECS[task_id] and resolved_context_file (an entry promoted by a declared condition, reason condition:glob:<g> or condition:keyword:<k>, needs its project_context_applied item to carry path, sha256 of the whole file, the declared anchor, a summary of 40+ characters in the worker's own words, and how read|followed, never n/a).
  Wait for ALL of them; per result: keryx skills contracts validate <result.json> --schema task-implementer-output --resolved <that resolved file>

  Read each result's STATUS line:
    DONE / DONE_WITH_CONCERNS → accept it (record every concern)
    BLOCKED                   → do not accept it; read its result file

  # Task boundary commit, for EVERY accepted result, before anything else,
  # whatever auto_commit was (see "Task boundary commit" below):
  FOR each accepted result: commit its still-changed reported paths, or skip

  any BLOCKED → STOP, resolve or ask the user
  otherwise   → continue to next wave
```

#### tests-creator dispatch (Step A)

```
Task({
  description: "Wave <N> tests: <task_id>",
  subagent_type: "general-purpose",
  prompt: |
    Load skill: skills/gdskills/quality/tests-creator/SKILL.md

    ## Task
    <the single task object>

    ## Workspace
    - worktree_path:    <absolute path>
    - branch:           <branch name>
    - package_manager:  <pm>
    - run_command:      <runner>
    - context_path:     <JOBS_ROOT>/<job-name>/ai/context.md
    - resolved_context_file: <JOBS_ROOT>/<job-name>/results/<task_id>.test.resolved.json

    ## Required response
    Begin with STATUS: <STATUS>. Return the test_case_specs for this task and
    nothing else inline; write anything longer to
    <JOBS_ROOT>/<job-name>/results/<task_id>-tests.json and return the path.
})
```

**Before this wave's first task-implementer dispatch:** when `review.jev.edit_guard` is on (`.metaproject/tasks.config.json`), confirm the guard is active — `keryx review jev-edit-guard status`, else `keryx review jev-edit-guard install` — and say why in one line.

#### task-implementer dispatch (Step B)

```
Task({
  description: "Wave <N> implement: <task_id>",
  subagent_type: "general-purpose",
  prompt: |
    Load skill: skills/gdskills/orchestration/task-implementer/SKILL.md

    ## Task
    <the single task object, WITH test_case_specs: TEST_SPECS[task_id]>

    ## Workspace
    - worktree_path:    <absolute path>
    - branch:           <branch name>
    - package_manager:  <pm>
    - run_command:      <runner>
    - issue_number:     <N>
    - job_name:         <job-name>
    - context_path:     <JOBS_ROOT>/<job-name>/ai/context.md
    - resolved_context_file: <JOBS_ROOT>/<job-name>/results/<task_id>.implement.resolved.json

    ## Automation (task-implementer input `automation`)
    - auto_commit:      <implementer_settings.auto_commit>   # false: do not commit; report exact paths

    ## Required response format (compact — no inline JSON)
    STATUS: DONE
    Task: <task_id>
    Commits: [abc1234 feat(x): ...]    # auto_commit=false: Commits: none (auto_commit=false)
    Tests: <N passed, M failed>
    Result file: <JOBS_ROOT>/<job-name>/results/<task_id>.json

    Write full detail to the result file. Do NOT inline it.
})
```

**Who commits is set by the dispatch, never by a default.** Step B always passes
`auto_commit` explicitly. The worker's own default is `true`, so a dispatch that
leaves it out gets a worker that commits even when `implementer_settings.auto_commit`
is `false`.

**Task boundary commit, for every accepted result, whatever `auto_commit` was:**
a task is not done until its diff is committed (`rules/process/git-concurrency.mdc`
rule 4, "Reporting Back"). As soon as a result is accepted (`STATUS: DONE` or
`DONE_WITH_CONCERNS`), take its reported `files_modified`/`files_created`/
`files_deleted` from the result file and commit the ones git still shows as
changed, never `-A`/`--all`/`.`:
```bash
set -- <each files_modified/files_created/files_deleted path, single-quoted: 'src/a.ts' 'docs/b c.md'>   # may be none; an unquoted path with a space splits and is skipped
PENDING=()
for p in "$@"; do
  [ -n "$(git -C <worktree_path> status --porcelain -- "$p")" ] && PENDING+=("$p")
done
if [ ${#PENDING[@]} -eq 0 ]; then
  echo "boundary commit: nothing left to commit, skipped"
else
  git -C <worktree_path> add -- "${PENDING[@]}"
  git -C <worktree_path> commit -m "<type>(<scope>): <task description>

task: <task_id>" -- "${PENDING[@]}"
fi
```
With `auto_commit=false` this commits exactly the worker's paths. With
`auto_commit=true` the worker already committed, so nothing is left and the step
skips. That is the expected outcome, not an error. If paths remain after an
`auto_commit=true` worker, it left part of its diff uncommitted: the step
commits it, and you record that as a concern. Each path is checked on its own
because `git status --porcelain --` with no path lists the whole tree, `git add`
fails on a path that is neither on disk nor tracked, and `git commit` with
nothing staged exits 1. The trailing `-- "${PENDING[@]}"` commits only these
paths, so a file another lane staged is not swept into this commit.

**Each wave runs in ONE worktree.** The worktree created in 2.4 is the whole job's
workspace — waves are ordered, not isolated from each other, and a later wave sees
what an earlier one committed. That is what makes the dependency order mean anything.

**After all waves, document:** write the implementation report, then record it:

```bash
keryx job document <job-name> --type implementation-report --file <path/to/implementation-report.md>
keryx job step <job-name> implement --status completed
```

The report summarises every wave: commits, files, test totals, and each task's final
STATUS.

### 2.5.1 Post-Implementation Checkpoint

After all waves complete, check if tests were created. If not, offer `test-gen`:

```
# Derive all modified files from the per-task result files
ALL_FILES = collect from <JOBS_ROOT>/<job-name>/results/*.json

IF no test files in ALL_FILES:
  Auto-trigger test-gen for new/modified source files
  (skip test files, config files, types-only files)
```

Then present the implementation summary to user:

```
Implementation complete:
  - <N>/<M> tasks ✅
  - <X> files modified, <Y> files created
  - Tests: <created by implementer | auto-generated by test-gen | none>

What's next?
  A) 🔍 Review → fix → PR (standard pipeline)
  B) 👀 Show me the diff first — I'll review manually
  C) 🚀 Skip review, go straight to PR
  D) ⏹ Stop here — I'll continue manually
```

**Mapping:**
- A → continue to the REVIEW step (2.6)
- B → run `git diff <merge_base>..HEAD --stat` and `git diff <merge_base>..HEAD`, then re-ask
- C → skip REVIEW and FIX, go to VERIFY (2.8) → PR. Record both:
  `keryx job step <job-name> review --status skipped --reason "operator chose to skip review"`
- D → close the open steps with a reason and go to Phase 3:
  `keryx job step <job-name> <step-id> --status skipped --reason "operator stopped here to continue manually"`

**Wait for the answer.** There is no default and no timer: this skill runs as a model
in a turn-based session, and nothing here can observe wall-clock time passing while a
user does not reply. A "default after N seconds" could never fire, so it is not
offered.

### 2.5.2 Step: IMPLEMENT SANITY CHECK

Lightweight verification after all waves complete, **before** launching review.
This catches the case where a task-implementer reports `STATUS: DONE` but made no
actual git changes.

```bash
# Run in worktree directory
git diff --stat <merge_base>..HEAD
git log <merge_base>..HEAD --oneline
```

**Gate conditions:**

| Check | Pass | Fail action |
|-------|------|-------------|
| At least 1 commit exists | ≥1 commit | `implementer_settings.auto_commit=true`: `retryable` — re-dispatch the task-implementers for that wave with: "No commits were made. Implement the changes and commit them." `auto_commit=false`: the task-boundary commit (wave loop, after Step B) should already have committed each accepted result's files — if none exist, `retryable`: re-run that commit step for the wave's result files instead of re-dispatching workers. |
| At least 1 file modified | ≥1 file changed | Same as above |
| Claimed files actually modified | All files named in the result files appear in the diff | Log discrepancy as a concern, continue |

Re-open the step before re-dispatching, so the attempt is counted:

```bash
keryx job step <job-name> implement --status in-progress
```

`metrics.steps[].retries` for `implement` goes up by one. Read it back with
`keryx job status <job-name> --json` — the count is on disk, so it is still right
after a session restart.

**If the retry also produces no commits** → classify as `terminal` and stop:

```bash
keryx job step <job-name> sanity-check --status failed --reason "task-implementer reported DONE twice with no git changes"
```

```
"task-implementer returned STATUS: DONE twice but made no git changes.
Please implement manually and re-run from the review step."
```

**Record the outcome** in the journal, where it survives the session:

```bash
keryx job step <job-name> sanity-check --status completed \
  --reason "<N> commits, <M> files changed, +<A>/-<R> lines"
```

There is no `sanity_check` field in `state.json` and nothing writes one — the
journal line is the record.

---

### 2.6 Step: REVIEW

`review-orchestrator` is the review path. It is not one strategy among several: it is
the only entry point that produces a **managed review record**, and every round this
skill runs is a round that must be citable afterwards. The legacy alternatives —
launching a `code-*` profile (`code-learned-review`, or the retired ones) by hand, or the
never-bundled `code-review` 4-agent skill — are gone. They emitted prose into a chat
transcript and nothing else, which is precisely the failure the managed pipeline
replaced.

A pull request driven by this orchestrator has to pass the completion gate shipped in
0.2.71. Its conditions are what 2.6 and 2.7 are built to satisfy:

| Gate condition | Satisfied by |
|---|---|
| every fix round has a managed record | `keryx review start` before, `keryx review ingest` after (2.6.1, 2.7) |
| every finding has a terminal disposition | `keryx review complete --finding … --disposition … --evidence …` (2.7) |
| scope B is recorded when a scope-B reviewer ran | `keryx review blast-radius --json` → `review ingest --blast-radius` (2.6.1) |
| no inbound PR comment is unanswered | `keryx review comments collect` every round, `… reply --final` once (2.6.2) |
| verification stats exist | `review-verifier` dispatched, passed as `--verifications` (2.6.1) |
| no held finding lacks an operator decision | `review-premise` (Wave D) claims passed as `--premises`; each held finding asked as `review-orchestrator` "Wave D" says (2.6.1) |

#### 2.6.0 Review Scope Selection

Ask which reviewer set to use. The flags are `review-orchestrator`'s, and they select
reviewers — there is no "quick vs thorough" mode:

```
Which reviewers should run on this branch?

  A) Auto-detect from the diff (recommended) — review-orchestrator picks from changed files
  B) Named domains — e.g. --backend --security, --frontend --testing-practices
  C) Everything — --all
  D) Skip review entirely

> pick a letter
```

Then ask which optional convention reviewers to include when local convention docs or matching
paths are present:

```
Which project-convention reviewers should I include?

  A) Include all detected convention reviewers (recommended)
  B) Choose individually
  C) Skip convention reviewers

Detected reviewers:
  - review-frontend-conventions: frontend files / stories / local frontend guide
  - review-testing-practices: tests, stories, MSW, or e2e files
  - review-core-boundaries: shared core/infrastructure files
  - review-flow-graph: shared graph/flow abstraction files
```

Which reviewers are even applicable is **detected, not eyeballed**:

```bash
keryx review stack --json
```

It reads `package.json` once and every installed review-category skill's declared
`metadata.stack_requires`, and reports per reviewer whether the requirement is met.
Show only what it includes, and carry its exclusions with their reasons into the
report — a reviewer silently absent reads as a reviewer that found nothing.

**Auto-select** (skip these questions) when:
- `review_flags` is explicitly set in automation settings → use that
- `convention_reviewers` is explicitly set in automation settings → use that for optional convention reviewers
- User already chose at Post-Implementation Checkpoint (2.5.1 option A) → use auto-detect (A)

The selection is held for this run and named in the dispatch. There is no
`convention_reviewers` field in `state.json` and nothing writes one; the choice is
carried in the dispatch prompt and reported in 2.9.

#### 2.6.1 Execute the Round

**Step 1 — check the budget before dispatching, while stopping is still possible.**

```bash
keryx review budget --spent <usd-so-far> --full --outstanding <subagents still running, 0 if none>
```

`--outstanding` is the number of subagents this session still has running while the
round starts (0 when none). All three orchestrators run inline in the main session, so the
reviewers are the only fan-out; keryx cannot observe other subagents, so **the wave size
(at most 10 for `--all` or a full review; add `--full`) binds the total only when you
declare that count.** Omit it and the record states that the cap bounds the reviewers alone.

A non-zero exit means the spend ceiling (3 USD by default) is reached: stop and ask
the user rather than dispatching another fan-out.

**Step 2 — open a managed round.**

```bash
keryx review start --target branch --ref <feature-branch> --head "$(git -C <worktree> rev-parse HEAD)"
# reviewing an existing PR instead:
keryx review start --target pull-request --ref <pr-number> --head <pr-head-sha>
```

**A fix round is managed, not optional.** A round whose findings were never ingested
cannot be cited as a completed round, because nothing durable records what it found.

**Step 3 — collect inbound PR comments, every round.**

```bash
keryx review comments collect --repo <owner/repo> --pr <n> --sha <head-sha> \
  --self <our-login> --round <n> --out <JOBS_ROOT>/<job-name>/comments-r<n>.json
```

`--sha` is required and is the commit collected against; the completion gate compares
it to the PR head, so a collection that ran before the comments arrived reads as
stale rather than clean. Bot reviewers count as reviewers. Do **not** reply yet —
replies happen once, in 2.7, after the last round.

**Step 4 — build both scopes.**

```bash
BASE_SHA="$(git -C <worktree> merge-base HEAD <base_branch>)"
keryx review scope --ref "$BASE_SHA" --json > <JOBS_ROOT>/<job-name>/scope.json
keryx review blast-radius --ref "$BASE_SHA" --json > <JOBS_ROOT>/<job-name>/blast-radius.json
```

Scope A (`review scope`) is the bounded diff, with every drop recorded and its reason.
Scope B (`review blast-radius`) is what the change can break — the regression set.
**Keep both files.** `review ingest --blast-radius <file>` is refused on any round that
dispatched `review-regression`, which is every recommended and full round, and an
ingest carrying a scope-B finding without the record is refused in code.

**Step 5 — compute the model per dispatch, never by hand.**

```bash
keryx review tier --scope <scope> --diff-lines <n> --findings <n> [--security] [--verifier reasoning] --json
```

Paste the `model` block it prints into that dispatch. `model_strategy: "current"` is
gone. The command holds no model list: it routes over what the provider reports at runtime,
measured against your session model (`--session-provider`/`--session-model` or `KERYX_SESSION_*`),
and fails without one. `dispatchable: false` means routing refused: do not dispatch on that block.

**Step 6 — run `review-orchestrator` inline, in this main session.** Load
`skills/gdskills/review/review-orchestrator/SKILL.md` yourself; do **not** wrap it in a
`Task` — a subagent cannot spawn the reviewers and the skill answers
`STATUS: BLOCKED nested_dispatch_unavailable`. Give it these inputs:

```
flags:             <selected flags, e.g. --backend --security --testing-practices>
commit_range:      <BASE_SHA>..HEAD   # round 1 only; a later round takes its range from round.json
issue_url:         <issue URL, when the job has one — enables the Stage 1 spec gate>
context_doc:       <JOBS_ROOT>/<job-name>/ai/context.md
verification_mode: annotate
managed_review:    { mode: "review-flow", target: "branch", target_ref: "<feature-branch>" }
is_fix_round:      <true on any round after the first; the round, its range and prior_findings come from `review start`/`review plan`, never from your own range>
pr_comments:       { enabled: <true when a PR exists> }
```

It emits the unified report AND the fenced ```json keryx:findings``` block, runs
`review-verifier` (Wave C) and then `review-premise` (Wave D) over the consolidated
findings, and returns the verification claims and the premise claims as file paths.

**Step 7 — verification and the premise check are part of the round, not extras.**
`review-orchestrator` dispatches `review-verifier` in Wave C over the consolidated
findings. The verifier **runs something** and can only delete — it never raises a
severity, adds a finding, or rewrites one, and it never verifies a finding raised by the
same reviewer. After it, `review-premise` (Wave D) judges whether each finding is a
defect at all: it can lower a severity or hold a finding for the operator, never add
one. Both claim sets are merged by the CLI, not by hand.

**Step 8 — ingest the round.** This is what makes it citable.

```bash
keryx review ingest --report <path/to/review-report.md> --ref <feature-branch> \
  --head "$(git -C <worktree> rev-parse HEAD)" \
  --scope <JOBS_ROOT>/<job-name>/scope.json \
  --blast-radius <JOBS_ROOT>/<job-name>/blast-radius.json \
  --verifications <path/to/verifications.json> --verification-mode annotate \
  --premises <path/to/premises.json> --refuted <path/to/refuted.json> \
  --spent <usd-so-far> --outstanding <subagents in flight>
```

An unrecognised option is **refused, not ignored**. `--refuted` carries findings this round
raised and then dismissed; without it the package keeps only the survivors of an unlogged
triage. A first ingest without `--premises` holds nothing; a re-ingest carries earlier holds.

**Findings are the canonical shape.** One vocabulary, everywhere in this skill:

- severities are `blocker`, `major`, `minor`, `info` — `review-finding.schema.json`;
- the report ends with **exactly one** fenced block whose info string is
  ` ```json keryx:findings ` — ingest reads that block, not the prose, and a round
  that emits only prose cannot seed the next one;
- `reviewer` is the reviewer that actually produced the finding, never the
  orchestrator;
- identity for dedupe and for the stuck check is `dedupe_key` when the finding has
  one, otherwise reviewer + file + symbol + problem — never the display id, which is
  per-report.

**Classify:**
```
HELD      = findings review-premise holds (challenged / owner-decision) with no operator decision
OPEN      = blocker + major findings not in HELD
NEEDS_FIX = count(OPEN) > 0
```

A HELD finding is neither fixable nor clean: it never enters a fix prompt, and it blocks
the job until answered. Ask the operator about each one with the host's question tool and
record the answer with `keryx review decide-premise --answered-by …` as `review-orchestrator`
"Wave D" says (never send them to a terminal); an upheld one rejoins OPEN at its severity
(carrying `premise_verdict` and `premise_answer` as task-implementer's `FIX_CONTEXT` defines them), a dismissed one carries `dismissed-incorrect` from the
operator's decision. Unattended: stop and report the HELD list; never let the loop end reading clean while HELD is non-empty.

**Document:** record the report in the job package too, so the job and the review
record point at each other:

```bash
keryx job document <job-name> --type review --file <path/to/review-report.md>
```

#### 2.6.2 PR Review Report Publication

If this job is reviewing an existing GitHub PR, or a PR number was resolved before the
review step, ask whether to publish the consolidated review report — after the round is
ingested and before any fix decisions.

Ask unless automation settings explicitly set `publish_pr_review_report`:

```text
Publish the review report to the PR?

  A) Concise PR review only
  B) Concise PR review + detailed AI markdown artifact (recommended for follow-up fixes)
  C) Do not publish

> pick a letter (default: C)
```

**Rules:**
- The PR review and AI artifact must be written in English only, regardless of the chat language or reviewer output language.
- Default is C. Never publish to a PR without explicit user confirmation or `publish_pr_review_report: comment`, `publish_pr_review_report: comment-and-ai-artifact`.
- If the user chooses A, delegate concise review formatting to `review-orchestrator`'s PR Review Report Publication contract.
- If the user chooses B, also generate `.metaproject/jobs/<job-name>/review-ai-report.md` using `review-orchestrator`'s Detailed AI Markdown Artifact contract, and include in the comment's `Meta` section both an `AI artifact` path and an `AI artifact description` row explaining that the file carries detailed findings, fix guidance, patch guidance, regression coverage, validation plan, and follow-up agent context.
- **If no PR exists yet**, do not ask now and do not stash a pending decision — nothing persists one. Ask this question again after the PR step (2.10) creates the PR, when the answer can actually be acted on.
- The decision is acted on immediately or not at all. There is no `publication_plan` field in `state.json`; what was published is stated in the 2.9 report.

**Automation values:**
- `publish_pr_review_report: ask` -> ask the question above.
- `publish_pr_review_report: comment` -> publish the concise PR review only.
- `publish_pr_review_report: comment-and-ai-artifact` -> publish the concise PR review and create the detailed AI markdown artifact.
- `publish_pr_review_report: none` -> do not publish.

#### 2.6.3 Post-Review Checkpoint

After the round is ingested, present findings and ask the user:

```
Review round <n> complete:
  🔴 <N> blocker  🟠 <M> major  🟡 <K> minor  🔵 <L> info
  verified: <V> claims recorded, <R> findings refuted
  inbound PR comments this round: <C>

  A) 🔧 Auto-fix and continue (fix blocker + major)
  B) 📋 Show all findings — I'll decide what to fix
  C) ⏭ Skip fixes, proceed to PR as-is
  D) ⏹ Stop — I'll fix manually
```

The counts come from the ingested package, not from re-reading the prose:

```bash
keryx review status <review-id-or-path>
```

**Mapping:**
- A → proceed to the FIX step (2.7)
- B → display all findings grouped by file, then re-ask A/C/D
- C → skip FIX, go to VERIFY (2.8) — allowed only when 0 blockers; refuse while a blocker stands
- D → close the open steps with a reason (2.1) and go to Phase 3

Whichever branch is taken, **every finding still needs a disposition** before the
review can be completed — see 2.7. "Nobody chose to fix it" is `dismissed-wont-fix`
with evidence, not silence.

**Auto-proceed** (skip this question) when:
- 0 findings → go straight to VERIFY (2.8)
- only `minor`/`info` findings → skip FIX, go to VERIFY (2.8)
- `auto_create_pr: true` → auto-select A

### 2.7 Step: FIX (conditional)

Only runs if NEEDS_FIX is true. Default max: **3 iterations** (`max_review_iterations`).

Three is the self-fix bound `task-implementer` and this skill share
(`flow-orchestrator`'s review bound is five, by operator decision). *"The first three to four repair iterations account for
most achievable gains"* ([arXiv:2607.05197](https://arxiv.org/abs/2607.05197));
correctness falls **0.820 -> 0.673** across two forced revisions while
cumulative ever-correct is **0.847**
([arXiv:2607.24604](https://arxiv.org/abs/2607.24604)). Other agent tools
hardcode the same bound (`max_reflections = 3`).

The bound is a ceiling, not a target. Repetition ends the loop earlier, **regardless of
remaining iterations**: a counter cannot tell "converging slowly" from "stuck".

**A finding leaves this loop by being dispositioned, never by being absent.** One the next
reviewer did not look at is not fixed: absence-as-evidence, which the completion gate refuses.

```
UNRESOLVED_FINDINGS = OPEN from step 2.6          # never a HELD finding (Classify, 2.6.1)
PREVIOUS_REVIEW_OUTPUT = <the ingested report from step 2.6>

FOR iteration in [1, 2, 3]:
  IF NOT NEEDS_FIX: BREAK

  keryx job step <job-name> fix --status in-progress     # increments metrics.steps[].retries

  1. Group UNRESOLVED_FINDINGS by file
  2. Construct fix prompt — MUST include unresolved findings from previous attempt:

     task_type: "fix"
     findings: <UNRESOLVED_FINDINGS, in the canonical finding shape>
     iteration: <N>
     previously_unresolved: <findings that were in UNRESOLVED_FINDINGS last iteration but still present>
         → Prefix: "These specific findings were NOT fixed in iteration <N-1>: [list]"

  3. Re-run `keryx skills resolve-context --for implement` on the fix files (with `--task-text '<fix task description, each ' written as '\''>'` and a fresh `--out`), then launch task-implementer
     with the fix prompt and `resolved_context_file` (subagent_type: "general-purpose"),
     on the model `keryx review tier --fix-attempt <N> --findings <n> --json` computes
  4. Run the sanity check (step 2.5.2 logic) — verify commits were made — and `contracts validate --resolved` on the result
  5. Run the next managed round — the FULL 2.6.1 sequence, not a bare re-dispatch:
       keryx review budget  --spent <usd> --outstanding <n>
       keryx review plan    --target branch --ref <feature-branch> --head <new-head>
                            # start + scope + blast-radius + slice + required + estimate on the new head;
                            # round.json names the delta, scope.json and blast-radius.json land in the package
       keryx review comments collect --repo <r> --pr <n> --sha <new-head> --round <N+1> --out <file>
       <run review-orchestrator inline, in this session; it takes the round from round.json>
       keryx review ingest  --report <new-report> --ref <feature-branch> --head <new-head> \
                            --scope scope.json --blast-radius blast-radius.json \
                            --verifications <file> --premises <file> --refuted <file> --outstanding <n>
  6. Recompute HELD, OPEN and NEEDS_FIX from the ingested findings; a new HELD finding is asked about as in Classify
  7. Record what became of each finding raised in the PREVIOUS round — every one of
     them, before the next iteration starts:

       keryx review complete <previous-review-id-or-path> \
         --finding F-001 --disposition acted-on --evidence "fixed in <commit-sha>" \
         --finding F-002 --disposition dismissed-incorrect --evidence "<what was run, what it showed>" \
         --finding F-003 --disposition dismissed-out-of-scope --evidence "<decision, where written>"

     States: unknown, acted-on, dismissed-incorrect, dismissed-wont-fix,
     dismissed-out-of-scope, dismissed-deprioritised. Everything except `unknown`
     must cite where the outcome is written down. A recorded state and its citation
     cannot be overwritten by a later close — record a correction as a new round.
     Closing with no dispositions leaves every finding reading `unknown`, which means
     "nobody wrote down what happened". A HELD finding gets no disposition here: it waits for the operator.
  8. UNRESOLVED_FINDINGS = the OPEN findings of the NEW round still without a terminal disposition

  9. STUCK CHECK — runs before the next iteration and ignores the budget:
     IF any finding identity is in UNRESOLVED_FINDINGS for the SECOND iteration
        OR the new review output is identical to PREVIOUS_REVIEW_OUTPUT
     THEN log "stuck: <what repeated>" and BREAK, even with iterations left.
     Identity is the finding's dedupe_key when it has one, otherwise
     reviewer + file + symbol + problem — never the display id, which is
     per-report and would fire on every second iteration whatever happened.

     Detection is also available from the durable record rather than this
     session's memory, which is the version that survives a restart:
       keryx review loop --flow <flow-id>
     It escalates with a non-zero exit on a recurring finding or two identical
     consecutive rounds, regardless of the remaining budget.
 10. PREVIOUS_REVIEW_OUTPUT = the new ingested report

  keryx job step <job-name> fix --status completed

AFTER THE LAST ROUND ONLY — answer every inbound PR comment, once:
  keryx review comments reply --repo <owner/repo> --pr <n> --outcomes <file> \
                             --review <review-id> --sha <head-sha> --final [--flow-link <url>]

IF still NEEDS_FIX after max iterations, or the stuck check broke the loop:
  Log "Unresolved after <N> iterations" with finding list, and say WHICH of the
  two ended it — a budget exhausted and a loop detected call for different next
  steps. Give every surviving finding a disposition (dismissed-wont-fix or
  dismissed-deprioritised, with evidence) rather than leaving it `unknown`
  → continue to VERIFY (2.8)

IF HELD is non-empty when the loop ends: ask the operator (Classify); unattended, stop and report the HELD list
```

`comments reply` **refuses without `--final`**: replying per round turns one review
thread into six, and a reply written mid-loop states an intention rather than an
outcome. Each reply is cut in code to 2 sentences and 600 characters, threaded where
GitHub gives a thread, capped at 30 with one summary comment for the remainder.
`--dry-run` rehearses the whole pass without posting.

**Fix prompt escalation pattern:**
- Iteration 1: "Fix these findings: [list]"
- Iteration 2: "These findings were NOT fixed in iteration 1: [subset]. Fix them now."
- Iteration 3: "FINAL attempt. These findings remain after 2 fix passes: [subset]. This is the last fix iteration." 

### 2.8 Step: VERIFY (code-verifier)

Dispatch `code-verifier` as a sub-agent. This is the quality gate; there is no separate
`CHECKS` step, and nothing in this document jumps to one.

```
Task({
  description: "Quality gate: <job-name>",
  subagent_type: "general-purpose",
  prompt: |
    You are code-verifier. Load skill: skills/gdskills/orchestration/code-verifier/SKILL.md

    codebase_path: <worktree_path>
    base_branch:   <base_branch>
    scope:         changed
    
    Run all 4 phases and return VERIFICATION_RESULT.
})
```

**Handle result:**
```
IF VERIFICATION_RESULT.gate == "PASS" or "PASS_WITH_WARNINGS":
  → Proceed to review
  → Log findings as informational in the job report

IF VERIFICATION_RESULT.gate == "FAIL":
  → Extract blocker/major findings
  → Check whether the fix step has already run:
      keryx job status <job-name> --json     # retries["fix"] is the recorded count
    - If it has not → run the fix step (2.7) with these findings
    - If `retries["fix"]` has reached 3 → escalate to the user and go to report.
      Three is the bound, and it is the same three everywhere in this skill.
```

**Document result:** write the verification report, then record it:

```bash
keryx job document <job-name> --type verification-report --file <path/to/verification-report.md>
keryx job step <job-name> verify --status completed --reason "gate: <PASS|PASS_WITH_WARNINGS|FAIL>"
```

### 2.8.1 Step: VERIFY-POST-FIX (code-verifier, conditional)

After fix iterations, dispatch `code-verifier` again with identical parameters.

```
IF fix ran:
  keryx job step <job-name> verify-post-fix --status in-progress
  Dispatch code-verifier (same params as step 2.8)
  IF gate still FAIL:
    Log "Verification failed after fix" → go to report with a warning
  IF gate PASS:
    Proceed to report
  keryx job document <job-name> --type verification-report --file <path/to/verification-post-fix.md>
  keryx job step <job-name> verify-post-fix --status completed --reason "gate: <status>"

IF fix did not run:
  keryx job step <job-name> verify-post-fix --status skipped --reason "no fix round was needed"
```

### 2.8.2 Step: PERF-CHECK (optional)

Auto-trigger `perf-check` when frontend/bundle files were modified:

```
IF any modified file matches: *.tsx, *.jsx, *.css, *.scss, webpack.*, vite.*, next.config.*
  AND project has build output (dist/, build/, .next/)
  THEN:
    Dispatch perf-check --bundle
    Add findings to report (informational, not blocking)
```

Skip if no frontend files changed or no build output exists. Results are advisory — they don't block the PR. Either way the step is closed on the record:

```bash
keryx job step <job-name> perf-check --status completed|skipped --reason "<result or why it did not run>"
```

### 2.8.3 Step: SKILL LEARNING (conditional)

Close the self-learning loop (see `rules/process/skill-lifecycle.mdc`). Collect the
learning signals produced upstream:
- `skill_drift` fields from each task-implementer result (`stale:`/`missing:`).
- the `## Skill Learning` block from `review-orchestrator`.

```
IF no skill_drift and Skill Learning == none:
  → skip this step (log "no skill drift")

ELSE for each flagged project-skill:
  1. Dispatch a subagent to build the learning proposal:
     - Model: COMPUTED, not chosen — run
         keryx review tier --findings 1 --diff-lines 0 --json
       and paste the `model` block into the dispatch. The command names no model:
       it ranks what the provider reports at runtime, and when it cannot rank
       anything it prints `inherit: true`, which means the dispatch runs on the
       session model. See rules/process/model-selection.mdc for what the tiers mean.
     - Command: keryx skills learn --from-review <review-report-path> \
                  --skill <module>/<skill>
       (or --from-test / --from-failure when the signal came from verification)
     - The subagent returns the proposal path. It does NOT apply.
  2. The orchestrator (flagship) reads the proposal and either:
     - keryx skills learn apply <proposal.json>   (accept), or
     - discards it and notes why in the report.
```

Never apply a proposal unread, and never run `learn` in a hook. Record applied
skill updates in the Job Report under "Skill Updates".

### 2.9 Step: REPORT

Aggregate all information into a human-readable summary.

**Report structure:**
```markdown
# Job Report: <Title>

## Summary
- **Intent:** <implement / analyze / review>
- **Source:** <issue URL or description>
- **Branch:** `<branch_name>`
- **Tasks:** <completed>/<total> completed
- **Review Rounds:** <N> (managed records: <review-id list>)
- **Final Status:** <READY FOR PR | HAS WARNINGS | HAS ISSUES | ANALYSIS ONLY>

## Analysis
<analysis summary>

## Tasks
### task-1: <Name>
- **Status:** success
- **Files:** <list>
- **Commits:** <hashes>

## Review Results
Round <n> — `.metaproject/reviews/<review-id>/`
| Reviewer | blocker | major | minor | info |
|---|---|---|---|---|
| review-logic | <N> | <N> | <N> | <N> |
| … | | | | |

Verification: <V> claims recorded, <R> findings refuted, <U> unverified.
Reviewers excluded by `keryx review stack`: <name — reason>.
Inbound PR comments: <C> collected, <A> answered in the final reply pass.

## Unresolved Issues
- [ ] <file>:<line> — <message> (from <reviewer>, disposition `<state>`, evidence `<ref>`)

## Final Checks
- Lint: PASS
- Type Check: PASS
- Tests: 42 passed, 0 failed

## Skill Updates
- `<module>/<skill>` v1.2.0 → v1.3.0 (from review F-012; applied) | none

## Changes Summary
### Files Modified (<N>)
- `src/...`

### Files Created (<N>)
- `src/...`

### Commits (<N>)
- `abc1234` feat(pipelines): add validation
```

### 2.10 Step: PR (conditional)

Only runs if `create_pr` is true and intent is `implement`.

**Dispatch `pr-issue-documenter` to generate the PR description:**

Pass the following context to `pr-issue-documenter`:
```
ACTION: generate-pr-description
JOB_NAME: <job-name>
BRANCH: <feature_branch>
BASE: <base_branch>
ISSUE_NUMBER: <issue_number if available>
CONTEXT_PATH: <JOBS_ROOT>/<job-name>/ai/context.md
```

`pr-issue-documenter` will analyze the branch diff and produce a structured PR description (Summary + Changes by area + Key Files table). Use its output as the `body` for the PR.

**Enrich PR with changelog entry:**

Dispatch `changelog` skill to generate a changelog snippet for this branch:
```
changelog <base_branch>..HEAD --format compact
```
Append the changelog snippet to the PR body under a `## Changelog` section.

**Present to user:**
```
Implementation complete. Draft PR proposal:

Title: <type>(#<issue>): <description>
Base: <base> ← <head>

<pr-issue-documenter output>

## Changelog
<changelog snippet>

Create this draft PR? (yes/no/edit)
```

If user says "edit" → show the full body, let them modify before creating.

**If confirmed:**
```bash
gh pr create --title "<title>" --body "$(cat <<'EOF'
<body>
EOF
)" --base <base_branch> --head <feature_branch> --draft
```

Then record the step, with the PR on the record:

```bash
keryx job step <job-name> pr --status completed --reason "<PR URL>"
```

If the job had review findings but no PR until now, ask the 2.6.2 publication
question here — this is the point at which it can be acted on.

---

## Plan Extension (Dynamic Planning)

When the orchestrator starts with an `analyze` intent and the user then says "yes, implement":

1. **Keep the existing package** — its completed steps (analyze, context, report) stay
   completed and stay on the record.
2. **Create the implementation package** and run it as an `implement` job:

   ```bash
   keryx job init --name <analysis-job-name>-impl --intent implement --project <project_dir>
   ```

   `keryx job` does not rewrite a package's plan after `init`, and this skill does not
   ask it to: a plan that could be rewritten in place is a plan whose recorded history
   cannot be trusted. The two packages are linked by naming and by a journal line:

   ```bash
   keryx job step <analysis-job-name> proposal --status completed \
     --reason "user accepted; implementation continues in job <analysis-job-name>-impl"
   ```
3. **Complete the analysis job** (`keryx job complete <analysis-job-name>`) once its
   steps are closed, so it stops being offered for resumption in 0.0.
4. **Continue execution** from Phase 1.3 of the new package.

This is the core of dynamic planning — the work grows based on user decisions, and each
stage keeps its own auditable package rather than one package quietly changing shape.

---

## State Management

There are two kinds of state, and confusing them is how a job loses its record.

**Persisted — written by `keryx job`, survives the session.** This is exactly what
`state.schema.json` declares and exactly what the six commands write. The root carries
`additionalProperties: false`, so a field that is not on this list cannot be stored:

```
state.json:
  phase:      CONTEXT | PLAN | EXECUTION | COMPLETION      (job init, job step, job complete)
  intent:     implement | analyze | review | custom        (job init)
  job_name:   <slug matching ^[a-z0-9-]+$>                 (job init)
  create_pr:  <bool>
  context:
    project_dir:  <path>                                   (job init --project)
    base_branch:  <string>
    issue:        { number, title, url, type }
  plan:
    steps: [{ id, type, agent, depends, conditional,
              status: pending|in_progress|completed|skipped|failed }]   (job step)
    current_step: <first step that is not terminal>        (maintained by job step)
  documentation:
    job_path:          .metaproject/jobs/<job-name>
    documents_created: [<file name per recorded document>] (job document)
  metrics:
    steps: [{ step_id, status, started_at, completed_at, duration_ms, retries }]  (job step)
  jobs_root:  .metaproject/jobs
  updated_at: <ISO 8601, stamped on every write>
```

`journal.md` sits beside it: append-only, one timestamped line per event, with the
`--reason` text where one was given. Between the two, "what happened to this job" is
answerable without this session.

**In-session — held by the orchestrator for this run, and NOT persisted.** Say it in
the dispatch prompt, or it does not reach the sub-agent:

```
branch:      { name, worktree_path, merge_base, package_manager, run_command }
analysis:    { total_tasks, tasks, dependency_order }
context_doc: the path to the job's ai/context.md
review:      the current round's findings — the durable copy is the managed review
             package, not this
```

Five fields this skill used to claim it recorded — `sanity_check`,
`convention_reviewers`, `publication_plan.mode`, `pending_pr_review_report_comment`,
`pending_review_ai_artifact` — are **not** persisted and are not in the schema. Nor is
a `paused` or `timeout` status. Nothing writes them, so nothing claims them: what would
have gone into them goes into a `--reason` on the journal, or into the 2.9 report.

---

## state.json Specification

**Location:** `.metaproject/jobs/<job-name>/state.json`

**Schema:** `skills/gdskills/orchestration/job-orchestrator/state.schema.json`, registered
as the contract `job-orchestrator-state`.

**Who writes it:** `keryx job`, and nothing else. Every write is validated against the
registered contract first and a non-conforming state is **refused**, not written:

```
Refusing to write .metaproject/jobs/<name>/state.json — it does not validate against
job-orchestrator-state:
  - /plan/steps/0/status: must be one of pending, in_progress, completed, skipped, failed
```

**Do not hand-write it.** No `cat > state.json`, no `jq` edit, no sub-agent writing it
directly. A hand-written state bypasses the validation and the journal, which is how a
package ends up describing a job that did not happen.

Validate any state file against the contract directly if you need to:

```bash
keryx skills contracts validate .metaproject/jobs/<job-name>/state.json --schema job-orchestrator-state
```

**When it is written:**

| Command | What it changes |
|---|---|
| `keryx job init` | creates the package, the plan, `phase: PLAN` |
| `keryx job step` | a step's status, `plan.current_step`, `metrics.steps[]` (including `retries`), `phase: EXECUTION` |
| `keryx job document` | `documentation.documents_created`, and copies the file in |
| `keryx job complete` | `phase: COMPLETION`, clears `plan.current_step` — refused unless every step is terminal |

**Job resumption (Phase 0.0):** `keryx job list --json` finds packages whose `phase` is
not `COMPLETION`; `keryx job status <name> --json` names `next_step` — the first step
that is neither `completed` nor `skipped`. Both answers are computed from the file, so
a resumed session does not depend on remembering where it was.

---

## Automation Settings

| Setting | Default | Options | Description |
|---------|---------|---------|-------------|
| `skip_confirmation` | `true` | `true` only | Sub-agents run without per-dispatch confirmation. `{"const": true}` in the input contract. Does **not** cover the 0.4 operator gate — that one is `plan_approval`. |
| `base_branch` | auto-detect | any | Base branch (auto-detect from repo default, or ask user). No default in the contract. |
| `max_review_iterations` | `3` | 1-3 | Max review → fix iterations. Three everywhere: this table, 2.7, and the input contract's `maximum` and `default`. |
| `create_pr` | `true` | true/false | Whether to propose PR at the end |
| `auto_create_pr` | `false` | true/false | Auto-create PR without asking |
| `review_flags` | auto-detect | `review-orchestrator` flags | Reviewer selection passed to `review-orchestrator` (e.g. `--backend --security`). Unset means auto-detect from the diff. |
| `convention_reviewers` | `"ask"` | `"ask"` / `"all"` / `"none"` / skill names | Optional convention reviewers to include in review |
| `verification_mode` | `annotate` | `off`/`annotate`/`filter` | Passed to `review-orchestrator` and to `review ingest --verification-mode` |
| `run_final_checks` | `true` | true/false | Run lint/type-check/test |
| `run_interview` | `true` | true/false | Run interview skill in Phase 0 |
| `dry_run` | `false` | true/false | Plan-only mode: full Phase 0+1, no agent dispatch or git ops |
| `plan_approval` | `true` | true/false | Show agent plan and ask approve/adjust before execution (1.3) |
| `run_test_gen` | `true` | true/false | Auto-run test-gen if implementer skips tests |
| `run_security_audit` | `true` | true/false | Auto-run security-audit if auth/API/DB files touched |
| `run_perf_check` | `true` | true/false | Auto-run perf-check if frontend/bundle files changed |
| `run_changelog` | `true` | true/false | Auto-generate changelog entry and include in PR description |
| `publish_pr_review_report` | `ask` | `ask`/`comment`/`comment-and-ai-artifact`/`none` | Whether to publish a concise PR review comment and optional detailed AI markdown artifact |
| `run_deploy` | `ask` | `ask`/`true`/`false` | Post-PR deploy: ask user (ask), always deploy (true), never (false) |

`review_mode` is gone. It defaulted to `"code-review"` — a skill that is not bundled
and not catalogued — and its `"individual"` alternative named the legacy hand-dispatch
path 2.6 replaced. Reviewer selection is `review_flags`, and the reviewers are
`review-orchestrator`'s.

## Dry-Run Mode

When `dry_run: true` is set (or `--dry-run` is passed):

1. **Phase 0** runs fully — context collection, interviewer (if applicable), summary + confirm
2. **Phase 1** runs fully — plan is built and displayed with step tree
3. **Phase 2 is skipped entirely** — no sub-agents dispatched, no git operations
4. **Output:** Full plan tree with agent names, input data shapes, dependencies:

The full plan tree (agent names, input shapes, dependencies, no changes made):
`SKILL.detail.md`, "Dry-run plan output example".

5. Ask user: "Execute this plan? (yes / adjust / abort)"

## Budget Guards

**There are no timeouts, because this execution model has no clock.** This skill runs
as a model inside a turn-based session: it cannot observe wall-clock time passing, it
cannot kill a sub-agent mid-flight, and it has no persisted start time to measure
against. A `step_timeout_ms` that "kills the agent if exceeded" was a guard nothing
could ever enforce, and a job could not end with a `timeout` status because no such
status exists in `state.schema.json`.

What actually bounds this orchestrator:

| Guard | Bound | Where it is enforced |
|-------|-------|----------------------|
| review → fix rounds | 3 | 2.7, and `max_review_iterations` (`maximum: 3`) in the input contract |
| repetition, whatever the count says | first repeat | the STUCK CHECK in 2.7, and `keryx review loop` against the durable record |
| retries per step | recorded, not guessed | `metrics.steps[].retries`, incremented by `keryx job step --status in-progress` and read back with `keryx job status --json` |
| reviewer fan-out | ≤10 per wave | `keryx review budget --outstanding <n>` before every dispatch (2.6.1) |
| spend | 3 USD by default | `keryx review budget --spent <usd>` — a non-zero exit means stop and ask |

Each of these is a number some command reads or writes. A guard no command can
observe is not a guard; this section lists only observable ones.

**Context passing rules (minimal context principle):**
- `issue-analyzer`: receives only issue data + codebase paths (NOT previous job state)
- `context-collector`: receives focus areas + analysis summary (NOT full analysis JSON)
- `task-implementer`: receives only its specific task object + context.md path (NOT other tasks' results)
- Reviewers: receive only the diff range + file list (NOT implementation details)

---

## Error Handling

Each step failure is classified into one of three classes with different recovery paths:

| Class | Meaning | Action |
|-------|---------|--------|
| `terminal` | Unrecoverable — cannot continue | ABORT immediately, surface actionable message |
| `retryable` | Transient failure — malformed output, an unusable reply, a command that failed on something transient | Auto-retry up to 2× with **identical prompt**, re-opening the step each time so `retries` counts it. After 2 failures → escalate to `recoverable` |
| `recoverable` | Partial success or skippable failure | Ask user with specific "continue from here / skip step / abort" options |

### Error Table

| Error | Class | Action |
|-------|-------|--------|
| Issue not found (404) | `terminal` | ABORT — issue-analyzer reports 404 |
| Analysis returns 0 tasks | `recoverable` | Try smart fallback: (1) re-read issue with broader scope, (2) ask user to clarify, (3) if still 0 → ABORT |
| Branch/worktree creation fails | `terminal` | ABORT — report git error. NEVER fall back to `git checkout -b` |
| Interviewer `ready_to_proceed: false` | `terminal` | STOP — tell user which blockers remain |
| Sub-agent returns malformed JSON | `retryable` | Retry with: "Output was malformed. Fix: [errors]. Try again." (max 2×) |
| Sub-agent returns nothing usable | `retryable` | Re-open the step (`job step --status in-progress`, which counts the retry) and re-dispatch the identical prompt (max 2×) |
| Task implementation fails | `recoverable` | Ask: "Step failed. Continue remaining tasks / skip this task / abort?" |
| `keryx job` refuses a write | `terminal` | The message names the field that failed validation. Fix the input; do NOT hand-write `state.json` to route around it. |
| `keryx job complete` refuses | `recoverable` | It names the open and failed steps. Close each with `job step --status completed\|skipped --reason "<why>"`. |
| `keryx review ingest` refuses a scope-B finding | `terminal` for that round | Recompute `keryx review blast-radius --json` and re-ingest with `--blast-radius`. The round is not recordable until the set is supplied. |
| All reviewers fail | `recoverable` | Record the round as failed with a reason, add a warning to the report, continue to VERIFY (2.8) |
| Fix loop exceeds max_review_iterations | `recoverable` | Disposition every surviving finding, log which ended the loop, continue to VERIFY (2.8) |
| Final checks fail | `recoverable` | Include in report, still propose PR (user decides) |
| A GitHub CI check on the PR fails | `recoverable` | When `review.jev.ci_triage` is on, run `keryx review ci-triage --run <id> --json` before reporting it as a defect: `flaky`/`deterministic` → rerun once and note it in the report, a second failure counts as `real-regression`; `real-regression` → treat as a real failure; `infra` → report it, don't touch code. Verdict is advisory only. |
| gh CLI not available | `recoverable` | Print PR data, user creates manually. `keryx review comments` needs it too — say so rather than reporting `0 outstanding`. |

### Retry Protocol (for `retryable` errors)

```
attempt 1: keryx job step <job-name> <step-id> --status in-progress
           run step normally
→ failure: classify error
→ if retryable: keryx job step <job-name> <step-id> --status in-progress   # retries += 1
               retry with the EXACT same prompt + "Fix these errors: [list]"
→ if fails again: escalate to recoverable → ask user
→ if success: keryx job step <job-name> <step-id> --status completed
```

**Critical:** on retry, re-send the **same prompt** — hold it for the duration of the
step and re-send it verbatim. Never re-derive it; re-derivation causes drift.

The prompt itself is **not** persisted: `keryx job` writes no `step.prompt` and no prompt size, so do not instruct a resuming session to read one. What *is* persisted is that the attempt happened — `metrics.steps[].retries`, incremented every time the step re-enters `in_progress`, and the `--reason` line in `journal.md`. A resumed session therefore knows how many attempts a step has had, which is the fact the retry budget needs, and reconstructs the prompt from the plan and the analysis exactly as the first attempt did.

---

## Progress Notifications

The orchestrator must keep the user informed during long-running execution. This is especially important for non-interactive channels (Telegram, Slack, CI).

**At each phase transition:**
```
🔄 Phase 0 → Phase 1: Building execution plan...
🔄 Phase 1 → Phase 2: Executing 7 steps...
✅ Phase 2 → Phase 3: Execution complete, generating report...
```

**At each step transition (Phase 2):**
```
📋 Job: issue-4141--pipeline-validation
├─ ✅ Analyze issue — 3 tasks found
├─ ✅ Collect context — context.md ready
├─ ✅ Prepare branch — feature/pipeline-validation
├─ 🔄 Implement (2/3 tasks done)
│  ├─ ✅ task-1: Add validation schema
│  ├─ ✅ task-2: Implement validator
│  └─ 🔄 task-3: Add integration tests...
├─ ⏳ Verify
├─ ⏳ Review
├─ ⏳ Fix (if needed)
└─ ⏳ PR
```

**Notify at every step boundary** — before dispatching and after recording the result.
Those are the moments this skill actually regains control, so they are the only moments
it can say anything; a "notify every 30 seconds" rule would need a timer nothing here
has. `keryx job status <job-name>` renders the same tree from the package, which is
what to show a user who asks mid-run.

**If notification tools are unavailable** (no MCP, no Telegram): fall back to inline text output between steps.

---

## Configurable Jobs Root

`JOBS_ROOT` in this document is shorthand for **`.metaproject/jobs`, relative to the
project directory** — and that is the only value it takes. `keryx job` resolves it from
the working directory and records it in `state.json → jobs_root`; there is no
environment variable and no override, so do not tell a sub-agent to look one up.

```bash
JOBS_ROOT=".metaproject/jobs"
```

The project directory is the one collected in Phase 0.2 and passed as
`keryx job init --project <path>`. Run `keryx job` commands from that directory, and
expand `<JOBS_ROOT>` to the literal path when writing a sub-agent prompt — a subagent
receives paths, it does not resolve them.

---

## Post-Mortem (for failed/aborted jobs)

When a job ends with a step recorded `failed`, or with unresolved blocker findings:

1. **Auto-generate post-mortem** document. The timeline is not recalled — it is read
   off `journal.md`, which `keryx job` timestamped as the job ran, and the retry counts
   come from `keryx job status <job-name> --json`:

Use the template in `SKILL.detail.md`, "Post-mortem document template".

2. Save to `.metaproject/jobs/<job-name>/post-mortem.md`
3. Include in final user message: "Post-mortem saved to `.metaproject/jobs/<job-name>/post-mortem.md`"

There is no `aborted` or `timeout` job status to key this on and nothing writes one.
The trigger is what the package says: a `failed` step, or findings still without a
terminal disposition.

---

## Metrics Collection

`keryx job step` writes a metrics row per step. Nothing here is collected by hand.

**Written per step, into `state.json → metrics.steps[]`:**
```json
{
  "step_id": "implement",
  "status": "completed",
  "started_at": "2026-08-30T10:30:00.000Z",
  "completed_at": "2026-08-30T10:35:22.000Z",
  "duration_ms": 322000,
  "retries": 0
}
```

- `started_at` is stamped every time the step enters `in_progress`.
- `retries` counts attempts **beyond the first**: the first `--status in-progress`
  leaves it at 0 and every re-entry adds one. It is on disk, so a resumed session
  reads the real count instead of restarting at zero.
- `duration_ms` is `completed_at - started_at` for the last attempt.
- `total_tokens` is declared in the schema and **nothing writes it**. Do not report a
  token figure as if it came from the package; if you have one, say where it came from.

**Read it back:**
```bash
keryx job status <job-name> --json     # `retries` per step, plus phase and next_step
```

**Aggregated in the report:** a per-step Duration/Retries table with a total row
(`SKILL.detail.md`, "Metrics table in the report").

This data identifies which steps are bottlenecks and which ones needed a second attempt.

---

## Dry-run plan output example

```
Dry-run plan for: issue-4141--pipeline-validation
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Step 1: analyze          [issue-analyzer]           → input: issue #4141
Step 2: context          [context-collector]        → input: analysis result, project_dir
Step 3: prepare          [orchestrator]             → creates: feature/pipeline-validation worktree
Step 4: tests-creator    [tests-creator × 3]        → RED stubs, one per task
Step 5: implement        [task-implementer × 3]     → wave-parallel, 3 tasks
Step 6: sanity-check     [orchestrator]             → verifies commits exist
Step 7: verify           [code-verifier]            → lint + type-check + test + imports
Step 8: review           [review-orchestrator]      → managed round, ingested
Step 9: security         [security-audit]           → conditional: auth/API/DB/env files
Step 10: fix             [task-implementer]         → conditional: if NEEDS_FIX
Step 11: verify-post-fix [code-verifier]            → conditional: after fix
Step 12: perf-check      [perf-check]               → conditional: frontend/bundle files
Step 13: report          [orchestrator]             → aggregates all results
Step 14: pr              [orchestrator + gh CLI]    → conditional: if create_pr
Step 15: deploy          [deploy]                   → conditional: if user asks
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Estimated sub-agent calls: 11-14 (varies with tasks and review findings)
No changes will be made. Use without --dry-run to execute.
```

## Post-mortem document template

```markdown
# Post-Mortem: <job-name>

## Timeline
(from .metaproject/jobs/<job-name>/journal.md — every line as recorded)
- <ISO timestamp> - created
- <ISO timestamp> - step: implement in-progress (retries 0)
- <ISO timestamp> - step: implement in-progress (retries 1)
- <ISO timestamp> - step: implement failed (retries 1) — <reason>

## What Went Wrong
- <Step name> failed with: <error class> — <error message>
- Recorded retries: <metrics.steps[].retries>
- Root cause hypothesis: <analysis>

## What Worked
- <N> tasks completed successfully
- Context collection was accurate

## Recommendations for Retry
- Fix <specific issue> before re-running
- Consider splitting task-3 into smaller subtasks
```

## Metrics table in the report

**Aggregated in the report:**
```markdown
## Metrics
| Step | Duration | Retries |
|------|----------|---------|
| Analyze | 45s | 0 |
| Context | 30s | 0 |
| Implement | 5m 22s | 1 |
| Review | 1m 10s | 0 |
| **Total** | **7m 47s** | **1** |
```
