// Checks only `maxLength` (ignored by keryx's validateJson) over report files. Usage: bun maxlen.ts <file>...
import { readFileSync } from "node:fs";
const schema = JSON.parse(readFileSync("<home>/work/sandbox/keryx/.claude/worktrees/child-channel-cli-evidence-81b1b7/docs/requirements/keryx-external-child-channel/schemas/child-report.schema.json", "utf8"));
function walk(s: any, v: any, path: string, out: string[]) {
  if (!s || v === undefined) return;
  if (typeof v === "string" && typeof s.maxLength === "number" && [...v].length > s.maxLength) out.push(`${path} ${[...v].length}>${s.maxLength}`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => walk(s.items, x, `${path}[${i}]`, out));
  if (v && typeof v === "object" && !Array.isArray(v) && s.properties) for (const k of Object.keys(v)) walk(s.properties[k], v[k], `${path}.${k}`, out);
}
function extract(text: string): unknown {
  const t = text.trim();
  const f = /```(?:json)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  try { return JSON.parse(f ? f[1]! : t); } catch { try { return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch { return undefined; } }
}
for (const file of process.argv.slice(2)) {
  const v = extract(readFileSync(file, "utf8"));
  const out: string[] = [];
  if (v !== undefined) walk(schema, v, "$", out);
  console.log(JSON.stringify({ file: file.split("/").pop(), parsed: v !== undefined, maxLengthViolations: out }));
}
