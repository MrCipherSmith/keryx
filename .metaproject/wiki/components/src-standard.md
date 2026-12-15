---
Title: Module src/standard
Version: 1.0.1
Type: component
Status: accepted
Summary: "Implements the Metaproject Standard (v0.1.0): validates workspace conformance, evaluates capability profiles, and provides a machine-readable discovery surface."
---
# Module src/standard

VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df  
VerifiedScope: sha256:1e60f5ac7a644f48352f7f476b84d5fc16da0414043f050119a4d922f4e98f24

## Summary

`src/standard` implements the Metaproject Standard (v0.1.0). It validates a workspace against the standard, evaluates its capability profiles, and prepares machine-readable information for tools and AI agents.

The module depends on `src/lib` and `src/commands`. Command handlers and the MCP server consume its structured results; output formatting and printing are handled by their callers.

## Overview

`src/standard` is the reference implementation of the Metaproject Standard. `STANDARD_VERSION` is `"0.1.0"`, declared in `profiles.ts`. The module checks a workspace against the standard, works out which capability profiles the workspace satisfies, reads the capabilities declared in `metaproject.json`, and renders the `llms.txt` discovery file. Command handlers call it through `service.ts` and do their own printing.

## How it works

- **`types.ts`** holds the shared shapes: `ProfileName` and `PROFILE_NAMES`, `MetaprojectManifest`, `ProfileEvaluation`, `CapabilitiesReport` and `ModuleCapability`.
- **`profiles.ts`** derives and checks profiles. `computeProfiles` turns the enabled module keys into the profiles a new manifest should declare. `minimal` is always included. `agent` is included when a module in `AGENT_MODULES` (`gdgraph`, `gdctx`, `gdskills`, `gdwiki`, `memory`) is enabled. `ci` is included for a module in `CI_MODULES` (`health`, `testing`), and `full` when both hold. `evaluateProfiles` checks the disk, not the manifest's module list. `minimal` needs `index.md`, `README.md` and `metaproject.json`, plus the `modules`, `rules`, `skills` and `data` directories. `agent` also needs an enabled agent module, a root entrypoint that links `.metaproject/index.md` (`namedEntrypoints`, `rootEntrypointLinksIndex`), and `rules/`. `ci` needs an enabled CI module with a `data/<module>/artifacts` directory. The result lists declared profiles that are not met (`unsatisfiedDeclared`) and met profiles that are not declared (`undeclaredSatisfied`).
- **`validate.ts`** runs `validateWorkspace`. It checks `metaproject.json` against `MANIFEST_TOP_LEVEL_SCHEMA`, and each enabled module entry against `MODULE_SCHEMA` from `schemas.ts`, with the small schema walker `validateAgainstSchema`. It then runs structural checks: required paths, module manifest files, root entrypoint links, and any mismatch between declared and satisfied profiles.
- **`capabilities.ts`** has `extractCapabilities`. It reads only the manifest in memory, and returns each module's `enabled` flag and capability ids. `capabilityId` accepts both a bare string and an object with an `id`.
- **`emit-llms.ts`** renders `llms.txt`. `renderLlms` is a pure function of the manifest and the artifact paths. It writes a title, a summary, a Modules section for enabled modules, and a Generated artifacts section. `emitLlms` walks `.metaproject/data` for artifact files and leaves out local gdctx summaries, then returns the path and content. `validateLlms` checks the basic shape of the output.
- **`service.ts`** is the facade. `runValidate` and `runDoctor` both call `validateWorkspace`. `runCapabilities` combines `extractCapabilities` with `evaluateProfiles`.

## Key concepts

- **`ProfileName` / `PROFILE_NAMES`**: the four standard profiles, `minimal`, `agent`, `ci` and `full`.
- **`AGENT_MODULES` / `CI_MODULES`**: the module keys that make a workspace agent-capable or CI-reporting. They live in `profiles.ts`.
- **`ProfileEvaluation`**: the declared and satisfied profiles, with `unsatisfiedDeclared` and `undeclaredSatisfied`.
- **`CapabilitiesReport` / `ModuleCapability`**: the manifest's view of the standard version, the declared profiles, and each module's capabilities.
- **`namedEntrypoints`**: the root files that must link the index, taken from the manifest's `agentEntrypoints` targets.

## Main flows

1. **Validate and doctor.** `runValidate` or `runDoctor` in `service.ts` calls `validateWorkspace`. That runs the schema checks on `metaproject.json` and its enabled modules, then the structural checks, then compares `evaluateProfiles` with the declared profiles. `runDoctor` calls the same function.
2. **Capabilities.** `runCapabilities` reads `metaproject.json`, passes it to `extractCapabilities`, and passes the same manifest to `evaluateProfiles`. It returns both results.
3. **Discovery.** `emitLlms` reads the manifest, collects artifact paths under `.metaproject/data`, and passes both to `renderLlms`. It returns the path and content. The caller writes the file.

## Public API

| Export | Type | Description |
|--------|------|-------------|
| `DoctorReport` | Type | Report structure for the doctor command. |
| `runValidate` | Function | Validate workspace conformance. |
| `runDoctor` | Function | Run diagnostic validation. |
| `CapabilitiesResult` | Type | Result structure for the capabilities command. |
| `runCapabilities` | Function | Extract and evaluate workspace capabilities. |
| `STANDARD_VERSION` | Constant | Target standard version, `0.1.0`. |
| `computeProfiles` | Function | Derive profiles from enabled modules. |
| `evaluateProfiles` | Function | Evaluate which profiles a workspace satisfies. |
| `PROFILE_NAMES` | Constant | Array of valid profile names. |

## Dependencies and consumers

`src/standard` depends on `src/lib` and `src/commands`. It is consumed by command handlers and the MCP server; `src/metrics` also depends on it.

## Related Wiki

Graph-derived links; only pages verified to exist are included.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- **1.0.1** — Reference refreshed from the code graph (5886c474).
- **1.0.0** — Prose sections enriched by gdwiki agent from code reads of `profiles.ts`, `service.ts`, `validate.ts`, `emit-llms.ts`, and `capabilities.ts`.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections were drafts for the gdwiki enrich workflow.
