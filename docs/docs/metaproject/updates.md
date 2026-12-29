# Update keryx and keep your changes

`keryx update` brings the `.metaproject/` folder to the version of keryx you have
installed. This page says which files it writes again, what happens to your edits,
and what to commit. Read it before you change anything in `.metaproject/` by hand.

## Update

```console
$ keryx update --preview
$ keryx update
```

Run `update` after you install a new version of keryx, and after you pull changes from
your team. `--preview` prints the plan and writes nothing. `update` also refreshes the
block in `CLAUDE.local.md` and `AGENTS.override.md`, the git hooks and the dashboard.
It never deletes the data your modules collected.

If you edit `AGENTS.md`, run `keryx rules sync`. Codex reads the generated
`AGENTS.override.md` instead of your file, so without this step it sees the old text.
`keryx doctor` reports this case.

## What `update` does with your edits

| You edited | What happens | Do this instead |
|---|---|---|
| `rules/project/`, `project-skills/`, `agents/` | **Kept.** These are yours | |
| `wiki/`, `memory/`, `flows/` | **Kept** | |
| `*.config.json` | **Kept.** Created once and not written again | |
| `skills/gdskills/` | Replaced. Your copy is saved in `data/gdskills/skill-backups/`, with a warning | [Write a skill](extend.md#write-a-skill) |
| `rules/stacks/` | Replaced. Your copy is saved in `data/gdskills/stack-rule-backups/`, with a warning | A file in `rules/project/stacks/<pack>/` |
| `rules/core/`, `rules/process/`, `rules/activity/` | **Lost.** Replaced without a copy or a warning | [Replace the rule](extend.md#replace-a-keryx-rule) |
| `skills/gdgraph/`, `skills/memory/` and the other module skills | **Lost**, in the same way | A skill of your own |
| `index.md`, `routing.md`, `modules/` | **Lost** | Your own `AGENTS.md` or `CLAUDE.md` |

!!! warning "Only git can bring back a lost edit"
    Look at `git diff` after `keryx update` and before you commit. If the folder is
    not committed, there is no way back.

A rule that keryx no longer ships is removed from the folder. If you had edited it,
it stays and `update` says so.

## Two more commands that replace text

- `keryx skills update <module>/<name>` reads an imported skill from its source again
  and replaces `SKILL.md`, **including your edits**, without a warning. Skills
  without a source are skipped.
- `keryx skills update --rules` is more careful: a rule you edited is reported as
  `modified-locally` and kept, unless you add `--force`.

`keryx skills overlay update` also keeps your edits and reports them as `modified`.

## What to commit

Commit `.metaproject/`. Keryx writes its ignore list to `.git/info/exclude`, so
`git add .metaproject` takes only what the team needs:

| Committed | Not committed |
|---|---|
| Rules, skills, wiki, memory, flows, `index.md`, `metaproject.json` | Logs, raw output, the graph's storage, history |
| Your settings in `*.config.json` | `CLAUDE.local.md`, `AGENTS.override.md`, `.claude/settings.local.json` |

The ignore list belongs to one clone. A colleague who clones the repository runs
`keryx init --yes` or `keryx update` once to get the list, the git hooks and the
local entrypoint files.

If you want the block for agents in the committed `CLAUDE.md` or `AGENTS.md`, change
its scope to `shared`:
[Where the block goes](../workspace-and-lifecycle.md#where-the-block-goes-local-and-shared-scope).

## Check the result

```console
$ keryx doctor
$ keryx standard validate
$ keryx skills resolve-context --files <a file you know> --for implement
```

The last command shows whether your rules are still chosen as before.
