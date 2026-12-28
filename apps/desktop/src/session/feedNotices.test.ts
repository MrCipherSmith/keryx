import { expect, test } from "bun:test";
import type { Item } from "./reducer";
import { feedItems } from "./feedNotices";
import { isRejected, isStoppedSubagentCall, summarizeTools } from "./toolSummary";

type Tool = Extract<Item, { kind: "tool" }>;
const user = (id: number): Item => ({ kind: "user", id, text: "go" });
const note = (id: number, tag: string | null, text: string): Item => ({ kind: "notice", id, level: "warn", text, ...(tag ? { system: { tag } } : {}) });
const tool = (id: number, toolKind: Tool["toolKind"], status: Tool["status"], rawInput?: unknown, output = ""): Tool => ({
  kind: "tool", id, toolCallId: `t${id}`, title: "x", toolKind, status, rawInput, autoApproved: false, startedAt: 0, endedAt: null,
  content: output ? [{ type: "content", content: { type: "text", text: output } }] : [],
});
const texts = (items: Item[]) => items.map((i) => ("text" in i ? i.text : i.kind));

test("a Stop is one line, whatever keryx and the app said about it", () => {
  const items = [
    user(1),
    { kind: "agent", id: 2, text: "part" } as Item,
    note(3, "interrupted output", "Incomplete model output discarded."),
    note(4, "stopped", "Model turn interrupted by user."),
    note(5, "plan", "Turn ending with open plan items (follow-through is off): p1"),
    note(6, null, "Stopped."),
    user(7),
    note(8, "budget", "Close to the limit."),
  ];
  expect(texts(feedItems(items))).toEqual(["go", "part", "Stopped by you", "go", "Close to the limit."]);
});

test("a turn another window ended does not say the user stopped it", () => {
  const items = [user(1), note(2, "stopped", "Model turn stopped: another shell took this session over."), note(3, null, "Stopped.")];
  expect(texts(feedItems(items))).toEqual(["go", "Model turn stopped: another shell took this session over."]);
});

test("output discarded for another reason, and a bare Stopped, keep their notes", () => {
  const items = [user(1), note(2, "interrupted output", "Incomplete model output discarded."), { kind: "agent", id: 3, text: "again" } as Item];
  expect(feedItems(items)).toBe(items);
  const bare = [user(1), note(2, null, "Stopped.")];
  expect(feedItems(bare)).toBe(bare);
});

test("open plan steps are said without keryx's own terms", () => {
  expect(texts(feedItems([user(1), note(2, "plan", "Turn ending with open plan items (follow-through is off): p1, p2")])))
    .toEqual(["go", "The turn ended with unfinished plan steps."]);
});

test("a run of calls is one sentence, and a file read twice is one file", () => {
  const s = summarizeTools([
    tool(1, "read", "completed", { path: "a.ts" }), tool(2, "read", "completed", { path: "a.ts" }), tool(3, "search", "completed", { query: "q" }),
    tool(4, "execute", "completed", { command: "ls" }), tool(5, "execute", "failed", { command: "ls" }, "exit 1"),
    tool(6, "execute", "failed", { command: "rm x" }, "command not approved by the user; not executed"), tool(7, "read", "in_progress", { path: "b.ts" }),
  ]);
  expect(s.text).toBe("Read 1 file, searched, ran 2 commands");
  expect([s.failed, s.rejected, s.active?.id]).toEqual([1, 1, 7]);
});

test("only keryx's own refusal counts as rejected", () => {
  expect(isRejected(tool(1, "edit", "failed", {}, "patch not approved by the user; not executed"))).toBe(true);
  expect(isRejected(tool(1, "execute", "failed", {}, "exit 1\ncommand not approved by the user; not executed"))).toBe(false);
  expect(isRejected(tool(1, "execute", "completed", {}, "command not approved by the user; not executed"))).toBe(false);
});

test("an agent's call that ended with its turn is stopped, not failed; the agent's own text cannot say so", () => {
  expect(isStoppedSubagentCall(tool(1, "other", "failed", {}, "status: Interrupted (the parent turn was stopped)\nsubagent a"))).toBe(true);
  expect(isStoppedSubagentCall(tool(1, "other", "failed", {}, "status: NoProgress (x)\nstatus: Interrupted"))).toBe(false);
  expect(isStoppedSubagentCall(tool(1, "other", "completed", {}, "status: Interrupted"))).toBe(false);
});
