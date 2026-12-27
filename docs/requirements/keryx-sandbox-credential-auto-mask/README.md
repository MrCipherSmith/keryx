# Keryx Sandbox Credential Auto-Mask
Version: 0.5.0

## Purpose

Define an implementation-ready requirements package for **safe, automatic
credential masking** in Keryx sandboxed shell/harness runs.

Today Keryx can already:

1. Store API keys in the **user-global** `auth.json` (via shell `/connect`);
2. Inject those keys into process env for model providers (`applySavedApiKeys`);
3. Optionally mask named env vars behind an allowlist proxy with TLS
   termination (ADR-0006 / ADR-0007) — but only when the operator manually sets
   `KERYX_SANDBOX_MASK_ENV` and `KERYX_SANDBOX_TLS_TERMINATE`.

The gap: a key entered once in the shell still appears **in cleartext inside
sandboxed child processes** unless the operator remembers a second, error-prone
manual mask configuration. This package closes that gap without putting secrets
into project repos or `keryx init`.

Recommended delivery order (this package):

| Phase | Name | Outcome |
|-------|------|---------|
| **P0** | Auto-mask from provider registry | Known provider keys → mask specs at runtime when sandbox network is restricted |
| **Verify** | Dual-axis verification protocol | Separates model/network path from shell_exec mask path; redacted evidence |
| **P1** | Global sandbox defaults | `~/.local/share/keryx/sandbox.json` for shell/tls/maskMode |
| **P2** | Project policy + init skeleton | Non-secret project policy; `keryx init` scaffold only |

## Status

**draft (P0 + Verify + P1 + P2 + optional P0.b landed)**

| Phase | Status |
|-------|--------|
| **P0** | **landed** (PR #175) — shared resolver + shell/harness wire-up |
| **Verify** | **landed** (PR #176) — dual-axis contract tests, REPORT/redaction helpers, operator [verification.md](verification.md) |
| **P1** | **landed** (PR #177) — global `~/.local/share/keryx/sandbox.json` |
| **P2** | **landed** (PR #178) — project `.keryx/sandbox-policy.json` + `keryx init` skeleton (no secrets) |
| **P0.b** | **landed** — built-in default `maskMode=auto` when fully unset; live dual-axis flag-gated |

### Product default (P0.b)

When `KERYX_SANDBOX_MASK_MODE` is unset **and** project policy / global
`sandbox.json` omit `maskMode`, the built-in default is **`auto`**: known
provider keys present in env/`auth.json` are masked under restricted network,
with TLS auto-derived when masks are non-empty (ADR-0007). Sandbox **shell**
is still off unless env/file enables it.

### Restore P0.a (manual) behavior

```bash
export KERYX_SANDBOX_MASK_MODE=manual
```

or in `~/.local/share/keryx/sandbox.json` / `.keryx/sandbox-policy.json`:

```json
{ "maskMode": "manual" }
```

### Optional overrides

```json
// ~/.local/share/keryx/sandbox.json  (no secrets)
{ "shell": "workspace", "maskMode": "auto", "tlsTerminate": true }
```

```json
// .keryx/sandbox-policy.json  (project; no secrets; extraMasks = NAME@host only)
{ "maskMode": "auto", "extraMasks": [], "allowedDomains": ["api.deepseek.com"] }
```

### Operator UX (light)

| Topic | Where |
|-------|--------|
| Resolution order | **env → project policy → global sandbox.json → built-in (`auto`)** |
| Keys | `keryx shell` → `/connect` (user-global `auth.json`) — **never** in project policy |
| Effective defaults | Inspect `~/.local/share/keryx/sandbox.json` and `.keryx/sandbox-policy.json` (no secrets stored). There is no separate CLI dump in this phase — docs-only. |
| Live dual-axis | Manual run, see [verification.md](verification.md) |

Harness: `--mask-mode auto|manual|off` or `--auto-mask`.

## Document Index

| Document | Purpose |
|---|---|
| [README.md](README.md) | Overview, status, scope, index. |
| [prd.md](prd.md) | Problem, goal, users, requirements, success criteria, risks, recommendation. |
| [specification.md](specification.md) | Identity, config, resolver semantics, CLI/env surface, acceptance criteria. |
| [brainstorm.md](brainstorm.md) | Decision history: levels of config, options, rejected approaches. |
| [policies.md](policies.md) | Secret vs policy placement; fail-closed rules; MITM constraints. |
| [implementation-plan.md](implementation-plan.md) | P0 → Verify → P1 → P2 file touch-points and gates. |
| [metrics-and-validation.md](metrics-and-validation.md) | Dual-axis verification protocol and measurable acceptance checks. |
| [schemas/sandbox-defaults.schema.json](schemas/sandbox-defaults.schema.json) | Global `sandbox.json` shape (P1). |
| [schemas/mask-resolution.schema.json](schemas/mask-resolution.schema.json) | Resolved mask set + provenance for logging/tests. |
| [schemas/project-sandbox-policy.schema.json](schemas/project-sandbox-policy.schema.json) | Optional project policy (P2). |
| [launch-prompts/](launch-prompts/README.md) | Per-phase flow-orchestrator launch prompts (operator-run). |
| [verification.md](verification.md) | Dual-axis operator runbook (Preflight + A/B/C + RUN_DIR + redaction). |

## Scope

**In scope**

- Runtime **auto-derivation** of mask specs from the OpenAI-compat provider
  registry (`src/commands/providers.ts`) plus Anthropic, when a non-empty key is
  present in env or `auth.json`.
- Fail-closed coupling of masks to **TLS terminate** (ADR-0007).
- Parity between **shell_exec** env path and **harness CLI** flag path.
- Global sandbox defaults file (no secrets).
- Optional project policy (no secrets) and init skeleton.
- Dual-axis verification protocol (spawn_subagent network ≠ shell mask).

**Non-goals**

- Storing API keys in the project tree, git, or `keryx init` output.
- Masking arbitrary env vars by default (only known provider keys + explicit
  extras).
- Making TLS MITM the default for all sandbox runs without masks.
- Changing model-provider credential *resolution* for the agent itself (parent
  still needs real keys for LLM calls).
- Go-based tools that ignore CA env vars under TLS terminate (documented
  limitation, ADR-0007).

## Related Modules

- **ADR-0006** — OS sandbox for shell execution  
  (`docs/decisions/keryx-harness/ADR-0006-os-sandbox-shell-exec.md`)
- **ADR-0007** — TLS terminate for HTTPS credential masking  
  (`docs/decisions/keryx-harness/ADR-0007-tls-terminate-https-credential-masking.md`)
- **Project Agent Harness** — security profiles, containment  
  (`docs/requirements/keryx-project-agent-harness/`)
- **Multi-Agent Engine** — child network/policy inheritance  
  (`docs/requirements/keryx-multi-agent-engine/`)
- **Code (implemented baseline)** — `src/lib/shell-config.ts`,  
  `src/commands/providers.ts`, `src/harness/tool/builtin/shell-exec-tool.ts`,  
  `src/harness/process/sandbox/network-run.ts`, `src/commands/harness.ts`

## Honest baseline (current code)

| Capability | Status |
|---|---|
| Global `auth.json` API keys | **implemented** |
| Manual `KERYX_SANDBOX_MASK_ENV` + TLS | **implemented** |
| Harness `--mask-env` / `--tls-terminate` | **implemented** |
| Auto-mask from registry | **implemented** (P0; P0.b built-in default `auto`) |
| Global `sandbox.json` defaults | **implemented** (P1) |
| Project policy + init scaffold | **implemented** (P2) |
| Live dual-axis check | **manual** (operator runbook, `verification.md`) |
