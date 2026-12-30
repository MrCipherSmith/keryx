// The assistant chat panel (flow 541, T11): AC9 (one session and one process across views, cards, side section) and
// AC16 (the version gate and the restart), over a fake of the host channel T10 built. The fake plays both the host
// (one process, the last view to start it owns it, the others hear `detached`) and keryx (initialize, session/new,
// session/load with its replay, session/prompt, agent → client requests).

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantStatusView, AssistantChatListeners, AssistantStartInfo, PendingView } from "../platform/assistant";
import { SEND_RETRY_DEADLINE_MS, type AssistantChatHost, type AssistantChatOptions, type DesktopProjectSource } from "./useAssistantChat";

let React: typeof import("react");
let createRoot: typeof import("react-dom/client").createRoot;
let AssistantView: typeof import("./AssistantView").AssistantView;

/** What kesha reports to the view under test; `null` (no voice) everywhere else. */
let fakeVoice: { kesha: boolean; dictation: boolean; speech: boolean } | null = null;

beforeAll(async () => {
  const voice = await import("../platform/voice");
  mock.module("../platform/voice", () => ({ ...voice, voiceStatus: async () => fakeVoice }));
  registerDom();
  React = await import("react");
  createRoot = (await import("react-dom/client")).createRoot;
  AssistantView = (await import("./AssistantView")).AssistantView;
});

afterAll(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
  await unregisterDom();
});

const STATUS: AssistantStatusView = {
  running: true,
  pid: 7,
  telegram: "configured",
  sourcesCovered: ["claude"],
  sessions: [{ sessionId: "p-1", name: "Fix login", project: "/dev/alpha", source: "claude", pendingCount: 1 }],
  pending: [{ id: "r1", sessionId: "p-1", project: "/dev/alpha", class: "permission", kind: "tool", tool: "Bash", raisedAt: new Date().toISOString(), status: "waiting" }],
};

type Json = Record<string, unknown>;
type Update = Json;

/** The app's one assistant process and the keryx in it. */
class FakeAssistant {
  processes = 0;
  starts = 0;
  stops = 0;
  running = false;
  owner: string | null = null;
  views = new Map<string, AssistantChatListeners>();
  /** keryx's stored sessions: their history, replayed by session/load. */
  sessions = new Map<string, Update[]>();
  storedId: string | null = null;
  /** The assistant service runs the chat: `session/new` opens this one session (ADR-0002, slice 2). */
  hostedId: string | null = null;
  /** The assistant service takes apps: a view may attach on its own while no other has the chat (assistant_chat.rs). */
  serviceListens = false;
  /** Background starts the host was asked for, refused ones included. */
  backgroundStarts = 0;
  /** The next background starts fail after the check (the service went away meanwhile). */
  failBackground = false;
  /** The hosted session's mode, when the service reports one. */
  mode: string | null = null;
  loads: string[] = [];
  news = 0;
  /** Unanswered agent → client requests, handed to a new owner. */
  pending = new Map<string, string>();
  answers: Json[] = [];
  forwarded: Array<{ project: string; text: string; newSession: boolean }> = [];
  /** The next start fails as an old keryx does: `--profile assistant` is a usage error. */
  usageError = false;
  /** session/load fails with this internal error (not "unknown session"). */
  loadFailure: string | null = null;
  /** session/load is refused while a turn runs. */
  turnRunning = false;
  /** Prompts wait for `finishTurn` instead of answering at once. */
  holdPrompts = false;
  /** The next this many prompts are refused as busy, as keryx does while a turn it started itself runs. */
  refusePrompts = 0;
  /** `_meta` of each prompt taken. */
  promptMeta: unknown[] = [];
  /** A turn keryx started by itself (a project's reply) runs: every prompt is refused as busy until it ends. */
  projectTurn: { sessionId: string; turnId: string } | null = null;
  /** Prompts refused as busy. */
  refused = 0;
  /** `_keryx/assistant/incoming_undelivered` notifications. */
  undelivered: Json[] = [];
  /** Every prompt text keryx received, in order. */
  prompts: string[] = [];
  cancels = 0;
  /** Sends the host is running, and those it answered, by request id (assistant_chat.rs `claim_send`). */
  inFlight = new Set<string>();
  settled = new Set<string>();
  /** A send waits for `releaseSends` (the project's session has not taken the text yet). */
  holdSends = false;
  private heldSends: Array<() => void> = [];
  /** session/new answers wait for `releaseNew` (keryx has not answered New chat yet). */
  holdNew = false;
  private heldNews: Array<() => void> = [];
  /** stop waits for `releaseStop` (a keryx that is slow to stop). */
  holdStop = false;
  private heldStops: Array<() => void> = [];
  /** stop fails with this message. */
  stopError: string | null = null;
  /** Runs while keryx handles `initialize` / right after it answers `session/load` (a line landing in that window). */
  afterInitialize: (() => void) | null = null;
  afterLoad: (() => void) | null = null;
  /** Runs inside `start`, before the view attaches: another window's New chat finishing in that gap. */
  beforeAttach: (() => void) | null = null;
  /** Every send the host was handed, answered or not (the host drops a repeat of an id it already ran). */
  forwardCalls = 0;
  /** keryx's request registry, by client request id, as `_keryx/requests` answers it (slice 5). */
  registryStates = new Map<string, "open" | "answered" | "withdrawn" | "expired">();
  /** A keryx with the registry off (or older): `_keryx/requests` is not served. */
  registryOff = false;
  /** Every `_keryx/requests` query a view sent. */
  registryQueries: Json[] = [];
  /** What `_keryx/assistant/address_book` answers; null is a keryx too old for it (-32601). */
  addressBook: Json | null = null;
  addressBookCalls = 0;
  /** The session of every prompt keryx received, in order. */
  promptSessions: string[] = [];
  /** Everything a view sent to keryx, rejected sends included (a view that lost the chat may still try). */
  attempts: Array<{ label: string; kind: "request" | "response"; method?: string; owned: boolean }> = [];
  /** Every session/load keryx answered: who asked, which session, and whether it was refused. */
  loadOutcomes: Array<{ label: string; sessionId: string; ok: boolean }> = [];
  /** A count of everything the fake did, so a test can tell when nothing more is going to happen. */
  activity = 0;
  /** Desktop's project list, when the test gives the host one; every statement of it keryx received, in order. */
  projectsSource: DesktopProjectSource | undefined;
  desktopProjects: Json[] = [];
  private held: Array<(stopReason: string) => void> = [];
  private nextRequest = 100;

  constructor() {
    activeFake = this;
  }

  host(label: string): AssistantChatHost {
    return {
      start: (background) => this.start(label, background === true),
      backgroundAvailable: async () => this.free(label),
      release: async () => { if (this.serviceListens && this.owner === label) this.owner = null; },
      stop: async () => {
        this.stops += 1;
        if (this.holdStop) await new Promise<void>((resolve) => this.heldStops.push(resolve));
        if (this.stopError) throw new Error(this.stopError);
        this.running = false;
      },
      transport: { send: async (line) => this.receive(label, line) },
      listen: async (l) => {
        this.views.set(label, l);
        return () => {
          if (this.views.get(label) === l) this.views.delete(label);
        };
      },
      // As the host: the owner hands the request over with its id, the host runs it once and answers keryx itself.
      sendToProject: async (project, text, newSession, requestId): Promise<boolean> => {
        if (label !== this.owner) throw new Error("The assistant chat is open in another view; open it here again to continue.");
        this.activity += 1;
        this.forwardCalls += 1;
        const key = String(requestId);
        if (this.inFlight.has(key) || this.settled.has(key)) return false;
        this.inFlight.add(key);
        this.forwarded.push({ project, text, newSession });
        if (this.holdSends) await new Promise<void>((resolve) => this.heldSends.push(resolve));
        this.inFlight.delete(key);
        this.settled.add(key);
        this.pending.delete(key);
        this.answers.push({ jsonrpc: "2.0", id: requestId, result: { opened: true, sessionId: "p-9" } });
        return true;
      },
      sessions: { read: () => this.storedId, write: (id) => { this.storedId = id; } },
      ...(this.projectsSource ? { projects: this.projectsSource } : {}),
    };
  }

  /** The line of a request keryx has not had answered yet. */
  pendingLine(id: string): string {
    return this.pending.get(id)!;
  }

  private emit(line: Json) {
    this.activity += 1;
    if (!this.owner) return;
    const l = this.views.get(this.owner);
    const text = JSON.stringify(line);
    queueMicrotask(() => l?.onMessage(text));
  }

  private update(sessionId: string, update: Update) {
    this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  }

  private free(label: string) {
    return this.serviceListens && (this.owner === null || this.owner === label);
  }

  private async start(label: string, background: boolean): Promise<AssistantStartInfo> {
    if (background) {
      this.backgroundStarts += 1;
      if (this.failBackground || !this.free(label)) throw new Error("The assistant does not run in the background now.");
    }
    this.starts += 1;
    this.beforeAttach?.();
    const previous = this.owner;
    this.owner = label;
    if (previous && previous !== label) this.views.get(previous)?.onDetached(label);
    const info = { keryxPath: "/app/keryx", source: "bundled" as const, note: null, logPath: "/l", minKeryxVersion: "0.5.0", canFallBack: false };
    if (this.usageError) {
      this.processes += 1;
      const l = this.views.get(label);
      queueMicrotask(() => l?.onExit({ code: 2, stderrTail: "error: unknown value 'assistant' for option '--profile'" }));
      return { ...info, attached: false, pendingRequests: [] };
    }
    // A send the host is running is not handed over.
    if (this.running) return { ...info, attached: true, pendingRequests: [...this.pending].filter(([id]) => !this.inFlight.has(id)).map(([, line]) => line) };
    this.running = true;
    this.processes += 1;
    this.pending.clear();
    return { ...info, attached: false, pendingRequests: [] };
  }

  /** keryx's request registry settled one of its requests (Telegram, the assistant, a wait that ran out): only the registry event, no cancel. */
  settleRequest(sessionId: string, requestId: string, state: "answered" | "withdrawn" | "expired" | "open") {
    if (state !== "open") this.pending.delete(requestId);
    this.registryStates.set(requestId, state);
    this.update(sessionId, { sessionUpdate: "_keryx/request", requestId, request: { id: "reg-1", kind: "question", state, settled: { to: state, by: "keryx", where: "keryx", at: "2026-12-19T10:00:00.000Z" } } });
  }

  /** The agent process exits under the current owner. */
  exit(code: number, stderrTail = "") {
    this.running = false;
    const l = this.owner ? this.views.get(this.owner) : undefined;
    l?.onExit({ code, stderrTail });
  }

  /** keryx asks the client something (an approval, a send to a project). */
  request(method: string, params: Json): string {
    this.activity += 1;
    const id = String(this.nextRequest++);
    const line = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    this.pending.set(id, line);
    const l = this.owner ? this.views.get(this.owner) : undefined;
    queueMicrotask(() => l?.onMessage(line));
    return id;
  }

  /** keryx starts a turn of its own in `sessionId` (a project's reply), announced as keryx announces it. */
  startProjectTurn(sessionId: string, turnId = "pt-1") {
    this.projectTurn = { sessionId, turnId };
    this.update(sessionId, { sessionUpdate: "_keryx/assistant/project_turn", phase: "started", turnId });
  }

  /** The text of that turn, as keryx streams it: a project session's reply handed to the assistant. */
  projectReplyText(sessionId: string, text: string, projectRequest?: Json) {
    this.update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text }, ...(projectRequest ? { _meta: { keryx: { projectRequest } } } : {}) });
  }

  /** That turn ends. */
  finishProjectTurn() {
    const turn = this.projectTurn;
    if (!turn) return;
    this.projectTurn = null;
    this.update(turn.sessionId, { sessionUpdate: "_keryx/assistant/project_turn", phase: "finished", turnId: turn.turnId });
  }

  releaseNew() {
    for (const f of this.heldNews.splice(0)) f();
  }

  get newsWaiting() {
    return this.heldNews.length;
  }

  releaseStop() {
    for (const f of this.heldStops.splice(0)) f();
  }

  get stopsWaiting() {
    return this.heldStops.length;
  }

  releaseSends() {
    for (const f of this.heldSends.splice(0)) f();
  }

  finishTurn(stopReason = "end_turn") {
    for (const f of this.held.splice(0)) f(stopReason);
  }

  private reply(id: unknown, result: unknown) {
    this.emit({ jsonrpc: "2.0", id, result });
  }

  private receive(label: string, line: string) {
    this.activity += 1;
    const msg = JSON.parse(line) as { id?: string | number; method?: string; params?: Json; result?: unknown; error?: unknown };
    this.attempts.push({ label, kind: msg.method ? "request" : "response", method: msg.method, owned: label === this.owner });
    if (label !== this.owner) throw new Error("The assistant chat is open in another view; open it here again to continue.");
    if (!msg.method) {
      this.pending.delete(String(msg.id));
      this.answers.push(msg as Json);
      return;
    }
    const p = msg.params ?? {};
    switch (msg.method) {
      case "initialize":
        this.afterInitialize?.();
        return this.reply(msg.id, { protocolVersion: 1, agentInfo: { version: "0.6.0" }, _meta: { keryx: { profile: "assistant" } } });
      case "session/new": {
        // As the service does: it names its one chat and replays nothing.
        if (this.hostedId) return this.reply(msg.id, { sessionId: this.hostedId, _meta: { keryx: { hostedChat: true } } });
        this.news += 1;
        const sessionId = `chat-${this.news}`;
        this.sessions.set(sessionId, []);
        if (this.holdNew) {
          this.heldNews.push(() => this.reply(msg.id, { sessionId }));
          return;
        }
        return this.reply(msg.id, { sessionId });
      }
      case "session/load": {
        const sessionId = String(p.sessionId);
        this.loads.push(sessionId);
        if (this.turnRunning) {
          this.loadOutcomes.push({ label, sessionId, ok: false });
          return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "a turn is already running", data: { condition: "session-busy" } } });
        }
        const history = this.sessions.get(sessionId);
        this.loadOutcomes.push({ label, sessionId, ok: history !== undefined });
        if (this.loadFailure) return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: this.loadFailure } });
        if (!history) return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: `Unknown ACP session: ${sessionId}` } });
        for (const u of history) this.update(sessionId, u);
        this.reply(msg.id, this.mode === null ? {} : { modes: { currentModeId: this.mode, availableModes: [{ id: "ask", name: "Ask" }, { id: "trust", name: "Trust" }] } });
        this.afterLoad?.();
        return;
      }
      case "session/set_mode":
        this.mode = String(p.modeId);
        return this.reply(msg.id, {});
      case "session/prompt": {
        if (this.refusePrompts > 0 || this.projectTurn) {
          if (!this.projectTurn) this.refusePrompts -= 1;
          this.refused += 1;
          return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "Invalid request", data: { condition: "session-busy" } } });
        }
        const sessionId = String(p.sessionId);
        const prompt = p.prompt as Array<{ text?: string }>;
        const text = prompt.map((b) => b.text ?? "").join("");
        this.prompts.push(text);
        this.promptMeta.push(p._meta);
        this.promptSessions.push(sessionId);
        const history = this.sessions.get(sessionId) ?? [];
        const answer = `You said: ${text}`;
        history.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        history.push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } });
        this.sessions.set(sessionId, history);
        const done = (stopReason: string) => {
          this.turnRunning = false;
          this.update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } });
          this.reply(msg.id, { stopReason });
        };
        this.turnRunning = true;
        if (this.holdPrompts) this.held.push(done);
        else done("end_turn");
        return;
      }
      case "session/cancel":
        this.cancels += 1;
        return this.finishTurn("cancelled");
      case "_keryx/assistant/desktop_projects":
        this.desktopProjects.push(p);
        return;
      case "_keryx/assistant/address_book":
        this.addressBookCalls += 1;
        if (this.addressBook === null) return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
        return this.reply(msg.id, this.addressBook);
      case "_keryx/assistant/incoming_undelivered":
        this.undelivered.push(p);
        return;
      case "_keryx/requests": {
        this.registryQueries.push(p);
        if (this.registryOff) break;
        const ids = (p.requestIds as string[] | undefined) ?? [];
        const requests = ids.flatMap((requestId) => {
          const state = this.registryStates.get(requestId);
          return state === undefined ? [] : [{ requestId, request: { id: `reg-${requestId}`, kind: "permission", state } }];
        });
        return this.reply(msg.id, { requests });
      }
      default:
        return this.emit({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
  }
}

interface Mounted {
  root: Root;
  el: HTMLElement;
  render(visible?: boolean): Promise<void>;
  unmount(): Promise<void>;
}

const mounted: Mounted[] = [];
/** The fake of the test that runs: `settle` watches its activity. */
let activeFake: FakeAssistant | null = null;

const CHAT_OPTIONS: AssistantChatOptions = { busyRetryMs: 5, sendRetryPollMs: 5, sendRetryDeadlineMs: 2_000 };

async function mount(fake: FakeAssistant, label: string, opts: { load?: () => Promise<AssistantStatusView>; loadPending?: () => Promise<PendingView[]>; visible?: boolean; chatOptions?: AssistantChatOptions; onSchedule?: (draft: unknown) => void } = {}): Promise<Mounted> {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const host = fake.host(label);
  const load = opts.load ?? (async () => STATUS);
  const chatOptions = opts.chatOptions ?? CHAT_OPTIONS;
  const render = async (visible = true) => {
    // As the window does with a view that is not the shown one (`RetainedView`).
    el.hidden = !visible;
    await React.act(async () => {
      root.render(<AssistantView chatHost={host} chatOptions={chatOptions} load={load} pollMs={3_600_000} visible={visible}
        {...(opts.loadPending ? { loadPending: opts.loadPending } : {})} {...(opts.onSchedule ? { onSchedule: opts.onSchedule } : {})} />);
    });
  };
  const m: Mounted = {
    root, el, render,
    unmount: async () => {
      await React.act(async () => root.unmount());
      el.remove();
    },
  };
  mounted.push(m);
  await render(opts.visible ?? true);
  return m;
}

beforeEach(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
  localStorage.clear();
});

/** Polls `done` until it holds, one real 5 ms step at a time, and fails after `timeoutMs` instead of hanging. */
async function waitFor(done: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}

const text = (el: Element) => el.textContent ?? "";
const button = (el: Element, label: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
const composer = (el: Element) => el.querySelector<HTMLTextAreaElement>(".assistant-chat textarea")!;

async function type(el: Element, value: string) {
  const area = composer(el);
  await React.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(async () => {
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/** New chat on a chat that has messages asks first; this answers the question with Start new chat. */
async function newChatConfirmed(el: Element) {
  await React.act(async () => button(el, "New chat")!.click());
  await React.act(async () => button(document.body, "Start new chat")!.click());
}

const ready = (m: Mounted) => () => !composer(m.el).disabled && !text(m.el).includes("Starting the assistant chat");

test("AC9: the view shows the chat (transcript and composer) beside the side section with process, sessions and pending", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const side = a.el.querySelector('aside[aria-label="Assistant status"]')!;
  expect(text(side)).toContain("Running, pid 7");
  expect(text(side)).toContain("Fix login");
  expect(text(side)).toContain("Sources covered: claude");
  expect(side.querySelectorAll('ul[aria-label="Pending requests"] li')).toHaveLength(1);
  expect(a.el.querySelector(".assistant-chat .transcript")).not.toBeNull();
  await type(a.el, "hello");
  await waitFor(() => text(a.el).includes("You said: hello"));
  expect(fake.storedId).toBe("chat-1");
});

test("AC9: switching projects and back keeps the same session id and transcript, and starts no second process", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "remember this");
  await waitFor(() => text(a.el).includes("You said: remember this"));

  // Another project's window opens the assistant: it attaches to the same process and loads the same session.
  const b = await mount(fake, "project-2");
  await waitFor(() => text(b.el).includes("You said: remember this"));
  expect(fake.processes).toBe(1);
  expect(fake.loads).toEqual(["chat-1"]);
  expect(fake.news).toBe(1);
  // The first window keeps its transcript and says the chat is elsewhere.
  await waitFor(() => text(a.el).includes("open in another window"));
  expect(text(a.el)).toContain("You said: remember this");
  expect(composer(a.el).disabled).toBe(true);

  // Back to the first window: Use here takes the chat back, on the same session, with no new process.
  await React.act(async () => button(a.el, "Use here")!.click());
  await waitFor(ready(a));
  expect(text(a.el)).toContain("You said: remember this");
  expect(fake.processes).toBe(1);
  expect(fake.loads).toEqual(["chat-1", "chat-1"]);
  expect(fake.storedId).toBe("chat-1");
  await waitFor(() => text(b.el).includes("open in another window"));
});

test("AC9: opening the view again (from the rail) takes the chat back; a hidden view raises no card", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  await waitFor(() => text(a.el).includes("open in another window"));
  await a.render(false);
  await a.render(true);
  await waitFor(ready(a));
  expect(fake.owner).toBe("project-1");
  expect(fake.processes).toBe(1);
  // A hidden view holds a card without drawing it.
  await a.render(false);
  fake.request("session/request_permission", { sessionId: "chat-1", toolCall: { toolCallId: "t1", title: "Send to alpha", kind: "other" },
    options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] });
  await settle();
  expect(document.body.querySelector(".permission-card")).toBeNull();
  await a.render(true);
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
});

test("AC9: a project view brought to the front takes the chat back by itself; a hidden assistant view does not", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  await waitFor(() => text(a.el).includes("open in another window"));
  // The assistant is not the selected view there: focus leaves the chat where it is.
  await a.render(false);
  await React.act(async () => { window.dispatchEvent(new window.Event("focus")); });
  await settle();
  expect(fake.owner).toBe("project-2");
  await a.render(true);
  await waitFor(ready(a));
  await b.render(true);
  await waitFor(() => text(b.el).includes("open in another window"));
  await React.act(async () => { window.dispatchEvent(new window.Event("focus")); });
  await waitFor(ready(b));
  expect(fake.owner).toBe("project-2");
  expect(fake.processes).toBe(1);
});

test("AC9: an approval card shows in the chat and its answer goes to keryx; a card left pending is handed to the next view", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  fake.request("session/request_permission", { sessionId: "chat-1", toolCall: { toolCallId: "t1", title: "Send to alpha", kind: "other" },
    options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] });
  await waitFor(() => document.body.querySelector(".permission-card") !== null);

  // Another view takes the chat before the operator answers: this view answers nothing (no "cancelled" goes out).
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  expect(fake.answers).toHaveLength(0);
  // A rejected send never reaches `answers`, so the attempts say what the old view tried: no response at all.
  await waitFor(() => text(a.el).includes("open in another window"));
  await settle();
  expect(fake.attempts.filter((x) => x.label === "project-1" && !x.owned)).toEqual([]);
  expect(fake.attempts.filter((x) => x.label === "project-1" && x.kind === "response")).toEqual([]);
  // The new owner raises the same card from the start answer, and its answer resolves the request once.
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  const allow = Array.from(document.body.querySelectorAll(".permission-card button")).find((el) => el.textContent?.startsWith("Allow once")) as HTMLButtonElement;
  await React.act(async () => allow.click());
  await waitFor(() => fake.answers.length === 1);
  expect(fake.answers[0]).toMatchObject({ id: "100", result: { outcome: { outcome: "selected", optionId: "allow" } } });
  expect(fake.pending.size).toBe(0);
});

test("an approval is a card above the chat's message box, not a dialog, and leaves focus alone", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const field = a.el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  field.focus();
  fake.request("session/request_permission", permissionParams("chat-1"));
  await waitFor(() => a.el.querySelector(".composer-dock .permission-card") !== null);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(field);
});

test("a question keryx closed elsewhere (its wait ran out) drops its card from the chat; the only word back is a cancel", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("session/request_permission", permissionParams("chat-1"));
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  fake.settleRequest("chat-1", id, "expired");
  await waitFor(() => document.body.querySelector(".permission-card") === null);
  await settle();
  // Like a `$/cancel_request` drop: never an option the operator did not pick (keryx drops the crossing word).
  expect(fake.answers).toHaveLength(1);
  expect(fake.answers[0]).toMatchObject({ id, result: { outcome: { outcome: "cancelled" } } });
});

test("registry: a question the request registry settled drops its card on the registry event alone; an open one stays", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("_keryx/ask_user", { sessionId: "chat-1", question: "Which format?", options: [{ label: "A", description: "" }, { label: "B", description: "" }], multiSelect: false });
  await waitFor(() => document.body.querySelector(".ask-card") !== null);
  // An `open` event (or one for another session) is not a close.
  fake.settleRequest("chat-1", id, "open");
  fake.settleRequest("chat-2", id, "withdrawn");
  await settle();
  expect(document.body.querySelector(".ask-card")).not.toBeNull();
  fake.settleRequest("chat-1", id, "withdrawn");
  await waitFor(() => document.body.querySelector(".ask-card") === null);
  await settle();
  // No `$/cancel_request` was needed; the only word back is the card's own cancel, never an option.
  expect(fake.answers).toHaveLength(1);
  expect(fake.answers[0]).toMatchObject({ id, result: { outcome: "cancelled" } });
});

test("a scheduled task agreed in the chat opens in the editor once the chat is on screen", async () => {
  const fake = new FakeAssistant();
  const opened: unknown[] = [];
  const a = await mount(fake, "project-1", { onSchedule: (draft) => opened.push(draft) });
  await waitFor(ready(a));
  await a.render(false);
  const draft = { project: "/work/orchard", request: { name: "overview", cadence: "0 9 * * *", prompt: "Look.", provider: "x", model: "y" } };
  const id = fake.request("_keryx/prepare_schedule", { sessionId: "chat-1", ...draft });
  await waitFor(() => fake.answers.some((answer) => answer.id === id));
  expect(fake.answers.at(-1)).toMatchObject({ id, result: { prepared: true } });
  expect(opened).toEqual([]);
  await a.render(true);
  expect(opened).toEqual([draft]);
});

test("registry: an answered event after the operator answered changes nothing", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("session/request_permission", permissionParams("chat-1"));
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  const allow = Array.from(document.body.querySelectorAll(".permission-card button")).find((el) => el.textContent?.startsWith("Allow once")) as HTMLButtonElement;
  await React.act(async () => allow.click());
  await waitFor(() => fake.answers.length === 1);
  fake.settleRequest("chat-1", id, "answered");
  await settle();
  expect(fake.answers).toHaveLength(1);
  expect(fake.answers[0]).toMatchObject({ id, result: { outcome: { outcome: "selected", optionId: "allow" } } });
});

test("slice 5: a card handed to the next view for a request keryx settled while no view listened is dropped after the attach", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("session/request_permission", permissionParams("chat-1"));
  fake.registryStates.set(id, "open");
  await waitFor(() => document.body.querySelector(".permission-card") !== null);

  // Another view takes the chat. The host hands it the request from its snapshot, but keryx settled the request (Telegram
  // allowed it) while the new view was still initializing: its `_keryx/request` update came before the card existed.
  fake.afterInitialize = () => fake.settleRequest("chat-1", id, "answered");
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  await waitFor(() => fake.registryQueries.length === 1);
  expect(fake.registryQueries[0]).toEqual({ sessionId: "chat-1", requestIds: [id] });
  await waitFor(() => document.body.querySelector(".permission-card") === null);
  await settle();
  // The card went as on a live close: its own cancel is the only word back, never an option.
  expect(fake.answers).toHaveLength(1);
  expect(fake.answers[0]).toMatchObject({ id, result: { outcome: { outcome: "cancelled" } } });
});

test("slice 5: a card whose request is still open stays after the attach, and so does one a keryx without the registry cannot say", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("session/request_permission", permissionParams("chat-1"));
  fake.registryStates.set(id, "open");
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  await waitFor(() => fake.registryQueries.length === 1);
  await settle();
  expect(document.body.querySelector(".permission-card")).not.toBeNull();
  expect(fake.answers).toHaveLength(0);

  // The registry off: the query is refused (-32601) and the card stays; the live updates still close it.
  fake.registryOff = true;
  const c = await mount(fake, "project-3");
  await waitFor(ready(c));
  await waitFor(() => fake.registryQueries.length === 2);
  await settle();
  expect(document.body.querySelector(".permission-card")).not.toBeNull();
  expect(text(c.el)).not.toContain("Could not");
});

test("send_to_project is answered through Desktop's forward", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  fake.request("_keryx/assistant/send_to_project", { sessionId: "chat-1", project: "/dev/alpha", text: "run the tests", newSession: true });
  await waitFor(() => fake.answers.length === 1);
  expect(fake.forwarded).toEqual([{ project: "/dev/alpha", text: "run the tests", newSession: true }]);
  expect(fake.answers[0]).toMatchObject({ result: { opened: true, sessionId: "p-9" } });
});

test("a send_to_project that reaches a view which lost the chat is refused and says the chat is open in another view", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  // Another view took the chat, and this view has not heard `detached` yet when a request still reaches it.
  fake.owner = "project-2";
  const id = fake.request("_keryx/assistant/send_to_project", { sessionId: "chat-1", project: "/dev/alpha", text: "run the tests", newSession: false });
  fake.views.get("project-1")!.onMessage(fake.pendingLine(id));
  // The refusal is answered to keryx, which the host refuses too; the client retries for about 6 s before it says so.
  await waitFor(() => text(a.el).includes("open in another view"), 10_000);
  expect(text(a.el)).toContain("Could not send keryx the answer to _keryx/assistant/send_to_project");
  // The host ran nothing for the view that no longer owns the chat.
  expect(fake.forwarded).toEqual([]);
  expect(fake.answers).toEqual([]);
}, 15_000);

test("F-006/F-007/F-008/F-009: a send the previous view is running is neither handed to the view that takes the chat nor delivered or answered twice", async () => {
  const fake = new FakeAssistant();
  fake.holdSends = true;
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  fake.request("_keryx/assistant/send_to_project", { sessionId: "chat-1", project: "/dev/beta", text: "run the tests", newSession: false });
  await waitFor(() => fake.forwarded.length === 1);
  // Another view takes the chat while the project's session has not taken the text yet.
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  await waitFor(() => text(a.el).includes("open in another window"));
  fake.releaseSends();
  await waitFor(() => fake.answers.length >= 1);
  await settle();
  expect(fake.forwarded).toEqual([{ project: "/dev/beta", text: "run the tests", newSession: false }]);
  expect(fake.answers).toEqual([{ jsonrpc: "2.0", id: "100", result: { opened: true, sessionId: "p-9" } }]);
  expect(fake.pending.size).toBe(0);
});

test("F-079: New chat starts a fresh session; the history is not replayed, and the next view loads only the new chat", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "old topic");
  await waitFor(() => text(a.el).includes("You said: old topic"));
  await newChatConfirmed(a.el);
  await waitFor(() => fake.storedId === "chat-2" && !text(a.el).includes("old topic"));
  expect(fake.news).toBe(2);
  await type(a.el, "new topic");
  await waitFor(() => text(a.el).includes("You said: new topic"));
  // Another window attaches to the same process and loads the new chat only.
  const b = await mount(fake, "project-2");
  await waitFor(() => text(b.el).includes("You said: new topic"));
  expect(text(b.el)).not.toContain("old topic");
  expect(fake.loads).toEqual(["chat-2"]);
  expect(fake.processes).toBe(1);
});

test("F-079: New chat waits while the assistant answers", async () => {
  const fake = new FakeAssistant();
  fake.holdPrompts = true;
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "long job");
  await waitFor(() => fake.turnRunning && button(a.el, "New chat")!.disabled);
  fake.finishTurn();
  await waitFor(() => !button(a.el, "New chat")!.disabled);
  expect(fake.news).toBe(1);
});

test("a turn another view started keeps running: the new view shows it as running and loads the whole chat when it ends", async () => {
  const fake = new FakeAssistant();
  fake.holdPrompts = true;
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "long job");
  await waitFor(() => fake.turnRunning);
  const b = await mount(fake, "project-2");
  await waitFor(() => text(b.el).includes("still answering a message sent from another window"));
  expect(composer(b.el).disabled).toBe(false);
  expect(fake.processes).toBe(1);
  // The retries while the turn runs were refused; none of them loaded the chat.
  await waitFor(() => fake.loadOutcomes.some((o) => o.label === "project-2" && !o.ok));
  expect(fake.loadOutcomes.some((o) => o.label === "project-2" && o.ok)).toBe(false);
  expect(text(b.el)).not.toContain("long job");
  fake.finishTurn();
  // The reload itself: keryx answered a session/load for this view, and its replay put the user's message in the transcript
  // (the answer "You said: long job" is also streamed live when the turn ends, so it proves nothing about the reload).
  await waitFor(() => fake.loadOutcomes.some((o) => o.label === "project-2" && o.sessionId === "chat-1" && o.ok));
  await waitFor(() => text(b.el).includes("long job") && !text(b.el).includes("still answering a message sent from another window"));
  expect(text(b.el)).toMatch(/long job[\s\S]*You said: long job/);
});

test("AC16: a --profile usage error shows the update keryx message, never the project noShell fatal", async () => {
  const fake = new FakeAssistant();
  fake.usageError = true;
  const a = await mount(fake, "project-1");
  await waitFor(() => text(a.el).includes("Update keryx"));
  const alert = a.el.querySelector('.assistant-chat [role="alert"]')!;
  expect(text(alert)).toContain("--profile assistant");
  expect(text(a.el)).not.toContain("has no shell profile");
  expect(composer(a.el).disabled).toBe(true);
  // After the update, Check again starts the newer keryx: one stop, one new start.
  fake.usageError = false;
  await React.act(async () => button(a.el, "Check again")!.click());
  await waitFor(ready(a));
  expect(fake.stops).toBe(1);
  expect(fake.processes).toBe(2);
});

test("AC16: when the agent process exits the view offers Restart, which starts exactly one new process", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "before the crash");
  await waitFor(() => text(a.el).includes("You said: before the crash"));
  await React.act(async () => fake.exit(1, "panic: out of memory"));
  await waitFor(() => text(a.el).includes("The assistant chat stopped"));
  expect(text(a.el)).toContain("exit code 1");
  expect(text(a.el)).toContain("panic: out of memory");
  expect(composer(a.el).disabled).toBe(true);
  // Two quick presses: one restart, one new process.
  const restart = button(a.el, "Restart")!;
  await React.act(async () => {
    restart.click();
    restart.click();
  });
  await waitFor(ready(a));
  expect(fake.stops).toBe(1);
  expect(fake.processes).toBe(2);
  // The restarted chat reopens the same session.
  expect(fake.loads).toEqual(["chat-1"]);
  await waitFor(() => text(a.el).includes("You said: before the crash"));
});

test("F-176: a view left while Restart waits for the stop starts no new process and keeps no listener", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "welcome");
  await waitFor(ready(a));
  await React.act(async () => fake.exit(1, "panic"));
  await waitFor(() => text(a.el).includes("The assistant chat stopped"));
  fake.holdStop = true;
  await React.act(async () => button(a.el, "Restart")!.click());
  await waitFor(() => fake.stopsWaiting === 1);
  // Back: the view unmounts while keryx is still stopping.
  await a.unmount();
  fake.releaseStop();
  await settle();
  expect(fake.starts).toBe(1);
  expect(fake.processes).toBe(1);
  expect(fake.views.has("welcome")).toBe(false);
});

test("a stored session keryx no longer knows opens a new chat quietly", async () => {
  const fake = new FakeAssistant();
  fake.storedId = "chat-gone";
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  expect(fake.loads).toEqual(["chat-gone"]);
  expect(fake.storedId).toBe("chat-1");
  expect(a.el.querySelector('.session-banners [class*="tone-warn"]')).toBeNull();
});

// The composer queue (operator decision on T11): the project sessions' queue, drained by the same reducer arbiter.

const queueRows = (el: Element) => Array.from(el.querySelectorAll(".queue-panel .queue-row-text")).map((r) => r.textContent);
/**
 * Lets everything already under way finish, then returns: flushes microtasks and React, and lets one real timer pass
 * (longer than the chat's 5 ms busy retry), until the fake has done nothing new for three rounds in a row. For a check
 * that something did NOT happen. It does not wait for the 250 ms update batch (that only draws, it sends nothing).
 */
async function settle() {
  let quiet = 0;
  let seen = -1;
  for (let i = 0; i < 200 && quiet < 3; i += 1) {
    await React.act(async () => {
      for (let n = 0; n < 5; n += 1) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 8));
    });
    const now = activeFake?.activity ?? 0;
    if (now === seen) quiet += 1;
    else { quiet = 0; seen = now; }
  }
}

test("settle also waits for work that sits behind a timer", async () => {
  const fake = new FakeAssistant();
  setTimeout(() => { fake.activity += 1; }, 20);
  const before = fake.activity;
  await settle();
  expect(fake.activity).toBe(before + 1);
});

async function runningTurn(fake: FakeAssistant, first = "first") {
  fake.holdPrompts = true;
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, first);
  await waitFor(() => fake.turnRunning);
  return a;
}

test("queue: Enter while the assistant answers queues the message, which is sent once after the turn ends", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "second");
  await waitFor(() => queueRows(a.el).length === 1);
  expect(queueRows(a.el)).toEqual(["second"]);
  expect(composer(a.el).value).toBe("");
  expect(fake.prompts).toEqual(["first"]);
  fake.finishTurn();
  await waitFor(() => fake.prompts.length === 2);
  await waitFor(() => queueRows(a.el).length === 0);
  fake.finishTurn();
  await waitFor(() => text(a.el).includes("You said: second"));
  await settle();
  expect(fake.prompts).toEqual(["first", "second"]);
});

test("queue: a queued message can be edited or removed before it goes", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "drop me");
  await type(a.el, "fix me");
  await waitFor(() => queueRows(a.el).length === 2);
  await React.act(async () => a.el.querySelector<HTMLButtonElement>('button[aria-label="Delete queued message 1"]')!.click());
  await waitFor(() => queueRows(a.el).length === 1);
  await React.act(async () => a.el.querySelector<HTMLButtonElement>('button[aria-label="Edit queued message 1"]')!.click());
  const editor = a.el.querySelector<HTMLTextAreaElement>(".queue-row-editor textarea")!;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "fixed");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(async () => button(a.el, "Save")!.click());
  await waitFor(() => queueRows(a.el)[0] === "fixed");
  fake.finishTurn();
  await waitFor(() => fake.prompts.length === 2);
  expect(fake.prompts).toEqual(["first", "fixed"]);
});

test("queue: Stop pauses the queue; nothing goes until Resume queue", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "after stop");
  await waitFor(() => queueRows(a.el).length === 1);
  await React.act(async () => a.el.querySelector<HTMLButtonElement>('.assistant-chat button[aria-label="Stop"]')!.click());
  await waitFor(() => fake.cancels === 1 && button(a.el, "Resume queue") !== undefined);
  await waitFor(() => a.el.querySelector('.assistant-chat button[aria-label="Stop"]') === null);
  await settle();
  expect(fake.prompts).toEqual(["first"]);
  expect(queueRows(a.el)).toEqual(["after stop"]);
  await React.act(async () => button(a.el, "Resume queue")!.click());
  await waitFor(() => fake.prompts.length === 2);
  expect(fake.prompts).toEqual(["first", "after stop"]);
});

test("queue: a view that loses the chat keeps its queue unsent; Use here brings it back paused", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "waiting");
  await waitFor(() => queueRows(a.el).length === 1);
  // Another window takes the chat while the turn runs: this view keeps the message and sends nothing.
  const b = await mount(fake, "project-2");
  await waitFor(() => text(a.el).includes("open in another window"));
  fake.finishTurn();
  await waitFor(() => text(b.el).includes("You said: first"));
  await settle();
  expect(queueRows(a.el)).toEqual(["waiting"]);
  expect(fake.prompts).toEqual(["first"]);
  // Use here: the same message comes back paused, and goes only when the operator resumes the queue.
  await React.act(async () => button(a.el, "Use here")!.click());
  await waitFor(() => ready(a)() && button(a.el, "Resume queue") !== undefined);
  await settle();
  expect(queueRows(a.el)).toEqual(["waiting"]);
  expect(fake.prompts).toEqual(["first"]);
  await React.act(async () => button(a.el, "Resume queue")!.click());
  await waitFor(() => fake.prompts.length === 2);
  expect(fake.prompts).toEqual(["first", "waiting"]);
});

// ---- review r2 F-027: nothing runs in the old session while New chat waits for keryx ----

test("R2 F-027: while New chat waits for session/new the composer is held and says so; the next message goes to the new chat", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "old topic");
  await waitFor(() => text(a.el).includes("You said: old topic"));
  fake.holdNew = true;
  await newChatConfirmed(a.el);
  await waitFor(() => fake.newsWaiting === 1);
  expect(composer(a.el).disabled).toBe(true);
  expect(composer(a.el).placeholder).toContain("Starting a new chat");
  await type(a.el, "sent during new chat");
  await settle();
  expect(fake.prompts).toEqual(["old topic"]);
  fake.releaseNew();
  await waitFor(() => fake.storedId === "chat-2" && ready(a)());
  await type(a.el, "first in the new chat");
  await waitFor(() => text(a.el).includes("You said: first in the new chat"));
  expect(fake.promptSessions).toEqual(["chat-1", "chat-2"]);
});

test("R2 F-027: a queue resumed while New chat waits for session/new sends nothing into the old session", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "after stop");
  await waitFor(() => queueRows(a.el).length === 1);
  await React.act(async () => a.el.querySelector<HTMLButtonElement>('.assistant-chat button[aria-label="Stop"]')!.click());
  await waitFor(() => fake.cancels === 1 && button(a.el, "Resume queue") !== undefined && !button(a.el, "New chat")!.disabled);
  fake.holdNew = true;
  await newChatConfirmed(a.el);
  await waitFor(() => fake.newsWaiting === 1);
  await React.act(async () => button(a.el, "Resume queue")!.click());
  await settle();
  expect(fake.prompts).toEqual(["first"]);
  fake.releaseNew();
  await waitFor(() => fake.storedId === "chat-2" && ready(a)());
  await settle();
  expect(fake.promptSessions).toEqual(["chat-1"]);
});

// ---- flow 542 T13: the chat hook's deferred findings and New chat's two owner decisions ----

const permissionParams = (sessionId: string) => ({
  sessionId,
  toolCall: { toolCallId: "t1", title: "Send to alpha", kind: "other" },
  options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
});
const allowOnce = () => Array.from(document.body.querySelectorAll(".permission-card button")).find((el) => el.textContent?.startsWith("Allow once")) as HTMLButtonElement;

test("r1 F-012: a request for the stored session that lands while the chat initializes raises its card, not a cancel", async () => {
  const fake = new FakeAssistant();
  fake.storedId = "chat-1";
  fake.sessions.set("chat-1", []);
  fake.afterInitialize = () => { fake.request("session/request_permission", permissionParams("chat-1")); };
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  expect(fake.answers).toEqual([]);
});

test("r1 F-067: a request seen live and again in the start answer raises one card and is answered once", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("session/request_permission", permissionParams("chat-1"));
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  // Another window takes the chat; the request is both in the start answer and delivered live while it loads.
  let liveCopies = 0;
  fake.afterLoad = () => { liveCopies += 1; fake.views.get("project-2")?.onMessage(fake.pendingLine(id)); };
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  // The duplicate really was delivered live right after the load, so the single card below is the dedupe's doing.
  expect(liveCopies).toBe(1);
  await waitFor(() => document.body.querySelector(".permission-card") !== null);
  await React.act(async () => allowOnce().click());
  await settle();
  await waitFor(() => fake.answers.length >= 1);
  expect(fake.answers).toHaveLength(1);
  expect(document.body.querySelector(".permission-card")).toBeNull();
});

test("cards the service sends again once the reopened chat is ready are not raised twice", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const card = (question: string) => fake.request("_keryx/ask_user", {
    sessionId: "chat-1", question, options: [{ label: "Continue", description: "" }, { label: "Dismiss", description: "" }], multiSelect: false, _meta: { keryx: { standing: true } },
  });
  const ids = ["one: done. Continue this session?", "two: stopped. Continue this session?", "three: done. Continue this session?"].map(card);
  await waitFor(() => text(a.el).includes("2 more waiting"));
  const b = await mount(fake, "project-2");
  await waitFor(ready(b));
  // The service answers the load first and sends its open cards after it, when the start answer has raised them already.
  await React.act(async () => { for (const id of ids) fake.views.get("project-2")!.onMessage(fake.pendingLine(id)); });
  await settle();
  expect(text(b.el)).toContain("2 more waiting");
  expect(fake.answers).toEqual([]);
});

test("r1 F-072: the warning that Restart could not stop keryx first survives the reconnect", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await React.act(async () => fake.exit(1, "panic"));
  await waitFor(() => text(a.el).includes("The assistant chat stopped"));
  fake.stopError = "stop timed out";
  await React.act(async () => button(a.el, "Restart")!.click());
  await waitFor(ready(a));
  expect(text(a.el)).toContain("could not be stopped first: stop timed out");
});

test("r2 F-048: New chat carries a queue that is not empty into the new chat, paused; nothing goes until the operator resumes it", async () => {
  const fake = new FakeAssistant();
  const a = await runningTurn(fake);
  await type(a.el, "after stop");
  await waitFor(() => queueRows(a.el).length === 1);
  await React.act(async () => a.el.querySelector<HTMLButtonElement>('.assistant-chat button[aria-label="Stop"]')!.click());
  await waitFor(() => fake.cancels === 1 && button(a.el, "Resume queue") !== undefined && !button(a.el, "New chat")!.disabled);
  await newChatConfirmed(a.el);
  await waitFor(() => fake.storedId === "chat-2" && ready(a)());
  await settle();
  expect(queueRows(a.el)).toEqual(["after stop"]);
  expect(button(a.el, "Resume queue")).not.toBeUndefined();
  expect(fake.prompts).toEqual(["first"]);
  await React.act(async () => button(a.el, "Resume queue")!.click());
  await waitFor(() => fake.prompts.length === 2);
  expect(fake.promptSessions).toEqual(["chat-1", "chat-2"]);
  expect(fake.prompts[1]).toBe("after stop");
});

test("r2 F-044: New chat asks first when the chat has messages; Cancel changes nothing, Start new chat opens it", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "keep me");
  await waitFor(() => text(a.el).includes("You said: keep me"));
  await React.act(async () => button(a.el, "New chat")!.click());
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  expect(fake.news).toBe(1);
  await React.act(async () => button(document.body, "Cancel")!.click());
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await settle();
  expect(fake.news).toBe(1);
  expect(text(a.el)).toContain("keep me");
  await newChatConfirmed(a.el);
  await waitFor(() => fake.storedId === "chat-2");
  expect(fake.news).toBe(2);
});

test("r2 F-044: New chat on an empty chat starts without asking", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await React.act(async () => button(a.el, "New chat")!.click());
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await waitFor(() => fake.storedId === "chat-2");
  expect(fake.news).toBe(2);
});

test("r1 F-HL-001: a New chat another window finished between the stored-id read and the attach is the chat this view opens", async () => {
  const fake = new FakeAssistant();
  fake.sessions.set("chat-1", []);
  fake.sessions.set("chat-2", []);
  fake.storedId = "chat-1";
  // The other window's session/new answered and it wrote chat-2, after this view read chat-1 and before it attached.
  fake.beforeAttach = () => { fake.storedId = "chat-2"; };
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  expect(fake.loads).toEqual(["chat-2"]);
  expect(fake.storedId).toBe("chat-2");
});

test("r1 F-PERF-001: request ids are kept only for the start's replay, not for the whole connection", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  const id = fake.request("_keryx/assistant/send_to_project", { sessionId: "chat-1", project: "/dev/alpha", text: "one", newSession: false });
  await waitFor(() => fake.forwardCalls === 1);
  // The same line again, long after the start: a bounded set no longer remembers it, so the host is asked again (and it
  // drops the repeat itself). An unbounded one would have swallowed it here and grown by one id per request.
  await React.act(async () => fake.views.get("project-1")!.onMessage(JSON.stringify({ jsonrpc: "2.0", id, method: "_keryx/assistant/send_to_project", params: { sessionId: "chat-1", project: "/dev/alpha", text: "one", newSession: false } })));
  await waitFor(() => fake.forwardCalls === 2);
  expect(fake.forwarded).toHaveLength(1);
});

test("r1 F-FE-001: the New chat question is not drawn, and holds no Esc layer, while the view is hidden", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await type(a.el, "keep me");
  await waitFor(() => text(a.el).includes("You said: keep me"));
  await React.act(async () => button(a.el, "New chat")!.click());
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  await a.render(false);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  // Shown again, the question is gone: it was not left waiting behind the hidden view.
  await a.render(true);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(fake.news).toBe(1);
});

test("a message from the Telegram topic is sent like a typed one and shows in the chat", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a");
  await waitFor(ready(view));
  await React.act(async () => {
    fake.request("_keryx/assistant/incoming", { id: "1", text: "list my projects", at: new Date().toISOString() });
  });
  await waitFor(() => fake.answers.length > 0);
  expect(text(view.el)).toContain("list my projects");
  expect(fake.answers.at(-1)).toMatchObject({ result: { accepted: true } });
  // keryx is told which message it is; one typed here names none.
  await waitFor(() => fake.promptMeta.length === 1);
  expect(fake.promptMeta).toEqual([{ keryx: { incomingId: "1" } }]);
});

test("a send refused as busy (keryx's own turn took the chat first) goes again and runs", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a");
  await waitFor(ready(view));
  fake.refusePrompts = 2;
  await type(view.el, "still there?");
  await waitFor(() => text(view.el).includes("You said: still there?"));
  expect(fake.refused).toBe(2);
  expect(fake.prompts).toEqual(["still there?"]);
  expect(text(view.el)).not.toContain("was not sent");
});

test("a Telegram message keryx keeps refusing as busy fails once the deadline passes, and its topic is told", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a", { chatOptions: { ...CHAT_OPTIONS, sendRetryDeadlineMs: 60 } });
  await waitFor(ready(view));
  fake.refusePrompts = 1_000_000;
  await React.act(async () => {
    fake.request("_keryx/assistant/incoming", { id: "tg-7", text: "Ты тут?", at: new Date().toISOString() });
  });
  await waitFor(() => fake.undelivered.length > 0);
  expect(fake.answers.at(-1)).toMatchObject({ result: { accepted: true } });
  expect(fake.undelivered).toEqual([{ id: "tg-7" }]);
  expect(fake.refused).toBeGreaterThan(1);
  expect(fake.prompts).toEqual([]);
  await waitFor(() => text(view.el).includes("The assistant stayed busy and the message was not sent. Send it again."));
});

test("a refused send outlasts keryx's 5 min permission wait and 7 min of retries in a turn it started itself", () => {
  expect(SEND_RETRY_DEADLINE_MS).toBeGreaterThan((5 + 7) * 60_000);
});

test("keryx's own turn (a project's reply) holds the chat busy: a Telegram message queues behind it and goes when it ends", async () => {
  const fake = new FakeAssistant();
  // No fallback timer to speak of: only the turn's end can send it again.
  const view = await mount(fake, "a", { chatOptions: { busyRetryMs: 5, sendRetryPollMs: 3_600_000 } });
  await waitFor(ready(view));
  await React.act(async () => fake.startProjectTurn(fake.storedId!));
  // The operator's message is sent the instant the composer sees the chat free (it raced the project turn).
  await React.act(async () => {
    fake.request("_keryx/assistant/incoming", { id: "tg-1", text: "status?", at: new Date().toISOString() });
  });
  await waitFor(() => fake.answers.length > 0);
  // Queued behind the project turn, or refused by it: either way it has not run yet.
  expect(fake.prompts).toEqual([]);
  await React.act(async () => fake.finishProjectTurn());
  await waitFor(() => text(view.el).includes("You said: status?"), 500);
  expect(fake.undelivered).toEqual([]);
});

test("a refused send that raced keryx's own turn goes again when that turn ends", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a", { chatOptions: { busyRetryMs: 5, sendRetryPollMs: 3_600_000 } });
  await waitFor(ready(view));
  // keryx's turn takes the chat between the operator's Enter and the prompt's arrival: the send is refused.
  fake.projectTurn = { sessionId: fake.storedId!, turnId: "pt-race" };
  await type(view.el, "and the build?");
  await waitFor(() => fake.refused === 1);
  // Only now does the view hear the turn started (the notification was on its way), then that it ended.
  await React.act(async () => {
    fake.projectTurn = null;
    fake.startProjectTurn(fake.storedId!, "pt-race");
  });
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  expect(fake.prompts).toEqual([]);
  // The turn's end sends it at once: well inside the shortest fixed wait a timer would have used (1 s).
  await React.act(async () => fake.finishProjectTurn());
  await waitFor(() => text(view.el).includes("You said: and the build?"), 300);
});

test("a Telegram message with the same text as a typed one keeps its own id: its topic is told when it alone fails", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a");
  await waitFor(ready(view));
  fake.holdPrompts = true;
  await type(view.el, "ok");
  await waitFor(() => fake.prompts.length === 1);
  // The same words from Telegram while the typed one runs: queued, with their own id.
  await React.act(async () => {
    fake.request("_keryx/assistant/incoming", { id: "tg-ok", text: "ok", at: new Date().toISOString() });
  });
  await waitFor(() => queueRows(view.el).length === 1);
  fake.holdPrompts = false;
  fake.refusePrompts = 1_000_000;
  // The typed "ok" ends well; the Telegram "ok" then goes from the queue and keryx stays busy until the deadline.
  await React.act(async () => fake.finishTurn());
  await waitFor(() => fake.undelivered.length > 0);
  expect(fake.undelivered).toEqual([{ id: "tg-ok" }]);
});

test("a Telegram message waiting out a busy chat is not dropped when another view takes the chat: it is queued again, paused", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "a", { chatOptions: { busyRetryMs: 5, sendRetryPollMs: 5, sendRetryDeadlineMs: 60_000 } });
  await waitFor(ready(a));
  fake.refusePrompts = 1_000_000;
  await React.act(async () => {
    fake.request("_keryx/assistant/incoming", { id: "tg-9", text: "still waiting", at: new Date().toISOString() });
  });
  await waitFor(() => fake.refused >= 1);
  // Another window opens the assistant and takes the chat while the message waits.
  await mount(fake, "b");
  await waitFor(() => queueRows(a.el).length === 1);
  expect(queueRows(a.el)).toEqual(["still waiting"]);
  expect(button(a.el, "Resume queue")).not.toBeUndefined();
  // Use here, then Resume: it goes, and a failure would still name its Telegram id.
  fake.refusePrompts = 0;
  await React.act(async () => button(a.el, "Use here")!.click());
  await waitFor(() => ready(a)() && button(a.el, "Resume queue") !== undefined);
  await React.act(async () => button(a.el, "Resume queue")!.click());
  await waitFor(() => text(a.el).includes("You said: still waiting"));
  expect(fake.undelivered).toEqual([]);
});

test("the chat has the same voice buttons as a project session, and none where voice is not available", async () => {
  const button = (el: HTMLElement, label: string) => el.querySelector(`button[aria-label="${label}"]`);
  const silent = await mount(new FakeAssistant(), "no-voice");
  await React.act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(button(silent.el, "Dictate")).toBeNull();
  expect(button(silent.el, "Read replies aloud")).toBeNull();
  await silent.unmount();

  fakeVoice = { kesha: true, dictation: true, speech: true };
  try {
    const spoken = await mount(new FakeAssistant(), "voice");
    await React.act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(button(spoken.el, "Dictate")).not.toBeNull();
    expect(button(spoken.el, "Read replies aloud")).not.toBeNull();
  } finally {
    fakeVoice = null;
  }
});

// Live test 2026-12-18: the assistant listed only keryx's project registry, never the projects open in Desktop.
test("the chat tells keryx the projects Desktop knows before its session opens, and again on each change", async () => {
  const fake = new FakeAssistant();
  let list = [{ path: "/work/keryx", name: "Keryx" }, { path: "/work/goodea" }];
  let changed: (() => void) | null = null;
  fake.projectsSource = {
    read: async () => list,
    watch: (update) => {
      changed = update;
      return () => { changed = null; };
    },
  };
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  expect(fake.desktopProjects).toEqual([{ projects: list }]);
  const methods = fake.attempts.map((attempt) => attempt.method);
  const told = methods.indexOf("_keryx/assistant/desktop_projects");
  expect(told > methods.indexOf("initialize") && told < methods.indexOf("session/new")).toBe(true);

  list = [...list, { path: "/work/roomyx" }];
  await React.act(async () => changed?.());
  await waitFor(() => fake.desktopProjects.length === 2);
  expect(fake.desktopProjects[1]).toEqual({ projects: list });
});

test("a project list that cannot be read is not sent, and the chat still opens", async () => {
  const fake = new FakeAssistant();
  fake.projectsSource = { read: async () => null, watch: () => () => {} };
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  expect(fake.desktopProjects).toEqual([]);
});

test("project lists read out of order: only the latest read is sent", async () => {
  const fake = new FakeAssistant();
  const reads: Array<(list: Array<{ path: string }>) => void> = [];
  let changed: (() => void) | null = null;
  fake.projectsSource = {
    read: () => new Promise((resolve) => reads.push(resolve)),
    watch: (update) => {
      changed = update;
      return () => { changed = null; };
    },
  };
  const a = await mount(fake, "project-1");
  await waitFor(() => reads.length === 1);
  reads[0]!([{ path: "/work/first" }]);
  await waitFor(ready(a));
  await React.act(async () => changed?.());
  await React.act(async () => changed?.());
  await waitFor(() => reads.length === 3);
  // The newer read answers first, the older one after it.
  await React.act(async () => reads[2]!([{ path: "/work/newest" }]));
  await React.act(async () => reads[1]!([{ path: "/work/older" }]));
  await waitFor(() => fake.desktopProjects.length === 2);
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(fake.desktopProjects).toEqual([{ projects: [{ path: "/work/first" }] }, { projects: [{ path: "/work/newest" }] }]);
});

// Review D-F01: a send that failed (the composer is already cleared) can be edited and sent again.
test("D-F01: a message that was not sent can be edited and sent again", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a", { chatOptions: { ...CHAT_OPTIONS, sendRetryDeadlineMs: 40 } });
  await waitFor(ready(view));
  fake.refusePrompts = 1_000_000;
  await type(view.el, "first try");
  await waitFor(() => text(view.el).includes("Not sent"));
  fake.refusePrompts = 0;
  const edit = Array.from(view.el.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.getAttribute("aria-label") === "Edit message")!;
  expect(edit.disabled).toBe(false);
  await React.act(async () => edit.click());
  const area = view.el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit sent message"]')!;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "second try");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(async () => button(view.el, "Send as new message")!.click());
  await waitFor(() => fake.prompts.includes("second try"));
  expect(fake.prompts).toEqual(["second try"]);
});

// Review D-F02: the draft belongs to the chat, not to a session id, so New chat does not hide it.
test("D-F02: a typed draft survives New chat", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a");
  await waitFor(ready(view));
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composer(view.el), "half-typed");
    composer(view.el).dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(async () => button(view.el, "New chat")!.click());
  await waitFor(() => fake.storedId === "chat-2");
  await waitFor(ready(view));
  expect(composer(view.el).value).toBe("half-typed");
});

// Review D-F05: a load failure that is not "unknown session" keeps the stored id and offers Restart.
test("D-F05: a stored session that fails to load for another reason is kept, not replaced", async () => {
  const fake = new FakeAssistant();
  fake.storedId = "chat-keep";
  fake.sessions.set("chat-keep", []);
  fake.loadFailure = "disk hiccup";
  const view = await mount(fake, "a");
  await waitFor(() => text(view.el).includes("disk hiccup"));
  expect(fake.storedId).toBe("chat-keep");
  expect(fake.news).toBe(0);
  fake.loadFailure = null;
  await React.act(async () => button(view.el, "Restart")!.click());
  await waitFor(ready(view));
  expect(fake.loads.at(-1)).toBe("chat-keep");
  expect(fake.storedId).toBe("chat-keep");
});

// AV-0.4: a project session's reply relayed into the chat is not the owner's message, so it has no Edit.
test("AV-0.4: a project session's reply has no Edit action, the owner's own message keeps it", async () => {
  const fake = new FakeAssistant();
  const view = await mount(fake, "a");
  await waitFor(ready(view));
  await type(view.el, "ask the project");
  await waitFor(() => fake.prompts.includes("ask the project"));
  await React.act(async () => {
    fake.startProjectTurn(fake.storedId!);
    fake.projectReplyText(fake.storedId!, "The project says: done");
  });
  await waitFor(() => text(view.el).includes("The project says: done"));
  expect(text(view.el)).toContain("Reply from a project session");
  const rows = Array.from(view.el.querySelectorAll(".turn-user"));
  const edits = (row: Element) => Array.from(row.querySelectorAll("button")).filter((b) => b.getAttribute("aria-label") === "Edit message");
  const reply = rows.find((r) => r.textContent?.includes("The project says: done"))!;
  const own = rows.find((r) => r.textContent?.includes("ask the project"))!;
  expect(edits(reply)).toHaveLength(0);
  expect(edits(own)).toHaveLength(1);
});

// ADR-0005 slice 3: the `@` popup above the chat input.
const BOOK = {
  enabled: true,
  projects: [
    { handle: "alpha", name: "alpha", path: "/dev/alpha" },
    { handle: "beta", name: "Beta app", path: "/dev/beta" },
  ],
  sessions: [{ sessionId: "p-1", project: "/dev/alpha", source: "claude" }],
};
const options = (el: Element) => Array.from(el.querySelectorAll<HTMLElement>('.assistant-chat [role="option"]'));
const key = async (el: Element, k: string) => {
  await React.act(async () => {
    composer(el).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
};
async function typeRaw(el: Element, value: string) {
  const area = composer(el);
  await React.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(area, value);
    area.setSelectionRange(value.length, value.length);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("@ popup: with the address book on it lists projects, waiting requests and running sessions; Enter inserts the project's handle", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = BOOK;
  const a = await mount(fake, "project-1", { loadPending: async () => STATUS.pending });
  await waitFor(ready(a));
  await typeRaw(a.el, "@");
  await waitFor(() => options(a.el).length > 0);
  const sections = Array.from(a.el.querySelectorAll(".assistant-chat .slash-group")).map((g) => g.textContent);
  expect(sections).toEqual(["Projects", "Waiting on you", "Running"]);
  expect(a.el.querySelector('.assistant-chat [role="listbox"]')?.getAttribute("aria-label")).toBe("Project mentions");
  const rows = options(a.el).map((o) => o.textContent);
  expect(rows).toContain("@alphaalpha");
  expect(rows).toContain("@betaBeta app · beta");
  // The running session is shown with its project's handle.
  expect(options(a.el).at(-1)?.textContent).toContain("@alpha");
  expect(composer(a.el).getAttribute("aria-activedescendant")).toBe(options(a.el)[0]!.id);
  await key(a.el, "ArrowDown");
  await key(a.el, "Enter");
  expect(composer(a.el).value).toBe("@beta ");
  expect(options(a.el)).toHaveLength(0);
});

test("@ popup: typing filters the projects by handle or name; Escape closes it", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = BOOK;
  const a = await mount(fake, "project-1", { loadPending: async () => [] });
  await waitFor(ready(a));
  await typeRaw(a.el, "ask @bet");
  await waitFor(() => options(a.el).length > 0);
  expect(options(a.el).map((o) => o.textContent)).toEqual(["@betaBeta app · beta"]);
  await key(a.el, "Tab");
  expect(composer(a.el).value).toBe("ask @beta ");
  await typeRaw(a.el, "ask @beta @al");
  await waitFor(() => options(a.el).length > 0);
  await key(a.el, "Escape");
  expect(options(a.el)).toHaveLength(0);
});

test("@ popup: a click on a project inserts its handle", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = BOOK;
  const a = await mount(fake, "project-1", { loadPending: async () => [] });
  await waitFor(ready(a));
  await typeRaw(a.el, "@");
  await waitFor(() => options(a.el).length > 0);
  await React.act(async () => {
    options(a.el)[0]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
  expect(composer(a.el).value).toBe("@alpha ");
});

test("@ popup: a running session inserts its project's handle", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = { ...BOOK, projects: [BOOK.projects[0]!] };
  const a = await mount(fake, "project-1", { loadPending: async () => [] });
  await waitFor(ready(a));
  await typeRaw(a.el, "@");
  await waitFor(() => options(a.el).length === 2);
  await key(a.el, "ArrowDown");
  await key(a.el, "Enter");
  expect(composer(a.el).value).toBe("@alpha ");
});

test("@ popup: projects and sessions show before the requests are read, and the late rows leave the highlight where it is", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = { ...BOOK, projects: [BOOK.projects[0]!] };
  let popupOpen = false;
  let answer = (_: typeof STATUS.pending) => {};
  const a = await mount(fake, "project-1", {
    loadPending: () => (popupOpen ? new Promise<typeof STATUS.pending>((resolve) => { answer = resolve; }) : Promise.resolve([])),
  });
  await waitFor(ready(a));
  popupOpen = true;
  await typeRaw(a.el, "@");
  await waitFor(() => options(a.el).length === 2);
  await key(a.el, "ArrowDown");
  const running = options(a.el)[1]!.textContent;
  await React.act(async () => answer(STATUS.pending));
  await waitFor(() => options(a.el).length === 3);
  const selected = options(a.el).filter((o) => o.getAttribute("aria-selected") === "true");
  expect(selected.map((o) => o.textContent)).toEqual([running]);
});

test("@ popup: a waiting request opens its detail, and the @ leaves the text", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = { ...BOOK, sessions: [] };
  const a = await mount(fake, "project-1", { loadPending: async () => STATUS.pending });
  await waitFor(ready(a));
  await typeRaw(a.el, "see @");
  await waitFor(() => options(a.el).length === 3);
  const request = options(a.el).find((o) => o.textContent?.includes("Bash"))!;
  await React.act(async () => {
    request.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
  expect(composer(a.el).value).toBe("see ");
  await waitFor(() => document.body.querySelector('[role="dialog"]') !== null);
  expect(text(document.body.querySelector('[role="dialog"]')!)).toContain("Bash");
});

test("@ popup: it stays closed when keryx has the address book off", async () => {
  const off = new FakeAssistant();
  off.addressBook = { enabled: false, projects: [], sessions: [] };
  const a = await mount(off, "project-1", { loadPending: async () => STATUS.pending });
  await waitFor(ready(a));
  await typeRaw(a.el, "@");
  await waitFor(() => off.addressBookCalls > 0);
  await settle();
  expect(options(a.el)).toHaveLength(0);
  expect(composer(a.el).hasAttribute("aria-expanded")).toBe(false);
});

test("@ popup: a keryx too old for the method opens nothing, and Enter still sends", async () => {
  const old = new FakeAssistant();
  const b = await mount(old, "project-1", { loadPending: async () => STATUS.pending });
  await waitFor(ready(b));
  await typeRaw(b.el, "@");
  await waitFor(() => old.addressBookCalls > 0);
  await settle();
  expect(options(b.el)).toHaveLength(0);
  // Enter still sends: nothing is held by a popup that is not there.
  await typeRaw(b.el, "@ hi");
  await key(b.el, "Enter");
  await waitFor(() => old.prompts.length === 1);
});

test("@ popup: an empty book and no requests show nothing", async () => {
  const fake = new FakeAssistant();
  fake.addressBook = { enabled: true, projects: [], sessions: [] };
  const a = await mount(fake, "project-1", { loadPending: async () => [] });
  await waitFor(ready(a));
  await typeRaw(a.el, "@");
  await waitFor(() => fake.addressBookCalls > 0);
  await settle();
  expect(options(a.el)).toHaveLength(0);
});

// Found live, 2026-12-21: Desktop attached to the assistant service showed an empty chat, and New chat repeated the
// replies of the service's one chat.
test("P3: attached to the assistant service with an older stored chat, the hosted chat's history shows once; New chat keeps it", async () => {
  const fake = new FakeAssistant();
  fake.storedId = "an-old-desktop-chat";
  fake.hostedId = "hosted";
  fake.sessions.set("hosted", [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "asked from Telegram" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answered in Telegram" } },
  ]);
  const a = await mount(fake, "project-1");
  await waitFor(ready(a));
  await waitFor(() => text(a.el).includes("answered in Telegram"));
  expect(text(a.el).split("asked from Telegram")).toHaveLength(2);
  expect(fake.storedId).toBe("hosted");
  await newChatConfirmed(a.el);
  await waitFor(() => text(a.el).includes("this is still the same chat"));
  expect(text(a.el).split("answered in Telegram")).toHaveLength(2);
  expect(fake.loads.filter((id) => id === "hosted")).toHaveLength(1);
});

// ---- attaching to the assistant service before anybody opens the view (ADR-0002, slice 5) ----------------------------

/** The service hosts one chat, in Ask, and takes apps. */
function hostedByService(): FakeAssistant {
  const fake = new FakeAssistant();
  fake.serviceListens = true;
  fake.running = true;
  fake.hostedId = "hosted";
  fake.sessions.set("hosted", []);
  fake.mode = "ask";
  return fake;
}
const FAST_BACKGROUND: AssistantChatOptions = { ...CHAT_OPTIONS, backgroundPollMs: 5 };
const hidden = { visible: false, chatOptions: FAST_BACKGROUND };
const pause = (ms: number) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test("a hidden view attaches to the service: it opens the hosted chat, starts no session, turn or chat, and leaves its mode alone until it is opened", async () => {
  const fake = hostedByService();
  const a = await mount(fake, "project-1", hidden);
  await waitFor(() => fake.loadOutcomes.some((l) => l.ok));
  await pause(30);
  expect({ owner: fake.owner, processes: fake.processes, news: fake.news, prompts: fake.prompts, mode: fake.mode }).toEqual({ owner: "project-1", processes: 0, news: 0, prompts: [], mode: "ask" });
  // The chat's request reaches the project through it, with nothing opened.
  const id = fake.request("_keryx/assistant/send_to_project", { sessionId: "hosted", project: "/dev/alpha", text: "run the tests", newSession: false });
  await waitFor(() => fake.answers.some((answer) => String(answer.id) === id));
  expect(fake.forwarded.map((f) => f.text)).toEqual(["run the tests"]);
  expect(a.el.contains(document.activeElement)).toBe(false);
  // Opening it is the operator's: now the chat takes their mode, over the same connection.
  const starts = fake.starts;
  await a.render(true);
  await waitFor(() => fake.mode === "trust");
  expect(fake.starts).toBe(starts);
});

test("a second window's hidden view takes the chat from nobody, and takes over when the first one closes", async () => {
  const fake = hostedByService();
  const a = await mount(fake, "project-1", hidden);
  await waitFor(() => fake.owner === "project-1");
  await mount(fake, "project-2", hidden);
  await pause(40);
  expect(fake.owner).toBe("project-1");
  mounted.splice(mounted.indexOf(a), 1);
  await a.unmount();
  await waitFor(() => fake.owner === "project-2");
});

test("the service restarts under a view: it attaches again by itself when the service is back, and never starts the app's own chat", async () => {
  const fake = hostedByService();
  await mount(fake, "project-1", hidden);
  await waitFor(() => fake.loadOutcomes.length === 1);
  fake.serviceListens = false;
  await React.act(async () => fake.exit(0));
  await pause(40);
  const { starts } = fake;
  expect(fake.processes).toBe(0);
  fake.serviceListens = true;
  fake.running = true;
  await waitFor(() => fake.loadOutcomes.length === 2);
  expect(fake.starts).toBe(starts + 1);
});

test("background attempts that keep failing get rarer, and opening the view starts the chat as a first visit does", async () => {
  const fake = hostedByService();
  fake.failBackground = true;
  const a = await mount(fake, "project-1", hidden);
  await pause(120);
  expect(fake.backgroundStarts).toBeGreaterThan(1);
  expect(fake.backgroundStarts < 8).toBe(true);
  await a.render(true);
  await waitFor(ready(a));
  expect(fake.owner).toBe("project-1");
});

test("on the welcome screen the background chat is turned off after Back: opening Assistant again starts the chat", async () => {
  const fake = hostedByService();
  const a = await mount(fake, "main", { visible: false, chatOptions: { ...FAST_BACKGROUND, everyVisitFirst: true } });
  await waitFor(() => fake.loadOutcomes.length === 1);
  await a.render(true);
  await waitFor(ready(a));
  await a.render(false);
  fake.serviceListens = false;
  await React.act(async () => fake.exit(0));
  await pause(30);
  // Hidden, it starts nothing of its own.
  expect(fake.processes).toBe(0);
  await a.render(true);
  await waitFor(ready(a));
  expect(fake.processes).toBe(1);
  expect(button(a.el, "Restart")).toBeUndefined();
});

test("with the background chat off a chat that ended waits for Restart, as before", async () => {
  const fake = new FakeAssistant();
  const a = await mount(fake, "project-1", { chatOptions: FAST_BACKGROUND });
  await waitFor(ready(a));
  await React.act(async () => fake.exit(1, "gone"));
  await pause(40);
  expect(fake.starts).toBe(1);
  expect(button(a.el, "Restart") !== undefined).toBe(true);
});

test("a window mounts the hidden view once the service can be attached to, also when it starts later, and not before", async () => {
  const { useBackgroundAttach } = await import("./useBackgroundAttach");
  let listens = false;
  let looks = 0;
  const available = async () => { looks += 1; return listens; };
  const seen: boolean[] = [];
  function Probe() {
    seen.push(useBackgroundAttach(available, 5));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await React.act(async () => root.render(<Probe />));
  await waitFor(() => looks > 2);
  expect(seen).not.toContain(true);
  listens = true;
  await waitFor(() => seen.at(-1) === true);
  const settled = looks;
  await pause(30);
  expect(looks).toBe(settled);
  await React.act(async () => root.unmount());
});

test("a project session's request the chat was told of is answered above the message box; one the assistant decides shows once its turn is over", async () => {
  const fake = new FakeAssistant();
  const row = (id: string): PendingView => ({ ...STATUS.pending[0]!, id, requestKind: "permission", summary: `run ${id}`, verbs: ["allow", "deny"] });
  let pending = [row("mine"), row("its"), row("untold")];
  const a = await mount(fake, "project-1", { load: async () => ({ ...STATUS, pending }), loadPending: async () => pending });
  await waitFor(ready(a));
  const cards = () => Array.from(a.el.querySelectorAll(".assistant-chat .assistant-pending-excerpt"), text);
  const chat = fake.storedId!;
  const told = async (turn: string, mark: Json) => React.act(async () => {
    fake.startProjectTurn(chat, turn);
    fake.projectReplyText(chat, "alpha asks for permission", mark);
  });
  await told("pt-1", { requestId: "mine", operatorOnly: true });
  await waitFor(() => cards().length > 0);
  expect(cards()).toEqual(["run mine"]);
  await React.act(async () => fake.finishProjectTurn());
  await told("pt-2", { requestId: "its" });
  await settle();
  expect(cards()).toEqual(["run mine"]);
  await React.act(async () => fake.finishProjectTurn());
  await waitFor(() => cards().length === 2);
  expect(cards()).toEqual(["run mine", "run its"]);
  // Answered elsewhere: the card goes with the row.
  pending = [row("untold")];
  await React.act(async () => button(a.el, "Refresh")!.click());
  await waitFor(() => cards().length === 0);
});
