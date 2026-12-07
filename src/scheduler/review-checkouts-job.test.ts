import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  readReviewCheckoutsEntry, readReviewCheckoutsLast, reviewCheckoutsEntryPath, runReviewCheckoutsPass,
  scheduleReviewCheckouts, unscheduleReviewCheckouts, type ReviewCheckoutsEntry, type ReviewCheckoutsJobDeps,
} from "./review-checkouts-job";

let root: string;
let clock: Date;
let sweeps: Array<{ root: string; entry: ReviewCheckoutsEntry }>;
let notices: string[];

function deps(overrides: Partial<ReviewCheckoutsJobDeps> = {}): ReviewCheckoutsJobDeps {
  return {
    roots: () => [root, root],
    sweep: async (swept, entry) => { sweeps.push({ root: swept, entry }); return { removed: 2, kept: 1, failed: 0 }; },
    entryTrusted: async () => true,
    now: () => clock,
    onNotice: message => { notices.push(message); },
    ...overrides,
  };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "review-checkouts-job-"));
  clock = new Date("2026-12-07T10:00:00Z");
  sweeps = [];
  notices = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a project without an entry is never swept; a scheduled one is swept once per UTC day, across passes", async () => {
  expect(await runReviewCheckoutsPass(deps())).toEqual([]);
  expect(sweeps).toEqual([]);

  expect(await scheduleReviewCheckouts(root, { idleDays: 7 }, clock)).toEqual({ created: true });
  expect(await runReviewCheckoutsPass(deps())).toEqual([{ root, action: "ran", day: "2026-12-07" }]);
  expect(sweeps.map(swept => swept.entry.idleDays)).toEqual([7]);
  expect(notices).toEqual([`review checkouts of ${root}: removed 2`]);
  expect(await readReviewCheckoutsLast(root)).toEqual({ version: 1, day: "2026-12-07", ok: true, removed: 2, kept: 1, failed: 0 });

  // Later the same day, and from a second process: the day is taken.
  clock = new Date("2026-12-07T23:59:00Z");
  expect(await runReviewCheckoutsPass(deps())).toEqual([{ root, action: "waiting", day: "2026-12-07" }]);
  expect(sweeps).toHaveLength(1);

  clock = new Date("2026-12-08T00:01:00Z");
  expect((await runReviewCheckoutsPass(deps()))[0]?.action).toBe("ran");
  expect(sweeps).toHaveLength(2);
});

test("an entry git tracks, or one whose check throws, is not believed", async () => {
  await scheduleReviewCheckouts(root, {}, clock);
  expect(await runReviewCheckoutsPass(deps({ entryTrusted: async () => false }))).toEqual([]);
  expect(await runReviewCheckoutsPass(deps({ entryTrusted: async () => { throw new Error("git missing"); } }))).toEqual([]);
  expect(sweeps).toEqual([]);
});

test("a pass that throws, runs past its deadline or leaves a checkout is recorded as failed and not retried that day", async () => {
  await scheduleReviewCheckouts(root, {}, clock);
  const thrown = await runReviewCheckoutsPass(deps({ sweep: async () => { throw new Error("disk gone"); } }));
  expect(thrown).toEqual([{ root, action: "failed", day: "2026-12-07", detail: "disk gone" }]);
  expect(notices).toEqual([`review checkouts of ${root} not removed: disk gone`]);
  expect(await readReviewCheckoutsLast(root)).toEqual({ version: 1, day: "2026-12-07", ok: false, reason: "disk gone" });
  expect((await runReviewCheckoutsPass(deps()))[0]?.action).toBe("waiting");

  clock = new Date("2026-12-08T10:00:00Z");
  const late = await runReviewCheckoutsPass(deps({ sweep: () => new Promise(() => undefined), deadlineMs: 5 }));
  expect(late[0]?.detail).toBe("removal did not finish within 1 s");

  clock = new Date("2026-12-09T10:00:00Z");
  const partial = await runReviewCheckoutsPass(deps({ sweep: async () => ({ removed: 1, kept: 0, failed: 2 }) }));
  expect(partial[0]).toEqual({ root, action: "failed", day: "2026-12-09", detail: "2 checkouts could not be removed" });
});

test("scheduling again replaces the idle limit, a malformed limit is dropped, and unscheduling removes entry and state", async () => {
  await scheduleReviewCheckouts(root, { idleDays: 7 }, clock);
  expect(await scheduleReviewCheckouts(root, {}, new Date("2026-12-08T00:00:00Z"))).toEqual({ created: false });
  expect(await readReviewCheckoutsEntry(root)).toEqual({ version: 1, every: "daily", createdAt: clock.toISOString() });

  writeFileSync(reviewCheckoutsEntryPath(root), JSON.stringify({ every: "daily", createdAt: clock.toISOString(), idleDays: 0.5 }));
  expect((await readReviewCheckoutsEntry(root))?.idleDays).toBeUndefined();

  await runReviewCheckoutsPass(deps());
  expect(await unscheduleReviewCheckouts(root)).toEqual({ removed: true });
  expect(existsSync(reviewCheckoutsEntryPath(root))).toBe(false);
  expect(await readReviewCheckoutsLast(root)).toBeUndefined();
  expect(await unscheduleReviewCheckouts(root)).toEqual({ removed: false });
  // The claim went with the entry: scheduling again the same day runs a pass.
  await scheduleReviewCheckouts(root, {}, clock);
  expect((await runReviewCheckoutsPass(deps()))[0]?.action).toBe("ran");
});
