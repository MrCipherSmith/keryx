# Write your own rules, skills and agents

This page shows how to teach agents what is special about your project. It is for the
person who looks after the metaproject in a team. The example is a small shop where
prices must be integer cents. Every command was run in such a project.

## What to write

| You want to say | Write | Where it goes |
|---|---|---|
| "In these files, always do X" | [a rule](#write-a-rule) | `rules/project/` |
| "Our version of this keryx rule is different" | [a replacement rule](#replace-a-keryx-rule) | `rules/project/<layer>/` |
| "This part of the code works like this" | [a skill](#write-a-skill) in module `implementation` or `testing` | `project-skills/` |
| "In a review, look for X" | [a reviewer](#write-a-reviewer) | `project-skills/review/` |
| "Give this job to a helper with these tools" | [an agent definition](#write-an-agent-definition) | `agents/` |
| "We decided X because of Y" | a [memory entry](tools.md#memory-decisions-and-lessons), not a rule | `memory/` |

If one sentence is enough, write a rule. It costs the least and is loaded by path. Write a
skill when the agent needs steps, examples or background.

You can also ask your agent to do it: "Create a skill for `src/checkout`" or "Make a
reviewer from `docs/money.md`". The keryx skills `entity-skill-creator` and
`reviewer-skill-creator` tell it how.

## Write a rule

**1. Write the file.** Keep your rules in one folder, for example `rules-src/`:

```text
---
description: Money is an integer number of cents. Read before touching a price or a total.
globs: ["src/checkout/**"]
alwaysApply: false
---
# Money

- Amounts are integer cents. A `number` of dollars is a defect.
- Round only at display, with `formatMoney`.
```

**2. Import it.**

```console
$ keryx skills import --rules rules-src
imported: 1

- imported `money.mdc` → .metaproject/rules/project/money.mdc
```

You can also create the file directly in `.metaproject/rules/project/`. It works in
the same way, but keryx does not know its source and `keryx skills update --rules`
skips it. With `import --rules rules-src --link`, nothing is copied and keryx reads
the file where it is.

**3. Check that it is chosen.** This is the step people forget:

```console
$ keryx skills resolve-context --files src/checkout/total.ts --for implement
## must_read (9)
- .metaproject/rules/project/money.mdc — project rule, glob:src/checkout/**, 263 bytes, sha256 0a8deeeef596
…
```

If your rule is missing, look at its front matter: it needs `globs` that match the
file, `alwaysApply: true` or `taskTypes`.

**Later:** edit `rules-src/money.mdc` and run `keryx skills update --rules`. A copy
that somebody edited in the project is reported as `modified-locally` and kept, unless
you add `--force`. `keryx skills remove --rule money.mdc` removes the rule.

### Replace a keryx rule

Create a file with the same name under `rules/project/`, with the same subfolder:

```console
$ mkdir -p .metaproject/rules/project/core
$ cp .metaproject/rules/core/tdd-workflow.mdc .metaproject/rules/project/core/
```

Then edit the copy. From now on keryx reads yours:

```text
- .metaproject/rules/project/core/tdd-workflow.mdc — project rule, replaces-bundled, … (shadows .metaproject/rules/core/tdd-workflow.mdc)
```

Do not edit `rules/core/` itself: [the next `keryx update` replaces the file](updates.md#what-update-does-with-your-edits)
and only keeps a copy of your version.

### Make a long document required only sometimes

A rule can point to a long document such as `STYLING.md`. You can say for which files
or words that document, or one section of it, must be read. See
[Make a long document required only when the task needs it](../guides/apply-project-rules.md#5-make-a-long-document-required-only-when-the-task-needs-it).

## Write a skill

**1. Create the package.** The target is the code that the skill is about:

```console
$ keryx skills create src/checkout --module implementation --name checkout-totals
Created project skill: implementation/checkout-totals
Target: src/checkout
Path: .metaproject/project-skills/implementation/checkout-totals
```

The target must be a path, a symbol or a short name. A long sentence is refused, because
nothing could match it. Use `--note` for a sentence about why the skill exists.

**2. Fill in `SKILL.md`.** The new file is a template with general advice. Replace it
with what is true for this code: where things are, which decisions were made, what
goes wrong. Keep the lines from `Version:` to `Last Verified:`.

**3. Check it.**

```console
$ keryx skills route checkout
$ keryx skills resolve-context --files src/checkout/total.ts --for implement
$ keryx skills verify implementation/checkout-totals
```

The second command must list the skill as
`project skill, route`. It is chosen because the file is inside the target.

### Import a skill you already have

```console
$ keryx skills import --from ../team-skills/our-tests
- testing/our-tests: imported — registered for `keryx skills route`; not auto-injected into flow-orchestrator
```

`--from` takes a folder, a `SKILL.md` file or an `https` link to a file on GitHub.
The module comes from `metadata.category` or from `--module`.

An imported skill has its own name as target, not a path. For `implementation` and
`testing`, add the kinds of task to its front matter, or no task will ever select it:

```text
metadata:
  category: testing
  task_types: "store_logic"
```

With this line, `resolve-context --for test --task-type store_logic` lists it as
`must_read`. To select by path instead, use `keryx skills create <path>` and copy
your text into it.

`keryx skills update testing/our-tests` reads the source again and replaces `SKILL.md`.
If you edited the imported copy, your version is saved first, and the output says where:

```text
- testing/our-tests: updated — registered for `keryx skills route`; not auto-injected into flow-orchestrator
  - warning: SKILL.md was edited in this project; your version is saved at .metaproject/data/gdskills/project-skill-backups/testing/our-tests/SKILL.md
```

It is better to change the source, so that the next update brings your text back.

### Write text that changes something

A model already knows common engineering advice. A skill or rule is useful when it
says what the model cannot know:

- a decision: "40 lines", "`formatMoney`, not `toFixed`";
- when the work is done;
- what not to do or not to report;
- the reason, in the same sentence, so that the agent can handle a new case.

If you can delete a line and the agent would do the same, delete it. The full
standard is in `.metaproject/rules/process/skill-authoring.mdc`.

## Write a reviewer

A reviewer is a skill in module `review`. `review-orchestrator` starts it next to the
keryx reviewers.

**1. Write `checkout-money/SKILL.md`:**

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

Read `money.mdc` before you review.

Report as major: a price held in a float, rounding before display.
Do not report: formatting, naming.
```

**2. Import it and look at the list:**

```console
$ keryx skills import --from ../team-skills/checkout-money
$ keryx review reviewers
…
## project-local

- checkout-money (../team-skills/checkout-money/SKILL.md — clean)
  - copy: unmodified, accepted: null
  - paths: src/checkout/** [metadata]
  - flags: --money
```

**Always give a reviewer `paths`.** Without them the list says
`paths: none — dispatched on every round`, and every review pays for it, even a
change in the documentation.

To start from a document instead of an existing skill:

```console
$ keryx skills create src/checkout --module review --name checkout-money --origin docs/money.md
```

Then write the reviewer and add `paths` yourself. Because of `--origin`,
`keryx review reviewers` tells you when `docs/money.md` has changed.

## Write an agent definition

An agent definition gives a helper a name, a role, a set of tools and a model tier.
Create `.metaproject/agents/price-checker.md`; the file name must equal `name`:

```text
---
schema_version: 1
name: price-checker
description: Checks price arithmetic for integer cents. Dispatched after a change to src/checkout.
role: Price arithmetic checker
tools: [read_file, search_code]
model_tier: light
policy_profile: read-only
output_contract: subagent-result
---
Read the changed files under `src/checkout` and report any price held as a float.
```

```console
$ keryx agents verify price-checker
$ keryx agents export --runtime claude price-checker
path: .claude/agents/price-checker.md
written: true
```

`verify` finds an unknown tool, a missing field or a read-only agent with a writing
tool. `export` writes the file that Claude Code, Codex, Kiro or OpenCode reads. A
definition with the name of a keryx one replaces it. All fields are in
[the agent catalog guide](../guides/agent-catalog.md).

## Share with your team

**In the same repository**, commit `.metaproject/rules/project/`,
`.metaproject/project-skills/`, `.metaproject/agents/`,
`.metaproject/metaproject.json` and `.metaproject/skills/catalog.md`. The last two
hold the list of your skills. Without the entry in `metaproject.json`, a skill in
`implementation` or `testing` is not selected.

**In several repositories**, keep the rules and skills in one folder or repository.
This is an overlay:

```text
acme-overlay/
├── project-skills/review/checkout-money/SKILL.md
└── rules/project/money.mdc
```

```console
$ keryx skills overlay install --from https://git.example.com/acme/overlay.git
$ keryx skills overlay update --dry-run
$ keryx skills overlay update
```

A rule or skill that you edited in the project is reported as `modified` and kept. A
project has one overlay. Details: [Skill overlays](../cli-reference.md#skill-overlays).

**Between machines**, a [bundle](../guides/portability.md) packs rules, skills,
agents and memory into one file with checksums.

## When keryx refuses a file

Every imported file is checked for secrets and for prompt injection: text that tries
to give the agent orders of its own.

```console
$ keryx skills import --rules rules-src
refused: 1 · unchanged: 1

- refused `bad.md` → .metaproject/rules/project/bad.md — [security] pass: 2 finding(s) (prompt-injection:2)
```

Read the file. If it is harmless, for example a rule *about* prompt injection, run the
command again with `--allow-flagged`.

## Common problems

| What you see | Reason and fix |
|---|---|
| The rule is not in `resolve-context` | Its front matter has no condition, or `globs` do not match the path. Patterns start at the project root |
| The rule is `on_demand` and not `must_read` | Your content is over the size limit. Raise `gdskills.projectContext.maxBytes` in `.metaproject/tasks.config.json` |
| The imported skill is never selected | No `metadata.task_types`, see [above](#import-a-skill-you-already-have) |
| `name collides with a bundled keryx skill` | Choose another name |
| `reads as prose, not a routing key` | Give `create` a path or a short name, and put the sentence in `--note` |
| `cannot infer module` | Add `metadata.category` or pass `--module` |
| The reviewer runs on every review | Add `metadata.paths` |
| The change to a keryx rule or skill is gone | It was edited in place and `update` replaced it. [Get the edit back](updates.md#get-an-edit-back) |
