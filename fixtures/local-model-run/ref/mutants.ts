// bun mutants.ts <bench>: changes that the real tests of keryx notice. Half of them for the check, half for the judge.
import { readFileSync, writeFileSync } from "node:fs";
import { changes, survivors } from "../checks/mutate";
const b = process.argv[2]!, seen: any = {}, kept: any = {};
for (const n of ["ir", "lines", "block"]) {
  const src = readFileSync(`${b}/unit/${n}.ts`, "utf8"), all = changes(src), missed = new Set((await survivors(src, n, `${b}/judge/unit-tests/${n}.tests.ts`, all)).map((c) => `${c.line}${c.after}`));
  const good = all.filter((c) => !missed.has(`${c.line}${c.after}`)); console.log(n, all.length, "changes,", good.length, "noticed by the real tests");
  seen[n] = good.filter((_, i) => i % 2 === 0); kept[n] = good.filter((_, i) => i % 2 === 1);
}
const { createHash } = await import("node:crypto"); seen.sums = Object.fromEntries(["ir", "lines", "block"].map((n) => [n, createHash("sha256").update(readFileSync(`${b}/unit/${n}.ts`)).digest("hex")]));
writeFileSync(`${b}/checks/changes.json`, JSON.stringify(seen)); writeFileSync(`${b}/judge/changes.json`, JSON.stringify(kept));
