// Flow 562 (AC7): pinning and verifying a schedule gate, its config validation, and the
// process limits (timeout and output cap kill the whole process group).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gateProblems, scheduleContentCanonical, triggerEntryProblems } from "./config";
import { gateArgumentProblem, pinGate, runGateProcess, verifyGate } from "./gate";

let root = "";
let aside = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-gate-unit-"));
  aside = await mkdtemp(path.join(tmpdir(), "keryx-gate-unit-aside-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(aside, { recursive: true, force: true });
});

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
    const childPid = Number((await Bun.file(pidFile).text()).trim());
    await Bun.sleep(100);
    let alive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });

  test("stdout past the cap kills the gate and reports outputCapped", async () => {
    const file = await script(aside, "while true; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done");
    const result = await runGateProcess("/bin/sh", [file], { cwd: aside, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 10_000, maxStdoutBytes: 4096 });
    expect(result.outputCapped).toBe(true);
    expect(result.timedOut).toBe(false);
  });
});
