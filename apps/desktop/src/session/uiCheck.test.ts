import { expect, test } from "bun:test";
import type { Item } from "./reducer";
import { isUiCheck, UI_CHECK, wantsUiCheck } from "./uiCheck";

type Tool = Extract<Item, { kind: "tool" }>;
const tool = (title: string, rest: Partial<Tool> = {}): Item =>
  ({ kind: "tool", id: 1, toolCallId: "t", title, toolKind: "other", status: "completed", content: [], autoApproved: false, startedAt: 0, endedAt: 1, ...rest });
const edit = (path: string, rest: Partial<Tool> = {}) => tool("edit_file", { toolKind: "edit", rawInput: { path }, ...rest });
const user = { kind: "user", id: 0, text: "x" } as Item;
const run = tool("use_tool", { rawInput: { tool_name: "keryx-panels__browser_run" } });

test("a turn that changed the UI wants the check, once the agent has not looked itself", () => {
  expect(wantsUiCheck([user, edit("src/App.tsx")])).toBe(true);
  expect(wantsUiCheck([user, tool("Write", { content: [{ type: "diff", path: "/p/a.css", oldText: null, newText: "" }] })])).toBe(true);
  const patch = (...files: string[]) => tool("apply_patch", { toolKind: "edit", rawInput: { patch: files.map((f) => `--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+x\n`).join("") } });
  expect(wantsUiCheck([user, patch("src/server.ts", "src/App.tsx")])).toBe(true);
  expect(wantsUiCheck([user, patch("src/server.ts", "src/App.test.tsx")])).toBe(false);
  expect(wantsUiCheck([user, edit("src/App.tsx"), run])).toBe(false);
  expect(wantsUiCheck([user, edit("src/App.tsx"), tool("mcp__keryx-panels__browser_snapshot")])).toBe(false);
  // Changed again after it looked.
  expect(wantsUiCheck([user, run, edit("src/App.tsx")])).toBe(true);
});

test("other turns do not", () => {
  expect(wantsUiCheck([user, edit("src/server.ts"), edit("src/App.test.tsx"), edit("e2e/page.html")])).toBe(false);
  expect(wantsUiCheck([user, edit("src/App.tsx", { status: "failed" })])).toBe(false);
  expect(wantsUiCheck([user, tool("read_file", { toolKind: "read", rawInput: { path: "src/App.tsx" } })])).toBe(false);
  // An earlier turn's change.
  expect(wantsUiCheck([user, edit("src/App.tsx"), user])).toBe(false);
  // Unless the turn after it was only queued behind it.
  expect(wantsUiCheck([user, edit("src/App.tsx"), user], 2)).toBe(true);
  expect(wantsUiCheck([user, edit("src/App.tsx"), user, run], 2)).toBe(false);
  expect(wantsUiCheck([])).toBe(false);
});

test("the check is known by its text", () => {
  expect(isUiCheck([{ type: "text", text: UI_CHECK }])).toBe(true);
  expect(isUiCheck([{ type: "text", text: "hello" }])).toBe(false);
  expect(isUiCheck(undefined)).toBe(false);
});
