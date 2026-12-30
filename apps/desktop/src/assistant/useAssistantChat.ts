// The assistant chat's client (flow 541, T11, AC9, AC16): one conversation with the app's single
// `keryx acp --profile assistant`, over the host channel T10 built (platform/assistant.ts, src-tauri assistant_chat.rs).
//
// A thin hook of its own, not `useAcpSession` behind an adapter: that hook is a project window (`session/list` of a
// cwd, panel MCP servers, delegate terminals, Run results, review drafts, SSH fallback, its own bridge channel and
// start/stop), none of which the chat has. What the two share is reused as is: `AcpClient`, the session reducer and
// `shownView` (transcript items, plan, modes, usage), `DialogQueue` and `answerAgentRequest` (approval cards and
// `ask_user`), and `answerSendToProject`.
//
// The chat is a singleton. The host runs one process and hands it to the view that last attached; that view sends
// `initialize` again and `session/load`s the session id every view shares (`ChatSessionStore`), so a view that comes
// back finds the same conversation, and nobody starts a second process. Requests nobody answered yet (an approval)
// come back in the start answer and are handed to the client after the load.
//
// The composer queues while a turn runs, with the project sessions' queue (reducer `queueAdd`, `QueuePanel`) and
// drained as they drain it (`pendingQueueSend`, then `queueShift`). A view that loses the chat keeps its queue with
// its transcript and sends none of it (its session is released, so `pendingQueueSend` refuses). When that view
// connects again (Use here, Restart, opening the view again) the queue comes back paused: the chat may have moved on
// in another window meanwhile, so the operator resumes it (or sends one now) rather than it going out by itself.

import type { ScheduleDraftInput } from "../platform/schedules";
import { discussionOf } from "../schedules/discuss";
import { VOICE_RECAP } from "../acp/providers";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { AcpClient, NO_REPLY, RpcError, type Transport } from "../acp/client";
import { isBusyRefusal, stopReasonNotice } from "../session/clientRules";
import { CANCEL_REQUEST, type AskUserResult, type ConfigOption, type InitializeResult, type LoadSessionResult, type NewSessionResult, type PermissionOutcome, type SessionUpdate } from "../acp/types";
import { errMessage } from "../lib/format";
import type { Unlisten } from "../platform/backend";
import {
  assistantBackgroundAvailable,
  assistantChatRelease,
  assistantChatStart,
  assistantChatStop,
  assistantChatTransport,
  assistantSendToProject,
  listenAssistantChat,
  type AssistantChatListeners,
  type AssistantStartInfo,
} from "../platform/assistant";
import { answerAgentRequest } from "../session/agentRequests";
import { DialogQueue, type PendingAsk, type PendingPermission } from "../session/dialogQueue";
import { initialState, pendingQueueSend, reducer, shownView, type Action, type ConvState, type QueueEdit, type RoutedUpdate } from "../session/reducer";
import { buildUserPrompt } from "../session/userPrompt";
import {
  ASSISTANT_CWD,
  assistantInitializeParams,
  composerBlock,
  exitStatus,
  localChatSessionStore,
  servesAssistantChat,
  type ChatSessionStore,
  type ChatStatus,
} from "./assistantChatModel";
import { assistantModeToApply, rememberAssistantMode } from "./assistantMode";
import { readDesktopProjects, watchDesktopProjects, type DesktopProjectEntry } from "../shell/projectCatalog";
import { answerSendToProject, SEND_TO_PROJECT_METHOD, type Forward } from "./sendToProject";
import { dropSettledCard, settledRequestsAfterAttach } from "../acp/requestRegistry";
import { ADDRESS_BOOK_METHOD, parseAddressBook, type AddressBookView } from "./addressBook";

/** Desktop's local projects, for the assistant to offer beside keryx's project registry. */
export interface DesktopProjectSource {
  /** The list now; null when it could not be read (keryx keeps the last one it was told). */
  read(): Promise<readonly DesktopProjectEntry[] | null>;
  /** Calls `update` on each change of the list; returns the stop. */
  watch(update: () => void): () => void;
}

/** `_keryx/assistant/desktop_projects`: tells keryx the projects Desktop knows; each statement replaces the last. */
export const DESKTOP_PROJECTS_METHOD = "_keryx/assistant/desktop_projects";

/** What the chat needs from the host; the platform by default, a fake in tests. */
export interface AssistantChatHost {
  /** `background`: nobody opened the chat here; refused unless `backgroundAvailable`. */
  start(background?: boolean): Promise<AssistantStartInfo>;
  /** The assistant service runs the chat and no other view has it. Absent: this view never attaches on its own. */
  backgroundAvailable?(): Promise<boolean>;
  /** This view left the chat. */
  release?(): Promise<void>;
  stop(): Promise<void>;
  transport: Transport;
  listen(listeners: AssistantChatListeners): Promise<Unlisten>;
  sendToProject: Forward;
  sessions: ChatSessionStore;
  /** Absent: keryx is told no projects of Desktop's, and the assistant offers its registry's only. */
  projects?: DesktopProjectSource;
}

export const platformChatHost: AssistantChatHost = {
  start: assistantChatStart,
  backgroundAvailable: assistantBackgroundAvailable,
  release: assistantChatRelease,
  stop: assistantChatStop,
  transport: assistantChatTransport,
  listen: listenAssistantChat,
  sendToProject: assistantSendToProject,
  sessions: localChatSessionStore,
  projects: { read: readDesktopProjects, watch: watchDesktopProjects },
};

export interface AssistantChatOptions {
  /**
   * The view is on screen (the default). One mounted hidden attaches to the assistant service in the background, so the
   * chat can give work to projects before anybody opens it here.
   */
  visible?: boolean;
  /** Opening the view after it was hidden is a first visit again: a chat that ended meanwhile starts, without Restart. */
  everyVisitFirst?: boolean;
  /** The window can show the task editor: takes a scheduled task agreed in the chat, once the chat is on screen. */
  onSchedule?: ((draft: ScheduleDraftInput) => void) | undefined;
  /** How often a chat that ended here looks whether it can attach to the assistant service again. */
  backgroundPollMs?: number;
  /** How long to wait before loading the chat's session again while a turn another view started still runs. */
  busyRetryMs?: number;
  /** The longest `initialize` may take before the chat counts as failed. */
  initializeTimeoutMs?: number;
  /**
   * How long a send keryx refused as busy keeps trying in all before it counts as failed. Longer than keryx's
   * permission wait in a project request's turn (5 min), so a send never fails while that turn may still end.
   */
  sendRetryDeadlineMs?: number;
  /**
   * The most a refused send waits before it tries again. It goes again at once when the turn that held the chat ends
   * (the busy→idle update); this covers a busy chat whose turn this view is not told about.
   */
  sendRetryPollMs?: number;
}

const BUSY_RETRY_MS = 2000;
/** How often a view looks for the assistant service to attach to. */
export const BACKGROUND_POLL_MS = 5000;
/** The longest wait between two background attempts that keep failing. */
const BACKGROUND_RETRY_MAX_MS = 60_000;
const INITIALIZE_TIMEOUT_MS = 30_000;
const UNKNOWN_SESSION = -32002;
/** New chat, while the assistant service runs the chat. */
const SAME_CHAT = "While the assistant runs in the background it has one chat, shared with Telegram, so this is still the same chat.";
/** A message written in the assistant's Telegram topic (`KERYX_ACP_EXTENSION_METHODS.assistantIncoming`). */
const INCOMING_METHOD = "_keryx/assistant/incoming";
/** A Telegram message this view took and then could not send: keryx tells its topic to send it again. */
const INCOMING_UNDELIVERED_METHOD = "_keryx/assistant/incoming_undelivered";
/**
 * A send refused as busy (a turn keryx started by itself took the chat first, e.g. a project's reply) is tried again
 * when that turn ends, for at most this long in all: above keryx's 5 min permission wait of such a turn and the 7 min it
 * may wait between retries of one model call together. A turn can still hold the chat longer (several failing calls, a
 * provider that names its own wait); then the message fails, and its writer is told.
 */
export const SEND_RETRY_DEADLINE_MS = 15 * 60_000;
/** The longest a refused send waits for the busy→idle update before it tries again anyway. */
const SEND_RETRY_POLL_MS = 10_000;
/** One handed over later than this is not sent: the operator no longer expects it to run. */
const INCOMING_MAX_AGE_MS = 10 * 60_000;
/** The composer's hold while New chat waits for keryx's new session. */
const NEW_CHAT_STARTING = "Starting a new chat… Send once it opens.";

/**
 * A turn runs in the chat: this view's, or one keryx started by itself (a project session's reply coming back,
 * `remoteTurn`). A prompt sent meanwhile would be refused as busy, so it joins the queue instead.
 */
function chatBusy(conv: ConvState | undefined): boolean {
  return conv !== undefined && (conv.busy || !!conv.remoteTurn);
}

interface Live {
  client: AcpClient | null;
  /** Bumped by every connect, restart, detach and unmount: a continuation of an older one does nothing. */
  gen: number;
  initialized: boolean;
  sessionId: string | null;
  /** This view's own prompt is in flight. */
  turn: boolean;
  unlisten: Unlisten | null;
  retry: number;
  /** The connection was made in the background. */
  background: boolean;
}

export function useAssistantChat(host: AssistantChatHost = platformChatHost, options: AssistantChatOptions = {}) {
  const busyRetryMs = options.busyRetryMs ?? BUSY_RETRY_MS;
  const initializeTimeoutMs = options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS;
  const sendRetryDeadlineMs = options.sendRetryDeadlineMs ?? SEND_RETRY_DEADLINE_MS;
  const sendRetryPollMs = options.sendRetryPollMs ?? SEND_RETRY_POLL_MS;
  const [win, rawDispatch] = useReducer(reducer, initialState);
  const winRef = useRef(win);
  winRef.current = win;
  const [status, setStatus] = useState<ChatStatus>({ kind: "connecting" });
  const [dialogVersion, setDialogVersion] = useState(0);
  const dialogsRef = useRef<DialogQueue | null>(null);
  if (!dialogsRef.current) dialogsRef.current = new DialogQueue(() => setDialogVersion((v) => v + 1));
  const dialogs = dialogsRef.current;
  const live = useRef<Live>({ client: null, gen: 0, initialized: false, sessionId: null, turn: false, unlisten: null, retry: 0, background: false });
  const backgroundPollMs = options.backgroundPollMs ?? BACKGROUND_POLL_MS;
  const visible = options.visible ?? true;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const onSchedule = useRef(options.onSchedule);
  onSchedule.current = options.onSchedule;
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraftInput | null>(null);
  useEffect(() => {
    if (!visible || !scheduleDraft) return;
    setScheduleDraft(null);
    onSchedule.current?.(scheduleDraft);
  }, [visible, scheduleDraft]);
  /** Only the background attached this view so far: opening it is its first visit, which starts the chat as ever. */
  const unseen = useRef(!visible);
  /** The chat's mode is still to be set to the operator's: it is left alone until they open the view. */
  const modeDue = useRef(false);
  /** Background attempts since the chat was last ready here. */
  const attempts = useRef(0);
  const sendSequence = useRef(0);
  /**
   * `submit` and "the chat is loaded", for a message that arrives from Telegram. The message's id travels with it
   * (into the queue, into the send), so one that never goes out is reported back to its topic.
   */
  const incoming = useRef<{ submit: (text: string, incomingId?: string) => boolean; ready: boolean }>({ submit: () => false, ready: false });
  /** Sends refused as busy, waiting for the turn that holds the chat to end: woken when it does. */
  const idleWaiters = useRef(new Set<() => void>());
  /** The chat had a turn this view did not send running (a project's reply) at the last look. */
  const remoteBusy = useRef(false);
  /** `connect` itself, for the reload that finds the session gone and opens the chat again. */
  const connectRef = useRef<((banner?: string, background?: boolean) => Promise<void>) | null>(null);

  // session/update notifications are applied once per animation frame (a timer covers a hidden view), so a replay
  // or a fast stream is not one render per update; every other action applies the queued ones first.
  const queue = useRef<RoutedUpdate[]>([]);
  const timers = useRef({ raf: 0, timeout: 0 });
  const cancelFlush = useCallback(() => {
    const t = timers.current;
    if (t.raf) cancelAnimationFrame(t.raf);
    if (t.timeout) window.clearTimeout(t.timeout);
    t.raf = 0;
    t.timeout = 0;
  }, []);
  const flush = useCallback(() => {
    cancelFlush();
    const batch = queue.current;
    if (batch.length === 0) return;
    queue.current = [];
    rawDispatch({ t: "updates", updates: batch });
  }, [cancelFlush]);
  const enqueue = useCallback((u: RoutedUpdate) => {
    queue.current.push(u);
    const t = timers.current;
    if (t.raf || t.timeout) return;
    t.raf = requestAnimationFrame(flush);
    t.timeout = window.setTimeout(flush, 250);
  }, [flush]);
  const dispatch = useCallback((a: Action) => {
    flush();
    rawDispatch(a);
  }, [flush]);

  /** This view lost the connection (exit, detach, restart): pending requests are left unanswered for the next owner. */
  const drop = useCallback((client: AcpClient | null) => {
    const l = live.current;
    window.clearTimeout(l.retry);
    l.retry = 0;
    // Closed first, so the dialogs dropped below answer nobody: the host hands them to whichever view attaches next.
    client?.close("the assistant chat left this view");
    dialogs.dropAll();
    if (l.client === client) l.client = null;
    l.initialized = false;
    l.turn = false;
    dispatch({ t: "connectionReset" });
  }, [dialogs, dispatch]);

  /** The assistant runs in trust unless the operator chose another mode: move a session that opened elsewhere. */
  const applyDefaultMode = useCallback(async (client: AcpClient, sessionId: string, modes: { currentModeId?: string; availableModes?: Array<{ id: string }> } | null | undefined) => {
    const wanted = assistantModeToApply(modes);
    if (wanted === undefined) return;
    // Starting Desktop does not change how the chat Telegram uses asks; opening the chat does.
    if (!visibleRef.current) {
      modeDue.current = true;
      return;
    }
    try {
      await client.request("session/set_mode", { sessionId, modeId: wanted });
      if (live.current.client === client) dispatch({ t: "updates", updates: [{ sessionId, at: Date.now(), update: { sessionUpdate: "current_mode_update", currentModeId: wanted } }] });
    } catch {
      // The chip keeps showing what the session really runs in.
    }
  }, [dispatch]);

  /** Load the chat's session; while a turn another view started is still running keryx refuses, so try again later. */
  const loadError = useRef("");
  const loadSession = useCallback(async (client: AcpClient, gen: number, sessionId: string): Promise<"loaded" | "busy" | "gone" | "failed"> => {
    const l = live.current;
    dispatch({ t: "loadStart", sessionId });
    try {
      const r = await client.request<LoadSessionResult>("session/load", { sessionId, cwd: ASSISTANT_CWD, mcpServers: [] });
      if (l.gen !== gen || l.client !== client) return "gone";
      dispatch({ t: "loadDone", sessionId, modes: r?.modes, configOptions: r?.configOptions, show: true });
      void applyDefaultMode(client, sessionId, r?.modes);
      return "loaded";
    } catch (e) {
      // The connection ended under the load (an exit, a detach): its own handler says so.
      if (l.gen !== gen || l.client !== client) return "gone";
      dispatch({ t: "loadFailed", sessionId });
      if (isBusyRefusal(e)) return "busy";
      // Only a session keryx no longer knows is replaced; any other failure keeps the stored id, so Restart tries it again.
      if (e instanceof RpcError && e.code === UNKNOWN_SESSION) return "gone";
      loadError.current = errMessage(e);
      return "failed";
    }
  }, [dispatch, applyDefaultMode]);

  /**
   * Slice 5: the cards this view holds for the chat's session may stand for requests keryx settled while no view was
   * attached (a request replayed from the start answer's snapshot after its close, or one this view held across a
   * reload). keryx is asked what became of them; a settled one's card goes, exactly as on a live `_keryx/request`.
   */
  const catchUpRequests = useCallback(async (client: AcpClient, gen: number, sessionId: string) => {
    const settled = await settledRequestsAfterAttach(client, sessionId, dialogs.requestIds(sessionId));
    const l = live.current;
    if (l.gen !== gen || l.client !== client) return;
    for (const requestId of settled) dialogs.dropRequest(sessionId, requestId);
  }, [dialogs]);

  const scheduleReload = useCallback((client: AcpClient, gen: number, sessionId: string) => {
    const l = live.current;
    window.clearTimeout(l.retry);
    l.retry = window.setTimeout(() => {
      l.retry = 0;
      if (l.gen !== gen || l.client !== client) return;
      void loadSession(client, gen, sessionId).then((outcome) => {
        if (l.gen !== gen || l.client !== client) return;
        if (outcome === "loaded") void catchUpRequests(client, gen, sessionId);
        if (outcome === "busy") scheduleReload(client, gen, sessionId);
        // keryx no longer has the session the turn ran in: open the chat again, which starts a new session.
        else if (outcome === "gone") void connectRef.current?.(undefined, l.background);
        else if (outcome === "failed") dispatch({ t: "banner", level: "error", text: `The assistant chat could not be reloaded (${loadError.current}). Restart to try again.` });
      });
    }, busyRetryMs);
  }, [busyRetryMs, loadSession, dispatch, catchUpRequests]);

  /** `banner` is a warning the caller wants shown on the fresh connection (connecting clears the old ones first). */
  /**
   * Tells the chat's keryx the projects Desktop knows, on `client` while it is the live, initialized one. A list that
   * could not be read, or a send that failed (another view took the chat), is not retried: the next change or the next
   * connect sends it again.
   */
  const projectsRead = useRef(0);
  const tellProjects = useCallback(async (client: AcpClient) => {
    const source = host.projects;
    if (!source) return;
    // Reads may resolve out of order: only the latest one is sent, so an older list never lands last.
    const read = ++projectsRead.current;
    const projects = await source.read().catch(() => null);
    if (read !== projectsRead.current) return;
    const l = live.current;
    // A view that is not the chat's owner any more has its write refused by the host; the owner tells keryx itself.
    if (projects !== null && l.client === client && l.initialized) client.notify(DESKTOP_PROJECTS_METHOD, { projects });
  }, [host]);

  useEffect(() => {
    const source = host.projects;
    if (!source) return;
    return source.watch(() => {
      const client = live.current.client;
      if (client && live.current.initialized) void tellProjects(client);
    });
  }, [host, tellProjects]);

  const connect = useCallback(async (banner?: string, background = false) => {
    const l = live.current;
    l.background = background;
    if (!background) unseen.current = false;
    modeDue.current = false;
    const gen = ++l.gen;
    // The queue this view kept from its last connection: it comes back paused (see the header).
    const priorId = l.sessionId;
    const leftover = priorId ? (winRef.current.convs[priorId]?.queue ?? []).map((q) => ({ text: q.text, incomingId: q.incomingId })) : [];
    l.unlisten?.();
    l.unlisten = null;
    drop(l.client);
    dispatch({ t: "clearBanners" });
    if (banner) dispatch({ t: "banner", level: "warn", text: banner });
    // The session this chat will load is known before keryx answers, so a request for it that lands while the chat
    // initializes is admitted instead of cancelled (review r1 F-012).
    let stored = host.sessions.read();
    l.sessionId = stored;
    setStatus({ kind: "connecting" });
    // Ids of its own: the host forwards keryx's replies to whichever view owns the chat now, and a reply to a request
    // an earlier owner sent (its prompt, still running) must not resolve one of this client's.
    const client = new AcpClient(host.transport, undefined, `${crypto.randomUUID()}:`);
    l.client = client;
    const current = () => l.gen === gen && l.client === client;
    let initialized = false;

    client.onNotification = (method, params) => {
      if (method === "session/update") {
        const p = params as { sessionId?: unknown; update?: SessionUpdate } | null;
        if (p?.update && typeof p.sessionId === "string") {
          // The request registry settled one of the chat's requests (answered anywhere, withdrawn, expired): its card goes.
          dropSettledCard(dialogs, p.sessionId, p.update);
          enqueue({ sessionId: p.sessionId, update: p.update, at: Date.now() });
        }
      } else if (method === CANCEL_REQUEST) {
        const id = (params as { requestId?: unknown } | null)?.requestId;
        if (typeof id === "string" || typeof id === "number") dialogs.dropRequestId(id);
      }
    };
    // Every request for the chat's session raises its card, whoever started the turn (a request handed over from
    // another view arrives with no turn of this view's running).
    const admit = {
      admit: (params: unknown) => {
        const sid = (params as { sessionId?: unknown } | null)?.sessionId;
        return typeof sid === "string" && sid === l.sessionId ? sid : null;
      },
    };
    // A send to a project goes to the host with its id: the host runs each request once and answers keryx itself, so
    // one handed over from a view that took the chat (or seen twice around an attach) is never delivered again.
    // A request can reach this client twice: live, and again in the start answer's snapshot (the host attaches before
    // it snapshots). The first one is the one answered (review r1 F-067).
    // Only the start answer's snapshot can repeat a request, and it is replayed once at the end of connect: the ids are
    // kept until then and dropped after, so a long connection does not collect one per request it ever saw.
    const seenRequests = new Set<string>();
    let dedupe = true;
    client.onRequest = (method, params, id) => {
      const key = String(id);
      if (dedupe) {
        if (seenRequests.has(key)) return Promise.resolve(NO_REPLY);
        seenRequests.add(key);
      }
      // The assistant service sends its open cards again after every load, also past the snapshot's replay: a card that
      // is on screen already is not raised a second time.
      if (dialogs.holds(id)) return Promise.resolve(NO_REPLY);
      if (method === INCOMING_METHOD) {
        const { text, at, id: incomingId } = (params ?? {}) as { text?: unknown; at?: unknown; id?: unknown };
        if (typeof text !== "string" || typeof at !== "string" || Date.now() - Date.parse(at) > INCOMING_MAX_AGE_MS) {
          return Promise.reject(new RpcError(-32602, "that message is too old or malformed"));
        }
        // Not loaded yet: keryx keeps it and asks again.
        const accepted = current() && incoming.current.ready && incoming.current.submit(text, typeof incomingId === "string" ? incomingId : undefined);
        return Promise.resolve({ accepted });
      }
      return method === SEND_TO_PROJECT_METHOD
        ? answerSendToProject(params, id, host.sendToProject)
        : answerAgentRequest(method, params, admit, dialogs, undefined, id, onSchedule.current && ((_sessionId, draft) => setScheduleDraft(draft)));
    };
    client.onReplyFailed = (method, error) => {
      if (current()) dispatch({ t: "banner", level: "error", text: `Could not send keryx the answer to ${method}: ${error}` });
    };

    try {
      const off = await host.listen({
        onMessage: (line) => {
          if (current()) client.handleLine(line);
        },
        onError: (message) => {
          if (current()) dispatch({ t: "banner", level: "warn", text: message });
        },
        // Read by generation only: a send that failed on the dying process may have ended this connection first,
        // and the exit still says why (a `--profile` usage error is a keryx too old for the chat).
        onExit: (info) => {
          if (l.gen !== gen) return;
          drop(client);
          setStatus(exitStatus(info, initialized));
        },
        onDetached: (owner) => {
          if (l.gen !== gen) return;
          drop(client);
          setStatus({ kind: "detached", owner });
        },
      });
      if (l.gen !== gen) {
        off();
        return;
      }
      l.unlisten = off;
      const start = await host.start(background);
      if (!current()) return;
      // The attach is done, so no other view receives keryx's replies and none can write the stored id any more. One that
      // finished a New chat between the read above and the attach has written a newer id: this view opens that one, not
      // the old one it read, and does not write the old id back over it.
      const attached = host.sessions.read();
      if (attached !== stored) {
        stored = attached;
        l.sessionId = attached;
      }
      const init = await client.request<InitializeResult>("initialize", assistantInitializeParams(start.sendToProjectAnswerMs, onSchedule.current !== undefined), initializeTimeoutMs);
      if (!current()) return;
      if (!servesAssistantChat(init)) {
        drop(client);
        setStatus({ kind: "tooOld", found: init?.agentInfo?.version ?? null });
        return;
      }
      initialized = true;
      l.initialized = true;
      // Before the chat's session opens, so the first turn's projects_list already sees Desktop's projects.
      await tellProjects(client);
      if (!current()) return;

      let sessionId: string | null = null;
      // The reducer's load keeps the queue of the session it reloads; any other way in starts with an empty one.
      let queueKept = false;
      if (stored) {
        const outcome = await loadSession(client, gen, stored);
        if (!current()) return;
        if (outcome === "loaded") {
          sessionId = stored;
          queueKept = stored === priorId;
        }
        else if (outcome === "failed") {
          // Not "unknown session": the chat may still be there, so no new session is started over it.
          throw new Error(`The previous assistant chat could not be opened (${loadError.current}). Restart to try again.`);
        } else if (outcome === "busy") {
          // A turn another view started is still running: show what it streams from now, load the whole chat after.
          sessionId = stored;
          dispatch({ t: "created", sessionId, show: true });
          dispatch({ t: "busy", sessionId, busy: true, at: Date.now() });
          dispatch({ t: "notice", sessionId, level: "info", text: "The assistant is still answering a message sent from another window. The whole chat shows once it finishes." });
          scheduleReload(client, gen, sessionId);
        }
      }
      if (!sessionId) {
        const r = await client.request<NewSessionResult>("session/new", { cwd: ASSISTANT_CWD, mcpServers: [] });
        if (!current()) return;
        if (typeof r?.sessionId !== "string") throw new Error("keryx returned no session id for the assistant chat");
        sessionId = r.sessionId;
        if (r._meta?.keryx?.hostedChat === true) {
          const outcome = await loadSession(client, gen, sessionId);
          if (!current()) return;
          if (outcome !== "loaded") throw new Error(`The assistant chat could not be opened (${loadError.current || outcome}). Restart to try again.`);
        } else {
          dispatch({ t: "created", sessionId, modes: r.modes, configOptions: r.configOptions, show: true });
          void applyDefaultMode(client, sessionId, r.modes);
        }
      }
      l.sessionId = sessionId;
      host.sessions.write(sessionId);
      if (leftover.length > 0) {
        if (!queueKept) for (const q of leftover) dispatch({ t: "queueAdd", sessionId, text: q.text, ...(q.incomingId ? { incomingId: q.incomingId } : {}) });
        dispatch({ t: "queuePause", sessionId, paused: true });
      }
      // Requests the previous owner left unanswered (an approval card): this view answers them now.
      for (const line of start.pendingRequests) client.handleLine(line);
      dedupe = false;
      seenRequests.clear();
      // The cards just raised (and any that arrived live during the attach) may be for requests keryx settled while no
      // view listened: ask, and drop the settled ones (slice 5).
      void catchUpRequests(client, gen, sessionId);
      dispatch({ t: "phase", phase: "ready" });
      attempts.current = 0;
      setStatus({ kind: "ready" });
    } catch (e) {
      if (!current()) return;
      drop(client);
      setStatus({ kind: "exited", code: null, detail: errMessage(e) || "The assistant chat could not start." });
    }
  }, [host, initializeTimeoutMs, dialogs, dispatch, drop, enqueue, loadSession, scheduleReload, tellProjects, catchUpRequests]);
  connectRef.current = connect;

  useEffect(() => {
    void connect(undefined, unseen.current);
    return () => {
      const l = live.current;
      l.gen++;
      cancelFlush();
      queue.current = [];
      window.clearTimeout(l.retry);
      l.unlisten?.();
      l.unlisten = null;
      // The process is the app's, not this view's: leaving the view leaves it running for the next one.
      l.client?.close("the assistant view closed");
      l.client = null;
      dialogs.dropAll();
      void host.release?.().catch(() => {});
    };
    // one chat per mounted view; a new host is a new view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  /** Stop the chat's keryx and start exactly one new one (Restart, and the re-check after a keryx update). */
  const restarting = useRef(false);
  const [restartBusy, setRestartBusy] = useState(false);
  const restart = useCallback(async () => {
    if (restarting.current) return;
    restarting.current = true;
    setRestartBusy(true);
    const l = live.current;
    const gen = ++l.gen;
    l.unlisten?.();
    l.unlisten = null;
    drop(l.client);
    setStatus({ kind: "connecting" });
    try {
      let stopFailure: { cause: unknown } | null = null;
      try {
        await host.stop();
      } catch (e) {
        stopFailure = { cause: e };
      }
      // The view unmounted (its cleanup moves the generation on) while keryx stopped: it starts nothing, so no
      // process is held and no listener is left for a view that is gone (review F-176).
      if (l.gen !== gen) return;
      // Starting again still attaches to whatever runs; the stop failure is said, not hidden.
      await connect(stopFailure !== null ? `The assistant chat could not be stopped first: ${errMessage(stopFailure.cause)}` : undefined);
    } finally {
      restarting.current = false;
      setRestartBusy(false);
    }
  }, [host, connect, drop]);

  // The welcome screen's view is kept only while the background holds it: each opening is a first visit there.
  const everyVisitFirst = options.everyVisitFirst ?? false;
  useEffect(() => {
    if (!visible && everyVisitFirst) unseen.current = true;
  }, [visible, everyVisitFirst]);

  // The first visit to a view the background attached: what the background could not do, or left alone, is done now.
  useEffect(() => {
    if (!visible) return;
    const l = live.current;
    if (unseen.current && (status.kind === "exited" || status.kind === "tooOld")) {
      void connect();
      return;
    }
    if (status.kind !== "ready") return;
    unseen.current = false;
    if (modeDue.current && l.client && l.sessionId) {
      modeDue.current = false;
      void applyDefaultMode(l.client, l.sessionId, winRef.current.convs[l.sessionId]?.modes);
    }
  }, [visible, status, connect, applyDefaultMode]);

  // A chat that ended here (the service restarted, the window that had taken it closed) attaches to the service again by
  // itself, shown or hidden. It never starts a chat of the app's own: that stays with Restart.
  useEffect(() => {
    if (!host.backgroundAvailable || (status.kind !== "exited" && status.kind !== "detached")) return;
    let timer = 0;
    let over = false;
    const look = async () => {
      const available = await host.backgroundAvailable!().catch(() => false);
      if (over) return;
      if (!available || restarting.current) {
        timer = window.setTimeout(() => void look(), backgroundPollMs);
        return;
      }
      attempts.current += 1;
      void connect(undefined, true);
    };
    timer = window.setTimeout(() => void look(), Math.min(backgroundPollMs * 2 ** attempts.current, Math.max(backgroundPollMs, BACKGROUND_RETRY_MAX_MS)));
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [host, status, connect, backgroundPollMs]);

  /** Take the chat back from the view that holds it (Use here). */
  const attach = useCallback(() => {
    if (restarting.current) return;
    void connect();
  }, [connect]);

  /**
   * New chat: a fresh keryx session for the assistant, stored for every view, so a later attach (another window, the
   * next launch) loads only it instead of replaying the whole history. The old session stays in keryx, no longer
   * attached; a queue left in it moves into the new chat, paused. The process, its single owner and the takeover rules are unchanged. Refused while a turn runs; while keryx
   * answers `session/new` nothing is sent (the composer is held and says so, the queue waits), so no message runs in
   * the session about to be left.
   */
  const startingChat = useRef(false);
  const [newChatBusy, setNewChatBusy] = useState(false);
  const newChat = useCallback(async (): Promise<boolean> => {
    const l = live.current;
    const client = l.client;
    const previous = l.sessionId;
    if (startingChat.current || !client || !l.initialized || l.turn || (previous && chatBusy(winRef.current.convs[previous]))) return false;
    startingChat.current = true;
    setNewChatBusy(true);
    try {
      const r = await client.request<NewSessionResult>("session/new", { cwd: ASSISTANT_CWD, mcpServers: [] });
      if (l.client !== client) return false;
      if (typeof r?.sessionId !== "string") throw new Error("keryx returned no session id for the assistant chat");
      if (r._meta?.keryx?.hostedChat === true && r.sessionId === previous) {
        // The chat on screen is the service's only one: leave it as it is, and say why nothing new opened.
        dispatch({ t: "banner", level: "warn", text: SAME_CHAT });
        return true;
      }
      dispatch({ t: "created", sessionId: r.sessionId, modes: r.modes, configOptions: r.configOptions, show: true });
      void applyDefaultMode(client, r.sessionId, r.modes);
      // What Stop left in the queue goes with the operator into the new chat, paused: they send it or delete it.
      const carried = previous && previous !== r.sessionId ? (winRef.current.convs[previous]?.queue ?? []) : [];
      for (const q of carried) dispatch({ t: "queueAdd", sessionId: r.sessionId, text: q.text, ...(q.incomingId ? { incomingId: q.incomingId } : {}) });
      if (carried.length > 0) dispatch({ t: "queuePause", sessionId: r.sessionId, paused: true });
      if (previous && previous !== r.sessionId) {
        dialogs.dropSession(previous);
        dispatch({ t: "removed", sessionId: previous });
      }
      l.sessionId = r.sessionId;
      host.sessions.write(r.sessionId);
      return true;
    } catch (e) {
      if (l.client === client) dispatch({ t: "banner", level: "error", text: `Could not start a new chat: ${errMessage(e)}` });
      return false;
    } finally {
      startingChat.current = false;
      setNewChatBusy(false);
    }
  }, [host, dialogs, dispatch]);

  // A send refused as busy goes again the moment the turn that held the chat ends (keryx tells this view when its own
  // turn, a project's reply, starts and finishes), not on a fixed timer.
  useEffect(() => {
    const sessionId = live.current.sessionId;
    const conv = sessionId ? win.convs[sessionId] : undefined;
    const busyElsewhere = !!conv && (!!conv.remoteTurn || !!conv.childWake);
    if (remoteBusy.current && !busyElsewhere) {
      const waiters = [...idleWaiters.current];
      idleWaiters.current.clear();
      for (const wake of waiters) wake();
    }
    remoteBusy.current = busyElsewhere;
  }, [win.convs]);

  /** Resolves when the chat's other turn ends, or after `ms` at the latest. */
  const chatIdle = useCallback((ms: number) => new Promise<void>((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      idleWaiters.current.delete(done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    idleWaiters.current.add(done);
  }), []);

  /**
   * Start a turn; true only when the prompt went out (the composer clears its draft then). `incomingId`: the Telegram
   * message the text came from, told back to its topic when the send fails.
   */
  const sendPrompt = useCallback((text: string, incomingId?: string): boolean => {
    const l = live.current;
    const client = l.client;
    const sessionId = l.sessionId;
    if (startingChat.current || !client || !l.initialized || !sessionId || l.turn || !text.trim()) return false;
    if (chatBusy(winRef.current.convs[sessionId])) return false;
    const sendId = ++sendSequence.current;
    l.turn = true;
    dispatch({ t: "userSent", sessionId, sendId, text });
    dispatch({ t: "busy", sessionId, busy: true, at: Date.now() });
    const prompt = () => client.request<{ stopReason?: string }>("session/prompt", {
      sessionId,
      prompt: buildUserPrompt(text, []),
      // keryx tells a Telegram message from one typed here by it: work passed on from the first asks before every action.
      ...(incomingId === undefined ? {} : { _meta: { keryx: { incomingId } } }),
    });
    void (async () => {
      try {
        let r: { stopReason?: string } | undefined;
        const deadline = Date.now() + sendRetryDeadlineMs;
        for (;;) {
          try {
            r = await prompt();
            break;
          } catch (e) {
            // A turn keryx started by itself (a project's reply) took the chat first: the message waits for that turn to
            // end and goes again, still shown as sent, while this view holds the chat. Anything else, or the deadline
            // passing, fails it.
            const left = deadline - Date.now();
            if (!isBusyRefusal(e) || left <= 0 || l.client !== client) throw e;
            await chatIdle(Math.min(left, sendRetryPollMs));
            if (l.client !== client) throw e;
          }
        }
        if (l.client !== client) return;
        const notice = (level: "info" | "warn", t: string) => dispatch({ t: "notice", sessionId, level, text: t });
        const stop = stopReasonNotice(r?.stopReason);
        if (stop) notice(stop.level, stop.text);
      } catch (e) {
        const busyRefusal = isBusyRefusal(e);
        if (l.client !== client) {
          // The connection ended under a prompt in flight: it may have run, so nothing is sent again.
          if (!busyRefusal) return;
          // The chat changed hands while this message waited out a busy chat, so it surely did not run: it is not
          // dropped. A Telegram message is told back to its topic through the chat's live connection here; otherwise the
          // text goes back to this view's queue, paused, with its Telegram id, and comes back with the queue when the
          // view holds the chat again.
          const now = l.client;
          if (incomingId !== undefined && now && l.initialized) now.notify(INCOMING_UNDELIVERED_METHOD, { id: incomingId });
          else {
            dispatch({ t: "queueAdd", sessionId, text, ...(incomingId === undefined ? {} : { incomingId }) });
            dispatch({ t: "queuePause", sessionId, paused: true });
          }
          dispatch({ t: "userSendFailed", sessionId, sendId, busyRefusal });
          return;
        }
        // A message from Telegram: its topic is told it was not delivered, so it is not lost silently.
        if (incomingId !== undefined) client.notify(INCOMING_UNDELIVERED_METHOD, { id: incomingId });
        dispatch({ t: "userSendFailed", sessionId, sendId, busyRefusal });
        dispatch({ t: "notice", sessionId, level: busyRefusal ? "warn" : "error",
          text: busyRefusal ? "The assistant stayed busy and the message was not sent. Send it again." : errMessage(e) });
      } finally {
        if (l.client === client) {
          l.turn = false;
          dialogs.dropTurn(sessionId);
          dispatch({ t: "busy", sessionId, busy: false });
        }
      }
    })();
    return true;
  }, [dialogs, dispatch, sendRetryDeadlineMs, sendRetryPollMs, chatIdle]);

  /**
   * The composer's send: while a turn runs (this view's, or one another window started) the message joins the queue,
   * which shows it for editing or removal and sends it once the turn ends; otherwise it is sent now.
   */
  const submit = useCallback((text: string, incomingId?: string): boolean => {
    const l = live.current;
    const sessionId = l.sessionId;
    // New chat is switching sessions: the message is neither sent nor queued into the session it leaves.
    if (startingChat.current || !l.client || !l.initialized || !sessionId || !text.trim()) return false;
    // A text from Telegram stays as it was written: keryx knows it by its words, and there is no editor there.
    if (incomingId === undefined) text = discussionOf(text) ?? text;
    if (l.turn || chatBusy(winRef.current.convs[sessionId])) {
      dispatch({ t: "queueAdd", sessionId, text, ...(incomingId === undefined ? {} : { incomingId }) });
      return true;
    }
    return sendPrompt(text, incomingId);
  }, [dispatch, sendPrompt]);

  /** Stop the running turn; `pauseQueue` holds the queue too (Stop does, as in project sessions; Send now does not). */
  const interrupt = useCallback((pauseQueue: boolean) => {
    const l = live.current;
    const sessionId = l.sessionId;
    if (!l.client || !sessionId) return;
    if (pauseQueue && winRef.current.convs[sessionId]?.queue.length) dispatch({ t: "queuePause", sessionId, paused: true });
    l.client.notify("session/cancel", { sessionId });
    dialogs.dropTurn(sessionId);
  }, [dialogs, dispatch]);
  const cancel = useCallback(() => interrupt(true), [interrupt]);

  // The queue's arbiter, as a project window's (`useAcpSession`'s `arbitrate`) for its one session: once the turn
  // ends and the chat is idle and held here, the front message goes out, once. A view that lost the chat is not
  // ready, and its released session refuses `pendingQueueSend` anyway.
  useEffect(() => {
    if (status.kind !== "ready") return;
    const l = live.current;
    const sessionId = l.sessionId;
    const conv = sessionId ? win.convs[sessionId] : undefined;
    if (!sessionId || !conv) return;
    const next = pendingQueueSend(conv, l.turn);
    if (next && sendPrompt(next.text, next.incomingId)) dispatch({ t: "queueShift", sessionId });
  }, [win.convs, status, sendPrompt, dispatch]);

  const queueActions = useMemo(() => {
    const shown = () => live.current.sessionId;
    return {
      editQueued: (id: number, edit: QueueEdit) => {
        const sessionId = shown();
        if (sessionId) dispatch({ t: "queueEdit", sessionId, id, edit });
      },
      removeQueued: (index: number) => {
        const sessionId = shown();
        if (sessionId) dispatch({ t: "queueRemove", sessionId, index });
      },
      /** The queued message goes next; a running turn is stopped first, and the queue then sends it. */
      forceQueued: (index: number) => {
        const sessionId = shown();
        const conv = sessionId ? winRef.current.convs[sessionId] : undefined;
        if (!sessionId || !conv?.queue[index]) return;
        dispatch({ t: "queueFront", sessionId, index });
        if (conv.busy) interrupt(false);
      },
      resumeQueue: () => {
        const sessionId = shown();
        if (sessionId) dispatch({ t: "queuePause", sessionId, paused: false });
      },
    };
  }, [dispatch, interrupt]);

  const setMode = useCallback(async (modeId: string) => {
    const l = live.current;
    const client = l.client;
    const sessionId = l.sessionId;
    if (!client || !sessionId) return;
    try {
      await client.request("session/set_mode", { sessionId, modeId });
      rememberAssistantMode(modeId);
      if (l.client === client) dispatch({ t: "updates", updates: [{ sessionId, at: Date.now(), update: { sessionUpdate: "current_mode_update", currentModeId: modeId } }] });
    } catch (e) {
      if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change mode: ${errMessage(e)}` });
    }
  }, [dispatch]);

  const setModel = useCallback(async (configId: string, value: string) => {
    const l = live.current;
    const client = l.client;
    const sessionId = l.sessionId;
    if (!client || !sessionId) return;
    try {
      const r = await client.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId, configId, value });
      if (r?.configOptions && l.client === client) dispatch({ t: "config", sessionId, configOptions: r.configOptions });
    } catch (e) {
      if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change ${configId === "model" ? "model" : "reasoning effort"}: ${errMessage(e)}` });
    }
  }, [dispatch]);

  /** The spoken recap of a reply, written by the chat's own model; rejects when no keryx can be asked. */
  const recapReply = useCallback((sessionId: string, text: string): Promise<string> => {
    const client = live.current.client;
    if (!client) return Promise.reject(new Error("the assistant chat is not running"));
    return client.request<{ recap: string }>(VOICE_RECAP, { sessionId, text }, 60_000).then((r) => r.recap);
  }, []);
  /**
   * keryx's address book for the `@` popup: null when it is off, not reachable now (the chat is not ready here) or too
   * old to know the method. Never throws.
   */
  const loadAddressBook = useCallback(async (): Promise<AddressBookView | null> => {
    const l = live.current;
    const client = l.client;
    if (!client || !l.initialized) return null;
    try {
      const book = parseAddressBook(await client.request<unknown>(ADDRESS_BOOK_METHOD, {}));
      return book?.enabled ? book : null;
    } catch {
      return null;
    }
  }, []);
  incoming.current = { submit, ready: status.kind === "ready" };

  const state = useMemo(() => shownView(win), [win]);
  const shownDialogs = useMemo(
    () => dialogs.forSession(state.sessionId),
    // dialogVersion changes whenever the queue does
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dialogs, dialogVersion, state.sessionId],
  );

  return {
    status,
    state,
    disabledReason: newChatBusy && status.kind === "ready" ? NEW_CHAT_STARTING : composerBlock(status, state.sessionId),
    permissions: shownDialogs.permissions,
    asks: shownDialogs.asks,
    restarting: restartBusy,
    recapReply,
    loadAddressBook,
    submit,
    cancel,
    ...queueActions,
    setMode,
    setModel,
    restart,
    attach,
    newChat,
    /** New chat can start now: the chat is held here and no turn runs. */
    canStartNewChat: status.kind === "ready" && !state.busy && !newChatBusy && !chatBusy(state.sessionId ? win.convs[state.sessionId] : undefined),
    dismissBanner: (id: number) => dispatch({ t: "dismissBanner", id }),
    answerPermission: (p: PendingPermission, outcome: PermissionOutcome) => dialogs.answerPermission(p, outcome),
    answerAsk: (a: PendingAsk, result: AskUserResult) => dialogs.answerAsk(a, result),
  };
}

export type AssistantChat = ReturnType<typeof useAssistantChat>;
