// Flow 567 (T5): `keryx review next --run` — the flag, its help, its output, and the reviewer child it spawns.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ReviewerModelBlock, ReviewerSpawn } from "../review/dispatch-wave";
import { reviewCommand } from "./review";
import { NEXT_FLAGS, printNextHelp, runNext } from "./review-next";
import { REVIEWER_CHILD_DENIED_TOOLS, reviewerChildArgv } from "./review-next-run";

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

test("the reviewer child is a headless keryx shell with every writing, running, network and spawning tool denied", () => {
  const request = { reviewer: "review-logic", task: "review this", model: { ...MODEL, inherit: false, provider: "anthropic", model: "claude-test" } } as ReviewerSpawn;
  const argv = reviewerChildArgv(request);
  expect(argv.slice(0, 4)).toEqual(["shell", "--no-tui", "--agent", "--ask"]);
  const denied = argv[argv.indexOf("--deny-tools") + 1]!.split(",");
  for (const tool of ["shell_exec", "apply_patch", "spawn_subagent", "review_dispatch", "web_fetch", "web_search"]) expect(denied).toContain(tool);
  expect(denied).toEqual([...REVIEWER_CHILD_DENIED_TOOLS]);
  expect(argv).toContain("--provider");
  expect(argv.slice(-2)).toEqual(["--print", "review this"]);
  expect(reviewerChildArgv({ ...request, model: MODEL })).not.toContain("--provider");
});
