import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import {
  readReviewCheckoutsEntry, readReviewCheckoutsLast, readReviewCheckoutsUnfinished, reviewCheckoutsDataDir, reviewCheckoutsEntryPath,
  reviewCheckoutsLastPath, runReviewCheckoutsPass,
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

const claims = (): string[] => readdirSync(reviewCheckoutsDataDir(root)).filter(name => name.startsWith("claim-")).sort();

test("a day whose claimant died with no result is run again by a later process, once; a live claimant is left alone", async () => {
  await scheduleReviewCheckouts(root, {}, clock);
  const claim = path.join(reviewCheckoutsDataDir(root), "claim-2026-12-07");
  const dead = `${JSON.stringify({ pid: 999_999, host: hostname(), claimedAt: "2026-12-07T09:00:00.000Z" })}\n`;
  writeFileSync(claim, dead);
  expect(await readReviewCheckoutsUnfinished(root, clock)).toEqual({ day: "2026-12-07", retried: false, pid: 999_999, host: hostname(), claimedAt: "2026-12-07T09:00:00.000Z" });

  // The claimant is alive (another serve is in the middle of the pass): nothing to do.
  expect((await runReviewCheckoutsPass(deps({ pidAlive: () => true })))[0]?.action).toBe("waiting");
  expect(sweeps).toEqual([]);

  expect((await runReviewCheckoutsPass(deps({ pidAlive: () => false })))[0]?.action).toBe("ran");
  expect(notices).toEqual([`review checkouts of ${root}: today's earlier pass did not finish; running it again`, `review checkouts of ${root}: removed 2`]);
  expect(claims()).toEqual(["claim-2026-12-07", "claim-2026-12-07.retry"]);
  expect(await readReviewCheckoutsUnfinished(root, clock)).toBeUndefined();

  // The retry died too: the day is not taken a third time.
  rmSync(reviewCheckoutsLastPath(root));
  writeFileSync(claim, dead);
  expect((await runReviewCheckoutsPass(deps({ pidAlive: () => false })))[0]?.action).toBe("waiting");
  expect(sweeps).toHaveLength(1);
  expect((await readReviewCheckoutsUnfinished(root, clock))?.retried).toBe(true);

  // A claim that names no process is never taken over. Nor is one from another machine, or one that names no
  // machine: a process id says nothing about a process somewhere else.
  rmSync(`${claim}.retry`);
  for (const other of ["{}", JSON.stringify({ pid: 999_999, host: "another-machine" }), JSON.stringify({ pid: 999_999 })]) {
    writeFileSync(claim, `${other}\n`);
    expect((await runReviewCheckoutsPass(deps({ pidAlive: () => false })))[0]?.action).toBe("waiting");
  }
  expect(sweeps).toHaveLength(1);
  expect(existsSync(`${claim}.retry`)).toBe(false);
});

test("a pass cut short because serve is stopping gives the day back, and the next serve runs the rest", async () => {
  await scheduleReviewCheckouts(root, {}, clock);
  const stopping = new AbortController();
  const cut = await runReviewCheckoutsPass(deps({
    roots: () => [root, path.join(root, "never-reached")],
    signal: stopping.signal,
    sweep: async (_root, _entry, signal) => { stopping.abort(); return { removed: signal?.aborted === true ? 1 : 2, kept: 0, failed: 0 }; },
  }));
  expect(cut).toEqual([{ root, action: "stopped", day: "2026-12-07" }]);
  expect(notices).toEqual([`review checkouts of ${root}: stopped after removing 1; the next keryx serve runs the rest`]);
  expect(claims()).toEqual([]);
  expect(await readReviewCheckoutsLast(root)).toBeUndefined();

  expect((await runReviewCheckoutsPass(deps()))[0]?.action).toBe("ran");
});
