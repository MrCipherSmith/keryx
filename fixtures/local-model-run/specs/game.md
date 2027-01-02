# Game: falling blocks

Folder `apps/blocks`. TypeScript for Bun, no packages. The rules are in `engine.ts`, without any drawing, clock or `Math.random`, so that a game can be replayed.

```ts
export type Kind = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export type Action = "left" | "right" | "rotate" | "down" | "drop" | "hold" | "tick";
export interface Game {
  board: string[];              // 20 rows from top to bottom, 10 characters each: "." or the letter of a kind. Without the falling piece.
  piece: { kind: Kind; cells: [number, number][] };  // [x, y], x from the left, y from the top; sorted by y, then x
  next: Kind[];                 // the next 3 pieces
  held: Kind | null;
  score: number; lines: number; level: number;
  over: boolean;
}
export function newGame(seed: number): Game;
export function act(game: Game, action: Action): Game;   // does not change the game it gets
export function ghost(game: Game): [number, number][];   // the cells where the piece would land, same order
export function speed(level: number): number;            // milliseconds between two ticks
```
`Game` may have more fields. They must survive `JSON.parse(JSON.stringify(game))`.

## 1. Pieces, the bag, moving
Shapes in their box, first row on top:
```
I ....  O OO  T .T.  S .SS  Z ZZ.  J J..  L ..L
  IIII    OO    TTT    SS.    .ZZ    JJJ    LLL
  ....          ...    ...    ...    ...    ...
  ....
```
Random numbers come from this generator, and one generator serves the whole game:
```ts
function random(state: number): [value: number, state: number] {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, state];
}
```
It starts with the seed as its state. Pieces come from bags: take the list I O T S Z J L; for i from 6 down to 1 swap the entries i and floor(value * (i + 1)), with one new value for each i. Pieces are then taken from the front. A new bag is made when fewer than 4 pieces wait, before one is taken. So the first piece of a game is the first of its first bag.
A new piece appears with its box at x = 3 (O at x = 4) and y = 0, for I at y = -1, so that the cells of every piece start in row 0. `left`, `right` and `down` move by one cell if all cells are free and inside; otherwise `left` and `right` change nothing. `tick` is the step of the clock: one row down.

## 2. Turning, dropping, locking
`rotate` turns the box clockwise (O does not change). If the cells are not free, it tries the box shifted by -1, +1, -2, +2 columns, in this order, and then changes nothing. Cells above row 0 are allowed while falling.
When `tick` or `down` cannot move the piece, it locks: its cells become part of the board and the next piece appears. `drop` moves the piece down as far as it goes and locks it at once.

## 3. Lines, points, levels
Full rows go away when a piece locks, and the rows above move down. Points for 1, 2, 3, 4 rows at once: 100, 300, 500, 800, times the level before these rows. `down` gives 1 point for each row it really moves, `drop` gives 2 points for each row, `tick` gives none. The level is 1 + floor(lines / 10). `speed(level)` is round(1000 * 0.85 ** (level - 1)), at least 60.

## 4. Hold, the landing place, the end
`hold` puts the falling piece aside and takes the held one (or the next one when nothing is held). It appears at the start position in its first direction. It works once until the next piece locks. `ghost` gives the landing cells. When a new piece has no free cells at its start, or a piece locks with a cell above row 0, the game is over: `over` is true, and from then on `act` returns the game unchanged. The board keeps the locked pieces.

## 5. The page
`bun apps/blocks/build.ts` writes `apps/blocks/dist/index.html`, one file that works when it is opened from disk, without internet. A canvas with id `board`; `score`, `lines`, `level` and `best` as ids of elements with these numbers; the next pieces, the held piece and the landing place are shown. Arrow keys, Up to turn, Space to drop, C to hold, P to pause, R for a new game. Buttons for a phone at a width of 375 pixels. The best score survives a reload. The address `?seed=7` starts the game with this seed, otherwise a random one. `window.game` gives the current `Game`. It looks like a finished game: seven clear colours, a start and an end message, no scrolling while playing.
