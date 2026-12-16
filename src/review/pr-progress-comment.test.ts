import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ProgressCommentThrottle,
  createProgressFixturePort,
  ensurePrProgressComment,
  ensureStartedProgressCommentForReview,
  finalizePrProgressComment,
  finalizeProgressCommentForReview,
  findingsFromCounts,
  guardProgressGitHubRequest,
  parseProgressMarkers,
  prProgressStatePath,
  progressStageLine,
  progressStatusFromDeskFinish,
  readProgressCommentState,
  renderProgressCommentBody,
  renderProgressMarker,
  scrubProgressSnapshot,
  tickPrProgressComment,
  type ProgressSnapshot,
} from "./pr-progress-comment";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempCwd(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-pr-progress-"));
  dirs.push(dir);
  return dir;
}

function snapshot(over: Partial<ProgressSnapshot> = {}): ProgressSnapshot {
  return {
    status: "started",
    stageLabel: "review started",
    findings: [],
    reviewId: "2026-12-15-review-flow-demo",
    headSha: "abcdef0123456789",
    ...over,
  };
}

describe("pr progress comment render + scrub", () => {
  test("heading reflects status; details wrap stage + findings; marker present", () => {
    const scrubbed = scrubProgressSnapshot(
      snapshot({
        status: "in_progress",
        stageLabel: "reviewing logic (wave 2 of 3)",
        findings: [
          { severity: "major", summary: "missing null check on reply path" },
          { severity: "minor", summary: "typo in help text" },
        ],
      }),
      { now: () => "2026-12-15T08:00:00.000Z" },
    );
    expect("refuse" in scrubbed).toBe(false);
    if ("refuse" in scrubbed) return;
    const body = renderProgressCommentBody(scrubbed, {
      v: 1,
      repo: "acme/app",
      number: 12,
      reviewId: scrubbed.reviewId,
    });
    expect(body).toContain("## Keryx review — in progress");
    expect(body).toContain("<details>");
    expect(body).toContain("**Stage:** reviewing logic (wave 2 of 3)");
    expect(body).toContain("- major: missing null check on reply path");
    expect(body).toContain("<!-- keryx:progress");
    expect(parseProgressMarkers(body)).toEqual([
      { v: 1, repo: "acme/app", number: 12, reviewId: "2026-12-15-review-flow-demo" },
    ]);
  });

  test("scrub strips or refuses metaproject paths, absolute paths, and package-looking dumps", () => {
    expect(
      scrubProgressSnapshot(
        snapshot({ stageLabel: "reading .metaproject/reviews/foo/bar.json" }),
      ),
    ).toEqual({ refuse: "stage label still contains internal paths" });

    const scrubbed = scrubProgressSnapshot(
      snapshot({
        findings: [
          { severity: "major", summary: "bug in /Users/me/work/sandbox/keryx/src/x.ts" },
          { severity: "minor", summary: "safe public summary" },
          { severity: "info", summary: "see .metaproject/data/secret.json" },
        ],
      }),
    );
    expect("refuse" in scrubbed).toBe(false);
    if ("refuse" in scrubbed) return;
    expect(scrubbed.findings).toEqual([{ severity: "minor", summary: "safe public summary" }]);
    expect(scrubbed.truncated).toBe(2);
  });

  test("marker escaping keeps HTML comments closed", () => {
    const marker = renderProgressMarker({
      v: 1,
      repo: "o/r",
      number: 1,
      reviewId: "id-with-<tag>",
    });
    expect(marker).toContain("\\u003ctag\\u003e");
    expect(marker.startsWith("<!--")).toBe(true);
    expect(marker.endsWith("-->")).toBe(true);
  });
});

describe("pr progress comment state + port", () => {
  test("create persists id; second call PATCHes the same id", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const first = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 7,
      port,
      snapshot: snapshot(),
      now: () => "2026-12-15T08:00:00.000Z",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.created).toBe(true);
    expect(first.commentId).toBe(1);

    const state = await readProgressCommentState(cwd, "acme/app", 7);
    expect(state.commentId).toBe(1);
    expect(JSON.parse(await readFile(prProgressStatePath(cwd, "acme/app", 7), "utf8")).status).toBe("started");

    const second = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 7,
      port,
      snapshot: snapshot({ status: "in_progress", stageLabel: "wave 1" }),
      now: () => "2026-12-15T08:01:00.000Z",
    });
    expect(second).toMatchObject({ ok: true, commentId: 1, created: false });
    expect(port.writes.map((write) => write.method)).toEqual(["POST", "PATCH"]);
    expect(port.writes[1]!.path).toBe("repos/acme/app/issues/comments/1");
  });

  test("missing local state recovers via marker and PATCHes", async () => {
    const cwd = await tempCwd();
    const marker = renderProgressMarker({
      v: 1,
      repo: "acme/app",
      number: 9,
      reviewId: "2026-12-15-review-flow-demo",
    });
    const port = createProgressFixturePort([
      {
        id: 44,
        body: `## Keryx review — started\n\n${marker}\n`,
        html_url: "https://github.com/acme/app/pull/9#issuecomment-44",
      },
    ]);

    const result = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 9,
      port,
      snapshot: snapshot({ status: "in_progress", stageLabel: "recovered" }),
    });
    expect(result).toMatchObject({ ok: true, commentId: 44, created: false });
    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]!.method).toBe("PATCH");
    expect((await readProgressCommentState(cwd, "acme/app", 9)).commentId).toBe(44);
  });

  test("404 on PATCH recreates once", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const created = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 3,
      port,
      snapshot: snapshot(),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    port.comments.delete(created.commentId);

    const again = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 3,
      port,
      snapshot: snapshot({ status: "in_progress", stageLabel: "after delete" }),
    });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.created).toBe(true);
    expect(again.commentId).not.toBe(created.commentId);
    expect(port.writes.map((write) => write.method)).toEqual(["POST", "PATCH", "POST"]);
  });

  test("403 soft-skips without throwing and records a durable skip reason", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort([], { fail: { POST: 403 } });
    const result = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 2,
      port,
      snapshot: snapshot(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("403");
    const state = await readProgressCommentState(cwd, "acme/app", 2);
    expect(state.skipReason).toContain("403");
    expect(port.writes).toHaveLength(1);
    const callsAfterFirst = port.calls.length;

    // Second call must not hammer the API.
    const again = await ensurePrProgressComment({
      cwd,
      repo: "acme/app",
      number: 2,
      port,
      snapshot: snapshot(),
    });
    expect(again.ok).toBe(false);
    expect(port.writes).toHaveLength(1);
    expect(port.calls).toHaveLength(callsAfterFirst);
  });

  test("allow-list refuses GraphQL and deletes", () => {
    expect(() =>
      guardProgressGitHubRequest({ method: "POST", path: "graphql" }),
    ).toThrow(/Refusing/);
    expect(() =>
      guardProgressGitHubRequest({ method: "PATCH", path: "repos/o/r/pulls/1/comments/1" }),
    ).toThrow(/Refusing/);
  });
});

describe("review start hook + throttle", () => {
  test("ensureStartedProgressCommentForReview creates started when connected", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const result = await ensureStartedProgressCommentForReview({
      cwd,
      targetRef: "acme/app#15",
      reviewId: "2026-12-15-review-flow-demo",
      headSha: "abcdef0123456789",
      port,
      githubLogin: async () => "operator",
      resolveRepo: async () => ({ repo: "acme/app", number: 15 }),
    });
    expect(result).toMatchObject({ ok: true, created: true });
    const body = port.comments.get(1)?.body ?? "";
    expect(body).toContain("## Keryx review — started");
    expect(body).toContain("**Stage:** review started");
  });

  test("hook soft-skips when GitHub is not connected", async () => {
    const result = await ensureStartedProgressCommentForReview({
      cwd: await tempCwd(),
      targetRef: "acme/app#1",
      reviewId: "r1",
      port: createProgressFixturePort(),
      githubLogin: async () => null,
    });
    expect(result).toEqual({ ok: false, reason: "GitHub not connected" });
  });

  test("throttle fires on status/stage/terminal and waits on interval", () => {
    let now = 1_000;
    const throttle = new ProgressCommentThrottle(1_000, () => now);
    expect(throttle.shouldUpdate("started", "a")).toEqual({ update: true, reason: "status-change" });
    expect(throttle.shouldUpdate("started", "a")).toEqual({ update: false, reason: "throttled" });
    expect(throttle.shouldUpdate("started", "b")).toEqual({ update: true, reason: "stage-change" });
    now += 1_000;
    expect(throttle.shouldUpdate("started", "b")).toEqual({ update: true, reason: "interval" });
    expect(throttle.shouldUpdate("completed", "b")).toEqual({ update: true, reason: "terminal" });
  });

  test("tick PATCHes in_progress when throttle allows and soft-skips when throttled", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    let now = 1_000;
    const throttle = new ProgressCommentThrottle(5_000, () => now);

    const first = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 21,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "wave 1",
      findings: [{ severity: "major", summary: "null check missing" }],
      port,
      throttle,
      now: () => "2026-12-15T09:00:00.000Z",
    });
    expect(first).toMatchObject({ ok: true, created: true });
    expect(port.comments.get(1)?.body).toContain("## Keryx review — in progress");
    expect(port.comments.get(1)?.body).toContain("**Stage:** wave 1");
    expect(port.comments.get(1)?.body).toContain("- major: null check missing");

    const throttled = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 21,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "wave 1",
      port,
      throttle,
    });
    expect(throttled).toMatchObject({ ok: false, reason: "throttled" });
    expect(port.writes).toHaveLength(1);

    now += 5_000;
    const again = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 21,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "wave 1",
      port,
      throttle,
      now: () => "2026-12-15T09:01:00.000Z",
    });
    expect(again).toMatchObject({ ok: true, created: false, commentId: 1 });
    expect(port.writes.map((write) => write.method)).toEqual(["POST", "PATCH"]);
  });

  test("tick stage change bypasses interval; 404 recreate still works", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const throttle = new ProgressCommentThrottle(60_000, () => 1_000);

    const created = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 22,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "preparing",
      port,
      throttle,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    port.comments.delete(created.commentId);

    const afterDelete = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 22,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "reviewing logic",
      port,
      throttle,
    });
    expect(afterDelete.ok).toBe(true);
    if (!afterDelete.ok) return;
    expect(afterDelete.created).toBe(true);
    expect(afterDelete.commentId).not.toBe(created.commentId);
    expect(port.writes.map((write) => write.method)).toEqual(["POST", "PATCH", "POST"]);
  });

  test("finalize always writes terminal status even while throttle would block ticks", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const throttle = new ProgressCommentThrottle(60_000, () => 1_000);

    await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 30,
      reviewId: "2026-12-15-review-flow-demo",
      stageLabel: "running",
      port,
      throttle,
    });
    expect(
      await tickPrProgressComment({
        cwd,
        repo: "acme/app",
        number: 30,
        reviewId: "2026-12-15-review-flow-demo",
        stageLabel: "running",
        port,
        throttle,
      }),
    ).toMatchObject({ ok: false, reason: "throttled" });

    for (const status of ["completed", "failed", "cancelled"] as const) {
      const portN = createProgressFixturePort();
      const throttleN = new ProgressCommentThrottle(60_000, () => 1_000);
      await ensurePrProgressComment({
        cwd,
        repo: "acme/app",
        number: 40 + ["completed", "failed", "cancelled"].indexOf(status),
        port: portN,
        snapshot: snapshot({ status: "in_progress", stageLabel: "mid" }),
      });
      // Force throttle into a "would block" state.
      throttleN.shouldUpdate("in_progress", "mid");
      expect(throttleN.shouldUpdate("in_progress", "mid").update).toBe(false);

      const result = await finalizePrProgressComment({
        cwd,
        repo: "acme/app",
        number: 40 + ["completed", "failed", "cancelled"].indexOf(status),
        reviewId: "2026-12-15-review-flow-demo",
        status,
        stageLabel: `ended ${status}`,
        findings: findingsFromCounts({ major: 2, minor: 1 }),
        port: portN,
        throttle: throttleN,
        now: () => "2026-12-15T10:00:00.000Z",
      });
      expect(result).toMatchObject({ ok: true, created: false });
      const body = portN.comments.get(1)?.body ?? "";
      expect(body).toContain(`## Keryx review — ${status}`);
      expect(body).toContain(`**Stage:** ended ${status}`);
      expect(body).toContain("- major: 2 major findings");
    }

    const hook = await finalizeProgressCommentForReview({
      cwd,
      targetRef: "acme/app#31",
      reviewId: "2026-12-15-review-flow-demo",
      status: "completed",
      stageLabel: "review complete",
      port,
      throttle,
      resolveRepo: async () => ({ repo: "acme/app", number: 30 }),
    });
    expect(hook).toMatchObject({ ok: true, commentId: 1 });
    expect(port.comments.get(1)?.body).toContain("## Keryx review — completed");
  });

  test("findingsFromCounts and desk finish mapping stay public-safe", () => {
    expect(findingsFromCounts({ blocker: 1, major: 0, minor: 3, info: 2 })).toEqual([
      { severity: "blocker", summary: "1 blocker finding" },
      { severity: "minor", summary: "3 minor findings" },
      { severity: "info", summary: "2 info findings" },
    ]);
    expect(progressStatusFromDeskFinish("completed")).toBe("completed");
    expect(progressStatusFromDeskFinish("cancelled")).toBe("cancelled");
    expect(progressStatusFromDeskFinish("failed")).toBe("failed");
    expect(progressStatusFromDeskFinish("partial")).toBe("partial");
    expect(progressStatusFromDeskFinish("budget")).toBe("failed");
  });

  test("tick soft-skips durable 403 without hammering", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort([], { fail: { POST: 403 } });
    const throttle = new ProgressCommentThrottle(1, () => Date.now());
    const first = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 50,
      reviewId: "r1",
      stageLabel: "go",
      port,
      throttle,
    });
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.reason).toContain("403");
    const calls = port.calls.length;
    const again = await tickPrProgressComment({
      cwd,
      repo: "acme/app",
      number: 50,
      reviewId: "r1",
      stageLabel: "go again",
      port,
      throttle,
    });
    expect(again.ok).toBe(false);
    expect(port.calls).toHaveLength(calls);
  });
});

describe("stage detail, partial and the cross-process throttle", () => {
  test("a changing stage detail is shown but waits for the interval; entering a new stage does not", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    let now = 1_000;
    const throttle = new ProgressCommentThrottle(45_000, () => now);
    const tick = (stageLabel: string, stageDetail?: string) =>
      tickPrProgressComment({
        cwd, repo: "acme/app", number: 60, reviewId: "r-retry", stageLabel,
        ...(stageDetail === undefined ? {} : { stageDetail }), port, throttle,
      });

    expect(await tick("starting")).toMatchObject({ ok: true, created: true });
    // The coordinator starts failing: a new stage key, written at once.
    expect(await tick("starting — coordinator provider failing, retrying", "attempt 1")).toMatchObject({ ok: true });
    expect(port.comments.get(1)?.body).toContain("**Stage:** starting — coordinator provider failing, retrying (attempt 1)");
    // Only the attempt count moves: throttled until the interval passes.
    expect(await tick("starting — coordinator provider failing, retrying", "attempt 2")).toMatchObject({ ok: false, reason: "throttled" });
    now += 45_000;
    expect(await tick("starting — coordinator provider failing, retrying", "attempt 7")).toMatchObject({ ok: true });
    expect(port.comments.get(1)?.body).toContain("(attempt 7)");
    expect(port.writes).toHaveLength(3);
    expect(progressStageLine("starting", "  ")).toBe("starting");
  });

  test("partial is a terminal status with its own heading", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const result = await finalizePrProgressComment({
      cwd, repo: "acme/app", number: 61, reviewId: "r-partial", status: "partial",
      stageLabel: "Session review paused: The session turn ended before review ingest.", port,
    });
    expect(result).toMatchObject({ ok: true, created: true });
    expect(port.comments.get(1)?.body).toContain("## Keryx review — partial");
    expect(new ProgressCommentThrottle().shouldUpdate("partial", "x")).toEqual({ update: true, reason: "terminal" });
  });

  test("updateOnly never creates; onlyOwnReview leaves a newer round's comment alone", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    expect(await ensurePrProgressComment({ cwd, repo: "acme/app", number: 62, port, updateOnly: true, snapshot: snapshot() }))
      .toEqual({ ok: false, reason: "no progress comment to update" });
    expect(port.calls).toHaveLength(0);

    await ensurePrProgressComment({ cwd, repo: "acme/app", number: 62, port, snapshot: snapshot({ reviewId: "round-2" }) });
    expect(await ensurePrProgressComment({
      cwd, repo: "acme/app", number: 62, port, onlyOwnReview: true, updateOnly: true,
      snapshot: snapshot({ reviewId: "round-1", status: "partial", stageLabel: "paused" }),
    })).toEqual({ ok: false, reason: "the progress comment belongs to another review" });
    expect(port.comments.get(1)?.body).toContain("## Keryx review — started");
  });

  test("the persistent throttle holds across calls by stored stage and time; a repeated terminal write is skipped", async () => {
    const cwd = await tempCwd();
    const port = createProgressFixturePort();
    const write = (status: ProgressSnapshot["status"], stageLabel: string, at: string) =>
      ensurePrProgressComment({
        cwd, repo: "acme/app", number: 63, port, persistentThrottleMs: 45_000, now: () => at,
        snapshot: snapshot({ status, stageLabel }),
      });
    expect(await write("in_progress", "Collecting reviewer results", "2026-12-16T06:00:00.000Z")).toMatchObject({ ok: true });
    expect(await write("in_progress", "Collecting reviewer results", "2026-12-16T06:00:30.000Z")).toEqual({ ok: false, reason: "throttled" });
    expect(await write("in_progress", "Consolidating findings", "2026-12-16T06:00:31.000Z")).toMatchObject({ ok: true });
    expect(await write("in_progress", "Consolidating findings", "2026-12-16T06:01:20.000Z")).toMatchObject({ ok: true });
    expect(await write("partial", "paused", "2026-12-16T06:02:00.000Z")).toMatchObject({ ok: true });
    expect(await write("partial", "paused", "2026-12-16T07:02:00.000Z")).toEqual({ ok: false, reason: "throttled" });
    expect(port.writes).toHaveLength(4);
    expect((await readProgressCommentState(cwd, "acme/app", 63)).stageLabel).toBe("paused");
  });
});
