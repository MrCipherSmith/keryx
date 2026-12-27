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
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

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

/**
 * Everything a process prints, collected as it arrives. One reader drains the stream from start to end: a read that
 * is given up on (a timeout raced against it) still completes later and its bytes are lost, which on a slow machine
 * was the first lines serve prints.
 */
function collect(stdout: ReadableStream<Uint8Array>): { text(): string; done: Promise<void> } {
  let printed = "";
  const done = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of stdout) printed += decoder.decode(chunk, { stream: true });
  })();
  return { text: () => printed, done };
}

/** Wait until `ready` holds, or fail with what was printed so far. */
async function waitFor(ready: () => boolean, printed: () => string, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (ready()) return;
    await Bun.sleep(100);
  }
  throw new Error(`the expected output never came; output was:\n${printed()}`);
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
  Bun.spawn(["bun", ...SAFE_BUN_SPAWN_ARGS, "run", CLI, "serve", "--port", "0"], {
    cwd: project,
    env: { ...process.env, XDG_DATA_HOME: xdgRoot, APPDATA: xdgRoot } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  });

describe("keryx serve starts the review checkouts job", () => {
  test("a real serve in an opted-in repository removes a closed round's checkout, records the day, and drains cleanly", async () => {
    const checkout = await optedInProject();
    const proc = startServe();
    const out = collect(proc.stdout);
    try {
      // Only the started job can print this: it is the pass's result, reported through serve's notice line.
      await waitFor(() => /review checkouts of \S+: removed 1/.test(out.text()), out.text);
      expect(out.text()).toContain("listening on http://");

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
    await out.done;
  }, 90_000);

  test("two serves started at once over one repository run the day's pass once between them", async () => {
    const checkout = await optedInProject();
    const procs = [startServe(), startServe()];
    const outs = procs.map((proc) => collect(proc.stdout));
    const all = (): string => outs.map((out) => out.text()).join("");
    // A pass that ran reports its result; a serve that lost the day's claim says so instead, and that is the signal that
    // it has looked and did not run a second pass.
    const passes = (): number => all().split(/review checkouts of \S+: removed /).length - 1;
    const declined = (): number => all().split("today's pass is already claimed by another serve").length - 1;
    const bothUp = (): boolean => outs.every((out) => out.text().includes("listening on http://"));
    try {
      // Both are up, one ran the pass and the other reported that it lost the claim: nothing is left to wait for.
      await waitFor(() => passes() + declined() >= 2 && bothUp(), all);
      expect(passes()).toBe(1);
      expect(declined()).toBe(1);
      expect(all()).toContain(": removed 1");
      expect(existsSync(checkout)).toBe(false);
      expect(await readReviewCheckoutsLast(project)).toMatchObject({ ok: true, removed: 1, failed: 0 });
      expect(readdirSync(reviewCheckoutsDataDir(project)).filter((name) => name.startsWith("claim-"))).toHaveLength(1);
    } finally {
      for (const proc of procs) proc.kill("SIGTERM");
    }
    expect(await Promise.all(procs.map((proc) => proc.exited))).toEqual([0, 0]);
    await Promise.all(outs.map((out) => out.done));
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
