// Flow 567 (T7, AC6): a child's deadline is paused while the operator is asked, but not without bound. However many
// pauses are reported, the time spent paused is summed and capped; past the cap the child is stopped as on a normal
// timeout, with a reason that names the paused-time cap.

import { expect, test } from "bun:test";
import {
  DEFAULT_SUBAGENT_MAX_PAUSED_MS,
  ENV_SUBAGENT_MAX_PAUSED_MS,
  reviewerDeadline,
  resolveSubagentMaxPausedMs,
  subagentMaxPausedWarning,
  type OperatorWaitSource,
} from "./reviewer-activity";
import { invokeWithBackstop } from "./spawn-subagent-tool";

/** A wait source the test drives by hand. */
function waits(): OperatorWaitSource & { report(waiting: boolean): void } {
  const listeners = new Set<(waiting: boolean) => void>();
  return {
    onWait(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    report(waiting) {
      for (const listener of listeners) listener(waiting);
    },
  };
}

/** Lets real time pass while a pause is open: the deadline measures it, so the test has to let it go by. */
const elapse = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("the paused-time cap defaults to 60 minutes; the env sets it in ms and 0 removes it", () => {
  expect(DEFAULT_SUBAGENT_MAX_PAUSED_MS).toBe(60 * 60_000);
  expect(resolveSubagentMaxPausedMs({})).toBe(DEFAULT_SUBAGENT_MAX_PAUSED_MS);
  for (const value of ["", "later", "-1"]) {
    expect(resolveSubagentMaxPausedMs({ [ENV_SUBAGENT_MAX_PAUSED_MS]: value })).toBe(DEFAULT_SUBAGENT_MAX_PAUSED_MS);
  }
  expect(resolveSubagentMaxPausedMs({ [ENV_SUBAGENT_MAX_PAUSED_MS]: "90000" })).toBe(90_000);
  expect(resolveSubagentMaxPausedMs({ [ENV_SUBAGENT_MAX_PAUSED_MS]: "0" })).toBe(0);
  expect(resolveSubagentMaxPausedMs({ [ENV_SUBAGENT_MAX_PAUSED_MS]: "30m" })).toBe(30 * 60_000);
  for (const value of ["90", "30x"]) {
    expect(resolveSubagentMaxPausedMs({ [ENV_SUBAGENT_MAX_PAUSED_MS]: value })).toBe(DEFAULT_SUBAGENT_MAX_PAUSED_MS);
    expect(subagentMaxPausedWarning({ [ENV_SUBAGENT_MAX_PAUSED_MS]: value })).toContain("is not used");
  }
  for (const value of ["0", "2h", " "]) expect(subagentMaxPausedWarning({ [ENV_SUBAGENT_MAX_PAUSED_MS]: value })).toBeUndefined();
});

test("pauses are summed over every report: short pauses that add up past the cap stop the deadline", async () => {
  const source = waits();
  // The deadline itself (10 s) is never reached; only the paused time can stop it.
  const deadline = reviewerDeadline(10_000, source, undefined, { maxPausedMs: 300 });
  let expired = false;
  void deadline.expired.then(() => { expired = true; });
  try {
    for (let i = 0; i < 2; i += 1) {
      source.report(true);
      await elapse(20);
      source.report(false);
    }
    // Two short pauses are well under the cap: still running.
    expect(expired).toBe(false);
    expect(deadline.cause()).toBeUndefined();
    // A pause that never ends runs out what is left of the cap.
    source.report(true);
    expect(await deadline.expired).toBe("timeout");
    expect(deadline.cause()).toBe("paused-cap");
  } finally {
    deadline.dispose();
  }
});

test("a nested report (question and approval at once) is one pause, not two", async () => {
  const question = waits();
  const approval = waits();
  const deadline = reviewerDeadline(10_000, question, approval, { maxPausedMs: 60 });
  try {
    question.report(true);
    approval.report(true);
    approval.report(false);
    // Still paused on the question: the cap keeps counting and stops it.
    expect(await deadline.expired).toBe("timeout");
    expect(deadline.cause()).toBe("paused-cap");
  } finally {
    deadline.dispose();
  }
});

test("a deadline that runs out on its own says so, not the paused-time cap", async () => {
  const deadline = reviewerDeadline(20, undefined, undefined, { maxPausedMs: 60_000 });
  try {
    expect(await deadline.expired).toBe("timeout");
    expect(deadline.cause()).toBe("deadline");
  } finally {
    deadline.dispose();
  }
});

test("a cap of 0 leaves pauses unbounded", async () => {
  const source = waits();
  const deadline = reviewerDeadline(20, source, undefined, { maxPausedMs: 0 });
  let expired = false;
  void deadline.expired.then(() => { expired = true; });
  try {
    source.report(true);
    await elapse(80);
    expect(expired).toBe(false);
    source.report(false);
    expect(await deadline.expired).toBe("timeout");
    expect(deadline.cause()).toBe("deadline");
  } finally {
    deadline.dispose();
  }
});

test("the spawn backstop stops a child whose pauses outrun the cap, whatever it reported, and names the cap", async () => {
  const source = waits();
  let aborted = false;
  const hang = (_input: Record<string, unknown>, ctx?: { signal?: AbortSignal }) =>
    new Promise<never>(() => {
      ctx?.signal?.addEventListener("abort", () => { aborted = true; });
    });
  // The child keeps reporting a pause, then a resume, then a pause again: each resume would re-extend an uncapped
  // backstop, so without the cap it would outlive its own 10 s deadline indefinitely.
  let waiting = false;
  const flapping = setInterval(() => {
    waiting = !waiting;
    source.report(waiting);
  }, 5);
  try {
    const result = await invokeWithBackstop(hang, { task: "x" }, undefined, 10_000, source, 50);
    expect(result.status).toBe("Timeout");
    expect(result.isError).toBe(true);
    expect(result.output).toContain("paused-time cap of 50ms");
    expect(result.output).toContain(ENV_SUBAGENT_MAX_PAUSED_MS);
    expect(aborted).toBe(true);
  } finally {
    clearInterval(flapping);
  }
});

test("the backstop's own timeout keeps its own wording", async () => {
  const hang = () => new Promise<never>(() => {});
  const result = await invokeWithBackstop(hang, { task: "x" }, undefined, 20, undefined, 60_000);
  expect(result.status).toBe("Timeout");
  expect(result.output).toContain("did not return within 20ms");
  expect(result.output).not.toContain("paused-time cap");
});
