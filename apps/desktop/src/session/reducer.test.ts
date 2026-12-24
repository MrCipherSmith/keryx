import { describe, expect, test } from "bun:test";
import type { SessionUpdate } from "../acp/types";
import {
  applyUpdates,
  findTool,
  initialState,
  newConv,
  pendingQueueSend,
  reducer,
  sessionMarks,
  shownView,
  type Action,
  type ConvState,
  type Item,
  type QueuedUpdate,
  type RoutedUpdate,
  type WindowState,
} from "./reducer";
import { hubShareLabel } from "./hubShare";

const u = (x: Record<string, unknown>) => x as unknown as SessionUpdate;
const chunk = (text: string, kind = "agent_message_chunk") => u({ sessionUpdate: kind, content: { type: "text", text } });
const tool = (toolCallId: string, status: string, fresh = false) =>
  u({ sessionUpdate: fresh ? "tool_call" : "tool_call_update", toolCallId, status, title: `t ${toolCallId}` });
const routed = (sessionId: string, update: SessionUpdate, at = 1): RoutedUpdate => ({ sessionId, update, at });
const run = (s: WindowState, ...actions: Action[]) => actions.reduce(reducer, s);
const textOf = (c: ConvState | undefined) => (c?.items ?? []).map((i) => ("text" in i ? i.text : i.kind)).join("|");

const conv: ConvState = newConv("s1", { replaying: false });

/** A window holding s1 (shown) and s2. */
const twoHeld = run(
  { ...initialState, phase: "ready" },
  { t: "created", sessionId: "s1", show: true },
  { t: "created", sessionId: "s2", show: false },
);

test("a stopped session's queue remains paused across a connection reset without pausing another session", () => {
  const stopped = run(twoHeld,
    { t: "queueAdd", sessionId: "s1", text: "first" },
    { t: "queueAdd", sessionId: "s2", text: "second" },
    { t: "queuePause", sessionId: "s1", paused: true },
  );
  expect(pendingQueueSend(stopped.convs.s1!, false)).toBeNull();
  expect(pendingQueueSend(stopped.convs.s2!, false)?.text).toBe("second");
  const reopened = run(stopped,
    { t: "connectionReset" },
    { t: "loadStart", sessionId: "s1" },
    { t: "loadDone", sessionId: "s1", show: true },
  );
  expect(shownView(reopened).queue.map(item => item.text)).toEqual(["first"]);
  expect(pendingQueueSend(reopened.convs.s1!, false)).toBeNull();
  const continued = run(reopened, { t: "queuePause", sessionId: "s1", paused: false });
  expect(pendingQueueSend(continued.convs.s1!, false)?.text).toBe("first");
});

test("tracks a Telegram turn off-screen, ignores a mismatched finish, and clears it on owner loss", () => {
  const event = (phase: string, updateId: number) =>
    u({ sessionUpdate: "_keryx/telegram/turn", source: "telegram", phase, updateId, generation: "generation-a" });
  const start = run(twoHeld, { t: "updates", updates: [
    routed("s2", event("started", 7)), routed("s2", chunk("From Telegram", "user_message_chunk")),
    routed("s2", event("finished", 6)),
  ] });
  expect(sessionMarks(start, new Map()).s2?.busy).toBe(true);
  expect(shownView(start).busy).toBe(false);
  expect(textOf(start.convs.s2)).toBe("From Telegram");
  const end = run(start, { t: "updates", updates: [routed("s2", event("finished", 7))] });
  expect(sessionMarks(end, new Map()).s2?.busy).toBe(false);
  expect(sessionMarks(run(start, { t: "connectionReset" }), new Map()).s2?.busy).toBe(false);
});

test("requires the same session and a Telegram topic URL, and ignores stale status after a notification", () => {
  const update = (sessionId: string, topicUrl: string) => u({
    sessionUpdate: "_keryx/telegram/session", telegram: { sessionId, state: "active", topicUrl },
  });
  const wrongSession = run(twoHeld, { t: "updates", updates: [routed("s1", update("s2", "https://t.me/c/100/4"))] });
  expect(shownView(wrongSession).telegram).toBeUndefined();
  const changed = run(wrongSession, { t: "updates", updates: [routed("s1", update("s1", "https://t.me.evil.example/c/100/4"))] },
    { t: "telegramStatus", sessionId: "s1", previous: null, value: { state: "detached" } });
  expect(shownView(changed).telegram).toEqual({ state: "active" });
});

describe("conversation: batched updates", () => {
  const batch: QueuedUpdate[] = [
    { update: chunk("Hel"), at: 1 },
    { update: chunk("lo"), at: 2 },
    { update: tool("c1", "in_progress", true), at: 3 },
    { update: tool("c1", "completed"), at: 9 },
    { update: chunk("Done"), at: 10 },
    { update: u({ sessionUpdate: "plan", entries: [] }), at: 11 },
  ];

  test("one batch equals the same updates applied one by one", () => {
    const together = applyUpdates(conv, batch);
    let oneByOne = conv;
    for (const q of batch) oneByOne = applyUpdates(oneByOne, [q]);
    expect(together).toEqual(oneByOne);
    expect(together.items.map((i) => i.kind)).toEqual(["agent", "tool", "agent"]);
  });

  test("a batch that changes nothing returns the same conversation", () => {
    const withModes: ConvState = { ...conv, modes: { currentModeId: "ask", availableModes: [] }, title: "T" };
    const noop: QueuedUpdate[] = [
      { update: chunk("you", "user_message_chunk"), at: 1 }, // live user text is added on send
      { update: chunk(""), at: 2 },
      { update: u({ sessionUpdate: "current_mode_update", currentModeId: "ask" }), at: 3 },
      { update: u({ sessionUpdate: "session_info_update" }), at: 4 },
      { update: u({ sessionUpdate: "session_info_update", title: "T" }), at: 5 },
      { update: u({ sessionUpdate: "session_info_update", title: {} }), at: 6 },
      { update: u({ sessionUpdate: "something_new" }), at: 7 },
    ];
    expect(applyUpdates(withModes, noop)).toBe(withModes);
  });

  test("a batch with one real change returns a new conversation", () => {
    expect(applyUpdates(conv, [{ update: chunk(""), at: 1 }, { update: chunk("x"), at: 2 }])).not.toBe(conv);
  });
});

describe("conversation: plan", () => {
  // Shaped as keryx's acpPlanEntries sends it (src/acp/server.ts): the ACP status folds proposed/blocked into
  // pending and skipped into completed, and the real id and status ride in _meta.keryx.
  const acpStatus = (status: string) =>
    status === "in_progress" ? "in_progress" : status === "completed" || status === "skipped" ? "completed" : "pending";
  const plan = (...items: Array<[id: string, status: string, title?: string]>) =>
    u({ sessionUpdate: "plan", entries: items.map(([id, status, title]) => ({
      content: title ?? `step ${id}`, priority: "medium", status: acpStatus(status), _meta: { keryx: { id, status } },
    })) });

  test("the plan's clock starts when a plan arrives and moves only when the plan changes", () => {
    expect(conv.planUpdatedAt).toBeNull();
    const first = applyUpdates(conv, [{ update: plan(["a", "in_progress"], ["b", "pending"]), at: 100 }]);
    expect(first.planUpdatedAt).toBe(100);
    const resent = applyUpdates(first, [{ update: plan(["a", "in_progress"], ["b", "pending"]), at: 500 }]);
    expect(resent.planUpdatedAt).toBe(100);
    const moved = applyUpdates(resent, [{ update: plan(["a", "completed"], ["b", "in_progress"]), at: 900 }]);
    expect(moved.planUpdatedAt).toBe(900);
    expect(moved.plan.map((entry) => entry.status)).toEqual(["completed", "in_progress"]);
    // A re-plan that keeps every status but renames a step is a change too.
    const renamed = applyUpdates(moved, [{ update: plan(["a", "completed"], ["b", "in_progress", "a new title"]), at: 1300 }]);
    expect(renamed.planUpdatedAt).toBe(1300);
  });

  test("writes the ACP status hides still move the clock: blocked, approval of a proposed step, skipped", () => {
    const start = applyUpdates(conv, [{ update: plan(["a", "in_progress"], ["b", "pending"], ["c", "completed"]), at: 100 }]);
    const blocked = applyUpdates(start, [{ update: plan(["a", "in_progress"], ["b", "blocked"], ["c", "completed"]), at: 200 }]);
    expect(blocked.planUpdatedAt).toBe(200);
    const skipped = applyUpdates(blocked, [{ update: plan(["a", "in_progress"], ["b", "blocked"], ["c", "skipped"]), at: 300 }]);
    expect(skipped.planUpdatedAt).toBe(300);
    const proposed = applyUpdates(conv, [{ update: plan(["a", "proposed"]), at: 400 }]);
    const approved = applyUpdates(proposed, [{ update: plan(["a", "pending"]), at: 500 }]);
    expect(approved.planUpdatedAt).toBe(500);
  });

  test("a reload keeps the plan's clock: keryx's re-send of the same plan after a load is not progress", () => {
    const held = run(twoHeld, { t: "updates", updates: [routed("s1", plan(["a", "in_progress"], ["b", "pending"]), 100)] });
    // The re-send can land while the load runs (into the loading conversation) or after it finished.
    const during = run(held,
      { t: "loadStart", sessionId: "s1" },
      { t: "updates", updates: [routed("s1", plan(["a", "in_progress"], ["b", "pending"]), 500)] },
      { t: "loadDone", sessionId: "s1", show: true });
    expect(shownView(during).planUpdatedAt).toBe(100);
    const after = run(held,
      { t: "loadStart", sessionId: "s1" },
      { t: "loadDone", sessionId: "s1", show: true },
      { t: "updates", updates: [routed("s1", plan(["a", "in_progress"], ["b", "pending"]), 500)] });
    expect(shownView(after).planUpdatedAt).toBe(100);
    // A plan that did change while the session reloaded still moves it.
    const changed = run(held,
      { t: "loadStart", sessionId: "s1" },
      { t: "loadDone", sessionId: "s1", show: true },
      { t: "updates", updates: [routed("s1", plan(["a", "completed"], ["b", "in_progress"]), 500)] });
    expect(shownView(changed).planUpdatedAt).toBe(500);
  });

  test("a turn stamps its start when the session turns busy, and the shown view carries the clocks", () => {
    const shown = run(twoHeld, { t: "updates", updates: [routed("s1", plan(["a", "in_progress"]), 42)] });
    expect(shownView(shown).planUpdatedAt).toBe(42);
    expect(shownView(shown).turnStartedAt).toBeNull();
    const busy = run(shown, { t: "busy", sessionId: "s1", busy: true, at: 700 });
    expect(shownView(busy).turnStartedAt).toBe(700);
    // Only the rising edge stamps it; an idle session keeps the last turn's start.
    const again = run(busy, { t: "busy", sessionId: "s1", busy: true, at: 900 }, { t: "busy", sessionId: "s1", busy: false, at: 950 });
    expect(shownView(again).turnStartedAt).toBe(700);
  });
});

describe("conversation: tools", () => {
  test("findTool finds the most recent call with that id", () => {
    const t = (id: number, toolCallId: string): Item => ({
      kind: "tool",
      id,
      toolCallId,
      title: "",
      toolKind: "other",
      status: "pending",
      content: [],
      autoApproved: false,
      startedAt: 0,
      endedAt: null,
    });
    const items: Item[] = [t(1, "a"), t(2, "b"), t(3, "a"), { kind: "agent", id: 4, text: "x" }];
    expect(findTool(items, "a")).toBe(2);
    expect(findTool(items, "zzz")).toBe(-1);
  });

  test("a live completed call gets an end time", () => {
    const s = applyUpdates(conv, [
      { update: tool("c1", "in_progress", true), at: 100 },
      { update: tool("c1", "completed"), at: 350 },
    ]);
    const it = s.items[0] as Extract<Item, { kind: "tool" }>;
    expect(it.startedAt).toBe(100);
    expect(it.endedAt).toBe(350);
  });

  test("a replayed completed call has no end time", () => {
    const s = applyUpdates({ ...conv, replaying: true }, [
      { update: tool("c1", "in_progress", true), at: 100 },
      { update: tool("c1", "completed"), at: 350 },
    ]);
    expect((s.items[0] as Extract<Item, { kind: "tool" }>).endedAt).toBeNull();
  });
});

describe("window: every update is routed by its sessionId", () => {
  test("an update for a session that is not shown lands in its own state", () => {
    const s = run(twoHeld, { t: "updates", updates: [routed("s2", chunk("background")), routed("s1", chunk("front"))] });
    expect(textOf(s.convs.s2)).toBe("background");
    expect(textOf(s.convs.s1)).toBe("front");
    expect(shownView(s).items.map((i) => (i.kind === "agent" ? i.text : ""))).toEqual(["front"]);
  });

  test("an update for a session the window does not have changes nothing", () => {
    expect(run(twoHeld, { t: "updates", updates: [routed("zzz", chunk("x"))] })).toBe(twoHeld);
  });

  test("a released session is not narrated into, but keeps its last state", () => {
    const s = run(twoHeld, { t: "updates", updates: [routed("s2", chunk("before"))] }, { t: "released", sessionId: "s2" });
    expect(s.convs.s2?.held).toBeFalse();
    const after = run(s, { t: "updates", updates: [routed("s2", chunk(" after"))] });
    expect(textOf(after.convs.s2)).toBe("before");
  });

  test("busy, notices and sent text belong to their own session", () => {
    const s = run(
      twoHeld,
      { t: "userSent", sessionId: "s2", text: "hi" },
      { t: "busy", sessionId: "s2", busy: true },
      { t: "notice", sessionId: "s2", level: "info", text: "Stopped." },
    );
    expect(s.convs.s1?.busy).toBeFalse();
    expect(s.convs.s2?.busy).toBeTrue();
    expect(textOf(s.convs.s2)).toBe("hi|Stopped.");
    expect(shownView(s).busy).toBeFalse();
  });
});

describe("window: switching", () => {
  test("showing a held session is local and shows its cached state", () => {
    const withText = run(twoHeld, { t: "updates", updates: [routed("s2", chunk("cached"))] });
    const s = run(withText, { t: "show", sessionId: "s2" });
    expect(s.shownId).toBe("s2");
    expect(s.convs).toBe(withText.convs);
    expect(shownView(s).items.map((i) => (i.kind === "agent" ? i.text : ""))).toEqual(["cached"]);
  });

  test("showing a session the window does not have changes nothing", () => {
    expect(run(twoHeld, { t: "show", sessionId: "zzz" })).toBe(twoHeld);
  });

  test("a replayed message keeps the mark of the side that sent it, for every source the window names and no other", () => {
    const stored = (text: string, source: unknown) => u({ sessionUpdate: "user_message_chunk", content: { type: "text", text }, _meta: { keryx: { source } } });
    const replayed = run(twoHeld, { t: "loadStart", sessionId: "s3" }, { t: "updates", updates: [
      routed("s3", stored("from the phone", "telegram")),
      routed("s3", chunk("an answer")),
      routed("s3", stored("from the Hub", "hub")),
      routed("s3", chunk("an answer")),
      routed("s3", stored("from somewhere this window cannot name", "slack")),
      routed("s3", chunk("an answer")),
      routed("s3", stored("an inherited name is no source", "toString")),
      routed("s3", chunk("an answer")),
      routed("s3", chunk("typed here", "user_message_chunk")),
    ] }, { t: "loadDone", sessionId: "s3", modes: { currentModeId: "ask", availableModes: [] }, show: true });
    const users = shownView(replayed).items.filter((item) => item.kind === "user") as Array<{ text: string; source?: string }>;
    expect(users.map((item) => [item.text, item.source])).toEqual([
      ["from the phone", "telegram"],
      ["from the Hub", "hub"],
      ["from somewhere this window cannot name", undefined],
      ["an inherited name is no source", undefined],
      ["typed here", undefined],
    ]);
  });

  test("two user messages in a row replay as two messages, each under the id keryx gave it", () => {
    const stored = (text: string, messageId: string) => u({ sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
    const replayed = run(twoHeld, { t: "loadStart", sessionId: "s3" }, { t: "updates", updates: [
      routed("s3", stored("never answered", "m1")),
      routed("s3", stored("the next one", "m2")),
    ] }, { t: "loadDone", sessionId: "s3", modes: { currentModeId: "ask", availableModes: [] }, show: true });
    expect(shownView(replayed).items.map((item) => (item.kind === "user" ? item.text : item.kind))).toEqual(["never answered", "the next one"]);
  });

  test("a load replays off screen and is shown only when it lands", () => {
    const loading = run(twoHeld, { t: "loadStart", sessionId: "s3" }, { t: "updates", updates: [routed("s3", chunk("old question", "user_message_chunk"))] });
    expect(loading.shownId).toBe("s1");
    expect(shownView(loading).opening).toBeTrue();
    expect(shownView(loading).loadingIds).toEqual(["s3"]);
    const done = run(loading, { t: "loadDone", sessionId: "s3", modes: { currentModeId: "ask", availableModes: [] }, show: true });
    expect(done.shownId).toBe("s3");
    expect(done.loading).toEqual({});
    expect(done.convs.s3?.replaying).toBeFalse();
    expect(done.convs.s3?.held).toBeTrue();
    expect(textOf(done.convs.s3)).toBe("old question");
    expect(shownView(done).modes?.currentModeId).toBe("ask");
  });

  test("a shorter replay preserves queue IDs when adding and editing later messages", () => {
    const sid = "s1";
    const queued = run(twoHeld,
      { t: "updates", updates: [routed(sid, chunk("before rewind"))] },
      { t: "queueAdd", sessionId: sid, text: "first" },
      { t: "queueAdd", sessionId: sid, text: "second" },
    );
    const reloaded = run(queued,
      { t: "loadStart", sessionId: sid },
      { t: "updates", updates: [routed(sid, chunk("short replay"))] },
      { t: "loadDone", sessionId: sid, show: true },
      { t: "queueAdd", sessionId: sid, text: "third" },
    );
    const id = reloaded.convs.s1!.queue[2]!.id;
    const edited = run(reloaded,
      { t: "queueEdit", sessionId: sid, id, edit: "begin" },
      { t: "queueEdit", sessionId: sid, id, edit: { draft: "updated third" } },
      { t: "queueEdit", sessionId: sid, id, edit: "save" },
    );
    expect(edited.convs.s1!.queue.map(q => q.text)).toEqual(["first", "second", "updated third"]);
    expect(id).toBeGreaterThan(queued.convs.s1!.queue[1]!.id);
  });

  test("a load that fails leaves the view and a released copy as they were", () => {
    const released = run(twoHeld, { t: "updates", updates: [routed("s2", chunk("last"))] }, { t: "released", sessionId: "s2" });
    const s = run(released, { t: "loadStart", sessionId: "s2" }, { t: "loadFailed", sessionId: "s2" });
    expect(s.shownId).toBe("s1");
    expect(s.convs.s2).toBe(released.convs.s2);
    expect(shownView(s).opening).toBeFalse();
  });

  test("reloading a released session replaces its read-only copy", () => {
    const released = run(twoHeld, { t: "updates", updates: [routed("s2", chunk("stale"))] }, { t: "released", sessionId: "s2" });
    const s = run(
      released,
      { t: "loadStart", sessionId: "s2" },
      { t: "updates", updates: [routed("s2", chunk("replayed"))] },
      { t: "loadDone", sessionId: "s2", show: true },
    );
    expect(textOf(s.convs.s2)).toBe("replayed");
    expect(s.convs.s2?.held).toBeTrue();
  });

  test("a new session not meant to be shown is added without taking the screen", () => {
    const s = run(twoHeld, { t: "creating", delta: 1 }, { t: "created", sessionId: "s3", show: false }, { t: "creating", delta: -1 });
    expect(s.shownId).toBe("s1");
    expect(s.convs.s3?.held).toBeTrue();
    expect(shownView(s).opening).toBeFalse();
  });

  test("a lost connection keeps every conversation visible, read-only", () => {
    const s = run(twoHeld, { t: "busy", sessionId: "s1", busy: true }, { t: "loadStart", sessionId: "s3" }, { t: "connectionReset" });
    expect(s.shownId).toBe("s1");
    expect(s.convs.s1?.held).toBeFalse();
    expect(s.convs.s1?.busy).toBeFalse();
    expect(s.loading).toEqual({});
    expect(shownView(s).held).toBeFalse();
    expect(shownView(s).lostReason).toBe("connection");
  });

  test("an idle-cap release and a lost connection are told apart, and a reload clears the reason", () => {
    const released = run(twoHeld, { t: "released", sessionId: "s2" }, { t: "connectionReset" });
    expect(released.convs.s2?.lostReason).toBe("idle-cap");
    expect(released.convs.s1?.lostReason).toBe("connection");
    const back = run(released, { t: "loadStart", sessionId: "s2" }, { t: "loadDone", sessionId: "s2", show: true });
    expect(back.convs.s2?.lostReason).toBeNull();
  });
});

describe("window: sidebar marks", () => {
  test("busy, waiting and released are marked per session", () => {
    const s = run(twoHeld, { t: "busy", sessionId: "s2", busy: true }, { t: "released", sessionId: "s1" });
    const marks = sessionMarks(s, new Map([["s2", "question"]]));
    expect(marks.s1).toEqual({ busy: false, waiting: false, held: false, lostReason: "idle-cap", title: null, running: 0, subagents: [] });
    expect(marks.s2).toEqual({ busy: true, waiting: true, waitingFor: "question", held: true, lostReason: null, title: null, running: 0, subagents: [] });
  });
});

describe("userSendFailed", () => {
  const userOf = (s: WindowState, n = 0) => s.convs.s1!.items.filter((i) => i.kind === "user")[n] as Extract<Item, { kind: "user" }>;

  test("flags the last user item", () => {
    const s = run(twoHeld, { t: "userSent", sessionId: "s1", text: "a" }, { t: "userSendFailed", sessionId: "s1" });
    expect(userOf(s).failed).toBeTrue();
  });

  test("is skipped when agent output follows the user item", () => {
    const s = run(
      twoHeld,
      { t: "userSent", sessionId: "s1", text: "a" },
      { t: "updates", updates: [routed("s1", chunk("reply"))] },
      { t: "userSendFailed", sessionId: "s1" },
    );
    expect(userOf(s).failed).toBeUndefined();
  });

  test("stays when an unrelated message is sent later", () => {
    const s = run(
      twoHeld,
      { t: "userSent", sessionId: "s1", text: "a" },
      { t: "userSendFailed", sessionId: "s1" },
      { t: "userSent", sessionId: "s1", text: "b" },
    );
    expect(userOf(s, 0).failed).toBeTrue();
    expect(userOf(s, 1).failed).toBeUndefined();
  });

  test("an edit that names the failed message clears only that message's flag", () => {
    const sent = run(twoHeld, { t: "userSent", sessionId: "s1", text: "a" });
    const id = userOf(sent, 0).id;
    const s = run(sent, { t: "userSendFailed", sessionId: "s1" }, { t: "userSent", sessionId: "s1", text: "edited a", replaces: id });
    expect(userOf(s, 0).failed).toBeUndefined();
    expect(userOf(s, 1).failed).toBeUndefined();
  });

  test("an edit naming a different message leaves the failed flag", () => {
    const s = run(
      twoHeld,
      { t: "userSent", sessionId: "s1", text: "a" },
      { t: "userSendFailed", sessionId: "s1" },
      { t: "userSent", sessionId: "s1", text: "a", replaces: 999 },
    );
    expect(userOf(s, 0).failed).toBeTrue();
  });

  test("sending the same text again from the composer clears the flag of the failed copy", () => {
    const s = run(
      twoHeld,
      { t: "userSent", sessionId: "s1", text: "a" },
      { t: "userSendFailed", sessionId: "s1" },
      { t: "userSent", sessionId: "s1", text: "a" },
    );
    expect(userOf(s, 0).failed).toBeUndefined();
  });

  test("an itemId flags that item; a missing item changes nothing", () => {
    const sent = run(twoHeld, { t: "userSent", sessionId: "s1", text: "a" });
    const id = userOf(sent).id;
    expect(userOf(run(sent, { t: "userSendFailed", sessionId: "s1", itemId: id })).failed).toBeTrue();
    expect(run(sent, { t: "userSendFailed", sessionId: "s1", itemId: 999 })).toBe(sent);
    expect(run(twoHeld, { t: "userSendFailed", sessionId: "s1" })).toBe(twoHeld);
  });
});

describe("replay: delegate notes kept in the history (spec 3.9.5a)", () => {
  const note = (runId: string, turn: number, text: string) =>
    u({ sessionUpdate: "user_message_chunk", content: { type: "text", text }, _meta: { keryx: { delegateResult: { runId, agentId: "claude-cli", turn, text } } } });
  const loaded = () =>
    run(
      twoHeld,
      { t: "loadStart", sessionId: "s3" },
      { t: "updates", updates: [routed("s3", chunk("go", "user_message_chunk")), routed("s3", note("ext:1", 1, "first")), routed("s3", note("ext:1", 2, "| a |\n|---|\n| 1 |"))] },
      { t: "loadDone", sessionId: "s3", show: false },
    );

  test("each note is a delegate card, not a user bubble", () => {
    const items = loaded().convs.s3!.items;
    expect(items.map((i) => i.kind)).toEqual(["user", "delegate", "delegate"]);
    expect(items[2]).toMatchObject({ kind: "delegate", runId: "ext:1", agentId: "claude-cli", turn: 2, text: "| a |\n|---|\n| 1 |" });
  });

  test("the run is restored as ONE finished external subagent holding the last turn, so the pill counts it", () => {
    const s = loaded();
    const agents = s.convs.s3!.subagents;
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ id: "ext:1", status: "done", detail: "from history", runtime: "external", agentId: "claude-cli" });
    expect(agents[0]!.entries).toEqual([{ kind: "result", text: "| a |\n|---|\n| 1 |" }]);
    expect(sessionMarks(s, new Map()).s3?.subagents).toHaveLength(1);
    expect(sessionMarks(s, new Map()).s3?.running).toBe(0);
  });

  test("a live (not replayed) chunk with the meta changes nothing", () => {
    const s = applyUpdates(conv, [{ update: note("ext:1", 1, "x"), at: 1 }]);
    expect(s).toBe(conv);
  });
});

test("a live reasoning update preserves the model picker and other sessions", () => {
  const model = { id: "model", name: "Model", type: "select", currentValue: "test/m",
    options: [{ value: "test/m", name: "M" }, { value: "test/n", name: "N" }], _meta: { keryx: { reasoningEffort: "low" } } };
  const before = run(twoHeld,
    { t: "config", sessionId: "s1", configOptions: [model] }, { t: "config", sessionId: "s2", configOptions: [model] });
  const after = run(before, { t: "updates", updates: [routed("s2", u({
    sessionUpdate: "session_info_update", title: "Another session", _meta: { keryx: { reasoningEffort: "high" } },
  }))] });
  expect(after.convs.s1).toBe(before.convs.s1);
  expect(after.convs.s2?.title).toBe("Another session");
  const changed = after.convs.s2?.configOptions[0];
  expect(changed?._meta?.keryx?.reasoningEffort).toBe("high");
  expect(changed?.options).toBe(model.options);
  expect(changed?.currentValue).toBe(model.currentValue);
});

describe("Team Hub share", () => {
  const share = (state: string) => u({ sessionUpdate: "_keryx/hub_share", hubShare: { state } });
  const hubTurn = (phase: string, turnId: string) => u({ sessionUpdate: "_keryx/hub_share/turn", phase, turnId });
  const shareOf = (s: WindowState, sessionId: string) => s.convs[sessionId]?.hubShare;
  const said = (s: WindowState, sessionId: string, ...states: string[]) =>
    run(s, { t: "updates", updates: states.map((state) => routed(sessionId, share(state))) });

  test("a session shares nothing until keryx says so, and each state keryx reports is the one shown", () => {
    expect(shownView(twoHeld).hubShare).toBeUndefined();
    for (const state of ["connecting", "shared", "lost", "off"] as const) {
      expect(shownView(said(twoHeld, "s1", "shared", state)).hubShare?.state).toBe(state);
    }
    // lost + a poll that succeeds again → shared.
    expect(shownView(said(twoHeld, "s1", "connecting", "shared", "lost", "shared")).hubShare?.state).toBe("shared");
  });

  test("an unknown state, a malformed update and an unchanged state change nothing", () => {
    const shared = said(twoHeld, "s1", "shared");
    expect(said(shared, "s1", "shared")).toBe(shared);
    expect(said(shared, "s1", "paused")).toBe(shared);
    expect(run(shared, { t: "updates", updates: [routed("s1", u({ sessionUpdate: "_keryx/hub_share" }))] })).toBe(shared);
  });

  test("the state is per session: the shown one never shows another session's share", () => {
    const s = said(twoHeld, "s2", "shared");
    expect(shownView(s).hubShare).toBeUndefined();
    expect(shareOf(s, "s2")?.state).toBe("shared");
    expect(shownView(run(s, { t: "show", sessionId: "s2" })).hubShare?.state).toBe("shared");
    expect(shownView(run(s, { t: "show", sessionId: "s2" }, { t: "show", sessionId: "s1" })).hubShare).toBeUndefined();
  });

  test("a command is pending until answered and never moves the state; its answer is kept only as a failure note", () => {
    const asked = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "on" });
    expect(shareOf(asked, "s1")).toEqual({ state: "off", pending: true, command: "on", note: null });
    const refused = run(asked, { t: "hubShareCommand", sessionId: "s1", pending: false, note: "Not enrolled." });
    expect(shareOf(refused, "s1")).toEqual({ state: "off", pending: false, note: "Not enrolled." });
    expect(shareOf(refused, "s2")).toBeUndefined();
    // The next command clears the note; a share that starts clears it too.
    expect(shareOf(run(refused, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "on" }), "s1")?.note).toBeNull();
    expect(shareOf(said(refused, "s1", "connecting"), "s1")).toEqual({ state: "connecting", pending: false, note: null });
    // An `off` from keryx leaves what the command said.
    expect(shareOf(said(refused, "s1", "off"), "s1")?.note).toBe("Not enrolled.");
    const answered = run(asked, { t: "hubShareCommand", sessionId: "s1", pending: false });
    expect(shareOf(answered, "s1")).toEqual({ state: "off", pending: false, note: null });
  });

  test("a command that timed out stays pending with its note, and dismissing the note leaves it pending", () => {
    const asked = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "on" });
    const timedOut = run(asked, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "on", note: "No answer in time." });
    expect(shareOf(timedOut, "s1")).toEqual({ state: "off", pending: true, command: "on", note: "No answer in time." });
    const dismissed = run(timedOut, { t: "hubShareNoteDismissed", sessionId: "s1" });
    expect(shareOf(dismissed, "s1")).toEqual({ state: "off", pending: true, command: "on", note: null });
    expect(run(dismissed, { t: "hubShareNoteDismissed", sessionId: "s1" })).toBe(dismissed);
    expect(run(twoHeld, { t: "hubShareNoteDismissed", sessionId: "s2" })).toBe(twoHeld);
  });

  test("a held command's backstop frees the switch and leaves the note as the user has it", () => {
    const held = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "off", note: "No answer in time." });
    // Not dismissed: the note still says why the switch was held.
    expect(shareOf(run(held, { t: "hubShareFreed", sessionId: "s1" }), "s1")).toEqual({ state: "off", pending: false, note: "No answer in time." });
    // Dismissed: it does not come back.
    const freed = run(held, { t: "hubShareNoteDismissed", sessionId: "s1" }, { t: "hubShareFreed", sessionId: "s1" });
    expect(shareOf(freed, "s1")).toEqual({ state: "off", pending: false, note: null });
    expect(run(freed, { t: "hubShareFreed", sessionId: "s1" })).toBe(freed);
    expect(run(twoHeld, { t: "hubShareFreed", sessionId: "s2" })).toBe(twoHeld);
  });

  test("a state keryx reports while a command is not over leaves the command's note; with no command it answers the note", () => {
    const shared = said(twoHeld, "s1", "shared");
    const held = run(shared, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "off", note: "No answer in time." });
    expect(shareOf(said(held, "s1", "lost"), "s1")).toEqual({ state: "lost", pending: true, command: "off", note: "No answer in time." });
    const refused = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: false, note: "Not enrolled." });
    expect(shareOf(said(refused, "s1", "shared"), "s1")?.note).toBeNull();
  });

  test("a reload of a held session keeps its pending command and note, with the state keryx re-sent in the load", () => {
    const reload = (s: WindowState, ...resent: string[]) => run(
      resent.length ? said(run(s, { t: "loadStart", sessionId: "s1" }), "s1", ...resent) : run(s, { t: "loadStart", sessionId: "s1" }),
      { t: "loadDone", sessionId: "s1", show: true });
    const shared = said(twoHeld, "s1", "shared");
    const held = run(shared, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "off", note: "No answer in time." });
    expect(shareOf(reload(held, "shared"), "s1")).toEqual({ state: "shared", pending: true, command: "off", note: "No answer in time." });
    // A dismissed note stays dismissed; the command stays pending.
    const dismissed = run(held, { t: "hubShareNoteDismissed", sessionId: "s1" });
    expect(shareOf(reload(dismissed, "shared"), "s1")).toEqual({ state: "shared", pending: true, command: "off", note: null });
    // A refusal's note stays while the share is off, and goes when the replay says a share runs.
    const refused = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: false, note: "Not enrolled." });
    expect(shareOf(reload(refused), "s1")).toEqual({ state: "off", pending: false, note: "Not enrolled." });
    expect(shareOf(reload(refused, "shared"), "s1")).toEqual({ state: "shared", pending: false, note: null });
    // Nothing asked: the replayed state alone, as before.
    expect(shareOf(reload(shared, "shared"), "s1")).toEqual({ state: "shared", pending: false, note: null });
    expect(shareOf(reload(twoHeld), "s1")).toBeUndefined();
    // A release ends the command: the session loaded again starts free.
    expect(shareOf(reload(run(held, { t: "released", sessionId: "s1" })), "s1")).toBeUndefined();
  });

  test("the label with no command pending is the state keryx reported", () => {
    const view = (state: "off" | "connecting" | "shared" | "lost") => hubShareLabel({ state, pending: false, note: null });
    expect(view("off")).toBe("Off");
    expect(view("connecting")).toBe("Connecting…");
    expect(view("shared")).toBe("Shared");
    expect(view("lost")).toBe("Connection lost");
  });

  test("the pending word follows the command's direction, not the state keryx reported before its answer", () => {
    const view = (state: "off" | "connecting" | "shared" | "lost", command: "on" | "off") => hubShareLabel({ state, pending: true, note: null, command });
    // `hub on`: Connecting until keryx reports something else, then that state.
    expect(view("off", "on")).toBe("Connecting…");
    expect(view("connecting", "on")).toBe("Connecting…");
    expect(view("shared", "on")).toBe("Shared");
    expect(view("lost", "on")).toBe("Connection lost");
    // `hub off`: Stopping, whatever has been reported, "off" included.
    for (const state of ["off", "connecting", "shared", "lost"] as const) expect(view(state, "off")).toBe("Stopping…");
    // The direction rides with the pending flag and goes with it.
    const asked = run(twoHeld, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "off" });
    expect(shareOf(asked, "s1")).toEqual({ state: "off", pending: true, command: "off", note: null });
    expect(shareOf(run(asked, { t: "hubShareCommand", sessionId: "s1", pending: false }), "s1")).toEqual({ state: "off", pending: false, note: null });
  });

  test("a released session and a new connection share nothing, and a released session takes no command", () => {
    const shared = run(said(said(twoHeld, "s1", "shared"), "s2", "lost"), { t: "hubShareCommand", sessionId: "s2", pending: true, command: "off" });
    const released = run(shared, { t: "released", sessionId: "s1" });
    expect(shareOf(released, "s1")).toBeUndefined();
    expect(shareOf(released, "s2")?.state).toBe("lost");
    expect(run(released, { t: "hubShareCommand", sessionId: "s1", pending: true, command: "on" })).toBe(released);
    expect(said(released, "s1", "shared")).toBe(released);
    const reset = run(shared, { t: "connectionReset" });
    expect(shareOf(reset, "s1")).toBeUndefined();
    expect(shareOf(reset, "s2")).toBeUndefined();
    // Loaded again on the new connection: off until keryx says otherwise.
    const reloaded = run(reset, { t: "loadStart", sessionId: "s1" }, { t: "loadDone", sessionId: "s1", show: true });
    expect(shownView(reloaded).hubShare).toBeUndefined();
  });

  test("keryx's re-send during a session/load is the loaded session's state", () => {
    const loading = run(twoHeld, { t: "released", sessionId: "s1" }, { t: "loadStart", sessionId: "s1" });
    const done = run(said(loading, "s1", "shared"), { t: "loadDone", sessionId: "s1", show: true });
    expect(shownView(done).hubShare?.state).toBe("shared");
  });

  test("a turn started from the Hub: its message is accepted and marked, the session is busy, then idle", () => {
    const idle = run(twoHeld, { t: "updates", updates: [routed("s1", chunk("typed elsewhere", "user_message_chunk"))] });
    expect(idle).toBe(twoHeld);
    const started = run(twoHeld, { t: "updates", updates: [
      routed("s1", hubTurn("started", "t1"), 5), routed("s1", chunk("From the Hub", "user_message_chunk")), routed("s1", chunk("Reply")),
    ] });
    expect(shownView(started).busy).toBe(true);
    expect(sessionMarks(started, new Map()).s1?.busy).toBe(true);
    expect(sessionMarks(started, new Map()).s2?.busy).toBe(false);
    expect(started.convs.s1?.turnStartedAt).toBe(5);
    expect(started.convs.s1?.items.map((i) => [i.kind, "text" in i ? i.text : "", "source" in i ? i.source : undefined]))
      .toEqual([["user", "From the Hub", "hub"], ["agent", "Reply", undefined]]);
    expect(pendingQueueSend(run(started, { t: "queueAdd", sessionId: "s1", text: "next" }).convs.s1!, false)).toBeNull();
    // Another turn's end is not this one's.
    expect(run(started, { t: "updates", updates: [routed("s1", hubTurn("finished", "t0"))] })).toBe(started);
    const finished = run(started, { t: "updates", updates: [routed("s1", hubTurn("finished", "t1"))] });
    expect(shownView(finished).busy).toBe(false);
    // Idle again: text for the user is the window's own, as before the turn.
    expect(run(finished, { t: "updates", updates: [routed("s1", chunk("late", "user_message_chunk"))] })).toBe(finished);
  });

  test("a line typed elsewhere in the hosted chat starts a message of its own, so the reply does not run on from the last one", () => {
    const line = (text: string) => u({ sessionUpdate: "user_message_chunk", messageId: text, content: { type: "text", text }, _meta: { keryx: { typedElsewhere: true } } });
    const shown = run(twoHeld, { t: "updates", updates: [
      routed("s1", line("first")), routed("s1", chunk("One.")), routed("s1", line("second")), routed("s1", chunk("Two.")),
    ] });
    expect(shown.convs.s1?.items.map((i) => [i.kind, "text" in i ? i.text : ""])).toEqual([["user", "first"], ["agent", "One."], ["user", "second"], ["agent", "Two."]]);
  });

  test("a finished with no started leaves the session idle, and a later turn still runs", () => {
    const orphan = run(twoHeld, { t: "updates", updates: [routed("s1", hubTurn("finished", "t1"))] });
    expect(orphan).toBe(twoHeld);
    expect(run(twoHeld, { t: "updates", updates: [routed("s1", hubTurn("started", ""))] })).toBe(twoHeld);
    const next = run(orphan, { t: "updates", updates: [routed("s1", hubTurn("started", "t2")), routed("s1", hubTurn("finished", "t2"))] });
    expect(shownView(next).busy).toBe(false);
    expect(next.convs.s1?.remoteTurn).toBeNull();
  });

  test("a Hub turn and a Telegram turn do not end each other, and a lost connection ends both", () => {
    const telegram = (phase: string) => u({ sessionUpdate: "_keryx/telegram/turn", source: "telegram", phase, updateId: 1, generation: "g" });
    const hub = run(twoHeld, { t: "updates", updates: [routed("s1", hubTurn("started", "t1")), routed("s1", telegram("finished"))] });
    expect(shownView(hub).busy).toBe(true);
    const tg = run(twoHeld, { t: "updates", updates: [routed("s1", telegram("started")), routed("s1", hubTurn("started", "t1")), routed("s1", hubTurn("finished", "t1"))] });
    expect(tg.convs.s1?.remoteTurn?.source).toBe("telegram");
    expect(shownView(run(hub, { t: "connectionReset" })).busy).toBe(false);
    expect(shownView(run(hub, { t: "released", sessionId: "s1" })).busy).toBe(false);
  });
});

// Flow 542 T10 (review r1 F-024, owner decision 2026-12-16): a text the assistant chat sent to a project's session
// is marked as from the assistant, as it is sent, while it waits in the queue, and when the session is loaded again.
describe("a text the assistant sent carries its mark", () => {
  const users = (s: WindowState, sid: string) =>
    (s.convs[sid]?.items ?? []).filter((item) => item.kind === "user").map((item) => [item.text, (item as { source?: string }).source]);

  test("sent at once: the user row is marked; an operator's row is not", () => {
    const s = run(twoHeld, { t: "userSent", sessionId: "s1", text: "relayed", source: "assistant" }, { t: "userSent", sessionId: "s1", text: "typed" });
    expect(users(s, "s1")).toEqual([["relayed", "assistant"], ["typed", undefined]]);
  });

  test("where its work began waits with it in the queue, and goes when the operator rewords the text", () => {
    const queued = run(twoHeld, { t: "queueAdd", sessionId: "s1", text: "relayed", source: "assistant", workOrigin: "telegram" }, { t: "queueAdd", sessionId: "s1", text: "typed", workOrigin: "telegram" });
    expect(queued.convs.s1?.queue.map((prompt) => prompt.workOrigin)).toEqual(["telegram", undefined]);
    const id = queued.convs.s1!.queue[0]!.id;
    const edited = run(queued, { t: "queueEdit", sessionId: "s1", id, edit: "begin" }, { t: "queueEdit", sessionId: "s1", id, edit: { draft: "reworded" } }, { t: "queueEdit", sessionId: "s1", id, edit: "save" });
    expect(edited.convs.s1?.queue[0]?.workOrigin).toBeUndefined();
  });

  test("queued behind a turn: the queued prompt keeps the mark until it is sent; an edit by the operator drops it", () => {
    const queued = run(twoHeld, { t: "queueAdd", sessionId: "s1", text: "relayed", source: "assistant" }, { t: "queueAdd", sessionId: "s1", text: "typed" });
    expect(queued.convs.s1?.queue.map((prompt) => [prompt.text, prompt.source])).toEqual([["relayed", "assistant"], ["typed", undefined]]);
    const id = queued.convs.s1!.queue[0]!.id;
    const edited = run(queued, { t: "queueEdit", sessionId: "s1", id, edit: "begin" }, { t: "queueEdit", sessionId: "s1", id, edit: { draft: "relayed, reworded" } },
      { t: "queueEdit", sessionId: "s1", id, edit: "save" });
    expect(edited.convs.s1?.queue[0]).toMatchObject({ text: "relayed, reworded" });
    expect(edited.convs.s1?.queue[0]?.source).toBeUndefined();
    // Saved unchanged, it is still the assistant's text.
    const kept = run(queued, { t: "queueEdit", sessionId: "s1", id, edit: "begin" }, { t: "queueEdit", sessionId: "s1", id, edit: "save" });
    expect(kept.convs.s1?.queue[0]?.source).toBe("assistant");
  });

  test("replayed: keryx's stored `source: assistant` marks the row", () => {
    const stored = u({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "relayed" }, _meta: { keryx: { source: "assistant" } } });
    const replayed = run(twoHeld, { t: "loadStart", sessionId: "s3" }, { t: "updates", updates: [routed("s3", stored), routed("s3", chunk("ok"))] },
      { t: "loadDone", sessionId: "s3", modes: { currentModeId: "ask", availableModes: [] }, show: true });
    expect(users(replayed, "s3")).toEqual([["relayed", "assistant"]]);
  });
});
