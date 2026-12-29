# Rules

A rule is a short Markdown file that says what must be true of the code. This page
explains which rules a project has, how keryx chooses the ones for a task, and how
to see that choice. To add a rule, go to
[Write your own](extend.md#write-a-rule).

## The layers

All rules live in `.metaproject/rules/`, one folder per layer:

| Folder | Holds | When it applies |
|---|---|---|
| `process/` | How agents behave and how work is organised: conduct, commits, git, documentation | `agent-conduct.mdc` for every agent; the others when a skill names them |
| `core/` | Principles for any language: errors, tests, SOLID, security, API contracts | A few always, the others when the task touches their subject |
| `stacks/<pack>/` | Rules for one language or framework | When a changed file matches the rule's `paths` |
| `activity/` | How to implement, test or review | One file per role |
| `project/` | **Your rules** | When their front matter matches the task, or when they replace a keryx rule |

There are also `agents-md.md` and `claude-md.md` in the root of the folder. They are
copies of your `AGENTS.md` and `CLAUDE.md`, made by `keryx rules sync`. Edit the
originals, not the copies.

### Stack packs

`keryx init` looks at files such as `package.json` and installs the rules of every
pack that fits. A pack can build on another one: a React project gets `react` and
`ts-js-node`. See what was found with:

```console
$ keryx stack detect
Stack detection for /work/shop
  certain — detected from package.json (2 declared dependencies)
  tags present: javascript, node, react, typescript
  matched: react, typescript
```

Keryx has packs for TypeScript and JavaScript, React, Vue, Angular, Next.js and Nuxt,
NestJS, MobX, Python, Django, FastAPI, Go, Rust, C and C++, C# and .NET, Java and
Kotlin with Spring, Android, iOS, Flutter, PHP and Laravel, Ruby on Rails, SQL,
Docker and Terraform, GitHub and GitLab CI, Playwright and Storybook. All of them
except Go are marked experimental.

To install a pack that detection did not choose:

```console
$ keryx skills install --profile core --target keryx-shell --with lang:python
```

Add `--dry-run` to see the plan first.

## What a rule file looks like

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

The part between the `---` lines decides when one of **your** rules is read:

| Field | Meaning |
|---|---|
| `globs` | The rule applies when a file of the task matches one of these patterns |
| `alwaysApply: true` | The rule applies to every task |
| `taskTypes` | The rule applies to these kinds of task: `ui_component`, `store_logic`, `service_api`, `fix`, `mixed` or a name of your own |
| `description` | One line shown in the list, so an agent can decide whether to open the file |

!!! warning "A rule without conditions is never chosen"
    If a project rule has no `globs`, no `alwaysApply: true` and no `taskTypes`, and
    does not replace a keryx rule, keryx never lists it for a task. There is no
    error. Check a new rule with `resolve-context`, shown below.

Rules can be `.mdc` or `.md` files.

## How keryx chooses the rules for a task

Before a worker writes code, writes tests or reviews, the skill runs one command. You can run
the same command yourself:

```console
$ keryx skills resolve-context --files src/checkout/total.ts --for implement
# skills resolve-context (implement)

Files: src/checkout/total.ts
Budget: 263 of 131072 bytes (default)

## must_read (9)
- .metaproject/rules/project/money.mdc — project rule, glob:src/checkout/**, 263 bytes, sha256 0a8deeeef596
- .metaproject/rules/activity/implement.mdc — bundled rule, bundled-default, 2654 bytes, sha256 813c83ec25a5
- .metaproject/rules/stacks/ts-js-node/coding-style.mdc — bundled rule, glob:**/*.ts, 4676 bytes, sha256 19420374bfb1
…

## on_demand (4)
- .metaproject/rules/core/security-baseline.mdc — bundled rule, when-relevant, 2523 bytes, sha256 152836e15eb3
…
```

The answer comes from the files on disk; no model is asked, so the same input always
gives the same list.

- **`must_read`**: the worker has to read these files and name them in its result.
- **`on_demand`**: the worker sees that they exist and opens one when it needs it.

Your rules come first, then your skills for the same files, then keryx's rules. The
word after the comma is the reason:

| Reason | Why the file is listed |
|---|---|
| `glob:<pattern>` | A file of the task matches the pattern |
| `always` | `alwaysApply: true` |
| `task-type:<type>` | The rule or skill names this kind of task |
| `replaces-bundled` | Your rule stands in for a keryx rule |
| `route` | Your skill covers this path |
| `bundled-default` | Keryx always gives this rule to this role or task type |
| `task-text:<word>`, `file:<path>`, `content:<path>` | A core rule whose subject appears in the task text, a file name or a file |
| `when-relevant` | A core rule whose subject does not appear. Listed `on_demand` |
| `condition:…`, `declared`, `referenced-by:…` | A longer document that a rule points to |

### Options that change the answer

| Option | Use |
|---|---|
| `--for implement`, `test` or `review` | The role. Each one has its own activity rule and its own set of core rules |
| `--task-type ui_component` | Adds the rules for that kind of task |
| `--task-text "Add login"` | Lets a subject in the text bring its rule in. Here "login" makes `security-baseline` a `must_read` |
| `--max-bytes 65536` | The size limit for your rules and skills, for this call |
| `--json` | The same list for a script |

The size limit counts only your content. When your rules do not fit, the last ones
move to `on_demand` and keryx says so; a rule is never cut in the middle.

## Which rule wins

1. The conduct rule is never overridden, also not by a project rule.
2. Your rule replaces a keryx rule when it has the same name in `rules/project/`:

    | To replace | Create |
    |---|---|
    | `rules/core/tdd-workflow.mdc` | `rules/project/core/tdd-workflow.mdc` |
    | `rules/stacks/react/patterns.mdc` | `rules/project/stacks/react/patterns.mdc` |
    | `rules/activity/review.mdc` | `rules/project/activity/review.mdc` |

    The keryx rule then disappears from the list, and yours shows
    `(shadows .metaproject/rules/core/tdd-workflow.mdc)`. The whole file is replaced,
    so copy the parts you want to keep.
3. All other rules add up. A project rule with a new name does not remove anything.

## How strict it is

A worker returns the path and hash of every `must_read` file it read. By default a
missing file is only written to the flow's journal. To refuse the task instead, set
this in `.metaproject/tasks.config.json`:

```json
{ "gdskills": { "projectContext": { "enforcement": "block", "maxBytes": 131072 } } }
```

Keryx cannot see what an agent really opened. It checks what the agent reports, so
this catches a skipped rule but does not prove that a rule was understood. The
checks, and rules for long documents such as `STYLING.md`, are in
[Make agents follow my project's own rules](../guides/apply-project-rules.md).

## When rules are not loaded

The list is built by skills: `flow-orchestrator`, `job-orchestrator` and
`task-implementer` run `resolve-context`. An agent that you ask for a quick edit may
go straight to the code. Two ways to make that less likely:

- Name the skill or the rule in your request.
- Put a list of all rules into the agent's own instruction file:

    ```console
    $ keryx integrations install --runtime claude --surface rules
    ```

    This writes one line per rule, its path and description, into `CLAUDE.local.md`.
    The agent sees that your rule exists in every session. The text of the rule stays
    in `.metaproject/rules/`.

## Limits

- A project rule is matched by path, task type or name. Keryx does not read its text
  to decide whether it fits.
- Rules that `keryx rules distill` cuts out of a long `AGENTS.md` go to
  `rules/entrypoints/`. `resolve-context` does not list them. Move a rule you want to
  be chosen by path to `rules/project/` and give it `globs`.
