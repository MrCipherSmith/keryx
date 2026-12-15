---
Title: Module src/capability
Version: 1.1.2
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:2d4442e8db77c8da1d67434888d3a8ef81383d8a6d196f049588e78e320e9a85
Summary: "`src/capability` groups 10 file(s). Depends on `src/lib`, `src/commands`, `src/assets`. Exposes 10 public symbol(s)."
---

# Module src/capability

## Summary

`src/capability` groups 10 file(s). Depends on `src/lib`, `src/commands`, `src/assets`. Exposes 10 public symbol(s).

## Overview

`src/capability` is the opt-in seam that lets a keryx feature depend on an optional npm module or a verified asset without breaking its deterministic path. A capability is off until `metaproject.json` enables it. When any gate fails, the caller gets `null` and at most one stderr warning, never an exception. The module also holds the warn-once guard, the init/update wiring for manifest entries, the shipped `CAPABILITY_REGISTRY`, and `external-agents.ts`, the first real capability. `seam.ts` imports only shared libs and the asset resolver, and loads an optional dependency only inside `resolveCapability`.

## How it works

The module is layered from dependency-free primitives up to command wiring.

`warn-once.ts` keeps a process-scoped `Set`. `warnOnce(key, message)` writes one stderr line per key, and `warnCapabilityDegraded(id, reason)` uses the key `capability:<id>`, so a capability resolved from many call sites warns once. `hasWarned` and `resetWarnOnce` exist for diagnostics and test isolation.

`seam.ts` defines `CapabilitySpec`, `CapabilityAdapter` and `CapabilityLoadContext`. `resolveCapability` runs four gates in order: the manifest enables the id (`isCapabilityEnabled`), the optional dependency imports, the asset resolves and verifies through `loadAssetsLock`, `registryFromLock` and `resolveAsset`, and the built adapter's `isAvailable()` returns true. A disabled capability returns `null` silently. A failure after that point warns once. An outer try/catch ensures the function never throws. `runCapabilityOrFallback` runs `adapter.run()` and calls the caller's fallback when the adapter is `null` or `run()` throws.

`wiring.ts` is the write side. It defines `CapabilityDescriptor` (id, flag, module, kind, and optional dependency, asset, config and defaults) and the enriched `CapabilityManifestEntry`. It also provides `parseCapabilitySelections`, `upsertModuleCapability`, `reconcileManifestCapability`, `deepMerge`, `defaultCapabilityConfig`, `loadCapabilityConfig` and `renderCapabilityConfig`.

`registry.ts` holds `CAPABILITY_REGISTRY`, which currently contains only `EXTERNAL_AGENTS_CAPABILITY_DESCRIPTOR`. It connects the registry to `init` through `registerCapabilitiesFromArgs` and `applyCapabilitySelections`, and to `update` through `reconcileCapabilitiesOnUpdate`. Writes go through `writeContained`. `REFERENCE_CAPABILITY_DESCRIPTOR` is a non-shipping fixture for tests.

`reference.ts` is a throwaway capability (`REFERENCE_CAPABILITY_ID` is `gdref.transform`) that exercises the seam end to end. Its `referenceFallback` upper-cases text and its adapter reverses it, so a test can tell which path ran.

`external-agents.ts` is the first shipped capability. Its descriptor (`EXTERNAL_AGENTS_CAPABILITY_ID` is `gdskills.external-agents`, kind `ceiling`) declares no dependency, asset or config, because its settings are user-global and are read by `loadExternalAgentsConfig`. `resolveExternalAgentsCapability` applies a fixed order: hard disable on a remote transport (`detectTransport`) or under CI (`detectCi`), then the user-global `enabled` switch, then the project manifest state from `manifestCapabilityState`. `checkExternalAgentVendorGates` adds the block-list and one-time consent gates that `agentRequiresConsent` and `hasRecordedConsent` decide.

## Key concepts

- **Ceiling and floor** – A manifest `capabilities[]` entry is a floor when it is a bare string (advertised, never enabled) and a ceiling when it is an object `{ id, enabled, ... }`. Only a ceiling with `enabled: true` activates, and new ceilings default off.
- **CapabilityDescriptor** – The static record a block adds to `CAPABILITY_REGISTRY`. The `flag` stem yields `--<flag>` and `--no-<flag>`; `module` names the owning manifest module.
- **CapabilitySpec** – The runtime counterpart: an `id`, an optional `optionalDependency` and `asset`, and a `load(ctx)` factory that builds the adapter.
- **CapabilityAdapter** – `id`, `isAvailable()` and `run(input)`. `run` is called only after `isAvailable()` resolved true.
- **CapabilityLoadContext** – The `{ dep, asset }` pair passed to `load`: the imported module (or `undefined`) and the verified asset path (or `null`).
- **Warn-once** – The guard that limits a degradation warning per capability id to one stderr line per process.
- **Transport** – `ExternalTransport` is `local` or `remote`. `KERYX_TRANSPORT` selects it, values in `LOCAL_TRANSPORT_MARKERS` mean local, and an unknown value counts as remote.
- **ManifestCapabilityState** – `enabled`, `disabled`, `unlisted` or `no-manifest`. It lets external-agents tell a missing workspace from one that has not opted in, which `isCapabilityEnabled` cannot.

## Main flows

### 1. Runtime resolution (seam.ts, warn-once.ts, src/assets)

A caller passes a `CapabilitySpec` to `resolveCapability(cwd, spec)`. `isCapabilityEnabled` reads `.metaproject/metaproject.json` and returns `null` at once, with no import and no warning, when the entry is absent or disabled. If the spec names an `optionalDependency`, it is imported lazily, and a failure calls `warnCapabilityDegraded` and returns `null`. If it names an `asset`, `resolveAsset` must succeed, or the same warning fires. `spec.load` builds the adapter and `isAvailable()` is called inside a try/catch, where a throw or a false result warns and returns `null`. The caller then uses `runCapabilityOrFallback`, which falls back if `run()` throws. `golden-rule.test.ts` covers these transitions.

### 2. Opt-in at `keryx init` (registry.ts, wiring.ts)

`init` passes its raw args to `registerCapabilitiesFromArgs`. `parseCapabilitySelections` emits a selection for each registry descriptor whose `--<flag>` or `--no-<flag>` appears, and `--no-` wins when both are present. `applyCapabilitySelections` returns early when there are no selections or no manifest. Otherwise it calls `reconcileManifestCapability`, which upserts the entry into the owning module's `capabilities[]` and skips a module that is absent. When the descriptor has a `config` path, it writes `renderCapabilityConfig` output, then rewrites `metaproject.json` with `writeContained`. `external-agents` has no `config`, so only the manifest changes.

### 3. Reconciliation at `keryx update` (registry.ts, wiring.ts)

`reconcileCapabilitiesOnUpdate` walks the registry. For each descriptor it reads the current state with `capabilityCurrentlyEnabled`, so an operator's choice survives, and calls `reconcileManifestCapability`. A newly registered capability is therefore added with `enabled: false`. If the descriptor has a `config` file that is missing, `loadCapabilityConfig` builds it from the defaults and writes it.

### 4. Gating an external agent dispatch (external-agents.ts)

`resolveExternalAgentsCapability` refuses on a remote transport or when `detectCi` finds a CI variable such as `CI` or `GITHUB_ACTIONS`. It then loads the config, refuses with `ENABLE_HINT` when `enabled` is false, and consults the manifest only if one exists. A `disabled` entry refuses, and an `unlisted` one refuses unless `defaultOn` implied the switch. Every refusal carries a named reason, and a success returns the `ExternalAgentsConfig`.

---

<!-- keryx:reference:begin v=1 hash=b4ef4606160354a3e322eee7dccd959b98963f07d003108b501bf0d3394f1646 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `EXTERNAL_AGENTS_CAPABILITY_ID`
- `EXTERNAL_AGENTS_CAPABILITY_DESCRIPTOR`
- `ExternalAgentConfig` (interface)
- `ExternalAgentConsentRecord` (interface)
- `ExternalAgentsConfig` (interface)
- `DEFAULT_AGENT_CONFIG`
- `EXTERNAL_AGENTS_DEFAULTS`
- `EXTERNAL_AGENTS_REQUIRING_CONSENT`
- `agentRequiresConsent` (function)
- `hasRecordedConsent` (function)
- `parseExternalAgentsConfig` (function)
- `loadExternalAgentsConfig` (function)
- `agentConfig` (function)
- `recordExternalAgentConsent` (function)
- `ENABLE_HINT`
- `VendorGateRefusal` (interface)
- `checkExternalAgentVendorGates` (function)
- `ExternalTransport`
- `ENV_KERYX_TRANSPORT`
- `LOCAL_TRANSPORT_MARKERS`

### Key files

- `src/capability/external-agents.ts` - imported by 17, imports 6
- `src/capability/seam.ts` - imported by 15, imports 5
- `src/capability/warn-once.ts` - imported by 14, imports 0
- `src/capability/registry.ts` - imported by 5, imports 4
- `src/capability/golden-rule.test.ts` - imported by 0, imports 7
- `src/capability/wiring.ts` - imported by 3, imports 2

### Depends on

- `src/lib` - 11 import(s)
- `src/assets` - 2 import(s)

### Depended on by

- `src/commands` - 4 import(s)
- `src/gdgraph/treesitter` - 2 import(s)
- `src/tui` - 2 import(s)
- `src/bus` - 1 import(s)
- `src/gdgraph` - 1 import(s)
- `src/harness/external` - 1 import(s)

### Dependency basis

- Production imports only: 24 import(s) from test file(s) (e.g. `src/capability/external-agents.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 14
- Cross-module imports: 13
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/assets](src-assets.md)
- [Module src/gdgraph](src-gdgraph.md)
- [Module src/memory/embedding](src-memory-embedding.md)
- [Module src/memory](src-memory.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/security/detect/injection](src-security-detect-injection.md)

## Changelog

- 1.1.2 - Reference refreshed from the code graph (1675e433).
- 1.1.1 - Reference refreshed from the code graph (4e80355f).
- 1.1.0 - Prose expanded to cover `external-agents.ts` (the first concrete capability) and `golden-rule.test.ts` (seam invariant tests); flows updated to reflect a non-empty registry.
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose sections enriched by gdwiki agent; Status set to accepted.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
