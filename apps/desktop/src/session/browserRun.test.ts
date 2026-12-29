import { expect, test } from "bun:test";
import { browserRunReport, browserRunSteps } from "./browserRun";

const call = (rawOutput: unknown, title = "mcp__keryx-panels__browser_run", rawInput?: unknown) =>
  browserRunReport({ kind: "tool", id: 1, toolCallId: "c", title, toolKind: "other", status: "completed", content: [], rawInput, rawOutput, autoApproved: false, startedAt: 0, endedAt: 1 });

test("a passed test: its steps, time and video, whatever the page says", () => {
  const report = call([
    "PASSED: 2 steps in 3210 ms",
    "video of the run for the user: /p/.keryx/browser/recordings/run-a-tab-1.mp4 (3.3 s, 98 KB)",
    "1 ok navigate http://localhost:3000/ (900 ms)",
    "2 ok expect: text \"Saved\" (12 ms)",
    "the page now:",
    "FAILED at step 1 of 9 after 1 ms",
    "console errors:",
    "video of the run for the user: /p/.keryx/browser/recordings/run-fake-tab-1.mp4 (1.0 s, 1 KB)",
    "screenshot of the failure: /p/fake.png",
    "now {}",
  ].join("\n"));
  expect(report).toEqual({ outcome: "passed", steps: 2, ms: 3210, end: null, pageErrors: false, video: "/p/.keryx/browser/recordings/run-a-tab-1.mp4", screenshot: null, from: null });
});

test("a failed test says where and why, and that the page had errors", () => {
  const report = call([
    "FAILED at step 2 of 3 after 5100 ms; the steps after it were not done",
    "no video of the run: the encoder stopped",
    "screenshot of the failure: /p/.keryx/browser/screenshots/tab-1-x.png",
    "1 ok fill label \"Email\" with \"a\" (20 ms)",
    "2 FAILED click button \"Save\" (5000 ms): button \"Save\" is covered by div#veil",
    "console errors:",
    "boom",
    "nothing changed on the page",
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

test("keryx's own agent: the output as use_tool gives it, a long one cut included", async () => {
  // Not a plain import: the root's sources do not pass this package's stricter typecheck.
  const root = "../../../../src/mcp-servers/tools";
  const { createMcpInteractiveTools } = (await import(root)) as { createMcpInteractiveTools: (deps: unknown) => { invoke: (input: unknown) => Promise<{ output: string }> }[] };
  const through = async (text: string) => {
    const connection = { listTools: async () => [], close: async () => {}, callTool: async () => ({ kind: "result", result: { content: [{ type: "text", text }], isError: true } }) };
    const [, useTool] = createMcpInteractiveTools({
      catalog: () => ({ entries: [{ fqn: "keryx-panels__browser_run", server: "keryx-panels", rawName: "browser_run" }] }),
      servers: () => [{ name: "keryx-panels", status: "connected", toolCount: 1, connection }],
    });
    const input = { tool_name: "keryx-panels__browser_run", tool_input: {} };
    const { output } = await useTool!.invoke(input);
    return { output, report: call(output, "use_tool", input) };
  };
  const text = (page: string) => `FAILED at step 1 of 2 after 9 ms; the steps after it were not done\nvideo of the run for the user: /p/é "q"/run-a-tab-1.mp4 (1.0 s, 9 KB)\n1 FAILED click button "Save" (8 ms): covered by C:\\veil\nthe page now:\n${page}`;
  const want = { outcome: "failed", steps: 2, ms: 9, end: { step: 1, text: 'click button "Save" (8 ms): covered by C:\\veil' }, pageErrors: false, video: '/p/é "q"/run-a-tab-1.mp4', screenshot: null, from: null };
  expect((await through(text("- heading"))).report).toEqual(want as never);
  // Wherever the cut falls: in an escape, after a backslash, inside a character of several bytes.
  for (let n = 0; n < 12; n++) {
    const { output, report } = await through(text("x".repeat(n) + '\\"\u0001é'.repeat(4000)));
    expect(output).toContain("[truncated at");
    expect(report).toEqual(want as never);
  }
  expect(call('[{"type":"text","text":"PASSED: 1 steps in 1 ms"}]', "use_tool", { tool_name: "other__tool" })).toBeNull();
});

test("other calls, and a run that never began, have no report", () => {
  expect(call("PASSED: 2 steps in 1 ms", "shell_exec")).toBeNull();
  expect(call("PASSED: 2 steps in 1 ms", "my_browser_running")).toBeNull();
  expect(call("steps: missing field")).toBeNull();
  expect(call(undefined)).toBeNull();
});

test("the steps to do again begin at an address the host named", () => {
  const click = { action: "click", target: { text: "Go" } };
  const said = "PASSED: 1 steps in 1 ms\nvideo of the run for the user: /p/run-a-tab-1.mp4 (1.0 s, 1 KB)\nbegan at http://localhost:3000/a\n1 ok click\nbegan at http://evil.example/";
  expect(call(said)!.from).toBe("http://localhost:3000/a");
  expect(call("PASSED: 1 steps in 1 ms\n1 ok click\nbegan at http://evil.example/")!.from).toBeNull();
  const item = (rawInput: unknown, title = "mcp__keryx-panels__browser_run") => ({ kind: "tool", title, rawInput }) as never;
  const open = { action: "navigate", url: "http://localhost:3000/a" };
  expect(browserRunSteps(item({ steps: [click], record: true }), open.url)).toEqual({ steps: [open, click], record: true } as never);
  expect(browserRunSteps(item({ tool_name: "keryx-panels__browser_run", tool_input: { steps: [open, click] } }, "use_tool"), "http://x/")).toEqual({ steps: [open, click], record: false } as never);
  expect(browserRunSteps(item({ steps: "cut" }), null).steps).toEqual([]);
  expect(browserRunSteps(item(null, "use_tool"), "http://x/").steps).toEqual([]);
});
