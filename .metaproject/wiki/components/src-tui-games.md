---
Title: Module src/tui/games
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/tui/games` groups terminal UI game features, including game modal presentation, game selection, model turn helpers, agent panel rendering, and shared game types/constants. It exposes 14 public symbols and coordinates with `src/tui`, `src/harness/provider`, and `src/tui/games/tic-tac-toe`."
---
```markdown
---
Title: Module src/tui/games
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/tui/games` is the terminal UI package for game-related commands and presentation. It groups 12 files and exposes 14 public symbols for opening and presenting a games modal, identifying game commands, running game-model turns, rendering an agent panel, and formatting turn statistics."
---

# Module src/tui/games

## Overview

`src/tui/games` is the terminal UI package behind the `/game` shell command. It hosts a tabbed games modal, recognises game commands, runs model turns for the active game, and shows what those turns cost in time and tokens. The package does not own board rules. Each game is a `GameDefinition` in a registry, and tic-tac-toe (`src/tui/games/tic-tac-toe`) is the reference game.

## How it works

`modal.ts` (`presentGamesModal`) is the one composition point. It opens a single modal through `openModal` from `src/tui/modal-host`, creates one tab per registered game, routes keys, and drives the model turn.

The boundary is the `GameDefinition` interface in `types.ts`. A game supplies its state transitions (`fresh`, `turn`, `isOver`, `applyMove`), the model prompts (`systemPrompt`, `stateForModel`), reply parsing (`parseMove`), fallback moves (`localMove`, `pass`), key handling (`onKey`) and rendering (`render`). The modal sees only that interface. Adding a game means adding one definition to the registry built by `createRegistry` in `registry.ts`. Tic-tac-toe imports the shared types from `types.ts`, and `modal.ts` registers `ticTacToeGame`.

`agent-panel.ts` (`renderAgentPanel`) is a view with no state of its own. It draws a status card with the notice, the provider and model, and the last-turn and session totals. Below it is a bounded, scrollable prompt card that shows the per-turn user prompt before the system prompt. `stats.ts` holds the per-turn data: each turn yields an `AgentTurnStats`, which `addTurn` folds into `AgentTurnTotals`. `constants.ts` holds the model deadline `GAME_MODEL_TIMEOUT_MS` (60 seconds), the footer hints, and the row budget (`PANEL_FIXED_ROWS`, `PROMPT_MIN_ROWS`, `PROMPT_MAX_ROWS`). The modal splits the body height between the board and the panel with `resolveGameBudget` from `tic-tac-toe/layout`, so both fit without scrolling the whole modal.

## Key concepts

- **Games modal**: a tabbed modal titled `/game`, with one tab per game. `openGamesModal` opens it in the real TUI. `presentGamesModal` takes an injectable opener and registry, so tests can drive it. The `GamesModalHandle` it returns exposes `close`, `restart`, `activeGameId` and `modelThinking`.
- **Game definition**: `GameDefinition` in `types.ts`. It has an `id` (the tab id), a `label`, and the rules, prompts and rendering above. `Player` is `"human" | "model"`. `GameState` and `GameMove` are opaque, and each game defines its own.
- **Game registry**: `createRegistry(games)` returns an ordered list with a `get(id)` lookup. `DEFAULT_GAMES` is `[ticTacToeGame]`, and `presentGamesModal` uses it when no registry is passed.
- **Game command**: `isGameCommand` returns true when the first token of the line is `/game`.
- **Game model turn**: `runGameModelTurn` in `model-turn.ts` sends the game's system prompt and state through `runModelTurn` from `src/harness/provider/single-turn`, with a 256-token output cap. It returns the move, an error string if the turn failed, and an `AgentTurnStats` record.
- **Agent panel**: what `renderAgentPanel` draws. It shows the prompt the model received, what the last turn cost, and the session totals.
- **Turn statistics**: `AgentTurnStats` for one turn and `AgentTurnTotals` per session. `emptyTurnTotals` starts a total, `addTurn` adds a turn to it, and `formatMs` and `formatTokens` format the numbers.

## Main flows

1. **Opening the modal.** `isGameCommand` checks for `/game`. `openGamesModal` or `presentGamesModal` takes a registry, which defaults to `createRegistry(DEFAULT_GAMES)`. It calls `openModal` with one tab per game, the `GAMES_FOOTER` hints and the key handlers. When the tab body mounts, `renderTab` records its size and calls `paint`. `paint` computes the budget with `resolveGameBudget`, calls the active game's `render`, then calls `renderAgentPanel`.
2. **Playing a move and the model turn.** A key from `options.onKeypress` goes to the active game's `onKey`. The key `r` restarts the game instead. If the next turn belongs to the model, `applyModelMove` starts, guarded by `modelBusy`. It races `runGameModelTurn` against a timer of `options.timeoutMs`, which defaults to `GAME_MODEL_TIMEOUT_MS`. On a timeout, or when the reply gives no usable move, it calls `localMove`. If that also gives no move, `pass` hands the turn back. An error reply is not replaced by a local move. The notice names the outcome, `addTurn` updates the totals, and `paint` redraws the panel.

## Reference

### Public API

- `openGamesModal`
- `presentGamesModal`
- `isGameCommand`
- `DEFAULT_GAMES`
- `runGameModelTurn`
- `renderAgentPanel`
- `createRegistry`
- `GAME_MODEL_TIMEOUT_MS`
- `GAMES_FOOTER`
- `addTurn`
- `emptyTurnTotals`
- `formatMs`
- `formatTokens`
- `ticTacToeGame`

### Key files by reach

| File | Imported by | Imports |
|------|-------------|---------|
| `modal.ts` | 3 | 12 |
| `types.ts` | 11 | 1 |
| `modal.test.ts` | 0 | 10 |
| `index.ts` | 1 | 8 |
| `agent-panel.ts` | 2 | 3 |
| `constants.ts` | 5 | 0 |

### Dependencies

- `src/tui` — 6 imports (terminal UI integration)
- `src/harness/provider` — 6 imports (model-facing behavior)
- `src/tui/games/tic-tac-toe` — 5 imports (game implementation)

### Dependents

- `src/tui/games/tic-tac-toe` — 7 imports
- `src/tui` — 1 import

### Module metrics

- Files: 12
- Cross-module imports: 17
- Entry point: `src/tui/games/index.ts`

## Related Pages

- [Wiki Index](../index.md)
- [Module src/tui](src-tui.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/tui/games/tic-tac-toe](src-tui-games-tic-tac-toe.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```
