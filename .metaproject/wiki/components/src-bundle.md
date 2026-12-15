# Module src/bundle

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/bundle` is the portable-bundle core behind `keryx bundle`: it exports Metaproject content into a checksummed bundle, verifies and plans an import against the target scope's files and an applied-state ledger, and applies it with rollback. It groups 30 file(s), exposes 20 public symbol(s), and depends on `src/lib`, `src/contracts` and the agent-platform schemas.

## Overview

`src/bundle` owns the portable bundle format for moving Keryx content (skills, rules, agents, learned patterns, memory entries and hook config) between projects, scopes and machines. It defines the manifest, the content kinds, and the named refusal reasons in `BUNDLE_REFUSAL`, and it runs the export, plan, audit, apply, inspect and uninstall stages behind `keryx bundle`. The module does no CLI rendering: `src/commands/bundle.ts` calls it through the facade in `src/bundle/service.ts`.

## How it works

The module is layered from the format outward. `types.ts` holds the shapes (`BundleManifest`, `BundleContentEntry`, `BUNDLE_SCOPES`, `BUNDLE_CONTENT_KINDS`) and `BUNDLE_FORMAT_VERSION`. `BUNDLE_REFUSAL` lists the named reasons that stages return, so the CLI can render stable messages. `archive.ts` is the container. `buildBundleArchive` writes the bundle, and `openBundle` reads a directory or archive. `manifest.ts` parses and serializes the manifest, and `checksum.ts` provides `sha256Hex`. `paths.ts` normalizes bundle paths, validates them per kind (`validateKindPath`), and maps them to targets (`targetFor`, `scopeRoot`).

`export.ts` builds a bundle with `exportBundle`. It collects the content of each requested kind, validates `hooks.json` and learned-pattern JSON, and refuses an empty bundle with `BUNDLE_REFUSAL.emptyBundle`. For a non-user scope the bundle id is derived from the project's git remote (`git remote get-url origin`). Without a remote, and always for the user scope, it is a digest of the content list (`contentDigestBundleId`).

`plan.ts` holds `planBundleImport`, the core of import. It calls `verifyBundle` first and stops on any checksum failure. It then applies per-entry policy: scope mismatch, the hook opt-in (`allowHooks`), and learned-pattern rules. Each entry is bucketed as `new`, `identical`, `update` or `conflict`, by comparing the incoming, on-disk and ledger hashes. Ownership is checked against the ledger record's `bundleId` and `sourceProject`. `audit.ts` holds `auditBundlePlan`, which stages the bytes that would be written and runs `runHarnessAudit` (from `src/security/service`) on the `imported-bundles` surface. A failing audit gate refuses the import. `apply.ts` holds `applyBundlePlan`. It re-checks each target's sha256 before writing, writes entries through `writeContained`, records ownership in the applied-state ledger (`applied-state.ts`), and rolls back files, directories and any created `.gitignore` if a write or the ledger update fails.

`inspect.ts` (`inspectBundle`) runs the same plan to preview the buckets and writes nothing. `uninstall.ts` (`uninstallBundle`) removes only the files the ledger records for the given `bundleId` whose current sha256 still matches. A file the user has changed is kept and reported with reason `user-modified`. `service.ts` re-exports these stages.

## Key concepts

- **Bundle and manifest.** A `BundleManifest` carries `formatVersion` (`BUNDLE_FORMAT_VERSION`, `1.0.0`), a `bundleId`, `provenance` (`sourceScope`, and `sourceProject` when set), and the `contents` list. Each content entry has a path, kind, scope, sha256 and size.
- **Scope.** One of `BUNDLE_SCOPES`: `project`, `team` or `user`. `scopeRoot` gives the root for each scope.
- **Content kinds.** One of `BUNDLE_CONTENT_KINDS`, including `skill`, `rule`, `agent`, `learned-pattern`, `memory-entry` and `hook-config`. Each kind has its own path rules in `validateKindPath`.
- **Applied-state ledger.** A per-scope record of what each bundle wrote, read and written by `readAppliedState` and `writeAppliedState` in `applied-state.ts`. Ownership comes from this ledger, not from the file alone.
- **Plan bucket and conflict reason.** `PlanBucket` is `new`, `identical`, `update` or `conflict`. A conflict has a `PlanConflictReason`: `user-modified`, `unmanaged-differs` or `owned-by-other-bundle`.
- **Learned-pattern candidate.** `rewriteLearnedPatternCandidate` in `plan.ts` sets an imported learned pattern to `status: "candidate"`, gives it a new TTL, caps its confidence at `SEED_MODEL_BACKED` (imported from `src/learning/confidence`), and records the import in `provenance.importedFrom`.
- **Trust on first use.** `sourceProject` only guards against accidental collisions between unrelated projects. The comments in `plan.ts` do not treat it as a security boundary.

`sourceProject` is a trust-on-first-use signal, not a forgery barrier. The comments in `plan.ts` say it only guards against accidental collisions between unrelated projects.

## Main flows

1. **Export (`exportBundle` in `export.ts`).** It collects the content of the requested kinds from the scope root, validates each file against its kind's rules, and refuses the whole export if any entry fails. An empty result is refused with `BUNDLE_REFUSAL.emptyBundle`. The bundle id is set as described under How it works, and the manifest is serialized with `serializeManifest`.
2. **Import: plan, audit, apply.** `openBundle` loads the source. `planBundleImport` (`plan.ts`) calls `verifyBundle` and then buckets each entry. `auditBundlePlan` (`audit.ts`) audits the planned writes. `applyBundlePlan` (`apply.ts`) writes only the entries bucketed `new`, `update`, or a forced `conflict`, and records ownership in the ledger. An `identical` entry is written to the ledger only when that bundle already owns it.
3. **Learned-pattern import.** `rewriteLearnedPatternCandidate` (`plan.ts`) produces the candidate bytes, and the plan compares them with the file on disk using `learnedPatternEqualModuloTtl`. That comparison ignores the `ttl.expiresAt` and `importedAt` fields, so re-importing the same pattern on a later day reports `identical` instead of `update`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `PlanBucket`
- `PlanConflictReason`
- `PlanEntry`
- `BundlePlan`
- `PlanBundleImportOptions`
- `planBundleImport`
- `BUNDLE_FORMAT_VERSION`
- `BUNDLE_CONTENT_KINDS`
- `BUNDLE_SCOPES`
- `BUNDLE_REFUSAL`
- `sha256Hex`
- `normalizeBundlePath`
- `validateKindPath`
- `targetFor`
- `scopeRoot`
- `buildBundleArchive`
- `openBundle`
- `parseManifest`
- `serializeManifest`
- `exportBundle`

### Key files

- `src/bundle/plan.ts` - imported by 8, imports 14
- `src/bundle/service.ts` - imported by 3, imports 14
- `src/bundle/export.ts` - imported by 6, imports 10
- `src/bundle/types.ts` - imported by 15, imports 0
- `src/bundle/archive.ts` - imported by 12, imports 1
- `src/bundle/apply.ts` - imported by 3, imports 9

### Depends on

- `src/lib` - 11 import(s)
- `docs/requirements/keryx-agent-platform-expansion/schemas` - 5 import(s)
- `src/contracts` - 3 import(s)
- `src/agents` - 2 import(s)
- `src/memory` - 2 import(s)
- `src/gdskills/governance` - 2 import(s)

### Depended on by

- `src/commands` - 1 import(s)
- `src/gdskills/governance` - 1 import(s)

### Dependency basis

- Production imports only: 7 import(s) from test file(s) (e.g. `src/bundle/audit.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 30
- Cross-module imports: 29

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/contracts](src-contracts.md)
- [Module src/agents](src-agents.md)
- [Module src/memory](src-memory.md)
- [Module src/gdskills/governance](src-gdskills-governance.md)
- [Module src/commands](src-commands.md)
- `docs/requirements/keryx-agent-platform-expansion/schemas` (no wiki page)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
