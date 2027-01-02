import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
export interface Change { line: number; before: string; after: string }
const SWAPS: [RegExp, string][] = [[/===/g, "!=="], [/!==/g, "==="], [/ < /g, " <= "], [/ <= /g, " < "], [/ > /g, " >= "], [/ >= /g, " > "], [/&&/g, "||"], [/\|\|/g, "&&"], [/ \+ /g, " - "], [/ - /g, " + "], [/\btrue\b/g, "false"], [/\bfalse\b/g, "true"], [/\bbreak;/g, ";"], [/\bcontinue;/g, ";"], [/(?<![\w."'#-])1(?![\w."'-])/g, "2"], [/(?<![\w."'#-])0(?![\w."'-])/g, "1"]];
/** Every small change of the code: comments, types and imports stay. */
export function changes(source: string): Change[] {
  const out: Change[] = []; let comment = false;
  for (const [i, text] of source.split("\n").entries()) {
    const t = text.trim();
    if (t.startsWith("/*")) comment = true;
    const skip = comment || t.startsWith("//") || /^(import|export (type|interface)|\|)/.test(t); if (t.includes("*/")) comment = false;
    if (skip) continue;
    const code = text.replace(/\s\/\/.*$/, "");
    for (const [from, to] of SWAPS) for (const m of code.matchAll(from)) out.push({ line: i + 1, before: text, after: text.slice(0, m.index) + to + text.slice(m.index + m[0].length) });
  }
  return out;
}
/** Runs the tests `test` against the module with each change; returns those the tests do not notice. */
export async function survivors(source: string, name: string, test: string, list: readonly Change[]): Promise<Change[]> {
  const left: Change[] = [], queue = [...list];
  await Promise.all(Array.from({ length: 4 }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "change-")); cpSync(test, `${dir}/${name}.test.ts`);
    for (let c = queue.shift(); c; c = queue.shift()) {
      const lines = source.split("\n"); lines[c.line - 1] = c.after; writeFileSync(`${dir}/${name}.ts`, lines.join("\n"));
      const p = Bun.spawn([process.execPath, "test", `${name}.test.ts`], { cwd: dir, stdout: "ignore", stderr: "ignore" });
      const timer = setTimeout(() => p.kill("SIGKILL"), 8_000); const code = await p.exited; clearTimeout(timer);
      if (code === 0) left.push(c);
    }
    rmSync(dir, { recursive: true, force: true });
  }));
  return left.sort((a, b) => a.line - b.line);
}
