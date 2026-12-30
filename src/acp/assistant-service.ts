// The assistant service's chat host (assistant v2 P3; docs/decisions/assistant-v2/ADR-0002-assistant-service.md).
//
// With `KERYX_ASSISTANT_SERVICE=1` the assistant process (`runAssistant`) owns the assistant chat instead of Keryx
// Desktop. It runs the unchanged ACP server, `keryx acp --profile assistant`, as a SUPERVISED CHILD and is that
// child's only client:
//
//   Telegram ─► assistant process ─► chat-inbox ─► child ─► `_keryx/assistant/incoming` ─► this host (accepts, queues)
//   queue (service-chat.json) ─► `session/prompt` (marked unwatched) ─► child ─► reply mirrored to Telegram
//   a question or approval of the chat ─► every attached app, and the child's relay leg posts it to Telegram; the first
//                                         answer settles it, or the permission/question wait runs out and declines it
//
// Slice 2: apps attach on a Unix socket (`keryx assistant attach` pipes Desktop's stdio to it) and speak ACP as they
// would to `keryx acp`. The host multiplexes them onto its one connection to the child:
//
//   initialize       answered from the child's own answer
//   session/new      a reload of the one hosted session (there is one chat; it is not replaced)
//   session/load     the same for the hosted id; another id is an unknown session, so the app opens "a new" one
//   session/prompt   joins the queue (watched: the app shows it), answered to that app when its turn ends
//   anything else    forwarded with the request id rewritten
//
// The chat gives work to project sessions through one of the attached apps (slice 5, `assistant-project-app.ts`).
//
// A reload replays the transcript to that app only (`_meta.keryx.replay`); during a turn the server replays the turn
// so far, so an app that attaches mid-turn sees it and its open cards instead of a refusal. Detaching ends nothing.
//
// The child crashing does not stop the Telegram loop: the supervisor starts it again after a backoff, the session is
// loaded again (history and model come back with it), and the queue goes on. A Telegram turn that was running when its
// child ended is not run again; the owner is told in Telegram (ADR-0002, provisional decision 1).

import { randomUUID } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { storedOrigin, type WorkOrigin } from "../harness/tool/builtin/work-origin";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { chatListening, queueMirror } from "../assistant/chat-mailbox";
import type { LimitGate, LimitPass } from "../assistant/limit-guard";
import { ensureAssistantDir } from "../assistant/paths";
import { processIsAlive } from "../assistant/telegram-runtime";
import { removeServiceState, SERVICE_PARENT_ENV, serviceChatPath, type ServiceChildState, writeServiceState } from "../assistant/service-state";
import { SESSION_LEASE_STALE_MS } from "../session/lease";
import { ProjectApps } from "./assistant-project-app";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, ACP_CANCEL_REQUEST_METHOD, ACP_CLIENT_METHODS, ACP_PROTOCOL_VERSION, KERYX_REQUEST_UPDATE, SYSTEM_NOTE_META, type AcpClientCapabilities } from "./protocol";
import { PREPARE_SCHEDULE_METHOD } from "./schedule-draft";
import { clientOpensScheduleEditor } from "./shell-roster";

type Id = string | number;

export interface ServiceFrame {
  jsonrpc?: "2.0";
  id?: Id | null | undefined;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One running chat process, as the host sees it: newline-delimited JSON-RPC both ways. */
export interface ChatConnection {
  readonly pid?: number;
  /** Write one frame (without its newline). */
  send(line: string): void;
  /** The child's stdout, one line at a time; ends when the child does. */
  readonly lines: AsyncIterable<string>;
  /** Resolves when the child has ended, with how: `code 0`, `signal SIGKILL`. */
  readonly exited: Promise<string>;
  /** Ask it to stop (SIGTERM: `keryx acp` shuts down its turns and MCP servers). */
  terminate(): void;
  /** Stop it now. */
  kill(): void;
}

export type ChatSpawn = () => ChatConnection;

/** An app attached to the service: it gets the frames `keryx acp` would write to its stdout. */
export interface AttachedApp {
  send(frame: ServiceFrame): void;
}

export interface Attachment {
  /** A frame the app sent, as it would write it to `keryx acp`'s stdin. */
  receive(frame: ServiceFrame): void;
  /** The app went away; the chat keeps running. */
  detach(): void;
}

/** The `initialize` client capability that tells the server its client is the assistant service (turns it starts are unwatched). */
export const ASSISTANT_SERVICE_CAPABILITY = "assistantService";

/** Backoff between child restarts; a child that ran for `stableMs` starts the sequence over. */
export const DEFAULT_RESTART_BACKOFF_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000];
export const DEFAULT_STABLE_MS = 60_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_GRACE_MS = 5_000;
const DEFAULT_BUSY_RETRY_MS = 1_000;
const DEFAULT_LEASE_RETRY_MS = 1_000;
/** A crashed process's session lease reads live until its last heartbeat is this old; twice that covers it. */
const DEFAULT_LEASE_WAIT_MS = 2 * SESSION_LEASE_STALE_MS;
const DEFAULT_DESKTOP_WAIT_POLL_MS = 1_000;
/** How often a queue the daily limit holds looks again on its own: a new day, or a limit changed on the command line. */
const DEFAULT_LIMIT_RETRY_MS = 5_000;
/** The error a request gets when the child ended before answering it. */
const CONNECTION_LOST = -32099;
/** ACP's "resource not found": the answer to a load of a session the service does not host. */
const UNKNOWN_SESSION = -32002;
const METHOD_NOT_FOUND = -32601;
const NOTE_QUOTE_MAX = 120;

export interface AssistantServiceOptions {
  /** The keryx config directory (the assistant directory's parent). The real one otherwise. */
  readonly dir?: string;
  /** Starts one chat process. */
  readonly spawn: ChatSpawn;
  /** The `cwd` of `session/new`/`session/load`; the assistant profile pins its workspace whatever is sent. */
  readonly cwd: string;
  /** The pid `service.json` names: the assistant process. */
  readonly pid?: number;
  /** Where apps attach (`serviceSocketPath`). None: the service takes no apps (slice 1 behaviour). */
  readonly socketPath?: string;
  readonly backoffMs?: readonly number[];
  readonly stableMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly stopGraceMs?: number;
  readonly busyRetryMs?: number;
  /** How often a kept session another process still holds is tried again, and for how long. */
  readonly leaseRetryMs?: number;
  readonly leaseWaitMs?: number;
  readonly desktopWaitPollMs?: number;
  /**
   * The daily spend limit (ADR-0006 §3): asked before each turn. A turn it holds stays first in the queue, and every
   * waiting text, an app's too, is kept on disk until it runs. Absent: no turn is ever held.
   */
  readonly limits?: LimitGate;
  readonly limitRetryMs?: number;
  /** Whether a chat Desktop spawned is open now (it reads the inbox): the service then waits. `chatListening` otherwise. */
  readonly desktopChatOpen?: () => boolean;
  readonly logError?: (line: string) => void;
  readonly onEvent?: (kind: string, detail: string) => void;
}

export interface AssistantServiceStatus {
  readonly state: ServiceChildState;
  readonly childPid?: number;
  readonly restarts: number;
  readonly sessionId?: string;
  readonly lastExit?: string;
  /** Apps attached now. */
  readonly attached: number;
}

export interface AssistantService {
  status(): AssistantServiceStatus;
  /** Texts waiting for their turn, oldest first. */
  queued(): readonly string[];
  /** Resolves once a child is connected, nothing is queued and no turn runs. */
  idle(): Promise<void>;
  /** Attach an app in this process (the socket listener uses the same). */
  attach(app: AttachedApp): Attachment;
  /** Shows a line of keryx's own in every app that has the chat open; false when none has. */
  notice(text: string): boolean;
  stop(): Promise<void>;
}

interface ChatState {
  sessionId?: string;
  queue: string[];
  /**
   * Where each text of `queue` began, by index (`work-origin.ts`). Absent (a file written before it, or by an older
   * keryx, which drops it): not known, and work passed on from such a text asks.
   */
  origins?: WorkOrigin[] | undefined;
  /** The text of the turn running now, a Telegram one or one the daily limit had held; still here on start means the last run ended inside that turn. */
  running?: string;
}

/** A turn waiting in the queue: a Telegram message (kept on disk), or an app's own prompt (answered to that app). */
interface Turn {
  readonly text: string;
  /** Where a turn without `from` began: a Telegram message, or an app's prompt the limit kept after its app left. */
  readonly origin?: WorkOrigin;
  readonly from?: { readonly app: number; readonly id: Id; readonly params: Record<string, unknown> };
  /** The daily limit made it wait, maybe for hours: until it runs, an app's text is kept on disk like a Telegram one. */
  held?: boolean;
}

interface App {
  readonly no: number;
  readonly out: AttachedApp;
  /** Its session is open (its load was answered): it gets the chat's requests from now. */
  ready: boolean;
  /** It declared a task editor (`prepareSchedule`). */
  opensScheduleEditor?: boolean;
}

function readChatState(dir: string | undefined): ChatState {
  const read = readConfigFile(serviceChatPath(dir));
  if (!read.ok) return { queue: [] };
  try {
    const value = JSON.parse(read.text) as Partial<ChatState> | null;
    const queue = Array.isArray(value?.queue) ? value.queue.filter((text): text is string => typeof text === "string") : [];
    const aligned = Array.isArray(value?.origins) && value.origins.length === queue.length && queue.length === value.queue?.length;
    return {
      ...(typeof value?.sessionId === "string" && value.sessionId !== "" ? { sessionId: value.sessionId } : {}),
      queue,
      origins: queue.map((_, index) => storedOrigin(aligned ? (value?.origins as unknown[])[index] : undefined)),
      ...(typeof value?.running === "string" ? { running: value.running } : {}),
    };
  } catch {
    return { queue: [] };
  }
}

/** The quote of a dropped request in the owner's note: one line, clipped. */
function quoteOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= NOTE_QUOTE_MAX ? line : `${line.slice(0, NOTE_QUOTE_MAX - 1)}…`;
}

/** What the owner is told when the kept session is lost to a new one. */
export const NEW_SESSION_NOTE = "The assistant could not reopen its last chat session, so it started a new one and does not remember the earlier conversation.";

/** What the owner is told about a turn that a restart interrupted (ADR-0002, decision 1). */
export function interruptedNote(text: string): string {
  return `⚠️ The assistant restarted while it was working on "${quoteOf(text)}". That request was not run again; send it again if you still need it.`;
}

/** The text of an ACP prompt's text blocks. */
function promptText(prompt: unknown): string {
  if (!Array.isArray(prompt)) return "";
  return prompt.map((block) => (block as { text?: unknown }).text).filter((text): text is string => typeof text === "string").join("");
}

/** The inbox id an app names when its prompt is a Telegram message it was handed (`_meta.keryx.incomingId`). */
function incomingIdOf(params: Record<string, unknown>): unknown {
  return (params["_meta"] as { keryx?: { incomingId?: unknown } } | undefined)?.keryx?.incomingId;
}

const isRequest = (frame: ServiceFrame): boolean => typeof frame.method === "string" && frame.id !== undefined && frame.id !== null;
const isResponse = (frame: ServiceFrame): boolean => frame.method === undefined && frame.id !== undefined && frame.id !== null;
const isReplay = (frame: ServiceFrame): boolean =>
  ((frame.params?.["update"] as { _meta?: { keryx?: { replay?: unknown } } } | undefined)?._meta?.keryx?.replay) === true;

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

export function startAssistantService(options: AssistantServiceOptions): AssistantService {
  const dir = options.dir;
  const logError = options.logError ?? (() => undefined);
  const event = options.onEvent ?? (() => undefined);
  const backoff = options.backoffMs ?? DEFAULT_RESTART_BACKOFF_MS;
  const stableMs = options.stableMs ?? DEFAULT_STABLE_MS;
  const servicePid = options.pid ?? process.pid;
  const stopping = new AbortController();

  const chat = readChatState(dir);
  /** The queue: Telegram turns from the file first, apps' prompts join it as they come. */
  const queue: Turn[] = chat.queue.map((text, index) => ({ text, origin: storedOrigin(chat.origins?.[index]) }));
  /** The daily limit holds the queue: no turn starts. */
  let limitHeld = false;
  /** The limit is reached, also while the one turn the owner allowed runs: a message that joins now waits behind it. */
  let overLimit = false;
  const keptOnDisk = (turn: Turn): boolean => turn.from === undefined || (turn.held === true && turn.text.trim() !== "");
  // An app's own prompt was typed in it, unless the app says it is a Telegram message it was handed.
  const originOf = (turn: Turn): WorkOrigin =>
    turn.from === undefined ? (turn.origin ?? "unknown") : incomingIdOf(turn.from.params) === undefined ? "session" : "assistant";
  const persist = (): void => {
    const kept = queue.filter(keptOnDisk);
    chat.queue = kept.map((turn) => turn.text);
    chat.origins = kept.length === 0 ? undefined : kept.map(originOf);
    try {
      writeOwnerOnlyFileAtomic(serviceChatPath(dir), `${JSON.stringify(chat)}\n`);
    } catch (error) {
      logError(`assistant service: the chat state was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const tellOwner = (text: string): void => {
    try {
      queueMirror(dir, "note", text);
    } catch {
      logError("assistant service: a note for Telegram could not be queued");
    }
  };
  // The last run ended inside a turn: it is dropped, and the owner hears so.
  if (chat.running !== undefined) {
    tellOwner(interruptedNote(chat.running));
    event("turn-interrupted", "previous run");
    delete chat.running;
  }

  let state: ServiceChildState = "starting";
  let restarts = 0;
  let lastExit: string | undefined;
  let connection: ChatConnection | undefined;
  /** The child is connected and its session is open: turns may start, apps' frames go through. */
  let ready = false;
  /** A turn is running (a Telegram one, or an app's). */
  let turnRunning = false;
  /** The app that typed the running turn; none for a turn that came another way. */
  let turnApp: number | undefined;
  let busyTimer: ReturnType<typeof setTimeout> | undefined;
  let limitTimer: ReturnType<typeof setTimeout> | undefined;
  let idleWaiters: Array<() => void> = [];
  /** The child's `initialize` answer, given to every app that attaches. */
  let initResult: unknown;

  const apps = new Map<number, App>();
  let appSeq = 0;

  const publish = (): void => {
    try {
      writeServiceState(dir, {
        pid: servicePid,
        child: { ...(connection?.pid === undefined ? {} : { pid: connection.pid }), state, restarts, ...(lastExit === undefined ? {} : { lastExit }) },
        ...(options.socketPath === undefined ? {} : { attached: apps.size }),
      });
    } catch (error) {
      logError(`assistant service: service.json was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  persist();
  publish();

  // ---- the connection to the child ----

  let seq = 0;
  const waits = new Map<string, (frame: ServiceFrame) => void>();
  const send = (frame: ServiceFrame): void => {
    connection?.send(JSON.stringify({ jsonrpc: "2.0", ...frame }));
  };
  const request = (method: string, params: Record<string, unknown>): Promise<ServiceFrame> => {
    seq += 1;
    const id = `svc-${seq}`;
    return new Promise((resolve) => {
      waits.set(id, resolve);
      send({ id, method, params });
    });
  };
  const failWaits = (why: string): void => {
    const pending = [...waits.values()];
    waits.clear();
    for (const resolve of pending) resolve({ error: { code: CONNECTION_LOST, message: why } });
  };

  // ---- apps ----

  /** Requests the child sent that wait for an answer from an app (cards): shown to every ready app, first answer wins. */
  const openRequests = new Map<string, ServiceFrame>();
  /** Frames from apps that came while no child was ready: run once one is. */
  let held: Array<() => void> = [];
  /** Reloads run one at a time, so a replay goes to the one app that asked for it. */
  let loadingFor: number | undefined;
  const loadQueue: Array<() => void> = [];

  const toApp = (no: number, frame: ServiceFrame): void => {
    apps.get(no)?.out.send({ jsonrpc: "2.0", ...frame });
  };
  const toApps = (frame: ServiceFrame, filter: (app: App) => boolean = () => true): void => {
    for (const app of apps.values()) if (filter(app)) app.out.send({ jsonrpc: "2.0", ...frame });
  };
  /** A card is gone: every app drops it. */
  const withdrawRequest = (requestId: string, except?: number): void => {
    if (!openRequests.delete(requestId)) return;
    toApps({ method: ACP_CANCEL_REQUEST_METHOD, params: { requestId } }, (app) => app.no !== except && app.ready);
  };
  const whenReady = (work: () => void): void => {
    if (ready) work();
    else held.push(work);
  };
  const nextLoad = (): void => {
    if (loadingFor !== undefined) return;
    loadQueue.shift()?.();
  };

  const projectApps = new ProjectApps({ toChild: send, whenReady, toApp, tellOwner, onEvent: event });

  // ---- the queue ----

  const settleIdle = (): void => {
    if (!ready || turnRunning || queue.length > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  /** Whether the next turn may start. A held queue looks again when the owner answers the card, and now and then. */
  const passLimit = (): LimitPass | undefined => {
    if (options.limits === undefined) return undefined;
    clearTimeout(limitTimer);
    let pass: LimitPass;
    try {
      pass = options.limits.check(queue.length);
    } catch (error) {
      // A check that broke says nothing about the spend, so nothing runs on it.
      logError(`assistant service: the daily limit could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      pass = { go: false };
    }
    const wasHeld = limitHeld;
    limitHeld = !pass.go;
    overLimit = !pass.go || pass.how === "allowed";
    if (overLimit && queue.some((turn) => turn.held !== true)) {
      for (const turn of queue) turn.held = true;
      persist();
    }
    if (pass.go) return pass;
    if (!wasHeld) {
      event("limit-held", `${queue.length} waiting`);
    }
    limitTimer = setTimeout(drain, options.limitRetryMs ?? DEFAULT_LIMIT_RETRY_MS);
    limitTimer.unref?.();
    return pass;
  };
  // Not from inside the registry's own notification: a turn that starts there would write to it again.
  const stopListening = options.limits?.onAnswer(() => void setTimeout(drain, 0));

  const drain = (): void => {
    if (!ready || turnRunning || stopping.signal.aborted || chat.sessionId === undefined) return;
    const pass = queue.length === 0 ? undefined : passLimit();
    if (pass?.go === false) return;
    const turn = queue.shift();
    if (turn === undefined) {
      settleIdle();
      return;
    }
    turnRunning = true;
    turnApp = turn.from?.app;
    // At most once: a text kept on disk is the running one from here, and a run that ends inside it does not run it again.
    if (keptOnDisk(turn)) chat.running = turn.text;
    persist();
    const sessionId = chat.sessionId;
    // The apps that did not type it are shown the line that began the turn. The mark says so: an app takes a live user
    // line without it for the echo of its own and drops it, and the reply then runs on from the previous one.
    if (turn.text !== "") {
      toApps(
        { method: ACP_CLIENT_METHODS.sessionUpdate, params: { sessionId, update: { sessionUpdate: "user_message_chunk", messageId: randomUUID(), content: { type: "text", text: turn.text }, _meta: { keryx: { typedElsewhere: true } } } } },
        (app) => app.no !== turn.from?.app,
      );
    }
    /** The limit was checked here: the turn may start, and `allowed` is the one turn that runs over it to its end. */
    const limit = pass === undefined || pass.how === "unlimited" ? {} : { limit: pass.how === "allowed" ? "allowed" : "checked" };
    const appMeta = turn.from?.params["_meta"] as { keryx?: Record<string, unknown> } | undefined;
    const params =
      turn.from === undefined
        ? // A turn nobody watches in an app: a card in it waits the permission/question wait, then is declined (ADR-0002, 2).
          { sessionId, prompt: [{ type: "text", text: turn.text }], _meta: { keryx: { unwatched: true, workOrigin: originOf(turn), ...limit } } }
        : { ...turn.from.params, sessionId, ...("limit" in limit ? { _meta: { ...appMeta, keryx: { ...appMeta?.keryx, ...limit } } } : {}) };
    void request(ACP_AGENT_METHODS.sessionPrompt, params).then((reply) => {
      turnRunning = false;
      turnApp = undefined;
      // A stop leaves a Telegram turn's text in the file: the next start tells the owner it was dropped.
      if (stopping.signal.aborted) return;
      const condition = (reply.error?.data as { condition?: unknown } | undefined)?.condition;
      if (condition === "session-busy") {
        // A turn the server started itself (a project's reply) holds the session: this one goes first once it ends.
        queue.unshift(turn);
        if (pass?.how === "allowed") pass.undo();
        delete chat.running;
        persist();
        busyTimer = setTimeout(drain, options.busyRetryMs ?? DEFAULT_BUSY_RETRY_MS);
        busyTimer.unref?.();
        return;
      }
      delete chat.running;
      persist();
      // The app that typed it is told; one the limit held may outlive its app, and then the owner is.
      if (turn.from !== undefined && (turn.held !== true || apps.has(turn.from.app))) {
        toApp(turn.from.app, { ...reply, id: turn.from.id });
      } else if (reply.error?.code === CONNECTION_LOST) {
        tellOwner(interruptedNote(turn.text));
        event("turn-interrupted", "child ended");
      } else if (reply.error !== undefined) {
        tellOwner(`⚠️ The assistant could not take "${quoteOf(turn.text)}": ${reply.error.message}`);
        event("turn-refused", reply.error.message);
      }
      drain();
    });
  };

  const enqueue = (turn: Turn): void => {
    if (turn.from === undefined && turn.text.trim() === "") return;
    if (overLimit) turn.held = true;
    queue.push(turn);
    persist();
    drain();
  };

  // ---- frames from the child ----

  /** Responses to requests apps made, by the id the host gave them. */
  const forwarded = new Map<string, { app: number; id: Id; load: boolean }>();

  /** Open requests to show the task editor, and the one app each went to. */
  const editorAsks = new Map<string, number>();

  const onFrame = (frame: ServiceFrame): void => {
    if (isResponse(frame)) {
      const key = String(frame.id);
      const own = waits.get(key);
      if (own !== undefined) {
        waits.delete(key);
        own(frame);
        return;
      }
      const route = forwarded.get(key);
      if (route === undefined) return;
      forwarded.delete(key);
      if (!route.load) {
        toApp(route.app, { ...frame, id: route.id });
        return;
      }
      // A reload answered: the app's session is open; it is answered with the hosted id and shown the open cards.
      loadingFor = undefined;
      const app = apps.get(route.app);
      if (app !== undefined) {
        const result = frame.result === undefined ? undefined : { ...(frame.result as Record<string, unknown>), sessionId: chat.sessionId };
        toApp(route.app, { ...frame, id: route.id, ...(result === undefined ? {} : { result }) });
        if (frame.error === undefined) {
          app.ready = true;
          projectApps.opened(app.no);
          for (const open of openRequests.values()) toApp(route.app, open);
        }
      }
      nextLoad();
      return;
    }
    if (isRequest(frame)) {
      if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantIncoming) {
        send({ id: frame.id, result: { accepted: true } });
        enqueue({ text: typeof frame.params?.["text"] === "string" ? frame.params["text"] : "", origin: "assistant" });
        return;
      }
      if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject) {
        projectApps.request(frame);
        return;
      }
      if (frame.method === PREPARE_SCHEDULE_METHOD) {
        // The editor opens in front of the operator: only in the app they typed this turn in, never in every one attached.
        const app = turnApp === undefined ? undefined : apps.get(turnApp);
        if (app?.ready !== true || app.opensScheduleEditor !== true) {
          send({ id: frame.id, result: { prepared: false } });
          return;
        }
        editorAsks.set(String(frame.id), app.no);
        toApp(app.no, frame);
        return;
      }
      const card = frame.method === ACP_CLIENT_METHODS.sessionRequestPermission || frame.method === KERYX_ACP_EXTENSION_METHODS.askUser;
      // A card waits for an app or for Telegram: with no app attached it stays open, and the relay leg posts it to
      // Telegram, or its wait runs out. Anything else needs an app; with none, it is refused.
      if (!card && ![...apps.values()].some((app) => app.ready)) {
        send({ id: frame.id, error: { code: METHOD_NOT_FOUND, message: `${frame.method}: no app is attached to the assistant service` } });
        return;
      }
      openRequests.set(String(frame.id), frame);
      toApps(frame, (app) => app.ready);
      return;
    }
    // A notification. A settled or cancelled request is no longer shown to an app that attaches later.
    if (frame.method === ACP_CANCEL_REQUEST_METHOD) {
      const requestId = String(frame.params?.["requestId"] ?? "");
      if (projectApps.withdrawn(requestId)) return;
      const editorApp = editorAsks.get(requestId);
      if (editorApp !== undefined) {
        editorAsks.delete(requestId);
        toApp(editorApp, frame);
        return;
      }
      openRequests.delete(requestId);
    }
    const update = frame.params?.["update"] as { sessionUpdate?: string; requestId?: unknown } | undefined;
    if (update?.sessionUpdate === KERYX_REQUEST_UPDATE && typeof update.requestId === "string") openRequests.delete(update.requestId);
    // A replay is for the app that reloads; the host's own load (a new child) is shown to nobody.
    if (isReplay(frame)) {
      if (loadingFor !== undefined) toApp(loadingFor, frame);
      return;
    }
    toApps(frame);
  };

  /** The child ended: what apps were waiting on is answered or withdrawn. */
  const childGone = (why: string): void => {
    for (const route of forwarded.values()) toApp(route.app, { id: route.id, error: { code: CONNECTION_LOST, message: why } });
    forwarded.clear();
    loadingFor = undefined;
    loadQueue.length = 0;
    // The cards of the ended child are gone. An app whose session was open keeps it: the next child loads the same
    // session, and the app goes on getting its updates and cards.
    for (const requestId of [...openRequests.keys()]) withdrawRequest(requestId);
    projectApps.childEnded();
    for (const [requestId, app] of editorAsks) toApp(app, { method: ACP_CANCEL_REQUEST_METHOD, params: { requestId } });
    editorAsks.clear();
  };

  const readLines = async (conn: ChatConnection): Promise<void> => {
    try {
      for await (const line of conn.lines) {
        if (line.trim() === "") continue;
        let frame: ServiceFrame;
        try {
          frame = JSON.parse(line) as ServiceFrame;
        } catch {
          logError(`assistant service: unreadable line from the chat process: ${line.slice(0, 120)}`);
          continue;
        }
        onFrame(frame);
      }
    } catch (error) {
      logError(`assistant service: reading the chat process failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * Load the kept session. A chat process that crashed leaves its session lease behind, and the lease reads as held
   * until its last heartbeat is old enough, so a load refused for that reason is tried again until the lease lapses.
   */
  const loadKeptSession = async (sessionId: string): Promise<ServiceFrame> => {
    const child = connection;
    const giveUpAt = Date.now() + (options.leaseWaitMs ?? DEFAULT_LEASE_WAIT_MS);
    for (let waiting = false; ; waiting = true) {
      const loaded = await request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: options.cwd, mcpServers: [] });
      const reason = (loaded.error?.data as { reason?: unknown } | undefined)?.reason;
      if (reason !== "session-leased" || Date.now() >= giveUpAt) return loaded;
      if (!waiting) event("session-leased", "waiting for the last chat process's hold to end");
      await sleep(options.leaseRetryMs ?? DEFAULT_LEASE_RETRY_MS, stopping.signal);
      // A stop, or this child's end, ends the wait with the kept session still the one to load next time.
      if (stopping.signal.aborted || connection !== child) throw new Error("the wait for the kept session was cut short");
    }
  };

  /** Initialize, then load the kept session or open a new one. Throws when the child cannot serve. */
  const handshake = async (): Promise<void> => {
    const init = await request(ACP_AGENT_METHODS.initialize, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { _meta: { keryx: { assistantIncoming: true, askUser: true, prepareSchedule: true, [ASSISTANT_SERVICE_CAPABILITY]: true, ...projectApps.capabilities() } } },
    });
    if (init.error !== undefined) throw new Error(`initialize: ${init.error.message}`);
    initResult = init.result;
    if (chat.sessionId !== undefined) {
      const loaded = await loadKeptSession(chat.sessionId);
      if (loaded.error === undefined) return;
      if (loaded.error.code === CONNECTION_LOST) throw new Error(loaded.error.message);
      logError(`assistant service: the kept session could not be loaded, a new one starts: ${loaded.error.message}`);
      event("session-new", "load refused");
      tellOwner(NEW_SESSION_NOTE);
    }
    const created = await request(ACP_AGENT_METHODS.sessionNew, { cwd: options.cwd, mcpServers: [] });
    const id = (created.result as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof id !== "string") throw new Error(`session/new: ${created.error?.message ?? "no session id"}`);
    chat.sessionId = id;
    persist();
  };

  const desktopChatOpen = options.desktopChatOpen ?? (() => chatListening(dir, processIsAlive));

  /** One child's life: spawn, handshake, serve until it ends. Returns how long it ran. */
  const runChild = async (): Promise<number> => {
    const started = Date.now();
    const conn = options.spawn();
    connection = conn;
    state = "starting";
    publish();
    const reading = readLines(conn);
    let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
    const handshakeTimeout = new Promise<never>((_, reject) => {
      handshakeTimer = setTimeout(() => reject(new Error("the chat process did not answer in time")), options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS);
    });
    try {
      await Promise.race([handshake(), handshakeTimeout, conn.exited.then((how) => Promise.reject(new Error(`the chat process ended (${how})`)))]);
      ready = true;
      state = "running";
      publish();
      event("child-ready", `${conn.pid ?? "?"} session ${chat.sessionId ?? "?"}`);
      projectApps.childReady();
      const waiting = held;
      held = [];
      for (const work of waiting) work();
      drain();
    } catch (error) {
      logError(`assistant service: the chat process could not start: ${error instanceof Error ? error.message : String(error)}`);
      event("child-failed", error instanceof Error ? error.message : String(error));
      conn.kill();
    } finally {
      clearTimeout(handshakeTimer);
    }
    lastExit = await conn.exited;
    ready = false;
    failWaits(`the chat process ended (${lastExit})`);
    childGone(`the assistant's chat process ended (${lastExit}); it is starting again`);
    await reading;
    connection = undefined;
    if (!stopping.signal.aborted) event("child-exited", lastExit);
    return Date.now() - started;
  };

  const supervisor = (async (): Promise<void> => {
    let failures = 0;
    while (!stopping.signal.aborted) {
      // A chat Desktop spawned before the service started reads the inbox: two readers would split it. Wait it out.
      if (desktopChatOpen()) {
        if (state !== "waiting-for-desktop-chat") {
          state = "waiting-for-desktop-chat";
          publish();
          event("waiting-for-desktop-chat", "");
        }
        await sleep(options.desktopWaitPollMs ?? DEFAULT_DESKTOP_WAIT_POLL_MS, stopping.signal);
        continue;
      }
      let ran = 0;
      try {
        ran = await runChild();
      } catch (error) {
        logError(`assistant service: the chat process could not be started: ${error instanceof Error ? error.message : String(error)}`);
        connection = undefined;
      }
      if (stopping.signal.aborted) break;
      failures = ran >= stableMs ? 1 : failures + 1;
      restarts += 1;
      state = "restarting";
      publish();
      const wait = backoff[Math.min(failures - 1, backoff.length - 1)] ?? 30_000;
      event("child-restart", `in ${wait} ms`);
      await sleep(wait, stopping.signal);
    }
  })();

  /** An app's frame, once a child is ready. */
  const fromApp = (app: App, frame: ServiceFrame): void => {
    const no = app.no;
    if (isRequest(frame)) {
      const forward = (method: string, params: Record<string, unknown> | undefined, load = false): void => {
        seq += 1;
        const id = `app-${no}-${seq}`;
        forwarded.set(id, { app: no, id: frame.id as Id, load });
        send({ id, method, ...(params === undefined ? {} : { params }) });
      };
      switch (frame.method) {
        case ACP_AGENT_METHODS.initialize:
          projectApps.initialized(no, frame.params);
          app.opensScheduleEditor = clientOpensScheduleEditor(frame.params?.["clientCapabilities"] as AcpClientCapabilities | undefined);
          toApp(no, { id: frame.id, result: initResult });
          return;
        case ACP_AGENT_METHODS.sessionNew:
          // There is one chat, so "a new session" only names it, and `hostedChat` tells the app to load it. Nothing is
          // replayed here: an app that does not know the id yet would drop it, and one that shows the chat would show
          // it twice.
          toApp(no, { id: frame.id, result: { sessionId: chat.sessionId, _meta: { keryx: { hostedChat: true } } } });
          return;
        case ACP_AGENT_METHODS.sessionLoad: {
          // A load of another id is a session the service does not host: the app then asks for "a new" one, which is
          // this chat, and keeps its id from then on.
          const asked = frame.params?.["sessionId"];
          if (asked !== chat.sessionId) {
            toApp(no, { id: frame.id, error: { code: UNKNOWN_SESSION, message: `Unknown ACP session: ${String(asked)}`, data: { sessionId: asked } } });
            return;
          }
          app.ready = false;
          loadQueue.push(() => {
            if (!apps.has(no) || !ready) {
              nextLoad();
              return;
            }
            loadingFor = no;
            forward(ACP_AGENT_METHODS.sessionLoad, { sessionId: chat.sessionId, cwd: options.cwd, mcpServers: [] }, true);
          });
          nextLoad();
          return;
        }
        case ACP_AGENT_METHODS.sessionPrompt: {
          const params = { ...(frame.params ?? {}) };
          // Only the service marks a turn unwatched, says the limit let it through or states where it began; an app's prompt
          // is watched by that app.
          const meta = params["_meta"] as { keryx?: Record<string, unknown> } | undefined;
          if (meta?.keryx?.["unwatched"] !== undefined || meta?.keryx?.["limit"] !== undefined || meta?.keryx?.["workOrigin"] !== undefined) {
            const { unwatched: _dropped, limit: _limit, workOrigin: _origin, ...keryx } = meta.keryx;
            params["_meta"] = { ...meta, keryx };
          }
          enqueue({ text: promptText(params["prompt"]), from: { app: no, id: frame.id as Id, params } });
          return;
        }
        default:
          forward(frame.method as string, frame.params === undefined ? undefined : { ...frame.params, ...("sessionId" in frame.params ? { sessionId: chat.sessionId } : {}) });
          return;
      }
    }
    if (isResponse(frame)) {
      if (projectApps.answered(no, frame)) return;
      // The first answer to a card wins; the other apps drop it. A later answer finds it gone (its card was withdrawn).
      const key = String(frame.id);
      const editorApp = editorAsks.get(key);
      if (editorApp !== undefined) {
        if (editorApp !== no) return;
        editorAsks.delete(key);
        send(frame);
        return;
      }
      if (!openRequests.has(key)) return;
      openRequests.delete(key);
      send(frame);
      toApps({ method: ACP_CANCEL_REQUEST_METHOD, params: { requestId: frame.id } }, (other) => other.no !== no && other.ready);
      return;
    }
    // An app withdrawing a request it made: the child knows it by the id the host gave it.
    if (frame.method === ACP_CANCEL_REQUEST_METHOD) {
      const asked = frame.params?.["requestId"];
      for (const [key, route] of forwarded) {
        if (route.app === no && route.id === asked) send({ method: ACP_CANCEL_REQUEST_METHOD, params: { requestId: key } });
      }
      return;
    }
    // Only the service speaks for the project app.
    if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantProjectClient) return;
    if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantProjectReply) {
      projectApps.replied(no, frame);
      return;
    }
    if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects) {
      projectApps.statedProjects(no, frame.params ?? {});
      return;
    }
    // Any other notification (`session/cancel`): to the child, on the hosted session.
    if (typeof frame.method === "string") {
      // While the limit holds the queue, a stop is also about this app's own waiting messages.
      if (frame.method === ACP_AGENT_METHODS.sessionCancel && limitHeld && !turnRunning) {
        for (const turn of queue.filter((waiting) => waiting.from?.app === no)) {
          queue.splice(queue.indexOf(turn), 1);
          toApp(no, { id: turn.from?.id, result: { stopReason: "cancelled" } });
        }
        persist();
      }
      send({ method: frame.method, ...(frame.params === undefined ? {} : { params: "sessionId" in frame.params ? { ...frame.params, sessionId: chat.sessionId } : frame.params }) });
    }
  };

  const attach = (out: AttachedApp): Attachment => {
    appSeq += 1;
    const app: App = { no: appSeq, out, ready: false };
    apps.set(app.no, app);
    projectApps.attached(app.no);
    publish();
    event("app-attached", `${app.no} (${apps.size} attached)`);
    return {
      receive(frame) {
        if (!apps.has(app.no) || stopping.signal.aborted) return;
        // `initialize` is answered at once when a child has answered one; anything else waits for a ready child.
        if (isRequest(frame) && frame.method === ACP_AGENT_METHODS.initialize && initResult !== undefined) {
          fromApp(app, frame);
          return;
        }
        whenReady(() => {
          if (apps.has(app.no)) fromApp(app, frame);
        });
      },
      detach() {
        if (!apps.delete(app.no)) return;
        projectApps.left(app.no);
        for (const [key, asked] of editorAsks) {
          if (asked !== app.no) continue;
          editorAsks.delete(key);
          send({ id: key, result: { prepared: false } });
        }
        // Its prompts still in the queue are dropped (nobody gets their answer); a running one finishes. One the daily
        // limit holds is kept: the owner wrote it and may close the app long before they answer the card.
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          const turn = queue[i];
          if (turn?.from?.app !== app.no) continue;
          if (keptOnDisk(turn)) queue[i] = { text: turn.text, origin: originOf(turn) };
          else queue.splice(i, 1);
        }
        for (const [key, route] of forwarded) if (route.app === app.no && !route.load) forwarded.delete(key);
        if (loadingFor === app.no) {
          loadingFor = undefined;
          nextLoad();
        }
        publish();
        event("app-detached", `${app.no} (${apps.size} attached)`);
        settleIdle();
      },
    };
  };

  // ---- the socket apps attach on ----

  let listener: Server | undefined;
  const sockets = new Set<Socket>();
  if (options.socketPath !== undefined) {
    const socketPath = options.socketPath;
    ensureAssistantDir(dir);
    // A socket a service that died left behind: only one service runs (the assistant lock), so it is stale.
    rmSync(socketPath, { force: true });
    listener = createServer((socket) => {
      sockets.add(socket);
      const attachment = attach({ send: (frame) => socket.write(`${JSON.stringify(frame)}\n`) });
      let buffered = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffered += chunk;
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line !== "") {
            try {
              attachment.receive(JSON.parse(line) as ServiceFrame);
            } catch {
              logError(`assistant service: unreadable line from an attached app: ${line.slice(0, 120)}`);
            }
          }
          newline = buffered.indexOf("\n");
        }
      });
      const gone = (): void => {
        sockets.delete(socket);
        attachment.detach();
      };
      socket.on("close", gone);
      socket.on("error", gone);
    });
    listener.on("error", (error) => logError(`assistant service: the attach socket failed: ${error.message}`));
    listener.listen(socketPath, () => {
      try {
        chmodSync(socketPath, 0o600);
      } catch (error) {
        logError(`assistant service: the attach socket's mode was not set: ${error instanceof Error ? error.message : String(error)}`);
      }
      event("listening", socketPath);
    });
  }

  return {
    status: () => ({
      state,
      restarts,
      attached: apps.size,
      ...(connection?.pid === undefined ? {} : { childPid: connection.pid }),
      ...(chat.sessionId === undefined ? {} : { sessionId: chat.sessionId }),
      ...(lastExit === undefined ? {} : { lastExit }),
    }),
    queued: () => queue.map((turn) => turn.text),
    idle: () =>
      new Promise((resolve) => {
        idleWaiters.push(resolve);
        settleIdle();
      }),
    attach,
    notice(text) {
      if (chat.sessionId === undefined || ![...apps.values()].some((app) => app.ready)) return false;
      toApps(
        { method: ACP_CLIENT_METHODS.sessionUpdate, params: { sessionId: chat.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${text}\n` }, _meta: SYSTEM_NOTE_META } } },
        (app) => app.ready,
      );
      return true;
    },
    async stop() {
      if (stopping.signal.aborted) return;
      stopping.abort();
      stopListening?.();
      clearTimeout(busyTimer);
      clearTimeout(limitTimer);
      // Before the apps' sockets close: from here on nobody hears how a request of the chat ended.
      projectApps.serviceStopping();
      if (listener !== undefined) {
        const closing = listener;
        await new Promise<void>((resolve) => {
          closing.close(() => resolve());
          for (const socket of sockets) socket.destroy();
        });
        if (options.socketPath !== undefined) rmSync(options.socketPath, { force: true });
      }
      const conn = connection;
      if (conn !== undefined) {
        conn.terminate();
        const grace = new Promise<"timeout">((resolve) => {
          const timer = setTimeout(() => resolve("timeout"), options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS);
          timer.unref?.();
        });
        if ((await Promise.race([conn.exited, grace])) === "timeout") conn.kill();
      }
      await supervisor;
      state = "stopped";
      persist();
      removeServiceState(dir, servicePid);
    },
  };
}

/** A real `keryx acp --profile assistant` child: `argv[0]` is the program, its stdio the ACP wire. */
export function spawnChatChild(options: { argv: readonly string[]; env?: Record<string, string | undefined>; cwd?: string; onStderr?: (line: string) => void }): ChatConnection {
  const proc = Bun.spawn([...options.argv], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    // The child knows its service by this pid even past the CLI's own re-exec (see `SERVICE_PARENT_ENV`).
    env: { ...(options.env ?? process.env), [SERVICE_PARENT_ENV]: String(process.pid) },
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  });
  const lines = async function* (stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of stream) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        yield buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
      }
    }
    if (buffered !== "") yield buffered;
  };
  const onStderr = options.onStderr;
  if (onStderr !== undefined) {
    void (async () => {
      for await (const line of lines(proc.stderr)) onStderr(line);
    })().catch(() => undefined);
  } else {
    void proc.stderr.pipeTo(new WritableStream()).catch(() => undefined);
  }
  return {
    pid: proc.pid,
    send(line) {
      try {
        proc.stdin.write(`${line}\n`);
        void proc.stdin.flush();
      } catch {
        // The child is gone; its exit ends the connection.
      }
    },
    lines: lines(proc.stdout),
    exited: proc.exited.then((code) => (proc.signalCode !== null && proc.signalCode !== undefined ? `signal ${proc.signalCode}` : `code ${code}`)),
    terminate: () => proc.kill("SIGTERM"),
    kill: () => proc.kill("SIGKILL"),
  };
}
