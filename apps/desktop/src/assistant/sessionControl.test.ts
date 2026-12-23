// The project view's half of the assistant's `project_session_ask` and `project_session_stop`: a send marked `ask` or
// `stop` is forwarded to the host as such, and the view answers it from its session without opening anything.

import { describe, expect, test } from "bun:test";
import { NO_REPLY } from "../acp/client";
import { initialState, pendingQueueSend, reducer, type Action, type WindowState } from "../session/reducer";
import { answerSendToProject, ASSISTANT_CLIENT_META, deliverToSession, parseSendToProject, type DeliverySurface, type Forward } from "./sendToProject";
import { deliverySurface, statusOf, type DeliveryHost } from "./useAssistantDeliveries";

describe("answerSendToProject: ask and stop", () => {
  test("an ask goes to the host with its question and no text; a stop with its session and text", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => (calls.push(args), true);
    expect(await answerSendToProject({ project: "/work/app", text: "", ask: true, question: "  what now? " }, 1, forward)).toBe(NO_REPLY);
    expect(await answerSendToProject({ project: "/work/app", text: "lint only", stop: true, projectSessionId: "s-1" }, 2, forward)).toBe(NO_REPLY);
    expect(await answerSendToProject({ project: "/work/app", text: "", stop: true }, 3, forward)).toBe(NO_REPLY);
    expect(calls).toEqual([
      ["/work/app", "", false, 1, undefined, undefined, undefined, { ask: "what now?" }],
      ["/work/app", "lint only", false, 2, undefined, undefined, undefined, { stop: true, projectSessionId: "s-1" }],
      ["/work/app", "", false, 3, undefined, undefined, undefined, { stop: true }],
    ]);
  });

  test("an ask without a question, or a stop naming no session id, is refused without forwarding", () => {
    expect(parseSendToProject({ project: "/p", ask: true })).toEqual({ invalid: "`question` is missing" });
    expect("invalid" in parseSendToProject({ project: "/p", ask: true, question: "x".repeat(4_001) })).toBe(true);
    expect(parseSendToProject({ project: "/p", stop: true, projectSessionId: "a\u0007b" })).toEqual({ invalid: "`projectSessionId` is not a session id" });
  });

  test("the client declares session control at initialize", () => {
    expect(ASSISTANT_CLIENT_META.assistantSessionControl).toBe(true);
  });
});

/** A project window over the real session reducer, with what an ask or a stop uses of it. */
function projectWindow() {
  let w: WindowState = reducer({ ...initialState, phase: "ready" }, { t: "created", sessionId: "s1", show: true });
  const apply = (a: Action) => {
    w = reducer(w, a);
  };
  const sent: string[] = [];
  const asked: Array<[string, string]> = [];
  const interrupts: Array<[string, boolean]> = [];
  const host = (): DeliveryHost => ({
    state: { phase: "ready", sessionId: w.shownId, held: true, replaying: false, opening: false },
    fatal: null,
    newSession: async () => null,
    convs: w.convs,
    marks: { s1: { waiting: false } },
    canStartTurn: (sessionId) => !!w.convs[sessionId]?.held && !w.convs[sessionId]?.busy,
    sendPrompt: (text, sessionId) => {
      if (!sessionId || w.convs[sessionId]?.busy) return false;
      sent.push(text);
      apply({ t: "busy", sessionId, busy: true });
      return true;
    },
    queuePrompt: (text, sessionId) => (apply({ t: "queueAdd", sessionId, text, source: "assistant" }), true),
    queuePaused: (sessionId) => Boolean(w.convs[sessionId]?.queuePaused),
    askSideFor: async (sessionId, question) => (asked.push([sessionId, question]), "It runs the tests."),
    interruptForAssistant: (sessionId, pauseQueue) => {
      interrupts.push([sessionId, pauseQueue]);
      if (pauseQueue && w.convs[sessionId]?.queue.length) apply({ t: "queuePause", sessionId, paused: true });
      apply({ t: "busy", sessionId, busy: false });
      return true;
    },
    queueAssistantFirst: (text, sessionId) => (apply({ t: "queueAdd", sessionId, text, source: "assistant", front: true }), true),
  });
  const surface: DeliverySurface = deliverySurface(host, async () => true);
  const drain = () => {
    const next = w.convs.s1 ? pendingQueueSend(w.convs.s1, false) : null;
    if (next && host().sendPrompt(next.text, "s1")) apply({ t: "queueShift", sessionId: "s1" });
  };
  return { apply, sent, asked, interrupts, surface, drain, host, queue: () => w.convs.s1?.queue.map((q) => q.text), paused: () => Boolean(w.convs.s1?.queuePaused) };
}

describe("an ask (project_session_ask)", () => {
  test("is answered on the Side path with the session's status; nothing is sent or queued", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true, at: Date.now() - 5_000 });
    p.apply({ t: "queueAdd", sessionId: "s1", text: "later" });
    const report = await deliverToSession({ id: 1, text: "", newSession: false, ask: true, question: "what now?" }, p.surface);
    expect(p.asked).toEqual([["s1", "what now?"]]);
    expect(p.sent).toEqual([]);
    expect(p.queue()).toEqual(["later"]);
    if (!("sessionId" in report) || !report.ask || !("answer" in report.ask)) throw new Error("expected an answer");
    expect(report.ask.answer).toBe("It runs the tests.");
    expect(report.ask.status).toMatchObject({ busy: true, queueLength: 1, queuePaused: false, waitingOnCard: false });
    expect(report.ask.status.turnRunningMs).toBeGreaterThan(4_999);
  });

  test("a Side failure is reported with the status; a session not held is refused", async () => {
    const p = projectWindow();
    const failing: DeliverySurface = { ...p.surface, askSide: async () => Promise.reject(new Error("no Side path")) };
    const report = await deliverToSession({ id: 2, text: "", newSession: false, ask: true, question: "hi?" }, failing);
    expect(report).toEqual({ sessionId: "s1", ask: { error: "no Side path", status: { busy: false, queueLength: 0, queuePaused: false, waitingOnCard: false } } });
    const notHeld: DeliverySurface = { ...p.surface, sessionStatus: () => null };
    const refused = await deliverToSession({ id: 3, text: "", newSession: false, ask: true, question: "hi?" }, notHeld);
    expect("error" in refused && refused.error.startsWith("not-ready:")).toBe(true);
  });
});

describe("a stop (project_session_stop)", () => {
  test("is Stop: the turn ends and a queue that holds anything is paused", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    p.apply({ t: "queueAdd", sessionId: "s1", text: "next" });
    const report = await deliverToSession({ id: 4, text: "", newSession: false, stop: true }, p.surface);
    expect(report).toEqual({ sessionId: "s1", stop: { stopped: true, queueLength: 1, queuePaused: true } });
    expect(p.interrupts).toEqual([["s1", true]]);
    expect(p.paused()).toBe(true);
    p.drain();
    expect(p.sent).toEqual([]);
  });

  test("with a text is Send now: the text goes first, the queue is not paused, and it is sent when the turn ends", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    p.apply({ t: "queueAdd", sessionId: "s1", text: "older" });
    const report = await deliverToSession({ id: 5, text: "lint only", newSession: false, stop: true }, p.surface);
    expect(report).toEqual({ sessionId: "s1", queued: true, stop: { stopped: true, queueLength: 2, queuePaused: false } });
    expect(p.interrupts).toEqual([["s1", false]]);
    expect(p.queue()).toEqual(["lint only", "older"]);
    p.drain();
    expect(p.sent).toEqual(["lint only"]);
  });

  // Review r1 M1: the operator's pause holds what they queued; the confirmed text alone goes out.
  test("with a text keeps a queue the operator paused: only the text is sent, the rest keeps waiting", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    p.apply({ t: "queueAdd", sessionId: "s1", text: "held by the operator" });
    p.apply({ t: "queuePause", sessionId: "s1", paused: true });
    const report = await deliverToSession({ id: 9, text: "lint only", newSession: false, stop: true }, p.surface);
    expect(report).toEqual({ sessionId: "s1", queued: true, stop: { stopped: true, queueLength: 2, queuePaused: true } });
    expect(p.paused()).toBe(true);
    p.drain();
    p.apply({ t: "busy", sessionId: "s1", busy: false });
    p.drain();
    p.drain();
    expect(p.sent).toEqual(["lint only"]);
    expect(p.queue()).toEqual(["held by the operator"]);
    expect(p.paused()).toBe(true);
  });

  // Review r1 m2: a stop that cannot happen leaves no text behind to go out later, unwatched.
  test("with a text, a session that cannot be stopped queues nothing", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    const report = await deliverToSession({ id: 10, text: "lint only", newSession: false, stop: true }, { ...p.surface, interrupt: () => false });
    expect("error" in report && report.error.endsWith("nothing was stopped")).toBe(true);
    expect(p.queue()).toEqual([]);
  });

  test("an idle session is not stopped; its text is sent as a send would be", async () => {
    const p = projectWindow();
    expect(await deliverToSession({ id: 6, text: "", newSession: false, stop: true }, p.surface)).toEqual({ sessionId: "s1", stop: { stopped: false, queueLength: 0, queuePaused: false } });
    expect(await deliverToSession({ id: 7, text: "run tests", newSession: false, stop: true }, p.surface)).toEqual({ sessionId: "s1", stop: { stopped: false, queueLength: 0, queuePaused: false } });
    expect(p.interrupts).toEqual([]);
    expect(p.sent).toEqual(["run tests"]);
  });

  test("a session this window does not hold is refused; nothing is stopped", async () => {
    const p = projectWindow();
    const report = await deliverToSession({ id: 8, text: "", newSession: false, stop: true, targetSession: "elsewhere" }, p.surface);
    expect("error" in report && report.error.startsWith("not-ready:")).toBe(true);
    expect(p.interrupts).toEqual([]);
  });
});

describe("statusOf", () => {
  test("names the last tool of the running turn and how long it has run", () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true, at: 1_000 });
    const status = statusOf(p.host(), "s1", 61_000);
    expect(status).toEqual({ busy: true, turnRunningMs: 60_000, queueLength: 0, queuePaused: false, waitingOnCard: false });
    expect(statusOf(p.host(), "nope")).toBeNull();
  });
});
