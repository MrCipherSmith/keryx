// Flow 574, AC2: `review start --flow <id>` used to parse the flag and drop it, so the round belonged to no flow and
// nothing said so. It is refused before a package exists, naming `review ingest --flow`; `attach` and `ingest` still bind.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFlowService } from "../flow/service";
import type { TrackerAdapter } from "../flow/types";
import type { ManagedReviewManifest } from "../review/types";
import { printReviewHelpFor, reviewCommand } from "./review";

const ORIGINAL_CWD = process.cwd();
const realError = console.error;
const realLog = console.log;
let root = "";
let errors: string[] = [];
let logs: string[] = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "gd-review-start-flow-")));
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  process.chdir(root);
  errors = [];
  logs = [];
  console.error = (...parts: unknown[]) => void errors.push(parts.map(String).join(" "));
  console.log = (...parts: unknown[]) => void logs.push(parts.map(String).join(" "));
  process.exitCode = 0;
});

afterEach(async () => {
  console.error = realError;
  console.log = realLog;
  process.chdir(ORIGINAL_CWD);
  process.exitCode = 0;
  await rm(root, { recursive: true, force: true });
});

const TARGET = ["--target", "path", "--target-ref", "src", "--graph-timeout", "0"];
const reviewsDir = (): string => path.join(root, ".metaproject", "reviews");

const noTracker: TrackerAdapter = {
  id: "none",
  detect: async () => false,
  parseRef: () => null,
  fetchIssue: async () => { throw new Error("no tracker in this test"); },
  prStatus: async () => { throw new Error("no tracker in this test"); },
  comment: async () => { throw new Error("no tracker in this test"); },
};

async function initFlow(): Promise<{ id: string; reviewsDir: string }> {
  const service = createFlowService({
    tracker: noTracker,
    healthGate: async () => ({ status: "pass", reasons: [] }),
    now: () => new Date("2026-12-23T10:00:00Z"),
  });
  const { flow, dir } = await service.init({ cwd: root, title: "Linked round" });
  return { id: flow.id, reviewsDir: path.join(root, ".metaproject", "flows", path.basename(dir), "reviews") };
}

async function manifestOf(packageDir: string): Promise<ManagedReviewManifest> {
  return JSON.parse(await readFile(path.join(packageDir, "manifest.json"), "utf8")) as ManagedReviewManifest;
}

async function writeReport(): Promise<void> {
  await writeFile(path.join(root, "report.md"), "# Round\n\n```json keryx:findings\n[]\n```\n", "utf8");
}

for (const [spelling, flagFor] of [
  ["--flow <id>", (id: string) => ["--flow", id]],
  ["--flow=<id>", (id: string) => [`--flow=${id}`]],
  ["--flow with no value", () => ["--flow"]],
] as const) {
  test(`start refuses ${spelling}, names review ingest --flow and leaves no package`, async () => {
    const flow = await initFlow();

    await reviewCommand(["start", ...TARGET, "--review-id", "r1", "--no-prior-round", ...flagFor(flow.id)]);

    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain("keryx review ingest --flow <id> --review-id <id>");
    expect(errors.join("\n")).toContain("Refused rather than ignored.");
    expect(existsSync(reviewsDir())).toBe(false);
    expect(existsSync(path.join(flow.reviewsDir, "r1"))).toBe(false);
  });
}

test("the command the refusal names links a started round to the flow", async () => {
  const flow = await initFlow();
  await reviewCommand(["start", ...TARGET, "--review-id", "r1", "--no-prior-round"]);
  expect(process.exitCode).toBe(0);
  const packageDir = path.join(reviewsDir(), "r1");
  expect((await manifestOf(packageDir)).flow?.id).toBeUndefined();

  await writeReport();
  await reviewCommand(["ingest", ...TARGET, "--review-id", "r1", "--report", "report.md", "--flow", flow.id]);

  expect(process.exitCode).toBe(0);
  expect((await manifestOf(packageDir)).flow?.id).toBe(flow.id);
});

test("attach --flow still writes the package into the flow", async () => {
  const flow = await initFlow();

  await reviewCommand(["attach", ...TARGET, "--review-id", "r1", "--no-prior-round", "--flow", flow.id]);

  expect(process.exitCode).toBe(0);
  expect((await manifestOf(path.join(flow.reviewsDir, "r1"))).flow?.id).toBe(flow.id);
});

test("start does not offer --flow in its unknown-flag refusal or its list of accepted flags", async () => {
  await reviewCommand(["start", ...TARGET, "--flwo", "1"]);
  expect(process.exitCode).toBe(1);
  expect(errors.join("\n")).toContain("--flwo");
  expect(errors.join("\n")).not.toContain("--flow");

  printReviewHelpFor(["start"]);
  const accepted = logs.join("\n").split("\n").find((line) => line.includes("Also accepted:"));
  expect(accepted).toBeDefined();
  expect(accepted).not.toContain("--flow");
  expect(logs.join("\n")).toContain("keryx review ingest --flow <id> --review-id <id>");
});
