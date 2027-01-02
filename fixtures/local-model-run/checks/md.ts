// bun checks/md.ts <stage>: the examples of that stage and of every stage before it.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { done, project } from "./common";
const root = path.join(import.meta.dir, ".."), key = process.argv[2]!;
const stages: { key: string; cases: { id: string; md: string; html: string; gfm?: boolean }[] }[] = JSON.parse(readFileSync(`${root}/checks/cases.json`, "utf8")), skip: string[] = existsSync(`${root}/checks/skip.json`) ? JSON.parse(readFileSync(`${root}/checks/skip.json`, "utf8")) : [];
const at = stages.findIndex((s) => s.key === key); if (at < 0) done([`unknown stage ${key}`], 1);
const fail = project("lib"); let total = 0; const show = (v: string) => { const s = JSON.stringify(v) ?? "nothing"; return s.length > 700 ? `${s.slice(0, 700)}…` : s; };
const { renderMarkdown } = await import(`${root}/lib/markdown.ts`);
for (const s of stages.slice(0, at + 1).filter((x) => x.key === key || !skip.includes(x.key)).reverse()) {
  for (const c of s.cases) { total++; let got: string; try { got = renderMarkdown(c.md, c.gfm ? { gfm: true } : undefined); } catch (e) { got = `threw ${e}`; } if (got !== c.html) fail.push(`${s.key === key ? "" : `BROKEN AGAIN, stage ${s.key}: `}${c.id}\n  input:    ${show(c.md)}\n  expected: ${show(c.html)}\n  got:      ${show(got)}`); }
  if (s.key === "speed") {
    const n = 20_000, slow: Record<string, string> = { brackets: "[".repeat(n) + "a" + "]".repeat(n), links: "[a](".repeat(n), images: "![a".repeat(n), stars: "*a **a ".repeat(n), underscores: "a_".repeat(n) + "_b", backticks: Array.from({ length: 600 }, (_, i) => "e" + "`".repeat(i)).join(""), quotes: "> ".repeat(2_000) + "a", markers: Array.from({ length: 300 }, (_, i) => `${"  ".repeat(i)}* a`).join("\n"), html: "<a ".repeat(n), entities: "&a".repeat(n), references: Array.from({ length: 5_000 }, (_, i) => `[r${i}]: /u\n`).join("") };
    for (const [name, text] of Object.entries(slow)) { total++; const t = performance.now(); let err = ""; try { renderMarkdown(text); } catch (e) { err = ` and threw ${String(e).slice(0, 200)}`; } const ms = performance.now() - t; if (ms > 2_000 || err) fail.push(`speed, ${name}: ${Math.round(ms)} ms for ${text.length} characters${err}`); }
  }
}
done(fail, total);
