// Flow 571, AC5: `flow next --ready`. Task states are written straight into the
// flow record: the commands that set `files` and `lane` are other tasks' work.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { uniqueTestRoot } from "../lib/test-tmp";
import { readyDecision, readyTasks, type ReadyDecision } from "./ready";
import type { FlowTask } from "./types";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

function task(id: string, over: Partial<FlowTask> = {}): FlowTask {
  return { id, title: `task ${id}`, kind: "implement", status: "todo", dependsOn: [], ...over };
}

const at = "2026-01-01T00:00:00.000Z";
function attempted(...outcomes: Array<"started" | "paused" | "failed">): FlowTask["attempts"] {
  return { count: outcomes.length, log: outcomes.map((outcome) => ({ at, outcome })) };
}

const lane = { branch: "feat/flow-t" };

function ids(decision: ReadyDecision): string[] {
  return "ready" in decision ? decision.ready.map((entry) => entry.task.id) : [];
}

function held(decision: ReadyDecision): Record<string, [string, string[]]> {
  if (!("held" in decision)) return {};
  return Object.fromEntries(decision.held.map((entry) => [entry.task.id, [entry.reason, entry.with]]));
}

describe("readyTasks", () => {
  test("lists every task whose dependencies are done, and no other", () => {
    const decision = readyTasks([
      task("T1", { status: "done" }),
      task("T2", { dependsOn: ["T1"], files: ["a.ts"] }),
      task("T3", { dependsOn: ["t1"], files: ["b.ts"] }),
      task("T4", { dependsOn: ["T2"], files: ["c.ts"] }),
      task("T5", { dependsOn: ["T9"], files: ["d.ts"] }),
    ]);
    expect(decision.kind).toBe("ready");
    expect(ids(decision)).toEqual(["T2", "T3"]);
    expect(held(decision)).toEqual({
      T4: ["waiting-on-dependencies", ["T2"]],
      T5: ["waiting-on-dependencies", ["T9"]],
    });
  });

  test("a task with an open attempt is not listed; an ended one is", () => {
    const decision = readyTasks([
      task("T1", { files: ["a.ts"], attempts: attempted("started") }),
      task("T2", { files: ["b.ts"], attempts: attempted("started", "paused") }),
      task("T3", { files: ["c.ts"], attempts: attempted("started", "failed") }),
      task("T4", { files: ["d.ts"], attempts: { count: 1, log: [] } }),
    ]);
    expect(ids(decision)).toEqual(["T3"]);
  });

  test("no file shared with an open lane; a done task's lane holds nothing", () => {
    const decision = readyTasks([
      task("T1", { files: ["src/a.ts", "src/dir"], lane }),
      task("T2", { files: ["./src/a.ts"] }),
      task("T3", { files: ["src/dir/x.ts"] }),
      task("T4", { files: ["src/directory.ts"] }),
      task("T5", { status: "done", files: ["src/b.ts"], lane }),
      task("T6", { files: ["src/b.ts"] }),
    ]);
    expect(ids(decision)).toEqual(["T4", "T6"]);
    expect(held(decision)).toEqual({
      T1: ["lane-open", []],
      T2: ["files-held", ["T1"]],
      T3: ["files-held", ["T1"]],
    });
  });

  test("a running attempt holds its files before any lane is recorded", () => {
    const decision = readyTasks([
      task("T1", { files: ["a.ts"], attempts: attempted("started") }),
      task("T2", { files: ["a.ts"] }),
      task("T3"),
      task("T4", { files: ["b.ts"] }),
    ]);
    expect(ids(decision)).toEqual(["T4"]);
    expect(held(decision)).toEqual({
      T1: ["attempt-open", []],
      T2: ["files-held", ["T1"]],
      T3: ["files-held", ["T1"]],
    });
  });

  test("only an open attempt in flight is waiting, not blocked", () => {
    expect(readyTasks([task("T1", { attempts: attempted("started") })]).kind).toBe("waiting");
  });

  test("an attempt started before its dependency is done is still in flight", () => {
    const decision = readyTasks([
      task("T1", { files: ["a.ts"], dependsOn: ["T2"], attempts: attempted("started") }),
      task("T2", { files: ["a.ts"] }),
    ]);
    expect(decision.kind).toBe("waiting");
    expect(held(decision)).toEqual({ T1: ["waiting-on-dependencies", ["T2"]], T2: ["files-held", ["T1"]] });
  });

  test.each([
    [" src/a.ts ", "src/a.ts"],
    ["src\\a.ts", "src/a.ts"],
    ["src//dir/", "src/dir/x.ts"],
    ["src/x/../a.ts", "src/a.ts"],
    [".", "src/a.ts"],
    ["src/dir/x.ts", "src/dir"],
  ])("%j and %j are one file", (held_, wanted) => {
    const decision = readyTasks([task("T1", { files: [held_], lane }), task("T2", { files: [wanted] })]);
    expect(ids(decision)).toEqual([]);
  });

  test.each([
    ["a/../../b.ts", "b.ts"],
    ["../b.ts", "b.ts"],
  ])("%j is not %j", (held_, wanted) => {
    const decision = readyTasks([task("T1", { files: [held_], lane }), task("T2", { files: [wanted] })]);
    expect(ids(decision)).toEqual(["T2"]);
  });

  test("a blank entry is no recorded file, and disjoint ready tasks name no overlap", () => {
    expect(held(readyTasks([task("T1", { files: ["a.ts"] }), task("T2", { files: [" "] })]))["T2"]).toEqual(["runs-alone", ["T1"]]);
    const decision = readyTasks([task("T1", { files: ["a.ts"] }), task("T2", { files: ["b.ts"] })]);
    expect("ready" in decision && decision.ready.map((entry) => entry.overlaps)).toEqual([[], []]);
  });

  test("a done task closes no cycle", () => {
    const decision = readyTasks([task("T1", { status: "done", dependsOn: ["T2"] }), task("T2", { dependsOn: ["T1"] })]);
    expect(ids(decision)).toEqual(["T2"]);
    expect("cycle" in decision && decision.cycle).toEqual([]);
  });

  test("a self-dependency is a cycle, blocked even with work in flight", () => {
    const decision = readyTasks([task("T1", { files: ["a.ts"], lane }), task("T2", { dependsOn: ["t2"] })]);
    expect(decision.kind).toBe("blocked");
    expect("cycle" in decision && decision.cycle).toEqual(["T2"]);
  });

  test("ready tasks that share a file are both listed and named against each other", () => {
    const decision = readyTasks([task("T1", { files: ["a.ts"] }), task("T2", { files: ["a.ts", "b.ts"] })]);
    expect("ready" in decision && decision.ready.map((entry) => entry.overlaps)).toEqual([["T2"], ["T1"]]);
  });

  test("a task without files, first in line, is listed alone", () => {
    const decision = readyTasks([task("T1"), task("T2", { files: ["a.ts"] }), task("T3", { files: [] })]);
    expect(ids(decision)).toEqual(["T1"]);
    expect(held(decision)).toEqual({ T2: ["waits-for-lone-task", ["T1"]], T3: ["runs-alone", ["T1"]] });
  });

  test("a task without files behind one with files is not listed beside it", () => {
    const decision = readyTasks([task("T1", { files: ["a.ts"] }), task("T2")]);
    expect(ids(decision)).toEqual(["T1"]);
    expect(held(decision)).toEqual({ T2: ["runs-alone", ["T1"]] });
  });

  test("a task without files is not listed while any lane is open", () => {
    const decision = readyTasks([task("T1", { files: ["a.ts"], lane }), task("T2")]);
    expect(decision.kind).toBe("waiting");
    expect(held(decision)["T2"]).toEqual(["files-held", ["T1"]]);
  });

  test("an open lane with no recorded files holds every other task", () => {
    const decision = readyTasks([task("T1", { lane }), task("T2", { files: ["a.ts"] })]);
    expect(ids(decision)).toEqual([]);
    expect(held(decision)["T2"]).toEqual(["files-held", ["T1"]]);
  });

  test("a dependency cycle is blocked and names its tasks", () => {
    const decision = readyTasks([
      task("T1", { status: "done" }),
      task("T2", { dependsOn: ["T3"] }),
      task("T3", { dependsOn: ["T2"] }),
    ]);
    expect(decision.kind).toBe("blocked");
    expect("cycle" in decision && decision.cycle).toEqual(["T2", "T3"]);
  });

  test("a cycle stays blocked while other work is in flight, and is named beside ready tasks", () => {
    const cycle = [task("T2", { dependsOn: ["T3"] }), task("T3", { dependsOn: ["T2"] })];
    const inFlight = readyTasks([task("T1", { files: ["a.ts"], lane }), ...cycle]);
    expect(inFlight.kind).toBe("blocked");
    const startable = readyTasks([task("T1", { files: ["a.ts"] }), ...cycle]);
    expect(startable.kind).toBe("ready");
    expect("cycle" in startable && startable.cycle).toEqual(["T2", "T3"]);
  });

  test("an unknown dependency with nothing in flight is blocked", () => {
    expect(readyTasks([task("T1", { dependsOn: ["T7"] })]).kind).toBe("blocked");
  });

  test("every task done is none", () => {
    expect(readyTasks([task("T1", { status: "done" })]).kind).toBe("none");
  });

  test("a closed flow answers as `flow next` does", () => {
    expect(readyDecision({ status: "closed", tasks: [task("T1")] })).toEqual({ kind: "closed", unresolved: [] });
  });
});

describe("keryx flow next --ready", () => {
  const CLI = path.join(import.meta.dir, "..", "cli.ts");
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function keryx(cwd: string, ...args: string[]): Promise<{ code: number; stdout: string }> {
    const proc = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1", KERYX_NONINTERACTIVE: "1" },
    });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { code, stdout };
  }

  async function flowWith(tasks: FlowTask[]): Promise<{ root: string; file: string }> {
    const root = uniqueTestRoot(tmpdir(), "keryx-ready");
    roots.push(root);
    await mkdir(path.join(root, ".metaproject"), { recursive: true });
    await keryx(root, "flow", "init", "--title", "ready list");
    const flows = path.join(root, ".metaproject", "flows");
    const [found] = await Array.fromAsync(new Bun.Glob("*/flow.json").scan({ cwd: flows }));
    const file = path.join(flows, found as string);
    const flow = await Bun.file(file).json();
    await writeFile(file, JSON.stringify({ ...flow, tasks }, null, 2), "utf8");
    return { root, file };
  }

  test("prints the list as text and JSON, writes nothing, and leaves plain `next` alone", async () => {
    const { root, file } = await flowWith([task("T1", { files: ["a.ts"] }), task("T2", { files: ["b.ts"] })]);
    const before = await Bun.file(file).text();

    const text = await keryx(root, "flow", "next", "001", "--ready");
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("2 task(s) can start now");
    expect(text.stdout).toContain("worker limit: 3 (flow.max_task_workers)");

    const json = JSON.parse((await keryx(root, "flow", "next", "001", "--ready", "--json")).stdout);
    expect(json.kind).toBe("ready");
    expect(json.maxWorkers).toBe(3);
    expect(json.ready.map((entry: { task: FlowTask }) => entry.task.id)).toEqual(["T1", "T2"]);

    const plain = JSON.parse((await keryx(root, "flow", "next", "001", "--json")).stdout);
    expect(plain.task.id).toBe("T1");
    expect(plain.ready).toBeUndefined();
    expect(await Bun.file(file).text()).toBe(before);
  }, 90_000);

  test("states the configured worker limit in every answer and does not cut the list to it", async () => {
    const { root, file } = await flowWith([task("T1", { files: ["a.ts"] }), task("T2", { files: ["b.ts"] })]);
    await writeFile(path.join(root, ".metaproject", "tasks.config.json"), '{"flow":{"max_task_workers":1}}', "utf8");
    const flow = await Bun.file(file).json();

    async function expectLimit(kind: string): Promise<{ ready?: unknown[] }> {
      const text = await keryx(root, "flow", "next", "001", "--ready");
      expect(text.stdout).toContain("worker limit: 1 (flow.max_task_workers)");
      const json = JSON.parse((await keryx(root, "flow", "next", "001", "--ready", "--json")).stdout);
      expect(json.kind).toBe(kind);
      expect(json.maxWorkers).toBe(1);
      return json;
    }

    expect((await expectLimit("ready")).ready).toHaveLength(2);
    const variants: Array<[string, object]> = [
      ["waiting", { tasks: [task("T1", { lane })] }],
      ["blocked", { tasks: [task("T1", { dependsOn: ["T7"] })] }],
      ["none", { tasks: [task("T1", { status: "done" })] }],
      ["closed", { status: "closed" }],
    ];
    for (const [kind, over] of variants) {
      await writeFile(file, JSON.stringify({ ...flow, ...over }, null, 2), "utf8");
      await expectLimit(kind);
    }
  }, 90_000);

  test("names what holds each task, and says when it can only wait", async () => {
    const running = attempted("started");
    const { root } = await flowWith([
      task("T1", { files: ["a.ts"], lane }),
      task("T2", { files: ["a.ts"] }),
      task("T3", { files: ["b.ts"], attempts: running }),
      task("T4", { dependsOn: ["T1"] }),
    ]);
    const result = await keryx(root, "flow", "next", "001", "--ready");
    expect(result.code).toBe(0);
    for (const line of [
      "Nothing can start until work in flight ends",
      "its lane is open",
      "may share a file with work in flight: T1",
      "an attempt has no recorded end",
      "waiting on T1",
    ]) {
      expect(result.stdout).toContain(line);
    }
  }, 90_000);

  test("marks overlapping ready tasks and says why one waits its turn", async () => {
    const { root } = await flowWith([task("T1", { files: ["a.ts"] }), task("T2", { files: ["a.ts"] }), task("T3")]);
    const result = await keryx(root, "flow", "next", "001", "--ready");
    expect(result.stdout).toContain("shares files with T2: start one of them");
    expect(result.stdout).toContain("records no files, so it starts alone, not beside T1, T2");
  }, 90_000);

  test("a task with files behind a first task without any is not said to record none", async () => {
    const { root } = await flowWith([task("T1"), task("T2", { files: ["a.ts"] }), task("T3")]);
    const result = await keryx(root, "flow", "next", "001", "--ready");
    expect(result.stdout).toContain("waits for T1, which records no files and so starts alone");
    expect(result.stdout).toContain("records no files, so it starts alone, not beside T1");
    const json = JSON.parse((await keryx(root, "flow", "next", "001", "--ready", "--json")).stdout);
    expect(json.held.map((entry: { reason: string }) => entry.reason)).toEqual(["waits-for-lone-task", "runs-alone"]);
  }, 90_000);

  test("every task done", async () => {
    const { root } = await flowWith([task("T1", { status: "done" })]);
    expect((await keryx(root, "flow", "next", "001", "--ready")).stdout).toContain("Every task is done.");
  }, 90_000);

  test("a closed flow says so", async () => {
    const { root, file } = await flowWith([task("T1")]);
    const flow = await Bun.file(file).json();
    await writeFile(file, JSON.stringify({ ...flow, status: "closed" }, null, 2), "utf8");
    const result = await keryx(root, "flow", "next", "001", "--ready");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("is closed; it hands out no task");
  }, 90_000);

  test("a cycle exits non-zero and names the tasks", async () => {
    const { root } = await flowWith([task("T1", { dependsOn: ["T2"] }), task("T2", { dependsOn: ["T1"] })]);
    const result = await keryx(root, "flow", "next", "001", "--ready");
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("dependency cycle: T1, T2");
    expect((await keryx(root, "flow", "next", "001", "--ready", "--json")).code).toBe(1);
  }, 90_000);
});
