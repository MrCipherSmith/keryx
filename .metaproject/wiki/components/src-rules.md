---
Title: Module src/rules
Version: 1.0.0
Type: component
Status: accepted
Summary: ""
---
```markdown
---
Title: Module src/rules
Version: 1.0.0
Type: component
Status: accepted
Summary: "Bridges project root agent entrypoints (AGENTS.md, CLAUDE.md) with the .metaproject workspace. Syncs entrypoints into imported rules, and optionally distills them into focused rules, skill stubs, or kept sections."
---
# Module src/rules

VerifiedAt: 7d38dba02fad6f8f81d8f244f76b08d0b2f59682
VerifiedScope: sha256:2552a5951a909889b9a7cd736670e8118d71da2dc70317294cabb399ab3cdc95

## Overview

`src/rules` keeps the root agent entrypoints (`CLAUDE.md`, `AGENTS.md`, their local variants and the Claude settings file) in step with `.metaproject/`. It writes the managed `<!-- keryx:index -->` pointer into each entrypoint and mirrors each team entrypoint as an imported rule. It can also split an entrypoint into rules, skills and kept root content, which is called distilling. For export it renders the canonical rules library into a `<!-- keryx:rules -->` block.

## How it works

The module works in four layers.

- **Target model.** `entrypoint-targets.ts` decides where a managed block or Claude hook goes. Each root entry has a runtime (`claude` or `codex`) and a scope (`shared` or `local`). Shared files are `CLAUDE.md` and `AGENTS.md`. Local files are `CLAUDE.local.md` and `AGENTS.override.md`. The settings file is `.claude/settings.json` or `.claude/settings.local.json`. `sharedEntrypointTargets` and `defaultEntrypointTargets` build the two presets. `entrypoint-migration.ts` settles the scope of a legacy entry from git `HEAD`.
- **Sync.** `syncAgentRules` in `agent-entrypoints.ts` builds the import list from the team targets only, so per-developer local files never reach tracked rules. It finds or scaffolds the entrypoints and validates every existing one before writing anything. Then it calls `writeEntrypointBlocks` in `entrypoint-writers.ts` and writes one imported rule per source under `.metaproject/rules/`. Writes go through `writeTextIfChanged` or `writeTextIfMissing`, so unchanged files are left alone.
- **Managed markers.** `managed-index-block.ts` owns the `<!-- keryx:index -->` block, with `stripManagedIndexBlock` and `hasManagedIndexBlock`. `marker-matching.ts` ignores marker lines inside fenced code, so a marker quoted in an example is not treated as a block. `entrypoint-inspection.ts` reports misplaced content and stray rules blocks.
- **Distill and export.** `distillAgentEntrypoints` in `distill.ts` runs sync, strips the index block and any `keryx:rules` or `keryx:instructions` block, and splits the body by heading. It classifies each section as `rule`, `skill` or `root`, and writes the rules and skills. `export-render.ts` (`collectCanonicalRules`, `renderRulesBlockBody`) writes one index line per canonical rule into the `keryx:rules` block. It never copies a rule's body.

## Key concepts

- **Agent entrypoint**: a root Markdown file an agent runtime reads as top-level instructions.
- **Root entry and scope**: a `RootEntrypointEntry` with a runtime, a path and a `shared` or `local` scope. A local Codex entry is an override built from a team file by `renderCodexOverride` in `codex-override.ts`.
- **Managed index block**: the `<!-- keryx:index -->` ... `<!-- /keryx:index -->` region with the pointer to `.metaproject/index.md`. `replaceManagedBlock` and `insertMetaprojectBlockNearTop` write it.
- **Managed rules block**: the `<!-- keryx:rules -->` ... `<!-- /keryx:rules -->` region, filled by `export-render.ts`.
- **Imported rule**: one team entrypoint copied to `.metaproject/rules/<ruleFileNameFor(source)>`, with priority `high`.
- **Distilled rule**: a `rule` section written to `.metaproject/rules/entrypoints/<slug>.md`.
- **Distilled skill**: a `skill` section written to `.metaproject/project-skills/entrypoints/<slug>/SKILL.md`.
- **Root section**: a section classified as `root`. It stays in the entrypoint when `rewriteEntrypoint` rewrites the file.
- **Idempotent write**: `writeTextIfChanged` and `writeTextIfMissing` skip the write when the content is unchanged.

## Main flows

### Flow 1: Sync (`syncAgentRules`)

1. Build the import candidates from the team targets and the manifest sources, and find them in the project root.
2. Scaffold missing defaults unless `createDefault` is false.
3. Check every existing source for unsafe links and stray marker text. A failure stops the sync before any file is written.
4. Create `.metaproject/rules` and `.metaproject/skills/project-rules`, with writes contained against the project root.
5. Write the managed blocks into the root entrypoints, then write one imported rule per source.

### Flow 2: Distill (`distillAgentEntrypoints`)

1. Run sync first.
2. Strip the index block and the other managed blocks, then split the body at headings.
3. Classify each section as `rule`, `skill` or `root`.
4. Write rules to `.metaproject/rules/entrypoints/<slug>.md` and skills to `.metaproject/project-skills/entrypoints/<slug>/SKILL.md`.
5. Rewrite the entrypoint so it keeps the `root` sections and a fresh managed block. Then write `.metaproject/rules/entrypoints/index.md`.

### Flow 3: Managed block upsert (`ensureMetaprojectReference`)

- If `<!-- keryx:index -->` exists, `replaceManagedBlock` replaces the text between the markers.
- If it is absent, `insertMetaprojectBlockNearTop` places the block after any YAML front matter and the first heading.
- `ensureMetaprojectReference` is exported from `agent-entrypoints.ts`, and `distill.ts` imports it.

---

## Reference

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `SyncedAgentRule` | type | Result shape for a synced entrypoint |
| `SyncAgentRulesOptions` | type | Configuration for sync operations |
| `syncAgentRules` | function | Main sync orchestrator |
| `ensureMetaprojectReference` | function | Inject/update managed block |
| `ruleFileNameFor` | function | Derive safe slug from file name |
| `DistilledEntry` | type | Union of rule/skill/root entry |
| `DistillEntrypointsResult` | type | Result shape for distillation |
| `distillAgentEntrypoints` | function | Main distillation orchestrator |
| `hasDistilledEntrypoints` | function | Check if distillation exists |
| `listRootEntrypoints` | function | Enumerate entrypoint files |

### Key files

| File | Imports | Imported by |
|------|---------|-------------|
| `src/rules/agent-entrypoints.ts` | 3 | 4 |
| `src/rules/distill.ts` | 2 | 3 |

### Module relationships

- **Depends on:** `src/lib` (4 imports)
- **Depended on by:** `src/commands` (6 imports)

---

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.0 — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
```
