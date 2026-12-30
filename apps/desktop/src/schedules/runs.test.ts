import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { DesktopScheduleRun } from "../platform/schedules";
import { registerDom, unregisterDom } from "../test/dom";
import { leaveChatText, watchChatText } from "./chatIntent";
import { continuePrompt, costText, groupRuns, hasNewReport, lastTelling, markSeen, runLabel, seenReports, splitReport, taskKey } from "./runs";

beforeAll(registerDom);
afterAll(unregisterDom);
beforeEach(() => localStorage.clear());

const run = (at: string, outcome = "ok", more: Partial<DesktopScheduleRun> = {}): DesktopScheduleRun => ({ id: at, at, outcome, summary: at, ...more });

test("neighbouring checks of one task that found nothing share a line; a report or another task between them does not", () => {
  const runs = [run("9", "skipped-no-work"), run("8", "skipped-no-work"), run("7"), run("6", "skipped-no-work"), run("5", "failed"), run("4", "failed")];
  expect(groupRuns(runs).map((group) => group.runs.length)).toEqual([2, 1, 1, 1, 1]);
  const two = [{ ...run("3", "skipped-no-work"), task: "a" }, { ...run("2", "skipped-no-work"), task: "b" }];
  expect(groupRuns(two, (r) => r.task).length).toBe(2);
});

test("the list shows the last run that said something", () => {
  expect(lastTelling([run("3", "skipped-no-work"), run("2", "no-op"), run("1", "failed")])?.id).toBe("1");
  expect(lastTelling([run("3", "skipped-no-work")])?.id).toBe("3");
  expect(lastTelling([])).toBeUndefined();
});

test("an outcome this version does not know is shown as it is, never as a success", () => {
  expect(runLabel({ outcome: "paused-by-policy" })).toEqual({ tone: "neutral", text: "paused-by-policy" });
  expect(runLabel({ outcome: "failed" }).problem).toBe(true);
});

test("a report is new until it was opened, and a newer one is new again", () => {
  const runs = [run("2026-01-02", "ok", { reportPath: "r2" }), run("2026-01-01", "ok", { reportPath: "r1" })];
  expect(hasNewReport("/p", { name: "a", runs }, seenReports())).toBe(true);
  markSeen(taskKey("/p", "a"), "2026-01-02");
  // Opening an older report does not bring the mark back.
  markSeen(taskKey("/p", "a"), "2026-01-01");
  expect(hasNewReport("/p", { name: "a", runs }, seenReports())).toBe(false);
  expect(hasNewReport("/q", { name: "a", runs }, seenReports())).toBe(true);
  expect(hasNewReport("/p", { name: "a", runs: [run("2026-01-03", "ok", { reportPath: "r3" }), ...runs] }, seenReports())).toBe(true);
});

test("damaged storage does not hide reports", () => {
  localStorage.setItem("keryx.desktop.scheduleReportsSeen", "[1");
  expect(seenReports()).toEqual({});
});

test("a report's own text comes first; a file without the heading is shown whole", () => {
  expect(splitReport("# a\n\n- outcome: ok\n\n## Report\n\nAll green.\n")).toEqual({ facts: "# a\n\n- outcome: ok", body: "All green." });
  expect(splitReport("Just text")).toEqual({ body: "Just text" });
});

test("costs", () => {
  expect([undefined, 0, 0.004, 0.31].map(costText)).toEqual(["", "$0.00", "<$0.01", "$0.31"]);
});

test("the text for another project's chat is taken once, by that project, while it is fresh", () => {
  const taken: string[] = [];
  const text = continuePrompt("daily", ".metaproject/r.md");
  leaveChatText("/a", text);
  watchChatText("/b", (t) => taken.push(`b:${t}`))();
  watchChatText("/a", (t) => taken.push(t))();
  watchChatText("/a", (t) => taken.push(t))();
  expect(taken).toEqual([text]);

  leaveChatText("/a", "undone")();
  localStorage.setItem("keryx.desktop.scheduleChat:/a", JSON.stringify({ text: "old", expires: Date.now() - 1 }));
  watchChatText("/a", (t) => taken.push(t))();
  expect(taken.length).toBe(1);
});
