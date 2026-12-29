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
| `rules/core/`, `rules/process/`, `rules/activity/` | Replaced. Your version is saved in `data/service-backups/` | [Replace the rule](extend.md#replace-a-keryx-rule) |
| `rules/stacks/` | Replaced. Your version is saved in `data/gdskills/stack-rule-backups/` | A file in `rules/project/stacks/<pack>/` |
| `skills/gdskills/` | Replaced. Your version is saved in `data/gdskills/skill-backups/` | [Write a skill](extend.md#write-a-skill) |
| `skills/gdgraph/`, `skills/memory/` and the other module skills | Replaced. Your version is saved in `data/service-backups/` | A skill of your own |
| `index.md`, `routing.md`, `modules/`, `core/` | Replaced. Your version is saved in `data/service-backups/` | Your own `AGENTS.md` or `CLAUDE.md` |
| `skills/catalog.md`, `keryx-dashboard.html` | **Lost.** They are generated, and no copy is kept | |

A rule that keryx no longer ships is removed from the folder. If you had edited it,
it stays and `update` says so.

## Get an edit back

When `update` replaces a file you edited, it prints where your version is:

```text
Warnings
  rules/core/error-handling.mdc differed from every version keryx installed there and was replaced by keryx's copy; your version is saved at .metaproject/data/service-backups/rules/core/error-handling.mdc — carry your edits into rules/project/core/error-handling.mdc, which keryx reads in place of its own copy
```

The copy has the same path inside the backup folder. To keep that edit for good, make
it your own rule:

```console
$ mkdir -p .metaproject/rules/project/core
$ cp .metaproject/data/service-backups/rules/core/error-handling.mdc .metaproject/rules/project/core/
```

An older copy is never overwritten: the next one gets `.1`, then `.2`. The backup
folders are not committed, so take what you need from them on the same computer.

- **A file that cannot be saved is not replaced.** The warning says that it was not
  updated, and the next `update` tries again.
- **After you upgrade from a version without this record,** the first `update` cannot
  tell your edit from an older keryx file. It saves every file that differs and prints
  one line with the number of files.
- **If you edited `index.md` or `routing.md` and the keryx version changed,** `update`
  writes everything else, leaves these two files and exits with code `1`. Run it again
  with `--accept-version` to save your version and write the new one, or with
  `--keep-existing` to keep yours.

`keryx init` in an existing project, `keryx rules sync` and
`keryx skills install --profile <profile>` save your edits in the same way.

## When you update an imported skill or rule

| Command | What happens to your edit |
|---|---|
| `keryx skills update <module>/<name>` | `SKILL.md` is replaced. Your version is saved in `data/gdskills/project-skill-backups/<module>/<name>/`, and so is every template that differs |
| `keryx skills update --rules` | The rule is kept and reported as `modified-locally`, unless you add `--force` |
| `keryx skills overlay update` | The file is kept and reported as `modified`, unless you add `--force` |
| `keryx skills import … --force` | **Lost.** The file is replaced and no copy is kept |

`keryx skills update --dry-run` shows which edited skills would be replaced.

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
