# Module src/docs

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/docs` holds four `bun:test` suites that pin the user-facing Markdown docs to the code they describe. Each suite reads a guide, the CLI reference or the README and fails when a named command, default, label or string drifts from the code.

## Overview

`src/docs` holds four `bun:test` suites and no runtime code. Each suite pins one piece of user-facing documentation to the source it describes: the own-answer section of the recommendation-journal guide, the work-intake guide and its CLI reference entry, the Telegram remote-commands section, and the frozen part 1 research directory. A renamed command, a changed default or an edited frozen file makes a test fail instead of letting the docs drift.

## How it works

The module has no layers of its own; each file is a flat `bun:test` suite that resolves the repository root from `import.meta.dir`. `own-answer-docs.test.ts`, `remote-commands-docs.test.ts` and `part1-materials.test.ts` read files with `readFileSync`; `intake-docs.test.ts` reads them with `readFile` from `node:fs/promises`. Suites cut a slice out of a doc before asserting: `own-answer-docs.test.ts` uses its `section()` helper (from one `## ` heading to the next), `intake-docs.test.ts` uses `cliIntakeSection()` for the `## intake` block of the CLI reference, and `remote-commands-docs.test.ts` finds the "### Commands from the topic" section with `indexOf`. Assertions use `toContain`, `toMatch` and `toEqual`.

Where a doc restates a value that the code defines, the suite imports the value: `OWN_ANSWER_BUTTON_LABEL` from `src/remote/protocol`, `COMMAND_DESCRIPTORS` from `src/standard/command-registry`, `findCliEntry` and `findSlashEntry` from `src/standard/help-groups`, `DEFAULT_INTAKE_CONFIG` from `src/intake/config`, `REMOTE_COMMANDS` and `REMOTE_REFUSED` from `src/remote/command-gateway`, and `EXPORT_FIELDS` from `src/decisions/export`. Where the value exists only as source text, the suite reads the file: `intake-docs.test.ts` regex-parses the `SUBCOMMANDS` array out of `src/commands/intake.ts`, and `own-answer-docs.test.ts` reads `src/remote/http-surface.ts` to check that the reply strings the guide quotes are the ones the code sends. `part1-materials.test.ts` hashes `protocol-part2.md` with `createHash("sha256")` and compares it to the pinned `PROTOCOL_V2_SHA256`, so any edit to that file fails on purpose.

Each suite's header comment names a flow: `own-answer-docs.test.ts` is flow 401 AC12, `intake-docs.test.ts` is flow 403 AC22, `remote-commands-docs.test.ts` is flow 387 AC15, and `part1-materials.test.ts` covers flow 402 and, for the files `keryx research sync` writes, flow 404.

## Key concepts

- **Doc contract**: an assertion that a doc states a fact the code defines, such as a default value, a button label, a command name or a route. A failing contract means the doc or the code has to change.
- **Own answer**: the path where a person types a reply to an agent's question instead of pressing an offered button. `own-answer-docs.test.ts` pins the Telegram dock row text `"Свой ответ…"` (constant `DOCK_ROW`), the **Tab** key, and `OWN_ANSWER_BUTTON_LABEL`. It also pins the storage rules the guide must state: a 2000-character cap, a `[truncated: N more characters]` marker, redaction, storage to `journal.md`, the `--json` flag, and own answers printed "in full" in the report. It pins the rule that typed text "never approves anything", so approvals stay button-only.
- **Work intake**: `keryx intake`, documented by `intake-docs.test.ts` against `docs/docs/guides/work-intake.md`. The guide must name every watched source (Issue, Review, CI, Comment, Board) and every button a card offers, by its Russian label — among them "Взять в работу", "Отклонить", "Позже" and "Игнорировать". The suite checks the guide's settings table against the scalar keys of `DEFAULT_INTAKE_CONFIG` (`enabled`, `intervalMinutes`, `cardsPerHour`, `buttonTtlHours`, `laterHours`, `budgetUsd`, `maxSeconds`, `memoryLimitMb`, `rows`, `allowTakeInWork`), plus `repos` and the `quietHours` start/end hours, and checks the guide has no `topic` settings row since `DEFAULT_INTAKE_CONFIG` no longer has one. It stays off until opted in through `.metaproject/data/intake/config.json`.
- **Remote commands**: the slash commands the Telegram gateway allows (`REMOTE_COMMANDS`) and refuses (`REMOTE_REFUSED`). `remote-commands-docs.test.ts` requires every one of them to appear in the "### Commands from the topic" section of the Telegram guide, together with the confirmation rule (Yes / No) and the commands the guide names as deliberately local: `/mcp`, `/guard`, `/route` and `/editguard`.
- **Part 1 materials**: the frozen directory `docs/research/role-blurring-part1`, checked by `part1-materials.test.ts`. It holds exactly the eight pinned `FILES` plus up to three files `keryx research sync` writes (`SYNC_FILES`) and nothing else. `protocol-part2.md` is pinned by SHA-256. Every exported decision row's keys must come from `EXPORT_FIELDS` (pinned to `PINNED_EXPORT_FIELDS`) and never from a forbidden list such as `question`, `answer` and `reason`; rating objects are restricted to `RATING_KEYS`. No file in the directory may contain a forbidden term.

## Main flows

1. **Own-answer docs** (`own-answer-docs.test.ts`). Slices "## Your own answer and a typed reason" out of `docs/docs/guides/recommendation-journal.md` and requires the dock row text, **Tab**, `OWN_ANSWER_BUTTON_LABEL`, the 2000-character rule, `journal.md` and `--json`. Slices the Telegram paragraph in `drive-keryx-remotely.md` and checks it quotes the exact strings `src/remote/http-surface.ts` sends — `Own answer (user <id>, <time>).` and "That question is no longer open, so your reply was not used." — and that the guide names the `prompt-close` route while the CLI reference names `POST /v1/remote/prompt-close` and `POST /v1/remote/prompt`. It checks `/help` through `findCliEntry("decisions")`, the `/decisions` and `/remote-control` slash entries through `findSlashEntry`, and the `decisions answer` / `decisions report` entries in `COMMAND_DESCRIPTORS`.

The part of the guide tested here is found by its `**Questions from the agent, and your own answer.**` opening line.
2. **Intake docs** (`intake-docs.test.ts`). Reads `docs/docs/guides/work-intake.md` and checks its settings table against the scalar keys of `DEFAULT_INTAKE_CONFIG` plus `repos` and `quietHours`, and checks the read-only-guarantee section names the four GitHub event tool names (`gh.issue.assigned`, `gh.pr.review-requested`, `gh.pr.comments`, `gh.run.failed`). It regex-parses the `SUBCOMMANDS` array out of `src/commands/intake.ts` and requires each `keryx intake <sub>` in the `## intake` section of the CLI reference, found with `cliIntakeSection()`. It also checks that `mkdocs.yml`, `docs/docs/index.md`, `README.md` and `CHANGELOG.md` register the guide, and that `docs/docs/commands-by-task.md` lists `keryx intake`.
3. **Remote-command docs** (`remote-commands-docs.test.ts`). Every name in `REMOTE_COMMANDS` and every key of `REMOTE_REFUSED` must appear in the "### Commands from the topic" section of the Telegram guide, alongside the confirmation rule and the deliberately-local commands. The `/remote-control` entry in the CLI reference and the README's remote section must link the `#commands-from-the-topic` anchor.
4. **Part 1 materials** (`part1-materials.test.ts`). Lists `docs/research/role-blurring-part1`, drops `SYNC_FILES`, and requires what's left to equal `FILES`. Hashes `protocol-part2.md` with SHA-256 against `PROTOCOL_V2_SHA256` and checks its first line ends in "версия 2" with version rows for both 1 and 2. Checks `EXPORT_FIELDS` equals `PINNED_EXPORT_FIELDS`, that every exported row's keys are in that list and not in the forbidden-keys list, that string values stay under 80 characters, and that rating objects only use `RATING_KEYS`. Finally it scans every file in the directory for a fixed list of forbidden terms.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/docs/own-answer-docs.test.ts` - imported by 0, imports 3
- `src/docs/intake-docs.test.ts` - imported by 0, imports 1
- `src/docs/part1-materials.test.ts` - imported by 0, imports 1
- `src/docs/remote-commands-docs.test.ts` - imported by 0, imports 1

### Dependency basis

- Production imports only: 6 import(s) from test file(s) (e.g. `src/docs/intake-docs.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 4
- Cross-module imports: 0

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)


## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
