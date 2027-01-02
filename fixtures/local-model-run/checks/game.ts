// bun checks/game.ts <1-4|page>: replays games and compares every step with the specification.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { done, project } from "./common";
const root = path.join(import.meta.dir, ".."), dir = `${root}/apps/blocks`, stage = process.argv[2]!;
const fail: string[] = project("apps/blocks"); let total = 0;
const say = (t: string) => { fail.push(t); };
const e = await import(`${dir}/engine.ts`);
const key = (c: unknown) => JSON.stringify(c);
if (stage !== "page") {
  const k = Number(stage), traces = JSON.parse(readFileSync(`${root}/checks/games.json`, "utf8")).filter((t: any) => t.stage <= k).reverse();
  for (const t of traces) {
    let g: any, board = ""; 
    try { g = e.newGame(t.seed); } catch (x) { say(`newGame(${t.seed}) threw ${x}`); continue; }
    for (let i = 0; i < t.states.length; i++) {
      const want = t.states[i]; total++;
      const where = `seed ${t.seed}, after ${i} actions${i ? ` (last: ${t.actions.slice(Math.max(0, i - 6), i).join(" ")})` : ""}`;
      if (i > 0) {
        const was = key(g); let now: any;
        try { now = e.act(g, t.actions[i - 1]); } catch (x) { say(`${where}: act threw ${x}`); break; }
        if (key(g) !== was) { say(`${where}: act changed the game it got`); break; }
        g = i % 7 === 0 ? JSON.parse(key(now)) : now;
      }
      if (want.b !== undefined) board = want.b;
      if (want.over) { if (g.over !== true) say(`${where}: over must be true`); else if (key(e.act(g, "left")) !== key(g)) say(`${where}: after the end act must change nothing`); break; }
      const bad: string[] = [];
      const cmp = (name: string, got: unknown, exp: unknown) => { if (key(got) !== key(exp)) bad.push(`${name}\n    expected ${key(exp)}\n    got      ${key(got)}`); };
      cmp("over", g.over, false);
      cmp("piece (kind, then x,y of its cells)", `${g.piece?.kind}${g.piece?.cells?.flat().join(",")}`, want.p);
      cmp("next", g.next?.join(""), want.n);
      if (g.board?.join("/") !== board) bad.push(`board\n    expected\n      ${board.replaceAll("/", "\n      ")}\n    got\n      ${Array.isArray(g.board) ? g.board.join("\n      ") : g.board}`);
      if (k >= 3) { cmp("score", g.score, want.s); cmp("lines", g.lines, want.l); cmp("level", g.level, want.v); }
      if (k >= 4) { cmp("held", g.held, want.h); if (t.ghosts) cmp("ghost", e.ghost(g).flat().join(","), t.ghosts[i]); }
      if (bad.length) { say(`${where}:\n  ${bad.slice(0, 2).join("\n  ")}`); break; }
    }
  }
  if (k >= 3) for (const [l, ms] of [[1, 1000], [2, 850], [5, 522], [10, 232], [18, 63], [19, 60], [40, 60]] as const) { total++; if (e.speed(l) !== ms) say(`speed(${l}) must be ${ms}, got ${e.speed(l)}`); }
} else {
  const out = `${dir}/dist/index.html`; rmSync(out, { force: true });
  const p = Bun.spawnSync([process.execPath, `${dir}/build.ts`], { cwd: root });
  total++; if (p.exitCode !== 0 || !existsSync(out)) say(`build.ts made no dist/index.html: exit ${p.exitCode} ${p.stderr.toString().slice(-600)}`);
  else {
    const html = readFileSync(out, "utf8");
    for (const [name, ok] of [["no address of another server", !/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html)], ["no other file", !/<script[^>]+src=|<link[^>]+stylesheet|^\s*import\s.*from/im.test(html)], ["a canvas with id board", /<canvas[^>]*id=["']?board/.test(html)], ...["score", "lines", "level", "best"].map((id) => [`an element with id ${id}`, new RegExp(`id=["']?${id}["'\\s>]`).test(html)]), ["a viewport for phones", /name=["']?viewport/.test(html)], ["buttons for a phone", /<button/i.test(html)], ["window.game", /window\.game|defineProperty\(window/.test(html)], ["localStorage for the best score", html.includes("localStorage")], ["the address ?seed=", html.includes("seed")], ["the key P", /["'`](?:p|P|KeyP)["'`]/.test(html)]] as [string, boolean][]) { total++; if (!ok) say(`the page lacks: ${name}`); }
    const scripts = [...html.matchAll(/<script(?![^>]*json)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!);
    for (const s of scripts) { total++; try { new Bun.Transpiler({ loader: "js" }).transformSync(s); } catch (x) { say(`a script of the page has a syntax error: ${String(x).slice(0, 300)}`); } }
  }
}
done(fail, total);
