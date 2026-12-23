// Flow 571, AC1: the delivery mode and the flow's own branch, driven through
// the real command (`src/cli.ts` from the working tree) against a real git
// repository, so the wiring and the exit code are covered, not only the rules.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { uniqueTestRoot } from "../lib/test-tmp";

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const TIMEOUT = 90_000;
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.trim();
}

/** A repository with one commit on `main`, currently on `branch`. */
async function repo(branch = "feat/flow"): Promise<string> {
  const root = uniqueTestRoot(tmpdir(), "keryx-delivery");
  roots.push(root);
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  await git(root, "init", "-q", "-b", "main");
  await git(root, "config", "user.email", "t@example.com");
  await git(root, "config", "user.name", "t");
  await writeFile(path.join(root, "a.txt"), "one\n", "utf8");
  await git(root, "add", "a.txt");
  await git(root, "commit", "-q", "-m", "base");
  if (branch !== "main") await git(root, "switch", "-q", "-c", branch);
  return root;
}

async function keryx(cwd: string, ...args: string[]): Promise<{ code: number; out: string; stdout: string }> {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", KERYX_NONINTERACTIVE: "1" },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: `${stdout}${stderr}`, stdout };
}

async function flowDirs(root: string): Promise<string[]> {
  return Array.fromAsync(new Bun.Glob("*/flow.json").scan({ cwd: path.join(root, ".metaproject", "flows") }));
}

async function record(root: string): Promise<Record<string, unknown>> {
  const [file] = await flowDirs(root);
  return Bun.file(path.join(root, ".metaproject", "flows", file as string)).json();
}

async function journal(root: string): Promise<string> {
  const [file] = await flowDirs(root);
  return Bun.file(path.join(root, ".metaproject", "flows", path.dirname(file as string), "journal.md")).text();
}

/** `flow init` + criteria + `flow freeze`, so the flow is ready to start. */
async function ready(root: string, ...initArgs: string[]): Promise<string> {
  const init = await keryx(root, "flow", "init", "--title", "Delivery", ...initArgs);
  expect(init.code).toBe(0);
  const id = /Created flow (\d+)/.exec(init.out)?.[1] as string;
  const [file] = await flowDirs(root);
  await writeFile(
    path.join(root, ".metaproject", "flows", path.dirname(file as string), "acceptance-criteria.md"),
    "# Acceptance Criteria\n\n## Criteria\n\n- AC1: it works [verify: judged]\n",
    "utf8",
  );
  expect((await keryx(root, "flow", "freeze", id)).code).toBe(0);
  return id;
}

describe("a flow without the fields", () => {
  test(
    "loads as single-pr, starts on the base branch as before and gains no field",
    async () => {
      const root = await repo("main");
      const id = await ready(root);
      expect((await record(root)).delivery).toBeUndefined();

      const started = await keryx(root, "flow", "start", id);
      expect(started.code).toBe(0);
      const after = await record(root);
      expect(after.delivery).toBeUndefined();
      expect(after.branch).toBeUndefined();

      const status = await keryx(root, "flow", "status", id);
      expect(status.out).toContain("delivery: single-pr");
      expect(status.out).not.toContain("branch:  ");
      const json = JSON.parse((await keryx(root, "flow", "status", id, "--json")).stdout) as Record<string, unknown>;
      expect(json.delivery).toBe("single-pr");
      expect(json.branch).toBeNull();
    },
    TIMEOUT,
  );

  test(
    "a schemaVersion 1 package written before them loads unchanged",
    async () => {
      const root = await repo();
      const dir = path.join(root, ".metaproject", "flows", "001-2026-01-01-old");
      await mkdir(dir, { recursive: true });
      const old = JSON.stringify({
        schemaVersion: 1,
        id: "001",
        slug: "old",
        title: "Old",
        status: "ready",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        source: { type: "description", ref: null },
        acChecksum: null,
        acConfirmed: {},
        pr: { url: null },
        tasks: [],
        history: [],
      });
      await writeFile(path.join(dir, "flow.json"), old, "utf8");

      const status = await keryx(root, "flow", "status", "001");
      expect(status.code).toBe(0);
      expect(status.out).toContain("delivery: single-pr");
      expect(await Bun.file(path.join(dir, "flow.json")).text()).toBe(old);
    },
    TIMEOUT,
  );
});

describe("the delivery mode", () => {
  test(
    "`flow init --delivery` records it, and a bad value creates nothing",
    async () => {
      const root = await repo();
      for (const bad of [["--delivery", "stacked"], ["--delivery"], ["--delivery", "task-prs", "--delivery", "single-pr"]]) {
        const refused = await keryx(root, "flow", "init", "--title", "X", ...bad);
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("--delivery");
      }
      expect(await Bun.file(path.join(root, ".metaproject", "flows")).exists()).toBe(false);

      await ready(root, "--delivery", "task-prs");
      expect((await record(root)).delivery).toBe("task-prs");
    },
    TIMEOUT,
  );

  test(
    "`flow delivery set` journals old value, new value and reason, and is refused after an attempt",
    async () => {
      const root = await repo();
      const id = await ready(root);

      const set = await keryx(root, "flow", "delivery", "set", id, "task-prs", "--reason", "parallel tasks");
      expect(set.code).toBe(0);
      expect((await record(root)).delivery).toBe("task-prs");
      expect(await journal(root)).toContain("delivery-set: single-pr -> task-prs (parallel tasks)");

      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      expect((await keryx(root, "flow", "task", "attempt", id, "T1", "--outcome", "started")).code).toBe(0);
      const refused = await keryx(root, "flow", "delivery", "set", id, "single-pr", "--reason", "back");
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("T1");
      expect(refused.out).toContain("has an attempt");
      expect((await record(root)).delivery).toBe("task-prs");
    },
    TIMEOUT,
  );

  test(
    "switching back to single-pr drops the flow branch",
    async () => {
      const root = await repo();
      const id = await ready(root, "--delivery", "task-prs");
      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      expect((await keryx(root, "flow", "delivery", "set", id, "single-pr", "--reason", "one PR")).code).toBe(0);
      expect((await record(root)).branch).toBeUndefined();
    },
    TIMEOUT,
  );

  test(
    "refuses unknown values, a missing reason, extra arguments and unknown flags",
    async () => {
      const root = await repo();
      const id = await ready(root);
      for (const args of [
        ["delivery", "set", id, "stacked", "--reason", "r"],
        ["delivery", "set", id, "task-prs"],
        ["delivery", "set", id, "task-prs", "--reason", "  "],
        ["delivery", "set", id, "task-prs", "extra", "--reason", "r"],
        ["delivery", "set", id, "task-prs", "--reason", "r", "--force", "yes"],
        ["delivery", "show", id],
        ["branch", "set", id, "--reason", "r"],
        ["branch", "set", id, "feat/x", "--branch", "feat/x", "--reason", "r"],
        ["branch", "show", id],
      ]) {
        const refused = await keryx(root, "flow", ...args);
        expect({ args, code: refused.code }).toEqual({ args, code: 1 });
      }
      expect((await record(root)).delivery).toBeUndefined();
    },
    TIMEOUT,
  );

  test(
    "`flow --help` lists both commands",
    async () => {
      const root = await repo();
      const help = await keryx(root, "flow", "--help");
      expect(help.out).toContain("keryx flow delivery set <id>");
      expect(help.out).toContain("keryx flow branch set <id>");
    },
    TIMEOUT,
  );
});

describe("the flow branch", () => {
  test(
    "`flow start` records the checkout's branch and status shows it",
    async () => {
      const root = await repo("feat/flow");
      const id = await ready(root, "--delivery", "task-prs", "--base", "main");
      const started = await keryx(root, "flow", "start", id);
      expect(started.code).toBe(0);
      expect((await record(root)).branch).toBe("feat/flow");
      expect((await keryx(root, "flow", "status", id)).out).toContain("feat/flow");
      const json = JSON.parse((await keryx(root, "flow", "status", id, "--json")).stdout) as Record<string, unknown>;
      expect(json).toMatchObject({ delivery: "task-prs", branch: "feat/flow" });
    },
    TIMEOUT,
  );

  test(
    "`flow start` refuses the recorded base, the default branch and a detached HEAD, and starts nothing",
    async () => {
      for (const { base, checkout, says } of [
        { base: ["--base", "release/2"], checkout: ["switch", "-q", "-c", "release/2"], says: "recorded base branch" },
        { base: ["--base", "origin/main"], checkout: ["switch", "-q", "main"], says: "recorded base branch" },
        { base: [], checkout: ["switch", "-q", "main"], says: "default branch" },
        { base: [], checkout: ["switch", "-q", "--detach"], says: "HEAD is detached" },
      ]) {
        const root = await repo();
        const id = await ready(root, "--delivery", "task-prs", ...base);
        await git(root, ...checkout);
        const refused = await keryx(root, "flow", "start", id);
        expect(refused.code).toBe(1);
        expect(refused.out).toContain(says);
        expect(refused.out).toContain("keryx flow branch set");
        const after = await record(root);
        expect(after.status).toBe("ready");
        expect(after.branch).toBeUndefined();
      }
    },
    TIMEOUT,
  );

  test(
    "`flow branch set` records it with a journal line, `flow start` keeps it, and the base is refused",
    async () => {
      const root = await repo();
      const id = await ready(root, "--delivery", "task-prs", "--base", "main");
      for (const bad of ["main", "refs/heads/main", "origin/main", "HEAD", "-x", "a b"]) {
        const refused = await keryx(root, "flow", "branch", "set", id, "--branch", bad, "--reason", "r");
        expect({ bad, code: refused.code }).toEqual({ bad, code: 1 });
      }

      const set = await keryx(root, "flow", "branch", "set", id, "--branch", "refs/heads/feat/other", "--reason", "repair");
      expect(set.code).toBe(0);
      expect(await journal(root)).toContain("branch-set: not set -> feat/other (repair)");
      await git(root, "switch", "-q", "--detach");
      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      expect((await record(root)).branch).toBe("feat/other");

      // The base cannot be moved onto the flow branch either.
      const moved = await keryx(root, "flow", "base", "set", id, "--base", "feat/other", "--reason", "r");
      expect(moved.code).toBe(1);
      expect(moved.out).toContain("own branch");
      expect((await record(root)).baseBranch).toBe("main");
    },
    TIMEOUT,
  );

  test(
    "`flow branch set` is refused on a single-pr flow",
    async () => {
      const root = await repo();
      const id = await ready(root);
      const refused = await keryx(root, "flow", "branch", "set", id, "--branch", "feat/x", "--reason", "r");
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("flow delivery set");
      expect((await record(root)).branch).toBeUndefined();
    },
    TIMEOUT,
  );
});
