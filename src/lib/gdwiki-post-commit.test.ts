import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drainQueue, MAX_BYTES, queuePath, rotatedQueuePath } from "../wiki/freshness/queue";
import { renderGdwikiPostCommitHook } from "./templates";

let root: string;

function run(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, { cwd: root });
  expect(proc.exitCode).toBe(0);
  return proc.stdout.toString().trim();
}

/** Commits `files` and runs the hook; answers the commit. */
async function commit(files: string[]): Promise<string> {
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), `${Math.random()}\n`);
  }
  run(["git", "add", "--", ...files]);
  run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "change"]);
  run(["sh", path.join(root, "hook.sh")]);
  return run(["git", "rev-parse", "HEAD"]);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-gdwiki-hook-"));
  run(["git", "init", "-q"]);
  await writeFile(path.join(root, "hook.sh"), renderGdwikiPostCommitHook());
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("each commit appends one entry the drain reads, with every path", async () => {
  const first = await commit(["src/a.ts"]);
  const second = await commit(["src/b.ts", "src/c.ts", "docs/d.md"]);
  const drained = await drainQueue(root);
  expect(drained.corruptLines).toBe(0);
  expect(drained.entries.map(({ rev, paths }) => ({ rev, paths }))).toEqual([
    { rev: first, paths: ["src/a.ts"] },
    { rev: second, paths: ["docs/d.md", "src/b.ts", "src/c.ts"] },
  ]);
  expect(existsSync(rotatedQueuePath(root))).toBe(false);
});

test("a queue over the limit becomes the one older generation, and nothing in it is lost", async () => {
  const first = await commit(["src/a.ts"]);
  const line = await readFile(queuePath(root), "utf8");
  await writeFile(rotatedQueuePath(root), "the generation before\n");
  await writeFile(queuePath(root), line.replace("src/a.ts", "x".repeat(MAX_BYTES)));

  const second = await commit(["src/b.ts"]);
  expect((await readFile(queuePath(root), "utf8")).trim().split("\n")).toHaveLength(1);
  const drained = await drainQueue(root);
  expect(drained.corruptLines).toBe(0);
  expect(drained.entries.map((entry) => entry.rev)).toEqual([first, second]);
});
