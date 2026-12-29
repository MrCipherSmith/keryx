# Everyday commands

The metaproject also holds knowledge about your code and the results of checks. This
page gives, for each part, what it is for, the commands you need most, and where the
result is saved. You can run them yourself, but usually an agent does it: ask "what
depends on this file?" and it uses the graph.

All flags are in the [CLI reference](../cli-reference.md). How each part works inside
is in [Module details](../modules.md).

| You want to know | Use |
|---|---|
| Which files belong to this change, and what can break | [Graph](#graph-how-files-are-connected) |
| How this area works and why | [Wiki](#wiki-how-the-project-works) |
| What we decided or learned before | [Memory](#memory-decisions-and-lessons) |
| Is the project in good state | [Health](#health-one-answer-from-many-checks) |
| Which tests cover this file | [Tests](#tests-run-less-read-less) |
| Is there a secret in this text | [Security](#security-secrets-and-personal-data) |
| The important lines of a long output | [Compact output](#compact-output-long-logs-in-a-few-lines) |
| What the specs say | [OpenSpec](#openspec-read-the-specs) |

## Graph: how files are connected

The graph (`gdgraph`) knows which file imports which. Use it to find the files for a
task and to see what a change can affect.

```console
$ keryx gdgraph build
$ keryx gdgraph find checkout
$ keryx gdgraph affected src/checkout/total.ts
```

**Result:** in the terminal. The graph is saved in `.metaproject/data/gdgraph/`. It
shows the code as it was at the last `build`, so build it again after you add, move
or delete files.

## Wiki: how the project works

The wiki (`gdwiki`) holds pages about architecture, business rules and flows, written
in Markdown. Agents read it before they read a lot of code.

```console
$ keryx wiki collect
$ keryx wiki index
$ keryx wiki ask "how is the order total calculated"
```

`collect` creates draft pages from the code. A draft is a template: somebody, or an
agent, has to write the text. `keryx wiki validate` fails while template text is
still there. `ask` searches the pages and answers `no-match` when they say nothing.

**Result:** pages in `.metaproject/wiki/`, with `index.md` as the start. Commit them.
To see which pages are out of date, read
[Keep the wiki current](../guides/keep-the-wiki-current.md).

## Memory: decisions and lessons

Memory keeps short notes that are still useful in half a year: why you chose
something, what went wrong, what must never be done.

```console
$ keryx memory new decision cents-only --title "Prices are integer cents"
$ keryx memory transition decisions/cents-only.md --to accepted
$ keryx memory search "cents"
```

`new` creates a draft. Write the text, then accept it. **Search shows only accepted
entries**, so a forgotten draft helps nobody. The path in `transition` starts inside
`.metaproject/memory/`.

Common types are `decision`, `lesson`, `constraint`, `known-mistake` and `pattern`.
`keryx memory check` finds entries without a summary, broken links and duplicates.

**Result:** one Markdown file for each entry in `.metaproject/memory/`. Commit them.
More about how memory grows: [Memory and learning](../learning.md).

## Health: one answer from many checks

Health runs the checks your project has, such as the linter, the type checker and
the tests, and gives one result: pass, warn or fail.

```console
$ keryx health run
$ keryx health explain src/checkout/total.ts
$ keryx health baseline update
```

`baseline update` accepts the problems that exist today, so that later runs show
what is new. The checks and which of them are required are set in
`.metaproject/health.config.json`.

**Result:** `.metaproject/data/health/artifacts/latest.md`. `keryx health gate`
returns exit code `1` when the last result is fail, so you can use it in CI.

## Tests: run less, read less

The testing part finds your test setup, picks the tests for a file and makes a short
report instead of a long log.

```console
$ keryx test analyze
$ keryx test related src/checkout/total.ts
$ keryx test run
```

`related` uses the graph, so build the graph first.

**Result:** the test setup in `.metaproject/data/testing/context.md`, the last run in
`.metaproject/data/testing/artifacts/latest.md`. `keryx test report latest` prints it.

## Security: secrets and personal data

Security looks for secrets, personal data and prompt injection in files and in text
that an agent is going to use or send.

```console
$ keryx security scan src
$ keryx security check-output --file answer.md
$ keryx security redact --file answer.md
```

`redact` prints the text with each secret replaced by `[REDACTED:secret]`.

**Result:** `.metaproject/data/security/artifacts/latest.md`.

!!! note "By default security only reports"
    A new project is in `advisory` mode: `scan` prints `FAIL` but the exit code is
    `0`. To make it stop a script or CI, set `mode` in
    `.metaproject/security.config.json` to `enforced` or `ci`.

## Compact output: long logs in a few lines

`keryx ctx` runs a command, or reads a file, and shows only the important part. The
full output is saved, so nothing is lost. This saves the agent's context.

```console
$ keryx ctx run -- npm test
$ keryx ctx rg "formatMoney"
$ keryx ctx read src/checkout/total.ts --mode outline
```

`rg` needs [ripgrep](https://github.com/BurntSushi/ripgrep) on your `PATH`.

**Result:** the short version in `.metaproject/data/gdctx/artifacts/`, the full one
in `.metaproject/data/gdctx/raw/`. `keryx ctx show latest` prints the last one.

## OpenSpec: read the specs

If your repository uses OpenSpec, meaning it has an `openspec/` folder, these
commands show the specs, the open changes and the archive. They only read.

```console
$ keryx openspec list --kind spec
$ keryx openspec search "refund"
$ keryx openspec show openspec/specs/orders/spec.md
```

**Result:** in the terminal; add `--json` for a script. Desktop shows the same data.
