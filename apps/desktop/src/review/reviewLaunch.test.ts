import { expect, test } from "bun:test";
import { launchDeadline, REVIEW_LAUNCH_STARTING, ReviewLaunches, reviewLaunchTimeoutMessage } from "./reviewLaunch";

function manualTimers() {
  const pending = new Map<number, () => void>();
  let next = 0;
  return {
    timers: {
      set: (run: () => void) => { pending.set(++next, run); return next; },
      clear: (handle: unknown) => { pending.delete(handle as number); },
    },
    fire: () => { for (const [id, run] of [...pending]) { pending.delete(id); run(); } },
    pending,
  };
}

test("a reservation blocks a second launch of the same pull request only while the first is in flight", () => {
  const launches = new ReviewLaunches();
  const release = launches.begin("pr-1");
  expect(() => launches.begin("pr-1")).toThrow(REVIEW_LAUNCH_STARTING);
  // Another pull request or account is its own scope.
  launches.begin("pr-2")();
  release();
  expect(launches.starting("pr-1")).toBe(false);
  // A finished launch leaves nothing behind: the next launch reserves again.
  const again = launches.begin("pr-1");
  expect(launches.starting("pr-1")).toBe(true);
  again();
});

test("a release is idempotent: an early release after acceptance and the final cleanup do not free a later launch", () => {
  const launches = new ReviewLaunches();
  const first = launches.begin("pr-1");
  first();
  const second = launches.begin("pr-1");
  first();
  expect(launches.starting("pr-1")).toBe(true);
  second();
  expect(launches.starting("pr-1")).toBe(false);
});

test("a hung launch step fails with the timeout message, and a late step can no longer send the turn", async () => {
  const { timers, fire } = manualTimers();
  const deadline = launchDeadline(60_000, timers);
  const hung = new Promise<string>(() => {});
  const step = deadline.step(hung);
  expect(deadline.expired).toBe(false);
  deadline.check();
  fire();
  let message = "";
  try { await step; } catch (error) { message = (error as Error).message; }
  expect(message).toBe(reviewLaunchTimeoutMessage(60_000));
  expect(message).toContain("timed out after 60 seconds");
  expect(deadline.expired).toBe(true);
  expect(() => deadline.check()).toThrow("timed out");
});

test("a step that answers in time resolves, and disposing the deadline clears its timer", async () => {
  const { timers, pending } = manualTimers();
  const deadline = launchDeadline(60_000, timers);
  expect(await deadline.step(Promise.resolve("ok"))).toBe("ok");
  let refused = "";
  try { await deadline.step(Promise.reject(new Error("refused"))); } catch (error) { refused = (error as Error).message; }
  expect(refused).toBe("refused");
  expect(pending.size).toBe(1);
  deadline.dispose();
  expect(pending.size).toBe(0);
  expect(deadline.expired).toBe(false);
});
