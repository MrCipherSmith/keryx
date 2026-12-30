# Skills

A skill is a folder with a `SKILL.md` file that tells an agent how to do one kind of
work: review a change, write tests, plan a feature. This page explains which skills a
project has, what a skill consists of and how an agent gets to it. To add one, go to
[Write your own](extend.md#write-a-skill).

## Two kinds of skills

| | Skills from keryx | Your skills |
|---|---|---|
| Folder | `.metaproject/skills/` | `.metaproject/project-skills/<module>/<name>/` |
| Written by | keryx, again on every `keryx update` | you, or an agent for you |
| Listed by | `keryx skills catalog` | `keryx skills list` |
| Purpose | General ways of working | What is special about this project |

Your skill adds to a keryx skill and does not replace it. A skill you import under
the name of a keryx skill is skipped.

## The skills from keryx

They are in `.metaproject/skills/gdskills/`, in six groups:

| Group | For | Examples |
|---|---|---|
| `core` | Finding the right skill, creating skills | `metaproject-router`, `reviewer-skill-creator` |
| `orchestration` | Running a task from start to finish | `flow-orchestrator`, `task-implementer` |
| `planning` | Ideas, interviews, requirements | `brainstorm`, `flow-draft`, `prd-creator` |
| `review` | One reviewer per subject, and the one that runs them | `review-orchestrator`, `review-logic`, `review-frontend` |
| `quality` | Tests, causes of bugs, UI, documents | `tests-creator`, `root-cause`, `ui-craft` |
| `platform` | Agent instruction files, schedules | `scheduled-tasks`, `condition-watch` |

Next to them, `skills/gdgraph/`, `skills/memory/`, `skills/testing/` and so on
explain each [module](index.md#modules) to the agent.

A profile decides how many are installed: `minimal`, `recommended` (the default) or
`full`.

```console
$ keryx skills catalog --profile full
$ keryx skills install --profile full
```

The first command only prints the list.

**Stack packs have skills too**, such as `react-implementation` or `python-testing`.
`keryx init` installs only the rules of a pack. Install the skills yourself:

```console
$ keryx skills install --profile react --target keryx-shell --dry-run
$ keryx skills install --profile react --target keryx-shell
```

## What a skill consists of

```text
.metaproject/project-skills/review/checkout-money/
├── SKILL.md            # required: when to use it and what to do
├── references/         # optional: details the skill points to
├── templates/          # optional: files the skill fills in
├── verification.md     # what `keryx skills verify` checked
└── skill-changelog.md  # what was changed and why
```

`SKILL.md` starts with front matter:

```text
---
name: checkout-money
description: Reviews price and total code for integer cents. Use on changes under src/checkout.
metadata:
  version: 1.0.0
  category: review
  paths: "src/checkout/**"
  flags: "--money"
---
# Money reviewer
…
```

| Field | Meaning |
|---|---|
| `name` | The name of the skill |
| `description` | What it does and when to use it. The agent chooses by this line, because the rest is not loaded yet |
| `metadata.version` | Your version number |
| `metadata.category` | The module on import: `implementation`, `testing`, `review` or another group name |
| `metadata.task_types` | For `implementation` and `testing`: the kinds of task that need the skill |
| `metadata.paths` | For `review`: run this reviewer only when a changed file matches |
| `metadata.flags` | For `review`: a flag that asks for this reviewer by name |
| `metadata.stack_requires` | For `review`: only for projects with this stack |

When you import a skill, keryx adds a few lines after the front matter: `Version`,
`Target`, `Origin`, hashes and `Status`. They let `keryx skills update` find the
source again, so leave them in place.

## The module decides who uses it

The folder name after `project-skills/` is the module, and it is not just a label:

| Module | Who reads the skill |
|---|---|
| `implementation` | `task-implementer`, when the skill's target path or task type fits |
| `testing` | `tests-creator`, in the same way |
| `review` | `review-orchestrator`, as a reviewer of its own |
| any other name | Nobody automatically. An agent finds it in the catalog, or you name it |

## How an agent gets to a skill

1. **From the catalog.** `.metaproject/index.md` points to `skills/catalog.md`. It
   lists the installed keryx skills, and your own in a table at the end.
2. **By search.** `keryx skills route` ranks skills for a question or a path:

    ```console
    $ keryx skills route checkout
    | Score | Source | Skill | Where | Reasons |
    |---:|---|---|---|---|
    | 220 | project | checkout-totals | src/checkout | target, path, target basename, tokens:checkout |
    ```

    For your skills, it compares the question with the module, name, target and path.
    It does not look at the description, so choose a name and target that people
    would search for.
3. **With the rules for a task.** `keryx skills resolve-context` lists matching
   `implementation` and `testing` skills next to the [rules](rules.md#how-keryx-chooses-the-rules-for-a-task).
4. **In a review.** `keryx review reviewers` lists the reviewers that
   `review-orchestrator` can use, yours included.
5. **In `keryx shell`.** The agent has two tools: `skills_catalog` lists skills and
   `skill_load` opens one. Both see your skills.

The four orchestrators (`flow-orchestrator`, `job-orchestrator`,
`review-orchestrator`, `autodoc-orchestrator`) run in your main session, not in a
subagent, because they start subagents themselves.

## Is my skill still true?

Code changes, and a skill can fall behind. Two commands help:

```console
$ keryx skills verify implementation/checkout-totals
Verified project skill: implementation/checkout-totals
Status: fresh
Target: src/checkout
```

`verify` looks at the package: required files, registration, whether the target path
still exists, and whether the graph and the wiki are up to date. The answer is
`fresh`, `needs-review`, `stale` or `blocked`. In a new project it is often `stale`
only because the wiki has no index yet: run `keryx wiki index`. It does **not**
compare the text of the skill with the code. An agent or you must do that.

```console
$ keryx skills learn --from-review review.md --skill implementation/checkout-totals
$ keryx skills learn apply <proposal.json>
```

`learn` turns a review, a failed test or a memory note into a proposal. Nothing
changes until you read the proposal and run `learn apply`.
Keryx can also collect such lessons from your sessions:
[Self-learning loop](../learning.md).

## Use a skill in another agent

An agent that starts from `.metaproject/index.md` needs no copy of a skill. If you do
want a file in another tool's format:

```console
$ keryx skills export implementation/checkout-totals --runtime claude --dry-run
```

`--runtime` can be `claude`, `codex` or `plugin`. The result goes to
`.metaproject/runtime/skills/`. It is a copy: export again after you change the skill.

## Where to go next

- [Write your own rules, skills and agents](extend.md)
- [Skill commands](../cli-reference.md#skills): every subcommand and flag
- [Build and review interfaces](../guides/build-and-review-ui.md): the UI skills
- [Write a rubric scenario](../guides/write-a-rubric-scenario.md): test a skill with a model as judge
