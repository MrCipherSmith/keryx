---
Title: Module src/tui
Version: 2.1.3
Type: component
Status: accepted
Summary: "Implements the OpenTUI interactive shell renderer, including transcript, composer, sidebar, slash menu, and inspect modals."
---
# Module src/tui

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:1ef3c879e10c97f1c9720dd6ed2bfe78587d8bee4ac7123894086742ef2315cf

## Summary

`src/tui` implements the OpenTUI-based interactive shell renderer. It is the default shell on an interactive TTY; `--no-tui` opts out. The TUI replaces the readline shell’s IO layer (`createRichIo` in `src/commands/shell.ts`), but does not change the deterministic `runAgentTurn` driver.

The module provides:

- Transcript, composer, and sidebar layout
- Block navigation and incremental markdown rendering
- Slash-command menus and inspect modals, including `/status` and `/flows`
- UI overlays for choices, approvals, side-worker activity, and wiki-enrich flows

OpenTUI is an optional dependency, loaded dynamically and guarded by the capability layer. If it is unavailable or cannot initialize, the shell falls back to readline. Interactive tools and shell approval are shared with readline through `buildInteractiveAgentTools` and `evaluateShellApproval`; `web_fetch` is not specific to the TUI.

## Overview

`src/tui` is the OpenTUI-based interactive shell. It is the default on an interactive TTY unless `--no-tui` is passed. It draws the transcript, composer, sidebar, slash menu and inspect modals, and it sends input typed while the main agent is busy to a side worker. The agent loop (`runAgentTurn`) is shared with the readline shell and is not changed here.

## How it works

`tui-shell.ts` is the shell backbone. `launchTuiAgentShell` (line 4494) checks for a TTY and loads `@opentui/core` with a dynamic `import` (line 4599), because OpenTUI is an optional dependency. If the shell cannot start, `src/commands/shell.ts` falls back to readline. The module then wires agent IO (`createTuiAgentIo`, line 1115), the line handler `runLine` (line 9821) and approval choices (`pickShellApproval`, line 1797).

`shell-chrome.ts` builds the renderer and layout, caps the composer at `COMPOSER_MAX_ROWS` (6) lines, and mounts the slash-command `SelectRenderable`. Submitted lines leave the composer through `emitSubmit` (line 1549).

`transcript-blocks.ts` holds the block model. `createBlockRegistry` keeps addressable blocks within `DEFAULT_MAX_BLOCKS` (64) and `DEFAULT_MAX_RETAINED_CHARS` (400,000 characters); evicted blocks stay listed but lose their text. `createStreamSegmenter` splits streaming output, and `createSegmentView` (line 611) renders one segment.

`modal-host.ts` opens modals through `openModal` (line 810) and sizes each panel to the terminal, within minimum floors. `flow-inspector.ts` and `session-info.ts` present the `/flows` and `/status` modals. `theme-text.ts` provides chunk helpers for styled text.

`worker-fleet.ts` tracks the main agent, subagents and side workers and formats the sidebar (`formatFleetSidebar`). `side-worker.ts` only builds side-worker prompts. `composer-choice.ts` shows the choice docks for approvals, ask-user picks and similar prompts.

`ask-user-bridge.ts` and `subagent-bridge.ts` are listener slots. `subagent-bridge.ts` feeds the fleet through `emitSubagentFleet`, which `src/tui/external-operator.ts` calls.

## Key concepts

- **Block**: an addressable piece of transcript content (a tool call, its output, or a message segment) with an ID, kind, summary, retained full text and collapse state. An evicted block keeps its place with its text dropped.
- **Stream segmentation**: while a reply streams, `createStreamSegmenter` freezes completed segments and repaints only the trailing one. When the message finishes, `onAssistantText` re-segments the full text with `segmentMarkdown` (`src/lib/md-blocks.ts`), which the readline shell also uses.
- **Worker fleet**: entries for the main agent, subagents and side workers, each with a status. `humanFleetPhase` gives the status text and `formatFleetSidebar` lays them out.
- **Side worker**: a read-only answer to a question typed while the main agent is busy. Its fleet ID starts with `SIDE_WORKER_ID_PREFIX` (`side:`), its round budget is 4 (`maxRounds: 4`), and its tools are filtered by `isToolAvailableToSideWorker`, which refuses any tool named in `SIDE_WORKER_DENIED_TOOL_NAMES`.
- **Lazy OpenTUI**: `@opentui/core` is optional and is imported only inside `launchTuiAgentShell`, so readline works without it.
- **Inspect modals**: `/status` and `/flows` open through `openModal`.

## Main flows

### Slash command

1. Typing in the composer runs `filterCommands` (`src/commands/agent-commands.ts:737`), which filters `AGENT_SLASH_COMMANDS` (line 63) by the mode-aware registry.
2. The matches fill a `SelectRenderable` that `shell-chrome.ts` mounts.
3. Selecting an item calls `emitSubmit` (`src/tui/shell-chrome.ts:1549`), which sends the line on to `runLine` (`tui-shell.ts:9821`).

### Assistant text streams

1. Tokens arrive through the agent IO built by `createTuiAgentIo` (`tui-shell.ts:1115`). The stream segmenter updates the trailing segment, and `createSegmentView` (`transcript-blocks.ts:611`) repaints it.
2. `onAssistantText` (`tui-shell.ts:1135`) finalizes the message and re-segments the finished text with `segmentMarkdown` (`src/lib/md-blocks.ts:194`).

### Side worker answer

1. While the main agent is busy, the busy branch calls `routeBusyMessage` (`tui-shell.ts:1716`).
2. `buildSideWorkerPrompt` (`src/tui/side-worker.ts:28`) builds the prompt. The tool set is filtered by `isToolAvailableToSideWorker` (`tui-shell.ts:649`).
3. The worker runs `runAgentTurn` with `maxRounds: 4` (`tui-shell.ts:9737`). Its fleet slot is cleared when it finishes.

<!-- keryx:reference:begin v=1 hash=ab91ce35f66a063ad56d5dfeaf650c7abc77fd635283a3d1ff060bbdd9b93b32 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `SIDE_WORKER_DENIED_TOOL_NAMES`
- `isToolAvailableToSideWorker` (function)
- `resolveSidebarMetadata` (function)
- `TuiSelection` (interface)
- `SelectProviderModelOptions` (interface)
- `filterConnectedDetectedProviders` (function)
- `validateOptionalWizardNumber` (function)
- `ModalTab`
- `ModalFooterAction`
- `ModalTabContext`
- `OpenModalInput`
- `ModalHandle`
- `ModalChrome`
- `BACKDROP_ALPHA`
- `MODAL_PANEL_MARGIN`
- `MODAL_PANEL_CHROME_X`
- `MODAL_PANEL_MIN_WIDTH`
- `MODAL_PANEL_MIN_HEIGHT`
- `MODAL_PANEL_SIZE_RATIO`
- `MODAL_PANEL_MAX_HEIGHT_RATIO`

### Key files

- `src/tui/tui-shell.ts` - imported by 18, imports 188
- `src/tui/modal-host.ts` - imported by 64, imports 5
- `src/tui/theme.ts` - imported by 66, imports 2
- `src/tui/shell-chrome.ts` - imported by 36, imports 10
- `src/tui/theme-text.ts` - imported by 42, imports 1
- `src/tui/flow-inspector.ts` - imported by 29, imports 5

### Depends on

- `src/commands` - 60 import(s)
- `src/review` - 49 import(s)
- `src/lib` - 44 import(s)
- `src/trigger` - 25 import(s)
- `src/remote` - 19 import(s)
- `src/session` - 16 import(s)

### Depended on by

- `src/commands` - 27 import(s)
- `src/tui/games` - 5 import(s)
- `fixtures` - 2 import(s)
- `scripts` - 1 import(s)

### Dependency basis

- Production imports only: 233 import(s) from test file(s) (e.g. `src/bus/delivery.integration.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 281
- Cross-module imports: 366
<!-- keryx:reference:end -->

## Related wiki

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)

## Changelog

- 2.1.3 - Reference refreshed from the code graph (1675e433).
- 2.1.2 - Reference refreshed from the code graph (4e80355f).
- **2.1.1** — Reference refreshed from the code graph (5886c474)
- **2.1.0** — Documented `/status` and `/flows` inspect modals, shared tool/approval parity with readline, and that `/session-info` and `/info` are gone
- **2.0.0** — Prose rewritten after fact-check against code; corrected call paths and attributions
- **1.0.0** — Initial enrichment
- **0.1.0** — Generated by `keryx wiki collect`
