import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
// Flow 295 (AC9, and AC6's "declining writes nothing"): `keryx schedule` end to end,
// using a temporary unit directory and a fake systemctl. Nothing is installed on this
// machine and no model is called: the provider is "fake", which the dispatcher refuses
// (`provider-usage-unknown`) before any call.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scheduleCommand, type ScheduleCommandDeps } from "./schedule";
import { loadTriggersConfig, scheduleStorePath } from "../trigger/config";
import { verifyStoredSchedule } from "../trigger/schedule-verify";
import { finishOneTimeSchedule } from "../trigger/schedules";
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
    expect(out.join("\n")).toContain("missing --prompt (or --prompt-file), --provider, --model, --every (or --cron)");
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

describe("a task in a project session", () => {
  const PLAIN = ["add", "--name", "nightly", "--every", "every 4 hours", "--prompt", "Update the folio.", "--provider", "fake", "--model", "m"];
  const action = () => {
    const found = loadTriggersConfig(root).triggers.find((t) => t.name === "nightly")!.action;
    return found.kind === "agent-task" ? found : undefined;
  };
  const said = async (args: string[]): Promise<string> => {
    out = [];
    await scheduleCommand(args, deps({ confirm: async () => true }));
    return out.join("\n");
  };

  test("is what a new task is; the card says what it can do, as whom, and that it sends nothing", async () => {
    const card = await said(PLAIN);
    for (const text of ["runs in: a new session of this project, in auto mode", "no sandbox", "GitHub account: gh: MrCipherSmith", "sends to GitHub without asking you: nothing", "never, whatever is allowed: merge", "max 1800s per run", "with your PATH: "]) expect(card).toContain(text);
    expect(card).not.toContain("granted tools");
    expect(action()).toMatchObject({ session: { allow: [] }, dispatch: { permissionMode: "auto", maxSeconds: 1800 }, grants: { network: "full", tools: [] } });
    expect(await said(["show", "nightly"])).toContain("sends to GitHub without asking you: nothing");
  });

  test("a permission is asked for by name, shown before and after, and taken away again", async () => {
    await said(PLAIN);
    const widened = await said(["edit", "nightly", "--allow", "push-branches"]);
    expect(widened).toContain("changed (what it sends without asking)");
    expect(widened).toContain("WITHOUT asking you, in your name: PUSH to branches other than the default one");
    expect(action()?.session?.allow).toEqual(["push-branches"]);
    // Another change keeps it.
    await said(["edit", "nightly", "--every", "hourly"]);
    expect(action()?.session?.allow).toEqual(["push-branches"]);
    await said(["edit", "nightly", "--no-allow"]);
    expect(action()?.session?.allow).toEqual([]);
    expect(await said(["edit", "nightly", "--allow", "merge"])).toContain("nothing else can be allowed");
  });

  test("the sandbox is chosen by name or by one of its settings, and moving between the two is said", async () => {
    await said([...PLAIN, "--mode", "ask"]);
    expect(action()?.session).toBeUndefined();
    expect(await said(["edit", "nightly", "--allow", "push-branches"])).toContain("Add --session");
    expect(await said(["edit", "nightly", "--session"])).toContain("where it runs");
    expect(action()?.session).toEqual({ allow: [] });
    expect(await said(["edit", "nightly", "--network", "off"])).toContain("Add --sandbox");
    await said(["edit", "nightly", "--sandbox", "--tool", "gh.pr.list", "--repo", "me/app"]);
    expect(action()).toMatchObject({ dispatch: { permissionMode: "ask" }, grants: { network: "off", tools: ["gh.pr.list"] } });
    expect(action()?.session).toBeUndefined();
    expect(await said([...PLAIN.slice(0, 2), "other", ...PLAIN.slice(3), "--session", "--tool", "gh.pr.list"])).toContain("belong to the sandbox");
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

describe("edit", () => {
  const stored = () => {
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    if (entry?.action.kind !== "agent-task") throw new Error("not stored");
    return { ...entry, action: entry.action };
  };
  const timer = (): string => `keryx-${projectScheduleHash(root)}-check-github.timer`;

  beforeEach(async () => {
    await scheduleCommand([...ADD, "--yes"], deps());
    out = [];
    calls = [];
  });

  test("changes only the named settings, signs again and leaves the timer alone when it is not concerned", async () => {
    const before = stored();
    await scheduleCommand(["edit", "check-github", "--mode", "trust", "--prompt", "Only the red ones.", "--yes"], deps());
    const after = stored();
    expect(after.action.prompt).toBe("Only the red ones.");
    expect(after.action.dispatch).toEqual({ ...before.action.dispatch, permissionMode: "trust" });
    // The test's program is copied anew for each draft, so its inode and time differ.
    expect({ ...after.action.grants, binDigests: {} }).toEqual({ ...before.action.grants, binDigests: {} });
    expect(after.fire).toEqual(before.fire);
    expect(after.confirmedHash).not.toBe(before.confirmedHash!);
    expect(await verifyStoredSchedule(root, after)).toEqual({ ok: true });
    expect(calls.filter((c) => /enable|disable/.test(c))).toEqual([]);
    const text = out.join("\n");
    expect(text).toContain("  - prompt: Check open PRs and summarise what needs my attention.\n  + prompt: Only the red ones.");
    expect(text).toContain("unchanged: cadence, cost and time limit, network, granted tools, timer");
    expect(text).toContain("changed (prompt, runner); its timer stays as it was");
  });

  test("a new cadence rewrites and restarts the timer; a paused schedule stays paused and gets it on resume", async () => {
    await scheduleCommand(["edit", "check-github", "--every", "daily at 07:15", "--yes"], deps());
    expect(calls.filter((c) => /enable|disable/.test(c))).toEqual([`systemctl --user disable --now ${timer()}`, `systemctl --user enable --now ${timer()}`]);
    expect(await readFile(path.join(unitDir, timer()), "utf8")).toContain("07:15:00");
    await scheduleCommand(["pause", "check-github"], deps());
    calls = [];
    out = [];
    await scheduleCommand(["edit", "check-github", "--every", "daily at 08:20", "--yes"], deps());
    expect(calls.filter((c) => c.includes("enable"))).toEqual([]);
    expect(out.join("\n")).toContain("stays paused");
    expect(stored().enabled).toBe(false);
    await scheduleCommand(["resume", "check-github"], deps());
    expect(await readFile(path.join(unitDir, timer()), "utf8")).toContain("08:20:00");
  });

  test("a timer that cannot be rewritten puts the old schedule back", async () => {
    const before = stored();
    let failed = false;
    const base = deps();
    const host: ScheduleHost = {
      ...base.host,
      run: async (command, args, stdin) => {
        if (args.includes("enable") && !failed) {
          failed = true;
          return { code: 1, stdout: "", stderr: "no bus" };
        }
        return base.host!.run!(command, args, stdin);
      },
    };
    await scheduleCommand(["edit", "check-github", "--every", "daily at 07:15", "--yes"], { ...base, host });
    expect(process.exitCode).toBe(1);
    expect(out.join("\n")).toContain("the schedule is as it was before");
    expect(stored()).toEqual(before);
    expect(await readFile(path.join(unitDir, timer()), "utf8")).not.toContain("07:15:00");
  });

  test("another model drops the rates that priced the old one; --no-ceiling clears", async () => {
    await scheduleCommand(["edit", "check-github", "--model", "m2", "--no-ceiling", "--yes"], deps());
    const { dispatch } = stored().action;
    expect([dispatch.model, dispatch.rates, dispatch.ceilingUsd]).toEqual(["m2", undefined, undefined]);
  });

  test("a gate keeps its script when only its timeout changes, and can be taken away", async () => {
    const file = path.join(keyHome, "watch.sh");
    await writeFile(file, "echo one\n");
    await scheduleCommand(["edit", "check-github", "--gate-script", file, "--gate-only-new", "--yes"], deps());
    await scheduleCommand(["edit", "check-github", "--gate-timeout", "30", "--yes"], deps());
    expect(stored().action.gate).toMatchObject({ script: "echo one\n", onlyNew: true, timeoutSeconds: 30 });
    await scheduleCommand(["edit", "check-github", "--no-gate", "--yes"], deps());
    expect(stored().action.gate).toBeUndefined();
  });

  test("an effort level is checked against the model, shown on the card and stored", async () => {
    const checkEffort = (_p: string, _m: string, effort: string) => (effort === "high" ? undefined : "it accepts high");
    await scheduleCommand(["edit", "check-github", "--effort", "max", "--yes"], deps({ checkEffort }));
    expect(out.join("\n")).toContain("effort: it accepts high");
    expect(stored().action.dispatch.effort).toBeUndefined();
    await scheduleCommand(["edit", "check-github", "--effort", "high", "--yes"], deps({ checkEffort }));
    expect(stored().action.dispatch.effort).toBe("high");
    expect(out.join("\n")).toContain("+ runner: fake/m, reasoning effort high");
  });

  test("a granted program replaced on disk is pinned again, and the card says so", async () => {
    const gh = path.join(keyHome, "bin", "gh");
    const other = Bun.which("cat")!;
    const resolveProgram = (): string => gh;
    copyFileSync(other, gh);
    expect((await verifyStoredSchedule(root, stored())).ok).toBe(false);
    await scheduleCommand(["edit", "check-github", "--yes"], deps({ resolveProgram }));
    expect(out.join("\n")).toContain("changed on disk since it was confirmed; it is pinned again");
    expect(await verifyStoredSchedule(root, stored())).toEqual({ ok: true });
  });

  test("refused: no change, a rename, an unsigned store edit, a card gone stale, another kind", async () => {
    const refusal = async (...args: string[]): Promise<string> => {
      out = [];
      await scheduleCommand(["edit", "check-github", ...args, "--yes"], deps());
      return out.join("\n");
    };
    expect(await refusal()).toContain("nothing changes");
    expect(await refusal("--name", "b")).toContain("cannot be renamed");
    expect(await refusal("--topic", "x")).toContain("not one");
    const before = await readFile(scheduleStorePath(root), "utf8");
    // The answer comes after somebody else changed the schedule.
    await scheduleCommand(["edit", "check-github", "--mode", "trust"], deps({
      confirm: async () => {
        await scheduleCommand(["edit", "check-github", "--max-seconds", "30", "--yes"], deps());
        return true;
      },
    }));
    expect(out.join("\n")).toContain("changed after the card was shown");
    expect(stored().action.dispatch).toMatchObject({ permissionMode: "ask", maxSeconds: 30 });
    await writeFile(scheduleStorePath(root), before.replace("needs my attention", "is public"));
    expect(await refusal("--mode", "trust")).toContain("changed after the operator confirmed it");
  });
});

describe("--prompt-file and the prompt limit", () => {
  const withFile = (file: string): string[] => ADD.map((arg) => (arg === "--prompt" ? "--prompt-file" : arg.startsWith("Check open PRs") ? file : arg));

  test("reads the task from a file, line breaks and quotes included", async () => {
    const file = path.join(keyHome, "task.md");
    const text = `# Task\n\nDon't list "drafts".\n`;
    await writeFile(file, text.replace(/\n/g, "\r\n"));
    await scheduleCommand([...withFile(file), "--yes"], deps());
    expect(loadTriggersConfig(root).triggers[0]?.action).toMatchObject({ prompt: text.trim() });
  });

  test("20,000 characters are stored, one more is refused", async () => {
    const file = path.join(keyHome, "long.md");
    await writeFile(file, "x".repeat(20_001));
    await scheduleCommand([...withFile(file), "--yes"], deps());
    expect(out.join("\n")).toContain("at most 20000 characters, this one has 20001");
    await writeFile(file, "x".repeat(20_000));
    await scheduleCommand([...withFile(file), "--yes"], deps());
    expect(loadTriggersConfig(root).triggers).toHaveLength(1);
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

  const edit = (...args: string[]): string[] => ["edit", "check-github", ...args, "--yes"];
  const fireOf = () => loadTriggersConfig(root).triggers[0]?.fire;
  const cards = async (args: string[], over: ScheduleCommandDeps = {}): Promise<string> => {
    out = [];
    await scheduleCommand(args, deps(over));
    return out.join("\n");
  };

  test("editing only the prompt keeps the one time and the fallback", async () => {
    await scheduleCommand([...at("tomorrow at 10:00"), "--fallback-model", "m2", "--yes"], deps());
    const [fire, dispatch] = [fireOf(), dispatchOf()];
    const card = await cards(edit("--prompt", "Another task."));
    expect(card).toContain("unchanged: cadence, runner, fallback model,");
    expect([fireOf(), dispatchOf()]).toEqual([fire, dispatch]);
  });

  test("the card shows a new time, a repeating cadence and another fallback, before and after", async () => {
    await scheduleCommand([...at("tomorrow at 10:00"), "--fallback-model", "m2", "--yes"], deps());
    const moved = await cards(edit("--every", "2026-09-25 11:00", "--fallback-provider", "spare", "--fallback-model", "m3"));
    expect(moved).toMatch(/ {2}- cadence: once, at 2026-09-24 10:00 .*\n(?:.*\n)*? {2}\+ cadence: once, at 2026-09-25 11:00 /);
    expect(moved).toMatch(/ {2}- fallback model: fake\/m2.*\n {2}\+ fallback model: spare\/m3/);
    expect(fireOf()).toMatchObject({ once: "2026-09-25T11:00" });
    // The same minute every year is another cadence than that one time.
    await scheduleCommand(edit("--cron", "0 11 25 9 *"), deps());
    expect(fireOf()).toEqual({ kind: "schedule", cron: "0 11 25 9 *" });
  });

  test("a fallback can be cleared, and goes when it becomes the schedule's own model", async () => {
    await scheduleCommand([...ADD, "--fallback-model", "m2", "--yes"], deps());
    expect(await cards(edit("--model", "m2"))).toContain("  - fallback model: fake/m2");
    expect(dispatchOf()).toMatchObject({ model: "m2" });
    expect(dispatchOf()?.fallback).toBeUndefined();
    // Without a provider of its own a fallback takes the stored one.
    await scheduleCommand(edit("--fallback-model", "m3"), deps());
    expect(dispatchOf()?.fallback).toEqual({ provider: "fake", model: "m3" });
    await scheduleCommand(edit("--no-fallback"), deps());
    expect(dispatchOf()?.fallback).toBeUndefined();
  });

  test("an edit confirmed after its new time passed changes nothing", async () => {
    await scheduleCommand([...ADD, "--yes"], deps());
    const before = await readFile(scheduleStorePath(root), "utf8");
    let now = new Date(2026, 8, 23, 5, 7, 0);
    const text = await cards(["edit", "check-github", "--every", "today at 05:10"], { now: () => now, confirm: async () => ((now = new Date(2026, 8, 23, 5, 11, 0)), true) });
    expect(text).toContain("passed before the schedule was confirmed");
    expect(await readFile(scheduleStorePath(root), "utf8")).toBe(before);
  });

  test("a one-time schedule that has run needs a new time to be edited, and then gets its timer again", async () => {
    await scheduleCommand([...at("tomorrow at 10:00"), "--yes"], deps());
    const later = { now: () => new Date(2026, 8, 25, 5, 0) };
    await finishOneTimeSchedule(root, "check-github", "2026-09-24T10:00", deps().host);
    expect(await readdir(unitDir)).toEqual([]);
    expect(await cards(edit("--prompt", "Another task."), later)).toContain("has already passed; give this one-time schedule a new time");
    // systemd refuses to disable a unit that is gone, so the edit must not depend on it.
    const base = deps(later);
    const run: ScheduleHost["run"] = async (command, args, stdin) => (args.includes("disable") ? { code: 1, stdout: "", stderr: "unit does not exist" } : base.host!.run!(command, args, stdin));
    expect(await cards(edit("--every", "2026-09-26 10:00"), { ...later, host: { ...base.host, run } })).toContain("its timer is updated");
    expect((await readdir(unitDir)).length).toBe(2);
    // The old run ends only now: the new timer is not its own.
    await finishOneTimeSchedule(root, "check-github", "2026-09-24T10:00", deps().host);
    expect((await readdir(unitDir)).length).toBe(2);
  });
});
