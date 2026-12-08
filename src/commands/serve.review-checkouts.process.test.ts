// `keryx serve` really starts the daily removal of leftover review checkouts, and stops it when it drains.
//
// The job and its composition root are tested with a fake clock in `scheduler/review-checkouts-job.test.ts`. What
// those cannot see is the line in `serve.ts` that constructs and starts the job: delete it and every one of them
// stays green. So this file runs a real `keryx serve` in a throwaway repository that opted in, and waits for the one
// thing only the started job can cause: its notice line, the removed checkout and its record of the day.
//
// It also starts two serves at once. The day's claim is an exclusive file creation, and the job's own test can only
// take it twice in a row from one process; here two processes really go for it and one pass is the result.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { defaultServeConfig, saveServeConfig } from "../lib/serve-config";
import { issueServeToken } from "../lib/serve-credential";
import { readReviewCheckoutsLast, reviewCheckoutsDataDir, scheduleReviewCheckouts } from "../scheduler/review-checkouts-job";

const exec = promisify(execFile);
const CLI = path.join(import.meta.dir, "..", "cli.ts");

let xdgRoot = "";
let project = "";

beforeEach(() => {
  xdgRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-serve-checkouts-xdg-")));
  mkdirSync(path.join(xdgRoot, "keryx"), { recursive: true });
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-serve-checkouts-proj-")));
});

afterEach(() => {
  rmSync(xdgRoot, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

/** Read the process output until `pattern` shows up in it, or fail with what was printed. */
async function readUntil(stdout: ReadableStream<Uint8Array>, pattern: RegExp, ms = 45_000): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + ms;
  try {
    while (Date.now() < deadline) {
      const next = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(resolve, 1_000))]);
      if (next === undefined) continue;
      if (next.done) break;
      buffer += decoder.decode(next.value, { stream: true });
      if (pattern.test(buffer)) return buffer;
    }
  } finally {
    reader.releaseLock();
  }
  throw new Error(`never saw ${String(pattern)}; output was:\n${buffer}`);
}

const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: project });

/** A repository that opted in, holding the checkout of one closed round; and a serve configuration to run under. */
async function optedInProject(): Promise<string> {
  await git("init", "-q");
  writeFileSync(path.join(project, "a.txt"), "a\n");
  await git("add", "a.txt");
  await git("commit", "-q", "-m", "init");
  const pkg = path.join(project, ".metaproject", "reviews", "round-1");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ status: "closed" }));
  const checkout = path.join(pkg, "head-worktree");
  await git("worktree", "add", "-q", "--detach", checkout, "HEAD");
  await scheduleReviewCheckouts(project);

  const configDir = path.join(xdgRoot, "keryx");
  const issued = issueServeToken(configDir);
  if (!issued.ok) throw new Error("fixture credential could not be issued");
  saveServeConfig(defaultServeConfig(issued.record.id), configDir);
  return checkout;
}

const startServe = () =>
  Bun.spawn(["bun", "run", CLI, "serve", "--port", "0"], {
    cwd: project,
    env: { ...process.env, XDG_DATA_HOME: xdgRoot, APPDATA: xdgRoot } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  });

describe("keryx serve starts the review checkouts job", () => {
  test("a real serve in an opted-in repository removes a closed round's checkout, records the day, and drains cleanly", async () => {
    const checkout = await optedInProject();
    const proc = startServe();
    try {
      // Only the started job can print this: it is the pass's result, reported through serve's notice line.
      const seen = await readUntil(proc.stdout, /review checkouts of \S+: removed 1/);
      expect(seen).toContain("listening on http://");

      // The notice precedes the write of the result file.
      let last = await readReviewCheckoutsLast(project);
      for (let i = 0; i < 20 && last === undefined; i += 1) {
        await Bun.sleep(250);
        last = await readReviewCheckoutsLast(project);
      }
      expect(last).toEqual({ version: 1, day: new Date().toISOString().slice(0, 10), ok: true, removed: 1, kept: 0, failed: 0 });
      expect(existsSync(checkout)).toBe(false);
      expect((await git("worktree", "list")).stdout).not.toContain("head-worktree");
    } finally {
      proc.kill("SIGTERM");
    }
    expect(await proc.exited).toBe(0);
  }, 90_000);

  test("two serves started at once over one repository run the day's pass once between them", async () => {
    const checkout = await optedInProject();
    const procs = [startServe(), startServe()];
    const printed = ["", ""];
    const pumps = procs.map(async (proc, index) => {
      const decoder = new TextDecoder();
      for await (const chunk of proc.stdout) printed[index] += decoder.decode(chunk, { stream: true });
    });
    const passes = (): number => printed.join("").split("review checkouts of ").length - 1;
    try {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline && !(passes() > 0 && printed.every((text) => text.includes("listening on http://")))) await Bun.sleep(200);
      // Both are up and one has reported: give the other the time a second pass would need to show itself.
      await Bun.sleep(2_000);
      expect(printed.every((text) => text.includes("listening on http://"))).toBe(true);
      expect(passes()).toBe(1);
      expect(printed.join("")).toContain(": removed 1");
      expect(existsSync(checkout)).toBe(false);
      expect(await readReviewCheckoutsLast(project)).toMatchObject({ ok: true, removed: 1, failed: 0 });
      expect(readdirSync(reviewCheckoutsDataDir(project)).filter((name) => name.startsWith("claim-"))).toHaveLength(1);
    } finally {
      for (const proc of procs) proc.kill("SIGTERM");
    }
    expect(await Promise.all(procs.map((proc) => proc.exited))).toEqual([0, 0]);
    await Promise.all(pumps);
  }, 120_000);

  test("serve.ts constructs the job, starts it, and stops it in the drain", () => {
    // The drain is the half a running serve cannot show from outside: the job must be stopped (and its pass awaited)
    // before the listener is drained, or a slow removal could hold serve's exit.
    const source = readFileSync(path.join(import.meta.dir, "serve.ts"), "utf8");
    expect(source).toMatch(/const reviewCheckouts = createServeReviewCheckouts\(/);
    expect(source).toMatch(/reviewCheckouts\.start\(\)/);
    expect(source).toMatch(/stoppers\.push\(\{[^}]*stop: \(\) => reviewCheckouts\.stop\(\)/);
    expect(source.indexOf("[...stoppers,")).toBeLessThan(source.indexOf("listener.drain()"));
  });
});
