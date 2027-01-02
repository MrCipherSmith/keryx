export type Kind = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export type Action = "left" | "right" | "rotate" | "down" | "drop" | "hold" | "tick";
const SHAPES: Record<Kind, string[]> = { I: ["....", "IIII", "....", "...."], O: ["OO", "OO"], T: [".T.", "TTT", "..."], S: [".SS", "SS.", "..."], Z: ["ZZ.", ".ZZ", "..."], J: ["J..", "JJJ", "..."], L: ["..L", "LLL", "..."] };
export interface Game { board: string[]; piece: { kind: Kind; cells: [number, number][] }; next: Kind[]; held: Kind | null; score: number; lines: number; level: number; over: boolean; rng: number; queue: Kind[]; box: number[][]; x: number; y: number; used: boolean }
function random(state: number): [number, number] { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return [((t ^ (t >>> 14)) >>> 0) / 4294967296, state]; }
const cells = (g: Pick<Game, "box" | "x" | "y">): [number, number][] => g.box.map(([x, y]) => [x! + g.x, y! + g.y] as [number, number]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
const free = (g: Game, at: [number, number][]) => at.every(([x, y]) => x >= 0 && x < 10 && y < 20 && (y < 0 || g.board[y]![x] === "."));
function take(g: Game): Kind {
  if (g.queue.length < 4) { const bag = [..."IOTSZJL"] as Kind[]; for (let i = 6; i > 0; i--) { const [v, s] = random(g.rng); g.rng = s; const j = Math.floor(v * (i + 1)); [bag[i], bag[j]] = [bag[j]!, bag[i]!]; } g.queue = [...g.queue, ...bag]; }
  const k = g.queue[0]!; g.queue = g.queue.slice(1); g.next = g.queue.slice(0, 3); return k;
}
function place(g: Game, kind: Kind) { g.box = SHAPES[kind].flatMap((r, y) => [...r].flatMap((c, x) => (c === "." ? [] : [[x, y]]))); g.x = kind === "O" ? 4 : 3; g.y = kind === "I" ? -1 : 0; g.piece = { kind, cells: cells(g) }; if (!free(g, g.piece.cells)) g.over = true; }
export function newGame(seed: number): Game { const g = { board: Array(20).fill(".".repeat(10)), held: null, score: 0, lines: 0, level: 1, over: false, rng: seed, queue: [], used: false } as unknown as Game; place(g, take(g)); return g; }
function lock(g: Game) {
  const out = g.piece.cells.some(([, y]) => y < 0);
  for (const [x, y] of g.piece.cells) if (y >= 0) g.board[y] = g.board[y]!.slice(0, x) + g.piece.kind + g.board[y]!.slice(x + 1);
  const left = g.board.filter((r) => r.includes(".")), n = 20 - left.length;
  g.board = [...Array(n).fill(".".repeat(10)), ...left]; g.score += [0, 100, 300, 500, 800][n]! * g.level; g.lines += n; g.level = 1 + Math.floor(g.lines / 10); g.used = false;
  if (out) { g.over = true; return; }
  place(g, take(g));
}
const shift = (g: Game, dx: number, dy: number): boolean => { const at = cells({ ...g, x: g.x + dx, y: g.y + dy }); if (!free(g, at)) return false; g.x += dx; g.y += dy; g.piece = { ...g.piece, cells: at }; return true; };
export function act(old: Game, a: Action): Game {
  if (old.over) return old;
  const g = { ...old, board: [...old.board] };
  if (a === "left") shift(g, -1, 0); else if (a === "right") shift(g, 1, 0);
  else if (a === "tick") { if (!shift(g, 0, 1)) lock(g); } else if (a === "down") { if (shift(g, 0, 1)) g.score += 1; else lock(g); }
  else if (a === "drop") { while (shift(g, 0, 1)) g.score += 2; lock(g); }
  else if (a === "rotate" && g.piece.kind !== "O") { const n = g.piece.kind === "I" ? 4 : 3, box = g.box.map(([x, y]) => [n - 1 - y!, x!]); for (const dx of [0, -1, 1, -2, 2]) { const at = cells({ box, x: g.x + dx, y: g.y }); if (free(g, at)) { g.box = box; g.x += dx; g.piece = { ...g.piece, cells: at }; break; } } }
  else if (a === "hold" && !g.used) { const k = g.held; g.held = g.piece.kind; g.used = true; place(g, k ?? take(g)); }
  return g;
}
export function ghost(g: Game): [number, number][] { const h = { ...g }; while (shift(h, 0, 1)); return h.piece.cells; }
export const speed = (l: number) => Math.max(60, Math.round(1000 * 0.85 ** (l - 1)));
