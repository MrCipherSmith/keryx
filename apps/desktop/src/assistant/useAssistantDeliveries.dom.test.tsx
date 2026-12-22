import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import type { AssistantDelivery, AssistantDeliveryReport } from "../platform/assistant";
import { registerDom, unregisterDom } from "../test/dom";
import type { DeliveryChannel, DeliveryHost, DeliveryOptions } from "./useAssistantDeliveries";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks cannot leak
// into other test files.
const fixture = fileURLToPath(new URL("../test/terminal-run-delivery.fixture.tsx", import.meta.url));

test("F-021: a text the assistant sends while /compact holds the session's turn slot is queued (and said to be), never sent into keryx's busy refusal, and goes once the command ends", () => {
  expect(typeof execFileSync(process.execPath, [fixture, "assistant-delivery"], { timeout: 15000, stdio: "pipe" }).toString()).toBe("string");
});

test("a new-session text takes the view's empty start session on the chat's model (set for that session only), then opens its own", () => {
  expect(typeof execFileSync(process.execPath, [fixture, "assistant-new-session"], { timeout: 15000, stdio: "pipe" }).toString()).toBe("string");
});

test("project_session_stop with a text over the real hook: the turn is cancelled, only that text goes next, and a queue the operator paused stays paused", () => {
  expect(typeof execFileSync(process.execPath, [fixture, "assistant-stop"], { timeout: 15000, stdio: "pipe" }).toString()).toBe("string");
});

// ---- the hook over an injected channel (no IPC mocks: nothing to leak) ----

let root: Root;
let React: typeof import("react");
let useAssistantDeliveries: typeof import("./useAssistantDeliveries").useAssistantDeliveries;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  useAssistantDeliveries = (await import("./useAssistantDeliveries")).useAssistantDeliveries;
  const host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

/** A project view whose session is ready and takes every prompt. */
const readyHost: DeliveryHost = {
  state: { phase: "ready", sessionId: "s-1", held: true, replaying: false, opening: false },
  fatal: null,
  newSession: async () => "s-2",
  canStartTurn: () => true,
  sendPrompt: () => true,
  queuePrompt: () => true,
  queuePaused: () => false,
};

const delivery = (id: number): AssistantDelivery => ({ id, text: `text ${id}`, newSession: false });

/**
 * A host that hands out `waiting` in order and fails the first `failedReports` reports as an unreachable host does.
 * `failedTakes` takes reject first; `nudge` is the host's delivery event; `inFlight`/`most` count takes not yet reported.
 */
function fakeChannel(waiting: AssistantDelivery[], failedReports = 0, failedTakes = 0) {
  const takes: unknown[] = [];
  const reports: Array<{ id: number; report: AssistantDeliveryReport }> = [];
  let failures = failedReports;
  let takeFailures = failedTakes;
  let handler: (() => void) | null = null;
  const counts = { inFlight: 0, most: 0 };
  // As the host (assistant_chat.rs take_delivery): the front text, once taken, stays taken by its page until a report
  // for it reaches the host; that page's own takes get nothing meanwhile, and a different page (a reload) settles it as lost.
  let front: { by: unknown } | null = null;
  const channel: DeliveryChannel = {
    take: async (...args: unknown[]) => {
      takes.push(args[0]);
      if (takeFailures > 0) {
        takeFailures -= 1;
        throw "The host could not be reached.";
      }
      if (front && front.by !== args[0]) { front = null; counts.inFlight -= 1; }
      if (front) return null;
      const next = waiting.shift() ?? null;
      if (next) {
        front = { by: args[0] };
        counts.inFlight += 1;
        counts.most = Math.max(counts.most, counts.inFlight);
      }
      return next;
    },
    report: async (id, report) => {
      reports.push({ id, report });
      if (failures > 0) {
        failures -= 1;
        throw "The host could not be reached.";
      }
      counts.inFlight -= 1;
      front = null;
      return true;
    },
    wanted: async () => true,
    listen: async (h) => {
      handler = h;
      return () => { handler = null; };
    },
  };
  const nudge = () => React.act(async () => { handler?.(); });
  return { channel, takes, reports, counts, nudge };
}

function Probe({ options, host = readyHost }: { options: DeliveryOptions; host?: DeliveryHost }) {
  useAssistantDeliveries(host, options);
  return null;
}

async function mount(options: DeliveryOptions, host?: DeliveryHost) {
  await React.act(async () => { root.render(<Probe options={options} {...(host ? { host } : {})} />); });
}

/** Polls `done` until it holds, one real 5 ms step at a time, and fails after `timeoutMs` instead of hanging. */
async function waitFor(done: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}
/** A short real pause for a negative check (nothing more may happen); the positive cases use `waitFor`. */
const pause = (ms: number) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test("r2 F-016: a report the host could not be reached for is sent again, and the next text is taken after it", async () => {
  const { channel, reports } = fakeChannel([delivery(1), delivery(2)], 2);
  await mount({ channel, mount: "page-1", retryDelaysMs: [0, 0] });
  await waitFor(() => reports.length === 4);
  expect(reports.map((r) => r.id)).toEqual([1, 1, 1, 2]);
  expect(reports[2]!.report).toEqual(reports[0]!.report);
  expect(reports[0]!.report).toEqual({ sessionId: "s-1" });
});

test("r2 F-016: a report is sent again only as often as the retry delays allow, then the view stops trying", async () => {
  const { channel, reports } = fakeChannel([delivery(1), delivery(2)], 10);
  await mount({ channel, mount: "page-1", retryDelaysMs: [0, 0] });
  await waitFor(() => reports.length === 3);
  await pause(40);
  expect(reports.map((r) => r.id)).toEqual([1, 1, 1]);
});

test("r2 F-016: every take names the view's page, so the host can tell a reloaded page from the one that took a text", async () => {
  const first = fakeChannel([delivery(1), delivery(2)]);
  await mount({ channel: first.channel, mount: "page-1" });
  await waitFor(() => first.takes.length === 3);
  expect(first.takes).toEqual(["page-1", "page-1", "page-1"]);

  await React.act(() => root.render(null));
  const reloaded = fakeChannel([delivery(3)]);
  await mount({ channel: reloaded.channel, mount: "page-2" });
  await waitFor(() => reloaded.takes.length === 2);
  expect(reloaded.takes).toEqual(["page-2", "page-2"]);

  // Without one given, the page's own id is used: a non-empty string, the same for every take.
  await React.act(() => root.render(null));
  const unnamed = fakeChannel([delivery(4)]);
  await mount({ channel: unnamed.channel });
  await waitFor(() => unnamed.takes.length === 2);
  expect(typeof unnamed.takes[0]).toBe("string");
  expect((unnamed.takes[0] as string).length).toBeGreaterThan(0);
  expect(unnamed.takes[1]).toBe(unnamed.takes[0]);
});

// ---- flow 542 T18: the hook's own paths (review r1 F-083) and a lease refusal (review r1 F-071) ----

const COULD_NOT_START = "not-ready: the project's keryx session could not start; nothing was sent";

test("r1 F-083: a window whose keryx could not start reports that reason for each text it takes, and submits nothing", async () => {
  let submitted = 0;
  const broken: DeliveryHost = {
    ...readyHost,
    fatal: { kind: "noShell", found: "0.1.0", reason: "no-profile" },
    sendPrompt: () => ((submitted += 1), true),
    newSession: async () => ((submitted += 1), "s-2"),
  };
  const { channel, reports } = fakeChannel([delivery(1), { id: 2, text: "fresh", newSession: true }]);
  await mount({ channel, mount: "page-1" }, broken);
  await waitFor(() => reports.length === 2);
  expect(reports).toEqual([{ id: 1, report: { error: COULD_NOT_START } }, { id: 2, report: { error: COULD_NOT_START } }]);
  expect(submitted).toBe(0);
});

test("r1 F-083: one text at a time: a delivery event while one is submitted takes nothing until it is reported", async () => {
  const fake = fakeChannel([delivery(1), delivery(2)]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  fake.channel.wanted = async (id) => {
    if (id === 1) await gate;
    return true;
  };
  await mount({ channel: fake.channel, mount: "page-1" });
  await waitFor(() => fake.takes.length === 1);
  // The host says another text waits while the first is mid-submit: nothing more is taken yet.
  await fake.nudge();
  await pause(20);
  expect(fake.takes).toHaveLength(1);
  expect(fake.reports).toEqual([]);
  release();
  // The nudge that came meanwhile is not lost: once the first is reported, the next is taken.
  await waitFor(() => fake.reports.length === 2);
  expect(fake.reports.map((r) => r.id)).toEqual([1, 2]);
  expect(fake.counts.most).toBe(1);
});

test("r1 F-083: a take the host could not answer does not stop the view: the next delivery event takes again", async () => {
  const fake = fakeChannel([delivery(1)], 0, 1);
  await mount({ channel: fake.channel, mount: "page-1" });
  await waitFor(() => fake.takes.length === 1);
  await pause(20);
  expect(fake.reports).toEqual([]);
  await fake.nudge();
  await waitFor(() => fake.reports.length === 1);
  expect(fake.reports[0]).toEqual({ id: 1, report: { sessionId: "s-1" } });
});

test("r1 F-083: a report that never reaches the host leaves the text taken: the next delivery event takes nothing, as the host answers", async () => {
  const fake = fakeChannel([delivery(1), delivery(2)], 3);
  await mount({ channel: fake.channel, mount: "page-1", retryDelaysMs: [0, 0] });
  await waitFor(() => fake.reports.length === 3);
  await pause(20);
  expect(fake.reports.map((r) => r.id)).toEqual([1, 1, 1]);
  const takesBefore = fake.takes.length;
  await fake.nudge();
  await waitFor(() => fake.takes.length > takesBefore);
  await pause(20);
  // The host hands out nothing while this page still holds text 1 (it waits for the sender's wait to drop it): the
  // view asked again and was not stopped, but text 2 was not taken.
  expect(fake.reports.map((r) => r.id)).toEqual([1, 1, 1]);
  expect(fake.counts.inFlight).toBe(1);
});

test("r2 F-016: a reloaded page takes the text after one its predecessor took and never reported", async () => {
  const fake = fakeChannel([delivery(1), delivery(2)], 10);
  await mount({ channel: fake.channel, mount: "page-1", retryDelaysMs: [] });
  await waitFor(() => fake.reports.length === 1);
  await React.act(() => root.render(null));
  await mount({ channel: fake.channel, mount: "page-2", retryDelaysMs: [] });
  await waitFor(() => fake.reports.some((r) => r.id === 2));
  expect(fake.reports.map((r) => r.id)).toEqual([1, 2]);
});

// ---- the reply that goes back to the assistant ----

test("a delivered text's turn is watched: when it ends, how it ended and the session's final message go to the host, once", async () => {
  const { reducer, initialState } = await import("../session/reducer");
  type Action = import("../session/reducer").Action;
  const run = (actions: Action[], state = initialState) => actions.reduce(reducer, state);
  const created = run([{ t: "created", sessionId: "s-1", show: true }]);
  const fake = fakeChannel([delivery(1)]);
  const replies: Array<{ id: number; report: unknown }> = [];
  fake.channel.reply = async (id, report) => (replies.push({ id, report }), true);
  const hostWith = (convs: typeof created.convs): DeliveryHost => ({ ...readyHost, convs });

  await mount({ channel: fake.channel, mount: "page-1" }, hostWith(created.convs));
  await waitFor(() => fake.reports.length === 1);
  // The session took the text and its turn runs: nothing goes back yet.
  const running = run([
    { t: "userSent", sessionId: "s-1", sendId: 1, text: "text 1", source: "assistant" },
    { t: "busy", sessionId: "s-1", busy: true, at: 1 },
    { t: "updates", updates: [{ sessionId: "s-1", at: 1, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "3 open review requests." } } }] },
  ], created);
  await mount({ channel: fake.channel, mount: "page-1" }, hostWith(running.convs));
  await pause(20);
  expect(replies).toEqual([]);

  const ended = run([{ t: "busy", sessionId: "s-1", busy: false }], running);
  await mount({ channel: fake.channel, mount: "page-1" }, hostWith(ended.convs));
  await waitFor(() => replies.length === 1);
  expect(replies[0]).toEqual({ id: 1, report: { sessionId: "s-1", status: "answered", text: "3 open review requests." } });
  // A later change of the session sends nothing more for it.
  await mount({ channel: fake.channel, mount: "page-1" }, hostWith(run([{ t: "notice", sessionId: "s-1", level: "info", text: "x" }], ended).convs));
  await pause(20);
  expect(replies).toHaveLength(1);
});

test("a text the session refused is not watched: no reply goes back for it (the send's answer already said so)", async () => {
  const { reducer, initialState } = await import("../session/reducer");
  const created = reducer(initialState, { t: "created", sessionId: "s-1", show: true });
  const fake = fakeChannel([delivery(1)]);
  const replies: unknown[] = [];
  fake.channel.reply = async (id, report) => (replies.push({ id, report }), true);
  const refusing: DeliveryHost = { ...readyHost, canStartTurn: () => false, queuePrompt: () => false, convs: created.convs };
  await mount({ channel: fake.channel, mount: "page-1" }, refusing);
  await waitFor(() => fake.reports.length === 1);
  expect("error" in fake.reports[0]!.report).toBe(true);
  await mount({ channel: fake.channel, mount: "page-1" }, { ...refusing, convs: reducer(created, { t: "notice", sessionId: "s-1", level: "info", text: "x" }).convs });
  await pause(20);
  expect(replies).toEqual([]);
});

test("a model switch sends no prompt, is refused while the session waits on a card or has a queued prompt, and is not watched for a reply", async () => {
  const { reducer, initialState } = await import("../session/reducer");
  const created = reducer(initialState, { t: "created", sessionId: "s-1", show: true });
  const switchTo = (id: number): AssistantDelivery => ({ id, text: "", newSession: false, model: "a/b", setModel: true, targetSession: "s-1" });
  const fake = fakeChannel([switchTo(1), switchTo(2), switchTo(3)]);
  const replies: unknown[] = [];
  fake.channel.reply = async (id, report) => (replies.push({ id, report }), true);
  const calls: string[] = [];
  // The first switch finds a card open, the second a queued prompt, the third the session between turns.
  const withQueue = reducer(created, { t: "queueAdd", sessionId: "s-1", text: "later" }).convs;
  const host: DeliveryHost = {
    ...readyHost,
    get convs() {
      return fake.reports.length === 1 ? withQueue : created.convs;
    },
    get marks() {
      return { "s-1": { waiting: fake.reports.length === 0 } };
    },
    sendPrompt: (text, target) => (calls.push(`send ${target} ${text}`), true),
    setSessionModel: async (sessionId, value, switched) => (calls.push(`model ${sessionId} ${value} ${switched}`), true),
  };
  await mount({ channel: fake.channel, mount: "page-1" }, host);
  await waitFor(() => fake.reports.length === 3);
  expect(fake.reports.slice(0, 2).map((r) => r.report)).toEqual([
    { sessionId: "s-1", model: { value: "a/b", applied: false, reason: "the session waits on a permission or question card; a model is changed only between turns" } },
    { sessionId: "s-1", model: { value: "a/b", applied: false, reason: "the session has a queued prompt; a model is changed only between turns" } },
  ]);
  expect(fake.reports[2]!.report).toEqual({ sessionId: "s-1", model: { value: "a/b", applied: true } });
  expect(calls).toEqual(["model s-1 a/b Model set to a/b by the assistant."]);
  await mount({ channel: fake.channel, mount: "page-1" }, { ...readyHost, convs: reducer(created, { t: "notice", sessionId: "s-1", level: "info", text: "x" }).convs });
  await pause(20);
  expect(replies).toEqual([]);
});

test("r1 F-071: while the shown session is leased elsewhere, a new-session text opens one, and a text for the shown session is refused for that reason", async () => {
  const sent: Array<[string, string | undefined]> = [];
  const leased: DeliveryHost = {
    ...readyHost,
    state: { phase: "ready", sessionId: "s-other", held: false, replaying: false, opening: false },
    fatal: { kind: "leased", sessionId: "s-other" },
    newSession: async () => "s-2",
    sendPrompt: (text, target) => (sent.push([text, target]), true),
  };
  const { channel, reports } = fakeChannel([{ id: 1, text: "fresh", newSession: true }, delivery(2)]);
  await mount({ channel, mount: "page-1" }, leased);
  await waitFor(() => reports.length === 2);
  expect(reports).toEqual([
    { id: 1, report: { sessionId: "s-2" } },
    { id: 2, report: { error: "not-ready: the project's session is open in another window or Keryx process; nothing was sent" } },
  ]);
  expect(sent).toEqual([["fresh", "s-2"]]);
});

// Live test 2026-12-18: a send that opened a project left two "New session" entries, the one the view opened on start
// and the one the send opened. And the new session ran on the project's default model, not the chat's.
function reservingHost(calls: string[], over: Partial<DeliveryHost> = {}): DeliveryHost {
  return {
    ...readyHost,
    newSession: async () => {
      calls.push("newSession");
      return "s-2";
    },
    reserveForAssistant: (sessionId) => {
      calls.push(`reserve ${sessionId}`);
      return { sessionId, untouched: () => true, release: () => calls.push(`release ${sessionId}`) };
    },
    setSessionModel: async (sessionId, value) => {
      calls.push(`model ${sessionId} ${value}`);
      return true;
    },
    sendPrompt: (text, target) => {
      calls.push(`send ${target} ${text}`);
      return true;
    },
    ...over,
  };
}

test("a new-session text takes the untouched session the view opened, reserved, on the chat's model, and opens no other", async () => {
  const { channel, reports } = fakeChannel([{ id: 1, text: "go", newSession: true, model: "openai-codex/gpt-6.1-terra" }]);
  const calls: string[] = [];
  await mount({ channel, mount: "page-1" }, reservingHost(calls));
  await waitFor(() => reports.length === 1);
  expect(calls).toEqual(["reserve s-1", "model s-1 openai-codex/gpt-6.1-terra", "send s-1 go", "release s-1"]);
  expect(reports[0]!.report).toEqual({ sessionId: "s-1", model: { value: "openai-codex/gpt-6.1-terra", applied: true } });
});

test("a draft in the composer for the empty session keeps it the operator's: a new session opens", async () => {
  const { channel, reports } = fakeChannel([{ id: 1, text: "go", newSession: true }]);
  const calls: string[] = [];
  await mount({ channel, mount: "page-1" }, reservingHost(calls, { hasComposerDraft: (sessionId) => sessionId === "s-1" }));
  await waitFor(() => reports.length === 1);
  expect(calls).toEqual(["newSession", "send s-2 go"]);
  expect(reports[0]!.report).toEqual({ sessionId: "s-2" });
});

test("a draft typed while the model switches gives the reused session up", async () => {
  const { channel, reports } = fakeChannel([{ id: 1, text: "go", newSession: true, model: "a/b" }]);
  const calls: string[] = [];
  let typed = false;
  await mount({ channel, mount: "page-1" }, reservingHost(calls, {
    hasComposerDraft: () => typed,
    setSessionModel: async (sessionId, value) => {
      calls.push(`model ${sessionId} ${value}`);
      typed = true;
      return true;
    },
  }));
  await waitFor(() => reports.length === 1);
  expect(calls).toEqual(["reserve s-1", "model s-1 a/b", "release s-1", "newSession", "model s-2 a/b", "send s-2 go"]);
  expect(reports[0]!.report).toEqual({ sessionId: "s-2", model: { value: "a/b", applied: true } });
});
