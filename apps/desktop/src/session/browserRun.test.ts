import { expect, test } from "bun:test";
import { browserRunReport } from "./browserRun";

const call = (rawOutput: unknown, title = "mcp__keryx-panels__browser_run") =>
  browserRunReport({ kind: "tool", id: 1, toolCallId: "c", title, toolKind: "other", status: "completed", content: [], rawOutput, autoApproved: false, startedAt: 0, endedAt: 1 });

test("a passed test: its steps, time and video, whatever the page says", () => {
  const report = call([
    "PASSED: 2 steps in 3210 ms",
    "1 ok navigate http://localhost:3000/ (900 ms)",
    "2 ok expect: text \"Saved\" (12 ms)",
    "the page now:",
    "FAILED at step 1 of 9 after 1 ms",
    "console errors:",
    "video of the run for the user: /p/.keryx/browser/recordings/run-fake-tab-1.mp4 (1.0 s, 1 KB)",
    "video of the run for the user: /p/.keryx/browser/recordings/run-a-tab-1.mp4 (3.3 s, 98 KB)",
    "now {}",
  ].join("\n"));
  expect(report).toEqual({ outcome: "passed", steps: 2, ms: 3210, end: null, pageErrors: false, video: "/p/.keryx/browser/recordings/run-a-tab-1.mp4", screenshot: null });
});

test("a failed test says where and why, and that the page had errors", () => {
  const report = call([
    "FAILED at step 2 of 3 after 5100 ms; the steps after it were not done",
    "1 ok fill label \"Email\" with \"a\" (20 ms)",
    "2 FAILED click button \"Save\" (5000 ms): button \"Save\" is covered by div#veil",
    "console errors:",
    "boom",
    "nothing changed on the page",
    "screenshot of the failure: /p/.keryx/browser/screenshots/tab-1-x.png",
  ].join("\n"));
  expect(report?.outcome).toBe("failed");
  expect(report?.end).toEqual({ step: 2, text: "click button \"Save\" (5000 ms): button \"Save\" is covered by div#veil" });
  expect(report?.pageErrors).toBe(true);
  expect(report?.screenshot).toBe("/p/.keryx/browser/screenshots/tab-1-x.png");
});

test("a test the user stopped", () => {
  const report = call("STOPPED by the user at step 1 of 4 after 800 ms. Do not run it again by yourself: ask the user how to go on.\n1 STOPPED navigate http://localhost:1/ (800 ms): The user stopped it; nothing more was done");
  expect(report?.outcome).toBe("stopped");
  expect(report?.end?.step).toBe(1);
});

test("other calls, and a run that never began, have no report", () => {
  expect(call("PASSED: 2 steps in 1 ms", "shell_exec")).toBeNull();
  expect(call("PASSED: 2 steps in 1 ms", "my_browser_running")).toBeNull();
  expect(call("steps: missing field")).toBeNull();
  expect(call(undefined)).toBeNull();
});
