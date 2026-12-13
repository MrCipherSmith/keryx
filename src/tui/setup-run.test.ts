// `/setup` Run in keryx shell: how `runSetupSteps` treats a step marked `diagnostic: true`.
//
// Flow 536 AC13. Repair's first three required steps (`keryx standard doctor`, `keryx status`,
// `keryx modules status`) are reads whose non-zero exit reports findings, not a failure. A failed
// diagnostic is reported (`✗ <cli> (exit c…)`) and the run goes on; the finished line names the
// diagnostics that reported findings. A diagnostic that cannot start, or whose job is killed,
// still stops or cancels the run, and a failed non-diagnostic required step still stops it.
//
// The job registry is a fake built the way `setup-modal.test.ts` builds it (`fakeJobs`,
// `planRequest`, `runWith`). The helpers are copied here, not imported, so that file stays
// unedited (flow 536 AC9). This copy adds one option: a command whose `start` fails.

import { expect, test } from "bun:test";
import { SETUP_SCENARIOS, setupScenario } from "../commands/setup-guide";
import { hasPlaceholder, runSetupSteps, selectSetupSteps, stepCommand, type SetupRunRequest } from "./setup-run";

const ROOT = "/work/demo";

/** Repair's diagnostic steps, in plan order. */
const DIAGNOSTICS = ["keryx standard doctor", "keryx status", "keryx modules status"] as const;

const DIAGNOSTICS_LINE = "diagnostics that reported findings";

interface Scripted {
  readonly status: "completed" | "failed" | "killed";
  readonly exitCode?: number;
  readonly output?: string;
}

interface FakeJobsOptions {
  /** Commands (written with `keryx`) whose `start` fails, with the error the registry returns. */
  readonly startErrors?: Readonly<Record<string, string>>;
}

/**
 * A job registry double: each command is looked up in `script`, default is a clean exit.
 * Every `start` call is recorded in `started`, including one that fails to start.
 */
function fakeJobs(script: Record<string, Scripted> = {}, options: FakeJobsOptions = {}) {
  const started: Array<{ command: string; description: string | undefined }> = [];
  const observed: string[] = [];
  const results = new Map<string, Scripted>();
  const jobs = {
    started,
    observed,
    start: async (command: string, opts?: { description?: string }) => {
      const cli = command.replace(/^KERYX/, "keryx");
      started.push({ command, description: opts?.description });
      const startError = options.startErrors?.[cli];
      if (startError !== undefined) return { ok: false as const, error: startError };
      const id = `task-${started.length}`;
      results.set(id, script[cli] ?? { status: "completed", exitCode: 0 });
      return { ok: true as const, jobId: id, pid: 1, output: "" };
    },
    waitForExit: async () => "exited" as const,
    get: (id: string) => {
      const result = results.get(id);
      return result === undefined ? undefined : ({ status: result.status, exitCode: result.exitCode } as never);
    },
    readOutput: (id: string) => ({ ok: true as const, output: results.get(id)?.output ?? "" }),
    markObserved: (id: string) => {
      observed.push(id);
    },
  };
  return jobs;
}

function planRequest(id: "init" | "refresh" | "repair", includeOptional: boolean): SetupRunRequest {
  const scenario = setupScenario(id);
  if (scenario === undefined) throw new Error(`setup scenario ${id} is missing`);
  const { run, skipped } = selectSetupSteps(scenario.steps, includeOptional);
  return { scenarioTab: scenario.tab, scenarioTitle: scenario.title, projectRoot: ROOT, steps: run, skipped };
}

async function runWith(request: SetupRunRequest, jobs: ReturnType<typeof fakeJobs>) {
  const lines: string[] = [];
  const outcome = await runSetupSteps(request, jobs as never, { prefix: "KERYX", say: (line) => lines.push(line) });
  return { outcome, lines };
}

/** Repair with its required steps only, checked to open with the three diagnostic steps. */
function repairRequest(): SetupRunRequest {
  const request = planRequest("repair", false);
  const head = request.steps.slice(0, DIAGNOSTICS.length);
  expect(head.map((step) => step.cli)).toEqual([...DIAGNOSTICS]);
  expect(head.every((step) => step.required && step.diagnostic === true)).toBe(true);
  expect(request.steps.slice(DIAGNOSTICS.length).some((step) => step.diagnostic === true)).toBe(false);
  return request;
}

/** The commands the runner starts for the first `count` steps, written with the test prefix. */
function commandsOf(request: SetupRunRequest, count = request.steps.length): string[] {
  return request.steps.slice(0, count).map((step) => step.cli.replace(/^keryx/, "KERYX"));
}

test("flow 536 AC13: a failing keryx standard doctor is reported and Repair runs every required step", async () => {
  const request = repairRequest();
  const jobs = fakeJobs({ "keryx standard doctor": { status: "failed", exitCode: 1, output: "2 error(s)\n" } });
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome.status).toBe("done");
  expect(outcome.ran).toBe(request.steps.length);
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request));
  expect(lines.some((line) => line.startsWith("✗ keryx standard doctor") && line.includes("exit 1"))).toBe(true);
  const last = lines.at(-1) ?? "";
  expect(last).toContain("finished");
  expect(last).toContain(`${DIAGNOSTICS_LINE}: keryx standard doctor`);
});

test("flow 536 AC13: two failing diagnostics are both named, in step order, and the run is done", async () => {
  const request = repairRequest();
  const jobs = fakeJobs({
    "keryx modules status": { status: "failed", exitCode: 3, output: "1 module missing\n" },
    "keryx status": { status: "failed", exitCode: 1, output: "graph stale\n" },
  });
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome.status).toBe("done");
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request));
  expect(lines.some((line) => line.startsWith("✗ keryx status") && line.includes("exit 1"))).toBe(true);
  expect(lines.some((line) => line.startsWith("✗ keryx modules status") && line.includes("exit 3"))).toBe(true);
  const last = lines.at(-1) ?? "";
  expect(last).toContain("finished");
  expect(last).toContain(`${DIAGNOSTICS_LINE}: keryx status, keryx modules status`);
});

test("flow 536 AC13: a killed diagnostic step still cancels the run at that step", async () => {
  const request = repairRequest();
  const jobs = fakeJobs({ "keryx status": { status: "killed" } });
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome).toMatchObject({ status: "cancelled", step: { cli: "keryx status" } });
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request, 2));
  expect(lines.some((line) => line.includes("cancelled") && line.includes("keryx status"))).toBe(true);
  expect(lines.some((line) => line.includes("finished"))).toBe(false);
});

test("flow 536 AC13: a diagnostic step that cannot start still stops the run at that step", async () => {
  const request = repairRequest();
  const jobs = fakeJobs({}, { startErrors: { "keryx modules status": "spawn failed" } });
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome).toMatchObject({
    status: "stopped",
    step: { cli: "keryx modules status" },
    reason: expect.stringContaining("spawn failed"),
  });
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request, 3));
  const last = lines.at(-1) ?? "";
  expect(last).toContain("stopped at");
  expect(last).toContain("keryx modules status");
  expect(lines.some((line) => line.includes("finished"))).toBe(false);
});

test("flow 536 AC13: a failed non-diagnostic required step still stops Repair after the diagnostics ran", async () => {
  const request = repairRequest();
  const update = "keryx update --skip-runtime --yes";
  expect(request.steps[DIAGNOSTICS.length]?.cli).toBe(update);
  const jobs = fakeJobs({ [update]: { status: "failed", exitCode: 2, output: "could not reach the update source\n" } });
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome).toMatchObject({ status: "stopped", step: { cli: update } });
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request, DIAGNOSTICS.length + 1));
  for (const cli of DIAGNOSTICS) expect(lines).toContain(`✓ ${cli}`);
  expect(lines.at(-1)).toContain(`stopped at required step ${update}`);
});

test("flow 536 AC13: a clean Repair run names no diagnostics in its finished line", async () => {
  const request = repairRequest();
  const jobs = fakeJobs();
  const { outcome, lines } = await runWith(request, jobs);

  expect(outcome.status).toBe("done");
  expect(jobs.started.map((job) => job.command)).toEqual(commandsOf(request));
  const last = lines.at(-1) ?? "";
  expect(last).toContain("finished");
  expect(last).not.toContain(DIAGNOSTICS_LINE);
});

test("flow 536 AC15: a diagnostic that exits 127 stops Repair; exit 1 still continues", async () => {
  const request = repairRequest();
  const stop = await runWith(request, fakeJobs({ "keryx standard doctor": { status: "failed", exitCode: 127 } }));
  expect(stop.outcome).toMatchObject({
    status: "stopped",
    step: { cli: "keryx standard doctor" },
    reason: expect.stringContaining("exit 127"),
  });
  expect(stop.lines.at(-1)).toContain("stopped at required step keryx standard doctor");
  expect(stop.lines.some((line) => line.includes("finished"))).toBe(false);

  const continueRun = await runWith(
    request,
    fakeJobs({ "keryx standard doctor": { status: "failed", exitCode: 1, output: "2 error(s)\n" } }),
  );
  expect(continueRun.outcome.status).toBe("done");
  expect(continueRun.outcome.ran).toBe(request.steps.length);
  expect(continueRun.lines.at(-1)).toContain(`${DIAGNOSTICS_LINE}: keryx standard doctor`);
});

test("SEC-002: stepCommand quotes shell syntax after keryx; runnable scenario commands stay plain", () => {
  expect(stepCommand("keryx status $(id)", "KERYX")).toBe("KERYX status '$(id)'");
  expect(stepCommand("keryx integrate <editor>", "KERYX")).toBe("KERYX integrate '<editor>'");
  for (const scenario of SETUP_SCENARIOS) {
    for (const step of scenario.steps) {
      if (hasPlaceholder(step.cli)) continue;
      expect(stepCommand(step.cli, "KERYX")).toBe(`KERYX${step.cli.replace(/^keryx/, "")}`);
    }
  }
});
