// KER-18: a review an agent session runs has no desk worker, so its PR progress comment follows the session
// Attempt's state in the Desktop store (session-progress-comment.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeskRun, DeskRunKey } from "./desk-run-types";
import { createProgressFixturePort, ensurePrProgressComment } from "./pr-progress-comment";
import { finalizeSettledSessionAttempts, mirrorSessionAttemptProgress, mirrorSessionPackageProgress, sessionTerminalStage } from "./session-progress-comment";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function temp(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-session-progress-"));
  dirs.push(dir);
  return dir;
}

const REVIEW_ID = "2026-12-16-review-flow-pr-9753";
const key: DeskRunKey = { repo: "acme/app", number: 9753, viewer: "operator", repositoryId: "R_1" };
const head = "b".repeat(40);

function run(over: Partial<DeskRun> = {}): DeskRun {
  return {
    id: "810c268d-0000-4000-8000-000000000000", source: "session", sessionId: "11111111-1111-4111-8111-111111111111",
    scope: "review-autonomous/fixed-pr/v2", baseSha: "a".repeat(40), headSha: head,
    state: "running", phase: "Session review in progress", reason: "Review started in an agent session.",
    createdAt: "2026-12-16T05:56:00.000Z", startedAt: "2026-12-16T05:56:00.000Z", finishedAt: null, result: null,
    ...over,
  } as DeskRun;
}

async function packageWith(reviewId = REVIEW_ID): Promise<string> {
  const dir = path.join(await temp(), "package");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ reviewId }));
  return dir;
}

/** The comment `review start` posted for the round, as the state a session's project keeps. */
async function started(cwd: string, port: ReturnType<typeof createProgressFixturePort>, reviewId = REVIEW_ID) {
  const result = await ensurePrProgressComment({
    cwd, repo: key.repo, number: key.number, port, now: () => "2026-12-16T05:56:15.000Z",
    snapshot: { status: "started", stageLabel: "review started", findings: [], reviewId },
  });
  expect(result.ok).toBe(true);
}

describe("mirrorSessionAttemptProgress", () => {
  test("a running session review ticks its stages; a repeat of the same stage waits for the interval", async () => {
    const cwd = await temp();
    const port = createProgressFixturePort();
    await started(cwd, port);
    const packageDir = await packageWith();
    let at = "2026-12-16T05:57:00.000Z";
    const mirror = (stage: string) => mirrorSessionAttemptProgress({ cwd, key, run: run(), packageDir }, stage, { port, now: () => at });

    expect(await mirror("Dispatching reviewers")).toMatchObject({ ok: true, created: false });
    expect(port.comments.get(1)?.body).toContain("## Keryx review — in progress");
    expect(port.comments.get(1)?.body).toContain("**Stage:** Dispatching reviewers");
    at = "2026-12-16T05:57:20.000Z";
    expect(await mirror("Dispatching reviewers")).toEqual({ ok: false, reason: "throttled" });
    expect(await mirror("Collecting reviewer results")).toMatchObject({ ok: true });
    expect(port.comments.get(1)?.body).toContain("**Stage:** Collecting reviewer results");
    expect(port.writes.map((write) => write.method)).toEqual(["POST", "PATCH", "PATCH"]);
  });

  test("an ended attempt finalizes with its own status, reason and findings, once", async () => {
    for (const [state, heading] of [["completed", "completed"], ["partial", "partial"], ["failed", "failed"], ["cancelled", "cancelled"]] as const) {
      const cwd = await temp();
      const port = createProgressFixturePort();
      await started(cwd, port);
      const ended = run({
        state, phase: state === "partial" ? "Session review paused" : "Session review",
        reason: state === "partial" ? "The session turn ended before review ingest." : "",
        finishedAt: "2026-12-16T06:00:00.000Z",
        ...(state === "completed" ? { result: { reviewed: null, verdict: null, coverage: "complete", findingsKnown: true, findings: { blocker: 0, major: 2, minor: 1, info: 0 }, report: "" } } : {}),
      });
      const attempt = { cwd, key, run: ended, packageDir: await packageWith() };
      expect(await mirrorSessionAttemptProgress(attempt, undefined, { port })).toMatchObject({ ok: true, created: false });
      const body = port.comments.get(1)?.body ?? "";
      expect(body).toContain(`## Keryx review — ${heading}`);
      if (state === "partial") expect(body).toContain("**Stage:** Session review paused: The session turn ended before review ingest.");
      if (state === "completed") expect(body).toContain("- major: 2 major findings");
      // The store says the same thing again (a later command, a status refresh): no second write.
      expect(await mirrorSessionAttemptProgress(attempt, undefined, { port })).toEqual({ ok: false, reason: "throttled" });
      expect(port.writes).toHaveLength(2);
    }
  });

  test("never creates a comment, never touches a newer round's, and ignores Desktop attempts", async () => {
    const cwd = await temp();
    const port = createProgressFixturePort();
    const packageDir = await packageWith();
    expect(await mirrorSessionAttemptProgress({ cwd, key, run: run(), packageDir }, "Dispatching reviewers", { port }))
      .toEqual({ ok: false, reason: "no progress comment to update" });
    await started(cwd, port, "2026-12-16-review-flow-pr-9753-round-2");
    expect(await mirrorSessionAttemptProgress({ cwd, key, run: run({ state: "partial" }), packageDir }, undefined, { port }))
      .toEqual({ ok: false, reason: "the progress comment belongs to another review" });
    expect(await mirrorSessionAttemptProgress({ cwd, key, run: run({ source: "manual" }), packageDir }, undefined, { port }))
      .toEqual({ ok: false, reason: "not a session review" });
    expect(port.writes).toHaveLength(1);
  });
});

describe("finalizeSettledSessionAttempts", () => {
  test("a draft the session host settled reads its review id from the Attempt's package copy", async () => {
    const cwd = await temp();
    const port = createProgressFixturePort();
    await started(cwd, port);
    const root = await temp();
    const settled = run({ state: "partial", phase: "Session review paused", reason: "The session turn ended before review ingest." });
    await mkdir(path.join(root, settled.id, "package"), { recursive: true });
    await writeFile(path.join(root, settled.id, "package", "manifest.json"), JSON.stringify({ reviewId: REVIEW_ID }));
    const results = await finalizeSettledSessionAttempts([{ cwd, key, run: settled }], (id) => path.join(root, id), { port });
    expect(results).toEqual([expect.objectContaining({ ok: true, commentId: 1 })]);
    expect(port.comments.get(1)?.body).toContain("## Keryx review — partial");
  });

  test("the stage line of an ended attempt", () => {
    expect(sessionTerminalStage({ phase: "Session review replaced", reason: "", state: "cancelled" })).toBe("Session review replaced");
    expect(sessionTerminalStage({ phase: "", reason: "x", state: "failed" })).toBe("failed: x");
  });
});

describe("mirrorSessionPackageProgress", () => {
  test("a package that was never registered as a session Attempt is left alone", async () => {
    expect(await mirrorSessionPackageProgress(await packageWith(), "Checking readiness", { port: createProgressFixturePort() }))
      .toEqual({ ok: false, reason: "not a session review package" });
  });
});
