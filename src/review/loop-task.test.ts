// Flow 574 AC3: `keryx review loop --task <Tn>` compares the rounds of that task's lane only.
//
// Every round is written by the package writer and read back off disk by the command, so the target
// the filter reads is the one that is really recorded. The writer is called directly and not through
// `review ingest`, which asks GitHub for the base of a pull request.
// One manifest is edited afterwards: the round with no target, which the writer cannot produce.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { printReviewHelpFor, reviewCommand } from "../commands/review";
import { createManagedReviewPackage } from "./managed";
import type { ManagedReviewTarget, StructuredReviewFinding } from "./types";

const ORIGINAL_CWD = process.cwd();
const FLOW_DIR = "574-2026-12-23-loop-task";
const realLog = console.log;
const realError = console.error;

const prUrl = (number: number): string => `https://github.com/acme/app/pull/${number}`;
const at = "2026-12-23T00:00:00.000Z";
const TASKS = [
  { id: "T1", lane: { branch: "feat/flow-t1", pr: prUrl(11) } },
  // Two tries, four log entries.
  {
    id: "T2",
    lane: { branch: "feat/flow-t2", pr: prUrl(12) },
    attempts: { count: 4, log: ["started", "failed", "started", "failed"].map((outcome) => ({ at, outcome })) },
  },
  { id: "T3", lane: { branch: "feat/flow-t3", pr: prUrl(13) } },
  // A lane before its pull request is opened.
  { id: "T4", lane: { branch: "feat/flow-t4" } },
  // No lane.
  { id: "T5" },
  // Written before attempts were recorded: the key is absent from flow.json.
  { id: "T6", attempts: undefined },
];

let root = "";
let logs: string[] = [];
let errors: string[] = [];
let written = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-loop-task-"));
  const flowRoot = path.join(root, ".metaproject", "flows", FLOW_DIR);
  await mkdir(flowRoot, { recursive: true });
  await writeFile(
    path.join(flowRoot, "flow.json"),
    JSON.stringify({
      schemaVersion: 2,
      id: "574",
      slug: "loop-task",
      title: "loop task",
      status: "in-progress",
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
      source: { type: "description", ref: null },
      acChecksum: null,
      acConfirmed: {},
      pr: { url: null },
      tasks: TASKS.map((task) => ({
        title: task.id,
        kind: "implement",
        status: "todo",
        attempts: { count: 3, log: [] },
        ...task,
      })),
      history: [],
    }),
    "utf8",
  );
  logs = [];
  errors = [];
  written = 0;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  process.exitCode = 0;
  process.chdir(root);
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.chdir(ORIGINAL_CWD);
  process.exitCode = 0;
  await rm(root, { recursive: true, force: true });
});

function finding(problem: string): StructuredReviewFinding {
  return {
    id: "F-001",
    reviewer: "review-logic",
    severity: "minor",
    problem,
    impact: "a cancelled run keeps spending budget",
    suggested_fix: "check the token at the top of the loop body",
    evidence: "src/retry.ts:88",
    confidence: "high",
  };
}

const REPEATED = finding("the retry loop never checks the cancellation token");

/** Record one round of the flow, an hour after the one before it. The summary differs per round unless it is given. */
async function record(
  kind: ManagedReviewTarget["kind"],
  ref: string,
  options: { findings?: StructuredReviewFinding[]; summary?: string } = {},
): Promise<string> {
  written += 1;
  const result = await createManagedReviewPackage({
    cwd: root,
    mode: "ingest",
    flowId: "574",
    target: { kind, ref },
    reportText: `# Review round\n\nSummary: ${options.summary ?? `round ${written}`}\n`,
    findings: options.findings ?? [],
    now: new Date(Date.UTC(2026, 11, 23, written)),
  });
  return result.reviewId;
}

/** Rewrite one file of the flow's directory. */
async function editFlowJson(file: string, edit: (text: string) => string): Promise<void> {
  const full = path.join(root, ".metaproject", "flows", FLOW_DIR, file);
  await writeFile(full, edit(await readFile(full, "utf8")), "utf8");
}

async function loop(...args: string[]): Promise<{ out: string; exitCode: typeof process.exitCode }> {
  logs = [];
  errors = [];
  process.exitCode = 0;
  await reviewCommand(["loop", "--flow", "574", ...args]);
  return { out: logs.join("\n"), exitCode: process.exitCode };
}

describe("574 AC3: review loop --task on a task with a lane", () => {
  test("two identical rounds with another lane's round between them escalate", async () => {
    await record("pr", prUrl(11), { summary: "same" });
    await record("pr", prUrl(12), { summary: "other" });
    await record("pr", prUrl(11), { summary: "same" });

    // Over the whole flow the two identical rounds are not consecutive, so nothing fires.
    expect((await loop()).out).toContain("escalate: no");

    const { out, exitCode } = await loop("--task", "T1");
    expect(out).toContain("rounds_seen: 2");
    expect(out).toContain("identical-output");
    expect(out).toContain(`rounds_left_out: 1 (their target is not the lane of T1: branch feat/flow-t1, ${prUrl(11)})`);
    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain("ESCALATE");
  });

  test("one finding raised once in each of two lanes does not escalate", async () => {
    await record("pr", prUrl(11), { findings: [REPEATED] });
    await record("pr", prUrl(12), { findings: [REPEATED] });

    expect((await loop()).exitCode).toBe(1);

    for (const task of ["T1", "T2"]) {
      const { out, exitCode } = await loop("--task", task);
      expect(out).toContain("rounds_seen: 1");
      expect(out).toContain("rounds_left_out: 1 ");
      expect(out).toContain("escalate: no");
      expect(exitCode).toBe(0);
    }
  });

  test("with four lanes, a repetition in one lane does not escalate another whose rounds are clean", async () => {
    await record("pr", prUrl(11), { findings: [REPEATED] });
    await record("pr", prUrl(12));
    await record("pr", prUrl(13), { findings: [finding("the helper name says nothing")] });
    await record("branch", "feat/flow-t4");
    await record("pr", prUrl(11), { findings: [REPEATED] });
    await record("pr", prUrl(12));

    const clean = await loop("--task", "T2");
    expect(clean.out).toContain("rounds_seen: 2");
    expect(clean.out).toContain("rounds_left_out: 4 ");
    expect(clean.out).toContain("attempts_recorded: 2\n");
    expect(clean.out).toContain("across the 2 rounds of the lane of T2");
    expect(clean.exitCode).toBe(0);

    const stuck = await loop("--task", "T1");
    expect(stuck.out).toContain("repeated-finding");
    expect(stuck.exitCode).toBe(1);
  });

  test("a lane without a pull request is matched by its branch, and the output says it has none", async () => {
    await record("branch", "feat/flow-t4");
    await record("pr", "11");

    const { out } = await loop("--task", "t4");
    expect(out).toContain("rounds_seen: 1");
    expect(out).toContain(
      "rounds_left_out: 1 (their target is not the lane of T4: branch feat/flow-t4, no pull request recorded)",
    );
  });

  test("a round whose manifest names no target is left out and counted", async () => {
    await record("pr", prUrl(11));
    const reviewId = await record("pr", prUrl(11));
    await editFlowJson(path.join("reviews", reviewId, "manifest.json"), (text) => {
      const { target: _, ...manifest } = JSON.parse(text) as Record<string, unknown>;
      return JSON.stringify(manifest);
    });

    const { out } = await loop("--task", "T1");
    expect(out).toContain("rounds_seen: 1");
    expect(out).toContain("rounds_left_out: 1 ");
  });

  test("the count is printed when nothing was left out", async () => {
    await record("pr", prUrl(11));

    expect((await loop("--task", "T1")).out).toContain("rounds_left_out: 0 ");
  });
});

// The lane is T1: pull request https://<host>/acme/app/pull/11, branch feat/flow-t1. `<host>` stands for the lane's host.
const MATCHING: ReadonlyArray<readonly [kinds: ReadonlyArray<ManagedReviewTarget["kind"]>, refs: readonly string[]]> = [
  [
    ["pr", "report"],
    [
      "https://<host>/acme/app/pull/11",
      "https://<host>/ACME/App/pull/11",
      "https://<host>/acme/app/pull/11/",
      "https://<host>/acme/app/pull/11/files",
      "https://<host>/acme/app/pull/11?diff=split",
      "https://<host>/acme/app/pull/11#discussion_r1",
      "acme/app#11",
      "ACME/App#11",
      "11",
      "#11",
    ],
  ],
  [["branch", "report"], ["feat/flow-t1", "refs/heads/feat/flow-t1"]],
  // A report's ref may be a sentence that names the pull request.
  [["report"], ["Review of https://<host>/acme/app/pull/11, round 2"]],
];
const OTHER: typeof MATCHING = [
  [
    ["pr", "report"],
    [
      "https://elsewhere.example.test/acme/app/pull/11",
      "https://<host>/acme/app/pull/111",
      "https://<host>/acme/other/pull/11",
      "acme/other#11",
      "acme/app#12",
      "12",
    ],
  ],
  [["report"], ["Review of https://<host>/acme/app/pull/111, round 2"]],
  [["branch"], ["11", "feat/flow-t11"]],
  [["issue", "path"], ["https://<host>/acme/app/pull/11", "acme/app#11", "11", "feat/flow-t1"]],
];
const ROWS = ["github.com", "git.example.test"].flatMap((host) =>
  [
    { rows: MATCHING, verdict: "is in the lane", seen: 1 },
    { rows: OTHER, verdict: "is not in the lane", seen: 0 },
  ].flatMap(({ rows, verdict, seen }) =>
    rows.flatMap(([kinds, refs]) =>
      kinds.flatMap((kind) => refs.map((ref) => ({ host, kind, ref: ref.replace("<host>", host), verdict, seen }))),
    ),
  ),
);

test.each(ROWS)("574 AC3: lane on $host: $kind $ref $verdict", async ({ host, kind, ref, seen }) => {
  await editFlowJson("flow.json", (text) => text.replaceAll("https://github.com/", `https://${host}/`));
  await record(kind, ref);

  const { out } = await loop("--task", "T1");
  expect(out).toContain(`rounds_seen: ${seen}\n`);
  expect(out).toContain(`rounds_left_out: ${1 - seen} `);
});

describe("574 AC3: review loop --task on a task without a lane", () => {
  const LEFT_OUT = "(T5 has no lane, and their target is the lane of another task)";

  test("findings of the lanes do not escalate the final review, and the output says how many rounds were left out", async () => {
    // One finding in two lanes, and once more over two rounds of one lane.
    await record("pr", prUrl(11), { findings: [REPEATED] });
    await record("pr", prUrl(12), { findings: [REPEATED] });
    await record("branch", "feat/flow-t1", { findings: [REPEATED] });
    await record("pr", prUrl(99));
    await record("pr", prUrl(99));

    expect((await loop()).exitCode).toBe(1);

    const { out, exitCode } = await loop("--task", "T5");
    expect(out).toContain("rounds_seen: 2\n");
    expect(out).toContain(`rounds_left_out: 3 ${LEFT_OUT}`);
    expect(out).toContain("attempts_recorded: 3\n");
    expect(out).toContain("across the 2 rounds outside the lanes");
    expect(exitCode).toBe(0);
  });

  test("a repetition in the final review itself still escalates", async () => {
    await record("pr", prUrl(99), { findings: [REPEATED] });
    await record("pr", prUrl(11));
    await record("pr", prUrl(99), { findings: [REPEATED] });

    const { out, exitCode } = await loop("--task", "T5");
    expect(out).toContain("repeated-finding");
    expect(out).toContain(`rounds_left_out: 1 ${LEFT_OUT}`);
    expect(exitCode).toBe(1);
  });

  test("a round whose manifest names no target belongs to no lane, so it is compared", async () => {
    const reviewId = await record("pr", prUrl(11));
    await editFlowJson(path.join("reviews", reviewId, "manifest.json"), (text) => {
      const { target: _, ...manifest } = JSON.parse(text) as Record<string, unknown>;
      return JSON.stringify(manifest);
    });

    const { out } = await loop("--task", "T5");
    expect(out).toContain("rounds_seen: 1\n");
    expect(out).toContain("rounds_left_out: 0 ");
  });

  test("in a flow without lanes every round is compared, and nothing about lanes is printed", async () => {
    await editFlowJson("flow.json", (text) => {
      const flow = JSON.parse(text) as { tasks: Array<{ lane?: unknown }> };
      for (const task of flow.tasks) delete task.lane;
      return JSON.stringify(flow);
    });
    await record("pr", prUrl(11), { findings: [REPEATED] });
    await record("pr", prUrl(12), { findings: [REPEATED] });

    const whole = await loop();
    const { out, exitCode } = await loop("--task", "T5");
    expect(out).toBe(whole.out.replace("attempts_recorded: not recorded", "attempts_recorded: 3"));
    expect(out).toContain("rounds_seen: 2");
    expect(out).not.toContain("rounds_left_out");
    expect(exitCode).toBe(1);
  });
});

test("a task with no recorded attempts is shown as not recorded, never as 0", async () => {
  const { out, exitCode } = await loop("--task", "T6");
  expect(out).toContain("attempts_recorded: not recorded\n");
  expect(exitCode).toBe(0);
});

test("574 AC3: an unknown task id is refused with the known ids", async () => {
  const { out, exitCode } = await loop("--task", "T99");
  expect(exitCode).toBe(1);
  expect(errors.join("\n")).toContain("Task not found: T99. Known: T1, T2, T3, T4, T5, T6");
  expect(out).toBe("");
});

test("574 AC3: the help says what --task does", () => {
  printReviewHelpFor();
  const help = logs.join("\n").replace(/\s+/g, " ");
  expect(help).toContain("compares only the rounds of that lane's pull request or branch");
  expect(help).toContain("prints how many rounds were left out");
  expect(help).toContain("A task without a lane compares only the rounds that belong to no task's lane");
  expect(help).toContain("an unknown task id is refused");
});
