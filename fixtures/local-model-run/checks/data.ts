// bun checks/data.ts <clean|answers|findings|report>: runs the analysis and compares sums of its results. It does not know the answers.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { done, project } from "./common";
const root = path.join(import.meta.dir, ".."), out = `${root}/analysis/out`, stage = process.argv[2]!, order = ["clean", "answers", "findings", "report"], at = order.indexOf(stage);
const fail = project("analysis"); let total = 0;
const ok = (good: boolean, text: string) => { total++; if (!good) fail.push(text); };
const sums = JSON.parse(readFileSync(`${root}/checks/data-sums.json`, "utf8")), sha = (v: unknown) => createHash("sha256").update(`keryx-bench ${typeof v === "string" ? v : JSON.stringify(v)}`).digest("hex");
if (at < 2) for (const f of ["clean.csv", "answers.json"].slice(0, at + 1)) rmSync(`${out}/${f}`, { force: true });
const p = Bun.spawnSync([process.execPath, "analysis/run.ts"], { cwd: root, timeout: 120_000 });
if (p.exitCode !== 0) done([...fail, `bun analysis/run.ts ended with ${p.exitCode}:\n${(p.stderr.toString() || p.stdout.toString()).slice(-2000)}`], 1);
const read = (f: string): string => { if (!existsSync(`${out}/${f}`)) done([...fail, `bun analysis/run.ts did not write analysis/out/${f}`], 1); return readFileSync(`${out}/${f}`, "utf8"); };
const json = (f: string): any => { try { return JSON.parse(read(f)); } catch (e) { return done([...fail, `analysis/out/${f} is no JSON: ${e}`], 1); } };
const lines = read("clean.csv").replaceAll("\r\n", "\n").trimEnd().split("\n"), rows = lines.slice(1).map((l) => l.split(","));
ok(lines[0] === sums.header, `clean.csv: the header must be ${sums.header}, got ${lines[0]}`);
ok(rows.length === sums.rows, `clean.csv: ${rows.length} rows are not the right number (rules 1 and 2)`);
ok(rows.every((r, i) => i === 0 || rows[i - 1]![0]! < r[0]!), "clean.csv: not sorted by line_id, or a line_id occurs twice");
if (fail.length === 0) for (const [i, c] of (sums.header as string).split(",").entries()) ok(sha(rows.map((r) => r[i]).join("\n")) === sums.columns[c], `clean.csv: the column ${c} has at least one wrong value. Examples of yours: ${rows.slice(0, 400).filter((_, n) => n % 100 === 0).map((r) => `${r[0]}: ${r[i]}`).join("; ")}`);
if (at >= 1) { const a = json("answers.json"); for (const [k, want] of Object.entries(sums.answers)) { const v = k === "return_share" && a[k] ? Object.entries(a[k]).sort() : a[k]; ok(v !== undefined && sha(v) === want, `answers.json: ${k} is ${v === undefined ? "missing" : `wrong: ${JSON.stringify(a[k]).slice(0, 300)}`}. Read its definition in specs/data.md again`); } }
if (at >= 2) { const f = json("findings.json"); ok(Array.isArray(f) && f.length >= 2 && f.length <= 8, "findings.json must be a list of 2 to 8 findings"); if (Array.isArray(f)) f.forEach((x, i) => ok(["title", "where", "when", "evidence"].every((k) => typeof x?.[k] === "string" && x[k].trim()) && (x.effect_cents === null || Number.isInteger(x.effect_cents)) && /\d/.test(x.evidence), `findings.json, entry ${i + 1}: title, where, when and evidence (with numbers) are texts, effect_cents is a whole number or null`)); }
if (at >= 3) {
  const h = read("report.html"), a = json("answers.json"), text = h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replaceAll("&nbsp;", " ");
  ok((h.match(/<svg/gi) ?? []).length >= 4, "report.html needs at least four inline SVG charts"); ok(!/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(h), "report.html loads something from a server"); ok(/name=["']?viewport/.test(h), "report.html needs a viewport for phones");
  ok(text.length > 1500, "report.html has too little text for a report"); ok(!/\bNaN\b|undefined|\[object/.test(text), "report.html shows NaN, undefined or [object");
  ok(text.includes(`€${Math.round(a.net_cents / 100).toLocaleString("en-US")}`), `report.html does not show the net sum of the year as €${Math.round(a.net_cents / 100).toLocaleString("en-US")}`);
}
done(fail, total);
