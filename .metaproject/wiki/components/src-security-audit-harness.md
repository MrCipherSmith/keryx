# Module src/security/audit-harness

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/security/audit-harness` is the engine behind `keryx security audit-harness`. It scans the agent configuration surfaces (instructions, settings, MCP configs, hooks, agent definitions, skills and staged imported bundles) and returns a scored, baseline-aware report. It only reads by default and writes through two explicit paths: fix-proposal apply and baseline add. It groups 13 file(s), depends on `src/lib`, `src/security`, `src/security/detect`, and exposes 4 public symbol(s).

## Overview

This module owns the read-only audit of an agent workspace's configuration. It finds the files on each surface, runs the check catalog against their content, gives each finding a stable id, applies the checksum-guarded suppression baseline, and scores the result. `computeAuditInternal` in `index.ts` is the core, and `runHarnessAudit` is its public entry point. The only writing paths are `applyAuditProposal` in `proposals.ts` and `addBaselineEntry` in `baseline.ts`.

## How it works

The module has four layers. Surface discovery in `surfaces.ts` (`discoverInstructions`, `discoverSettings`, `discoverMcpConfigCandidates`, `discoverHookSurfaceFiles`, `discoverAgentDefinitions`, `discoverSkillScripts`) finds candidate files. The skill walk stops at a depth cap (`SKILL_WALK_MAX_DEPTH`, 8). A path that exists but cannot be listed, or that resolves outside the root, is reported as unreadable rather than dropped. Content is read as bytes, and `decodeTextVariants` in `index.ts` returns each applicable decoding: a BOM-aware UTF-16 or UTF-32 view when a BOM is present, plus a lossy UTF-8 view.

The check functions in `checks.ts` (for example `checkSecretsInText`, `checkInjectionInText`, `checkUnpinnedMcpLauncher` and `checkMcpManifest`) take content that has already been read and return `RawFinding` values with no id yet. `codex-toml.ts` (`parseCodexToml`) is a dependency-free reader for the `[mcp_servers.<name>]` tables in `.codex/config.toml`.

`computeAuditInternal` runs the surfaces in a fixed order: instructions, settings, mcp-configs, hooks, agent-definitions, skills, then imported-bundles when `options.importedBundle` is set. It gives each finding an id, applies baseline suppression, and sorts the results. `score.ts` (`scoreFindings`) subtracts 25, 10, 4 and 1 points for each unsuppressed critical, high, medium and low finding from 100, maps the result to a grade from A to F, and caps the grade at C or worse when any unsuppressed critical finding remains. `auditGate` reads that summary, so a display filter cannot hide a blocking finding.

Each surface result has a status of `scanned`, `not-applicable` or `error`. A path that was discovered but could not be read or parsed makes its surface `error`, so it is never reported as clean.

Fix proposals carry an internal edit of kind `json-remove`, `json-set`, `text-replace` or `manual`. That edit is never serialized into the report. Public proposal ids are a `p-` prefix plus a hash.

## Key concepts

- **Surface** (`SurfaceId`): one class of configuration the audit reads: instructions, settings, mcp-configs, hooks, agent-definitions, skills and imported-bundles.
- **Check** (`CheckId`): a named detector, such as `hook-command-injection` or `over-permissive-allowlist`. The `bundle-*` variants, such as `bundle-hook-remote-exec`, run the same detectors on staged bundle content and rewrite the surface to `imported-bundles`.
- **RawFinding and AuditFinding**: a `RawFinding` comes from a check before it has an id. An `AuditFinding` is the same data with a stable `id` and a `suppressed` flag.
- **Baseline**: the checksum-guarded file `.metaproject/security-audit-baseline.json` (`defaultBaselinePath`). Only a baseline whose `tamperState` is `ok` suppresses anything. An entry with no `expiresAt` is reported back as a low `indefinite-suppression` finding.
- **Imported bundle entry kind** (`ImportedBundleEntryKind`): the kind of a staged bundle entry. It selects which checks run against that entry.
- **Downgraded injection**: a prompt-injection match that sits inside a quoted span or a fenced block is downgraded to `medium`, and its confidence is capped at 0.3. It stays visible but does not fail the gate.

## Main flows

1. **Direct audit.** `runHarnessAudit(root)` calls `computeAuditInternal`. Each surface's discover helper lists its files, and the check functions run on their content. For mcp-configs, a standalone `.mcp.json` or `.cursor/mcp.json` is checked with `checkUnpinnedMcpLauncher` and `checkMcpManifest`, and `.codex/config.toml` is parsed by `parseCodexToml` and checked the same way. Hook commands in settings and hook files are walked by `collectHookCommands`, so each command is checked at its JSON pointer. The findings then get ids, go through baseline suppression, and are scored by `scoreFindings`.

2. **Imported bundle.** When `options.importedBundle` is set, `scanImportedBundle` handles each staged entry. An entry path that is absolute, contains `..` or a backslash, or resolves outside the root is reported as unreadable and never opened. Findings from each decode variant are merged by id and rewritten onto the `imported-bundles` surface.

3. **Applying a fix.** `applyAuditProposal` in `proposals.ts` takes the `apply.lock` file lock and refuses an id that was already applied. It re-runs the audit to find the proposal in the current tree and refuses `manual` edits. It then applies the edit with `applyJsonEdit` or `applyTextEdit`, which refuses an ambiguous text match. The write is contained by realpath, a line is appended to `changelog.jsonl`, and an `*.applied.json` marker is written. `addBaselineEntry` refuses to add to a baseline that is not `ok` unless it is resealed. A reseal first backs up the old file to `<file>.bak-<timestamp>`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `computeAuditInternal`
- `defaultBaselinePath`
- `applyAuditProposal`
- `addBaselineEntry`

### Key files

- `src/security/audit-harness/index.ts` - imported by 8, imports 10
- `src/security/audit-harness/checks.ts` - imported by 2, imports 8
- `src/security/audit-harness/audit-harness.test.ts` - imported by 0, imports 9
- `src/security/audit-harness/baseline.ts` - imported by 2, imports 6
- `src/security/audit-harness/types.ts` - imported by 7, imports 1
- `src/security/audit-harness/proposals.ts` - imported by 1, imports 5

### Depends on

- `src/lib` - 10 import(s)
- `src/security` - 6 import(s)
- `src/security/detect` - 3 import(s)
- `src/agents` - 1 import(s)
- `src/integrations` - 1 import(s)

### Depended on by

- `src/gdskills/governance` - 1 import(s)
- `src/security` - 1 import(s)

### Dependency basis

- Production imports only: 7 import(s) from test file(s) (e.g. `src/agents/export.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/security/audit-harness/index.ts`

### Graph signals

- Files: 13
- Cross-module imports: 21

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/security](src-security.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/agents](src-agents.md)
- [Module src/integrations](src-integrations.md)
- [Module src/gdskills/governance](src-gdskills-governance.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
