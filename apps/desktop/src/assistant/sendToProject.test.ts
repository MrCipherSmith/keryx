import { describe, expect, test } from "bun:test";
import { initialState, pendingQueueSend, reducer, type Action, type WindowState } from "../session/reducer";
import {
  answerSendToProject,
  deliverToSession,
  deliveryReadiness,
  parseSendToProject,
  type DeliveryState,
  type DeliverySurface,
  type Forward,
} from "./sendToProject";

describe("answerSendToProject (the assistant chat's side)", () => {
  test("forwards project, text and newSession and returns the host's answer", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return { opened: true, sessionId: "s-7" };
    };
    const answer = await answerSendToProject({ sessionId: "chat", project: "/work/app", text: "run the tests", newSession: true }, forward);
    expect(answer).toEqual({ opened: true, sessionId: "s-7" });
    expect(calls).toEqual([["/work/app", "run the tests", true]]);
    await answerSendToProject({ sessionId: "chat", project: "/work/app", text: "again" }, forward);
    expect(calls[1]).toEqual(["/work/app", "again", false]);
  });

  test("passes the host's refusal through with its reason", async () => {
    const answer = await answerSendToProject({ project: "/gone", text: "x" }, async () => ({ opened: false, reason: "path-missing: /gone is not a folder" }));
    expect(answer).toEqual({ opened: false, reason: "path-missing: /gone is not a folder" });
  });

  test("a host error becomes opened: false naming it, never a rejection", async () => {
    const answer = await answerSendToProject({ project: "/work/app", text: "x" }, async () => {
      throw "The assistant chat is open in another view";
    });
    expect(answer.opened).toBe(false);
    expect(!answer.opened && answer.reason).toBe("open-failed: The assistant chat is open in another view");
  });

  test("invalid params are refused without forwarding", async () => {
    let forwarded = false;
    const forward: Forward = async () => {
      forwarded = true;
      return { opened: true };
    };
    for (const params of [null, [], { text: "x" }, { project: " ", text: "x" }, { project: "/p", text: "" }, { project: "/p", text: "x", newSession: "yes" }]) {
      const answer = await answerSendToProject(params, forward);
      expect(answer.opened).toBe(false);
      expect(!answer.opened && answer.reason.startsWith("invalid: ")).toBe(true);
    }
    expect(forwarded).toBe(false);
    expect(parseSendToProject({ project: "/p", text: "t" })).toEqual({ sessionId: "", project: "/p", text: "t", newSession: false });
  });
});

const ready: DeliveryState = { phase: "ready", sessionId: "s1", held: true, replaying: false, opening: false };

describe("deliveryReadiness (the project's side)", () => {
  test("waits while the session starts, opens or replays", () => {
    expect(deliveryReadiness(ready, null)).toEqual({ kind: "ready" });
    for (const state of [
      { ...ready, phase: "starting" as const },
      { ...ready, opening: true },
      { ...ready, replaying: true },
      { ...ready, sessionId: null },
      { ...ready, held: false },
    ]) expect(deliveryReadiness(state, null)).toEqual({ kind: "wait" });
  });

  test("fails at once when the project's keryx cannot run", () => {
    const fatal = deliveryReadiness({ ...ready, phase: "starting" }, { kind: "noShell" });
    expect(fatal.kind === "failed" && fatal.reason.startsWith("not-ready:")).toBe(true);
    const exited = deliveryReadiness({ ...ready, phase: "exited" }, null);
    expect(exited.kind === "failed" && exited.reason.startsWith("not-ready:")).toBe(true);
  });
});

function surface(overrides: Partial<DeliverySurface> = {}): DeliverySurface & { sent: Array<[string, string]> } {
  const sent: Array<[string, string]> = [];
  return {
    sent,
    shownSessionId: () => "shown",
    newSession: async () => "fresh",
    sendPrompt: (text, sessionId) => {
      sent.push([text, sessionId]);
      return true;
    },
    queuePrompt: () => {
      throw new Error("an idle session is not queued to");
    },
    ...overrides,
  };
}

describe("deliverToSession", () => {
  test("submits the text to the shown session", async () => {
    const s = surface();
    expect(await deliverToSession({ id: 1, text: "hello", newSession: false }, s)).toEqual({ sessionId: "shown" });
    expect(s.sent).toEqual([["hello", "shown"]]);
  });

  test("starts a new session first when asked", async () => {
    const s = surface();
    expect(await deliverToSession({ id: 2, text: "hello", newSession: true }, s)).toEqual({ sessionId: "fresh" });
    expect(s.sent).toEqual([["hello", "fresh"]]);
  });

  test("reports why nothing was sent", async () => {
    const unheld = surface({ sendPrompt: () => false, queuePrompt: () => false });
    const refused = await deliverToSession({ id: 3, text: "hello", newSession: false }, unheld);
    expect("error" in refused && refused.error.startsWith("not-ready:")).toBe(true);

    const noNew = surface({ newSession: async () => null });
    const failed = await deliverToSession({ id: 4, text: "hello", newSession: true }, noNew);
    expect("error" in failed && failed.error.startsWith("not-ready:")).toBe(true);
    expect(noNew.sent).toEqual([]);

    const throwing = surface({ newSession: async () => { throw new Error("leased"); } });
    const thrown = await deliverToSession({ id: 5, text: "hello", newSession: true }, throwing);
    expect("error" in thrown && thrown.error.includes("leased")).toBe(true);

    const none = surface({ shownSessionId: () => null });
    const noSession = await deliverToSession({ id: 6, text: "hello", newSession: false }, none);
    expect("error" in noSession && noSession.error.startsWith("not-ready:")).toBe(true);
    expect(none.sent).toEqual([]);
  });
});

/**
 * A project window over the real session reducer, the one the composer's queue lives in. `drain` is what
 * useAcpSession's arbiter does when a session's turn slot is free: send the front queued prompt, then shift it.
 */
function projectWindow() {
  let w: WindowState = reducer({ ...initialState, phase: "ready" }, { t: "created", sessionId: "s1", show: true });
  const sent: string[] = [];
  const apply = (a: Action) => { w = reducer(w, a); };
  const surface: DeliverySurface = {
    shownSessionId: () => w.shownId,
    newSession: async () => null,
    sendPrompt: (text, sessionId) => {
      const conv = w.convs[sessionId];
      if (!conv?.held || conv.busy) return false;
      sent.push(text);
      apply({ t: "busy", sessionId, busy: true });
      return true;
    },
    queuePrompt: (text, sessionId) => {
      if (!w.convs[sessionId]?.held) return false;
      apply({ t: "queueAdd", sessionId, text });
      return true;
    },
  };
  const drain = () => {
    const conv = w.convs.s1;
    const next = conv ? pendingQueueSend(conv, false) : null;
    if (next && surface.sendPrompt(next.text, "s1")) apply({ t: "queueShift", sessionId: "s1" });
  };
  return { apply, sent, surface, drain, queue: () => w.convs.s1?.queue.map((q) => q.text) };
}

describe("a text for a session running a turn", () => {
  test("is queued, answered at once, and sent when the turn ends", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    expect(await deliverToSession({ id: 7, text: "run the tests", newSession: false }, p.surface)).toEqual({ sessionId: "s1", queued: true });
    expect(p.queue()).toEqual(["run the tests"]);
    p.drain();
    expect(p.sent).toEqual([]);
    p.apply({ t: "busy", sessionId: "s1", busy: false });
    p.drain();
    expect(p.sent).toEqual(["run the tests"]);
  });

  test("is sent once", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    await deliverToSession({ id: 8, text: "once", newSession: false }, p.surface);
    p.apply({ t: "busy", sessionId: "s1", busy: false });
    p.drain();
    p.apply({ t: "busy", sessionId: "s1", busy: false });
    p.drain();
    p.drain();
    expect(p.sent).toEqual(["once"]);
    expect(p.queue()).toEqual([]);
  });

  test("is dropped when its session closes before the turn ends", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    await deliverToSession({ id: 9, text: "never", newSession: false }, p.surface);
    p.apply({ t: "removed", sessionId: "s1" });
    p.drain();
    expect(p.sent).toEqual([]);
    expect(p.queue()).toBeUndefined();
  });

  test("with newSession starts a new session instead of queueing", async () => {
    let queued = false;
    const s = surface({ queuePrompt: () => (queued = true) });
    expect(await deliverToSession({ id: 10, text: "fresh start", newSession: true }, s)).toEqual({ sessionId: "fresh" });
    expect(queued).toBe(false);
    const refusing = surface({ sendPrompt: () => false, queuePrompt: () => (queued = true) });
    const failed = await deliverToSession({ id: 11, text: "fresh start", newSession: true }, refusing);
    expect("error" in failed && failed.error.startsWith("not-ready:")).toBe(true);
    expect(queued).toBe(false);
  });
});
