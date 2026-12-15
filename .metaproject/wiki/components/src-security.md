---
Title: Module src/security
Version: 1.0.3
Type: component
Status: accepted
Summary: "Policy-based security engine for keryx providing checksum verification, multi-backend content scanning (secrets, PII, prompt-injection, egress, artifact safety), redaction, incident persistence, and a write-seam guard for controlled side-effects. Operates in advisory, enforced, and CI modes with graceful degradation."
---

# Module src/security

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:656e74cf4030e885a5c64927b75ee6bd4385877e4119907db4ed326911d66b81

## Summary

`src/security` groups 16 file(s). Depends on `src/lib`, `src/security/detect`, `src/security/agent-hooks`. Exposes 18 public symbol(s).

## Overview

`src/security` is the policy-based security engine for keryx. It loads and checksums the security config, scans content for secrets, PII, prompt injection, egress and artifact problems, and redacts what it finds. Consuming modules call its write-seam guard, `guardOutput`, before controlled writes. It also installs the per-runtime agent hooks that route agent input and output through `keryx security check-input` and `check-output`.

## How it works

The module is organized in three distinct layers.

**Configuration layer (`config.ts`)** — `loadSecurityConfig` (`config.ts:462`) reads `.metaproject/security.config.json` (`configPath`) and merges it over `DEFAULT_SECURITY_CONFIG`. `computeConfigChecksum` (`config.ts:528`) hashes the `policies` block, and `verifyConfigChecksum` (`config.ts:535`) detects a change to it. An unrecognised mode sets `configUnreadable`, which forces the posture to `enforced`.

**Engine layer (`service.ts`, `detect/`, `resolve.ts`, `self-protect.ts`)** — `createSecurityService` (`service.ts:598`) returns a `SecurityService` whose `check` runs `analyze`. The analysis calls `runDetectorsAsync` (`detect/index.ts:67`) to run the enabled backends, then `resolveDecision` (`resolve.ts:409`) to turn the matches into a `SecurityDecision`. `evaluateSelfProtection` (`self-protect.ts:68`) adds findings about config tampering, and `readState` and `writeState` keep the stored posture. `redact.ts` masks findings, and its HMAC key lives under `.metaproject/data/security/raw/` (`keyDir`, `getHmacKey`), written as `hmac.key` with mode 0600. `hmacHash` is HMAC-SHA256, so a stored hash cannot be brute-forced without the key.

**Write-seam layer (`guard.ts`)** — `guardOutput` (`guard.ts:276`) and `redactRaw` (`guard.ts:381`) are the entry points the rest of the codebase calls. `guardOutput` validates the serialised output, reads the posture, runs the scan, and sets `allowed`. `isBlockingMode` (`guard.ts:241`) decides which modes stop a write. `securityFlowGate` (`guard.ts:461`) maps the latest scan to a flow-completion status.

**Agent-hooks layer (`agent-hooks.ts`)** — `installSecurityAgentHooks` (`agent-hooks.ts:145`) installs the managed hook groups for each runtime, and `uninstallSecurityAgentHooks` (`agent-hooks.ts:153`) removes them. `securityAgentHookEntries` (`agent-hooks.ts:63`) renders the `UserPromptSubmit` and `PreToolUse` entries. `agentSettingsHasSecuritySentinel` (`agent-hooks.ts:54`) tells whether a settings file already carries the managed sentinel. Runtime-specific details live under `agent-hooks/`.

## Key concepts

- **`SecurityConfig`** (`types.ts`) — the runtime configuration: `mode`, the `policies` block, and the detection backends. Loaded by `loadSecurityConfig`, and its `policies` block is covered by the checksum.
- **`mode`** — `advisory`, `enforced`, `ci` or `gateway`. In `isBlockingMode`, `advisory` does not block and the other three do. An unreadable config sets `configUnreadable`.
- **Policy** (`PolicyConfig`) — a per-category rule with an `enabled` flag and an `action`. The policy blocks in `SecurityConfig` include `promptInjection`, `artifactSafety` and `egress`, next to the secret and PII policies.
- **Backend** — a detector implementation. The backend blocks in `SecurityConfig` include `entropy`, `piiModel` (with a `provider`), and `externalApi`.
- **`DetectorMatch`** — a raw detection result with byte offsets and a category. Redaction uses the match's mask.
- **`SecurityDecision`** — the resolved output of a scan, with a `gate` and an `action`. `resolveDecision` produces it.
- **`SecurityFinding`** — one finding in a decision. It carries a category, its location, and a redacted preview. Hashes are HMAC-SHA256 values computed with the local key.
- **`SecuritySource`** — the origin of the content scanned, such as `tool-output` or `user-input`. **`SecurityTarget`** — the destination type of a write.
- **`SecurityService`** — the contract returned by `createSecurityService`, with `check`, `redact` and related methods. The write seam and the commands use it.
- **`configChecksum`** — the hash of the `policies` block. `verifyConfigChecksum` reports a mismatch, and `evaluateSelfProtection` turns it into a finding.
- **Write-seam guard** — the pattern by which consuming modules call `guardOutput` before persisting content. It is the boundary between the security engine and the rest of keryx.
- **Agent hooks** — `UserPromptSubmit` and `PreToolUse` entries written into runtime settings files. They route agent I/O through `keryx security check-input` and `check-output`. Each managed group carries a sentinel, so install is idempotent and user entries are left alone.

## Main flows

**Flow 1: write-seam guard (e.g. memory or wiki write)**

A consuming module calls `guardOutput` (`guard.ts:276`). It first runs `validateSerializedOutput` (`service.ts:152`); output that cannot be represented safely is blocked. If the posture is enabled, the guard reads the config with `loadSecurityConfig` and runs the scan through `createSecurityService` (`service.ts:598`). `isBlockingMode` (`guard.ts:241`) then decides whether a non-passing gate sets `allowed` to false. In `advisory` mode the decision is returned with findings, and the write goes ahead.

**Flow 2: raw-output redaction (gdctx seam)**

Before persisting tool or command output, a caller calls `redactRaw` (`guard.ts:381`) with `source: "tool-output"`. It validates the serialised output first. If security is enabled and the content is non-empty, it runs `createSecurityService(cwd).redact(content, { source })` to collect findings. Secrets and PII are masked with fixed tokens such as `[REDACTED:secret]`, through the redaction helpers in `redact.ts`. If the scan throws, `redactRaw` returns the validated text with no findings.

**Flow 3: agent-hook install**

`installSecurityAgentHooks` (`agent-hooks.ts:145`) resolves the runtimes, then writes the managed `UserPromptSubmit` and `PreToolUse` groups into each runtime's settings file through `installRuntimeHooks` (`agent-hooks.ts:85`). The hooks call `keryx security check-input` and `check-output`. Entries the user wrote are kept, and a second install replaces only the managed groups.

---

<!-- keryx:reference:begin v=1 hash=b3816fdd26af4dbb9148f406c87524cfd767b45a253277b48613a7ffc896b295 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `sourceForFileRead`
- `validateSerializedOutput` (function)
- `AnalysisResult`
- `analyze` (function)
- `scanContent` (function)
- `runScan` (function)
- `runScanPath` (function)
- `runReport` (function)
- `runGate` (function)
- `memoizeResolved` (function)
- `createSecurityService` (function)
- `redactSensitiveText`
- `applyRedaction`
- `detectPii`
- `detectSecrets`
- `detectEntropy`
- `looksSecretShaped`
- `looksSecretShapedIn`
- `appendIncident`
- `looksLikeSecret`

### Key files

- `src/security/service.ts` - imported by 70, imports 19
- `src/security/types.ts` - imported by 41, imports 0
- `src/security/config.ts` - imported by 31, imports 5
- `src/security/redact.ts` - imported by 27, imports 8
- `src/security/guard.ts` - imported by 27, imports 7
- `src/security/output-validation.ts` - imported by 5, imports 6

### Depends on

- `src/security/detect` - 15 import(s)
- `src/lib` - 11 import(s)
- `src/integrations` - 1 import(s)
- `src/security/agent-hooks` - 1 import(s)
- `src/harness/evidence` - 1 import(s)
- `src/security/audit-harness` - 1 import(s)

### Depended on by

- `src/commands` - 24 import(s)
- `src/remote` - 11 import(s)
- `src/review` - 11 import(s)
- `src/security/detect` - 8 import(s)
- `src/security/audit-harness` - 6 import(s)
- `src/sac` - 5 import(s)

### Dependency basis

- Production imports only: 57 import(s) from test file(s) (e.g. `src/bundle/audit.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 38
- Cross-module imports: 30
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/security/agent-hooks](src-security-agent-hooks.md)
- [Module src/capability](src-capability.md)
- [Module src/commands](src-commands.md)
- [Module src/testing](src-testing.md)
- [Module src/mcp](src-mcp.md)
- [Module src/memory](src-memory.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow (2026-07-10). Status set to accepted.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
