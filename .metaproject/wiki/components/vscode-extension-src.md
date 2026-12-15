---
Title: Module vscode-extension/src
Version: 1.0.0
Type: component
Status: accepted
Summary: "`vscode-extension/src` groups 22 file(s). Exposes 8 public symbol(s)."
---

# Module vscode-extension/src

## Summary

`vscode-extension/src` groups 22 file(s). Exposes 8 public symbol(s).

## Overview

`vscode-extension/src` is the source of the Keryx VS Code extension. It owns activation and turns `keryx` CLI output into editor behaviour: an init prompt, a status bar item, tree views, a hover provider, an output channel with audit lines, and an advisory version check. The boundary with VS Code is `activate` and `deactivate` in `extension.ts`. Decision logic lives in `*-logic.ts` files that do not import `vscode`, so they can be unit-tested with `bun test`.

## How it works

The module has three layers.

- **Thin `vscode` shell.** `extension.ts` wires the commands, tree views, hover provider, status bar and output channel together. It hands every decision to the pure modules. Its header notes that the test suite does not exercise it, so it is checked by review only.
- **Pure logic.** `status-logic.ts` maps the first line of `keryx status` to a `KeryxStatusState` through `interpretStatus`. Unrecognised output reads as `"incomplete"`. The other pure modules are `status-bar-logic.ts` (`computeStatusBarSeverity`, `parseHealthGate`, `parseSecurityConfigState`), `tree-view-logic.ts` (`parseProjectsList`, `RECENT_TURNS_LIMIT`), `version-logic.ts` (`checkKeryxVersion`), `audit-log.ts` (`formatAuditLine`), `output-channel-logic.ts` (`parseSseBody`, `formatTurnEventLine`, `classifyMutatingOutcome`) and `hover-logic.ts`.
- **CLI seam.** `keryx-cli.ts` has `runKeryx`, which runs the `keryx` binary through `execFile`. A non-zero exit returns as a result with `exitCode`, because callers read the exit code. A missing binary raises `KeryxBinaryNotFoundError`, and an aborted call raises `KeryxAbortedError`.

The `vscode` adapters sit on top of these. `status-bar.ts` (`KeryxStatusBar`) refreshes every 60 seconds and skips a tick while a refresh is still running. Each refresh runs `keryx status`, `keryx health status` and `keryx security status`. `tree-view.ts` provides the status, projects and recent-turns tree providers. `RUN_IN_TERMINAL_COMMAND` (`keryx.runInTerminal`) opens a fresh terminal for a tree item's action. `output-channel.ts` provides `KeryxOutputChannel`, whose `audit` method writes the audit lines. `hover-provider.ts` registers the hover provider. `turn-events.ts` copies the `keryx serve` turn-event shape by hand, because `vscode-extension/` is a separate TypeScript project.

## Key concepts

- **Activation.** VS Code calls `activate` on start and `deactivate` on shutdown. Disposables are released through `context.subscriptions`.
- **`KeryxStatusState`**: the readiness value, one of `"not-initialized"`, `"incomplete"` or `"ready"`.
- **Init prompt.** `shouldPromptInit` is true for `"not-initialized"` and `"incomplete"`. `initPromptMessage` gives the text. The extension runs `keryx init --yes` only when the user clicks "Run keryx init".
- **Post-init outcome.** `shouldRevealAfterInit` is true only when init exits 0 and the status afterwards is `"ready"`. `initSucceededButNotReadyMessage` covers an exit of 0 with the workspace still not ready.
- **Audit line.** One line per mutating action, in the form `[timestamp] actor=... action=... outcome=...`, with an optional `detail`. The actor is `"user"` or `"extension"`.
- **Turn-event rendering.** `parseSseBody` parses an SSE body, and `formatTurnEventLine` renders each event as one line.
- **Version advisory.** `MIN_KERYX_VERSION` is `"0.2.0"`. A binary below it shows a warning, and activation is never blocked.

## Main flows

1. **Activation.** `activate` creates the output channel and registers `keryx.init`, `keryx.refresh` and `keryx.runInTerminal`. With no workspace folder open, it returns there. Otherwise it registers the hover provider and tree views, then creates the status bar, which runs its first refresh. `runInitFlow` runs next, and `checkVersionAndWarn` runs after it unless the init flow threw.
2. **Init prompt.** `runInitFlow` runs `keryx status` and passes the output to `interpretStatus`. If `shouldPromptInit` is false, the flow ends silently. Otherwise `initPromptMessage` is shown with "Run keryx init" and "Not now". Only the first choice runs `keryx init --yes` through `runKeryx`, and it writes an audit line for `keryx.init`.
3. **Post-init outcome.** `shouldRevealAfterInit` receives the init exit code and the status read afterwards. If it is true, the tree providers and the status bar refresh, and the Keryx view container is revealed. Otherwise a non-zero exit shows an error with the init stderr, and the stderr goes to the output channel. An exit of 0 that leaves the workspace not ready shows `initSucceededButNotReadyMessage` and writes it to the output channel.

## Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `activate` | function | Public entry point called by VS Code when the extension activates |
| `deactivate` | function | Public exit point called by VS Code during extension shutdown |
| `KeryxStatusState` | type | The three-value readiness state (`not-initialized`, `incomplete`, `ready`) |
| `interpretStatus` | function | Maps the first line of `keryx status` output to `KeryxStatusState` |
| `shouldPromptInit` | function | Determines whether to prompt the user for initialization |
| `initPromptMessage` | function | Builds the initialization prompt message |
| `shouldRevealAfterInit` | function | Determines whether to reveal output after initialization |
| `initSucceededButNotReadyMessage` | function | Provides the message when initialization succeeds but the environment is not ready |

## Key files

| File | Imports | Imported by | Purpose |
|------|---------|-------------|---------|
| `extension.ts` | 8 | 0 | Main composition point, coordinates activation |
| `status-logic.ts` | 0 | 6 | Central shared dependency for status handling |
| `keryx-cli.ts` | 0 | 5 | Mediates Keryx CLI interactions |
| `audit-log.ts` | 0 | 4 | Audit-oriented logging |
| `output-channel-logic.ts` | 2 | 2 | Output presentation and formatting |
| `status-bar.ts` | 3 | 1 | Status-bar contribution |

## Related Wiki

- [Wiki Index](../index.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Initial draft generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z.
- 0.1.0 - Enriched and marked accepted.
