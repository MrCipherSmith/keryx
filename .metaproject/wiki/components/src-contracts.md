---
Title: Module src/contracts
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/contracts` groups 6 file(s). Depends on `src/security/detect`. Exposes 5 public symbol(s)."
---
```markdown
---
Title: Module src/contracts
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/contracts` is a validation-contracts component that exposes five public symbols for schema validation. Its validator is a hand-written Draft 2020-12 subset, and it depends on `src/security/detect` only for the export audit."
---
# Module src/contracts

## Summary

`src/contracts` is the validation-contracts component for the keryx harness. It groups six files and exposes five public symbols: the shape of a validation outcome (`ValidationResult`, `SchemaError`), its options (`ValidateOptions`), and two entry points that check data against a frozen JSON Schema file or an in-memory schema object. Its `validator.ts` is a deterministic, hand-written subset of JSON Schema Draft 2020-12 with no external library. It depends on `src/security/detect` only from `export-audit.ts`, which reuses the repo's secret and PII detectors to audit exported artefacts.

## Overview

`src/contracts` is the validation layer for keryx's frozen JSON Schema contracts. `validateAgainstSchema` checks data against a named schema file, and `validateAgainstSchemaObject` checks it against an inline schema such as a tool's `inputSchema`. Violations are collected as `SchemaError` entries with a `path` and a `message`, not thrown; a missing schema file or an unresolvable `$ref` does throw. The module reads only local files and makes no network requests.

## Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `ValidateOptions` | interface | Options passed to validation operations |
| `ValidationResult` | interface | Outcome of a validation operation |
| `SchemaError` | interface | Error or violation during schema validation |
| `validateAgainstSchema` | function | Validate data against a schema |
| `validateAgainstSchemaObject` | function | Validate data against a schema-like object |

## How it works

### Core validator

- **Validator.** `validator.ts` has one engine, `validateNode`. It walks a schema and a value together and pushes `SchemaError` entries. When `type` does not match, the node stops there. `$ref` is checked alongside sibling keywords. `allOf`, `anyOf`, `oneOf`, `not` and `if`/`then`/`else` run their sub-validations. A failing `anyOf` or `oneOf` is reported as one error. Both public entry points use this engine.
- **Keyword set.** `SUPPORTED_KEYWORDS` in `keyword-coverage.ts` lists the keywords the validator implements. `usedKeywords` walks every `*.schema.json` in a directory and reports the keywords they use, so a keyword the validator does not implement cannot go unnoticed. `fixtures.test.ts` imports both.
- **Reference resolution.** `SchemaResolver` in `resolver.ts` loads a schema by bare file name from `schemaDir` and caches it. It resolves local `#/...` pointers through `resolvePointer` (RFC 6901), cross-file references, and references under the `https://keryx.local/schemas/harness/` `$id` prefix. It reads local files only.
- **Export audit.** `export-audit.ts` runs `detectSecrets` and `detectPii` from `src/security/detect` on a file's content and flags absolute `/Users/` or `/home/` paths. It is the only file in this module that imports `src/security/detect`. The validator never calls the security detectors.

## Main flows

### Validate a schema file

1. The caller passes a schema file name, the data and `ValidateOptions.schemaDir` to `validateAgainstSchema`.
2. `SchemaResolver` loads the root schema. Cross-file `$ref`s load sibling files from the same directory.
3. `validateNode` walks the data and pushes a `SchemaError` for each violation.
4. The result is valid only when no errors were collected.

### Validate against an inline schema

1. The caller passes a schema object, such as a tool's `inputSchema`, to `validateAgainstSchemaObject`.
2. The same `validateNode` engine runs. `schemaDir` is read only if the schema has a cross-file `$ref`.

### Audit an export

1. `listAgentFirstCoreExportFiles(schemaDir, examplesDir)` lists every `*.schema.json` and every `*.json` example file.
2. `auditPathsForExport` reads each file and runs `auditContentForExport` on its content.
3. The result gives `clean`, the findings per file, and `filesScanned`. An empty list is rejected rather than reported as clean.

## Key concepts

- **Frozen schema** — a JSON Schema file that the caller points to through `schemaDir`. Data is valid only if it matches the file.
- **ValidationResult** — `valid` (true only when `errors` is empty) together with the `SchemaError` list. Each `SchemaError` has a `path` such as `$.field` and a `message`.
- **Export audit** — a separate check, with the categories `secret`, `pii` and `private-path`, that exported schema and example files contain no secrets, PII or absolute home paths. The validator does not use it.
- **Keyword coverage** — the check that every keyword the schemas use is one the validator implements.

## File inventory

| File | Imports received | Imports made |
|------|-------------------|--------------|
| `src/contracts/validator.ts` | 43 | 1 |
| `src/contracts/export-audit.ts` | 1 | 2 |
| `src/contracts/keyword-coverage.ts` | 2 | 0 |
| `src/contracts/resolver.ts` | 1 | 0 |
| `src/contracts/agent-first-core.fixtures.test.ts` | 0 | 3 |
| `src/contracts/fixtures.test.ts` | 0 | 2 |

## Dependencies

**Module depends on:**
- `src/security/detect` — 2 cross-module imports, both from `export-audit.ts` (secret and PII detectors)

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/harness/resume](src-harness-resume.md)
- [Module src/harness/tool](src-harness-tool.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/flow](src-flow.md)
- [Module src/harness/branch](src-harness-branch.md)
- [Module src/harness/flow](src-harness-flow.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `SchemaError`
- `ValidationResult`
- `ValidateOptions`
- `validateAgainstSchema`
- `validateAgainstSchemaObject`

### Key files

- `src/contracts/validator.ts` - imported by 61, imports 1
- `src/contracts/agent-first-core.fixtures.test.ts` - imported by 0, imports 3
- `src/contracts/export-audit.ts` - imported by 1, imports 2
- `src/contracts/fixtures.test.ts` - imported by 0, imports 2
- `src/contracts/keyword-coverage.ts` - imported by 2, imports 0
- `src/contracts/resolver.ts` - imported by 1, imports 0

### Depends on

- `src/security/detect` - 2 import(s)

### Depended on by

- `src/bundle` - 3 import(s)
- `src/gdskills/manifest` - 2 import(s)
- `src/bus` - 1 import(s)
- `src/commands` - 1 import(s)
- `src/flow` - 1 import(s)
- `src/harness/hooks` - 1 import(s)

### Dependency basis

- Production imports only: 44 import(s) from test file(s) (e.g. `src/commands/operator-confirm-review-tools.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 6
- Cross-module imports: 2

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/bundle](src-bundle.md)
- [Module src/gdskills/manifest](src-gdskills-manifest.md)
- [Module src/bus](src-bus.md)
- [Module src/commands](src-commands.md)
- [Module src/flow](src-flow.md)
- [Module src/harness/hooks](src-harness-hooks.md)

## Changelog

- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
