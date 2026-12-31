// A schedule with `action.session`, end to end: `keryx trigger run` starts a real `keryx shell --print` in the project,
// which talks to a scripted model on the loopback. Only the model and GitHub are fakes.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, closeSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { listSessions } from "../session/store";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { addConfirmedSchedule } from "../trigger/store";
import { updateShellConfig, withProviderBaseUrl } from "../lib/shell-config";
import { runTriggerOnce } from "./trigger";
import type { GithubAccess } from "./scheduled-session";
import type { SessionProcess } from "./trigger-session";

const CLI = path.resolve(import.meta.dir, "../cli.ts");
const ENV = ["HOME", "XDG_DATA_HOME", "KERYX_DATA_DIR", "XDG_CONFIG_HOME"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
const real = { log: console.log, error: console.error };
let home = "";
let root = "";
let server: ReturnType<typeof Bun.serve> | undefined;

type Call = { readonly name: string; readonly input: Record<string, unknown> };
/** What the model answers, turn by turn; `requests` is what it was sent. */
function model(rounds: readonly (Call | string)[]): Record<string, unknown>[] {
  const requests: Record<string, unknown>[] = [];
  let next = 0;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      if (request.method !== "POST") return Response.json({ data: [{ id: "m" }], models: [{ name: "m" }] });
      const body = (await request.json()) as Record<string, unknown>;
      if (!Array.isArray(body["messages"])) return Response.json({});
      requests.push(body);
      const round = rounds[Math.min(next++, rounds.length - 1)]!;
      const delta = typeof round === "string"
        ? { content: round }
        : { tool_calls: [{ index: 0, id: `c${next}`, type: "function", function: { name: round.name, arguments: JSON.stringify(round.input) } }] };
      const chunks = [
        { choices: [{ index: 0, delta }] },
        { choices: [{ index: 0, delta: {}, finish_reason: typeof round === "string" ? "stop" : "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
      ];
      return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    },
  });
  return requests;
}

function spawnKeryx({ argv, cwd, env, logFile }: SessionProcess): { exited: Promise<number>; kill: (signal: NodeJS.Signals) => void } {
  const log = openSync(logFile, "a");
  const child = spawn(process.execPath, [CLI, ...argv], { cwd, env, stdio: ["ignore", log, log], detached: true });
  closeSync(log);
  return {
    exited: new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 1))),
    kill: (signal) => {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        // Already gone.
      }
    },
  };
}

async function run(allow: readonly string[], maxSeconds = 60, access: GithubAccess = { state: "ok", repo: "me/app", login: "me" }, dispatch: Record<string, unknown> = { baseUrl: `http://127.0.0.1:${server!.port}/v1` }): Promise<TriggerRunRecord> {
  await addConfirmedSchedule(root, {
    name: "nightly",
    on: { kind: "schedule", cron: "0 3 * * *" },
    action: {
      kind: "agent-task",
      prompt: "Update the folio.",
      session: { allow },
      dispatch: { provider: "ollama", model: "m", permissionMode: "auto", maxSeconds, ...dispatch },
      grants: { network: "full", tools: [], repos: [], bins: {}, binDigests: {} },
    },
  });
  await runTriggerOnce(root, "nightly", { agentTask: { session: { spawn: spawnKeryx, githubAccess: async () => access }, notify: { targetConfigured: () => false } } });
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error(read.state);
  return read.records.filter((record) => record.outcome !== "reserved").at(-1)!;
}

const report = (extra: Record<string, unknown> = {}): string => `Done.\n${JSON.stringify({ did_work: true, summary: "Folio updated", blocked: false, ...extra })}`;
const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

beforeEach(async () => {
  home = realpathSync(await mkdtemp(path.join(tmpdir(), "keryx-session-home-")));
  process.env["HOME"] = home;
  process.env["XDG_DATA_HOME"] = path.join(home, "share");
  process.env["XDG_CONFIG_HOME"] = path.join(home, "config");
  delete process.env["KERYX_DATA_DIR"];
  root = realpathSync(await mkdtemp(path.join(tmpdir(), "keryx-session-")));
  const remote = path.join(home, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", remote);
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
  console.log = () => {};
  console.error = () => {};
});

afterEach(async () => {
  Object.assign(console, real);
  process.exitCode = 0;
  server?.stop(true);
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

test("the task runs in a stored session of the project, in auto mode: it writes a folio, and a push it was not allowed is denied", async () => {
  const requests = model([
    { name: "apply_patch", input: { patch: "--- /dev/null\n+++ b/.keryx/folios/status.html\n@@ -0,0 +1 @@\n+<h1>Status</h1>\n" } },
    { name: "shell_exec", input: { command: "touch made-by-the-task" } },
    { name: "shell_exec", input: { command: "git push origin HEAD:feature" } },
    report(),
  ]);
  const record = await run([]);
  expect(record).toMatchObject({ outcome: "ok", agentTask: { runReport: { summary: "Folio updated" } } });
  expect(readFileSync(path.join(root, ".keryx/folios/status.html"), "utf8")).toContain("Status");
  expect(existsSync(path.join(root, "made-by-the-task"))).toBe(true);
  expect(git("ls-remote", "origin")).toBe("");

  const sent = JSON.stringify(requests);
  expect(sent).toContain("Update the folio.");
  expect(sent).toContain("the operator did not allow it");
  const tools = (requests[0]!["tools"] as { function: { name: string } }[]).map((tool) => tool.function.name);
  expect(tools).not.toContain("ask_user");
  expect(tools).toContain("spawn_subagent");

  // The report names the denial and the session, which is one the operator can open.
  const text = readFileSync(path.join(root, record.agentTask!.reportPath!), "utf8");
  expect(text).toContain("push-branches");
  expect(record.agentTask?.sessionId).toBeDefined();
  expect(text).toContain(record.agentTask!.sessionId!);
  const stored = (await listSessions(root)).find((session) => session.id === record.agentTask!.sessionId!);
  expect(stored).toBeDefined();
  // No copy of the project is kept for each run of a timer.
  expect(execFileSync("find", [home, "-name", "rewind", "-type", "d"], { encoding: "utf8" })).toBe("");
}, 60_000);

test("a task that was allowed to push pushes its branch, and still not the default one", async () => {
  model([
    { name: "shell_exec", input: { command: "git push origin HEAD:feature" } },
    { name: "shell_exec", input: { command: "git push origin HEAD:main" } },
    report(),
  ]);
  expect((await run(["push-branches"])).outcome).toBe("ok");
  expect(git("ls-remote", "origin")).toMatch(/refs\/heads\/feature$/);
}, 60_000);

test("no access to the project's repository is told to the agent, and its blocked report is not a success", async () => {
  const requests = model([report({ did_work: false, blocked: true, block_reason: "no access to me/app" })]);
  const record = await run([], 60, { state: "denied", repo: "me/app", login: "me", reason: "GitHub answers HTTP 404" });
  expect(JSON.stringify(requests[0])).toContain("CANNOT see me/app");
  expect(record.outcome).toBe("blocked");
  expect(record.detail).toContain("no access to me/app");
}, 60_000);

test("a run past its time is stopped, with everything it started", async () => {
  model([{ name: "shell_exec", input: { command: "sleep 45; touch too-late" } }, report()]);
  const started = Date.now();
  const record = await run([], 8);
  expect(record.outcome).toBe("failed");
  expect(record.detail).toContain("timed out after 8s");
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(existsSync(path.join(root, "too-late"))).toBe(false);
}, 60_000);

test("the session calls the endpoint saved for its provider, not the provider's default one", async () => {
  const requests = model([report()]);
  updateShellConfig((config) => withProviderBaseUrl(config, "ollama", `http://127.0.0.1:${server!.port}/v1`));
  expect((await run([], 60, undefined, {})).outcome).toBe("ok");
  expect(JSON.stringify(requests)).toContain("Update the folio.");
}, 60_000);

test("a model that does not answer hands the run to the fallback model long before the time is up", async () => {
  const requests = model([report()]);
  updateShellConfig((config) => withProviderBaseUrl(config, "ollama", `http://127.0.0.1:${server!.port}/v1`));
  const started = Date.now();
  // Port 9 (discard) refuses the connection.
  const record = await run([], 24, undefined, { baseUrl: "http://127.0.0.1:9/v1", fallback: { provider: "ollama", model: "second" } });
  expect(record).toMatchObject({ outcome: "ok", agentTask: { fallback: { provider: "ollama", model: "second" } } });
  expect(record.detail).not.toContain("timed out");
  expect(requests.length).toBeGreaterThan(0);
  expect(Date.now() - started).toBeLessThan(24_000);
}, 60_000);
