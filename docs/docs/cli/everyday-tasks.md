# Everyday tasks

The commands a developer types most, with what they print. The examples come from a
small demo project called `notes-app`. Every command also works for an agent; that is
why the output is short Markdown.

## Prepare a project

```bash
cd notes-app
keryx init          # --yes accepts the defaults
keryx status
```

`init` creates `.metaproject/`: the code graph, wiki, memory, rules, skills and checks. It
also adds a managed block to the agent instructions, hooks and ignore rules; your source
code is not changed.
`status` lists the modules:

```text
Metaproject: ready
Root: .metaproject
Modules:
  gdgraph: enabled
  gdwiki: enabled
  memory: enabled
  health: enabled
  testing: enabled
  …
```

`keryx setup` prints the steps for a new, an outdated or a broken workspace. It runs
nothing. More: [Workspace and lifecycle](../workspace-and-lifecycle.md) and
[Modules](../modules.md).

## Find code

The code graph knows files, symbols and imports. Ask it first:

```bash
keryx gdgraph find "notes"               # files and symbols by words
keryx gdgraph affected src/notes.ts      # what a change may break
keryx gdgraph path src/cli.ts src/tags.ts   # how two files are connected
```

```text
# Affected context for src/notes.ts

## Dependencies
- src/tags.ts

## Dependents
- src/cli.ts
- test/notes.test.ts
```

The graph shows the state of the last build. After you add, move or delete files, run
`keryx gdgraph build`. `keryx gdgraph context` says whether it is current.

Search by symbol name (`keryx gdgraph symbol <name>`) needs the optional symbol layer:
`keryx gdgraph symbols enable`, then a new build.

For text search and big files:

```bash
keryx ctx rg "normalizeTag"                  # ripgrep, with a summary by file
keryx ctx read src/notes.ts --mode outline   # imports and declarations only
keryx ctx diff                               # your changes, compact
keryx ctx run -- bun test                    # any command, long output folded
keryx ctx show latest                        # the full output of the last one
```

`keryx ctx rg` says what it did not search, such as ignored and hidden files.

## Ask the project knowledge

```bash
keryx wiki ask "How are tags stored?"
keryx memory search "tags"
```

Both answer from pages in the repository and name them. When nothing matches, they say
`no-match` and do not guess. To fill the wiki, see
[Keep the wiki current](../guides/keep-the-wiki-current.md).

## Test

```bash
keryx test run                       # all tests, short report
keryx test run --changed             # only tests for changed files
keryx test related src/notes.ts      # which tests cover a file
keryx test report latest             # the last report again
```

The runner is your project's own, for example `bun test`, Vitest or Jest. keryx finds it
with `keryx test analyze`.

## Check quality

```bash
keryx health run        # collect lint, types, tests and other signals
keryx health explain src/notes.ts
keryx health gate       # exit code 1 when the gate fails
```

`gate` reads the last report, so run `health run` before it. For CI, see
[Run keryx in CI](../guides/run-in-ci.md).

## Refresh after a pull

```bash
keryx sync             # shows what is out of date
keryx sync --apply     # updates the graph, wiki and memory index
```

`keryx sync install-hooks` does it from git hooks.

## Update keryx

```bash
keryx version check
npm install -g @mrciphersmith/keryx@latest
keryx update --preview     # what would change in this project
keryx update
```

`keryx update` refreshes the files keryx manages in `.metaproject/`. Your wiki, memory,
rules and collected data stay. keryx never updates itself.

## Manage saved approvals

Commands you allowed for good in the shell are saved on your machine:

```bash
keryx permissions list
keryx permissions remove 2
```

A rule that keryx no longer accepts stays in the list with the reason and has no effect.
Rules can only be added by answering an approval in the shell.

## Work with managed tasks and reviews

These commands have pages of their own:

| Topic | Command | Read |
|---|---|---|
| Managed work | `keryx flow` | [Setup and agent workflows](../complete-setup-and-agent-workflows.md) |
| Reviews | `keryx review` | [Review with a record](../guides/review-with-a-record.md) |
| Containment | `keryx harness exec`, `keryx sandbox status` | [Contain an agent](../guides/contain-an-agent.md) |
| Hooks | `keryx hooks` | [Hooks](../hooks.md) |
| Team Hub | `keryx hub` | [Team Hub](../team-hub.md) |
