import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentDeps, AgentIO, CheckCommandResult, RunAgentTurnResult } from "./agent";
import { runCheckCommand } from "./agent";
import { autoProvisionFlow, runGoalCommand } from "./goal-command";
import { MODEL_RETRY_WAITS_MS, parseFlowRunArgs, runGoalOverFlow, TASK_TRIES, type FlowRunParams } from "./goal-flow-run";
import { runAcpGoal } from "../acp/shell-goal";
import { createFlowService } from "../flow/service";
import { readFlow, resolveFlowDir } from "../flow/store";
import type { FlowService } from "../flow/types";
import type { NormalizedMessage } from "../harness/provider/types";
import { createJobRegistry } from "../harness/tool/builtin/background-job-registry";
import { shellExecTool } from "../harness/tool/builtin/shell-exec-tool";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const service: FlowService = createFlowService({ tracker: null, healthGate: async () => ({ status: "skipped", reasons: [] }), now: () => new Date() });

/** A started flow whose own tasks are `titles`; the generated ones are skipped. */
async function plan(titles: string[], check: string | undefined = "make check"): Promise<{ cwd: string; id: string; tasks: string[] }> {
  const cwd = await mkdtemp(path.join(tmpdir(), "goal-flow-"));
  dirs.push(cwd);
  const id = await autoProvisionFlow(cwd, "Add export to CSV");
  for (const task of (await service.get({ cwd, id })).tasks) {
    await service.taskDone({ cwd, id, taskId: task.id, disposition: "skipped", reason: "not part of this plan" });
  }
  const tasks: string[] = [];
  for (const title of titles) {
    const flow = await service.taskAdd({ cwd, id, title, check });
    tasks.push(flow.tasks.at(-1)!.id);
  }
  return { cwd, id, tasks };
}

interface Seen { readonly text: string; readonly context: number }

/** Each entry is one turn: what the model "did", and how the turn ended. */
function harness(at: { cwd: string; id: string }, options: {
  checks?: CheckCommandResult["status"][];
  turns?: (Partial<RunAgentTurnResult> & { idle?: boolean })[];
  onTurn?: (turn: number, deps: AgentDeps) => void | Promise<void>;
  signal?: AbortSignal;
  check?: string;
} = {}) {
  const said: string[] = [];
  const seen: Seen[] = [];
  const checked: string[] = [];
  const waits: number[] = [];
  const history: NormalizedMessage[] = [{ role: "user", content: "an old conversation" }];
  const io = { write: () => {}, onSystem: (text: string) => said.push(text) } as unknown as AgentIO;
  const deps = { tools: [], idSeq: () => "1" } as unknown as AgentDeps;
  const params: FlowRunParams = {
    args: { flowId: at.id, ...(options.check === undefined ? {} : { check: options.check }) },
    cwd: at.cwd, io, deps, history, service, slateSession: undefined,
    ...(options.signal === undefined ? {} : { turnOptions: { signal: options.signal } }),
    runTurn: async (_io, turnDeps, context, text) => {
      const turn = options.turns?.[seen.length] ?? {};
      seen.push({ text, context: context.length });
      await options.onTurn?.(seen.length, turnDeps);
      context.push({ role: "user", content: text });
      if (turn.idle !== true) {
        context.push({ role: "assistant", content: "", toolCalls: [{ id: "c", name: "edit_file", arguments: `{"path":"src/file${seen.length}.ts"}` }] });
        context.push({ role: "tool", content: "ok", toolCallId: "c" });
      }
      context.push({ role: "assistant", content: `Turn ${seen.length} finished.` });
      const { idle: _idle, ...result } = turn;
      return result;
    },
    runCheck: async (_io, _deps, command) => {
      checked.push(command);
      const status = options.checks?.[checked.length - 1] ?? "passed";
      return { status, output: status === "passed" ? "ok" : `expected 2, got ${checked.length}` };
    },
    sleep: async (ms) => { waits.push(ms); },
  };
  return { params, said, seen, checked, waits, history };
}

const stored = async (at: { cwd: string; id: string }) => readFlow(at.cwd, await resolveFlowDir(at.cwd, at.id));

test.each([
  ["add a button", undefined],
  ["explain what --flow 12 does", undefined],
  ["--flow 12", { flowId: "12" }],
  ["--flow 12 --check bun test src", { flowId: "12", check: "bun test src" }],
  ['--flow 12 --check "bun test && bun run lint"', { flowId: "12", check: "bun test && bun run lint" }],
])("parses %s", (raw, expected) => {
  expect(parseFlowRunArgs(raw)).toEqual(expected as never);
});

test.each(["--flow", "--flow --check x", "--flow 12 fix it", "--flow 12 --check", '--flow 12 --check ""'])("refuses %s", (raw) => {
  expect(parseFlowRunArgs(raw)).toHaveProperty("error");
});

test("every task starts with an empty context that names the plan and what earlier tasks did", async () => {
  const at = await plan(["write the exporter", "add the button"]);
  const run = harness(at);
  expect(await runGoalOverFlow(run.params)).toBe("done");

  expect(run.seen.map((turn) => turn.context)).toEqual([0, 0]);
  const second = run.seen[1]!.text;
  expect(second).toContain("Goal: Add export to CSV");
  expect(second).toContain(`[x] ${at.tasks[0]}: write the exporter`);
  expect(second).toContain("write the exporter: Edited src/file1.ts. Turn 1 finished.");
  expect(second).toContain(`Your task now is ${at.tasks[1]}: add the button`);
  expect(second).toContain("make check");

  const flow = await stored(at);
  const closed = flow.tasks.filter((task) => at.tasks.includes(task.id));
  expect(closed.map((task) => [task.status, task.disposition])).toEqual([["done", "completed"], ["done", "completed"]]);
  expect(closed[0]!.evidenceRefs).toEqual(["check passed: make check"]);
  // The criteria stay the operator's to confirm.
  expect(flow.acConfirmed).toEqual({});
});

test("a failed check goes back to the model, and the last try starts clean", async () => {
  const at = await plan(["write the exporter"]);
  const run = harness(at, { checks: ["failed", "failed", "passed"] });
  expect(await runGoalOverFlow(run.params)).toBe("done");
  expect(run.seen[1]!.context).toBeGreaterThan(0);
  expect(run.seen[1]!.text).toContain("expected 2, got 1");
  expect(run.seen[2]!.context).toBe(0);
  expect(run.seen[2]!.text).toContain("The last try failed:\nexpected 2, got 2");
});

test("a task that keeps failing stops the plan, and the same command goes on from it", async () => {
  const at = await plan(["write the exporter", "add the button"]);
  const first = harness(at, { checks: ["passed", ...Array<"failed">(TASK_TRIES).fill("failed")] });
  expect(await runGoalOverFlow(first.params)).toBe("stopped");
  expect(first.said.at(-1)).toContain(`/goal --flow ${at.id}`);
  const stuck = (await stored(at)).tasks.find((task) => task.id === at.tasks[1])!;
  expect(stuck.status).not.toBe("done");

  const second = harness(at);
  expect(await runGoalOverFlow(second.params)).toBe("done");
  expect(second.seen).toHaveLength(1);
  expect(second.seen[0]!.text).toContain(`Your task now is ${at.tasks[1]}`);
  expect(second.seen[0]!.text).toContain("expected 2, got 4");
});

test("a run that was cut off is continued: the open task is done again over what is already in the files", async () => {
  const at = await plan(["write the exporter"]);
  await service.taskAttempt({ cwd: at.cwd, id: at.id, taskId: at.tasks[0]!, outcome: "started" });
  // The work was finished before the cut, so the model has nothing left to do.
  const run = harness(at, { turns: [{ idle: true }] });
  expect(await runGoalOverFlow(run.params)).toBe("done");
  expect(run.seen[0]!.text).toContain("Earlier work on this task may already be in the files");
});

test("a turn without any tool call is not taken for work, even when the check would pass", async () => {
  const at = await plan(["write the exporter"]);
  const run = harness(at, { turns: [{ idle: true }, {}] });
  expect(await runGoalOverFlow(run.params)).toBe("done");
  expect(run.seen).toHaveLength(2);
  expect(run.seen[1]!.text).toContain("without using any tool");
  expect(run.checked).toHaveLength(1);
});

test("a task without a check is refused before any work; --check covers it", async () => {
  const at = await plan(["write the exporter"]);
  await service.taskCheck({ cwd: at.cwd, id: at.id, taskId: at.tasks[0]!, command: null });
  const refused = harness(at);
  expect(await runGoalOverFlow(refused.params)).toBe("refused");
  expect(refused.seen).toHaveLength(0);
  expect(refused.said.join("")).toContain("keryx flow task check");

  const run = harness(at, { check: "bun test" });
  expect(await runGoalOverFlow(run.params)).toBe("done");
  expect(run.checked).toEqual(["bun test"]);
});

test("a check rewritten during the run does not count, and the model is refused the plan's own commands", async () => {
  const at = await plan(["write the exporter"]);
  const refusals: (string | undefined)[] = [];
  const run = harness(at, {
    onTurn: async (_turn, deps) => {
      for (const [tool, input] of [
        ["shell_exec", { command: `keryx flow task done ${at.id} ${at.tasks[0]}` }],
        ["shell_exec", { command: `bun src/cli.ts flow task check ${at.id} ${at.tasks[0]} --command true` }],
        ["edit_file", { path: `.metaproject/flows/${at.id}/flow.json` }],
        ["shell_exec", { command: "bun test" }],
        ["edit_file", { path: "src/a.ts" }],
      ] as const) refusals.push(deps.hardDeny?.(tool, input));
      await service.taskCheck({ cwd: at.cwd, id: at.id, taskId: at.tasks[0]!, command: "true" });
    },
  });
  expect(await runGoalOverFlow(run.params)).toBe("done");
  expect(run.checked).toEqual(["make check"]);
  expect(refusals.map((refusal) => refusal !== undefined)).toEqual([true, true, true, false, false]);
});

test("a check that may not run stops the plan at once", async () => {
  const at = await plan(["write the exporter"]);
  const run = harness(at, { checks: ["refused"] });
  expect(await runGoalOverFlow(run.params)).toBe("stopped");
  expect(run.seen).toHaveLength(1);
  expect((await stored(at)).tasks.at(-1)!.status).not.toBe("done");
});

test("a server that is away for a while does not end the run; one that stays away does", async () => {
  const at = await plan(["write the exporter"]);
  const down = { providerError: { message: "connection refused" } };
  const back = harness(at, { turns: [down, down, {}] });
  expect(await runGoalOverFlow(back.params)).toBe("done");
  expect(back.waits).toEqual(MODEL_RETRY_WAITS_MS.slice(0, 2));

  const other = await plan(["write the exporter"]);
  const gone = harness(other, { turns: Array(10).fill(down) });
  expect(await runGoalOverFlow(gone.params)).toBe("stopped");
  expect(gone.waits).toEqual([...MODEL_RETRY_WAITS_MS]);
  expect(gone.checked).toHaveLength(0);
});

test("no wait for what a wait cannot mend: a refused key ends the run, a full window is left to the check", async () => {
  const at = await plan(["write the exporter"]);
  const key = harness(at, { turns: [{ providerError: { message: "bad key", kind: "authentication" } }] });
  expect(await runGoalOverFlow(key.params)).toBe("stopped");
  expect(key.waits).toEqual([]);

  const full = harness(at, { turns: [{ providerError: { message: "too long", kind: "context_overflow" } }] });
  expect(await runGoalOverFlow(full.params)).toBe("done");
  expect(full.waits).toEqual([]);
});

test("the operator's stop ends the run and leaves the task open", async () => {
  const at = await plan(["write the exporter", "add the button"]);
  const abort = new AbortController();
  const run = harness(at, { signal: abort.signal, onTurn: () => abort.abort() });
  expect(await runGoalOverFlow(run.params)).toBe("stopped");
  expect(run.seen).toHaveLength(1);
  expect(run.checked).toHaveLength(0);
  expect((await service.next({ cwd: at.cwd, id: at.id }))).toMatchObject({ kind: "ready", task: { id: at.tasks[0] } });
});

test("an unknown flow is said, not thrown, through /goal itself", async () => {
  const at = await plan([]);
  const run = harness(at);
  await runGoalCommand({ raw: "--flow nope", cwd: at.cwd, io: run.params.io, deps: run.params.deps, history: run.history, slateSession: undefined, mintAttemptId: () => "a" });
  expect(run.said.join("")).toContain("stopped:");
  expect(run.history).toHaveLength(1);
});

test("an ACP client, which drives every turn itself, is told where the command works", async () => {
  expect(await runAcpGoal({} as never, "--flow 12")).toMatchObject({ refused: true, text: expect.stringContaining("keryx shell") });
});

test("the check is stored on the task, one line only", async () => {
  const at = await plan(["write the exporter"]);
  const input = { cwd: at.cwd, id: at.id, taskId: at.tasks[0]! };
  await expect(service.taskCheck({ ...input, command: "bun test\nrm x" })).rejects.toThrow("one line");
  await service.taskCheck({ ...input, command: " bun test a.test.ts " });
  const file = path.join(at.cwd, ".metaproject/flows", await resolveFlowDir(at.cwd, at.id), "flow.json");
  expect(JSON.parse(await readFile(file, "utf8")).tasks.at(-1).check).toBe("bun test a.test.ts");
});

// --- the check itself, through the real shell tool -------------------------------------------------------------------

async function shell(mode: "ask" | "auto", yieldMs?: number) {
  const cwd = await mkdtemp(path.join(tmpdir(), "goal-check-"));
  dirs.push(cwd);
  const jobRegistry = createJobRegistry({ cwd });
  const asked: string[] = [];
  const io = { write: () => {}, permissionMode: () => mode, requestApproval: async (_tool: string, input: string) => { asked.push(input); return false; } } as unknown as AgentIO;
  const deps = { tools: [shellExecTool(cwd, undefined, jobRegistry, yieldMs === undefined ? undefined : { yieldMs })], idSeq: () => "1", jobRegistry } as unknown as AgentDeps;
  return { io, deps, asked, jobRegistry };
}

test("the exit code decides", async () => {
  const { io, deps } = await shell("auto");
  expect(await runCheckCommand(io, deps, "echo fine")).toMatchObject({ status: "passed", output: "fine" });
  expect(await runCheckCommand(io, deps, "echo broken; exit 3")).toMatchObject({ status: "failed", output: "broken" });
});

test("a slow check is waited for, and reported once", async () => {
  const { io, deps, jobRegistry } = await shell("auto", 50);
  const slow = await runCheckCommand(io, deps, "echo start; sleep 1; echo end; exit 2");
  expect(slow.status).toBe("failed");
  expect(slow.output).toContain("start");
  expect(slow.output).toContain("end");
  expect(jobRegistry.drainUndelivered()).toEqual([]);
});

test("a check that hangs is stopped and counts as failed", async () => {
  const { io, deps, jobRegistry } = await shell("auto", 50);
  const hung = await runCheckCommand(io, deps, "echo waiting; sleep 30", { timeoutMs: 300 });
  expect(hung.status).toBe("failed");
  expect(hung.output).toContain("stopped: no result");
  expect(jobRegistry.list().filter((job) => job.status === "running")).toEqual([]);
});

test("the command of a plan goes through the approval of the shell", async () => {
  const { io, deps, asked } = await shell("ask");
  expect((await runCheckCommand(io, deps, "echo hi > made.txt")).status).toBe("refused");
  expect(asked).toHaveLength(1);
});

test("a check whose end nobody can wait for stops the run and is not a failed try", async () => {
  const { io, deps } = await shell("auto", 50);
  const lone = { ...deps, jobRegistry: undefined } as unknown as AgentDeps;
  expect((await runCheckCommand(io, lone, "sleep 1")).status).toBe("refused");
});

test("keryx shell --no-tui waits for a slow check", async () => {
  const at = await plan(["Make a.txt"], "sleep 1 && test -f a.txt");
  const home = await mkdtemp(path.join(tmpdir(), "goal-home-"));
  dirs.push(home);
  let requests = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
    if (!request.url.endsWith("/chat/completions")) return Response.json({ data: [{ id: "m" }] });
    requests += 1;
    const delta = requests === 1
      ? { role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "shell_exec", arguments: JSON.stringify({ command: "touch a.txt" }) } }] }
      : { role: "assistant", content: "Made it." };
    const chunk = (body: object, finish: string | null) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: body, finish_reason: finish }] })}\n\n`;
    return new Response(`${chunk(delta, null)}${chunk({}, requests === 1 ? "tool_calls" : "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  } });
  try {
    const data = path.join(home, ".local/share/keryx");
    await mkdir(data, { recursive: true });
    await writeFile(path.join(data, "llm-providers.json"), JSON.stringify({ schemaVersion: 1, providers: { local: { name: "local", label: "Local", baseUrl: `http://127.0.0.1:${server.port}`, requiresApiKey: false, models: ["m"] } } }));
    const shellRun = Bun.spawn([process.execPath, path.join(import.meta.dir, "../cli.ts"), "shell", "--no-tui", "--permission-mode", "auto", "--provider", "local", "--model", "m"], {
      cwd: at.cwd, stdin: new Blob([`/goal --flow ${at.id}\n`]), stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: path.join(home, ".local/share"), KERYX_SHELL_YIELD_MS: "50" },
    });
    const [out, err] = await Promise.all([new Response(shellRun.stdout).text(), new Response(shellRun.stderr).text()]);
    expect(out + err).toContain("done, the check passed.");
    expect(out + err).not.toContain("the check failed");
  } finally {
    await server.stop(true);
  }
}, 60_000);
