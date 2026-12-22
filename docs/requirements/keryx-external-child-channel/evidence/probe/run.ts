// Spawns one argv in a cwd with stdin closed; records stdout/stderr/exit.
// Usage: bun run.ts <label> <cwd> <argv-json> [timeoutSec]
import { writeFileSync } from "node:fs";
const [label, cwd, argvJson, timeoutArg] = process.argv.slice(2);
const argv: string[] = JSON.parse(argvJson!);
const out = `${import.meta.dir}/../runs/${label}`;
writeFileSync(`${out}.argv.json`, JSON.stringify(argv, null, 1));
const started = Date.now();
const proc = Bun.spawn(argv, { cwd: cwd!, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env });
const timer = setTimeout(() => proc.kill(), Number(timeoutArg ?? 240) * 1000);
const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
const exit = await proc.exited;
clearTimeout(timer);
writeFileSync(`${out}.stdout`, stdout);
writeFileSync(`${out}.stderr`, stderr);
writeFileSync(`${out}.exit.json`, JSON.stringify({ exit, ms: Date.now() - started }));
console.log(JSON.stringify({ label, exit, ms: Date.now() - started, stdoutBytes: stdout.length, stderrBytes: stderr.length }));
