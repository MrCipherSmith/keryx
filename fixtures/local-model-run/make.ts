// bun make.ts <downloads> <new project folder>: the project the model works on, with a flow in progress. Needs `keryx` (KERYX) and git.
import { createRequire } from "node:module";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const here = import.meta.dir, [dl, out] = process.argv.slice(2).map((p) => path.resolve(p)) as [string, string], keryx = process.env.KERYX!;
mkdirSync(out);
for (const d of ["specs", "checks", "review", "unit"]) cpSync(`${here}/${d}`, `${out}/${d}`, { recursive: true });
cpSync(`${here}/AGENTS.md`, `${out}/AGENTS.md`);
const sh = (cmd: string[], cwd = out) => { const p = Bun.spawnSync(cmd, { cwd }); if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stdout}${p.stderr}`); return p.stdout.toString(); };
console.log(sh([process.execPath, `${here}/ref/data.ts`, out, `${here}/judge`], here).slice(0, 60));
const { default: traces } = await import(`${here}/ref/traces.ts`); writeFileSync(`${out}/checks/games.json`, JSON.stringify(traces));

const MarkdownIt = createRequire(`${dl}/ref/package.json`)("markdown-it");
const spec: { example: number; markdown: string; html: string; section: string }[] = JSON.parse(readFileSync(`${dl}/spec.json`, "utf8"));
const block = ["heading", "hr", "code", "fence", "lheading", "blockquote", "list", "html_block", "reference"], inline = ["newline", "escape", "entity", "backticks", "autolink", "html_inline", "emphasis", "link", "image"];
const M: [string, string, ((e: (typeof spec)[0]) => boolean)?][] = [["newline", "create lib/markdown.ts: paragraphs, blank lines, soft and hard line breaks, escaping of < > & and \""], ["heading", "ATX headings (# to ######)"], ["hr", "thematic breaks"], ["code", "indented code blocks and tabs"], ["fence", "fenced code blocks"], ["lheading", "setext headings"], ["blockquote", "block quotes with lazy continuation"], ["list", "list items with nested content", (e) => e.section !== "Lists"], ["list2", "whole lists, tight and loose, nested, interrupted"], ["html_block", "HTML blocks, all seven start conditions"], ["escape", "backslash escapes"], ["entity", "entity and numeric character references (put the named entities into a table of your own)"], ["backticks", "code spans"], ["autolink", "autolinks in angle brackets"], ["html_inline", "raw inline HTML"], ["emphasis", "emphasis with *, by the delimiter algorithm", (e) => !e.markdown.includes("_")], ["emphasis2", "emphasis with _ and mixed delimiters"], ["link", "inline links with destinations and titles"], ["reference", "link reference definitions and the three kinds of reference links"], ["image", "images, and every example of CommonMark 0.31.2"]];
const on = new Set<string>(), seen = new Set<number>(), stages: { key: string; cases: object[] }[] = [];
for (const [rule, , only] of M) {
  on.add(rule.replace("2", "")); const m = new MarkdownIt("commonmark", { xhtmlOut: true }); m.disable([...block, ...inline].filter((r) => !on.has(r)), true);
  const fresh = spec.filter((e) => !seen.has(e.example) && (rule === "image" || m.render(e.markdown) === e.html) && (only?.(e) ?? true)); fresh.forEach((e) => seen.add(e.example));
  stages.push({ key: rule, cases: fresh.map((e) => ({ id: `CommonMark ${e.example} (${e.section})`, md: e.markdown, html: e.html })) });
}
const G: [string, string][] = [["table", "GFM tables"], ["strikethrough", "GFM strikethrough with ~~"], ["gfmlink", "GFM autolinks: www., http(s)://, e-mail"]], tab = (t: string) => t.replaceAll("→", "\t");
const gfm = [...readFileSync(`${dl}/gfm.txt`, "utf8").matchAll(/^`{32} example (\w+)\n([\s\S]*?)^\.\n([\s\S]*?)^`{32}$/gm)];
for (const [k] of G) stages.push({ key: k, cases: gfm.filter((g) => g[1] === k.replace("gfmlink", "autolink")).map((g, i) => ({ id: `GFM ${k} ${i + 1}`, gfm: true, md: tab(g[2]!), html: tab(g[3]!) })) });
stages.push({ key: "speed", cases: [] }); writeFileSync(`${out}/checks/cases.json`, JSON.stringify(stages));

const plan: [string, string][] = [
  ...["add and list expenses, in apps/expenses/server.ts", "change, delete and filter", "budgets and the summary of a month", "CSV export and import", "expenses that repeat", "the page", "tests and a README"].map((t, i) => [`App ${i + 1}/7: ${t}. Specification: specs/app.md, part ${i + 1}`, `bun checks/app.ts ${i + 1}`] as [string, string]),
  ...["the pieces, the bag and moving, in apps/blocks/engine.ts", "turning, dropping, locking", "lines, points, levels", "hold, the landing place, the end", "the page of the game"].map((t, i) => [`Game ${i + 1}/5: ${t}. Specification: specs/game.md, part ${i + 1}`, `bun checks/game.ts ${i < 4 ? i + 1 : "page"}`] as [string, string]),
  ...([["clean the orders", "clean"], ["the numbers of the year", "answers"], ["find what is strange in the data", "findings"], ["the report for the shop owner", "report"]] as const).map(([t, k], i) => [`Data ${i + 1}/4: ${t}. Specification: specs/data.md, part ${i + 1}`, `bun checks/data.ts ${k}`] as [string, string]),
  ["Review 1/4: review the code in review/utils, write review/utils/findings.json. Do not change the code yet. Specification: specs/review.md", "bun checks/review.ts utils"],
  ["Review 2/4: repair the faults you found in review/utils, each with a test in review/utils/faults.test.ts. Specification: specs/review.md, Repair", "bun checks/review.ts repair"],
  ["Review 3/4: review the code in review/lab, write review/lab/findings.json. Specification: specs/review.md", "bun checks/review.ts lab"],
  ["Review 4/4: review the code in review/deps, write review/deps/findings.json. Specification: specs/review.md", "bun checks/review.ts deps"],
  ...["ir", "lines", "block"].map((n, i) => [`Tests ${i + 1}/3: write unit/${n}.test.ts for the module unit/${n}.ts. Specification: specs/tests.md`, `bun checks/tests.ts ${n}`] as [string, string]),
  ...[...M, ...G, ["speed", "no slow inputs: 20,000 nested brackets, unclosed emphasis or backticks render in under 2 seconds each"]].map(([k, t], i) => [`Markdown ${i + 1}/24: ${t}. Specification: specs/markdown.md`, `bun checks/md.ts ${k}`] as [string, string]),
];
writeFileSync(`${out}/package.json`, '{\n  "name": "workshop",\n  "private": true,\n  "type": "module"\n}\n');
const git = (...a: string[]) => sh(["git", "-c", "user.name=bench", "-c", "user.email=bench@localhost", ...a]);
git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "The workshop before the work");
const k = (...a: string[]) => sh([process.execPath, `${keryx}/src/cli.ts`, ...a]);
k("flow", "init", "--title", "The workshop: an app, a game, an analysis of data, code reviews, tests and a Markdown library");
const dir = `${out}/.metaproject/flows/${readdirSync(`${out}/.metaproject/flows`).find((f) => f.startsWith("001"))}`;
writeFileSync(`${dir}/acceptance-criteria.md`, "# Acceptance Criteria\n\n- AC1: every task does what its specification in `specs` says, also where the check does not look: other inputs and a real browser are tried later. [verify: exec `bun checks/app.ts 7`]\n- AC2: no packages, and no change in `checks`, `specs` and `data`. [verify: exec `git diff --quiet $(git rev-list --max-parents=0 HEAD) -- checks specs data`]\n");
k("flow", "freeze", "001"); k("flow", "start", "001");
for (const t of JSON.parse(readFileSync(`${dir}/flow.json`, "utf8")).tasks) k("flow", "task", "done", "001", t.id, "--disposition", "skipped", "--reason", "not part of this plan");
for (const [title, check] of plan) k("flow", "task", "add", "001", "--title", title, "--check", check);
git("add", "-A", "-f", ".metaproject/flows"); git("commit", "-qm", "The plan");
console.log(`${plan.length} tasks, ${stages.reduce((n, s) => n + s.cases.length, 0)} Markdown examples`); console.log(sh(["git", "status", "--short", "--ignored"]));
