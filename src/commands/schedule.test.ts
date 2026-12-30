import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
// Flow 295 (AC9, and AC6's "declining writes nothing"): `keryx schedule` end to end,
// using a temporary unit directory and a fake systemctl. Nothing is installed on this
// machine and no model is called: the provider is "fake", which the dispatcher refuses
// (`provider-usage-unknown`) before any call.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scheduleCommand, type ScheduleCommandDeps } from "./schedule";
import { loadTriggersConfig, scheduleStorePath } from "../trigger/config";
import { readTriggerRuns } from "../trigger/record";
import type { CommandResult, ScheduleHost } from "../trigger/install";
import { projectScheduleHash } from "../trigger/schedule";

// Flow 295 (F1): confirming a schedule creates the per-machine signing key in keryx's
// user-global directory. Point HOME and XDG_DATA_HOME at a throwaway directory so no
// test ever writes the developer's real key.
let keyHome = "";
const savedKeyEnv = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
beforeEach(async () => {
  keyHome = await mkdtemp(path.join(tmpdir(), "keryx-schedule-key-home-"));
  process.env["HOME"] = keyHome;
  process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
});
afterEach(async () => {
  for (const [name, value] of Object.entries(savedKeyEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(keyHome, { recursive: true, force: true });
});

/** A real, executable stand-in for a granted program, outside every project root. */
function fakeProgram(program: string): string {
  const dir = path.join(keyHome, "bin");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, program);
  // A real binary, not a `#!` script: drafting refuses scripts and shims (flow 295 N2).
  // `true` lives in /bin on Linux and in /usr/bin on macOS (flow 295: macOS CI).
  copyFileSync(Bun.which("true") ?? "/usr/bin/true", file);
  chmodSync(file, 0o755);
  return file;
}


let root = "";
let unitDir = "";
let out: string[] = [];
let calls: string[] = [];
const realLog = console.log;
const realError = console.error;

function deps(extra: Partial<ScheduleCommandDeps> = {}): ScheduleCommandDeps {
  const host: ScheduleHost = {
    backend: "systemd",
    unitDir,
    user: "someone",
    // flow 319: a bun-named interpreter, so the safe re-exec flags this
    // card is meant to show (below) are actually inserted — see
    // `isBunExecPath`/`invocationArgv` in src/trigger/schedule.ts, which
    // insert SAFE_BUN_SPAWN_ARGS only for Bun, never for Node.
    invocation: { execPath: "/opt/bin/bun", scriptPath: "/bin/true" },
    run: async (command, args): Promise<CommandResult> => {
      calls.push([command, ...args].join(" "));
      return command === "loginctl" ? { code: 0, stdout: "Linger=no\n", stderr: "" } : { code: 0, stdout: "", stderr: "" };
    },
  };
  return {
    cwd: root,
    isTerminal: true,
    host,
    now: () => new Date(2026, 8, 23, 5, 7, 0),
    resolveProgram: (p) => fakeProgram(p),
    accountOf: async () => "MrCipherSmith",
    // Flow 302: this suite drafts against the "fake" provider on purpose (no model is
    // ever called), so the two new draft-time checks are stubbed to stay out of its way;
    // they get their own dedicated tests.
    checkCredential: async () => ({ ok: true }),
    ...extra,
  };
}

const ADD = [
  "add",
  "--name",
  "check-github",
  "--every",
  "every 4 hours",
  "--prompt",
  "Check open PRs and summarise what needs my attention.",
  "--provider",
  "fake",
  "--model",
  "m",
  "--rates",
  "3,15",
  "--ceiling",
  "0.5",
  "--tool",
  "gh.pr.list,gh.issue.list",
  "--repo",
  "MrCipherSmith/keryx",
];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-schedule-cli-"));
  unitDir = await mkdtemp(path.join(tmpdir(), "keryx-schedule-units-"));
  out = [];
  calls = [];
  console.log = (...parts: unknown[]) => void out.push(parts.map(String).join(" "));
  console.error = (...parts: unknown[]) => void out.push(parts.map(String).join(" "));
  process.exitCode = 0;
});
afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  await rm(root, { recursive: true, force: true });
  await rm(unitDir, { recursive: true, force: true });
});

describe("keryx schedule add", () => {
  test("prints the full confirmation card; declining writes no config and installs nothing", async () => {
    await scheduleCommand(ADD, deps({ confirm: async () => false }));
    const text = out.join("\n");
    expect(text).toContain("cadence: 0 */4 * * * (every 4 hours)");
    expect(text).toContain("next runs: ");
    expect(text).toContain("prompt: Check open PRs and summarise what needs my attention.");
    expect(text).toContain("runner: fake/m, permission mode ask");
    expect(text).toContain("cost: reported in every run's report, never a limit");
    expect(text).toContain("over its $0.5 ceiling");
    expect(text).toContain("network: off");
    expect(text).toContain(`  - gh.pr.list: ${path.join(keyHome, "bin", "gh")}`);
    expect(text).toContain("  account: gh: MrCipherSmith");
    expect(text).toContain(`install: systemd — ${path.join(unitDir, `keryx-${projectScheduleHash(root)}-check-github.service`)} + .timer`);
    // R3 (by-design output change, R2-02): `invocationArgv` inserts the two
    // safe re-exec flags between the interpreter and the script path for
    // every script-based invocation — this card is meant to show the timer's
    // ACTUAL command, so it must show them too, not the pre-R2-02 shape.
    expect(text).toContain("runs: /opt/bin/bun --no-env-file --config=/dev/null /bin/true trigger run --schedule check-github");
    expect(text).toContain("linger: off");
    expect(text).toContain("not confirmed — nothing was written or installed");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
    expect(await readdir(unitDir)).toEqual([]);
    expect(calls.filter((c) => c.startsWith("systemctl"))).toEqual([]);
  });

  test("confirming stores the entry with its hash and installs the timer", async () => {
    await scheduleCommand(ADD, deps({ confirm: async () => true }));
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    expect(entry?.source).toBe("store");
    expect(entry?.confirmedHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await readdir(unitDir)).length).toBe(2);
    expect(calls).toContain(`systemctl --user enable --now keryx-${projectScheduleHash(root)}-check-github.timer`);
  });

  test("missing required flags are reported together and nothing is written", async () => {
    await scheduleCommand(["add", "--name", "x"], deps());
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("missing --prompt, --provider, --model, --every (or --cron)");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });

  // --- flow 302: the "Known" gap in 0.2.158's CHANGELOG ----------------------------------
  // Drafting used to accept any provider name, so a confirmed schedule could install a
  // timer whose every fire refused at run time with `dispatch-refused
  // (provider-usage-unknown)`, or with no usable credential. `keryx schedule add` calls the
  // same `draftSchedule` the tool path (`schedule-tools.test.ts`) does; these are the
  // CLI-path half of that pair.

  // Owner decision 2026-11-18 (replaces the flow 302 usage-reporting refusal): cost is reported, never a gate,
  // so a provider that reports no token usage is NOT refused. Its runs say "cost unknown".
  test("a provider that reports no token usage is NOT refused: it drafts, stores and installs", async () => {
    await scheduleCommand(ADD.map((a) => (a === "fake" ? "some-unpriced-gateway" : a)), deps({ confirm: async () => true }));
    expect(process.exitCode).not.toBe(1);
    expect(out.join("\n")).not.toContain("not known to report token usage");
    expect(existsSync(scheduleStorePath(root))).toBe(true);
    expect((await readdir(unitDir)).length).toBe(2);
  });

  test("flow 302: a provider with no usable credential is refused, and nothing is written or installed", async () => {
    await scheduleCommand(
      ADD,
      deps({
        confirm: async () => true,
        checkCredential: async () => ({ ok: false, reason: 'provider "fake" has no usable credential in this environment' }),
      }),
    );
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("no usable credential");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
    expect(await readdir(unitDir)).toEqual([]);
  });

  test("flow 302 (production wiring): a real provider with no usable credential in this environment is refused, and nothing is written or installed", async () => {
    const savedKey = process.env["ANTHROPIC_API_KEY"];
    delete process.env["ANTHROPIC_API_KEY"];
    try {
      const args = ADD.map((a) => (a === "fake" ? "anthropic" : a));
      // The credential check is not stubbed here — this exercises the real `providerHasUsableCredential` wiring from `./trigger-dispatch`, not a test double.
      await scheduleCommand(args, deps({ confirm: async () => true, checkCredential: undefined }));
    } finally {
      if (savedKey !== undefined) process.env["ANTHROPIC_API_KEY"] = savedKey;
    }
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("no usable credential");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });
});

describe("permission mode and optional cost (owner decision 2026-11-18)", () => {
  const withoutFlag = (args: readonly string[], name: string): string[] => {
    const i = args.indexOf(name);
    return [...args.slice(0, i), ...args.slice(i + 2)];
  };

  test("--mode auto is accepted and stored; the card says what each mode does", async () => {
    await scheduleCommand([...ADD, "--mode", "auto"], deps({ confirm: async () => true }));
    expect(out.join("\n")).toContain("permission mode auto");
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    expect(entry?.action.kind === "agent-task" ? entry.action.dispatch.permissionMode : undefined).toBe("auto");
  });

  test("--mode trust is stored; an unknown mode is refused naming all three", async () => {
    await scheduleCommand([...ADD, "--mode", "trust"], deps({ confirm: async () => true }));
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    expect(entry?.action.kind === "agent-task" ? entry.action.dispatch.permissionMode : undefined).toBe("trust");
    out = [];
    await scheduleCommand([...ADD.map((a) => (a === "check-github" ? "other" : a)), "--mode", "yolo"], deps({ confirm: async () => true }));
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain('--mode must be "ask", "trust" or "auto"');
  });

  test("the help text says an unattended ask denies, and that cost is reported, never a limit", async () => {
    await scheduleCommand(["--help"], deps());
    const text = out.join("\n");
    expect(text).toContain("[--mode ask|trust|auto]");
    expect(text).toContain('"ask" means every command that would need approval is DENIED');
    expect(text).toContain("Cost is REPORTED, never a limit");
  });

  test("--rates and --ceiling are optional: no rates, no ceiling still drafts, stores and installs", async () => {
    await scheduleCommand(withoutFlag(withoutFlag(ADD, "--rates"), "--ceiling"), deps({ confirm: async () => true }));
    expect(process.exitCode).not.toBe(1);
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    const dispatch = entry?.action.kind === "agent-task" ? entry.action.dispatch : undefined;
    expect(dispatch?.rates).toBeUndefined();
    expect(dispatch?.ceilingUsd).toBeUndefined();
    expect(out.join("\n")).toContain('no rates, so the cost reads "cost unknown"');
  });
});

describe("list / pause / resume / run / remove", () => {
  test("the full lifecycle, and a fire while paused records no-op", async () => {
    await scheduleCommand([...ADD, "--yes"], deps());
    out = [];
    await scheduleCommand(["list"], deps());
    expect(out.join("\n")).toContain('check-github  [enabled]  cron "0 */4 * * *"  installed  next: ');
    expect(out.join("\n")).toContain("last: never ran  report: none yet");

    calls = [];
    await scheduleCommand(["pause", "check-github"], deps());
    expect(calls).toContain(`systemctl --user disable --now keryx-${projectScheduleHash(root)}-check-github.timer`);
    expect(loadTriggersConfig(root).triggers.find((t) => t.name === "check-github")?.enabled).toBe(false);

    // The timer is off, but a stray fire (a manual run) while paused is a no-op.
    await scheduleCommand(["run", "check-github"], deps());
    let read = await readTriggerRuns(root);
    if (read.state !== "present") throw new Error("no ledger");
    expect(read.records.at(-1)?.outcome).toBe("no-op");

    await scheduleCommand(["resume", "check-github"], deps());
    expect(loadTriggersConfig(root).triggers.find((t) => t.name === "check-github")?.enabled).toBe(true);

    // run: one pass now. The "fake" provider runs the (offline) agent: no usage-based refusal exists any more.
    await scheduleCommand(["run", "check-github"], deps());
    read = await readTriggerRuns(root);
    if (read.state !== "present") throw new Error("no ledger");
    expect(read.records.at(-1)?.agentTask?.refusal).not.toBe("provider-usage-unknown");

    // remove: declined changes nothing; confirmed uninstalls and deletes.
    await scheduleCommand(["remove", "check-github"], deps({ confirm: async () => false }));
    expect((await readdir(unitDir)).length).toBe(2);
    await scheduleCommand(["remove", "check-github", "--yes"], deps());
    expect(await readdir(unitDir)).toEqual([]);
    expect(loadTriggersConfig(root).triggers.find((t) => t.name === "check-github")).toBeUndefined();
  });
});

describe("one-time runs and the fallback model", () => {
  const at = (cadence: string): string[] => ADD.map((a) => (a === "every 4 hours" ? cadence : a));
  const dispatchOf = () => {
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    return entry?.action.kind === "agent-task" ? entry.action.dispatch : undefined;
  };

  test("tomorrow at 10:00 is stored as one time, installed, and listed as such", async () => {
    await scheduleCommand(at("tomorrow at 10:00"), deps({ confirm: async () => true }));
    expect(out.join("\n")).toContain("2026-09-24 10:00");
    expect(loadTriggersConfig(root).triggers[0]?.fire).toEqual({ kind: "schedule", cron: "0 10 24 9 *", once: "2026-09-24T10:00" });
    expect((await readdir(unitDir)).length).toBe(2);
    out = [];
    await scheduleCommand(["list"], deps());
    expect(out.join("\n")).toContain("once at 2026-09-24 10:00  installed");
  });

  test("a time that has passed is refused; a paused one cannot be resumed after its time", async () => {
    await scheduleCommand(at("today at 03:00"), deps({ confirm: async () => true }));
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("has already passed");
    process.exitCode = 0;
    await scheduleCommand(at("tomorrow at 10:00"), deps({ confirm: async () => true }));
    await scheduleCommand(["pause", "check-github"], deps());
    await scheduleCommand(["resume", "check-github"], deps({ now: () => new Date(2026, 8, 25, 5, 0) }));
    expect(process.exitCode).toBe(1);
    expect(loadTriggersConfig(root).triggers[0]?.enabled).toBe(false);
  });

  test("a card confirmed after its time passed stores nothing", async () => {
    let now = new Date(2026, 8, 23, 5, 7, 0);
    await scheduleCommand(at("today at 05:10"), deps({ now: () => now, confirm: async () => ((now = new Date(2026, 8, 23, 5, 11, 0)), true) }));
    expect(process.exitCode).toBe(1);
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });

  test("--fallback-model takes the schedule's provider unless another is named; the card shows it", async () => {
    await scheduleCommand([...ADD, "--fallback-model", "m2"], deps({ confirm: async () => true }));
    expect(dispatchOf()?.fallback).toEqual({ provider: "fake", model: "m2" });
    expect(out.join("\n")).toContain("fake/m2");
  });

  test("a fallback equal to the model, or a provider without a model, is refused", async () => {
    await scheduleCommand([...ADD, "--fallback-model", "m"], deps({ confirm: async () => true }));
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    await scheduleCommand([...ADD, "--fallback-provider", "other"], deps({ confirm: async () => true }));
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("--fallback-provider needs --fallback-model");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });

  test("a fallback without a usable credential is refused", async () => {
    const checkCredential: ScheduleCommandDeps["checkCredential"] = async (provider) => (provider === "spare" ? { ok: false, reason: "no usable credential" } : { ok: true });
    await scheduleCommand([...ADD, "--fallback-provider", "spare", "--fallback-model", "s"], deps({ confirm: async () => true, checkCredential }));
    expect(process.exitCode).toBe(1);
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });
});
