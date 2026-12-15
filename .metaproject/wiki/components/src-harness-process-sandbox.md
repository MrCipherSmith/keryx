---
Title: "Module src/harness/process/sandbox"
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/process/sandbox` groups 31 file(s). Depends on `src/harness/process`, `src/lib`, `src/harness/policy`. Exposes 17 public symbol(s)."
---
```markdown
---
Title: "Module src/harness/process/sandbox"
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/process/sandbox` owns the sandboxing layer for process execution inside the harness. It defines sandbox profiles, translates policy-derived constraints into concrete sandbox settings, detects available sandbox launchers, and exposes wrappers and adapters that other modules use to run commands under controlled restrictions."
---

# Module src/harness/process/sandbox

## Summary

`src/harness/process/sandbox` is the OS-containment layer under harness process execution. It projects a policy profile onto a sandbox profile (filesystem and network posture), wraps a command in the platform launcher (`sandbox-exec` on macOS, `bwrap` on Linux), and exposes a `ProcessAdapter` that applies this to the real spawn. Restricted-network runs additionally route traffic through a loopback allowlist proxy.

## Overview

The module contains OS containment for harness process execution. It runs commands under `sandbox-exec` on macOS or `bwrap` on Linux. The policy pipeline turns a `PolicyProfile` into a `SandboxProfile` and wraps the approved command; it backs interactive `shell_exec`. The unattended pipeline, `planUnattendedSandbox`, builds an allow-list sandbox for dispatched runs. Both pipelines fail closed, refusing to run uncontained, when the launcher or the requested network posture cannot be enforced. Both share git control-path protection, and restricted network uses a loopback allowlist proxy.

It depends on `src/harness/process` for the `ProcessAdapter` and `ContainedCommand` types, and on `src/harness/policy` for the `PolicyProfile` type.

## How it works

### Policy profile, wrapping and the adapter

`profile.ts` is pure: it reads no clock, environment or filesystem, and callers pass in `cwd`, `tmpDir` and `home`. `sandboxProfileFromPolicy` maps a `PolicyProfile` onto a `SandboxProfile`: a mode, a network posture, writable roots, a read deny list, allowed domains and a `required` flag. A domain allowlist narrows the network to `restricted`. `defaultSandboxProfile` is the baseline when no policy applies.

`wrap.ts` (`wrapWithSandbox`) dispatches on platform. A `danger-full-access` mode passes through unwrapped. `darwin` goes to `wrapSeatbelt` (`seatbelt.ts`), which builds an allow-default SBPL profile: writes are denied except in the writable roots, the secret read list is denied, and network is denied except the loopback proxy socket. `linux` goes to `wrapBwrap` (`bwrap.ts`), which binds the host read-only, re-binds the writable roots read-write, and masks each secret path with a tmpfs or `/dev/null`. Any other platform returns a fail-closed reason. On Linux, `restricted` network is refused here, because bwrap alone cannot force traffic through the proxy. Both builders call `resolveGitProtection` (`git-protect.ts`) to re-protect the repository's git control paths.

`detect.ts` is the only impure file in this pipeline. `detectSandboxLauncher` checks for `SANDBOX_EXEC_PATH` on macOS and looks for `BWRAP_PROGRAM` on Linux, without spawning anything. `resolveSandboxAdapter` builds a `SandboxedProcessAdapter` from that result. The adapter decorates an inner `ProcessAdapter` and performs the one real spawn of the wrapped command. It fails closed, returning a `spawn-error` instead of spawning unsandboxed, when the launcher is missing or the wrap is refused and any of these holds: `profile.required`, a `restricted` network, or `failIfUnavailable` (default true). A wrapped exit code 71 (EX_OSERR) is also reported as a spawn error, because it usually means a sandbox-internal exec or path problem.

### Network allowlisting and credential masking

`setupNetworkRun` (`network-run.ts`) does nothing unless the posture is `restricted`. For `restricted`, it starts the proxy in a worker thread (`proxy-worker.ts`), so the proxy keeps serving while the main thread blocks in the synchronous spawn. It waits for the worker's `ready` message, points the profile's proxy at `127.0.0.1` and the reported port, and returns `HTTP(S)_PROXY` variables. Each masked credential gets a `keryx-sentinel-` value in the child's environment, and the real value stays in the worker. `createAllowlistProxy` (`proxy.ts`) checks plain-HTTP requests and `CONNECT` tunnels against `matchesAllowlist`, which accepts exact hosts and `*.domain` wildcards. Client-supplied ports are parsed strictly with `parsePort`. With `refuseReservedAddresses` the proxy refuses IP-literal and non-public targets and connects to the address it checked. By default HTTPS is a blind relay. With `tlsTerminate` the proxy terminates allowlisted hosts with a run CA from `createRunCa` (`tls-ca.ts`), and `MAX_TERMINATORS` (64) caps the cached per-host certificates. `mask-resolve.ts` decides which credentials are masked, with `MaskMode` set to `auto`, `manual` or `off`. A project's `.keryx/sandbox-policy.json` can widen domains or masks only when `KERYX_SANDBOX_TRUST_PROJECT_POLICY` is set. The caller must call `close()` after the run.

### Unattended allow-list sandbox

`planUnattendedSandbox` (`unattended.ts`) is a second, independent planner. `trigger-dispatch.ts` and `trigger-agent-task.ts` call it through an injectable `planSandbox` argument, and it does not go through `wrap.ts`. Instead of denying a short list of secrets, it hides `$HOME`, `/run`, `/var/run` and keryx's own config directory behind empty tmpfs mounts. It binds back only the toolchain roots, the worktree and a scratch home. The child's environment is built from `UNATTENDED_ENV_ALLOWLIST`. Network is off by default, full host network, or an `UnattendedNetworkAllowlist` grant, which is Linux only. For a grant, `wrap()` runs `runForwarder` (`forwarder.ts`) inside the same bwrap invocation, as the hidden `__sandbox-net-forward` command. A readiness FIFO makes the wrapped command wait until the forwarder's listener is bound, within `UNATTENDED_ALLOWLIST_FORWARDER_READY_TIMEOUT_SECONDS`. The forwarder relays `127.0.0.1:UNATTENDED_ALLOWLIST_FORWARDER_PORT` to a unix socket that reaches the dispatcher's own proxy. `unattended-seatbelt.ts` is the macOS counterpart. It keeps the hide-then-bind-back approach but refuses the allowlist mode.

### Shared helpers and composition

`git-protect.ts` is injected into both launcher builders and the unattended planner. Its `resolveGitProtection` takes the writable roots and returns the git control paths that must stay read-only. `capability-matrix.ts` holds `SANDBOX_CAPABILITY_MATRIX`, which `keryx sandbox status` renders and a doc-sync test checks against the verification runbook. `dual-axis-report.ts` is separate from runtime enforcement. It holds pure helpers for the credential-masking verification report (`buildDualAxisReportMarkdown`, `scanArtifactsForSecrets`, `overallDualAxisVerdict`).

## Key concepts

### Sandbox profile

A `SandboxProfile` is the posture the policy pipeline enforces. It has a `SandboxMode` (`read-only`, `workspace-write` or `danger-full-access`), a `SandboxNetwork` (`off`, `on` or `restricted`), writable roots, a read deny list, allowed domains, an optional proxy address, and `required`, which means fail closed.

- `defaultSandboxProfile`: the baseline when no policy applies.
- `defaultReadDenyList(home)`: home-relative secret paths, such as `.ssh`.
- `sandboxProfileFromPolicy`: projects a `PolicyProfile` onto a profile.

### Sandbox launcher

The external mechanism that applies containment: `sandbox-exec` (Seatbelt) on macOS, checked at `SANDBOX_EXEC_PATH` (`/usr/bin/sandbox-exec`), and `bwrap` (bubblewrap) on Linux, looked up as `BWRAP_PROGRAM`.

### Wrappers

- `wrapWithSandbox`: the platform dispatcher. It returns a wrapped command, a pass-through for `danger-full-access`, or a fail-closed reason.
- `wrapSeatbelt` and `buildSeatbeltProfile`: the SBPL profile text and the `sandbox-exec` argv.
- `wrapBwrap` and `buildBwrapArgs`: the `bwrap` argument list and the wrapped argv.

### Adapter and detection

- `detectSandboxLauncher`: reports whether the launcher is present, with its path or a reason when it is not.
- `resolveSandboxAdapter`: builds the adapter for the current environment and returns the launcher info, so callers can fail early.
- `SandboxedProcessAdapter`: the `ProcessAdapter` decorator that performs the wrapped spawn and fails closed as described under How it works.

### Network controls and credential masking

- `setupNetworkRun`: starts the proxy for `restricted` runs. It returns the proxy-addressed profile, the proxy environment variables and `close()`.
- `createAllowlistProxy` and `matchesAllowlist`: the loopback allowlist proxy and its host matching.
- `createRunCa` (`tls-ca.ts`): creates the ephemeral run CA and the per-host leaf certificates used with `tlsTerminate`.
- `MaskMode`, `resolveCredentialMasks` and `resolveMasksFromSandboxEnv` (`mask-resolve.ts`): decide which environment variables are masked and whether TLS termination is needed.
- `keryx-sentinel-` values: the placeholders a masked credential has in the child's environment.

### Git control-path protection

`resolveGitProtection` (`git-protect.ts`) returns the git control paths of the writable roots that must stay read-only. It is used by both launcher builders and by the unattended planner.

### Unattended allow-list sandbox

`planUnattendedSandbox` and its input and plan types describe the second pipeline. `UnattendedNetwork` is `false` (off), `true` (full host network) or an `UnattendedNetworkAllowlist` grant (Linux only). `buildUnattendedSeatbeltProfile` is the macOS equivalent, and it refuses the allowlist mode. `runForwarder` (`forwarder.ts`) is the TCP-to-unix bridge, which the hidden `__sandbox-net-forward` command runs inside the sandbox.

### Capability matrix and verification helpers

`SANDBOX_CAPABILITY_MATRIX` (`capability-matrix.ts`) is the table of which capabilities each platform supports. `keryx sandbox status` renders from it, and a doc-sync test checks it against the runbook. `dual-axis-report.ts` holds the report and secret-scan helpers for the credential-masking verification.

## Main flows

### Flow 1: Build a policy profile, resolve the adapter and run the command

1. The caller builds a `SandboxProfile` with `sandboxProfileFromPolicy`, from a `PolicyProfile` with `cwd`, `tmpDir` and `home`. A `danger-full-access` mode returns with no containment.
2. The caller passes the profile and an inner `ProcessAdapter` to `resolveSandboxAdapter`. It calls `detectSandboxLauncher` and returns a `SandboxedProcessAdapter` with the launcher info.
3. The caller spawns through the adapter. `wrapWithSandbox` wraps the command with `wrapSeatbelt` or `wrapBwrap`, and `resolveGitProtection` re-protects the git control paths. On Linux, a `restricted` profile is refused here.
4. If the launcher is missing or the wrap is refused, the adapter returns `spawn-error` when the failure is fail-closed. Otherwise the inner adapter performs the one real spawn, and a wrapped exit code 71 is reported as a spawn error.

### Flow 2: Restricted network run with credential masking and TLS termination

1. The caller resolves the masks with `resolveMasksFromSandboxEnv` (`mask-resolve.ts`). In `auto` mode, known provider environment keys are masked, and `tlsTerminate` is derived automatically when there are masks. In `manual` mode, only explicit `NAME@host` specs are used.
2. With a `restricted` profile, the caller calls `setupNetworkRun` with the masks and `tlsTerminate`. It starts `proxy-worker.ts` in a worker thread and waits for the worker's `ready` message. When TLS termination is requested, the worker creates its run CA with `createRunCa`.
3. The returned profile carries the proxy address `127.0.0.1` and the reported port. The environment carries `HTTP(S)_PROXY`, the CA trust variables when TLS is terminated, and a `keryx-sentinel-` value for each masked credential.
4. The command runs through the adapter from Flow 1, so the launcher allows only the proxy socket. `createAllowlistProxy` checks each request with `matchesAllowlist` and records the ruling.
5. The caller reads the decisions and calls `close()`, which tears down the proxy.

### Flow 3: Unattended dispatch with an allowlist network grant (Linux)

1. `trigger-dispatch.ts` or `trigger-agent-task.ts` builds the unattended sandbox input, with the worktree, a scratch home and an `UnattendedNetworkAllowlist` grant that names the proxy socket and the forwarder command. It then calls `planUnattendedSandbox`, directly or through `planSandbox`.
2. The planner hides `$HOME`, `/run`, `/var/run` and keryx's own config directory behind tmpfs mounts. It binds back the toolchain roots, the worktree and the scratch home, and binds the proxy's unix socket into the sandbox. The network namespace stays unshared.
3. The plan's `wrap()` runs `__sandbox-net-forward` inside the same bwrap invocation. It then waits on a readiness FIFO until the forwarder reports `ready`, or until the timeout in `UNATTENDED_ALLOWLIST_FORWARDER_READY_TIMEOUT_SECONDS` passes.
4. Once ready, the forwarder relays `127.0.0.1:UNATTENDED_ALLOWLIST_FORWARDER_PORT` to the proxy socket, and the wrapped command reaches the network only through that proxy.
5. On macOS, and on any other platform, `planUnattendedSandbox` refuses the allowlist grant and allows only `off` or `full`. It does not fall back to an uncontained run.

## Module boundaries

### Owns

- sandbox profile shape and defaults,
- policy-to-profile conversion helpers,
- Seatbelt and bubblewrap wrapping helpers,
- launcher detection and adapter resolution,
- network run helpers for allowlisting and CA preparation.

### Consumes

- `src/harness/process`: process execution primitives and related abstractions.
- `src/harness/policy`: policy inputs that can be translated into sandbox profiles.
- `src/lib`: shared utilities used across the module.

### Used by

- `src/commands`: command runners that need sandboxed execution.
- `src/harness/process`: process integration points.
- `src/harness/web`: web-related flows that execute sandboxed processes.
- `scripts/stress`: stress tooling that exercises sandboxed execution paths.
- `src/harness/tool/builtin`: built-in tools that may require sandboxing.

## Public surface notes

The public API can be grouped into four clusters:

- **Profiles**: `defaultReadDenyList`, `defaultSandboxProfile`, `sandboxProfileFromPolicy`
- **Platform wrappers**: `buildSeatbeltProfile`, `wrapSeatbelt`, `SANDBOX_EXEC_PATH`, `buildBwrapArgs`, `wrapBwrap`, `BWRAP_PROGRAM`, `wrapWithSandbox`
- **Adapters and detection**: `SandboxedProcessAdapter`, `detectSandboxLauncher`, `resolveSandboxAdapter`
- **Network execution helpers**: `createAllowlistProxy`, `matchesAllowlist`, `setupNetworkRun`, `createRunCa`

This grouping reflects the module's intended use: first describe the sandbox, then choose a launcher, then run the process, and optionally attach controlled network behavior.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by `--force`. The prose sections above are the agent/human-owned part.

### Public API

- `defaultReadDenyList`
- `defaultSandboxProfile`
- `sandboxProfileFromPolicy`
- `buildSeatbeltProfile`
- `wrapSeatbelt`
- `SANDBOX_EXEC_PATH`
- `buildBwrapArgs`
- `wrapBwrap`
- `BWRAP_PROGRAM`
- `wrapWithSandbox`
- `createAllowlistProxy`
- `matchesAllowlist`
- `setupNetworkRun`
- `SandboxedProcessAdapter`
- `detectSandboxLauncher`
- `resolveSandboxAdapter`
- `createRunCa`

### Key files

- `src/harness/process/sandbox/profile.ts` - imported by 21, imports 1
- `src/harness/process/sandbox/detect.ts` - imported by 11, imports 5
- `src/harness/process/sandbox/network-run.ts` - imported by 8, imports 2
- `src/harness/process/sandbox/index.ts` - imported by 0, imports 9
- `src/harness/process/sandbox/wrap.ts` - imported by 5, imports 4
- `src/harness/process/sandbox/adapter.ts` - imported by 5, imports 3

### Depends on

- `src/harness/process` - 11 import(s)
- `src/lib` - 3 import(s)
- `src/harness/policy` - 2 import(s)

### Depended on by

- `src/commands` - 8 import(s)
- `src/harness/process` - 5 import(s)
- `src/lib` - 4 import(s)
- `src/harness/web` - 2 import(s)
- `scripts/stress` - 1 import(s)
- `src/harness/tool/builtin` - 1 import(s)

### Entry points

- `src/harness/process/sandbox/index.ts`

### Graph signals

- Files: 31
- Cross-module imports: 16

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/process](src-harness-process.md)
- [Module src/lib](src-lib.md)
- [Module src/harness/policy](src-harness-policy.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/web](src-harness-web.md)
- [Module scripts/stress](scripts-stress.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections enriched for wiki review.
```
