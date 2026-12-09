---
name: job-orchestrator
description: "Use when a GitHub issue or complex intent needs to be analyzed, planned, and implemented end-to-end with sub-agents — this skill orchestrates the whole task from issue to PR. NOT for: the same pipeline under Task Manager flow state (use flow-orchestrator)."
triggers:
  - "implement issue"
  - "full workflow"
  - "orchestrate task"
  - "Issue to PR"
  - "Run pipeline"
  - "Analyze and implement"
  - "Full implementation"
  - "Auto-implement"
  - "Auto-implement issue"
  - "Orchestrate issue"
  - "Run issue pipeline"
  - "Full issue implementation"
metadata:
  author: "MrCipherSmith"
  version: "3.2.0"
  category: "orchestration"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

# Job Orchestrator

## Preflight

Run in the main session: this skill dispatches sub-agents. Without a subagent-spawn tool (`Agent`, `spawn_subagent` or the host's equivalent), or with the depth budget spent (Claude Code nests at most 3 deep), the whole output is this line, with no tool calls and no work of your own: `STATUS: BLOCKED nested_dispatch_unavailable — run this skill in the main session`

## Purpose

Dynamic orchestrator that builds execution plans based on user intent. Unlike a fixed pipeline, the orchestrator adapts its workflow to what the user actually needs — from "just analyze this issue" to "implement, review, and create a PR". It dispatches sub-agents (`issue-analyzer`, `context-collector`, `tests-creator`, `task-implementer`, `code-verifier`, `review-orchestrator`) and persists every step, document and retry through `keryx job`, which writes `.metaproject/jobs/<job-name>/`. Plan bridge: publish these steps with `plan_set` under the ids `keryx job status` reports, mirror each `keryx job step` with `plan_update`, and mark them `proposed` while the approval above is open — see the `session-plan-bridge` rule.

**The package is the state.** `keryx job` is the only writer of `state.json`; it validates every write against the registered contract `job-orchestrator-state` and refuses one that does not conform. Never hand-write `state.json`, and never hold a step's outcome only in this session — a step recorded nowhere is a step that did not happen as far as the next session is concerned.

**Execution metrics (opt-in):** when a USER runs this orchestrator directly (not as a dispatched subagent), at the start ask "Collect execution statistics for this run? (yes/no)" per `.metaproject/rules/process/execution-metrics.md`. If yes, append the `## Execution Metrics` section at the end and save it under the job dir (`jobs/<job>/metrics/`). Never ask or emit it when dispatched as a subagent.

**Key design principle** (from Anthropic's "Building Effective Agents"):
> "The key difference from parallelization is its flexibility — subtasks aren't pre-defined, but determined by the orchestrator based on the specific input."

**Input:** User request (issue URL, analysis request, implementation request, etc.)
**Output:** Executed plan + persistent job documentation in `.metaproject/jobs/<job-name>/` + optional PR

## When to Use

- Implementing a complete GitHub issue from start to finish
- Analyzing an issue and proposing a solution before implementing
- Running any multi-step orchestrated workflow
- Running a comprehensive code review with persistent documentation
- When the AGENTS.md routing rule (Step 1.5) determines the user wants orchestrated execution and the user confirms
- User says "implement issue #N", "analyze issue #N", provides an issue URL, or asks for orchestrated work
- User says "full review", "полное ревью", or any request that implies orchestration

## Architecture: 4 Dynamic Phases

```
Phase 0: CONTEXT COLLECTION  →  Gather info, determine intent
Phase 1: PLAN BUILDING       →  Build dynamic plan, init job docs
Phase 2: EXECUTION           →  Execute plan steps, document each result
Phase 3: COMPLETION          →  Final report, optional PR, tell user where docs are
```

---

## Phase 0: CONTEXT COLLECTION

### 0.0 State Resumption Check

Before asking any questions, list existing job packages:

```bash
keryx job list --json
```

Every entry carries `phase`, `stepsDone`/`stepsTotal` and `nextStep`. A job whose
`phase` is not `COMPLETION` is unfinished.

1. If an unfinished job exists, ASK the user:
   "Found unfinished job '<job-name>' (<stepsDone>/<stepsTotal> steps, next: <nextStep>).
   Resume it or start a new orchestrated job?"
2. If resume → read the package and jump directly to the step it names:

   ```bash
   keryx job status <job-name> --json
   ```

   `next_step` is the first step that is neither `completed` nor `skipped` — computed
   from the file, not recalled. `retries` gives the recorded attempt count per step, so
   a resumed session continues from the real number instead of restarting at zero, and
   `documents` lists what has already been produced.
3. If new → proceed to 0.1.

There is no `paused` status and nothing writes one. A job is unfinished exactly when a
step is still open, and `keryx job status` is what reports that.

### 0.1 Determine User Intent

Parse the user's request to identify the intent:

| User Says | Intent | Plan Type |
|-----------|--------|-----------|
| "Implement issue #N" / "Issue to PR" | `implement` | Full: analyze → branch → implement → verify → review → fix → PR |
| "Analyze issue #N" / "Study issue" | `analyze` | Analysis only: analyze → report. Then ask if user wants to implement. |
| "Review my code" / "Review branch" | `review` | Review only: review → report |
| "Analyze and implement" | `implement` | Same as implement |
| Custom request | `custom` | Run `interviewer` skill first, then build plan from output |

**Ambiguity detection:** If the request uses vague words ("improve", "fix", "refactor") with no issue number or specific file — trigger the **Interactive Approach Selection** below.

### 0.1.1 Interactive Approach Selection (for ambiguous requests)

When intent cannot be determined confidently, present options to the user:

```
I see several ways to approach this. Which fits best?

  A) 🔍 Analysis only — decompose into tasks, show plan, stop
  B) 🛠 Full implementation — analyze → implement → review → PR
  C) 📋 Analysis + brainstorm — explore approaches before committing
  D) 🔧 Review only — review current branch changes
  E) 📝 Custom — describe what you need, I'll build the plan

> pick a letter or describe your own approach
```

**Mapping:**
- A → `analyze` intent
- B → `implement` intent
- C → `analyze` intent + trigger `brainstorm` after analysis
- D → `review` intent
- E → `custom` intent → proceed to 0.1.5 (interviewer gate)

**Skip this step** when intent is clear (explicit issue number, "implement issue #N", "review my code").

### 0.1.5 Interviewer Gate (for `custom` and ambiguous requests)

For `custom` intent OR any ambiguous request, invoke the `interviewer` skill **before** collecting standard context. This replaces the generic "What do you need?" question with a structured critical interview.

**Invoke:**
```
Load skill: skills/gdskills/planning/interviewer/SKILL.md

INPUT:
  topic: <user's original request>
  goal: "job-orchestrator — build execution plan"
  context:
    codebase_summary: <git log --oneline -10 if available>
    existing_analysis: <any issue content already known>
```

**Map output:**
- `derived_context` → `INTENT_STATE.task_description`
- answers with `confidence: "certain"` → `INTENT_STATE.constraints`
- `blockers` → surface to user (if non-empty, do NOT proceed)

**Gate rule:**
- `ready_to_proceed: false` → STOP. Tell user what blockers remain.
- `ready_to_proceed: true` → continue to 0.2 with enriched context.

**Skip** for `implement`/`analyze` with an issue number — requirements are in the issue.

### 0.2 Collect Required Context

The orchestrator MUST collect all required context before proceeding:

**Always ask (mandatory):**

1. **What to do** — for `implement`/`analyze`: from issue. For `custom`: from interviewer output (0.1.5).

2. **Project directory** — NEVER assume. Always ask explicitly:
   ```
   Which project directory should I use?
   ○ Type the full absolute path to your project
   (No default — always ask, never assume.)
   ```

3. **Base branch** — auto-detect from repo:
   ```bash
   # Detect default branch
   git -C <project_dir> symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@'
   # Fallback: check for main, master, develop
   ```
   Present detected branch and ask to confirm. No hardcoded default — and
   `input-contract.schema.json` declares none either, so the contract cannot
   reintroduce one behind the question.

**Intent-specific questions:**

| Intent | Additional Questions |
|--------|---------------------|
| `implement` | Create PR? (default: yes). Skip if user already stated. |
| `analyze` | None — always produced. After: ask if user wants to implement. |
| `review` | Which branch to review? (default: current branch) |
| `custom` | None — covered by interviewer in 0.1.5 |

4. **Job name** — auto-generate based on context, ask user to confirm:
   ```
   Job documentation folder:
   ○ issue-4141--pipeline-validation  (auto-generated, Recommended)
   ○ Type your own name
   ```
   
   **Naming patterns:**
   - Issue implementation: `issue-<N>--<slug>`
   - Issue analysis: `analysis--issue-<N>`
   - Code review: `review--<slug>`
   - Custom: `task--<slug>`

### 0.3 Interview for Implement Intent

For `implement` intent, run the `interview` skill in this session after collecting context to clarify implementation-specific ambiguities (complements 0.1.5 which handles `custom` intent). It asks the user, so it is never dispatched to a subagent: a dispatched interview has nobody to answer it, and the skill itself tells a dispatched subagent to skip it.

```
Load skills/gdskills/planning/interview/SKILL.md and run it with:
{
  "goal": <issue title>,
  "context": <collected context + issue body>,
  "domain": "implement",
  "caller": "job-orchestrator",
  "known_facts": [project_dir, base_branch, issue details],
  "max_questions": null
}
```

**When to run:** `implement` intent only (if `run_interview: true`, default).
**Skip for:** `analyze` (analysis reveals details), `review` (scoped by diff), `custom` (covered by 0.1.5).

**Output → Phase 1:** `INTERVIEW_RESULT` feeds into plan building — informs task decomposition and architecture.

**Brainstorm trigger:** If during interview the user answers "not sure" or the interview identifies an unresolved architectural question (high-impact decision with no clear answer), auto-trigger:
```
Dispatch brainstorm --quick with:
  topic: <the specific architectural question>
  context: <project stack + interview answers so far>
```
Present brainstorm result as enriched answer options, then continue interview.

**Skip if:** user says "just do it" / "skip questions", or `run_interview: false`.

### 0.3.1 Dependency Check

If the issue or interview reveals the task is primarily about updating dependencies:
```
IF issue title/body contains "update", "upgrade", "bump", "dependency", "CVE":
  Suggest: "This looks like a dependency update task. Use /dependency-update instead?"
  IF user confirms → delegate to dependency-update skill, skip orchestrator pipeline
```

### 0.4 Summarize and Confirm

Before proceeding, present a summary:

```
Ready to proceed:
  Intent:    implement
  Issue:     #4141 — Pipeline validation improvements
  Project:   /Users/.../<PROJECT>
  Base:      <detected base branch>
  Create PR: yes
  Job name:  issue-4141--pipeline-validation

Proceed? (yes / adjust)
```

This is the **operator** gate and it is not governed by `skip_confirmation`. That
setting is `{"const": true}` in `input-contract.schema.json` and means exactly one
thing: dispatched sub-agents run without asking the operator to approve each
dispatch. It has never covered this question, and the two are named apart here so
the contract and the prose stop reading as a contradiction. The gate that *can* be
turned off is `plan_approval` in 1.3.

`job_name` must match `^[a-z0-9-]+$` — the pattern `state.schema.json` declares and
`keryx job init` enforces before it builds a path from the value. `issue-4141--pipeline-validation`
conforms; anything with a slash, a space or an uppercase letter is refused.

---

## Phase 1: PLAN BUILDING

### 1.1 Build Execution Plan

Based on intent, construct an ordered list of steps:

**For `implement` intent:**
```
PLAN:
  1.  { id: "analyze",        type: "analyze",   agent: "issue-analyzer",    depends: [] }
  2.  { id: "context",        type: "context",   agent: "context-collector", depends: ["analyze"] }
  3.  { id: "prepare",        type: "prepare",   agent: "orchestrator",      depends: ["context"] }
  4.  { id: "tests-creator",  type: "tests",     agent: "tests-creator",     depends: ["prepare"] }
  5.  { id: "implement",      type: "implement", agent: "task-implementer",  depends: ["tests-creator"] }
  6.  { id: "sanity-check",    type: "check",    agent: "orchestrator",    depends: ["implement"] }
  7.  { id: "verify",          type: "verify",   agent: "code-verifier",   depends: ["sanity-check"] }
  8.  { id: "review",          type: "review",   agent: "review-orchestrator", depends: ["verify"] }
  9.  { id: "security",        type: "security", agent: "security-audit",  depends: ["implement"], conditional: true }
  10. { id: "fix",             type: "fix",      agent: "task-implementer", depends: ["review"], conditional: true }
  11. { id: "verify-post-fix", type: "verify",   agent: "code-verifier",   depends: ["fix"], conditional: true }
  12. { id: "perf-check",      type: "perf",     agent: "perf-check",      depends: ["verify"], conditional: true }
  13. { id: "report",          type: "report",   agent: "orchestrator",    depends: ["verify"] }
  14. { id: "pr",              type: "pr",       agent: "orchestrator",    depends: ["report"], conditional: true }
  15. { id: "deploy",          type: "deploy",   agent: "deploy",          depends: ["pr"], conditional: true }
```

This is the plan `keryx job init --intent implement` writes, step for step. The `agent`
field is the **label recorded in the plan**, not a dispatch target: the `review` step is
executed by `review-orchestrator` (`SKILL.detail.md` § 2.6), and `orchestrator` means this skill does the
step itself. Read the recorded plan back at any time with `keryx job status <job-name>`.

**Conditional step triggers** — one row per step, no step listed twice:

| Step | Runs when |
|------|-----------|
| `sanity-check` | always — verifies ≥1 commit was made |
| `tests-creator` | always — mandatory TDD step before every task-implementer wave |
| `verify` | always — `code-verifier` is the mandatory quality gate after implementation |
| `security` | diff touches `auth/`, `api/`, migrations, schema files, or `.env` |
| `fix` | review or verify produced a `blocker` or `major` finding |
| `verify-post-fix` | after `fix` ran — confirms the fix resolved the findings |
| `perf-check` | diff contains `*.tsx`, `*.jsx`, `*.css`, `dist/` or `build/` files |
| `pr` | `create_pr: true` |
| `deploy` | user answers "yes" to the post-PR staging deploy prompt |

Severities are the canonical four — `blocker`, `major`, `minor`, `info` — from
`review-finding.schema.json`. They are the only vocabulary this skill uses, so the
`fix` trigger and the counts in the report are read off the same field.

Note: `security` runs in parallel with `review` (both depend on `implement` results, no overlap).

**A conditional step is not exempt from the record.** Every step in the plan is
written into the package by `keryx job init`, and `keryx job complete` refuses while
any step is neither `completed` nor `skipped`. A condition that did not fire is
closed explicitly:

```bash
keryx job step <job-name> perf-check --status skipped --reason "no frontend files in diff"
```

**For `analyze` intent:**
```
PLAN:
  1. { id: "analyze",   type: "analyze",  agent: "issue-analyzer",    depends: [] }
  2. { id: "context",   type: "context",  agent: "context-collector", depends: ["analyze"] }
  3. { id: "report",    type: "report",   agent: "orchestrator",      depends: ["context"] }
  4. { id: "proposal",  type: "proposal", agent: "orchestrator",      depends: ["report"] }
```
Step 4 (`proposal`) asks the user: "Want me to implement this? If yes, I'll extend the plan."

**For `review` intent:**
```
PLAN:
  1. { id: "context",  type: "context", agent: "context-collector", depends: [] }
  2. { id: "review",   type: "review",  agent: "reviewers",         depends: ["context"] }
  3. { id: "report",   type: "report",  agent: "orchestrator",      depends: ["review"] }
```

**For `custom` intent:**
Build plan dynamically. Each step must have: id, type, agent, dependencies.

### 1.2 Create the Job Package

Create the package with the CLI. This is one command, run by the orchestrator — not
a sub-agent dispatch:

```bash
keryx job init --name <job-name> --intent implement|analyze|review|custom --project <project_dir>
```

It creates `.metaproject/jobs/<job-name>/` containing:

- `state.json` — validated against the registered contract `job-orchestrator-state`
  on **every** write. A state that does not conform is refused, not written.
- `journal.md` — append-only, one line per recorded event, written by `keryx job`.
- the plan for the chosen intent, every step `pending`, with `plan.current_step`
  already pointing at the first one.

`--intent` defaults to `implement`. `--project` defaults to the current directory;
pass the path collected in 0.2 explicitly rather than relying on the default.

**Refusals to expect, and what each means:**

| Message | Cause |
|---------|-------|
| `Job package already exists: .metaproject/jobs/<name>` | The package is there. Run `keryx job status <name>` and resume it (0.0) instead of re-initialising. |
| `Invalid --name "<name>"` | The name is not `^[a-z0-9-]+$`. |
| `Invalid --intent "<value>"` | Not one of `implement`, `analyze`, `review`, `custom`. |

Confirm the result before proceeding:

```bash
keryx job status <job-name>
```

It prints the phase, the step list with statuses, and `next:` — the step execution
starts from.

### 1.3 Display Plan + Agent Approval

Display the plan the package actually holds — do not retype it from memory:

```bash
keryx job status <job-name>
```

There is **one** plan. Every step listed in 1.1 is in it, including the conditional
ones; a conditional step is one whose trigger may not fire, not one that is absent
until somebody adds it. For the `implement` intent that is fifteen steps:

```
Execution plan — 15 steps (◦ = conditional):

  Step 1   analyze          issue-analyzer              → issue #<N>
  Step 2   context          context-collector           → project context + test framework
  Step 3   prepare          orchestrator                → feature branch worktree
  Step 4   tests-creator    tests-creator × <tasks>     → RED test stubs per task (MANDATORY)
  Step 5   implement        task-implementer × <tasks>  → <N> tasks make tests GREEN (wave-parallel)
  Step 6   sanity-check     orchestrator                → verify commits exist
  Step 7   verify           code-verifier               → lint + type-check + tests + imports (MANDATORY)
  Step 8   review           review-orchestrator         → managed review round
  Step 9 ◦ security         security-audit              → auth/API/DB/env files touched
  Step 10◦ fix              task-implementer            → blocker or major findings
  Step 11◦ verify-post-fix  code-verifier               → after fix
  Step 12◦ perf-check       perf-check                  → frontend/bundle files changed
  Step 13  report           orchestrator                → final summary
  Step 14◦ pr               orchestrator + gh CLI       → create_pr=true
  Step 15◦ deploy           deploy                      → user asked for a staging deploy

Proceed? (yes / adjust: "skip fix", "remove pr", etc.)
```

**If user adjusts:** record the decision in the package rather than holding it in
this session:

```bash
# "skip fix" — close it now, with the reason on the record
keryx job step <job-name> fix --status skipped --reason "operator asked to skip at plan approval"
# "remove pr"
keryx job step <job-name> pr --status skipped --reason "create_pr: false"
```

Then re-display with `keryx job status <job-name>` and ask again. A step the operator
removed is `skipped` with a reason, never silently dropped — that is the difference
between a plan somebody changed and a plan that quietly shrank.

**If `plan_approval: false`** (automation setting) → skip this display and proceed directly.

---

## Phase 2: EXECUTION

Execute each step in plan order, documenting results after each step.

### 2.1 General Execution Loop

Every step in the loop is bracketed by two `keryx job` calls. The package, not this
session, is what says a step ran.

```
FOR step in PLAN:
  IF step.conditional AND condition_not_met:
    keryx job step <job-name> <step-id> --status skipped --reason "<why the trigger did not fire>"
    CONTINUE

  2.1.1  Open the step:
           keryx job step <job-name> <step-id> --status in-progress
         Re-entering a step that was already opened increments `metrics.steps[].retries`
         — that counter is the attempt budget, and it survives a session restart.

  2.1.2  Execute step (read its section in `SKILL.detail.md` first — the table in 2.2–2.10)
         If the sub-agent returns a malformed result or fails to follow formatting rules, run an explicit retry:
         "The previous output was malformed. Fix these errors: [errors] and try again." (Max 2 retries before counting as critical failure).
         Re-open the step before each retry so the retry is counted.

  2.1.3  Collect result

  2.1.4  Write the document to disk, then record it in the package:
           keryx job document <job-name> --type analysis|implementation-report|review|verification-report --file <path>
         The file must already exist — `job document` refuses a `--file` it cannot
         find with "Write the document first, then record it." It copies the file
         into the package and adds it to `documentation.documents_created`.
         Re-recording the same type replaces the file and leaves one entry.

  2.1.5  Confirm what the package now holds:
           keryx job status <job-name>
         The step list, the retry counts and the recorded documents come from
         `state.json`. This is the job index; there is no README to update.

  2.1.6  Close the step:
           keryx job step <job-name> <step-id> --status completed

  IF step failed critically:
    keryx job step <job-name> <step-id> --status failed --reason "<what failed>"
    Ask user: "Step '<name>' failed. Continue with remaining steps or abort?"
    IF abort: skip to Phase 3 (COMPLETION)
```

**`failed` is not terminal.** `keryx job complete` refuses while any step is `failed`
or still open, and names them. A job that genuinely ends with a step unfinished is
closed by deciding what happened to that step — `--status skipped --reason "<why>"` —
which leaves the decision on the record instead of leaving the package half-written.

Only four document types exist: `analysis`, `implementation-report`, `review`,
`verification-report`. Anything else is refused with the valid list.

### 2.2–2.10 Step procedures — in `SKILL.detail.md`

Each step's procedure — its dispatch prompt, its gates and the `keryx job` calls that
record it — is in `SKILL.detail.md`, under the heading this table names. Read that
section at 2.1.2, before executing the step: the table names the step and nothing
more, so a step run from it alone skips the gates its section carries.

| Plan step | `SKILL.detail.md` § | What the section covers |
|-----------|---------------------|-------------------------|
| `analyze` | 2.2 Step: ANALYZE | `issue-analyzer` dispatch and the analysis document |
| `context` | 2.3 Step: CONTEXT | `context-collector` dispatch and the context document |
| `prepare` | 2.4 Step: PREPARE | the feature-branch worktree |
| `tests-creator`, `implement` | 2.5 Step: TESTS-CREATOR + IMPLEMENT | wave ordering and both dispatches (Step A, Step B) |
| after the last wave | 2.5.1 Post-Implementation Checkpoint | the `test-gen` offer when no tests were created |
| `sanity-check` | 2.5.2 Step: IMPLEMENT SANITY CHECK | at least one commit exists before review |
| `review` | 2.6 Step: REVIEW | scope selection, the managed round, report publication, the post-review checkpoint |
| `fix` | 2.7 Step: FIX (conditional) | the fix loop, its bound and the stuck check |
| `verify` | 2.8 Step: VERIFY (code-verifier) | the `code-verifier` quality gate |
| `verify-post-fix` | 2.8.1 Step: VERIFY-POST-FIX | the same gate after a fix |
| `perf-check` | 2.8.2 Step: PERF-CHECK (optional) | the trigger and the dispatch |
| before `report` | 2.8.3 Step: SKILL LEARNING (conditional) | learning signals collected from the run |
| `report` | 2.9 Step: REPORT | the report structure |
| `pr` | 2.10 Step: PR (conditional) | the PR description and creation |

---

## Phase 3: COMPLETION

### 3.1 Close the Job Package

```bash
keryx job complete <job-name>
```

This is a **gate, not a formality.** It refuses while any step is still open or
`failed`, and the refusal names them:

```
Cannot complete job <name> — 12/15 steps terminal (not terminal: perf-check, deploy; failed: fix).
Close each with: keryx job step <name> <step-id> --status completed|skipped [--reason "<why>"]
```

So close every remaining step first, with a reason that says what happened:

```bash
keryx job step <job-name> deploy --status skipped --reason "user declined the staging deploy"
```

A job that ended badly is closed the same way — each unfinished step recorded as
`skipped` with the reason it stopped. There is no "aborted" status to set: what
happened is in the step statuses and in `journal.md`, which is a record, not a label.

On success the package moves to `phase: COMPLETION` and `plan.current_step` is
cleared, so 0.0 will no longer offer it for resumption.

### 3.2 Present Results

Tell user:
1. What was accomplished (summary)
2. Where the package is: `.metaproject/jobs/<job-name>/`
3. PR URL (if created)
4. Step durations and retries, read from the package
5. Any unresolved issues, each with its recorded disposition

```
✅ Job completed successfully.

  Package:   <JOBS_ROOT>/<job-name>/
  Branch:    feature/<slug> (worktree: <path>)
  PR:        <URL or "not created">
  Review:    <N> managed rounds, .metaproject/reviews/<review-id>/
  Steps:     <done>/<total>, retries <sum>

  keryx job status <job-name>   — the step list, retries and recorded documents
  <JOBS_ROOT>/<job-name>/journal.md — every recorded event, in order
```

### 3.3 Post-Completion Options

After presenting results, offer next steps:

```
What would you like to do next?

  A) ✅ Done — nothing else needed
  B) 🚀 Deploy to staging — run /deploy staging
  C) 🔄 Start another job
  D) 📝 Update CLAUDE.md with session learnings
```

- B → dispatch `deploy` skill with `staging` environment
- D → dispatch `claude-md-management` skill

**Auto-skip** if the job was `analyze` or `review` intent (no deploy makes sense).

---

## Interpreting Subagent Results

**Rule:** `rules/process/subagent-status-protocol.md`

All subagents dispatched by this orchestrator MUST begin their final response with `STATUS: <STATUS>`. The orchestrator reads this line first and routes accordingly.

### Iron Law

**IF A SUBAGENT DOES NOT START WITH `STATUS:`, TREAT IT AS `NEEDS_CONTEXT` AND REQUEST A PROPERLY FORMATTED RESPONSE**

Do not attempt to infer status from prose. Do not trust a response that "looks fine" but lacks the status line. Run one explicit retry: "Your response did not start with STATUS: <STATUS>. Please reformat using the subagent status protocol (rules/process/subagent-status-protocol.md) and resend your result."

### How to handle each status

**`STATUS: DONE`**
- Accept result.
- Extract structured payload (JSON result, files changed, commits, verification results).
- Record it: `keryx job step <job-name> <step-id> --status completed`.
- Continue to next step in the plan.

**`STATUS: DONE_WITH_CONCERNS`**
- Accept result as complete.
- Read the `## Concerns for orchestrator` section carefully.
- Decide: (a) log concern and continue, (b) surface concern to user at next checkpoint, or (c) re-dispatch with adjusted scope if the concern affects correctness.
- Do NOT silently discard concerns. Put them on the record and include them in the final report:
  `keryx job step <job-name> <step-id> --status completed --reason "<the concern>"`
  — the reason lands in `journal.md`, so the concern outlives the session.

**`STATUS: BLOCKED`**
- Do NOT proceed to any step that depends on this task.
- Read `## Reason` and `## What I need from orchestrator`.
- Resolve the blocker: provide the missing file, make the decision, fix the dependency, or escalate to the user.
- Re-dispatch the subagent with the resolved context.
- If the blocker cannot be resolved (e.g., missing information requires user input) → surface to user: "Task <id> is blocked: <reason>. What would you like to do?"

**`STATUS: NEEDS_CONTEXT`**
- Do NOT mark step as failed.
- Read `## Missing information` and `## Where it might be found`.
- Locate the missing information (check job context document, issue body, package.json, codebase).
- Re-dispatch the subagent with the enriched task input.
- If the information is not available anywhere → escalate to user with the specific question.

### Red Flag

**"The subagent didn't use the status protocol, but the result looks fine"**

Do not accept this. A subagent that ignores the status protocol is unpredictable — its next failure may not look fine. Enforce the protocol on every response. Run the retry. If the subagent still does not comply after the retry, log it as a critical failure and ask the user how to proceed.

---

## Constructing Subagent Context

**Rule:** `rules/process/subagent-context-construction.md`

Every prompt dispatched to a subagent must be **explicitly constructed** by the orchestrator. Subagents do not inherit session context, job state, or prior agent output — they only know what the orchestrator tells them.

### Template dispatch block

Use this structure for every subagent dispatch:

```
Task({
  description: "<one-line summary for logs>",
  subagent_type: "general-purpose",
  prompt: |
    ## Task
    <Exactly what to do — no ambiguity>

    ## Acceptance Criteria
    - <criterion 1>
    - <criterion 2>

    ## Context
    <Only what is relevant for THIS task — decisions, constraints, background>

    ## Files to read
    - <absolute/path/to/file1.ts>
    - <absolute/path/to/file2.ts>

    ## Constraints
    - Do NOT modify <file or pattern>
    - Agent conduct (mandatory): <the "Dispatch form" line of .metaproject/rules/process/agent-conduct.mdc, verbatim>; then <other hard stops>
})
```

`subagent_type` is **`general-purpose`**. That is the dispatcher's own name for a
general agent; `"general"` is not a value any dispatcher accepts, and a dispatch
carrying it does not run.

### Minimality principle

Pass only what the subagent needs for this specific task. Do not dump job state, full analysis JSON, or conversation history. Extraneous context fills the subagent's context window with noise and increases hallucination risk.

Each subagent type gets scoped context:
- `issue-analyzer` — issue data + codebase paths only
- `context-collector` — focus areas + analysis summary (not full analysis JSON)
- `task-implementer` — its specific task object + `CONTEXT_PATH` (not other tasks' data)
- Reviewers — diff range + file list (not implementation details)

### Red Flag

**"The subagent can read the job state.json if it needs more context"**

→ Iron Law: **Orchestrator constructs context. Subagents receive, not retrieve.**

The subagent must not fetch orchestrator state independently. If the subagent needs information, the orchestrator puts it in the dispatch prompt. A subagent reading `state.json` on its own is a sign the orchestrator dispatch was incomplete.

---

## Rules of Engagement

Everything this orchestrator does is described once, with its reason, in the
section that owns it. This section is not a second copy of that. It carries the
three rules stated nowhere else, and the four whose cost, when you get them
wrong, cannot be undone by trying again.

### Stated only here

- **Do not ask the user anything between Phase 0 and completion.** Two
  exceptions: a critical failure, and a decision to extend the plan (analyze →
  implement). Everything else was settled in Phase 0, or is settled by the
  package rather than by asking.
- **Do not push the branch until the user confirms**, unless `auto_create_pr` is
  set. A push is visible to everyone watching the repository, and there is no
  version of un-pushing it that they do not see.
- **Say where the job package is when the job ends.** It is the only durable
  record of the run, and a user who cannot find it is left with nothing to read.

### Unrecoverable if wrong

- **Branch with `keryx worktree create`** — never `git checkout -b` or
  `git switch -c`. Those switch the main working directory out from under the
  user's own session, mid-run.
- **Run every later command in the worktree directory**, not the project root.
  A build, test or commit that lands in the wrong tree is attributed to work
  nobody did.
- **`keryx job` is the only writer of `state.json`**, this orchestrator
  included. It validates each write against the `job-orchestrator-state`
  contract; a hand-written file satisfies no contract, and the next session
  resumes into a state that never existed.
- **Ask for the project directory in Phase 0.** There is no default. A wrong
  guess writes a job package into somebody else's repository.

---

## Red Flags

The two callouts above ("the result looks fine without a status line", "the
subagent can read `state.json` itself") are the two this orchestrator gets wrong
most often. These are the rest. Stop and re-read this skill if you are thinking:

| Rationalization | Rebuttal |
|---|---|
| "The worker returned `STATUS: DONE`, so the task is verified." | `DONE` is the worker's report that it finished its own task, self-check included. The gate is step 2.8 (`SKILL.detail.md`): `code-verifier` over the wave's whole diff. A task can be individually DONE and still break the build the moment it meets the other tasks in the wave. |
| "The user is right here — I'll just ask which option they prefer." | Between Phase 0 and completion there are exactly two reasons to ask: a critical failure, and extending the plan from analyze to implement. Everything else was settled in Phase 0. A mid-run question turns an autonomous run into a session the user has to babysit. |
| "`git checkout -b` is simpler than setting up a worktree for this one." | It switches the user's own working directory out from under their live session, mid-run. This is in the "unrecoverable if wrong" list: `keryx worktree create`, always, and every later command runs inside that worktree. |
| "I know this step completed — recording it through `keryx job` is bookkeeping." | The package IS the state. `keryx job` is the only writer of `state.json`, and a resumed session knows only what it reads there. A step held in this session's head did not happen as far as the next session is concerned. |
| "The subagent will work better with the full analysis JSON, so I'll paste it in." | The minimality principle: each subagent type gets its scoped slice. Extra context does not add capability; it fills the window with material the worker must first decide is irrelevant, and raises the odds it invents something from it. |
| "This step failed twice — one more attempt with a sharper prompt should do it." | The retry protocol is one retry with the EXACT same prompt plus the error list; a second failure escalates to the user. Re-deriving the prompt causes drift, and the drifted attempt no longer tests the same thing. |
| "The branch is ready and the PR is the obvious next step, so I'll push." | Do not push until the user confirms, unless `auto_create_pr` is set. A push is visible to everyone watching the repository, and there is no un-push they will not see. |
| "The job finished cleanly, so the report can be short." | Say where the job package is, every time. It is the only durable record of the run; a user who cannot find it is left with a summary and nothing to check it against. |

---

## Reference sections — in `SKILL.detail.md`

These sections are read when their condition holds, not on every run.

| `SKILL.detail.md` § | Read it when |
|---------------------|--------------|
| Plan Extension (Dynamic Planning) | an `analyze` job ends and the user says "yes, implement" |
| State Management; state.json Specification | before reasoning about a `state.json` field, or about what a resumed session can know |
| Automation Settings | the input carries a setting (`plan_approval`, `max_review_iterations`, `dry_run`, …) |
| Dry-Run Mode | `dry_run: true` or `--dry-run` |
| Budget Guards | before a dispatch wave, and when a loop repeats |
| Error Handling | a step fails — before any retry, because the error class decides whether a retry is allowed |
| Progress Notifications | at each phase transition and each step of a long run |
| Configurable Jobs Root | `JOBS_ROOT` has to be resolved to a path |
| Post-Mortem (for failed/aborted jobs) | the job ends with a `failed` step or an unresolved blocker |
| Metrics Collection | writing the report's metrics table |

---
