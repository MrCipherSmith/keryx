// Flow 571, AC2 and AC10: a task's files and tier, and their `flow status` lines.
// The rules are tested as functions; the command through `src/cli.ts` against a
// real git repository, so the wiring and the exit code are covered too.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { taskPlanLines } from "../commands/flow-task-plan";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { uniqueTestRoot } from "../lib/test-tmp";
import type { GraphData } from "../gdgraph/types";
import {
  applyTaskPlan,
  computeTaskTier,
  DEEP_MIN_DEPENDANTS,
  DEEP_MIN_TASK_FILES,
  nextAttempt,
  normalizeTaskFiles,
  readDependants,
  sensitiveRefs,
  type TaskTierSignals,
} from "./task-plan";
import type { FlowTask } from "./types";

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const TIMEOUT = 90_000;
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const BASE: TaskTierSignals = {
  kind: "implement",
  fileCount: 2,
  dependants: { known: true, count: 0, unindexed: 0 },
  acRefCount: 0,
  sensitive: [],
  security: false,
  attempt: 1,
};
const tier = (over: Partial<TaskTierSignals>) => computeTaskTier({ ...BASE, ...over }).tier;

const KEPT: NonNullable<FlowTask["model"]> = {
  tier: "standard",
  host: "other",
  provider: null,
  model: null,
  inherit: true,
  source: "session-fallback",
  reason_id: "host-unknown",
  reason: "r",
  excluded: [],
  placement: null,
};

describe("the tier", () => {
  test("an ordinary task is standard and the same input gives the same record", () => {
    expect(computeTaskTier(BASE)).toEqual(computeTaskTier({ ...BASE }));
    expect(computeTaskTier(BASE).tier).toBe("standard");
    expect(computeTaskTier(BASE).reasons).toEqual([
      "kind:implement",
      "files:2",
      "dependants:0",
      "criteria:no-ac-refs",
      "attempt:1",
      "base:standard",
    ]);
  });

  test("a simple task is light: one indexed file nothing depends on, or a small task that writes no code", () => {
    expect(tier({ fileCount: 1 })).toBe("light");
    expect(tier({ kind: "docs", fileCount: 3, dependants: { known: false, why: "missing" } })).toBe("light");
    expect(tier({ kind: "docs", fileCount: 4 })).toBe("standard");
    expect(tier({ kind: "review", fileCount: 1 })).toBe("standard");
    expect(tier({ fileCount: 1, dependants: { known: true, count: 1, unindexed: 0 } })).toBe("standard");
    expect(tier({ fileCount: 1, dependants: { known: true, count: 0, unindexed: 1 } })).toBe("standard");
  });

  test("an absent graph signal is said in the reasons and never makes a code task light", () => {
    for (const why of ["missing", "stale", "unverified", "unreadable"] as const) {
      const got = computeTaskTier({ ...BASE, fileCount: 1, dependants: { known: false, why } });
      expect(got.tier).toBe("standard");
      expect(got.reasons).toContain(`dependants:absent (code graph ${why})`);
    }
  });

  test("many files, many dependants or a sensitive criterion make it deep", () => {
    expect(tier({ fileCount: DEEP_MIN_TASK_FILES })).toBe("deep");
    expect(tier({ dependants: { known: true, count: DEEP_MIN_DEPENDANTS, unindexed: 0 } })).toBe("deep");
    expect(tier({ dependants: { known: true, count: DEEP_MIN_DEPENDANTS - 1, unindexed: 0 } })).toBe("standard");
    const sensitive = computeTaskTier({ ...BASE, fileCount: 1, acRefCount: 2, sensitive: ["AC4"] });
    expect(sensitive.tier).toBe("deep");
    expect(sensitive.reasons).toContain("criteria:sensitive AC4");
    expect(sensitive.reasons).toContain("floor:sensitive-criterion");
  });

  test("--security keeps a task at standard or above", () => {
    expect(tier({ fileCount: 1, security: true })).toBe("standard");
    expect(computeTaskTier({ ...BASE, security: true }).reasons).toContain("security:flag");
  });

  test("a retry raises one tier", () => {
    expect(tier({ fileCount: 1, attempt: 2 })).toBe("standard");
    expect(tier({ attempt: 2 })).toBe("deep");
    expect(tier({ attempt: 5, fileCount: 1 })).toBe("standard");
  });

  test("a `started` and the `failed` that ends it are one try", () => {
    const log = (...outcomes: Array<"started" | "failed" | "blocked">) => ({
      attempts: { count: outcomes.length, log: outcomes.map((outcome) => ({ at: "t", outcome })) },
    });
    expect(nextAttempt({})).toBe(1);
    expect(nextAttempt(log("started"))).toBe(1);
    expect(nextAttempt(log("started", "failed"))).toBe(2);
    expect(nextAttempt(log("started", "failed", "started"))).toBe(2);
    expect(nextAttempt(log("failed"))).toBe(2);
    expect(nextAttempt(log("started", "started"))).toBe(2);
    expect(nextAttempt(log("started", "failed", "started", "blocked"))).toBe(3);
  });

  test("tries are counted as the commands show them, the unclear records included", () => {
    const entries = (...outcomes: Array<"started" | "paused" | "failed">) => outcomes.map((outcome) => ({ at: "t", outcome }));
    // Two overlapping sessions are three tries, so the next is the fourth.
    expect(nextAttempt({ attempts: { count: 4, log: entries("started", "started", "failed", "failed") } })).toBe(4);
    // A count with no log: two tries, and nothing says one is still open.
    expect(nextAttempt({ attempts: { count: 2, log: [] } })).toBe(3);
    expect(nextAttempt({ attempts: { count: 2, log: entries("started", "paused") } })).toBe(1);
  });

  test("sensitive criteria are read from the task's refs only, and not from inline code", () => {
    const criteria = [
      "- AC1: plain [verify: judged]",
      "- AC2: Failure scenario: the write is refused [verify: judged]",
      "- AC3: gate · sensitive: mutation [verify: judged]",
      "- AC4: marker note [verify: exec `bun test x` · sensitive: revert]",
      "- AC5: mentions a `sensitive:` or `failure-scenario:` criterion [verify: judged]",
    ].join("\n");
    expect(sensitiveRefs(criteria, ["AC1", "AC5"])).toEqual([]);
    expect(sensitiveRefs(criteria, ["ac2", "AC3", "AC4"])).toEqual(["AC2", "AC3", "AC4"]);
  });

  test("files are stored project-relative, sorted and unique; directories, patterns and outside paths are refused", async () => {
    const root = uniqueTestRoot(tmpdir(), "keryx-task-files");
    roots.push(root);
    await mkdir(path.join(root, "src"), { recursive: true });
    expect(await normalizeTaskFiles(root, ["./src/b.ts", " src/a.ts", path.join(root, "src/b.ts"), ""])).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    for (const bad of [["src"], ["src/"], ["src/*.ts"], ["src/a?.ts"], ["src/{a", "b}.ts"], ["../x.ts"], ["."], [" "]]) {
      await expect(normalizeTaskFiles(root, bad)).rejects.toThrow("flow task plan");
    }
  });

  test("a re-plan drops a model recorded for an earlier tier", async () => {
    const task: FlowTask = {
      id: "T1",
      title: "t",
      kind: "implement",
      status: "todo",
      model: KEPT,
    };
    applyTaskPlan(task, "", { files: ["a.ts"] }, { files: ["a.ts"], dependants: { known: false, why: "missing" } });
    expect(task.model).toBeUndefined();
    expect(taskPlanLines({ model: KEPT })).toEqual([
      "      model: session's model (r)",
    ]);
  });

  test("a dispatch the shell's routing refuses names no model, not the session's", () => {
    const refused = { ...KEPT, host: "keryx-shell" as const, inherit: false, source: "routing" as const, reason_id: "routing-refused" };
    expect(taskPlanLines({ model: refused })).toEqual(["      model: none (r)"]);
  });

  test("a task without the fields has no plan lines", () => {
    expect(taskPlanLines({})).toEqual([]);
    expect(
      taskPlanLines({
        tier: { value: "deep", reasons: [], override: { reason: "r" } },
        model: { ...KEPT, provider: "anthropic", model: "opus", inherit: false, source: "host-alias" },
        lane: { branch: "b", pr: "https://github.com/o/r/pull/2" },
        files: ["a.ts", "b.ts"],
      }),
    ).toEqual(["      tier: deep (override) · model: opus (anthropic) · PR: https://github.com/o/r/pull/2", "      files: a.ts, b.ts"]);
  });
});

async function run(cwd: string, cmd: string[]): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    // A Claude Code host resolves to an alias: the spawned CLI never runs provider discovery.
    env: {
      ...process.env,
      NO_COLOR: "1",
      KERYX_NONINTERACTIVE: "1",
      CLAUDECODE: "1",
      KERYX_TOOL_CALL: undefined,
      KERYX_REVIEW_SYSTEM: undefined,
      KERYX_AUTONOMOUS_ANSWERS_FILE: undefined,
    },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: `${stdout}${stderr}` };
}
const keryx = (cwd: string, ...args: string[]) => run(cwd, [process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, ...args]);

/** A repository with `used.ts` imported by `user.ts`, and a started flow with tasks T1… */
async function started(): Promise<{ root: string; id: string; dir: string }> {
  const root = uniqueTestRoot(tmpdir(), "keryx-task-plan");
  roots.push(root);
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "used.ts"), "export const used = 1;\n", "utf8");
  await writeFile(path.join(root, "src", "user.ts"), 'import { used } from "./used";\nexport const user = used;\n', "utf8");
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "t@example.invalid"],
    ["config", "user.name", "t"],
    ["add", "src"],
    ["commit", "-q", "-m", "base"],
  ]) {
    expect((await run(root, ["git", ...args])).code).toBe(0);
  }
  const init = await keryx(root, "flow", "init", "--title", "Plan");
  expect(init.code).toBe(0);
  const id = /Created flow (\d+)/.exec(init.out)?.[1] as string;
  const [file] = await Array.fromAsync(new Bun.Glob("*/flow.json").scan({ cwd: path.join(root, ".metaproject", "flows") }));
  const dir = path.join(root, ".metaproject", "flows", path.dirname(file as string));
  await writeFile(
    path.join(dir, "acceptance-criteria.md"),
    "# Acceptance Criteria\n\n## Criteria\n\n- AC1: it works [verify: judged]\n- AC2: Failure scenario: it refuses [verify: judged]\n",
    "utf8",
  );
  expect((await keryx(root, "flow", "freeze", id)).code).toBe(0);
  expect((await keryx(root, "flow", "start", id)).code).toBe(0);
  expect((await keryx(root, "flow", "task", "add", id, "--title", "code", "--kind", "implement")).code).toBe(0);
  return { root, id, dir };
}

type Stored = { id: string; files?: string[]; acRefs?: string[]; tier?: { value: string; reasons: string[]; override?: { reason: string } } };

async function lastTask(dir: string): Promise<Stored> {
  const flow = (await Bun.file(path.join(dir, "flow.json")).json()) as { tasks: Stored[] };
  return flow.tasks.at(-1) as Stored;
}

test("flow task check sets, shows and clears the command of a task", async () => {
  const { root, id, dir } = await started();
  const check = async () => ((await lastTask(dir)) as { check?: string }).check;
  expect((await keryx(root, "flow", "task", "add", id, "--title", "more", "--check", "bun test a")).code).toBe(0);
  expect(await check()).toBe("bun test a");
  const task = (await lastTask(dir)).id;
  expect((await keryx(root, "flow", "task", "check", id, task, "--command", "bun test b")).code).toBe(0);
  expect((await keryx(root, "flow", "status", id)).out).toContain("check: bun test b");
  expect((await keryx(root, "flow", "task", "check", id, task)).code).not.toBe(0);
  expect((await keryx(root, "flow", "task", "check", id, task, "--clear")).code).toBe(0);
  expect(await check()).toBeUndefined();
}, 60_000);

describe("flow task plan", () => {
  test(
    "records files and tier, reads dependants from a fresh graph, and `flow status` shows them",
    async () => {
      const { root, id, dir } = await started();
      const task = (await lastTask(dir)).id;
      const first = await keryx(root, "flow", "status", id);
      expect(first.code).toBe(0);
      const before = first.out;
      expect(before).toContain("code (implement)");
      expect(before).not.toContain("model:");
      expect(before).not.toContain("tier:");
      expect(before).not.toContain("files:");

      const noGraph = await keryx(root, "flow", "task", "plan", id, task, "--files", "src/used.ts");
      expect(noGraph.code).toBe(0);
      expect(noGraph.out).toContain("model: sonnet (anthropic)");
      expect((await lastTask(dir)).tier?.reasons).toContain("dependants:absent (code graph missing)");

      expect((await keryx(root, "gdgraph", "build")).code).toBe(0);
      expect((await keryx(root, "flow", "task", "plan", id, task, "--files", "./src/used.ts")).code).toBe(0);
      const planned = await lastTask(dir);
      expect(planned.files).toEqual(["src/used.ts"]);
      expect(planned.tier?.value).toBe("standard");
      expect(planned.tier?.reasons).toContain("dependants:1");

      expect((await keryx(root, "flow", "task", "plan", id, task, "--files", "src/user.ts")).code).toBe(0);
      expect((await lastTask(dir)).tier?.value).toBe("light");

      const status = (await keryx(root, "flow", "status", id)).out;
      expect(status).toContain("tier: light · model: haiku (anthropic)");
      expect(status).toContain("files: src/user.ts");
      const json = JSON.parse((await keryx(root, "flow", "status", id, "--json")).out) as { tasks: Stored[] };
      expect(json.tasks.at(-1)?.tier?.value).toBe("light");

      // Imports between the task's own files are not dependants.
      expect(await readDependants(root, ["src/used.ts", "src/user.ts"])).toEqual({ known: true, count: 0, unindexed: 0 });
      // A file the graph does not hold is counted, so its task is not taken for one that nothing depends on.
      expect(await readDependants(root, ["src/new.ts"])).toEqual({ known: true, count: 0, unindexed: 1 });
      expect((await keryx(root, "flow", "task", "plan", id, task, "--files", "src/new.ts")).code).toBe(0);
      const unindexed = await lastTask(dir);
      expect(unindexed.tier?.value).toBe("standard");
      expect(unindexed.tier?.reasons).toContain("dependants:0 (1 file(s) not in the graph)");
      // A graph rewritten between the read and the freshness check is not trusted.
      let reads = 0;
      const torn = async (): Promise<GraphData> => ({ nodes: [{ path: `n${reads++}` }] as GraphData["nodes"], edges: [] });
      expect(await readDependants(root, ["src/used.ts"], torn)).toEqual({ known: false, why: "unverified" });
      await writeFile(path.join(root, "src", "later.ts"), "export const later = 1;\n", "utf8");
      expect(await readDependants(root, ["src/used.ts"])).toEqual({ known: false, why: "stale" });
    },
    TIMEOUT,
  );

  test(
    "criteria, --security and a failed attempt are kept across re-plans",
    async () => {
      const { root, id, dir } = await started();
      const task = (await lastTask(dir)).id;
      const plan = (...extra: string[]) => keryx(root, "flow", "task", "plan", id, task, "--files", "src/user.ts", ...extra);

      expect((await plan("--security")).code).toBe(0);
      expect((await plan()).code).toBe(0);
      expect((await lastTask(dir)).tier?.reasons).toContain("security:flag");

      expect((await keryx(root, "flow", "task", "attempt", id, task, "--outcome", "started")).code).toBe(0);
      expect((await keryx(root, "flow", "task", "attempt", id, task, "--outcome", "failed")).code).toBe(0);
      expect((await plan()).code).toBe(0);
      expect((await lastTask(dir)).tier?.value).toBe("deep");

      expect((await plan("--ac", "ac2")).code).toBe(0);
      const planned = await lastTask(dir);
      expect(planned.acRefs).toEqual(["AC2"]);
      expect(planned.tier?.reasons).toContain("criteria:sensitive AC2");
    },
    TIMEOUT,
  );

  test(
    "an override needs a reason, stands across re-plans and is dropped by `--tier auto`",
    async () => {
      const { root, id, dir } = await started();
      const task = (await lastTask(dir)).id;
      const plan = (...extra: string[]) => keryx(root, "flow", "task", "plan", id, task, "--files", "src/user.ts", ...extra);

      for (const bad of [["--tier", "deep"], ["--tier", "deep", "--reason", "  "], ["--tier", "huge", "--reason", "r"], ["--reason", "r"]]) {
        expect({ bad, code: (await plan(...bad)).code }).toEqual({ bad, code: 1 });
      }
      expect((await lastTask(dir)).tier).toBeUndefined();

      expect((await plan("--tier", "deep", "--reason", "hard")).code).toBe(0);
      expect((await plan()).code).toBe(0);
      const kept = await lastTask(dir);
      expect(kept.tier?.value).toBe("deep");
      expect(kept.tier?.override?.reason).toBe("hard");
      expect(kept.tier?.reasons).toContain("computed:standard");
      expect((await keryx(root, "flow", "status", id)).out).toContain("tier: deep (override)");

      expect((await plan("--tier", "auto", "--reason", "not hard")).code).toBe(0);
      expect((await lastTask(dir)).tier).toMatchObject({ value: "standard" });
      expect((await lastTask(dir)).tier?.override).toBeUndefined();
    },
    TIMEOUT,
  );

  test(
    "refuses a done task, an unknown task or criterion and bad arguments, writing nothing",
    async () => {
      const { root, id, dir } = await started();
      const task = (await lastTask(dir)).id;
      const before = await Bun.file(path.join(dir, "flow.json")).text();
      for (const args of [
        [id, task],
        [id, "--files", "a.ts"],
        [id, "T99", "--files", "a.ts"],
        [id, task, "--files", "src"],
        [id, task, "--files", "a.ts", "--ac", "AC9"],
        [id, task, "--files", "a.ts", "--force"],
        [id, task, "--files", "a.ts", "--files", "b.ts"],
        [id, task, "extra", "--files", "a.ts"],
        [id, task, "--files", "--security"],
        [id, task, "--files", "a.ts", "--ac", ","],
        [id, task, "--files", "a.ts", "--tier", "deep", "--reason", "a\nb"],
      ]) {
        expect({ args, code: (await keryx(root, "flow", "task", "plan", ...args)).code }).toEqual({ args, code: 1 });
      }
      expect(await Bun.file(path.join(dir, "flow.json")).text()).toBe(before);

      expect((await keryx(root, "flow", "task", "plan", id, task, "--files=a.ts")).code).toBe(0);

      const criteria = path.join(dir, "acceptance-criteria.md");
      const frozen = await Bun.file(criteria).text();
      await writeFile(criteria, `${frozen}- AC3: more\n`, "utf8");
      expect((await keryx(root, "flow", "task", "plan", id, task, "--files", "a.ts")).code).toBe(1);
      await writeFile(criteria, frozen, "utf8");

      expect((await keryx(root, "flow", "task", "done", id, task)).code).toBe(0);
      const done = await keryx(root, "flow", "task", "plan", id, task, "--files", "a.ts");
      expect(done.code).toBe(1);
      expect(done.out).toContain("is done");

      const state = path.join(dir, "flow.json");
      await writeFile(state, JSON.stringify({ ...(await Bun.file(state).json()), status: "closed" }), "utf8");
      const closed = await keryx(root, "flow", "task", "plan", id, "T1", "--files", "a.ts");
      expect(closed.code).toBe(1);
      expect(closed.out).toContain("closed");
    },
    TIMEOUT,
  );
});
