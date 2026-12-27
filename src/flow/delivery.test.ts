// Flow 571, AC1: the delivery mode and the flow's own branch, driven through
// the real command (`src/cli.ts` from the working tree) against a real git
// repository, so the wiring and the exit code are covered, not only the rules.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { uniqueTestRoot } from "../lib/test-tmp";
import { branchConflict } from "./delivery";
import { createFlowService } from "./service";
import type { FlowServiceDeps, FlowTask, TrackerAdapter } from "./types";

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const TIMEOUT = 90_000;
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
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
  const proc = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, ...args], {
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

async function flowDir(root: string): Promise<string> {
  const [file] = await flowDirs(root);
  return path.join(root, ".metaproject", "flows", path.dirname(file as string));
}

/** Rewrite flow.json: states a test cannot reach through commands without an operator or a tracker. */
async function patch(root: string, change: (flow: Record<string, unknown>) => void): Promise<void> {
  const flow = await record(root);
  change(flow);
  await writeFile(path.join(await flowDir(root), "flow.json"), JSON.stringify(flow), "utf8");
}

function deps(tracker: TrackerAdapter | null): FlowServiceDeps {
  return { tracker, healthGate: async () => ({ status: "pass", reasons: [] }), now: () => new Date() };
}

/** A tracker whose every pull request goes into `base`. */
function pullRequestInto(base: string): TrackerAdapter {
  return {
    id: "fake",
    detect: async () => true,
    parseRef: () => null,
    fetchIssue: async () => null,
    prStatus: async () => ({ exists: true, isDraft: true, checksGreen: null, baseRefName: base }),
    comment: async () => false,
  };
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
      expect(json).not.toHaveProperty("branch");
    },
    TIMEOUT,
  );

  test(
    "a schemaVersion 1 package written before them loads unchanged and starts",
    async () => {
      const root = await repo("main");
      const id = await ready(root);
      await patch(root, (flow) => {
        flow.schemaVersion = 1;
        flow.tasks = (flow.tasks as Array<Record<string, unknown>>).map(({ id: taskId, title, kind, status }) => ({
          id: taskId,
          title,
          kind,
          status,
        }));
      });
      const file = path.join(await flowDir(root), "flow.json");
      const old = await Bun.file(file).text();

      const status = await keryx(root, "flow", "status", id);
      expect(status.code).toBe(0);
      expect(status.out).toContain("delivery: single-pr");
      expect(await Bun.file(file).text()).toBe(old);

      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      const after = await record(root);
      expect(after.status).toBe("in-progress");
      expect(after.delivery).toBeUndefined();
      expect(after.branch).toBeUndefined();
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
      expect(existsSync(path.join(root, ".metaproject", "flows"))).toBe(false);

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
      const id = await ready(root, "--delivery", "task-prs");
      const before = await journal(root);
      for (const args of [
        ["delivery", "set", id, "stacked", "--reason", "r"],
        ["delivery", "set", id, "task-prs"],
        ["delivery", "set", id, "task-prs", "--reason", "  "],
        ["delivery", "set", id, "task-prs", "extra", "--reason", "r"],
        ["delivery", "set", id, "task-prs", "--reason", "r", "--force", "yes"],
        ["delivery", "show", id, "task-prs", "--reason", "r"],
        ["delivery", "set", id, "task-prs", "--reason", "a", "--reason", "b"],
        ["delivery", "set", id, "task-prs", "--reason", "a\nb"],
        ["branch", "set", id, "--reason", "r"],
        ["branch", "set", id, "feat/x", "--branch", "feat/x", "--reason", "r"],
        ["branch", "show", id, "--branch", "feat/x", "--reason", "r"],
        ["branch", "set", id, "--branch", "--reason", "r"],
        ["branch", "set", id, "--branch", " ", "--reason", "r"],
        ["branch", "set", id, "--branch", "feat/x", "--reason", " "],
        ["branch", "set", id, "--branch", "feat/x", "--reason", "a\nb"],
      ]) {
        const refused = await keryx(root, "flow", ...args);
        expect({ args, code: refused.code }).toEqual({ args, code: 1 });
      }
      expect(await journal(root)).toBe(before);
    },
    TIMEOUT,
  );

  test(
    "a code task closed without an attempt fixes the mode; a skipped or context task does not",
    async () => {
      const root = await repo();
      const id = await ready(root);
      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      await patch(root, (flow) => {
        flow.tasks = [
          { id: "T1", title: "look", kind: "context", status: "done", disposition: "completed" },
          { id: "T2", title: "skip", kind: "implement", status: "done", disposition: "skipped" },
        ];
      });
      expect((await keryx(root, "flow", "delivery", "set", id, "task-prs", "--reason", "r")).code).toBe(0);

      expect((await keryx(root, "flow", "task", "add", id, "--title", "code", "--kind", "implement")).code).toBe(0);
      expect((await keryx(root, "flow", "task", "done", id, "T3")).code).toBe(0);
      const refused = await keryx(root, "flow", "delivery", "set", id, "single-pr", "--reason", "back");
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("T3 of flow");
      expect(refused.out).toContain("is already done");
      expect((await record(root)).delivery).toBe("task-prs");
    },
    TIMEOUT,
  );

  test(
    "a done `test` or `docs` task fixes the mode, a done `review` task does not",
    async () => {
      const root = await repo();
      const id = await ready(root);
      const task = (kind: string) => (flow: Record<string, unknown>) =>
        void (flow.tasks = [{ id: "T1", title: "t", kind, status: "done", disposition: "completed" }]);
      const set = () => keryx(root, "flow", "delivery", "set", id, "task-prs", "--reason", "r");
      for (const kind of ["test", "docs"]) {
        await patch(root, task(kind));
        expect({ kind, code: (await set()).code }).toEqual({ kind, code: 1 });
      }
      await patch(root, task("review"));
      expect((await set()).code).toBe(0);
    },
    TIMEOUT,
  );

  test(
    "`flow init --delivery=task-prs` is read like the spaced spelling",
    async () => {
      const root = await repo();
      expect((await keryx(root, "flow", "init", "--title", "T", "--delivery=task-prs")).code).toBe(0);
      expect((await record(root)).delivery).toBe("task-prs");
    },
    TIMEOUT,
  );

  test(
    "both commands are refused on a closed flow and over edited criteria",
    async () => {
      for (const spoil of [
        async (root: string) => patch(root, (flow) => void (flow.status = "closed")),
        async (root: string) => appendFile(path.join(await flowDir(root), "acceptance-criteria.md"), "- AC2: more\n"),
      ]) {
        const root = await repo();
        const id = await ready(root, "--delivery", "task-prs");
        await spoil(root);
        const before = await record(root);
        for (const args of [
          ["delivery", "set", id, "single-pr", "--reason", "r"],
          ["branch", "set", id, "--branch", "feat/x", "--reason", "r"],
        ]) {
          expect((await keryx(root, "flow", ...args)).code).toBe(1);
        }
        expect(await record(root)).toEqual(before);
      }
    },
    TIMEOUT,
  );

  test(
    "`flow init --delivery` says when an existing issue flow keeps its own mode",
    async () => {
      const root = await repo();
      const service = createFlowService(deps(null));
      const issue = "https://github.com/o/r/issues/1";
      await service.init({ cwd: root, issue });
      const again = await service.init({ cwd: root, issue, delivery: "task-prs" });
      expect(again.existingCwd).toBeDefined();
      expect(again.contextNotes.join("\n")).toContain("--delivery task-prs was not applied");
      expect(again.flow.delivery).toBeUndefined();
      expect(again.contextNotes.join("\n")).toContain("keryx flow delivery set");

      await patch(root, (flow) => {
        flow.tasks = [{ id: "T1", title: "t", kind: "implement", status: "done", disposition: "completed" }];
      });
      const started = await service.init({ cwd: root, issue, delivery: "task-prs" });
      expect(started.contextNotes.join("\n")).toContain("the mode is fixed");
      expect(started.contextNotes.join("\n")).not.toContain("keryx flow delivery set");
    },
    TIMEOUT,
  );

  test(
    "for an issue flow of another worktree, the note says where to run the command",
    async () => {
      const root = await repo();
      const sibling = `${root}-sibling`;
      roots.push(sibling);
      await git(root, "worktree", "add", "-q", "-b", "feat/sibling", sibling);
      const service = createFlowService(deps(null));
      const issue = "https://github.com/o/r/issues/1";
      const first = await service.init({ cwd: root, issue });
      const again = await service.init({ cwd: sibling, issue, delivery: "task-prs" });
      expect(again.flow.id).toBe(first.flow.id);
      expect(again.existingCwd).toBeDefined();
      expect(again.contextNotes.join("\n")).toContain(`Change it from ${again.existingCwd} with keryx flow delivery set ${first.flow.id} task-prs`);
      expect(path.basename(again.existingCwd as string)).toBe(path.basename(root));

      const here = await service.init({ cwd: root, issue, delivery: "task-prs" });
      expect(here.contextNotes.join("\n")).toContain("Change it with keryx flow delivery set");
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
        { base: [], checkout: ["switch", "-q", "main"], says: "default branch of the repository" },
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
      await git(root, "remote", "add", "upstream", root);
      for (const bad of [
        "main",
        "refs/heads/main",
        "heads/main",
        "origin/main",
        "upstream/main",
        "refs/remotes/origin/main",
        "refs/tags/x",
        "HEAD",
        "-x",
        "@",
        "refs/heads/-x",
        "a b",
      ]) {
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
    "a base written with a remote or `heads/` prefix still blocks its branch",
    async () => {
      for (const base of ["upstream/main", "heads/main", "refs/remotes/origin/main"]) {
        const root = await repo();
        await git(root, "remote", "add", "upstream", root);
        const id = await ready(root, "--delivery", "task-prs", "--base", base);
        const refused = await keryx(root, "flow", "branch", "set", id, "--branch", "main", "--reason", "r");
        expect({ base, code: refused.code }).toEqual({ base, code: 1 });
        // `main` is also the default branch, so only the reason shows that the base was resolved.
        expect(refused.out).toContain('"main" is the recorded base branch');
      }
    },
    TIMEOUT,
  );

  test(
    "a local branch named under a remote's name is a local branch, as flow branch and as base",
    async () => {
      const root = await repo();
      await git(root, "remote", "add", "alice", root);
      await git(root, "branch", "alice/topic");
      await git(root, "branch", "alice/integration");
      const id = await ready(root, "--delivery", "task-prs", "--base", "alice/integration");
      const set = (branch: string) => keryx(root, "flow", "branch", "set", id, "--branch", branch, "--reason", "r");
      expect((await set("alice/integration")).code).toBe(1);
      expect((await set("integration")).code).toBe(0);
      expect((await set("alice/topic")).code).toBe(0);
      expect((await record(root)).branch).toBe("alice/topic");
    },
    TIMEOUT,
  );

  test(
    "a stray local branch named `origin/main` does not free `main`",
    async () => {
      for (const stray of ["local", "tracking"] as const) {
        const root = await repo();
        await git(root, "branch", "origin/main");
        // The repository already has a local `main`; the tracking case removes it, so only
        // the remote-tracking ref can keep `main` counted as the base.
        if (stray === "tracking") {
          await git(root, "branch", "-q", "-D", "main");
          await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
        }
        const id = await ready(root, "--delivery", "task-prs", "--base", "origin/main");
        const refused = await keryx(root, "flow", "branch", "set", id, "--branch", "main", "--reason", "r");
        expect({ stray, code: refused.code }).toEqual({ stray, code: 1 });
        expect(refused.out).toContain('"main" is the recorded base branch');
      }
    },
    TIMEOUT,
  );

  test(
    "`flow base set` refuses the flow branch written with a remote prefix",
    async () => {
      const root = await repo();
      await git(root, "remote", "add", "upstream", root);
      const id = await ready(root, "--delivery", "task-prs", "--base", "main");
      expect((await keryx(root, "flow", "branch", "set", id, "--branch", "feat/other", "--reason", "r")).code).toBe(0);
      const refused = await keryx(root, "flow", "base", "set", id, "--base", "upstream/feat/other", "--reason", "r");
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("cannot be the flow branch");
      expect((await record(root)).baseBranch).toBe("main");
    },
    TIMEOUT,
  );

  test(
    "with no recorded base, `origin/HEAD` names the default branch, else `main` and `master`",
    async () => {
      const root = await repo();
      const id = await ready(root, "--delivery", "task-prs");
      const set = (branch: string) => keryx(root, "flow", "branch", "set", id, "--branch", branch, "--reason", "r");
      expect((await set("master")).code).toBe(1);
      await git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
      expect((await set("trunk")).code).toBe(1);
      expect((await set("master")).code).toBe(0);
    },
    TIMEOUT,
  );

  test(
    "a name that differs from the default branch or the base only in letter case is refused",
    async () => {
      const root = await repo("main");
      const id = await ready(root, "--delivery", "task-prs", "--base", "release/2");
      const set = (branch: string) => keryx(root, "flow", "branch", "set", id, "--branch", branch, "--reason", "r");
      for (const branch of ["Main", "MAIN", "Release/2", "releaſe/2", "refs/heads/MaIn"]) {
        const refused = await set(branch);
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("differ only in letter case");
      }
      expect((await record(root)).branch).toBeUndefined();
      expect((await set("feat/Main")).code).toBe(0);
    },
    TIMEOUT,
  );

  test(
    "with another recorded base, `flow start` and `flow branch set` still refuse the default branch",
    async () => {
      const root = await repo("main");
      const id = await ready(root, "--delivery", "task-prs", "--base", "release/2");
      const set = (branch: string) => keryx(root, "flow", "branch", "set", id, "--branch", branch, "--reason", "r");

      for (const refused of [await keryx(root, "flow", "start", id), await set("main")]) {
        expect(refused.code).toBe(1);
        expect(refused.out).toContain('"main" is the default branch of the repository');
        expect(refused.out).toContain("task pull requests would merge straight into it");
        expect(refused.out).not.toContain("base branch");
        expect(refused.out).not.toContain("keryx flow base set");
      }
      expect((await record(root)).status).toBe("ready");
      expect((await record(root)).branch).toBeUndefined();

      const base = await set("release/2");
      expect(base.code).toBe(1);
      expect(base.out).toContain('"release/2" is the recorded base branch');
      expect(base.out).toContain("keryx flow base set");

      expect((await set("feat/other")).code).toBe(0);
      expect((await record(root)).branch).toBe("feat/other");

      // With `origin/HEAD` set, it alone names the default branch.
      await git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
      expect((await set("trunk")).out).toContain('"trunk" is the default branch of the repository');
      expect((await set("main")).code).toBe(0);
    },
    TIMEOUT,
  );

  test(
    "`flow start` re-checks a stored branch, and reports a wrong status before any branch problem",
    async () => {
      const root = await repo("main");
      const init = await keryx(root, "flow", "init", "--title", "T", "--delivery", "task-prs");
      const unfrozen = /Created flow (\d+)/.exec(init.out)?.[1] as string;
      const early = await keryx(root, "flow", "start", unfrozen);
      expect(early.code).toBe(1);
      expect(early.out).not.toContain("default branch");

      const other = await repo();
      const id = await ready(other, "--delivery", "task-prs", "--base", "main");
      expect((await keryx(other, "flow", "branch", "set", id, "--branch=feat/x", "--reason=r")).code).toBe(0);
      await patch(other, (flow) => void (flow.baseBranch = "feat/x"));
      const refused = await keryx(other, "flow", "start", id);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("recorded base branch");
      expect((await record(other)).status).toBe("ready");
    },
    TIMEOUT,
  );

  test(
    "switching to task-prs after start says how to record the branch",
    async () => {
      const root = await repo();
      const id = await ready(root);
      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      const set = await keryx(root, "flow", "delivery", "set", id, "task-prs", "--reason", "r");
      expect(set.out).toContain("not recorded: keryx flow branch set");
      expect((await keryx(root, "flow", "status", id)).out).toMatch(/^\s*branch:\s+not recorded$/m);
    },
    TIMEOUT,
  );

  test(
    "`flow implemented` refuses a pull request into the flow branch or a lane, and saves nothing",
    async () => {
      for (const base of [[], ["--base", "main"]]) {
        const root = await repo("feat/flow");
        const id = await ready(root, "--delivery", "task-prs", ...base);
        expect((await keryx(root, "flow", "start", id)).code).toBe(0);
        await createFlowService(deps(null)).taskLane({ cwd: root, id, taskId: "T2", branch: "feat/flow-t2" });
        const before = await record(root);
        const implemented = (into: string) =>
          createFlowService(deps(pullRequestInto(into))).implemented({ cwd: root, id, prUrl: "https://github.com/o/r/pull/1" });

        await expect(implemented("feat/flow")).rejects.toThrow(`goes into "feat/flow", the flow's own branch`);
        await expect(implemented("feat/flow-t2")).rejects.toThrow('goes into "feat/flow-t2", the lane of T2');
        expect(await record(root)).toEqual(before);

        const flow = await implemented("main");
        expect(flow).toMatchObject({ status: "implemented", baseBranch: "main", pr: { url: "https://github.com/o/r/pull/1" } });
      }
    },
    TIMEOUT,
  );

  test(
    "`flow base set` refuses a task's lane, also written with a remote prefix",
    async () => {
      const root = await repo("feat/flow");
      await git(root, "remote", "add", "upstream", root);
      const id = await ready(root, "--delivery", "task-prs", "--base", "main");
      expect((await keryx(root, "flow", "start", id)).code).toBe(0);
      expect((await keryx(root, "flow", "task", "lane", id, "T2", "--branch", "feat/flow-t2")).code).toBe(0);
      const set = (base: string) => keryx(root, "flow", "base", "set", id, "--base", base, "--reason", "r");
      for (const base of ["feat/flow-t2", "upstream/feat/flow-t2"]) {
        const refused = await set(base);
        expect({ base, code: refused.code }).toEqual({ base, code: 1 });
        expect(refused.out).toContain('"feat/flow-t2" is the lane of T2');
      }
      expect((await record(root)).baseBranch).toBe("main");
      expect((await set("release/2")).code).toBe(0);
    },
    TIMEOUT,
  );

  test(
    "one rule keeps base, flow branch and lanes apart, whichever is being written",
    async () => {
      const root = await repo("feat/flow");
      const task = (id: string, branch: string) => ({ id, title: id, kind: "implement", status: "todo", lane: { branch } }) as FlowTask;
      const own = task("T1", "feat/t1");
      const flow = { branch: "feat/flow", baseBranch: "release/2", tasks: [own, task("T2", "feat/t2")] };
      const held = async (role: "base" | "flow" | "lane", name: string) => {
        const conflict = await branchConflict(root, flow, role, [name], role === "lane" ? own : undefined);
        return conflict?.with === "lane" ? conflict.task.id : conflict?.with;
      };
      // Columns: as the base, as the flow branch, as T1's lane.
      for (const [name, base, branch, lane] of [
        ["feat/flow", "flow-branch", undefined, "flow-branch"],
        ["release/2", undefined, "recorded-base", "recorded-base"],
        ["main", undefined, "default-branch", "default-branch"],
        ["feat/t1", "T1", "T1", undefined],
        ["feat/t2", "T2", "T2", "T2"],
        ["feat/free", undefined, undefined, undefined],
      ] as const) {
        const found = { name, base: await held("base", name), branch: await held("flow", name), lane: await held("lane", name) };
        expect(found).toEqual({ name, base, branch, lane });
      }
    },
    TIMEOUT,
  );

  test(
    "a task that is done takes no lane, whatever its outcome; one it already has can be cleared",
    async () => {
      for (const disposition of ["completed", "skipped", "failed", "blocked"] as const) {
        const root = await repo("feat/flow");
        const id = await ready(root, "--delivery", "task-prs");
        expect((await keryx(root, "flow", "start", id)).code).toBe(0);
        const service = createFlowService(deps(null));
        await service.taskDone({ cwd: root, id, taskId: "T2", disposition, reason: "r" });
        const lane = { cwd: root, id, taskId: "T2" };
        await expect(service.taskLane({ ...lane, branch: "feat/flow-t2" })).rejects.toThrow("T2 is already done");
        const t2 = async () => (await service.get({ cwd: root, id })).tasks.find((task) => task.id === "T2");
        expect((await t2())?.lane).toBeUndefined();
        if (disposition === "completed") continue;

        // Recorded by an earlier keryx, which allowed it.
        await patch(root, (flow) => {
          for (const task of flow.tasks as FlowTask[]) if (task.id === "T2") task.lane = { branch: "feat/flow-t2" };
        });
        await service.taskLane({ ...lane, clear: "r" });
        expect((await t2())?.lane).toBeUndefined();
      }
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
