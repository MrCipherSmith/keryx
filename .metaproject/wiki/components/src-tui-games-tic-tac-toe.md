---
Title: Module src/tui/games/tic-tac-toe
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/tui/games/tic-tac-toe` groups 11 file(s). Depends on `src/tui/games`. Exposes 17 public symbol(s)."
---
```markdown
---
Title: Module src/tui/games/tic-tac-toe
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/tui/games/tic-tac-toe` groups 11 file(s). Depends on `src/tui/games`. Exposes 17 public symbol(s)."
---

# Module src/tui/games/tic-tac-toe

## Summary

`src/tui/games/tic-tac-toe` implements Tic-tac-toe as one `GameDefinition` for the TUI games area, with the human playing X and the model playing O. It keeps board rules pure, turns model replies into moves, and sizes and renders the board to fit its modal body.

## Overview

This module implements Tic-tac-toe as one `GameDefinition` for the `/game` modal in `src/tui/games`. The human plays X and the model plays O. The module owns the board rules, the prompts and reply parsing for the model's move, the board geometry, and the OpenTUI rendering. `game.ts` connects these pieces to the shared game contract, and `index.ts` is the public entry point.

## How It Works

The rule layer knows nothing about rendering or prompts. `game.ts` is the only file that ties the layers to the shared contract.

### Rules and State (`core.ts`)

`core.ts` is pure logic. `TicTacToeState` holds the board, the side to move, the winner and winning line, a `draw` flag and a cursor. `placeMark` returns a new state and does not change the board. It returns `undefined` for an out-of-range or occupied cell, and it switches `turn` only while play continues. `checkWinner` scans the eight `WIN_LINES`, and `isGameOver` is true for a win or a draw. `bestLocalMove` is a fixed heuristic: take a winning cell, block the opponent's, then prefer the centre, then corners, then the first free cell.

### Game Packaging (`game.ts`, `index.ts`)

`game.ts` exports `ticTacToeGame`, a `GameDefinition` with the id `tic-tac-toe`. `turn` returns `"human"` for X and `"model"` for O. `outcome` maps an X win to `"human"`, an O win to `"model"`, and a full draw to `"draw"`. `pass` flips the turn without placing a mark. Key handling is in `input.ts` (`onKey`, `markFor`), and rendering is in `render.ts`. `index.ts` re-exports the public pieces.

### Presentation Geometry (`layout.ts`)

`layout.ts` maps the board to terminal cells. `GAME_CELL_SIZES` has four sizes, from large to tiny. The horizontal gap is one column and the vertical gap is zero rows, because a terminal cell is about twice as tall as it is wide. `gameBoardWidth` and `boardRegionRows` give the footprint. `resolveCellSize` picks the largest size that fits the width and height. `resolveGameBudget` splits the modal body's rows between the board region, the prompt card (bounded by `PROMPT_MIN_ROWS` and `PROMPT_MAX_ROWS`) and the agent panel's minimum.

### Rendering (`render.ts`)

`render` rebuilds the OpenTUI box tree on every paint. It picks the cell size from the context width and height, and draws three rows of three bordered cells. The cursor cell gets the focus border, a winning line takes the winner's colour, and a status line sits below the board. It reads state and never decides rules.

### Model-Assisted Play (`prompts.ts`)

`gameSystemPrompt` tells the model that it plays O and must reply with one digit from 0 to 8. `gameUserPrompt` shows the board as a 3×3 grid, with `X`, `O` and `.` for empty cells. `parseModelMove` takes the first standalone digit from 0 to 8 and accepts it only if that cell is empty, so an unusable reply fails closed. When no model move is usable, the game's `localMove` calls `bestLocalMove`.

## Key Concepts

- **Board**: a `readonly Cell[]` of nine entries in row-major order, indexed 0 to 8. `emptyBoard` and `freshGame` create it. `placeMark` returns an updated copy.
- **Cell and Mark**: a `Cell` is `"X"` (the human), `"O"` (the model) or `null`. `freeCells` lists the indices that are still `null`.
- **Winner and game over**: `checkWinner` returns the winning mark and its line, or `null`. `isGameOver` is true when there is a winner or `draw` is set. `draw` is set only when the board is full and no line has won.
- **Local move**: a move from `bestLocalMove`, with no model input. `game.ts` exposes it as `localMove`.
- **Model move**: a reply turned into a cell index by `parseModelMove`. A reply with no digit, or an occupied cell, gives `undefined`.
- **Layout**: `GAME_CELL_GAP`, `GAME_BOARD_CHROME_X` and `GAME_CELL_SIZES` in `layout.ts`, with `gameBoardWidth`, `resolveCellSize` and `resolveGameBudget`.
- **Game entry**: `ticTacToeGame`, the `GameDefinition` with id `tic-tac-toe` and label "Tic-tac-toe". `src/tui/games` registers it in `DEFAULT_GAMES`.

## Main Flows

### Start or Reset a Game

1. The games modal calls `ticTacToeGame.fresh`, which calls `freshGame`.
2. `freshGame` builds an empty board with `emptyBoard`, sets `turn` to `"X"`, and puts the cursor on cell 4, the centre.
3. `render` draws the board. It uses `resolveCellSize` to pick the cell size from the available width and height.

### Apply a Move

1. The modal passes a cell index and the player to `applyMove`. In `game.ts` this calls `placeMark` with the mark from `markFor`: `X` for the human, `O` for the model.
2. `placeMark` returns `undefined` for an occupied or out-of-range cell. Otherwise it returns a new state with the mark placed and `winner`, `winLine` and `draw` computed.
3. `turn` switches only while play continues. `isOver` reports the end through `isGameOver`.
4. `outcome` maps a win to `"human"` or `"model"`, a draw to `"draw"`, and anything else to `null`.

### Request a Model-Assisted Move

1. `systemPrompt` and `stateForModel` supply the system prompt and the board text, from `gameSystemPrompt` and `gameUserPrompt`.
2. The reply goes to `parseMove`, which calls `parseModelMove` to get a cell index.
3. A valid index is applied with `placeMark`.
4. If the reply is unusable, the modal asks the game for `localMove`, which calls `bestLocalMove`.

---

## Reference

Extracted by `keryx wiki collect`; regenerated with `--force`. The prose sections above are the agent/human-owned part.

### Public API

| Symbol | Description |
|--------|-------------|
| `ticTacToeGame` | Public game entry point |
| `checkWinner` | Determines if a winning line exists |
| `emptyBoard` | Creates an empty board state |
| `freshGame` | Creates a fresh game state |
| `freeCells` | Lists playable cells |
| `isGameOver` | Checks terminal game state |
| `bestLocalMove` | Local move selection or fallback |
| `parseModelMove` | Normalizes model output to a move |
| `placeMark` | Applies a move to the board |
| `asTtt` | Type conversion utility |
| `gameSystemPrompt` | System prompt for model-assisted play |
| `gameUserPrompt` | User prompt for model-assisted play |
| `GAME_CELL_GAP` | Layout constant for cell spacing |
| `GAME_BOARD_CHROME_X` | Layout constant for board chrome |
| `GAME_CELL_SIZES` | Layout constant for cell dimensions |
| `gameBoardWidth` | Computes board width |
| `resolveCellSize` | Resolves cell size for rendering |

### Key Files

| File | Imports | Exports |
|------|---------|---------|
| `src/tui/games/tic-tac-toe/core.ts` | 1 | 8 |
| `src/tui/games/tic-tac-toe/game.ts` | 5 | 2 |
| `src/tui/games/tic-tac-toe/index.ts` | 4 | 3 |
| `src/tui/games/tic-tac-toe/layout.ts` | 1 | 5 |
| `src/tui/games/tic-tac-toe/prompts.ts` | 1 | 3 |
| `src/tui/games/tic-tac-toe/render.ts` | 3 | 1 |

### Dependencies

- **Depends on:** `src/tui/games` (7 imports)
- **Depended on by:** `src/tui/games` (5 imports)

### Entry Points

- `src/tui/games/tic-tac-toe/index.ts`

### Graph Signals

- **Files:** 11
- **Cross-module imports:** 7

## Related Pages

- [Wiki Index](../index.md)
- [Module src/tui/games](src-tui-games.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections reviewed and enriched.
```
