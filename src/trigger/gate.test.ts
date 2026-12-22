// Flow 562 (AC7): pinning and verifying a schedule gate, its config validation, and the
// process limits (timeout and output cap kill the whole process group).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gateProblems, loadTriggersConfig, scheduleContentCanonical, triggerEntryProblems } from "./config";
import { changedSinceVerified, gateArgumentPaths, gateArgumentProblem, pinGate, runGateProcess, verifyGate } from "./gate";
import { verifyStoredSchedule } from "./schedule-verify";
import { addConfirmedSchedule } from "./store";

let root = "";
let aside = "";
/** Processes a test started that keryx is not expected to kill (an escaped descendant). */
const strays: number[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-gate-unit-"));
  aside = await mkdtemp(path.join(tmpdir(), "keryx-gate-unit-aside-"));
});
afterEach(async () => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  await rm(root, { recursive: true, force: true });
  await rm(`${root}-tools`, { recursive: true, force: true });
  await rm(aside, { recursive: true, force: true });
});

/** Wait (bounded) for a pid file a gate writes, and return the pid in it. */
async function pidFrom(file: string): Promise<number> {
  for (let i = 0; i < 100; i += 1) {
    const text = await Bun.file(file).text().catch(() => "");
    const pid = Number(text.trim());
    if (text.trim().length > 0 && Number.isSafeInteger(pid) && pid > 0) return pid;
    await Bun.sleep(20);
  }
  throw new Error(`no pid in ${file}`);
}

/**
 * True once `pid` is gone. Polls (bounded) because a SIGKILLed orphan is reaped by its new
 * parent; a zombie counts as gone, since a non-reaping init may leave one behind.
 */
async function gone(pid: number): Promise<boolean> {
  if (!(pid > 0)) throw new Error(`not a pid: ${pid}`);
  for (let i = 0; i < 60; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    if (stat === "" || stat.startsWith("Z")) return true;
    await Bun.sleep(50);
  }
  return false;
}

async function script(dir: string, body: string, name = "gate.sh"): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`, "utf8");
  await chmod(file, 0o755);
  return file;
}

describe("pinGate", () => {
  test("pins the program and every absolute-path file argument; other arguments pass verbatim", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["sh", file, "--flag", "relative/path"], root, "/bin:/usr/bin");
    expect(pinned.ok).toBe(true);
    if (!pinned.ok) return;
    expect(path.isAbsolute(pinned.gate.argv[0]!)).toBe(true);
    expect(pinned.gate.argv.slice(1)).toEqual([file, "--flag", "relative/path"]);
    expect(Object.keys(pinned.gate.argPins ?? {})).toEqual(["1"]);
    expect(gateProblems(pinned.gate)).toEqual([]);
  });

  test("a program script inside the project is refused", async () => {
    const inside = await script(root, "echo hi");
    const pinned = pinGate([inside], root);
    expect(pinned.ok).toBe(false);
  });

  test("an argument naming the project, a path in it, or embedding it is refused", async () => {
    await mkdir(path.join(root, "scripts"), { recursive: true });
    const inside = await script(path.join(root, "scripts"), "echo hi");
    for (const arg of [inside, root, `--file=${inside}`]) {
      const pinned = pinGate(["/bin/sh", arg], root);
      expect(pinned.ok).toBe(false);
      expect(gateArgumentProblem(root, arg)).toBeDefined();
    }
  });

  test("a program not on PATH is refused", () => {
    expect(pinGate(["no-such-program-xyz"], root, "/nonexistent").ok).toBe(false);
  });
});

describe("verifyGate", () => {
  test("passes unchanged; refuses a swapped argument file and an unpinned file argument", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["/bin/sh", file], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    expect((await verifyGate(pinned.gate, root)).ok).toBe(true);

    const other = await script(aside, "echo other", "other.sh");
    const unpinned = await verifyGate({ ...pinned.gate, argv: ["/bin/sh", other], argPins: {} }, root);
    expect(unpinned).toMatchObject({ ok: false });

    await writeFile(file, "#!/bin/sh\necho swapped\n", "utf8");
    const swapped = await verifyGate(pinned.gate, root);
    expect(swapped.ok).toBe(false);
  });
});

describe("gate config validation (part of the signed content)", () => {
  const pin = { realpath: "/bin/sh", sha256: "a".repeat(64) };
  test("argv[0] must be absolute; limits are bounded; failOn must compile; unknown fields are refused", () => {
    expect(gateProblems({ argv: ["sh"], pin })).toContain("action.gate.argv[0]: must be the program's absolute path (it is pinned when the schedule is confirmed)");
    expect(gateProblems({ argv: ["/bin/sh"], pin, timeoutSeconds: 0 }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh"], pin, timeoutSeconds: 3601 }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh"], pin, fallbackIntervalMinutes: 1.5 }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh"], pin, failOn: ["("] }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh"], pin, shell: true })).toEqual(["action.gate.shell: unknown field"]);
    expect(gateProblems({ argv: ["/bin/sh"] }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh", "x"], pin, argPins: { "1": pin } }).length).toBe(1);
    expect(gateProblems({ argv: ["/bin/sh"], pin, timeoutSeconds: 10, fallbackIntervalMinutes: 30, failOn: ["^ERROR"] })).toEqual([]);
  });

  test("a gate on a digest or a review is refused", () => {
    const entry = (extra: Record<string, unknown>): Record<string, unknown> => ({
      name: "g",
      on: { kind: "schedule", cron: "0 * * * *" },
      action: {
        kind: "agent-task",
        prompt: "p",
        dispatch: { provider: "p", model: "m" },
        grants: { network: "off", tools: [] },
        gate: { argv: ["/bin/sh"], pin },
        ...extra,
      },
    });
    expect(triggerEntryProblems(entry({}))).toEqual([]);
    expect(triggerEntryProblems(entry({ review: { ref: "https://github.com/o/r/pull/1" } })).some((p) => p.startsWith("action.gate:"))).toBe(true);
  });

  test("the gate is part of the signed canonical content", () => {
    const base = { name: "g", on: { kind: "schedule", cron: "0 * * * *" }, action: { kind: "agent-task", gate: { argv: ["/bin/sh", "a"], pin } } };
    const edited = { ...base, action: { ...base.action, gate: { argv: ["/bin/sh", "b"], pin } } };
    expect(scheduleContentCanonical(base)).not.toBe(scheduleContentCanonical(edited));
  });
});

describe("runGateProcess", () => {
  test("captures stdout, the exit code and stderr; sets KERYX_TOOL_CALL", async () => {
    const file = await script(aside, 'echo "item $KERYX_TOOL_CALL"; echo oops >&2; exit 3');
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 5000, maxStdoutBytes: 1024 });
    expect(result).toMatchObject({ exitCode: 3, timedOut: false, outputCapped: false, stdout: "item 1\n" });
    expect(result.stderr).toContain("oops");
  });

  test("the timeout kills the whole process group, a background child included", async () => {
    const pidFile = path.join(aside, "child.pid");
    const file = await script(aside, `sleep 30 & echo $! > ${pidFile}; wait`);
    const started = Date.now();
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 500, maxStdoutBytes: 1024 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await gone(await pidFrom(pidFile))).toBe(true);
  });

  test("stdout past the cap kills the gate and reports outputCapped", async () => {
    const file = await script(aside, "while true; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done");
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 10_000, maxStdoutBytes: 4096 });
    expect(result.outputCapped).toBe(true);
    expect(result.timedOut).toBe(false);
  });
});

describe("gate argument paths (review round 1)", () => {
  test("the paths an argument can hand over: itself, a --flag=value / name=value value, a -fVALUE value", () => {
    expect(gateArgumentPaths("/opt/x.sh")).toEqual(["/opt/x.sh"]);
    expect(gateArgumentPaths("--rcfile=/opt/env.sh")).toEqual(["--rcfile=/opt/env.sh", "/opt/env.sh"]);
    expect(gateArgumentPaths("-f/opt/check.awk")).toEqual(["-f/opt/check.awk", "/opt/check.awk"]);
    expect(gateArgumentPaths("--state=open")).toEqual(["--state=open", "open"]);
  });

  test("a file named by --flag=value or -fVALUE is pinned, and swapping it refuses the run", async () => {
    const rc = await script(aside, "echo rc", "env.sh");
    const awk = await script(aside, "echo awk", "check.awk");
    const pinned = pinGate(["/bin/sh", `--rcfile=${rc}`, `-f${awk}`], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    expect(Object.keys(pinned.gate.argPins ?? {}).sort()).toEqual(["1", "2"]);
    expect(gateProblems(pinned.gate)).toEqual([]);
    expect((await verifyGate(pinned.gate, root)).ok).toBe(true);
    await writeFile(rc, "#!/bin/sh\necho swapped\n", "utf8");
    expect(await verifyGate(pinned.gate, root)).toMatchObject({ ok: false });
  });

  test("a file that appears later behind an unpinned --flag=value is refused at run time", async () => {
    const later = path.join(aside, "state.json");
    const pinned = pinGate(["/bin/sh", `--state=${later}`], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    expect(pinned.gate.argPins).toBeUndefined();
    expect((await verifyGate(pinned.gate, root)).ok).toBe(true);
    await writeFile(later, "{}", "utf8");
    const refused = await verifyGate(pinned.gate, root);
    if (refused.ok) throw new Error("expected a refusal");
    expect(refused.reason).toContain("was not there when the schedule was confirmed");
    expect(refused.reason).toContain("may not create or rewrite");
  });

  test("a pinned argument file the gate rewrote refuses the run and says why", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["/bin/sh", file], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    await writeFile(file, "#!/bin/sh\necho rewritten\n", "utf8");
    const refused = await verifyGate(pinned.gate, root);
    if (refused.ok) throw new Error("expected a refusal");
    expect(refused.reason).toContain("may not create or rewrite");
  });

  test("a sibling directory that shares the project's name prefix is not the project", async () => {
    await mkdir(`${root}-tools`, { recursive: true });
    const sibling = await script(`${root}-tools`, "echo hi", "check.sh");
    for (const arg of [sibling, `--file=${sibling}`, `${root}2/x`, `see ${root}-tools/x`]) {
      expect(gateArgumentProblem(root, arg)).toBeUndefined();
    }
    expect(pinGate(["/bin/sh", sibling], root).ok).toBe(true);
    // The root itself inside free text still counts, on a path boundary.
    expect(gateArgumentProblem(root, `source ${root}/x.sh`)).toContain("names this project");
    expect(gateArgumentProblem(root, `'${root}'`)).toContain("names this project");
  });

  test("a relative path that climbs out of the gate's empty working directory is refused", () => {
    for (const arg of ["../x", "../../etc/x", "--file=../x", "-f../x", "a/../../b"]) {
      expect(gateArgumentProblem(root, arg)).toContain("climbs out");
      expect(pinGate(["/bin/sh", arg], root).ok).toBe(false);
    }
    // A relative path that stays in that (fresh, empty) directory, and a git range, are fine.
    for (const arg of ["relative/path", "--out=report.txt", "origin/main..HEAD", "a...b"]) {
      expect(gateArgumentProblem(root, arg)).toBeUndefined();
    }
  });

  test("symlink arm: an outside path whose realpath is inside the project is refused", async () => {
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await script(path.join(root, "scripts"), "echo hi", "x.sh");
    const link = path.join(aside, "into-project");
    await symlink(path.join(root, "scripts"), link);
    const arg = path.join(link, "x.sh");
    expect(arg.includes(root)).toBe(false);
    expect(gateArgumentProblem(root, arg)).toContain("resolves inside this project");
    expect(gateArgumentProblem(root, `--file=${arg}`)).toContain("resolves inside this project");
    expect(pinGate(["/bin/sh", arg], root).ok).toBe(false);
  });

  test("a project reached through a symlinked root is recognised either way", async () => {
    const rootLink = path.join(aside, "root-link");
    await symlink(root, rootLink);
    expect(gateArgumentProblem(rootLink, path.join(realpathSync(root), "x.sh"))).toBeDefined();
    expect(gateArgumentProblem(root, path.join(rootLink, "x.sh"))).toBeDefined();
  });

  test("an argument naming a directory is refused at confirmation; /dev/null is allowed", () => {
    const pinnedDir = pinGate(["/bin/sh", aside], root);
    if (pinnedDir.ok) throw new Error("expected a refusal");
    expect(pinnedDir.problems.join("; ")).toContain("not a regular file");
    expect(pinGate(["/bin/sh", "--out=/dev/null"], root).ok).toBe(true);
  });

  test("an absolute path that names no file yet is allowed (an API path such as /repos/o/r/pulls)", () => {
    const pinned = pinGate(["/bin/sh", "/repos/o/r/pulls"], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    expect(pinned.gate.argPins).toBeUndefined();
  });
});

describe("verifyGate: run-time twins and the re-check before exec", () => {
  test("an argv edited to name the project is refused at run time, not only at draft", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["/bin/sh", file], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    for (const arg of [path.join(root, "x.sh"), `--file=${root}/x.sh`]) {
      const refused = await verifyGate({ ...pinned.gate, argv: ["/bin/sh", arg], argPins: {} }, root);
      if (refused.ok) throw new Error(`expected ${arg} to be refused`);
      expect(refused.reason).toContain("project");
    }
  });

  test("a deleted pinned argument file refuses the run", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["/bin/sh", file], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    await unlink(file);
    const refused = await verifyGate(pinned.gate, root);
    if (refused.ok) throw new Error("expected a refusal");
    expect(refused.reason).toContain("no longer exists");
  });

  test("verifyGate returns the program and every pinned file; changedSinceVerified sees a touched one", async () => {
    const file = await script(aside, "echo hi");
    const pinned = pinGate(["/bin/sh", file], root);
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    const verified = await verifyGate(pinned.gate, root);
    if (!verified.ok) throw new Error(verified.reason);
    expect(verified.files.map((f) => f.file)).toEqual([pinned.gate.pin.realpath, realpathSync(file)]);
    expect(changedSinceVerified(verified.files)).toBeUndefined();
    await utimes(file, new Date(), new Date(Date.now() + 60_000));
    expect(changedSinceVerified(verified.files)).toBe(realpathSync(file));
  });

  test("a '#!' script as the program pins its interpreter, and verifyGate re-checks both", async () => {
    const program = await script(aside, "echo hi", "find-work");
    const pinned = pinGate([program], root, "/bin:/usr/bin");
    if (!pinned.ok) throw new Error(pinned.problems.join("; "));
    expect(pinned.gate.pin.interpreter?.command).toBe("/bin/sh");
    const verified = await verifyGate(pinned.gate, root, "/bin:/usr/bin");
    if (!verified.ok) throw new Error(verified.reason);
    expect(verified.files.map((f) => f.file)).toEqual([realpathSync(program), realpathSync("/bin/sh")]);
  });

  describe("resume path (verifyStoredSchedule)", () => {
    const saved = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
    let keyHome = "";
    beforeEach(async () => {
      keyHome = await mkdtemp(path.join(tmpdir(), "keryx-gate-unit-key-"));
      process.env["HOME"] = keyHome;
      process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
    });
    afterEach(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(keyHome, { recursive: true, force: true });
    });

    test("a confirmed gated schedule verifies, and is refused (grants-changed) once its argument file is swapped", async () => {
      const file = await script(aside, "echo item");
      const pinned = pinGate(["/bin/sh", file], root);
      if (!pinned.ok) throw new Error(pinned.problems.join("; "));
      await addConfirmedSchedule(root, {
        name: "gated",
        on: { kind: "schedule", cron: "0 * * * *" },
        action: {
          kind: "agent-task",
          prompt: "p",
          dispatch: { provider: "p", model: "m", permissionMode: "ask", maxSeconds: 60 },
          grants: { network: "off", tools: [], repos: [], bins: {}, binDigests: {} },
          gate: pinned.gate,
        },
      });
      const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "gated");
      if (entry === undefined) throw new Error("the stored schedule did not load");
      expect(await verifyStoredSchedule(root, entry)).toEqual({ ok: true });
      await writeFile(file, "#!/bin/sh\necho swapped\n", "utf8");
      expect(await verifyStoredSchedule(root, entry)).toMatchObject({ ok: false, code: "grants-changed" });
    });
  });
});

describe("gate config validation bounds (signed content)", () => {
  const pin = { realpath: "/bin/sh", sha256: "a".repeat(64) };
  const ok = { argv: ["/bin/sh"], pin };
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>, number]> = [
    ["32 argv elements", { ...ok, argv: ["/bin/sh", ...Array.from({ length: 31 }, () => "x")] }, 0],
    ["33 argv elements", { ...ok, argv: ["/bin/sh", ...Array.from({ length: 32 }, () => "x")] }, 1],
    ["an empty argv", { ...ok, argv: [] }, 1],
    ["an argument of 1000 characters", { ...ok, argv: ["/bin/sh", "x".repeat(1000)] }, 0],
    ["an argument of 1001 characters", { ...ok, argv: ["/bin/sh", "x".repeat(1001)] }, 1],
    ["an empty argument", { ...ok, argv: ["/bin/sh", ""] }, 1],
    ["an argument with NUL", { ...ok, argv: ["/bin/sh", "a\0b"] }, 1],
    ["a non-string argument", { ...ok, argv: ["/bin/sh", 3] }, 1],
    ["argPins index 0", { ...ok, argv: ["/bin/sh", "/x"], argPins: { "0": pin } }, 1],
    ["argPins on a relative argument", { ...ok, argv: ["/bin/sh", "x"], argPins: { "1": pin } }, 1],
    ["argPins on a --flag=/abs argument", { ...ok, argv: ["/bin/sh", "--f=/x"], argPins: { "1": pin } }, 0],
    ["argPins past the argv", { ...ok, argv: ["/bin/sh", "/x"], argPins: { "2": pin } }, 1],
    ["a malformed argPins entry", { ...ok, argv: ["/bin/sh", "/x"], argPins: { "1": { realpath: "x", sha256: "a".repeat(64) } } }, 1],
    ["timeout 3600", { ...ok, timeoutSeconds: 3600 }, 0],
    ["fallback 10080 minutes", { ...ok, fallbackIntervalMinutes: 10_080 }, 0],
    ["fallback 10081 minutes", { ...ok, fallbackIntervalMinutes: 10_081 }, 1],
    ["fallback 0 minutes", { ...ok, fallbackIntervalMinutes: 0 }, 1],
    ["10 failOn patterns", { ...ok, failOn: Array.from({ length: 10 }, () => "^E") }, 0],
    ["11 failOn patterns", { ...ok, failOn: Array.from({ length: 11 }, () => "^E") }, 1],
    ["a failOn pattern of 200 characters", { ...ok, failOn: ["x".repeat(200)] }, 0],
    ["a failOn pattern of 201 characters", { ...ok, failOn: ["x".repeat(201)] }, 1],
    ["a non-string failOn pattern", { ...ok, failOn: [7] }, 1],
    ["an empty failOn pattern", { ...ok, failOn: [""] }, 1],
    ["a script pin whose interpreter has no command", { ...ok, pin: { ...pin, interpreter: { realpath: "/bin/sh", sha256: "b".repeat(64) } } }, 1],
    ["a script pin whose interpreter realpath is relative", { ...ok, pin: { ...pin, interpreter: { command: "sh", realpath: "sh", sha256: "b".repeat(64) } } }, 1],
    ["a well-formed script pin", { ...ok, pin: { ...pin, interpreter: { command: "/bin/sh", realpath: "/bin/sh", sha256: "b".repeat(64) } } }, 0],
  ];
  test.each(cases)("%s", (_label, gate, count) => {
    expect(gateProblems(gate).length).toBe(count);
  });

  const entry = (action: Record<string, unknown>): Record<string, unknown> => ({
    name: "g",
    on: { kind: "schedule", cron: "0 * * * *" },
    action: { kind: "agent-task", prompt: "p", dispatch: { provider: "p", model: "m" }, grants: { network: "off", tools: [] }, ...action },
  });

  test("a gate on a digest is refused", () => {
    expect(triggerEntryProblems(entry({ digest: {}, gate: ok })).some((p) => p.startsWith("action.gate: a gate belongs"))).toBe(true);
  });

  test("grants.binDigests: a malformed interpreter pin is refused, like the gate's", () => {
    const bad = { realpath: "/usr/bin/gh", sha256: "c".repeat(64), interpreter: { realpath: "/bin/sh", sha256: "b".repeat(64) } };
    const problems = triggerEntryProblems(entry({ grants: { network: "off", tools: [], bins: { gh: "/usr/bin/gh" }, binDigests: { gh: bad } } }));
    expect(problems.some((p) => p.startsWith("action.grants.binDigests.gh:"))).toBe(true);
  });
});

describe("runGateProcess bounds whatever the gate leaves behind (review round 1)", () => {
  const env = { PATH: "/usr/bin:/bin" };
  const perl = spawnSync("perl", ["-MPOSIX", "-e", "exit 0"]).status === 0;

  test("exit 0 with an in-group child still holding stdout settles promptly as success, and the child is killed", async () => {
    const pidFile = path.join(aside, "child.pid");
    const file = await script(aside, `sleep 30 & echo $! > ${pidFile}; echo item`);
    const started = Date.now();
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 8000, maxStdoutBytes: 1024 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, outputCapped: false, stdout: "item\n" });
    expect(await gone(await pidFrom(pidFile))).toBe(true);
  }, 15_000);

  test("a timeout that fires during the exit grace keeps the exit code the gate already returned", async () => {
    const pidFile = path.join(aside, "child.pid");
    const file = await script(aside, `sleep 30 & echo $! > ${pidFile}; echo item`);
    // The gate exits at once; its child holds stdout, so the grace runs, and the timeout fires inside it.
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 300, maxStdoutBytes: 1024, exitGraceMs: 3000 });
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, outputCapped: false, stdout: "item\n" });
    expect(await gone(await pidFrom(pidFile))).toBe(true);
  }, 15_000);

  test("exit 0 leaving a child with no stdio: the leftover is killed after the normal exit", async () => {
    const pidFile = path.join(aside, "child.pid");
    const file = await script(aside, `sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}; echo item`);
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 8000, maxStdoutBytes: 1024 });
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, stdout: "item\n" });
    expect(await gone(await pidFrom(pidFile))).toBe(true);
  }, 15_000);

  test("a clean exit with no leftover sends no SIGKILL: an empty group's id may be recycled", async () => {
    const file = await script(aside, "echo item");
    const sent: unknown[] = [];
    const realKill = process.kill.bind(process);
    process.kill = ((pid: number, signal?: string | number) => {
      if (signal !== 0 && signal !== undefined) sent.push([pid, signal]);
      return realKill(pid, signal);
    }) as typeof process.kill;
    try {
      const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 8000, maxStdoutBytes: 1024 });
      expect(result).toMatchObject({ exitCode: 0, stdout: "item\n" });
    } finally {
      process.kill = realKill;
    }
    expect(sent).toEqual([]);
  }, 15_000);

  // `setsid` (util-linux) is not on macOS; perl's POSIX::setsid is on both, so it stands in.
  // Without perl there is no portable way to leave the process group from /bin/sh: skipped.
  test.skipIf(!perl)("a child that escapes the group cannot hang the run past the timeout", async () => {
    const pidFile = path.join(aside, "escaped.pid");
    const file = await script(aside, `perl -MPOSIX -e 'POSIX::setsid(); sleep 30' & echo $! > ${pidFile}; sleep 30`);
    const started = Date.now();
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 1000, maxStdoutBytes: 1024 });
    strays.push(await pidFrom(pidFile));
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 45_000);

  test.skipIf(!perl)("a gate that exits 0 leaving an escaped child on stdout settles as success after the grace", async () => {
    const pidFile = path.join(aside, "escaped.pid");
    const file = await script(aside, `perl -MPOSIX -e 'POSIX::setsid(); sleep 30' & echo $! > ${pidFile}; echo item`);
    const started = Date.now();
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 8000, maxStdoutBytes: 1024 });
    strays.push(await pidFrom(pidFile));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, stdout: "item\n" });
  }, 45_000);

  test("stderr past its cap kills the gate and reports outputCapped", async () => {
    const file = await script(aside, "while true; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx >&2; done");
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env, timeoutMs: 5000, maxStdoutBytes: 1024, maxStderrBytes: 4096 });
    expect(result.outputCapped).toBe(true);
    expect(result.timedOut).toBe(false);
  }, 15_000);

  test("a program that cannot be executed is a spawn error with no exit code", async () => {
    const file = path.join(aside, "not-executable");
    await writeFile(file, "#!/bin/sh\necho hi\n", "utf8");
    const result = await runGateProcess(file, [], { cwd: aside, env, timeoutMs: 5000, maxStdoutBytes: 1024 });
    expect(result.exitCode).toBeNull();
    if (result.spawnError === undefined) throw new Error("expected a spawn error");
  });
});
