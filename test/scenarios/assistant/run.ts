// `bun run scenarios:assistant [--record <scenario>]` (AV-1.3).
//
// Without a flag: every assistant scenario, replaying its recording. With `--record <scenario>`: that scenario only, its
// model replaced by the live provider the assistant chat is configured with, and `recordings/<scenario>.jsonl` (with its
// fingerprint file) rewritten from what the model answered. Needs network and credentials; the owner runs it, never CI.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { RECORD_ENV, recordCommand } from "./recording";

const dir = import.meta.dir;
const args = process.argv.slice(2);
const recordAt = args.indexOf("--record");

function scenarioFiles(): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(".scenario.test.ts"));
}

let files: string[] = [path.join(dir, "")];
const env: Record<string, string | undefined> = { ...process.env };
const passthrough = args.filter((_, index) => recordAt === -1 || (index !== recordAt && index !== recordAt + 1));

if (recordAt !== -1) {
  const scenario = args[recordAt + 1];
  if (scenario === undefined || scenario.startsWith("-")) {
    console.error(`scenarios:assistant: --record needs a scenario name, e.g. ${recordCommand("telegram-question")}`);
    process.exit(2);
  }
  // The files that run a scenario of that name: `startWorld({ scenario: "<name>" ...`.
  const owners = scenarioFiles().filter((name) => readFileSync(path.join(dir, name), "utf8").includes(`scenario: "${scenario}"`));
  if (owners.length === 0) {
    console.error(`scenarios:assistant: no scenario named "${scenario}". Known: ${readdirSync(path.join(dir, "recordings")).filter((n) => n.endsWith(".jsonl")).map((n) => n.replace(/\.jsonl$/, "")).join(", ")}`);
    process.exit(2);
  }
  files = owners.map((name) => path.join(dir, name));
  env[RECORD_ENV] = scenario;
  console.error(`Recording "${scenario}" against the live provider; ${owners.join(", ")} will run with it. Rounds are written to recordings/${scenario}.jsonl when the run ends.`);
}

const child = Bun.spawn(["bun", "test", "--timeout", recordAt === -1 ? "20000" : "180000", ...files, ...passthrough], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exit(await child.exited);
