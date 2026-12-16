// KER-18 on continue: a turn end settles the session's draft and finalizes its PR progress comment as paused; the
// operator's continue puts the draft back to running, and the comment must follow it back to in progress.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DeskRunStore } from "../desk-run-store";
import type { DeskRun } from "../desk-run-types";
import { resumeSessionReview, type SettledSessionFinalizer } from "./service";

const SESSION = "7e3d06ec-76b0-4a08-8110-188a51944032";
const key = { repo: "org/repo", repositoryId: "gid", viewer: "user", number: 12 };
const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
let data: string;
let previous: string | undefined;

beforeEach(() => {
  data = mkdtempSync(path.join(tmpdir(), "keryx-resume-progress-"));
  previous = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = data;
});

afterEach(() => {
  if (previous === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = previous;
  rmSync(data, { recursive: true, force: true });
});

function pausedDraft(id: string): void {
  const store = new DeskRunStore();
  try {
    const run: DeskRun = {
      id, source: "session", sessionId: SESSION, scope: "review-autonomous/fixed-pr/v2", ...revision, state: "running",
      phase: "Session review in progress", reason: "Review started in an agent session.",
      createdAt: "2026-12-16T07:23:00.000Z", startedAt: "2026-12-16T07:23:00.000Z", finishedAt: null, result: null,
    };
    store.recordSession("/project", key, run);
    store.settleSessionDrafts("/project", SESSION);
  } finally {
    store.close();
  }
}

test("a resumed draft is handed to the progress mirror as running, in the background", async () => {
  pausedDraft("44444444-4444-4444-8444-444444444444");
  const mirrored: Array<{ id: string; state: string; directory: string }> = [];
  const mirror: SettledSessionFinalizer = async (attempts, directory) => {
    for (const attempt of attempts) mirrored.push({ id: attempt.run.id, state: attempt.run.state, directory: directory(attempt.run.id) });
  };
  const result = await resumeSessionReview("/project", SESSION, { reviewId: "org-repo-12-user", ...revision }, () => true, undefined, mirror);
  await result.progress;
  expect(result.drafts).toEqual(["44444444-4444-4444-8444-444444444444"]);
  expect(mirrored).toEqual([{ id: "44444444-4444-4444-8444-444444444444", state: "running", directory: expect.stringContaining("attempts") }]);
});

test("nothing resumed, nothing mirrored; a failing mirror never rejects", async () => {
  let calls = 0;
  const idle = await resumeSessionReview("/project", SESSION, { reviewId: "org-repo-12-user", ...revision }, () => true, undefined, async () => { calls += 1; });
  await idle.progress;
  expect(calls).toBe(0);

  pausedDraft("55555555-5555-4555-8555-555555555555");
  const failing = await resumeSessionReview("/project", SESSION, { reviewId: "org-repo-12-user", ...revision }, () => true, undefined,
    async () => { throw new Error("GitHub is down"); });
  await expect(failing.progress).resolves.toBeUndefined();
});
