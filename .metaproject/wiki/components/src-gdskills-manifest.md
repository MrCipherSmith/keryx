# Module src/gdskills/manifest

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/gdskills/manifest` is the manifest-driven install path for bundled skills and rules: it validates the bundled install manifest, plans which files to write for a harness target, applies that plan with drift-safe writes, and records per-target install state.

## Overview

This module owns the install manifest model for bundled skills and rules. It loads `src/gdskills/bundled/install-manifest.json`, validates it, and turns a profile plus `--with` and `--without` flags into a deterministic install plan. It writes the planned files and keeps a per-target record of what it wrote in `.metaproject/data/skills/install-state/<target>.json`. `doctor.ts` and `uninstall.ts` use that record to check and remove what was installed.

## How it works

The module has three layers, one per stage of an install, plus a state file.

`manifest.ts` holds the types (`InstallManifest`, `ManifestProfile`, `ManifestComponent`, `ManifestModule`, `HarnessId`), manifest validation (`validateInstallManifest`, `parseInstallManifest`, `loadBundledManifest`), and path resolution. `defaultBundledSourceRoot` finds the bundled tree whether the code runs from the source tree or from the flat packaged `dist/cli.js` layout.

`plan.ts` does selection and lookup and writes nothing. `planInstall` accepts only the targets in `SUPPORTED_TARGETS` (`claude` and `keryx-shell`). It resolves a profile to components and modules, including `--with` and `--without`, and resolves each module's `paths` with `resolveGlobs` in `glob.ts`, a hand-rolled resolver that supports `*` and `**`. `destinationFor` maps each source to its destination, and `installedSha256` (`content.ts`) hashes the bytes as they will be written. Problems are collected into `InstallPlan.errors`. Two sources that write the same destination are a collision, and a `hook-runtime` module is an error in the plan.

`apply.ts` executes a plan. `applyInstall` refuses a plan that has errors, and it refuses when the prior install state is unreadable. It checks recorded paths with `resolveContainedPath`. An existing file that is unrecorded, or whose hash has drifted, is skipped unless `force` is set. Written files go through `writeContained` with `installedContent` applied, and `writeSkillsInstallState` then records the result.

`state.ts` owns the state file. `skillsInstallStatePath` builds its path, `readSkillsInstallState` returns only schema-valid state, and `skillsInstallStateIsUnreadable` tells a corrupt file apart from one that does not exist yet. `resolveContainedPath` rejects absolute paths, `..` segments, backslashes, paths outside the destination roots, and paths that pass through a symlink. `index.ts` re-exports these, along with `doctor` and `uninstall`.

## Key concepts

- **Profile** (`ManifestProfile`): a named selection of `modules` and `components`. A profile with `stackDetectionAware` gates its components by stack detection.
- **Component** (`ManifestComponent`): a family-tagged group of modules, with optional `detectionMarkers`.
- **Module** (`ManifestModule`): a unit of content with a `kind`, `paths`, `targets`, `dependencies`, `defaultInstall`, `cost` and `stability`. The `kind` is one of `rule`, `skill`, `agent-ref`, `hook-runtime`, `schema` or `doc`.
- **defaultInstall**: a module listed directly in the profile always installs. A module that comes from a component installs only when `defaultInstall` is true, when it, or its component, was named by `--with`, or when another selected module depends on it.
- **Harness target** (`HarnessId`): the harness a plan is for. The plan accepts only `SUPPORTED_TARGETS`.
- **Install state** (`InstallState`, `InstalledModuleRecord`): the per-target record of installed modules, with each written path and its sha256. Drift detection and the doctor and uninstall checks rely on it.
- **Doctor status** (`DoctorStatus`): each recorded entry is reported as `ok`, `drifted`, `missing` or `orphaned`.

## Main flows

1. **Plan.** `loadBundledManifest()` returns the validated manifest. `planInstall({ manifest, profileId, with, without, target, stack, repoRoot })` checks the target and selects modules. Each module's `paths` are resolved to files by `resolveGlobs`, each source is mapped by `destinationFor`, and each file is hashed with `installedSha256`. A collision check rejects two sources with the same destination. The result is an `InstallPlan`, and `ok` is false when it has errors.

2. **Apply.** `applyInstall(plan, destRoot, { sourceRoot })` refuses a plan with errors, a corrupt prior state, or a recorded path that fails `resolveContainedPath`. For each planned file, an existing file that is unrecorded or drifted is skipped unless `force` is set. Otherwise the file is written with `installedContent` applied, and `writeSkillsInstallState` records the module.

3. **State read.** `readSkillsInstallState` and `skillsInstallStateIsUnreadable` read `<target>.json` through the schema check. A missing file means nothing is recorded yet, which is normal. A corrupt file is reported as a problem, and apply relies on that difference.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/gdskills/manifest/state.ts` - imported by 6, imports 5
- `src/gdskills/manifest/plan.ts` - imported by 6, imports 4
- `src/gdskills/manifest/apply-doctor-uninstall.test.ts` - imported by 0, imports 8
- `src/gdskills/manifest/manifest.ts` - imported by 6, imports 2
- `src/gdskills/manifest/index.ts` - imported by 1, imports 6
- `src/gdskills/manifest/apply.ts` - imported by 2, imports 4

### Depends on

- `src/lib` - 8 import(s)
- `src/integrations` - 3 import(s)
- `docs/requirements/keryx-agent-platform-expansion/schemas` - 2 import(s)
- `src/contracts` - 2 import(s)

### Depended on by

- `src/commands` - 1 import(s)

### Dependency basis

- Production imports only: 4 import(s) from test file(s) (e.g. `src/gdskills/manifest/apply-doctor-uninstall.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/gdskills/manifest/index.ts`

### Graph signals

- Files: 12
- Cross-module imports: 15

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/integrations](src-integrations.md)
- [Module src/contracts](src-contracts.md)
- [Module src/commands](src-commands.md)
- `docs/requirements/keryx-agent-platform-expansion/schemas` (no wiki page)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
