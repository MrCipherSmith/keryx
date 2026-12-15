# Module src/integrations

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/integrations` is the host-harness registry: it declares which keryx hook surfaces each coding agent or IDE supports, and installs, removes and health-checks them inside that harness's own config. It groups 35 file(s) and depends on `src/lib`, `src/rules` and `src/agents`.

## Overview

`src/integrations` owns how keryx wires itself into the coding agents and IDEs it runs alongside. It holds one registry of harness adapters (`HARNESS_ADAPTERS` in `registry.ts`), each listing the surfaces that harness supports, and the installer that writes, removes and checks those surfaces. Code outside the directory imports through `service.ts`, the public door, rather than the internals.

## How it works

`types.ts` is vocabulary only: `SurfaceAdapter`, `SurfaceFlag`, `HarnessAdapter`, `DecisionCodec`, and the `SUBSYSTEM_*` constants. A surface is installed in one of three ways. JSON surfaces implement `merge` and `strip` against a settings file. Non-JSON surfaces implement `customInstall` and `customUninstall`, as the markdown-block instruction surfaces do. Surfaces whose `adapterKind` is `policy-travels-with-agent` have nothing to write.

`registry.ts` is the single list. `HARNESS_ADAPTERS` gives each harness its surfaces. `getHarnessAdapter` and `surfacesOf` read the same array, and `SETTINGS_FILE_OWNERS` is derived from it. `assertRegistryCoherent()` throws when a surface id repeats within one adapter, or when two adapters register the same surface id on the same settings file. It also checks the top-level keys that surfaces declare on a shared file.

Each settings file has one writer. `createSettingsFileOwner` in `settings-file.ts` applies the requested surfaces' `merge` or `strip` to a clone, and `installSurfaces` and `uninstallSurfaces` write through it. `settings-json.ts` holds the shared walkers: the `_keryxManaged` sentinel (`MANAGED_KEY`), the `hooks` object helpers, and `mergeIntoHookArray`, which also writes `unmigratedHooks` for a legacy `hooks` array so that the user's entries are kept.

`installer.ts` orchestrates one runtime at a time. `installIntegration` chooses the surfaces with `resolveSurfaceSelection`, groups them by target file, and runs a preflight that writes nothing. It applies each owner to a copy of its file and runs `customInstallDryRun` on each custom surface. Only when every target passes does it write, and then `recordSurfaceInstalled` (`install-state.ts`) records each surface that wrote a file.

Claude's settings file is chosen per project. `decideClaudeSettingsTarget` (`claude-settings-migration.ts`) settles the local or shared file, and it is called by `init` and `update`. `moveClaudeSettingsHooks` then writes the managed groups into the chosen file before removing them from the other.

`codecs.ts` holds the per-harness payload parsers and the `DecisionCodec` values. `EXIT_CODE_DECISION_CODEC` signals refuse by exit code 2 and is used by the exit-code harnesses. `CURSOR_DECISION_CODEC`, `ANTIGRAVITY_DECISION_CODEC` and `COPILOT_DECISION_CODEC` signal through stdout JSON.

## Key concepts

- **Harness adapter** (`HarnessAdapter`): one coding agent or IDE, with an `id`, a `confidence` of `verified` or `experimental`, an `adapterKind`, its surfaces, its unsupported flags and its `decisionCodec`.
- **Surface** (`SurfaceAdapter`) and **surface flag** (`SurfaceFlag`): one capability a harness can have. The flag is the name a user selects, such as `block` or `inject-context`. The `subsystem` groups surfaces by owner, for example `ctx-guard`, `orient`, `security`, `instructions`, `agents`, `shell-hooks`, `rules-export` or `learning`.
- **Sentinel and `_keryxManaged`**: every keryx-written group carries its surface's sentinel, such as `AGENT_HOOKS_SENTINEL` or `CTX_HOOK_SENTINEL`. Install is idempotent, and uninstall removes only keryx's own groups.
- **Settings-file owner** (`SettingsFileOwner`): the single writer for one settings path, so two surfaces never overwrite each other's JSON.
- **Surface slot** (`SurfaceSlot`): declares a top-level key a surface touches and whether that surface owns it.
- **Decision codec** (`DecisionCodec`): how a runtime signals refuse or allow. It is either the exit-code codec or one of the stdout-JSON codecs.
- **Install state**: a per-runtime record of each surface that wrote a file, with a sha256 for that file. `doctor` compares it with the live file to report drift.

## Main flows

1. **Install.** `installIntegration` in `installer.ts` calls `resolveSurfaceSelection` and partitions the surfaces by target file. The preflight applies every owner and runs `customInstallDryRun` on every custom surface, without writing. If any check fails, every selected surface comes back `failed` and nothing is written. Otherwise `installSurfaces` writes each settings file, the custom installs run, and `recordSurfaceInstalled` is called for each surface that wrote a file.

2. **Uninstall.** `uninstallIntegration` checks whether each surface is present with `wasSurfaceInstalled`. A surface that was never installed is reported as nothing to remove. `uninstallSurfaces` strips the settings groups, and `recordSurfaceUninstalled` runs only for surfaces that were actually removed.

3. **Doctor.** `doctorIntegration` runs `liveStatusOf` for each surface, which validates the settings file or probes non-JSON surfaces. It then compares the result with the install-state record. A recorded surface that is not valid is reported as drift, and so is a recorded file whose sha256 has changed (`shaDriftedSinceInstall`).

4. **Claude settings move.** During `keryx init` and `keryx update`, `decideClaudeSettingsTarget` settles the Claude settings scope. `moveClaudeSettingsHooks` then writes the managed groups to the chosen file and skips the move with a notice when the result would not validate.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/integrations/service.ts` - imported by 15, imports 16
- `src/integrations/types.ts` - imported by 24, imports 0
- `src/integrations/registry.ts` - imported by 15, imports 8
- `src/integrations/settings-json.ts` - imported by 13, imports 3
- `src/integrations/claude-settings-migration.ts` - imported by 3, imports 12
- `src/integrations/installer.ts` - imported by 9, imports 6

### Depends on

- `src/lib` - 25 import(s)
- `src/rules` - 12 import(s)
- `src/agents` - 3 import(s)
- `docs/requirements/keryx-agent-platform-expansion/schemas` - 1 import(s)
- `src/contracts` - 1 import(s)

### Depended on by

- `src/commands` - 6 import(s)
- `src/ctx` - 4 import(s)
- `src/rules` - 4 import(s)
- `src/gdskills/manifest` - 3 import(s)
- `src/agents` - 2 import(s)
- `src/bundle` - 1 import(s)

### Dependency basis

- Production imports only: 30 import(s) from test file(s) (e.g. `src/agents/export.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/integrations/index.ts`

### Graph signals

- Files: 35
- Cross-module imports: 42

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/rules](src-rules.md)
- [Module src/agents](src-agents.md)
- [Module src/contracts](src-contracts.md)
- [Module src/commands](src-commands.md)
- [Module src/ctx](src-ctx.md)
- [Module src/gdskills/manifest](src-gdskills-manifest.md)
- [Module src/bundle](src-bundle.md)
- `docs/requirements/keryx-agent-platform-expansion/schemas` (no wiki page)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
