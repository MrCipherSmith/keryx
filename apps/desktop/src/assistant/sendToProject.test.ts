import { describe, expect, test } from "bun:test";
import type { Fatal } from "../session/useAcpSession";
import { NO_REPLY } from "../acp/client";
import { readFileSync } from "node:fs";
import { initialState, newConv, pendingQueueSend, reducer, type Action, type AssistantReservation, type ConvState, type WindowState } from "../session/reducer";
import { assistantInitializeParams } from "./assistantChatModel";
import {
  answerSendToProject,
  assistantClientMeta,
  deliverToSession,
  deliveryReadiness,
  isUntouched,
  parseSendToProject,
  ASSISTANT_CLIENT_META,
  SEND_TO_PROJECT_ANSWER_MS_META,
  SEND_TO_PROJECT_METHOD,
  type DeliveryState,
  type DeliverySurface,
  type Forward,
} from "./sendToProject";
import type { SendToProjectAnswer } from "../platform/assistant";

/** The client's own answer, when it writes one (the host answers every request it took). */
function own(answer: Awaited<ReturnType<typeof answerSendToProject>>): SendToProjectAnswer {
  if (answer === NO_REPLY) throw new Error("the client wrote no answer");
  return answer;
}

describe("answerSendToProject (the assistant chat's side)", () => {
  // F-006/F-007/F-008/F-009 (flow 541 review r1): the request id goes to the host, which runs the send once per id
  // and answers keryx itself; the client writes no answer, so a request handed to another view is never answered twice.
  test("hands project, text, newSession and the request id to the host, which answers keryx itself", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    const answer = await answerSendToProject({ sessionId: "chat", project: "/work/app", text: "run the tests", newSession: true }, "100", forward);
    expect(answer).toBe(NO_REPLY);
    expect(calls).toEqual([["/work/app", "run the tests", true, "100"]]);
    // A replay the host refuses to run again (it answers, or answered, the request elsewhere) is not answered here either.
    expect(await answerSendToProject({ sessionId: "chat", project: "/work/app", text: "again" }, 7, async (...args) => {
      calls.push(args);
      return false;
    })).toBe(NO_REPLY);
    expect(calls[1]).toEqual(["/work/app", "again", false, 7]);
  });

  test("a text for one session goes to the host with that session; a malformed id is refused, never dropped", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    await answerSendToProject({ project: "/work/app", text: "Continue.", newSession: false, projectSessionId: "s-7" }, 1, forward);
    expect(calls).toEqual([["/work/app", "Continue.", false, 1, undefined, undefined, undefined, { projectSessionId: "s-7" }]]);
    for (const bad of [{ projectSessionId: "" }, { projectSessionId: 7 }, { projectSessionId: "a\u0007" }, { projectSessionId: "s-7", newSession: true }]) {
      expect(own(await answerSendToProject({ project: "/work/app", text: "Continue.", ...bad }, 2, forward)).opened).toBe(false);
    }
    expect(calls).toHaveLength(1);
  });

  test("where the work began goes to the host with every text, and a word that is none of keryx's shape is dropped", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    const send = { project: "/p", text: "go", workOrigin: "telegram" };
    await answerSendToProject(send, 1, forward);
    await answerSendToProject({ ...send, newSession: true, mode: "trust", model: "a/b" }, 2, forward);
    await answerSendToProject({ ...send, projectSessionId: "s-7" }, 3, forward);
    await answerSendToProject({ ...send, stop: true, projectSessionId: "s-7" }, 4, forward);
    expect(calls.map((args) => (args[7] as { workOrigin?: string }).workOrigin)).toEqual(["telegram", "telegram", "telegram", "telegram"]);
    expect(calls[1]).toEqual(["/p", "go", true, 2, "trust", "a/b", undefined, { workOrigin: "telegram" }]);
    for (const workOrigin of [7, "", "Telegram", "a b", "x".repeat(21)]) expect("workOrigin" in parseSendToProject({ ...send, workOrigin })).toBe(false);
  });

  test("a text sent at once, to a new session or behind a turn says where its work began", async () => {
    const said: unknown[] = [];
    const take = (_text: string, _sessionId: string, workOrigin?: string): boolean => (said.push(workOrigin), true);
    const delivery = { id: 1, text: "go", newSession: false, workOrigin: "telegram" };
    await deliverToSession(delivery, surface({ sendPrompt: take }));
    await deliverToSession({ ...delivery, newSession: true }, surface({ sendPrompt: take }));
    await deliverToSession(delivery, surface({ canStartTurn: () => false, queuePrompt: take }));
    await deliverToSession({ ...delivery, newSession: true }, surface({ canStartTurn: () => false, queuePrompt: take }));
    expect(said).toEqual(["telegram", "telegram", "telegram", "telegram"]);
  });

  test("a host error before it took the request becomes opened: false naming it, never a rejection", async () => {
    const answer = own(await answerSendToProject({ project: "/work/app", text: "x" }, 1, async () => {
      throw "The assistant chat is open in another view";
    }));
    expect(answer.opened).toBe(false);
    expect(!answer.opened && answer.reason).toBe("open-failed: The assistant chat is open in another view");
  });

  test("invalid params are refused without forwarding", async () => {
    let forwarded = false;
    const forward: Forward = async () => {
      forwarded = true;
      return true;
    };
    for (const params of [null, [], { text: "x" }, { project: " ", text: "x" }, { project: "/p", text: "" }, { project: "/p", text: "x", newSession: "yes" }]) {
      const answer = own(await answerSendToProject(params, 1, forward));
      expect(answer.opened).toBe(false);
      expect(!answer.opened && answer.reason.startsWith("invalid: ")).toBe(true);
    }
    expect(forwarded).toBe(false);
    expect(parseSendToProject({ project: "/p", text: "t" })).toEqual({ sessionId: "", project: "/p", text: "t", newSession: false });
  });

  test("the chat's mode goes to the host with the send; an unknown mode is dropped, never refused", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    await answerSendToProject({ project: "/work/app", text: "update keryx", newSession: true, mode: "trust" }, 5, forward);
    await answerSendToProject({ project: "/work/app", text: "again", newSession: true, mode: "root" }, 6, forward);
    expect(calls).toEqual([["/work/app", "update keryx", true, 5, "trust"], ["/work/app", "again", true, 6]]);
    expect(parseSendToProject({ project: "/p", text: "t", mode: "ask" })).toMatchObject({ mode: "ask" });
  });

  test("the model a new session runs on goes to the host; one for the shown session, or a malformed one, is dropped", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    await answerSendToProject({ project: "/work/app", text: "go", newSession: true, model: "openai-codex/gpt-6.1-terra" }, 1, forward);
    await answerSendToProject({ project: "/work/app", text: "go", newSession: true, mode: "trust", model: "a/b" }, 2, forward);
    await answerSendToProject({ project: "/work/app", text: "go", newSession: false, model: "a/b" }, 3, forward);
    await answerSendToProject({ project: "/work/app", text: "go", newSession: true, model: "a\u001bb" }, 4, forward);
    await answerSendToProject({ project: "/work/app", text: "go", newSession: true, model: "x".repeat(201) }, 5, forward);
    expect(calls).toEqual([
      ["/work/app", "go", true, 1, undefined, "openai-codex/gpt-6.1-terra"],
      ["/work/app", "go", true, 2, "trust", "a/b"],
      ["/work/app", "go", false, 3],
      ["/work/app", "go", true, 4],
      ["/work/app", "go", true, 5],
    ]);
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
    const incompatible = deliveryReadiness(ready, { kind: "incompatible", found: "0.1.0", required: "0.5.0" });
    expect(incompatible.kind === "failed" && incompatible.reason.includes("could not start")).toBe(true);
  });

  // Review r1 F-071: a lease refusal (another window or process holds the session the operator opened) leaves this
  // window's keryx working. It is judged by the usual checks: the shown session takes a text when this window holds it,
  // a new session can still be opened, and only a send to a shown session this window does not hold is refused, and
  // for the true reason.
  test("F-071: a session leased elsewhere does not fail the window's deliveries as 'could not start'", () => {
    // Typed as the real fatal: a change to its shape or kind fails the typecheck here, not just this test.
    const leased: Fatal = { kind: "leased", sessionId: "s-other" };
    expect(deliveryReadiness(ready, leased)).toEqual({ kind: "ready" });
    const unheld = deliveryReadiness({ ...ready, sessionId: "s-other", held: false }, leased);
    expect(unheld.kind).toBe("newSessionOnly");
    expect(unheld.kind === "newSessionOnly" && unheld.reason).toBe(
      "not-ready: the project's session is open in another window or Keryx process; nothing was sent",
    );
    expect(deliveryReadiness({ ...ready, sessionId: null, held: false }, leased).kind).toBe("newSessionOnly");
    // Still starting, opening or replaying: wait as for any window.
    expect(deliveryReadiness({ ...ready, phase: "starting" }, leased)).toEqual({ kind: "wait" });
    expect(deliveryReadiness({ ...ready, opening: true, held: false }, leased)).toEqual({ kind: "wait" });
  });
});

function surface(overrides: Partial<DeliverySurface> = {}): DeliverySurface & { sent: Array<[string, string]> } {
  const sent: Array<[string, string]> = [];
  return {
    sent,
    shownSessionId: () => "shown",
    newSession: async () => "fresh",
    canStartTurn: () => true,
    sendPrompt: (text, sessionId) => {
      sent.push([text, sessionId]);
      return true;
    },
    queuePrompt: () => {
      throw new Error("an idle session is not queued to");
    },
    queuePaused: () => false,
    stillWanted: async () => true,
    ...overrides,
  };
}

/** A reservation of `sessionId`; set `touched` to make it no longer untouched. */
function reserved(sessionId: string): AssistantReservation & { touched: boolean; released: boolean } {
  const r = {
    sessionId,
    touched: false,
    released: false,
    untouched: () => !r.touched && !r.released,
    release: () => {
      r.released = true;
    },
  };
  return r;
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

  test("a new session takes the chat's mode before the text goes; the shown session keeps its own", async () => {
    const order: string[] = [];
    const s = surface({
      setSessionMode: async (sessionId, modeId) => {
        order.push(`mode ${sessionId} ${modeId}`);
        return true;
      },
      sendPrompt: (text, sessionId) => {
        order.push(`send ${sessionId} ${text}`);
        return true;
      },
    });
    expect(await deliverToSession({ id: 10, text: "update keryx", newSession: true, mode: "trust" }, s)).toEqual({ sessionId: "fresh" });
    expect(await deliverToSession({ id: 11, text: "status?", newSession: false, mode: "trust" }, s)).toEqual({ sessionId: "shown" });
    expect(order).toEqual(["mode fresh trust", "send fresh update keryx", "send shown status?"]);
  });

  test("a new session runs on the chat's model, set after its mode and before the text; the report says it does", async () => {
    const order: string[] = [];
    const s = surface({
      setSessionMode: async (sessionId, modeId) => {
        order.push(`mode ${sessionId} ${modeId}`);
        return true;
      },
      setSessionModel: async (sessionId, value) => {
        order.push(`model ${sessionId} ${value}`);
        return true;
      },
      sendPrompt: (text, sessionId) => {
        order.push(`send ${sessionId} ${text}`);
        return true;
      },
    });
    expect(await deliverToSession({ id: 13, text: "go", newSession: true, mode: "trust", model: "a/b" }, s)).toEqual({
      sessionId: "fresh",
      model: { value: "a/b", applied: true },
    });
    expect(order).toEqual(["mode fresh trust", "model fresh a/b", "send fresh go"]);
  });

  test("a model the project cannot run still sends the text, and the report says why the session is on its default", async () => {
    const refusing = surface({ setSessionModel: async () => "openai-codex is not connected" });
    expect(await deliverToSession({ id: 14, text: "go", newSession: true, model: "openai-codex/x" }, refusing)).toEqual({
      sessionId: "fresh",
      model: { value: "openai-codex/x", applied: false, reason: "openai-codex is not connected" },
    });
    expect(refusing.sent).toEqual([["go", "fresh"]]);
    const throwing = surface({ setSessionModel: async () => { throw new Error("keryx is not running"); } });
    expect(await deliverToSession({ id: 15, text: "go", newSession: true, model: "a/b" }, throwing)).toMatchObject({
      model: { value: "a/b", applied: false, reason: "keryx is not running" },
    });
    const old = surface();
    expect(await deliverToSession({ id: 16, text: "go", newSession: true, model: "a/b" }, old)).toMatchObject({ model: { applied: false } });
  });

  // Live test 2026-12-18: one send to a project that was not open left two "New session" entries. Opening the project
  // started an empty session; the send then opened another one beside it.
  test("a new session takes the untouched session the view just opened instead of opening a second one", async () => {
    let opened = 0;
    const reservation = reserved("empty-on-start");
    const s = surface({
      reserveUntouched: () => reservation,
      newSession: async () => {
        opened += 1;
        return "fresh";
      },
    });
    expect(await deliverToSession({ id: 17, text: "go", newSession: true }, s)).toEqual({ sessionId: "empty-on-start" });
    expect(opened).toBe(0);
    expect(s.sent).toEqual([["go", "empty-on-start"]]);
    expect(reservation.released).toBe(true);
    const used = surface({ reserveUntouched: () => null });
    expect(await deliverToSession({ id: 18, text: "go", newSession: true }, used)).toEqual({ sessionId: "fresh" });
  });

  // Review of PR #1636: the operator may start using the empty session while the delivery sets its mode or model. Then
  // the text goes to a session of its own: never into the operator's conversation, never queued there.
  test("a reused session the operator starts using during the model switch is given up for a new one", async () => {
    const reservation = reserved("empty-on-start");
    const calls: string[] = [];
    const s = surface({
      reserveUntouched: () => reservation,
      setSessionMode: async (sessionId, modeId) => {
        calls.push(`mode ${sessionId} ${modeId}`);
        return true;
      },
      setSessionModel: async (sessionId, value) => {
        calls.push(`model ${sessionId} ${value}`);
        // The operator's message lands while keryx switches the model.
        if (sessionId === "empty-on-start") reservation.touched = true;
        return true;
      },
      sendPrompt: (text, sessionId) => {
        calls.push(`send ${sessionId} ${text}`);
        return true;
      },
      queuePrompt: (_text, sessionId) => {
        calls.push(`queue ${sessionId}`);
        return true;
      },
    });
    expect(await deliverToSession({ id: 19, text: "go", newSession: true, mode: "trust", model: "a/b" }, s)).toEqual({
      sessionId: "fresh",
      model: { value: "a/b", applied: true },
    });
    expect(calls).toEqual(["mode empty-on-start trust", "model empty-on-start a/b", "mode fresh trust", "model fresh a/b", "send fresh go"]);
    expect(reservation.released).toBe(true);
  });

  test("a reused session touched before anything was set gets nothing; one whose slot is taken is not queued into", async () => {
    const early = reserved("empty-on-start");
    early.touched = true;
    const calls: string[] = [];
    const s = surface({
      reserveUntouched: () => early,
      setSessionMode: async (sessionId) => {
        calls.push(`mode ${sessionId}`);
        return true;
      },
    });
    expect(await deliverToSession({ id: 20, text: "go", newSession: true, mode: "trust" }, s)).toEqual({ sessionId: "fresh" });
    expect(calls).toEqual(["mode fresh"]);

    const busy = reserved("empty-on-start");
    const queued: string[] = [];
    const t = surface({
      reserveUntouched: () => busy,
      canStartTurn: (sessionId) => sessionId !== "empty-on-start",
      queuePrompt: (_text, sessionId) => {
        queued.push(sessionId);
        return true;
      },
    });
    expect(await deliverToSession({ id: 21, text: "go", newSession: true }, t)).toEqual({ sessionId: "fresh" });
    expect(queued).toEqual([]);
    expect(busy.released).toBe(true);
  });

  test("the reservation ends when the chat that sent the text ended meanwhile, and nothing is sent", async () => {
    const reservation = reserved("empty-on-start");
    let asks = 0;
    const s = surface({ reserveUntouched: () => reservation, stillWanted: async () => ++asks === 1 });
    const report = await deliverToSession({ id: 22, text: "go", newSession: true }, s);
    expect("error" in report && report.error.startsWith("cancelled:")).toBe(true);
    expect(s.sent).toEqual([]);
    expect(reservation.released).toBe(true);
  });

  test("a mode that could not be set still sends the text: the session asks as its default mode does", async () => {
    const s = surface({ setSessionMode: async () => false });
    expect(await deliverToSession({ id: 12, text: "hello", newSession: true, mode: "trust" }, s)).toEqual({ sessionId: "fresh" });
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
    canStartTurn: (sessionId) => !!w.convs[sessionId]?.held && !w.convs[sessionId]?.busy,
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
    queuePaused: (sessionId) => Boolean(w.convs[sessionId]?.queuePaused),
    stillWanted: async () => true,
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

// F-021 (flow 541 review r1): a session whose turn slot is taken without a turn of its own (a keryx command such as
// /compact in flight, or a load holding it for its caller) refuses a prompt with session-busy after it was sent, so a
// delivery is reported taken only when the slot is free; otherwise the text waits in the queue and the answer says so.
describe("a text for a session whose turn slot is held", () => {
  test("is queued, not sent, while a command holds the slot", async () => {
    let queued: string | null = null;
    const s = surface({ canStartTurn: () => false, queuePrompt: (text) => ((queued = text), true) });
    expect(await deliverToSession({ id: 12, text: "run the tests", newSession: false }, s)).toEqual({ sessionId: "shown", queued: true });
    expect(s.sent).toEqual([]);
    expect(queued).toBe("run the tests");
  });

  test("in a new session is queued there too, and fails when it cannot be queued", async () => {
    const s = surface({ canStartTurn: () => false, queuePrompt: () => true });
    expect(await deliverToSession({ id: 13, text: "fresh", newSession: true }, s)).toEqual({ sessionId: "fresh", queued: true });
    expect(s.sent).toEqual([]);
    const none = surface({ canStartTurn: () => false, queuePrompt: () => false });
    const failed = await deliverToSession({ id: 14, text: "x", newSession: false }, none);
    expect("error" in failed && failed.error.startsWith("not-ready:")).toBe(true);
    expect(none.sent).toEqual([]);
  });
});

// Review r2 F-028 (Desktop half): a paused queue is not drained when the turn ends (`pendingQueueSend` returns null
// while `queuePaused`), so the answer says the text waits there until the operator resumes the queue.
describe("a text for a session whose queue is paused", () => {
  test("is answered queued and paused, and is not sent when the turn ends", async () => {
    const p = projectWindow();
    p.apply({ t: "busy", sessionId: "s1", busy: true });
    p.apply({ t: "queueAdd", sessionId: "s1", text: "the operator's earlier message" });
    p.apply({ t: "queuePause", sessionId: "s1", paused: true });
    expect(await deliverToSession({ id: 15, text: "from the assistant", newSession: false }, p.surface)).toEqual({ sessionId: "s1", queued: true, paused: true });
    expect(p.queue()).toEqual(["the operator's earlier message", "from the assistant"]);
    p.apply({ t: "busy", sessionId: "s1", busy: false });
    p.drain();
    expect(p.sent).toEqual([]);
    // Resumed by the operator, it goes in order.
    p.apply({ t: "queuePause", sessionId: "s1", paused: false });
    p.drain();
    expect(p.sent).toEqual(["the operator's earlier message"]);
  });
});

// Review r2 F-015: the view asks the host just before it submits a text it took; once the assistant chat that sent it
// ended (exited, stopped, restarted) the text is not submitted, queued or sent into a new session.
describe("a text whose assistant chat ended after the view took it", () => {
  test("is not submitted, and the report says nothing was sent", async () => {
    const asked: number[] = [];
    const gone = surface({ stillWanted: async (id) => (asked.push(id), false), canStartTurn: () => true });
    const report = await deliverToSession({ id: 16, text: "run the tests", newSession: false }, gone);
    expect("error" in report && report.error.startsWith("cancelled:")).toBe(true);
    expect("error" in report && report.error.endsWith("nothing was sent")).toBe(true);
    expect(gone.sent).toEqual([]);
    expect(asked).toEqual([16]);

    let queued = false;
    const busy = surface({ stillWanted: async () => false, canStartTurn: () => false, queuePrompt: () => (queued = true) });
    expect("error" in await deliverToSession({ id: 17, text: "later", newSession: false }, busy)).toBe(true);
    expect(queued).toBe(false);

    // A chat that already ended opens no new session for the text.
    let opened = 0;
    const fresh = surface({ stillWanted: async () => false, newSession: async () => (opened++, "fresh") });
    expect("error" in await deliverToSession({ id: 18, text: "fresh", newSession: true }, fresh)).toBe(true);
    expect(fresh.sent).toEqual([]);
    expect(opened).toBe(0);
    // One that ends while the new session opens: the text does not go into it.
    const answers = [true, false];
    const during = surface({ stillWanted: async () => answers.shift() ?? false });
    expect("error" in await deliverToSession({ id: 19, text: "fresh", newSession: true }, during)).toBe(true);
    expect(during.sent).toEqual([]);
  });
});

// Review r1 F-051: Desktop spells keryx's method and capability flag by hand; nothing else says when they drift apart.
describe("a text for one named session", () => {
  test("goes to it when it is shown; when another is, nothing is sent or queued and the report names the open one", async () => {
    const same = surface();
    expect(await deliverToSession({ id: 1, text: "Continue.", newSession: false, targetSession: "shown" }, same)).toMatchObject({ sessionId: "shown" });
    expect(same.sent).toHaveLength(1);
    for (const canStartTurn of [true, false]) {
      const other = surface({ shownSessionId: () => "s2", canStartTurn: () => canStartTurn });
      expect(await deliverToSession({ id: 2, text: "Continue.", newSession: false, targetSession: "s1" }, other)).toEqual({
        error: "other-session: s2 is the session open in this project; nothing was sent",
      });
      expect(other.sent).toEqual([]);
    }
  });
});

describe("a model switch (project_session_set_model)", () => {
  test("the chat side forwards it with no text, its model and its session; one without either is refused", async () => {
    const calls: unknown[][] = [];
    const forward: Forward = async (...args) => {
      calls.push(args);
      return true;
    };
    await answerSendToProject({ project: "/work/app", text: "", setModel: true, projectSessionId: "s-7", model: "a/b" }, 1, forward);
    expect(calls).toEqual([["/work/app", "", false, 1, undefined, "a/b", { projectSessionId: "s-7" }]]);
    expect(own(await answerSendToProject({ project: "/work/app", setModel: true, projectSessionId: "s-7" }, 2, forward))).toEqual({ opened: false, reason: "invalid: `model` is not a model value" });
    expect(own(await answerSendToProject({ project: "/work/app", setModel: true, model: "a/b" }, 3, forward))).toEqual({ opened: false, reason: "invalid: `projectSessionId` is missing" });
    expect(calls).toHaveLength(1);
  });

  const delivery = { id: 9, text: "", newSession: false, model: "openai-codex/gpt-6.1-terra", setModel: true as const, targetSession: "s-7" };

  test("between turns: the session is switched with a notice, no prompt is sent, and the report names the model", async () => {
    const switched: unknown[][] = [];
    const s = surface({
      setSessionModel: async (...args) => {
        switched.push(args);
        return true;
      },
      waitingOnOperator: () => false,
      queuedPrompts: () => 0,
    });
    expect(await deliverToSession(delivery, s)).toEqual({ sessionId: "s-7", model: { value: "openai-codex/gpt-6.1-terra", applied: true } });
    expect(switched).toEqual([["s-7", "openai-codex/gpt-6.1-terra", "Model set to openai-codex/gpt-6.1-terra by the assistant."]]);
    expect(s.sent).toEqual([]);
  });

  test("a running turn, a queued prompt or an open card keeps the model, and the report says why", async () => {
    const never = async (): Promise<true> => {
      throw new Error("not switched while busy");
    };
    const kept = async (overrides: Partial<DeliverySurface>): Promise<string> => {
      const report = await deliverToSession(delivery, surface({ setSessionModel: never, ...overrides }));
      if (!("sessionId" in report) || report.sessionId !== "s-7" || report.model?.applied !== false) throw new Error(`expected a kept model, got ${JSON.stringify(report)}`);
      return report.model.reason ?? "";
    };
    expect(await kept({ canStartTurn: () => false })).toContain("running a turn");
    expect(await kept({ queuedPrompts: () => 1 })).toContain("queued prompt");
    expect(await kept({ waitingOnOperator: () => true })).toContain("card");
  });

  test("the session is held from the checks until the switch returns, and released after it, whatever the outcome", async () => {
    const events: string[] = [];
    const hold = (sessionId: string) => {
      events.push(`hold ${sessionId}`);
      return { sessionId, untouched: () => true, release: () => events.push("release") };
    };
    const s = surface({
      holdSession: hold,
      canStartTurn: () => {
        events.push("check");
        return true;
      },
      setSessionModel: async () => {
        events.push("switch");
        return true;
      },
    });
    expect(await deliverToSession(delivery, s)).toMatchObject({ model: { applied: true } });
    expect(events).toEqual(["hold s-7", "check", "switch", "release"]);
    events.length = 0;
    await deliverToSession(delivery, surface({ holdSession: hold, waitingOnOperator: () => true }));
    expect(events).toEqual(["hold s-7", "release"]);
    events.length = 0;
    await deliverToSession(delivery, surface({ holdSession: hold, setSessionModel: async () => { throw new Error("boom"); } }));
    expect(events).toEqual(["hold s-7", "release"]);
  });

  test("a session that cannot be held (another delivery holds one) keeps its model", async () => {
    const report = await deliverToSession(delivery, surface({ holdSession: () => null, setSessionModel: async () => { throw new Error("not switched"); } }));
    if (!("sessionId" in report) || report.model?.applied !== false) throw new Error(`expected a kept model, got ${JSON.stringify(report)}`);
    expect(report.model.reason).toContain("another assistant delivery");
  });

  test("a model the project cannot run is reported as not applied; a chat that ended changes nothing", async () => {
    const refused = await deliverToSession(delivery, surface({ setSessionModel: async () => "openai-codex is not connected" }));
    expect(refused).toEqual({ sessionId: "s-7", model: { value: "openai-codex/gpt-6.1-terra", applied: false, reason: "openai-codex is not connected" } });
    const ended = await deliverToSession(delivery, surface({ stillWanted: async () => false }));
    expect("error" in ended && ended.error.startsWith("cancelled:")).toBe(true);
  });
});

describe("the names Desktop copies from keryx for send_to_project", () => {
  const keryx = (file: string) => readFileSync(new URL(`../../../../src/acp/${file}`, import.meta.url), "utf8");

  test("the method is keryx's extension method", () => {
    expect(keryx("profile.ts")).toContain(`assistantSendToProject: "${SEND_TO_PROJECT_METHOD}"`);
  });

  test("the initialize flag is the capability keryx looks for", () => {
    const [flag] = Object.keys(ASSISTANT_CLIENT_META);
    expect(keryx("assistant-tools.ts")).toContain(`ASSISTANT_SEND_TO_PROJECT_CAPABILITY = "${flag}"`);
  });

  test("r1 F-034: the key the host's answer bound goes to keryx under is the one keryx derives its wait from", () => {
    expect(keryx("assistant-tools.ts")).toContain(`ASSISTANT_SEND_TO_PROJECT_ANSWER_MS = "${SEND_TO_PROJECT_ANSWER_MS_META}"`);
  });
});

// Review r1 F-034 (owner decision 2026-12-16): the host bounds the open and the wait of a send and says so in every
// start answer; the chat's client states that bound to keryx at initialize, and keryx derives its wait from it. The
// figure lives in the host alone: this client carries what the host gave, and carries nothing when it gave none.
describe("the host's send bound, stated to keryx", () => {
  test("initialize carries the bound the host's start answer gave, beside the capability", () => {
    const meta = assistantInitializeParams(75_000).clientCapabilities._meta.keryx;
    expect(meta).toMatchObject({ ...ASSISTANT_CLIENT_META, [SEND_TO_PROJECT_ANSWER_MS_META]: 75_000 });
    expect(assistantClientMeta(75_000)).toEqual({ ...ASSISTANT_CLIENT_META, [SEND_TO_PROJECT_ANSWER_MS_META]: 75_000 });
  });

  test("no bound, or one that is not a positive number, is not stated: keryx then keeps its default wait", () => {
    for (const none of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(assistantClientMeta(none)).toEqual({ ...ASSISTANT_CLIENT_META });
    }
    expect(SEND_TO_PROJECT_ANSWER_MS_META in assistantInitializeParams().clientCapabilities._meta.keryx).toBe(false);
  });

  test("the start answer's field is the host's bound (src-tauri assistant_chat.rs)", () => {
    const host = readFileSync(new URL("../../src-tauri/src/assistant_chat.rs", import.meta.url), "utf8");
    expect(host).toContain("pub send_to_project_answer_ms: u64,");
    expect(host).toContain("send_to_project_answer_ms: SEND_ANSWER_BOUND.as_millis() as u64");
  });

  test("the chat's client passes the start answer's bound to initialize", () => {
    const chat = readFileSync(new URL("./useAssistantChat.ts", import.meta.url), "utf8");
    expect(chat).toContain("assistantInitializeParams(start.sendToProjectAnswerMs)");
  });
});

describe("isUntouched: the session the view opened empty counts as new", () => {
  const conv = (over: Partial<ConvState> = {}): ConvState => ({ ...newConv("s", { replaying: false }), held: true, ...over });

  test("an empty held session is untouched; a notice does not change that", () => {
    expect(isUntouched(conv())).toBe(true);
    expect(isUntouched(conv({ items: [{ kind: "notice", id: 1, level: "info", text: "Opened." }] as ConvState["items"] }))).toBe(true);
  });

  test("anything said, running, queued or not held makes it a session in use", () => {
    expect(isUntouched(conv({ held: false }))).toBe(false);
    expect(isUntouched(conv({ busy: true }))).toBe(false);
    expect(isUntouched(conv({ replaying: true }))).toBe(false);
    expect(isUntouched(conv({ queue: [{ text: "x" }] as ConvState["queue"] }))).toBe(false);
    expect(isUntouched(conv({ items: [{ kind: "user", id: 1, text: "hi" }] as ConvState["items"] }))).toBe(false);
    expect(isUntouched(conv({ items: [{ kind: "agent", id: 1, text: "hello" }] as ConvState["items"] }))).toBe(false);
  });
});
