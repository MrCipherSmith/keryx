// `keryx schedule desktop`: what Keryx Desktop's Schedules screen asks and is answered. Timers go to a temporary
// directory through a fake systemctl, runs are never started, and no model is called.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scheduleStorePath } from "../trigger/config";
import { appendTriggerRunRecord } from "../trigger/record";
import type { ScheduleRequest } from "../trigger/schedules";
import { resolveTriggerForRun } from "../trigger/run";
import { withFileLock } from "../lib/fs";
import { dispatchLockPath } from "./trigger-dispatch";
import { scheduleDesktopCommand, type ScheduleDesktopDeps } from "./schedule-desktop";
import type { ScheduleDesktopAnswers } from "./schedule-desktop-contract";

let base = "";
let root = "";
let unitDir = "";
let spawned: string[][] = [];
const saved = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"], exitCode: process.exitCode };

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-schedule-desktop-"));
  // Confirming creates the machine's signing key under the home directory: never the developer's own.
  process.env["HOME"] = path.join(base, "home");
  process.env["XDG_DATA_HOME"] = path.join(base, "home", "data");
  root = path.join(base, "project");
  unitDir = path.join(base, "units");
  for (const dir of ["home", "project", "units", "bin", "config"]) mkdirSync(path.join(base, dir), { recursive: true });
  spawned = [];
});
afterEach(async () => {
  for (const name of ["HOME", "XDG_DATA_HOME"] as const) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  process.exitCode = saved.exitCode ?? 0;
  await rm(base, { recursive: true, force: true });
});

function program(name: string): string {
  const file = path.join(base, "bin", name);
  if (!existsSync(file)) {
    copyFileSync(Bun.which("true") ?? "/usr/bin/true", file);
    chmodSync(file, 0o755);
  }
  return file;
}

function deps(extra: Partial<ScheduleDesktopDeps> = {}): ScheduleDesktopDeps {
  return {
    env: { KERYX_DESKTOP_SCHEDULES: "1" },
    host: {
      backend: "systemd",
      unitDir,
      user: "someone",
      invocation: { execPath: "/opt/bin/bun", scriptPath: "/bin/true" },
      run: async (command) => ({ code: 0, stdout: command === "loginctl" ? "Linger=yes\n" : "", stderr: "" }),
    },
    now: () => new Date(2026, 11, 30, 9, 5, 0),
    resolveProgram: program,
    accountOf: async () => "octocat",
    checkCredential: async () => ({ ok: true }),
    configDir: path.join(base, "config"),
    spawn: (_command, args) => {
      spawned.push([...args]);
      return { on: () => undefined, unref: () => undefined };
    },
    ...extra,
  };
}

const PROMPT = `Look at "open" pull requests.\n\n- don't guess\n- say what needs me\t(first)`;
const REQUEST: ScheduleRequest = {
  name: "pr-digest",
  cadence: "0 9 * * *",
  prompt: PROMPT,
  provider: "fake",
  model: "m",
  tools: ["gh.pr.list"],
  repos: ["octocat/orchard"],
  maxSeconds: 600,
};

type Answer<A extends keyof ScheduleDesktopAnswers> = { ok: true } & ScheduleDesktopAnswers[A];
async function ask(request: unknown, extra: Partial<ScheduleDesktopDeps> = {}): Promise<{ ok: boolean; problems?: string[] } & Record<string, unknown>> {
  const out: string[] = [];
  const input = (async function* () {
    yield typeof request === "string" ? request : JSON.stringify(request);
  })();
  await scheduleDesktopCommand({ ...deps(extra), input, print: (text) => void out.push(text) });
  expect(out.length).toBe(1);
  return JSON.parse(out[0]!);
}
async function good<A extends keyof ScheduleDesktopAnswers>(request: { action: A } & Record<string, unknown>, extra: Partial<ScheduleDesktopDeps> = {}): Promise<Answer<A>> {
  const answer = await ask(request, extra);
  if (!answer.ok) throw new Error(answer.problems?.join("; "));
  return answer as unknown as Answer<A>;
}
async function save(request: ScheduleRequest = REQUEST, extra: Record<string, unknown> = {}): Promise<Answer<"confirm">> {
  const { digest } = await good({ action: "draft", project: root, request });
  return good({ action: "confirm", project: root, request, digest, ...extra });
}
const list = async () => (await good({ action: "list", projects: [root] })).projects[0]!;

describe("draft and confirm", () => {
  test("a draft shows the card and writes nothing; confirming the same card stores the prompt as it was typed", async () => {
    const draft = await good({ action: "draft", project: root, request: REQUEST });
    expect(draft.card.join("\n")).toContain("pr-digest");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
    expect(await readdir(unitDir)).toEqual([]);

    const stored = await good({ action: "confirm", project: root, request: REQUEST, digest: draft.digest });
    expect(stored).toMatchObject({ name: "pr-digest", paused: false, started: false });
    expect(spawned).toEqual([]);
    const { schedules } = await list();
    expect(schedules[0]).toMatchObject({ name: "pr-digest", kind: "task", enabled: true, installed: true, running: false, cron: "0 9 * * *" });
    expect(schedules[0]?.request).toMatchObject({ prompt: PROMPT, provider: "fake", model: "m", tools: ["gh.pr.list"], repos: ["octocat/orchard"], maxSeconds: 600 });
  });

  test("the request a stored schedule is read back as drafts the same schedule", async () => {
    const request: ScheduleRequest = {
      ...REQUEST,
      ceilingUsd: 0.5,
      permissionMode: "trust",
      gate: { script: { text: "echo one\n", interpreter: "bash" }, onlyNew: true, timeoutSeconds: 30 },
    };
    await save(request);
    const back = (await list()).schedules[0]!.request;
    expect(back).toMatchObject(request as unknown as Record<string, unknown>);
    const other = path.join(base, "other");
    mkdirSync(other);
    const [first, second] = await Promise.all([
      good({ action: "draft", project: other, request }),
      good({ action: "draft", project: other, request: back }),
    ]);
    expect(second.digest).toBe(first.digest);
  });

  test("a digest from another card is refused and nothing is stored", async () => {
    const { digest } = await good({ action: "draft", project: root, request: REQUEST });
    const answer = await ask({ action: "confirm", project: root, request: { ...REQUEST, prompt: "something else" }, digest });
    expect(answer.ok).toBe(false);
    expect(answer.problems?.join()).toContain("Nothing was saved");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
  });

  test("every problem comes back at once, and an unknown field is refused, never dropped", async () => {
    const answer = await ask({ action: "draft", project: root, request: { name: "x", cadence: "", prompt: " ", provider: "fake", model: "m", spendLimit: 3 } });
    expect(answer.problems).toEqual(["cadence: required", "prompt: required", "spendLimit: not known to this version of keryx"]);
  });
});

describe("an edit", () => {
  const change = async (request: Partial<ScheduleRequest>, extra: Record<string, unknown> = {}) => {
    const input = { project: root, replaces: "pr-digest", request: { ...(await list()).schedules[0]!.request, ...request } };
    const draft = await good({ action: "draft", ...input });
    return { draft, input, confirm: () => ask({ action: "confirm", ...input, digest: draft.digest, ...extra }) };
  };

  test("the card shows only what changes, and nothing is stored before the yes", async () => {
    await save();
    const { draft, confirm } = await change({ prompt: "Look again." });
    expect(draft.card.join("\n")).toContain("+ prompt: Look again.");
    expect(draft.card.find((entry) => entry.startsWith("unchanged:"))).toContain("cadence");
    expect((await list()).schedules[0]?.request.prompt).toBe(PROMPT);
    expect(await confirm()).toMatchObject({ ok: true, name: "pr-digest", paused: false, started: false });
    expect((await list()).schedules).toMatchObject([{ enabled: true, request: { prompt: "Look again.", tools: ["gh.pr.list"] } }]);
  });

  test("a paused task stays paused; a test run turns a running timer off", async () => {
    await save(REQUEST, { trial: true });
    expect(await (await change({ maxSeconds: 60 })).confirm()).toMatchObject({ ok: true, paused: true, started: false });
    await good({ action: "resume", project: root, name: "pr-digest" });
    expect((await list()).schedules[0]?.enabled).toBe(true);
    expect(await (await change({ maxSeconds: 90 }, { trial: true })).confirm()).toMatchObject({ ok: true, paused: true, started: true });
    expect((await list()).schedules).toMatchObject([{ enabled: false, request: { maxSeconds: 90 } }]);
  });

  test("a card is refused after the task was changed somewhere else", async () => {
    await save();
    const late = await change({ prompt: "Mine." });
    await (await change({ prompt: "Theirs." })).confirm();
    const answer = await late.confirm();
    expect(answer.problems?.join()).toContain("Nothing was saved");
    expect((await list()).schedules[0]?.request.prompt).toBe("Theirs.");
  });

  test("an effort the model does not take is refused", async () => {
    await save();
    const input = { project: root, replaces: "pr-digest", request: { ...REQUEST, effort: "high" } };
    expect((await ask({ action: "draft", ...input })).ok).toBe(false);
    const { digest } = await good({ action: "draft", ...input }, { checkEffort: () => undefined });
    await good({ action: "confirm", ...input, digest }, { checkEffort: () => undefined });
    expect((await list()).schedules[0]?.request.effort).toBe("high");
    expect((await ask({ action: "draft", ...input, request: { ...REQUEST, effort: "extreme" } })).problems).toEqual(["effort: invalid value"]);
  });
});

describe("one run and a second model", () => {
  const ONCE = { ...REQUEST, cadence: "2027-01-05T10:00", fallback: { provider: "fake", model: "spare" } };

  test("both come back as they were asked for, and an edit of something else keeps them", async () => {
    await save(ONCE);
    const [task] = (await list()).schedules;
    expect(task).toMatchObject({ once: "waiting", nextRun: new Date(2027, 0, 5, 10).toISOString(), request: { cadence: ONCE.cadence, fallback: ONCE.fallback } });
    const input = { project: root, replaces: "pr-digest", request: { ...task!.request, prompt: "Look again." } };
    const { digest } = await good({ action: "draft", ...input });
    await good({ action: "confirm", ...input, digest });
    expect((await list()).schedules[0]?.request).toMatchObject({ prompt: "Look again.", cadence: ONCE.cadence, fallback: ONCE.fallback });
  });

  test("after its time it is no longer waiting, and takes a new time", async () => {
    await save(ONCE);
    const later = { now: () => new Date(2027, 0, 20, 9, 0) };
    expect((await good({ action: "list", projects: [root] }, later)).projects[0]!.schedules[0]?.once).toBe("missed");
    expect((await ask({ action: "draft", project: root, replaces: "pr-digest", request: ONCE }, later)).problems?.join()).toContain("passed");
    const input = { project: root, replaces: "pr-digest", request: { ...ONCE, cadence: "2027-01-21T10:00" } };
    const { digest } = await good({ action: "draft", ...input }, later);
    await good({ action: "confirm", ...input, digest }, later);
    expect((await good({ action: "list", projects: [root] }, later)).projects[0]!.schedules[0]?.once).toBe("waiting");
  });
});

test("a schedule that works on code: its permissions come back, and an edit of something else keeps them", async () => {
  const work = { sources: ["prs", "issues"], issueLabel: "bug", maxItems: 2, allow: ["push-fixes"] } as const;
  await save({ ...REQUEST, prompt: "", permissionMode: "trust", work });
  const [task] = (await list()).schedules;
  expect(task?.request).toMatchObject({ prompt: "", repos: ["octocat/orchard"], work });
  const input = { project: root, replaces: "pr-digest", request: { ...task!.request, cadence: "0 10 * * *" } };
  const { card, digest } = await good({ action: "draft", ...input });
  expect(card.join("\n")).toMatch(/unchanged:.*what it sends without asking/);
  await good({ action: "confirm", ...input, digest });
  expect((await list()).schedules[0]?.request).toMatchObject({ cadence: "0 10 * * *", work });
  expect((await ask({ action: "draft", ...input, request: { ...input.request, work: { sources: "prs" } } })).problems?.join()).toContain("work: invalid value");
});

describe("a test run", () => {
  test("stores the schedule with its timer off and starts one run", async () => {
    const stored = await save(REQUEST, { trial: true });
    expect(stored).toMatchObject({ paused: true, started: true });
    expect((await list()).schedules[0]).toMatchObject({ enabled: false });
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.slice(-5)).toEqual(["trigger", "run", "--schedule", "--even-if-paused", "pr-digest"]);
  });

  test("a run that cannot start is reported on the stored schedule, not as a failed save", async () => {
    const { digest } = await good({ action: "draft", project: root, request: REQUEST });
    const stored = await good(
      { action: "confirm", project: root, request: REQUEST, digest, trial: true },
      { spawn: () => { throw new Error("no such program"); } },
    );
    expect(stored).toMatchObject({ paused: true, started: false });
    expect(stored.note).toContain("no such program");
    expect((await list()).schedules.length).toBe(1);
  });

  test("only --even-if-paused with --schedule runs a paused schedule", async () => {
    await save(REQUEST, { trial: true });
    const kinds = await Promise.all(
      [{ scheduleOnly: true }, { evenIfPaused: true }, { scheduleOnly: true, evenIfPaused: true }].map(async (o) => (await resolveTriggerForRun(root, "pr-digest", o)).kind),
    );
    expect(kinds[0]).toBe(kinds[1]!);
    expect(kinds[2]).not.toBe(kinds[0]!);
  });
});

describe("the list", () => {
  test("shows each run's summary, cost and report, newest first, without the reservations", async () => {
    await save();
    const resolved = await resolveTriggerForRun(root, "pr-digest", { scheduleOnly: true });
    if (!("entry" in resolved)) throw new Error("the schedule is not stored");
    const { entry } = resolved;
    const add = async (at: string, extra: Record<string, unknown>) =>
      appendTriggerRunRecord(root, { at, trigger: "pr-digest", firedBy: { kind: "schedule", cron: "0 9 * * *" }, action: entry.action, outcome: "ok", detail: "done", cost: { recorded: false, reason: "none" }, ...extra } as never);
    await add("2026-12-29T09:00:00.000Z", { outcome: "skipped-no-work", detail: "nothing new" });
    await add("2026-12-30T09:00:00.000Z", {
      cost: { recorded: true, usd: 0.04, source: "usage" },
      agentTask: { runId: "r1", reportPath: ".metaproject/data/trigger/reports/pr-digest/r1.md", runReport: { status: "done", summary: "3 pull requests\nneed you" } },
    });
    const { runs } = (await list()).schedules[0]!;
    expect(runs.map((r) => r.outcome)).toEqual(["ok", "skipped-no-work"]);
    expect(runs[0]).toMatchObject({ usd: 0.04, reportPath: ".metaproject/data/trigger/reports/pr-digest/r1.md" });
    expect(runs[0]?.summary).toBe("3 pull requests need you");
    const detail = await good({ action: "run-detail", project: root, name: "pr-digest", runId: runs[1]!.id });
    expect(detail.run.summary).toBe("nothing new");
  });

  test("a run without a structured summary is summed up by the first line of its report", async () => {
    await save();
    const reportPath = ".metaproject/data/trigger/reports/pr-digest/r1.md";
    mkdirSync(path.dirname(path.join(root, reportPath)), { recursive: true });
    writeFileSync(path.join(root, reportPath), "# pr-digest\n\n- outcome: ok\n\n## Report\n\n**Two pull requests** wait for you.\n\nMore.\n");
    const failedPath = reportPath.replace("r1.md", "r2.md");
    const record = { trigger: "pr-digest", firedBy: { kind: "schedule", cron: "0 9 * * *" }, action: { kind: "agent-task" }, cost: { recorded: false, reason: "none" } };
    await appendTriggerRunRecord(root, { ...record, at: "2026-12-30T08:00:00.000Z", outcome: "ok", detail: `report written → ${reportPath} [sandbox: off]`, agentTask: { runId: "r1", reportPath, gate: { result: "failed", failure: "exit", items: 0, reason: "exit 128: not a git repository", durationMs: 1, fallbackAt: "2026-12-30T08:00:00.000Z" } } } as never);
    await appendTriggerRunRecord(root, { ...record, at: "2026-12-30T09:00:00.000Z", outcome: "failed", detail: `run failed: no key → ${failedPath} [sandbox: off]`, agentTask: { runId: "r2", reportPath: failedPath, fallback: { provider: "spare", model: "s", reason: "the model did not answer" } } } as never);
    expect((await list()).schedules[0]?.runs.map((run) => run.fallback)).toEqual([{ model: "spare/s", reason: "the model did not answer" }, undefined]);
    expect((await list()).schedules[0]?.runs.map((run) => run.summary)).toEqual(["run failed: no key", "Two pull requests wait for you."]);
    // The run was good, its check was not: that is said, or the model starts on every fallback unnoticed.
    expect((await list()).schedules[0]?.runs.map((run) => run.checkFailed)).toEqual([undefined, "exit 128: not a git repository"]);
  });

  test("a folder that is gone does not hide the other projects", async () => {
    await save();
    const { projects } = await good({ action: "list", projects: [path.join(base, "gone"), root] });
    expect(projects[0]?.error).toContain("not a folder");
    expect(projects[1]?.schedules.length).toBe(1);
  });

  test("a run in progress is marked", async () => {
    await save();
    await withFileLock(dispatchLockPath(root, "schedule-pr-digest"), async () => {
      expect((await list()).schedules[0]?.running).toBe(true);
    });
  });
});

test("pause, resume, run and remove act on the stored schedule", async () => {
  await save();
  await good({ action: "pause", project: root, name: "pr-digest" });
  expect((await list()).schedules[0]?.enabled).toBe(false);
  await good({ action: "run", project: root, name: "pr-digest" });
  expect(spawned.length).toBe(1);
  await good({ action: "resume", project: root, name: "pr-digest" });
  expect((await list()).schedules[0]?.enabled).toBe(true);
  await good({ action: "remove", project: root, name: "pr-digest" });
  expect((await list()).schedules).toEqual([]);
  expect((await ask({ action: "pause", project: root, name: "pr-digest" })).ok).toBe(false);
});

test("models carry their provider's name, effort levels and price", async () => {
  const { models, current } = await good(
    { action: "models" },
    { modelChoices: async () => [{ providerId: "deepseek", modelId: "deepseek-chat", description: "DeepSeek" }, { providerId: "local", modelId: "x", free: true }] as never },
  );
  expect(current).toBeNull();
  expect(models.map((m) => [m.provider, m.providerLabel, m.free])).toEqual([["deepseek", "DeepSeek", false], ["local", "local", true]]);
  expect(models[1]).toMatchObject({ efforts: [] });
});

describe("who may call it", () => {
  test("an agent's shell and a plain terminal are refused before the request is read", async () => {
    const errors: string[] = [];
    const real = console.error;
    console.error = (text: string) => void errors.push(text);
    try {
      for (const env of [{}, { KERYX_DESKTOP_SCHEDULES: "1", KERYX_TOOL_CALL: "1" }]) {
        process.exitCode = 0;
        const out: string[] = [];
        await scheduleDesktopCommand({ ...deps({ env }), print: (text) => void out.push(text) });
        expect(out).toEqual([]);
        expect(process.exitCode as number).toBe(1);
      }
    } finally {
      console.error = real;
    }
    expect(errors[0]).toContain("for Keryx Desktop");
    expect(errors[1]).toContain("KERYX_TOOL_CALL");
  });

  test("a request that is not one is answered with the reason", async () => {
    expect((await ask("{")).problems).toEqual(["the request is not valid JSON"]);
    expect((await ask({ action: "erase" })).problems?.[0]).toContain("not known");
    expect((await ask({ action: "pause", project: "relative", name: "x" })).problems).toEqual(["project: must be an absolute path"]);
    expect((await ask("x".repeat(300_000))).problems).toEqual(["the request is too large"]);
  });
});
