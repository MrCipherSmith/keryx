// The reply that goes back to the assistant (`watchedTurnOutcome`): the turn a delivered text starts is followed through
// the project view's own session state, as the real reducer builds it, until it ends.

import { expect, test } from "bun:test";
import type { SessionUpdate } from "../acp/types";
import { initialState, reducer, type Action, type ConvState, type WindowState } from "../session/reducer";
import { PROJECT_REPLY_TEXT_MAX, watchedTurnOutcome, type ReplyWatch } from "./sendToProject";

const SID = "s-1";
const TEXT = "list the open review requests";

function run(actions: Action[], state: WindowState = initialState): WindowState {
  return actions.reduce(reducer, state);
}

const update = (u: Record<string, unknown>): Action => ({ t: "updates", updates: [{ sessionId: SID, at: 1, update: u as unknown as SessionUpdate }] });
const say = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const tool = (id: string) => update({ sessionUpdate: "tool_call", toolCallId: id, title: "shell_exec", kind: "execute", status: "completed" });
const sent = (text = TEXT): Action[] => [
  { t: "userSent", sessionId: SID, sendId: 1, text, source: "assistant" },
  { t: "busy", sessionId: SID, busy: true, at: 1 },
];
const ended: Action = { t: "busy", sessionId: SID, busy: false };

/** A held session with one earlier exchange in it, and the watch for a text delivered after it. */
function start(): { state: WindowState; watch: ReplyWatch } {
  const state = run([
    { t: "created", sessionId: SID, show: true },
    { t: "userSent", sessionId: SID, sendId: 0, text: TEXT, source: "assistant" },
    say("an older answer"),
  ]);
  return { state, watch: { id: 7, sessionId: SID, text: TEXT, afterId: state.convs[SID]!.nextId } };
}

const conv = (state: WindowState): ConvState => state.convs[SID]!;

test("a running turn is not over; once it ends the reply is the text after its last tool call, never the tool noise or an older answer", () => {
  const { state, watch } = start();
  const running = run([...sent(), say("Looking."), tool("t1"), say("3 open: #12, #14, "), say("#15.")], state);
  expect(watchedTurnOutcome(watch, conv(running))).toBeNull();
  const done = run([ended], running);
  expect(watchedTurnOutcome(watch, conv(done))).toEqual({ sessionId: SID, status: "answered", text: "3 open: #12, #14, #15." });
});

test("a turn that ended on a tool call gives the last thing the session said", () => {
  const { state, watch } = start();
  const done = run([...sent(), say("Checking the PRs."), tool("t1"), ended], state);
  expect(watchedTurnOutcome(watch, conv(done))).toEqual({ sessionId: SID, status: "answered", text: "Checking the PRs." });
});

test("a model call that failed half way and was made again reports the full answer alone, as answered", () => {
  const { state, watch } = start();
  const note = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, _meta: { keryx: { system: true } } });
  const done = run([
    ...sent(), say("Looking."), tool("t1"), say("3 op"),
    note("\n[interrupted output] Incomplete model output discarded; retry starts from the last completed round.\n"),
    note("\n[recovering] Retrying in 2 s.\n"), say("3 open: #12, #14, #15."), ended,
  ], state);
  expect(watchedTurnOutcome(watch, conv(done))).toEqual({ sessionId: SID, status: "answered", text: "3 open: #12, #14, #15." });
});

test("the next turn starting ends the watched one, even while that next turn runs", () => {
  const { state, watch } = start();
  const next = run([...sent(), say("Done."), ended, { t: "userSent", sessionId: SID, sendId: 2, text: "and now?" }, { t: "busy", sessionId: SID, busy: true, at: 2 }], state);
  expect(watchedTurnOutcome(watch, conv(next))).toEqual({ sessionId: SID, status: "answered", text: "Done." });
});

test("a queued text waits; once its turn runs and ends it is reported; taken out of the queue, it is cancelled", () => {
  const { state, watch } = start();
  const queued = run([{ t: "queueAdd", sessionId: SID, text: TEXT, source: "assistant" }], state);
  expect(watchedTurnOutcome(watch, conv(queued))).toBeNull();
  const ran = run([{ t: "queueShift", sessionId: SID }, ...sent(), say("All green."), ended], queued);
  expect(watchedTurnOutcome(watch, conv(ran))).toEqual({ sessionId: SID, status: "answered", text: "All green." });

  const removed = run([{ t: "queueRemove", sessionId: SID, index: 0 }], queued);
  expect(watchedTurnOutcome(watch, conv(removed))).toMatchObject({ status: "cancelled" });
});

test("not rendered yet: a state from before the delivery's own dispatch is not read as a removed text", () => {
  const { state, watch } = start();
  expect(watchedTurnOutcome(watch, conv(state))).toBeNull();
});

test("a failed turn, a stopped one and a refused send come back with their status, never silence", () => {
  const { state, watch } = start();
  const failed = run([...sent(), say("Half way"), { t: "notice", sessionId: SID, level: "error", text: "provider unreachable" }, ended], state);
  expect(watchedTurnOutcome(watch, conv(failed))).toEqual({ sessionId: SID, status: "failed", reason: "provider unreachable", text: "Half way" });

  const stopped = run([...sent(), { t: "notice", sessionId: SID, level: "info", text: "Stopped." }, ended], state);
  expect(watchedTurnOutcome(watch, conv(stopped))).toEqual({ sessionId: SID, status: "cancelled" });

  const refused = run([...sent(), { t: "userSendFailed", sessionId: SID, sendId: 1, busyRefusal: true }, ended], state);
  expect(watchedTurnOutcome(watch, conv(refused))).toMatchObject({ status: "failed" });
});

test("a session the view lost or no longer has ends the watch as closed", () => {
  const { state, watch } = start();
  const released = run([...sent(), say("partial"), { t: "released", sessionId: SID }], state);
  expect(watchedTurnOutcome(watch, conv(released))).toMatchObject({ status: "closed", text: "partial" });
  expect(watchedTurnOutcome(watch, undefined)).toMatchObject({ status: "closed" });
});

test("a long reply is cut to the bound", () => {
  const { state, watch } = start();
  const done = run([...sent(), say("y".repeat(PROJECT_REPLY_TEXT_MAX + 10)), ended], state);
  const report = watchedTurnOutcome(watch, conv(done));
  expect(report?.text?.length).toBe(PROJECT_REPLY_TEXT_MAX);
  expect(report?.text?.endsWith("…")).toBe(true);
});
