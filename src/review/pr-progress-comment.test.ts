import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ProgressCommentThrottle,
  createProgressFixturePort,
  ensurePrProgressComment,
  ensureStartedProgressCommentForReview,
  guardProgressGitHubRequest,
  parseProgressMarkers,
  prProgressStatePath,
  readProgressCommentState,
  renderProgressCommentBody,
  renderProgressMarker,
  scrubProgressSnapshot,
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
});
