// Games played by the reference engine: what a correct engine must answer after every action.
import { act, ghost, newGame, type Action, type Game } from "./engine";
let r = 12345; const rnd = (n: number) => { r = (Math.imul(r, 1103515245) + 12345) & 0x7fffffff; return (r >> 8) % n; };
const snap = (g: Game, before?: Game) => ({ p: g.piece.kind + g.piece.cells.flat().join(","), n: g.next.join(""), h: g.held, s: g.score, l: g.lines, v: g.level, ...(before && before.board.join() === g.board.join() ? {} : { b: g.board.join("/") }), ...(g.over ? { over: true } : {}) });
function best(g: Game): Action[] {
  let top = -1e9, out: Action[] = ["drop"];
  for (let t = 0; t < 4; t++) for (let dx = -5; dx <= 5; dx++) {
    const plan: Action[] = [...Array(t).fill("rotate"), ...Array(Math.abs(dx)).fill(dx < 0 ? "left" : "right"), "drop"]; let h = g; for (const a of plan) h = act(h, a);
    let holes = 0, high = 0, bumps = 0, last = -1; for (let x = 0; x < 10; x++) { let seen = false, tall = 0; for (let y = 0; y < 20; y++) { if (h.board[y]![x] !== ".") { if (!seen) tall = 20 - y; seen = true; } else if (seen) holes++; } high += tall; if (last >= 0) bumps += Math.abs(tall - last); last = tall; }
    const v = (h.lines - g.lines) * 8 - holes * 7 - high * 0.5 - bumps * 2 - (h.over ? 1e6 : 0); if (v > top) { top = v; out = plan; }
  }
  return out;
}
export interface Trace { stage: number; seed: number; actions: Action[]; states: ReturnType<typeof snap>[]; ghosts?: string[] }
const traces: Trace[] = [];
function play(stage: number, seed: number, choose: (g: Game, i: number) => Action[] | undefined, stop: (g: Game, was: Game) => boolean, max: number) {
  let g = newGame(seed); const t: Trace = { stage, seed, actions: [], states: [snap(g)], ...(stage === 4 ? { ghosts: [ghost(g).flat().join(",")] } : {}) };
  for (let i = 0; t.actions.length < max; i++) { const plan = choose(g, i); if (!plan) break; for (const a of plan) { const was = g, now = act(g, a); if (stop(now, was)) { traces.push(t); return; } g = now; t.actions.push(a); t.states.push(snap(g, was)); t.ghosts?.push(g.over ? "" : ghost(g).flat().join(",")); if (g.over) { traces.push(t); return; } } }
  traces.push(t);
}
const from = (list: Action[]) => () => [list[rnd(list.length)]!];
const count = (g: Game) => g.board.join("").replaceAll(".", "").length;
for (let s = 1; s <= 30; s++) play(1, s * 77, from(["left", "left", "right", "right", "tick"]), (g, w) => count(g) !== count(w), 40);
for (let s = 1; s <= 25; s++) play(2, s * 131, from(["left", "right", "rotate", "rotate", "down", "tick", "tick", "drop"]), (g) => g.lines > 0 || g.over, 300);
for (let s = 1; s <= 8; s++) play(3, s * 977, (g) => { const p = best(g); return rnd(3) ? p : ["tick", ...p]; }, (g) => g.over, 900);
for (let s = 1; s <= 6; s++) play(4, s * 401, (g) => (rnd(5) === 0 ? ["hold", ...(rnd(2) ? ["hold" as Action] : [])] : best(g)), () => false, 500);
for (let s = 1; s <= 10; s++) play(4, s * 53, from(["left", "right", "rotate", "down", "tick", "drop", "hold"]), () => false, 400);
export default traces;
