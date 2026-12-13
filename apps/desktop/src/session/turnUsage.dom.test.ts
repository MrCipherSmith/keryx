import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SessionUpdate } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
import { applyUpdates, newConv, type ConvState, type Item } from "./reducer";

// The transcript's module renders Markdown, which needs a DOM to load.
let lastTurn: typeof import("./Transcript").lastTurn;
let turnEnds: typeof import("./Transcript").turnEnds;
beforeAll(async () => {
  registerDom();
  ({ lastTurn, turnEnds } = await import("./Transcript"));
});
afterAll(async () => { await unregisterDom(); });

const usage = (turn: Record<string, number>) =>
  ({ sessionUpdate: "usage_update", used: 1, size: 0, _meta: { keryx: { turn } } }) as unknown as SessionUpdate;
const user = (id: number, text = "q"): Item => ({ kind: "user", id, text });
const agent = (id: number, text: string): Item => ({ kind: "agent", id, text });

test("each turn keeps its own tokens, under the user message it answers, cache counts included", () => {
  let c: ConvState = { ...newConv("s1", { replaying: false }), items: [user(1)], nextId: 2 };
  c = applyUpdates(c, [{ update: usage({ inputTokens: 100, outputTokens: 10 }), at: 5 }]);
  // keryx sends the running sum: the latest one is the turn's.
  c = applyUpdates(c, [{ update: usage({ inputTokens: 250, outputTokens: 15, cacheReadTokens: 120, cacheWriteTokens: 20 }), at: 9 }]);
  expect(c.turnUsage?.[1]).toEqual({ inputTokens: 250, outputTokens: 15, cacheReadTokens: 120, cacheWriteTokens: 20, at: 9 });

  c = { ...c, items: [...c.items, agent(2, "done"), user(3)], nextId: 4 };
  c = applyUpdates(c, [{ update: usage({ inputTokens: 40, outputTokens: 4 }), at: 20 }]);
  expect(c.turnUsage?.[1]?.inputTokens).toBe(250);
  // An older keryx reports no cache: the counts are absent, not zero.
  expect(c.turnUsage?.[3]).toEqual({ inputTokens: 40, outputTokens: 4, at: 20 });
});

test("a replayed session records no turn tokens", () => {
  const c = applyUpdates({ ...newConv("s1", { replaying: true }), items: [user(1)], nextId: 2 },
    [{ update: usage({ inputTokens: 1, outputTokens: 1 }), at: 1 }]);
  expect(c.turnUsage).toBeUndefined();
});

const block = (type: string, id: number, extra: Record<string, unknown> = {}) => ({ type, item: { id, ...extra }, ...extra });

test("a turn ends on its last agent block; its reply is what came after the last tool call", () => {
  const blocks = [
    block("user", 1, { text: "fix it" }),
    { ...block("agent", 2, { text: "Looking." }), first: true },
    { type: "tools", items: [{ id: 3 }], first: false },
    block("agent", 4, { text: "Fixed the test." }),
    block("notice", 5),
    block("user", 6, { text: "thanks" }),
    { ...block("agent", 7, { text: "You're welcome." }), first: true },
  ];
  const ends = turnEnds(blocks, false);
  expect([...ends.keys()]).toEqual([3, 6]);
  expect(ends.get(3)).toEqual({ key: 2, openerId: 1, reply: "Fixed the test." });
  expect(ends.get(6)).toEqual({ key: 7, openerId: 6, reply: "You're welcome." });
  // The turn still being written has no row yet.
  expect([...turnEnds(blocks, true).keys()]).toEqual([3]);
});

test("a turn that ended on a tool call has nothing to read, and a new turn without a user message keeps the last opener", () => {
  const blocks = [
    block("user", 1),
    { type: "tools", items: [{ id: 2 }], first: true },
    block("terminalRun", 3),
    { ...block("agent", 4, { text: "The run passed." }), first: true },
  ];
  const ends = turnEnds(blocks, false);
  expect(ends.get(1)).toEqual({ key: 2, openerId: 1, reply: null });
  expect(ends.get(3)).toEqual({ key: 4, openerId: 1, reply: "The run passed." });
});

test("the newest finished turn comes from the items", () => {
  expect(lastTurn([user(1), agent(2, "One."), user(3), agent(4, "Two.")])).toEqual({ key: 4, openerId: 3, reply: "Two." });
  expect(lastTurn([])).toBeNull();
});
