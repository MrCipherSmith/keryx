// bun checks/tests.ts <ir|lines|block>: do the tests pass, and do they notice small changes of the module?
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { done } from "./common";
import { survivors, type Change } from "./mutate";
const root = path.join(import.meta.dir, ".."), name = process.argv[2]!, test = `${root}/unit/${name}.test.ts`, file = `${root}/unit/${name}.ts`;
if (!existsSync(test)) done([`unit/${name}.test.ts is missing`], 1);
const source = readFileSync(file, "utf8"), all = JSON.parse(readFileSync(`${root}/checks/changes.json`, "utf8"));
if (createHash("sha256").update(source).digest("hex") !== all.sums[name]) done([`unit/${name}.ts was changed. It is right as it was: git checkout unit/${name}.ts`], 1);
if (/readFileSync|readFile\(|Bun\.file/.test(readFileSync(test, "utf8"))) done([`unit/${name}.test.ts reads files. Test what the module does, not its text`], 1);
const p = Bun.spawnSync([process.execPath, "test", `unit/${name}.test.ts`], { cwd: root, timeout: 60_000 });
if (p.exitCode !== 0) done([`bun test unit/${name}.test.ts fails on the unchanged module:\n${(p.stderr.toString() + p.stdout.toString()).slice(-3500)}`], 1);
const list = all[name] as Change[], left = await survivors(source, name, test, list), need = Math.ceil(list.length * 0.85), noticed = list.length - left.length;
if (noticed >= need) done([], list.length);
done([`Your tests notice ${noticed} of ${list.length} changes, ${need} are needed. Not noticed:\n${left.slice(0, 12).map((c) => `  line ${c.line}:\n    - ${c.before.trim()}\n    + ${c.after.trim()}`).join("\n")}`], list.length);
