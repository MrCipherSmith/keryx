---
Title: Module src/security/detect
Version: 1.0.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:79c22e9354a3c9fa70603cb9bf664ef3be774b8833ee0a6a60902b6a01983129
Summary: `src/security/detect` groups 12 file(s). Depends on `src/security`, `src/harness`, `src/capability`. Exposes 10 public symbol(s).
---

# Module src/security/detect

## Overview

`src/security/detect` holds the content detectors of the keryx security pipeline: secrets, entropy, PII, prompt injection, egress, exfiltration and MCP tool manifests. It turns a string into `DetectorMatch` findings and leaves redaction and policy decisions to `src/security`. The deterministic detectors always run; model-backed PII and injection adapters are optional extras. The shipped `SECURITY_MODEL_RUNTIME` is an empty string, so those adapters stay off.

## How it works

`index.ts` is the orchestrator. `runDetectors(content, config)` reads the `SecurityConfig` policy flags and calls `detectSecrets` (plus `detectEntropy` when `backends.entropy` is enabled), `detectPii`, `detectInjection`, and, for the egress policy, `detectEgress` and `detectExfil` with the configured allowlist. The combined list goes through `dedupeOverlaps`, which sorts by confidence and drops a match whose span is already covered by a kept match of the same category. A Fenwick tree per category answers that coverage query in O(log n). The result is returned in start order.

`detectEgress` (`egress.ts`) scans for external URLs and flags private, loopback and metadata hosts (`isSsrfHost`, policy `egress.ssrf-metadata`), hosts missing from a non-empty allowlist (`hostAllowed`, `egress.non-allowlisted-domain`), and URLs preceded by a send verb (`egress.external-url-send`). It also flags bare SSRF host tokens and private-file references near a send verb (`egress.private-file-publish`). `detectExfil` (`exfil.ts`) covers markdown links, images, reference definitions and HTML tags that make a request when rendered. Its findings carry `mask: "url"`.

`scanMcpManifest` (`mcp.ts`) is separate from `runDetectors`. It parses a manifest into tools and checks each tool's text against poisoning and line-jumping patterns and invisible Unicode. It also reports duplicate names (`mcp.line-jumping.tool-shadowing`) and drift from a pinned baseline (`mcp.rug-pull.definition-drift`).

The model-backed adapters live in the `injection` and `pii` subdirectories as `CapabilitySpec` values. `runDetectorsAsync` resolves them through `resolveCapability` and merges their output with `mergeAdapter`.

## Key concepts

- **`DetectorMatch`**: a finding with category, `policyId`, severity, confidence, `start`/`end` offsets, `value`, remediation and an optional `mask`.
- **`SecurityConfig`**: the policy flags (`policies.secrets`, `pii`, `promptInjection`, `egress`) and backend settings (`backends.entropy`, `injectionModel`, `piiModel`) that choose which detectors run.
- **`DetectorBackendSpecs`**: optional `injection` and `piiNer` specs that replace the default adapters, so tests can supply a deterministic classifier or recognizer.
- **Capability seam**: `resolveCapability` loads an optional runtime and asset lazily. An adapter that cannot resolve returns nothing and the deterministic results stand.
- **Egress allowlist**: hosts passed to `detectEgress` and `detectExfil`. `hostAllowed` decides membership.
- **MCP baseline**: a map of tool name to SHA-256 from `hashToolDefinition`, built by `buildMcpBaseline`.

## Main flows

### Synchronous scan

1. A caller passes content and a `SecurityConfig` to `runDetectors`.
2. Each enabled detector pushes matches into one list.
3. `dedupeOverlaps` removes spans covered by a higher-confidence match of the same category.
4. The surviving matches are returned sorted by start offset.

### Asynchronous scan

1. `runDetectorsAsync(cwd, content, config, specs)` starts from the `runDetectors` result.
2. If `policies.promptInjection` and `backends.injectionModel` are enabled, it builds `injectionModelSpec` (or uses `specs.injection`) and calls `mergeAdapter`.
3. If `policies.pii` and `backends.piiModel` are enabled and an `assetId` is set, it does the same with `piiNerSpec`.
4. `mergeAdapter` calls `resolveCapability`. A null adapter returns early, and an error from `run()` is swallowed.
5. The combined list passes through `dedupeOverlaps` again.

### MCP manifest scan

1. `scanMcpManifest` reads the tools with `parseTools`.
2. For each tool it emits a match for an oversized schema, each poisoning or line-jumping pattern hit, and invisible Unicode.
3. It counts names to catch duplicates.
4. With `options.baseline`, it compares `hashToolDefinition(tool)` against the pinned hash and reports drift.
5. Matches carry a `tool:<name>` value rather than raw manifest text.

---

<!-- keryx:reference:begin v=1 hash=d594557fa36dffbe70b065fa4d521bd015142f4de00005dc0b7fbe07b42fd2da -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `SECURITY_MODEL_RUNTIME`
- `runDetectors` (function)
- `DetectorBackendSpecs` (interface)
- `runDetectorsAsync` (function)
- `detectSecrets`
- `detectEntropy`
- `detectPii`
- `detectInjection`
- `detectEgress`
- `detectExfil`

### Key files

- `src/security/detect/index.ts` - imported by 11, imports 10
- `src/security/detect/pii.ts` - imported by 19, imports 1
- `src/security/detect/exfil.ts` - imported by 7, imports 2
- `src/security/detect/exfil.test.ts` - imported by 0, imports 8
- `src/security/detect/injection.ts` - imported by 7, imports 1
- `src/security/detect/secrets.ts` - imported by 7, imports 1

### Depends on

- `src/security` - 8 import(s)
- `src/capability` - 1 import(s)
- `src/security/detect/injection` - 1 import(s)
- `src/security/detect/pii` - 1 import(s)

### Depended on by

- `src/security` - 15 import(s)
- `src/security/audit-harness` - 3 import(s)
- `src/commands` - 2 import(s)
- `src/contracts` - 2 import(s)
- `src/gdskills` - 1 import(s)
- `src/harness/web` - 1 import(s)

### Dependency basis

- Production imports only: 22 import(s) from test file(s) (e.g. `src/security/audit-harness/audit-harness.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/security/detect/index.ts`

### Graph signals

- Files: 25
- Cross-module imports: 11
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/security](src-security.md)
- [Module src/harness](src-harness.md)
- [Module src/capability](src-capability.md)
- [Module src/security/detect/injection](src-security-detect-injection.md)
- [Module src/security/detect/pii](src-security-detect-pii.md)
- [Module src/commands](src-commands.md)
- [Module src/security/eval](src-security-eval.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow (Overview, How it works, Key concepts, Main flows).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
