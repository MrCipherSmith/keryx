// Flow 567 (T5): `keryx review next --run` — the flag, its help, its output, and the reviewer child it spawns.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDefaultSearchProviderController } from "../harness/search";
import { builtinReadOnlyTools, type InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { builtinMetaprojectTools, makeKeryxRunner } from "../harness/tool/builtin/metaproject-tools";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";
import type { ReviewerModelBlock, ReviewerSpawn } from "../review/dispatch-wave";
import { splitUsage } from "../review/dispatch-usage";
import { buildInteractiveAgentTools } from "./interactive-agent-tools";
import { reviewCommand } from "./review";
import { NEXT_FLAGS, printNextHelp, runNext } from "./review-next";
import { REVIEWER_CHILD_ALLOWED_TOOLS, REVIEWER_CHILD_RETRY_LIMIT_SECONDS, cliReviewerSpawner, readReviewerChildEvents, reviewerChildArgv } from "./review-next-run";

const ORIGINAL_CWD = process.cwd();
const realLog = console.log;
const realError = console.error;
let root = "";
let pkg = "";
let logs: string[] = [];

const MODEL: ReviewerModelBlock = { tier: "standard", tier_reasons: ["normal"], tier_resolution: "session-fallback", model_discovery: {}, inherit: true };

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "gd-review-next-run-"));
  pkg = path.join(root, ".metaproject", "reviews", "r1");
  await mkdir(path.join(pkg, "raw"), { recursive: true });
  process.chdir(root);
  logs = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  process.exitCode = 0;
  await writeFile(path.join(root, "change.diff"), `diff --git a/src/m/a.ts b/src/m/a.ts\n--- a/src/m/a.ts\n+++ b/src/m/a.ts\n@@ -1,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;\n`, "utf8");
  await reviewCommand(["slice", "--diff", "change.diff", "--max-bytes", "30000", "--package", pkg]);
  expect(process.exitCode).toBe(0);
  logs = [];
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  process.chdir(ORIGINAL_CWD);
  await rm(root, { recursive: true, force: true });
});

const rejectUnknownFlags = (args: readonly string[], allowed: readonly string[], usage: string): void => {
  const unknown = args.filter((arg) => arg.startsWith("-") && !allowed.includes(arg));
  if (unknown.length > 0) throw new Error(`review ${usage}: unknown flag ${unknown.join(", ")}`);
};

test("--run is a known flag of `review next` and its help says what it does", () => {
  expect(NEXT_FLAGS).toContain("--run");
  printNextHelp();
  const help = logs.join("\n");
  expect(help).toContain("[--run]");
  expect(help).toContain("<package>/inputs/");
  expect(help).toContain("maxParallel");
});

test("a misspelt --run is refused like any unknown flag", async () => {
  // The shared refusal throws, or the command reports it with a non-zero exit; either way nothing runs.
  let refused = false;
  try {
    await reviewCommand(["next", "--package", pkg, "--runn"]);
  } catch {
    refused = true;
  }
  expect(refused || (process.exitCode ?? 0) !== 0).toBe(true);
  expect(logs.join("\n")).not.toContain("review dispatch:");
});

test("--run --json dispatches the wave with the injected spawner and prints {schemaVersion, results, notRun, next}", async () => {
  const spawned: string[] = [];
  await runNext(["--package", pkg, "--reviewers", "review-logic", "--run", "--json"], {
    rejectUnknownFlags,
    dispatch: {
      resolveModel: async () => ({ model: MODEL }),
      wait: async () => {},
      spawn: async (request) => {
        spawned.push(request.reviewer);
        return { text: `STATUS: DONE\nREVIEW_RESULT: ${JSON.stringify({ reviewer: request.reviewer, status: "DONE", slices: request.slices, findings: [] })}\n` };
      },
    },
  });
  expect(spawned).toEqual(["review-logic"]);
  const out = JSON.parse(logs.join("\n")) as { schemaVersion: number; results: Array<{ reviewer: string; status: string }>; notRun: unknown[]; next: { done: boolean } };
  expect(out.schemaVersion).toBe(1);
  expect(out.results.map(({ reviewer, status }) => ({ reviewer, status }))).toEqual([{ reviewer: "review-logic", status: "ok" }]);
  expect(out.notRun).toEqual([]);
  expect(out.next.done).toBe(true);
  expect(process.exitCode).toBe(0);
});

test("--run exits 1 when a reviewer failed", async () => {
  await runNext(["--package", pkg, "--reviewers", "review-logic", "--run"], {
    rejectUnknownFlags,
    dispatch: { resolveModel: async () => ({ model: MODEL }), wait: async () => {}, spawn: async () => { throw new Error("no provider"); } },
  });
  expect(logs.join("\n")).toContain("review-logic wave 1: failed");
  expect(process.exitCode).toBe(1);
});

test("without --run, `review next` spawns nothing and prints its usual answer", async () => {
  let spawned = 0;
  await runNext(["--package", pkg, "--reviewers", "review-logic", "--json"], {
    rejectUnknownFlags,
    dispatch: { spawn: async () => { spawned += 1; return { text: "" }; } },
  });
  expect(spawned).toBe(0);
  expect(JSON.parse(logs.join("\n")).dispatches).toHaveLength(1);
});

test("a merged or closed pull request is said before the wave: nothing is spawned until --after-merge", async () => {
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ target: { kind: "pr", ref: "https://github.com/example/project/pull/7" } }), "utf8");
  let spawned = 0;
  const run = async (state: string, ...flags: string[]) => {
    logs = [];
    spawned = 0;
    process.exitCode = 0;
    await runNext(["--package", pkg, "--reviewers", "review-logic", "--run", "--json", ...flags], {
      rejectUnknownFlags,
      prLookup: async () => ({ exists: true, state }),
      dispatch: { resolveModel: async () => ({ model: MODEL }), wait: async () => {}, spawn: async () => { spawned += 1; return { text: "" }; } },
    });
    return JSON.parse(logs.join("\n")) as { outcome?: string; message?: string };
  };
  for (const [state, words] of [["MERGED", "is merged"], ["CLOSED", "closed without a merge"]] as const) {
    const refused = await run(state);
    expect(spawned).toBe(0);
    expect(process.exitCode).toBe(1);
    expect(refused).toMatchObject({ outcome: "blocked" });
    expect(refused.message).toContain(words);
    expect(refused.message).toContain("--after-merge");
    await run(state, "--after-merge");
    expect(spawned).toBeGreaterThan(0);
  }
  await run("OPEN");
  expect(spawned).toBeGreaterThan(0);
});

test("the reviewer child is a headless keryx shell that gets the tools on one list and no other", () => {
  const request = { reviewer: "review-logic", task: "review this", model: { ...MODEL, inherit: false, provider: "anthropic", model: "claude-test" } } as ReviewerSpawn;
  const argv = reviewerChildArgv(request, "/tmp/events.ndjson");
  expect(argv[argv.indexOf("--events-file") + 1]).toBe("/tmp/events.ndjson");
  expect(argv.slice(0, 4)).toEqual(["shell", "--no-tui", "--agent", "--ask"]);
  expect(argv[argv.indexOf("--allow-tools") + 1]!.split(",")).toEqual([...REVIEWER_CHILD_ALLOWED_TOOLS]);
  expect(argv[argv.indexOf("--retry-limit") + 1]).toBe(String(REVIEWER_CHILD_RETRY_LIMIT_SECONDS));
  expect(argv).toContain("--provider");
  expect(argv.slice(-2)).toEqual(["--print", "review this"]);
  expect(reviewerChildArgv({ ...request, model: MODEL }, "/tmp/events.ndjson")).not.toContain("--provider");
});

test("the list holds what a read-only subagent has and the session's own working memory: nothing that writes, runs, spawns or reaches out", () => {
  const spawnTool = { definition: { name: "spawn_subagent", description: "", inputSchema: {}, risk: "delegate" }, invoke: async () => ({ output: "", isError: false }) } as InteractiveTool;
  const port = createMetaprojectAdapter(root);
  const mcp = { catalog: () => ({ tools: [] }), servers: () => [] } as unknown as NonNullable<Parameters<typeof buildInteractiveAgentTools>[0]["mcp"]>;
  const session = { cwd: root, metaprojectPort: port, spawnTool, mcp, searchController: createDefaultSearchProviderController() };
  const all = buildInteractiveAgentTools(session).map((tool) => tool.definition.name);
  expect(all).toContain("workspace_create");
  const given = buildInteractiveAgentTools({ ...session, allowTools: REVIEWER_CHILD_ALLOWED_TOOLS }).map((tool) => tool.definition.name);
  const memory = ["slate_read", "slate_note", "slate_trail", "recall_step", "history_search"];
  const readOnlyChild = [...builtinReadOnlyTools(root), ...builtinMetaprojectTools(root, makeKeryxRunner(root), port)].map((tool) => tool.definition.name);
  expect<string[]>([...REVIEWER_CHILD_ALLOWED_TOOLS].sort()).toEqual([...readOnlyChild, ...memory].sort());
  for (const name of given) expect(REVIEWER_CHILD_ALLOWED_TOOLS as readonly string[]).toContain(name);
  for (const name of ["read_file", "search_code", "recall_step"]) expect(given).toContain(name);
  expect(() => buildInteractiveAgentTools({ ...session, allowTools: ["read_flie"] })).toThrow(/--allow-tools: read_flie/);
});

const REPLY = `STATUS: DONE\n\nREVIEW_RESULT: ${JSON.stringify({ reviewer: "review-logic", status: "DONE", slices: ["slice-01"], findings: [] })}`;
const START = { type: "turn_start", prompt: "p", provider: "openai-codex", model: "gpt-test" };
const usage = (inputTokens: number, outputTokens: number) => ({ type: "usage", usage: { inputTokens, outputTokens } });

/** A stand-in for `keryx`: writes `events` to its --events-file, records its environment, prints a rendered session. */
async function fakeKeryx(script: { events: object[]; stdout?: string; stderr?: string; exit?: number }): Promise<string[]> {
  const file = path.join(root, "fake-keryx.ts");
  await writeFile(file, `import { appendFileSync, writeFileSync } from "node:fs";
const script = ${JSON.stringify(script)};
const args = process.argv.slice(2);
appendFileSync(args[args.indexOf("--events-file") + 1], script.events.map((event) => JSON.stringify(event) + "\\n").join(""));
writeFileSync(${JSON.stringify(path.join(root, "child-env.json"))}, JSON.stringify({ data: process.env.KERYX_DATA_DIR, bus: process.env.KERYX_BUS }));
process.stdout.write(script.stdout ?? "  keryx - banner\\n  bus: off\\n  tool lines\\n");
process.stderr.write(script.stderr ?? "");
process.exit(script.exit ?? 0);
`, "utf8");
  return [process.execPath, file];
}

const childRequest = (): ReviewerSpawn => ({
  reviewer: "review-logic", task: "review this", model: MODEL, projectRoot: root,
  resultPath: path.join(pkg, "raw", "review-logic-w1.txt"), resultFile: ".metaproject/reviews/r1/raw/review-logic-w1.txt",
}) as ReviewerSpawn;

test("raw/ holds the child's final reply and its usage line, never the rendered session", async () => {
  const command = await fakeKeryx({ events: [START, { type: "assistant", text: "Reading the slice." }, usage(100, 5), { type: "assistant", text: REPLY }, usage(91, 7), { type: "turn_end", text: REPLY, toolCalls: 1 }] });
  const answer = await cliReviewerSpawner(command)(childRequest());
  expect(answer).toEqual({ text: REPLY, saved: true });
  const saved = await readFile(childRequest().resultPath, "utf8");
  expect(saved.startsWith("STATUS: DONE")).toBe(true);
  expect(saved).not.toContain("banner");
  expect(saved).not.toContain("Reading the slice.");
  expect(splitUsage(saved)).toEqual({ body: REPLY, usage: { tokens_in: 191, tokens_out: 12, model: "openai-codex/gpt-test" } });
});

test("a child keeps its session in a private temporary data dir, removed afterwards, and stays off the bus", async () => {
  await cliReviewerSpawner(await fakeKeryx({ events: [START, { type: "assistant", text: REPLY }, { type: "turn_end", text: REPLY, toolCalls: 0 }] }))(childRequest());
  const env = JSON.parse(await readFile(path.join(root, "child-env.json"), "utf8")) as { data: string; bus: string };
  expect(env.bus).toBe("off");
  expect(env.data).toContain("keryx-reviewer-");
  expect(env.data).not.toBe(process.env.KERYX_DATA_DIR ?? "");
  expect(existsSync(path.dirname(env.data))).toBe(false);
});

test("a retry at the same path keeps what the first attempt cost", async () => {
  await cliReviewerSpawner(await fakeKeryx({ events: [START, usage(50, 1), { type: "turn_end", text: "", toolCalls: 0 }] }))(childRequest());
  await cliReviewerSpawner(await fakeKeryx({ events: [START, { type: "assistant", text: REPLY }, usage(60, 2), { type: "turn_end", text: REPLY, toolCalls: 0 }] }))(childRequest());
  const record = splitUsage(await readFile(childRequest().resultPath, "utf8"));
  expect(record.usage).toMatchObject({ tokens_in: 60, tokens_out: 2 });
  expect(record.others).toEqual([{ tokens_in: 50, tokens_out: 1, model: "openai-codex/gpt-test" }]);
});

test("a child whose provider was rate-limited answers RATE_LIMITED; a finished reply is never taken for one", async () => {
  const limited = await fakeKeryx({ events: [START, { type: "turn_end", text: "", toolCalls: 0 }], stdout: "  [error] 429 Too Many Requests, retry-after: 7\n" });
  expect((await cliReviewerSpawner(limited)(childRequest())).text).toContain("STATUS: RATE_LIMITED");
  const finished = await fakeKeryx({ events: [START, { type: "assistant", text: REPLY }, { type: "turn_end", text: REPLY, toolCalls: 0 }], stdout: "  [recovering] Attempt 1 interrupted: 429\n" });
  expect((await cliReviewerSpawner(finished)(childRequest())).text).toBe(REPLY);
});

test("a child that died is a failure, and its partial text and cost are saved as incomplete", async () => {
  const command = await fakeKeryx({ events: [START, { type: "assistant", text: "half" }, usage(10, 1)], stderr: "boom", exit: 3 });
  await expect(cliReviewerSpawner(command)(childRequest())).rejects.toThrow(/exited 3: boom/);
  expect(splitUsage(await readFile(childRequest().resultPath, "utf8"))).toMatchObject({ body: "half", incomplete: true, usage: { tokens_in: 10, tokens_out: 1, partial: true } });
});

test("usage nobody reported stays unknown, and a torn last line is skipped", () => {
  const run = readReviewerChildEvents(`${JSON.stringify(START)}\n${JSON.stringify({ type: "assistant", text: REPLY })}\n{"type":"usa`);
  expect(run).toEqual({ text: REPLY, ended: false });
});

test("with no session model --run says so once, before anything is built or spawned", async () => {
  const saved = { provider: process.env.KERYX_SESSION_PROVIDER, model: process.env.KERYX_SESSION_MODEL };
  delete process.env.KERYX_SESSION_PROVIDER;
  delete process.env.KERYX_SESSION_MODEL;
  try {
    let asked = 0;
    let spawned = 0;
    await runNext(["--package", pkg, "--reviewers", "review-logic,review-testing-practices", "--run"], {
      rejectUnknownFlags,
      runReviewStep: async () => { asked += 1; return { stdout: "", stderr: "", exitCode: 1 }; },
      dispatch: { spawn: async () => { spawned += 1; return { text: "" }; } },
    });
    expect({ asked, spawned }).toEqual({ asked: 0, spawned: 0 });
    expect(logs.join("\n").split("KERYX_SESSION_PROVIDER").length - 1).toBe(1);
    expect(existsSync(path.join(pkg, "inputs"))).toBe(false);
    expect(process.exitCode).toBe(1);
    logs = [];
    printNextHelp();
    expect(logs.join("\n")).toContain("KERYX_SESSION_MODEL");
  } finally {
    if (saved.provider !== undefined) process.env.KERYX_SESSION_PROVIDER = saved.provider;
    if (saved.model !== undefined) process.env.KERYX_SESSION_MODEL = saved.model;
  }
});
