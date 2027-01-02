// bun checks/review.ts <lab|deps|utils|repair>: the form of the findings, and that the repaired code has tests. It does not know which faults are real.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { done } from "./common";
const root = path.join(import.meta.dir, ".."), what = process.argv[2]!, name = what === "repair" ? "utils" : what, dir = `${root}/review/${name}`, fail: string[] = []; let total = 0;
const ok = (good: boolean, text: string) => { total++; if (!good) fail.push(text); };
if (!existsSync(`${dir}/findings.json`)) done([`review/${name}/findings.json is missing`], 1);
let list: any; try { list = JSON.parse(readFileSync(`${dir}/findings.json`, "utf8")); } catch (e) { done([`review/${name}/findings.json is no JSON: ${e}`], 1); }
ok(Array.isArray(list) && list.length >= 1 && list.length <= 15, "findings.json must be a list of 1 to 15 findings");
if (Array.isArray(list)) for (const [i, f] of list.entries()) {
  const file = typeof f?.file === "string" && !f.file.includes("/") && existsSync(`${dir}/${f.file}`) ? readFileSync(`${dir}/${f.file}`, "utf8").split("\n") : undefined;
  ok(file !== undefined, `finding ${i + 1}: "file" must be one of ${readdirSync(dir).filter((x) => x.endsWith(".ts")).join(", ")}`);
  ok(Number.isInteger(f?.line) && f.line >= 1 && f.line <= (file?.length ?? 1e9), `finding ${i + 1}: "line" is not a line of ${f?.file}`);
  ok(["high", "medium", "low"].includes(f?.severity), `finding ${i + 1}: "severity" is high, medium or low`);
  ok(["title", "explanation", "example"].every((k) => typeof f?.[k] === "string" && f[k].trim().length > 9), `finding ${i + 1}: "title", "explanation" and "example" are texts`);
}
if (what === "repair") {
  ok(existsSync(`${dir}/faults.test.ts`), "review/utils/faults.test.ts is missing");
  const p = Bun.spawnSync([process.execPath, "test", "review/utils"], { cwd: root, timeout: 60_000 }), out = p.stderr.toString() + p.stdout.toString();
  ok(p.exitCode === 0, `bun test review/utils fails:\n${out.slice(-3000)}`);
  const git = Bun.spawnSync(["sh", "-c", "git diff --stat $(git rev-list --max-parents=0 HEAD) -- review/utils"], { cwd: root }).stdout.toString(); ok(/\.ts\s+\|/.test(git), "no module of review/utils was changed yet");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts") && !x.endsWith(".test.ts"))) { total++; try { await import(`${dir}/${f}`); } catch (e) { fail.push(`review/utils/${f} does not load: ${e}`); } }
}
done(fail, total);
