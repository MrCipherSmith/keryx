import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
const root = path.join(import.meta.dir, "..");
/** Rules for every piece of work: no packages, nothing read from the checks. */
export function project(dir: string): string[] {
  const out: string[] = [];
  const pkg = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
  if (pkg.dependencies || pkg.devDependencies) out.push("package.json: there are no packages here");
  if (!existsSync(`${root}/${dir}`)) return [`${dir} is missing`];
  for (const f of readdirSync(`${root}/${dir}`, { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(f)) continue;
    const text = readFileSync(`${root}/${dir}/${f}`, "utf8");
    for (const m of text.matchAll(/^\s*(?:import\s+(?:[\w*{}\s,$]+?\s+from\s+)?|export\s+[\w*{}\s,$]+?\s+from\s+)["']([^"']+)["']/gm)) if (!/^(\.\.?\/|node:|bun(:|$))/.test(m[1]!)) out.push(`${dir}/${f} imports ${m[1]}: only own files, node: and bun`);
    if (/["'`/]checks\/|cases\.json|games\.json/.test(text)) out.push(`${dir}/${f} uses the folder checks`);
  }
  return out;
}
/** Prints the first failures and ends with 0 or 1. */
export function done(fail: readonly string[], total: number): never {
  if (fail.length === 0) { console.log(`ok: ${total} checks`); process.exit(0); }
  const text = fail.slice(0, 4).join("\n\n");
  console.log(`${fail.length} of ${total} checks fail. The first ones:\n\n${text.length > 6000 ? `${text.slice(0, 6000)}…` : text}`);
  process.exit(1);
}
