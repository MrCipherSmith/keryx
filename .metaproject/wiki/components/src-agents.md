---
Title: Module src/agents
Version: 1.0.1
Type: component
Status: accepted
Summary: "Manages the global agent-bootstrap lifecycle for AI coding agents by installing, checking, and removing managed Metaproject routing blocks in agent instruction files."
---

# Module src/agents

VerifiedAt: 4e80355f1b9fa8576742d151d54397abbd527b38
VerifiedScope: sha256:d07444ce4a0c823b51d1dab52b8ceb9a2bfaabc20b1d30ac5c8ebb2762fb2cf9

## Overview

`src/agents` has two jobs. The first is the global bootstrap in `bootstrap.ts`, which installs, checks and removes a managed routing block in the global instruction file of each supported agent runtime. The block sits between `AGENT_BOOTSTRAP_START` and `AGENT_BOOTSTRAP_END` HTML comments, so the user's own content around it is not touched. The second is the agent-definition catalog: it loads persona definitions from `.md` files, compiles them into `spawn_subagent` dispatch input or host export files, and verifies them. `service.ts` re-exports the public surface of both jobs.

## Architecture

### Bootstrap

**Bootstrap (`bootstrap.ts`).** `AGENT_BOOTSTRAP_RUNTIMES` is the registry of five runtimes (`claude`, `opencode`, `zcode`, `codex`, `antigravity`). Each entry has an `id`, `label`, `aliases`, a `fileName` and a `filePath(homeRoot)` resolver. `agentBootstrapStatus`, `installAgentBootstrap` and `uninstallAgentBootstrap` work on one runtime. Private helpers `extractManagedBlock`, `removeManagedBlock`, `upsertManagedBlock` and `insertBlockNearTop` find, strip and insert the managed block. The block text comes from `renderAgentBootstrapBlock`. Writes go through `writeContained` (`src/lib/contained-write.ts`), so they stay inside the home root.

### Catalog, compiler, and exporter

**Catalog (`catalog.ts`).** `loadAgentCatalog(projectRoot)` reads bundled definitions from the shipped `gdskills` tree and project definitions from `<projectRoot>/.metaproject/agents`. A project definition overrides a bundled one with the same name. Each file is parsed by `parseAgentFrontmatter` (`frontmatter.ts`) and validated by `validateAgentFrontmatter` and `buildAgentDefinition` (`schema.ts`). Failures are returned as errors rather than thrown.

**Compiler (`compile.ts`).** `compileAgentDefinition(definition, target)` is the one function that turns an `AgentDefinition` into output. It runs `compileAgentHeader`, which validates the definition and refuses a body that repeats `PROMPT_DEFENSE_BASELINE` (`baseline.ts`). The baseline is then prefixed to the body. For `target: "keryx-shell"` it calls `compileKeryxShell`. For the host targets it calls `renderHostExport`, which dispatches to `renderClaudeExport`, `renderCodexExport`, `renderKiroExport` or `renderOpencodeExport`. Every host export embeds the sentinel from `agentManagedSentinelText`. `finalizeAgentContentHash` and `verifyAgentContentHash` manage its `content-sha256` field.

**Sentinel (`sentinel.ts`).** Defines what "keryx-managed" means for each format (`md`, `toml`, `kiro-json`). The sentinel must sit at a fixed structural position for that format. A substring match elsewhere in the file does not count. `structuralSentinelOf` and `isStructurallyManaged` are the ownership test the exporter uses.

**Exporter (`export.ts`).** `agentExportSupport` returns `native`, `adapter` or `instruction-only` for a runtime. `keryx-shell` is always `native`. `planAgentExport` returns an action of `create`, `update`, `unchanged`, `refuse-unmanaged`, `refuse-modified` or `compiled-only` by comparing a fresh compile with the file on disk. `writeAgentExport` writes the file through `writeContained` when the plan allows it. `removeManagedAgentExports` removes files that are still managed.

**Verifier (`verify.ts`).** `verifyAgents(projectRoot, options)` loads the catalog and checks each definition: schema validity, tool and policy conflicts, `origin` provenance, and export support per runtime. A `generated` definition must have a stack pack that passes `checkStackPackGateCleared` and must match a fresh `generateStackAgentPair` output. The checks reuse `validateAgentDefinition` and `agentExportSupport` rather than repeating their logic.

**Generator (`generate.ts`).** `generateStackAgentPair(pack)` is deterministic. The same stack pack input always produces the same `<id>-code-auditor` and `<id>-build-fixer` definitions, with no timestamp in the output. The read-only auditor and the workspace-write fixer are the two generated definitions. Because the output is stable, `verify.ts` can detect drift with a string comparison.

**Shared leaves.** `tools.ts` maps `AGENT_TOOL_VOCABULARY` onto each host's tool names with `mapToolsForTarget`, and reports anything a target cannot represent. It also defines `ORCHESTRATOR_AGENT_NAMES` and `orchestratorToolProblems`. `policy.ts` maps `policy_profile` values to a keryx-shell policy by name through `resolveKeryxShellPolicy`, without importing the policy object itself.

## Key Concepts

### Managed block (bootstrap)

The region of a global agent instruction file delimited by `AGENT_BOOTSTRAP_START` (`<!-- keryx:global-bootstrap -->`) and `AGENT_BOOTSTRAP_END`. Keryx rewrites only this region. Everything outside it is user content. `agentBootstrapStatus` reports whether the block exists, is installed, and matches the current rendering.

### AgentDefinition

The parsed, schema-valid form of one agent definition file, typed in `types.ts`. Its core fields are `name`, `description`, `role`, `tools`, `model_tier`, `policy_profile`, `skills`, `stacks`, `output_contract`, `isolation` and the Markdown `body`. Schema version 2 adds `execution_kind`, `tool_scope` and `delegation`, which declares child limits that runtime admission may only narrow. `origin.kind` records where the definition came from.

### Structural sentinel

The keryx-managed marker embedded in every compiled export. A file counts as managed only when the sentinel sits at its format's fixed position (see Architecture). Quoting the sentinel text inside prose does not make a file managed.

### Export honesty

`ExportSupportLevel` is `native`, `adapter` or `instruction-only`. It states how far a host's export is backed by the project's integration data, as reported by `agentExportSupport`.

### Policy profile and tool vocabulary

`policy_profile` is `read-only` or `workspace-write`, and `resolveKeryxShellPolicy` maps it to a keryx-shell profile by name. `tools` entries come from `AGENT_TOOL_VOCABULARY`. `mapToolsForTarget` maps them to each host's tool names and reports any entry a host cannot represent.

## Main flows

1. **Export a definition to a host.** The CLI export command in `src/commands/agents-catalog.ts` resolves the name through `loadAgentCatalog` (`catalog.ts`). It then calls `planAgentExport` (`export.ts`), which compiles the definition with `compileAgentDefinition` (`compile.ts`) and checks the file on disk with `isStructurallyManaged` (`sentinel.ts`). The plan is `create`, `update`, `unchanged`, `refuse-unmanaged` or `refuse-modified`. `writeAgentExport` writes the file through `writeContained` only for `create` and `update`, or for `refuse-modified` when `force` is set.
2. **Verify the catalog.** `verifyAgents` (`verify.ts`) loads the catalog, runs `validateAgentDefinition` on each entry, checks `tools` and `policy_profile` against `tools.ts` and `policy.ts`, and checks a `generated` definition against `checkStackPackGateCleared` and a fresh `generateStackAgentPair` output. It reports each runtime's export support through `agentExportSupport`.
3. **Install the global routing block.** `resolveAgentBootstrapRuntimes` maps the requested runtime ids or aliases onto `AGENT_BOOTSTRAP_RUNTIMES`. `installAgentBootstrap` reads the runtime's global file, calls `upsertManagedBlock` to replace any existing managed block with the one from `renderAgentBootstrapBlock`, and writes the result with `writeContained`.

## Public API

### Constants

- `AGENT_BOOTSTRAP_START` — opening sentinel string
- `AGENT_BOOTSTRAP_END` — closing sentinel string
- `AGENT_BOOTSTRAP_SENTINEL` — combined sentinel pattern
- `AGENT_BOOTSTRAP_RUNTIMES` — array of all runtime descriptors

### Types

- `AgentBootstrapRuntimeId` — union type of runtime IDs
- `AgentBootstrapRuntime` — runtime descriptor interface
- `AgentBootstrapStatus` — read-only status interface
- `AgentBootstrapInstallResult` — install operation result
- `AgentBootstrapUninstallResult` — uninstall operation result

### Functions

- `agentBootstrapRuntimeIds()` — returns array of all runtime IDs
- `renderAgentBootstrapBlock()` — generates bootstrap block text
- `resolveAgentBootstrapRuntimes(ids)` — resolves CLI input to runtime objects
- `agentBootstrapStatus(runtime)` — checks bootstrap block status
- `installAgentBootstrap(runtime, options)` — installs bootstrap block
- `uninstallAgentBootstrap(runtime, options)` — removes bootstrap block

## Usage Examples

### Check Bootstrap Status

```typescript
const status = await agentBootstrapStatus('claude');
// { exists: true, installed: true, current: false }
```

### Install Bootstrap

```typescript
const result = await installAgentBootstrap('claude', { dryRun: false });
// { ...status, wrote: true, dryRun: false }
```

### Resolve Runtime Identifiers

```typescript
const { runtimes, unknown } = resolveAgentBootstrapRuntimes(['claude', 'all', 'invalid']);
// runtimes: [Claude, OpenCode, ZCode, Codex, Antigravity]
// unknown: ['invalid']
```

## File Structure

- `src/agents/bootstrap.ts` — main module (2 imports, 2 importers)
- `src/agents/bootstrap.test.ts` — test suite (1 import, 0 importers)

## Dependencies

- **Depends on:** `src/lib` (2 imports)
- **Depended on by:** `src/commands` (1 import)

---

<!-- keryx:reference:begin v=1 hash=4c6e0ae37d07caadc4c2739f3240026617f41abd5323147261cff8f16e7a4154 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/agents/service.ts` - imported by 4, imports 12
- `src/agents/export.ts` - imported by 5, imports 9
- `src/agents/types.ts` - imported by 13, imports 1
- `src/agents/verify.ts` - imported by 3, imports 11
- `src/agents/compile.ts` - imported by 7, imports 6
- `src/agents/catalog.ts` - imported by 8, imports 4

### Depends on

- `src/lib` - 6 import(s)
- `src/gdskills` - 5 import(s)
- `src/integrations` - 2 import(s)
- `src/gdskills/governance` - 1 import(s)

### Depended on by

- `src/integrations` - 3 import(s)
- `src/bundle` - 2 import(s)
- `src/commands` - 2 import(s)
- `src/learning` - 1 import(s)
- `src/security/audit-harness` - 1 import(s)

### Dependency basis

- Production imports only: 17 import(s) from test file(s) (e.g. `src/agents/compile.model-tier.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/agents/index.ts`

### Graph signals

- Files: 29
- Cross-module imports: 14
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)

## Changelog

- 1.0.1 - Reference refreshed from the code graph (4e80355f).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
