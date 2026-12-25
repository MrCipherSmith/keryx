# Implementation Plan

## Approach

Four changes, each reusing what exists. No second importer: the overlay command goes through the same security gate, containment checks, header stamping and registries as `keryx skills import`.

### A. Shell sees project skills (D9)

`walkSkillCatalog` in `src/harness/tool/metaproject-adapter.ts` walks two roots with the same containment rules: `.metaproject/skills/gdskills/` and `.metaproject/project-skills/`. For a project skill the category is its module. Each entry carries `source: "bundled" | "project"`. A bare name that exists in both resolves to the bundled skill (D1); the project one is loaded by its path. Each root is confined to itself. Tool descriptions, the empty-list text and the result schema follow.

### B. `keryx update` keeps an edited bundled skill (D10)

`src/gdskills/install.ts` already does this for stack rules (`preserveEditedStackRules`, `stack-rules-installed.json`). The same mechanism covers bundled skills and `skills/gdskills/shared`: a record of the hashes keryx wrote, a backup under `.metaproject/data/gdskills/skill-backups/` that never overwrites an earlier backup, one warning per edited skill saying where project additions belong.

A project upgraded from an older release has no record, so an older keryx version cannot be told from a hand edit. In that one run every differing file is backed up and ONE line reports the count and the directory; it does not claim they were edited.

Rejected: shipping a table of hashes of every earlier release. It grows with each release and answers a question that arises once per project.

### C. State of the installed copy (D4 vocabulary, without the Hub)

New field on a project reviewer in `src/review/reviewers.ts`: `copyState: "local" | "unmodified" | "modified"`, and `accepted: null` (operator decision 2026-12-24: no Hub, so no acceptance is claimed). `drift` keeps its meaning (the source moved on).

`modified` is decided without new state on disk: strip the import header and compare the hash of the rest with the recorded `Origin Hash`. A package listed in the overlay record (D below) is compared with the hashes written there, all its files included; that also covers text the security gate redacted. The logic lives in a gdskills module, because gdskills must not import review.

### D. Whole overlay: `keryx skills overlay install|update`

- `keryx skills overlay install --from <dir|git-url> [--ref <ref>] [--path <dir>] [--dry-run] [--force] [--allow-flagged] [--json]`
- `keryx skills overlay update [--from …] [--ref …] [--path …] [--dry-run] [--force] [--allow-flagged] [--json]`

Source layouts: the metaproject layout (`project-skills/<module>/<name>/` and `rules/project/`, at the root or under `.metaproject/`), and the flat layout `skills/<name>/` with `rules/` beside it, whose module comes from the skill's category as in `skills import`.

Repository source: a shallow clone into a temporary directory with hooks off and only https, ssh and file transports, removed afterwards. The resolved commit is recorded. Credentials are git's own; a URL with embedded credentials is refused so that none reaches the record.

Record: `.metaproject/project-skills/overlay.json` (committed with the packages): source, ref, commit, and for each package and rule the hash of every file as written. One overlay per project; `install` from another source is refused and points at `update --from`.

Rules on every write:

| installed file | source has it, same | source has it, changed | source dropped it |
|---|---|---|---|
| absent | install | install | - |
| as recorded (unmodified) | nothing | replace | remove |
| edited locally | keep, report | keep, report `modified`; `--force` replaces | keep, report `orphaned` |
| not from the overlay (local) | adopt when identical | keep, report `local`; `--force` replaces | - |

- `keryx skills verify` rewrites header lines of an installed SKILL.md, so the recorded hash of a SKILL.md is the hash of its text without the import header; other files are hashed as written.
- A package is one unit: when any of its files is edited, none of it is replaced.
- A name of a bundled skill is refused, and `--force` does not change that (D1).
- Everything is decided before the first write; a security refusal of a package withholds the whole package and the run exits 1.
- Files other than `SKILL.md` are copied too (templates, schemas, references). Non-UTF-8 files and symlinks are skipped and reported.

### State x event matrix

The overlay table above is the matrix for the only stateful surface. No UI in scope.

## Tasks order

A, B and C touch different files and run in parallel. D needs C. Docs follow D. The end-to-end check runs last on a real temporary project through `bun src/cli.ts`, because the keryx on PATH is an older build.

## Risks

- `import-skills.ts` is 2,430 lines; the overlay goes into its own module and reuses exported functions rather than growing it.
- `project-skills/overlay.json` sits beside module directories: every reader that lists `project-skills` must ignore a file.
- The first `keryx update` after this release writes backups once for a project on an older version.
