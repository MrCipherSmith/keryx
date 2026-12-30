import { bindPanelSessionScope, panelSessionScope } from "../panels/panelSessionScope";
import { parseDeskReviewOptions, type DeskReviewOptions } from "../../../../src/review/desk-run-options";
import type { ManagedReviewTarget } from "../../../../src/review/review-state-id";
import { MAX_SIDE_QUESTION_LENGTH, SIDE_QUESTION_METHOD } from "../../../../src/acp/side-question-contract";
import type { SideEntry } from "./SideQuestionsPanel";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PREPARE_REVIEW_METHOD, type ReviewDraftHints } from "../../../../src/acp/review-draft";
import type { ScheduleDraftInput } from "../platform/schedules";
import { AcpClient, AcpRequestTimeout, RpcError } from "../acp/client";
import { isUnknownSession } from "./nextToCheck";
import { CLIENT_INFO, isBusyRefusal, isProfileUsageExit, stopReasonNotice } from "./clientRules";
import { refusalReason, writeSessionFlags, type SessionFlagsChange } from "./sessionFlagsWrite";
import { COMMAND_METHOD, hasCommandExtension } from "../acp/commands";
import { dropSettledCard, settledRequestsAfterAttach } from "../acp/requestRegistry";
import {
  extensionsOf,
  PROVIDERS_LOGIN_CHALLENGE,
  SUBAGENT_NOTIFICATION,
  supportsTasks,
  TASKS_EVENT,
  TASKS_LIST,
  toTasks,
  type LoginChallenge,
} from "../acp/providers";
import { acpStart, acpTransport, acpStop, listenBridge, sessionForgotten, versionCheck } from "../platform/commands";
import { isTauri } from "../platform/backend";
import { buildUserPrompt, type UserPromptContext } from "./userPrompt";
import { closePanelSession, discardPanelMcpScope, onPtyExit, panelMcpServers, ptyOpenRun, ptyTail } from "../platform/panels";
import { clearPicks } from "../panels/elementPicks";
import { notifyWorktreeChanged } from "../panels/useWorktreeRefresh";
import { closeTerminalTab, onTabClosed, setRunTracker, showTerminalTab } from "../panels/panelBus";
import { notifyDelegateChange, setDelegateApi } from "./delegateBus";
import { createDelegateTerminals, type DelegateLaunch } from "./delegateTerminals";
import { createTerminalRuns, newRunId, type DeliveryOutcome, type TerminalResultEntry } from "./terminalRuns";
import { setTerminalRunApi } from "./terminalRunBus";
import { messageCount, sessionFlags } from "../acp/types";
import {
  CANCEL_REQUEST,
  canOrganizeSessions,
  CHILD_RESUME_COMMAND,
  CHILD_WAKE,
  hasLiveSessions,
  DELEGATE_EXITED,
  DELEGATE_RESULT,
  DELEGATE_TERMINAL,
  type DelegateResultParams,
  SESSION_FLAGS,
  SESSION_RELEASED,
  SESSION_SHOWN,
  sessionInfoEffort,
  SESSION_TRASH,
  type CommandEffect,
  type CommandResult,
  type AskUserResult,
  type ConfigOption,
  type InitializeResult,
  type LoadSessionResult,
  type NewSessionResult,
  type PermissionOutcome,
  type SessionFlags,
  type SessionInfo,
  type SessionSubject,
  type SessionUpdate,
} from "../acp/types";
import { initialState, isUntouched, pendingQueueSend, reducer, type AssistantReservation, sessionMarks, shownView, type Action, type QueueEdit, type RoutedUpdate, type WindowState } from "./reducer";
import { finishPendingTurn, hasPendingTurn, rememberPendingTurn } from "./pendingTurn";
import { desktopReviewCommands, runCommandLine, type RunOptions, type UiActions } from "./commandRunner";
import { DialogQueue, type PendingAsk, type PendingPermission } from "./dialogQueue";
import { readSubagentHistory, subagentHistoryWriter } from "./subagentHistory";
import { SessionRegistry } from "./sessionRegistry";
import { answerAgentRequest } from "./agentRequests";
import { retentionDays } from "../lib/retention";
import { idleSessions, pickStartSession } from "./startup";
import { readTelegramAttachment, TELEGRAM_SESSION } from "./telegramSession";
import { HubShareCommands, hubShareAnswer, hubShareArgs, hubShareTimeouts, readHubShareState, supportsHubShare } from "./hubShare";
import { HubSessions } from "./hubSessions";
import { readRemoteTurn, sameRemoteTurn } from "./remoteTurn";
import { PendingSubjects } from "./subjectBinding";
import { isUiCheck, UI_CHECK, wantsUiCheck } from "./uiCheck";
import { browserProject } from "../platform/browserTests";
import { readChildWake, readResumeCommand, resumeRefusal } from "./children";

export type { PendingAsk, PendingPermission } from "./dialogQueue";

export interface ReviewDraftRequest extends ReviewDraftHints {
  prompt?: string;
  sessionId: string;
  nonce: string;
}

export type Fatal =
  | { kind: "incompatible"; found: string; required: string }
  /** This keryx cannot serve the app at all: no shell profile, or one without live sessions. */
  | { kind: "noShell"; found: string; reason: "no-profile" | "no-live-sessions" }
  | { kind: "leased"; sessionId: string };

/** keryx answers a leased session with error.data.reason "session-leased"; the anchored text is only a fallback. */
function isLeaseError(e: unknown): boolean {
  if (refusalReason(e) === "session-leased") return true;
  return /(^|[^\w-])session-leased([^\w-]|$)/.test(errMessage(e));
}

export { modelOption, thoughtLevelOption } from "../acp/types";

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * JSON-RPC errors keryx answers a prompt with before it stores anything or starts a turn: invalid request
 * (busy, opening, stopping), method not found, invalid params, unknown session.
 */
const PRE_TURN_REFUSALS: ReadonlySet<number> = new Set([-32600, -32601, -32602, -32002]);
/** keryx's "unknown ACP session" (resourceNotFound). */
const UNKNOWN_SESSION = -32002;

/**
 * A results prompt failed for a reason that passes (flow 523, plan "State × event matrix": the results
 * are kept and sent again once the window holds the session again): the session was released (the window
 * saw `_keryx/session_released` before the "unknown session" answer), keryx is shutting down, or the
 * failure is not keryx's answer at all (the connection closed or broke under the prompt, which may never
 * have reached keryx; keryx skips a run id it already stored, so sending it again is safe).
 */
function waitsForHold(e: unknown, stillHeld: boolean): boolean {
  if (!(e instanceof RpcError)) return true;
  if (e.code === UNKNOWN_SESSION) return !stillHeld;
  return (e.data as { condition?: unknown } | undefined)?.condition === "shutting-down";
}

/** The prompt that resumes keryx's saved issue questions. */
const RESUME_ISSUE_QUESTIONS = "Resume the pending issue questions.";

/** The display line of a results prompt; keryx ignores it and stores its own continuation line. */
function terminalResultsLine(results: readonly TerminalResultEntry[]): string {
  return results.length === 1 ? "The result of a command run from the Run button." : `The results of ${results.length} commands run from the Run button.`;
}


interface Turn {
  client: AcpClient;
  done: Promise<void>;
}

interface Live {
  client: AcpClient | null;
  /** Sessions that may get the UI check (`uiCheck.ts`) once nothing is queued, and how many turns it looks back on. */
  uiChecks: Map<string, number>;
  gen: number;
  initialized: boolean;
  /** This keryx passed the profile, live-sessions and version checks (or the user chose to continue anyway). */
  usable: boolean;
  /** keryx advertised `_keryx/command`; without it commands go as prompt text. */
  commandMethod: boolean;
  /** `initialize._meta.keryx.extensions`: the extension methods this keryx serves. */
  extensions: readonly string[];
  /** `initialize._meta.keryx.terminalResults`: this keryx takes Run results in `session/prompt` (flow 523). */
  terminalResults: boolean;
  reviewDeadline: boolean;
  unlisten: (() => void) | null;
  /** Which sessions keryx holds for this window, their turns, and which one is shown. */
  reg: SessionRegistry<Turn>;
}

/**
 * One window over one `keryx acp --profile shell` connection. Every session the window opens stays
 * alive in keryx: its turn, tasks and dialogs keep going while another one is on screen. Switching to
 * a held session is local; only a session the window does not hold (history, or released by keryx's
 * idle cap) is loaded.
 */
/** The permission modes a review session may be raised to. */
export type ReviewSessionMode = "trust" | "auto";
const MODE_RANK: Readonly<Record<string, number>> = { ask: 0, trust: 1, auto: 2 };
/** An unknown mode ranks lowest, so a review session is raised out of it. */
const modeRank = (modeId: string): number => MODE_RANK[modeId] ?? -1;

/** The session mode a Desktop review runs in: Auto review mode → `auto`, Manual → at least `trust`. */
export function reviewSessionMode(reviewMode: "auto" | "manual" | undefined): ReviewSessionMode {
  return reviewMode === "manual" ? "trust" : "auto";
}

/** What `sendPrompt` sends beside the text as `_meta.keryx`. `source: "assistant"`: the assistant chat sent it (flow 542), for work that began in `workOrigin`. */
type PromptMeta = { issueLaunchId: string } | { resumeIssueQuestions: true } | { resumeIssuePreparation: true } | { reviewDeadline: number }
  | { managedReview: ManagedReviewTarget; reviewDeadline?: number; reviewOptions?: DeskReviewOptions } | { source: "assistant"; workOrigin?: string };

/** The title keryx gives a session until its first message. */
const UNTITLED = "New session";

/**
 * `sessionId`'s turn slot is free: held here, no turn running (this client's, a Telegram line's or a wake turn), no
 * keryx command in flight (/compact and /rewind hold the slot) and no load holding it for its caller's own turn. The one
 * copy of the rule (review r2 F-002): the Run results prompt, the arbiter, `canStartTurn` and the assistant's send use it.
 */
export function turnSlotFree(reg: SessionRegistry<unknown>, sessionId: string): boolean {
  return reg.held.has(sessionId) && !reg.hasTurn(sessionId) && !reg.commands.has(sessionId) && !reg.heldForCaller.has(sessionId);
}

/** The two ways the assistant's deliveries submit a text, each marking it as from the assistant. */
interface AssistantSubmit {
  sendAssistantPrompt(text: string, sessionId: string, workOrigin?: string): boolean;
  queueAssistantPrompt(text: string, sessionId: string, workOrigin?: string): boolean;
}

/**
 * A session as the assistant's deliveries (`useAssistantDeliveries`) use it: what they send or queue is marked as from
 * the assistant in the transcript and in keryx's history, and never names the session (owner decision 2026-12-16,
 * review r1 F-024).
 */
export function assistantDeliveryHost<T extends AssistantSubmit>(session: T): Omit<T, "sendPrompt" | "queuePrompt"> & {
  sendPrompt(text: string, target?: string, workOrigin?: string): boolean;
  queuePrompt(text: string, sessionId: string, workOrigin?: string): boolean;
} {
  return {
    ...session,
    // A delivery always names its session (`deliverToSession`); an unnamed one sends nothing.
    sendPrompt: (text: string, target?: string, workOrigin?: string) => target !== undefined && session.sendAssistantPrompt(text, target, workOrigin),
    queuePrompt: (text: string, sessionId: string, workOrigin?: string) => session.queueAssistantPrompt(text, sessionId, workOrigin),
  };
}

export function useAcpSession(cwd: string, sshHost?: string, referenceFolders?: readonly string[], identity = cwd) {
  const remote = sshHost !== undefined;
  const [win, rawDispatch] = useReducer(reducer, initialState);
  const archiveWriter = useMemo(() => subagentHistoryWriter(identity), [identity]);
  useEffect(() => {
    for (const [sid, conv] of Object.entries(win.convs)) archiveWriter.track(sid, conv.subagents);
  }, [archiveWriter, win.convs]);
  useEffect(() => {
    window.addEventListener("pagehide", archiveWriter.flush);
    return () => { window.removeEventListener("pagehide", archiveWriter.flush); archiveWriter.flush(); };
  }, [archiveWriter]);
  const winRef = useRef(win);
  winRef.current = win;
  const sendSequence = useRef(0);
  const [dialogVersion, setDialogVersion] = useState(0);
  const dialogsRef = useRef<DialogQueue | null>(null);
  if (!dialogsRef.current) dialogsRef.current = new DialogQueue(() => setDialogVersion((v) => v + 1));
  const dialogs = dialogsRef.current;
  const [reviewDrafts, setReviewDrafts] = useState<ReviewDraftRequest[]>([]);
  const prepareReview = useCallback((sessionId: string, hints: ReviewDraftHints, prompt?: string) => {
    const request = { ...hints, sessionId, nonce: crypto.randomUUID(), prompt };
    setReviewDrafts(previous => previous.some(draft =>
      draft.sessionId === sessionId && draft.target === hints.target && draft.flowId === hints.flowId)
      ? previous : [...previous, request]);
  }, []);
  const dismissReviewDraftRequest = useCallback((nonce: string) => {
    setReviewDrafts(previous => previous.filter(draft => draft.nonce !== nonce));
  }, []);
  /** Scheduled tasks agreed in a session, each opened in the task editor once its session is on screen. The latest one wins. */
  const [scheduleDrafts, setScheduleDrafts] = useState<Readonly<Record<string, ScheduleDraftInput>>>({});
  const prepareSchedule = useCallback((sessionId: string, draft: ScheduleDraftInput) => setScheduleDrafts(previous => ({ ...previous, [sessionId]: draft })), []);
  const takeScheduleDraft = useCallback((sessionId: string) => setScheduleDrafts(({ [sessionId]: _taken, ...rest }) => rest), []);
  const [fatal, setFatal] = useState<Fatal | null>(null);
  /** The incompatible-keryx dialog was put away; `fatal` itself stays, so the window keeps saying so. */
  const [fatalHidden, setFatalHidden] = useState(false);
  const [canPrepareIssue, setCanPrepareIssue] = useState(false);
  const [sideEntries, setSideEntries] = useState<SideEntry[]>([]);
  const sideSequence = useRef(0);
  const [extensions, setExtensions] = useState<readonly string[]>([]);
  /** The keryx this window runs (`acp_start`), for project commands run in a terminal tab. */
  const [keryxPath, setKeryxPath] = useState<string | null>(null);
  const challengeListeners = useRef(new Set<(c: LoginChallenge) => void>());
  const live = useRef<Live>({ client: null, uiChecks: new Map(), gen: 0, initialized: false, usable: false, commandMethod: false, extensions: [], terminalResults: false, reviewDeadline: false, unlisten: null, reg: new SessionRegistry<Turn>() });

  // session/update notifications are queued and applied once per animation frame (a timer covers a
  // hidden window, where frames do not fire), so a long replay or a fast stream is not one render per update.
  const queue = useRef<RoutedUpdate[]>([]);
  const flushTimers = useRef({ raf: 0, timeout: 0 });
  const cancelFlush = useCallback(() => {
    const t = flushTimers.current;
    if (t.raf) cancelAnimationFrame(t.raf);
    if (t.timeout) window.clearTimeout(t.timeout);
    t.raf = 0;
    t.timeout = 0;
  }, []);
  const flushUpdates = useCallback(() => {
    cancelFlush();
    const batch = queue.current;
    if (batch.length === 0) return;
    queue.current = [];
    rawDispatch({ t: "updates", updates: batch });
  }, [cancelFlush]);
  const enqueueUpdate = useCallback(
    (u: RoutedUpdate) => {
      queue.current.push(u);
      const t = flushTimers.current;
      if (t.raf || t.timeout) return;
      t.raf = requestAnimationFrame(flushUpdates);
      t.timeout = window.setTimeout(flushUpdates, 250);
    },
    [flushUpdates],
  );
  /** Every other action applies the queued updates first, so ordering is the arrival order. */
  const dispatch = useCallback(
    (a: Action) => {
      flushUpdates();
      rawDispatch(a.t === "subagent" ? { ...a, at: Date.now() } : a);
    },
    [flushUpdates],
  );

  /** `/delegate` runs in the built-in terminal (D-14): tabs, and their subagent entries in the session's Activity list. */
  const delegates = useMemo(
    () =>
      createDelegateTerminals({
        openRun: (launch, sessionId) => ptyOpenRun(launch.cwd, launch.argv, launch.title, 80, 24, panelSessionScope(sessionId)),
        showTab: showTerminalTab,
        closeTab: closeTerminalTab,
        onChange: notifyDelegateChange,
        dispatch,
        notifyExit: (sessionId, runId) => live.current.client?.notify(DELEGATE_EXITED, { sessionId, runId }),
      }),
    [dispatch],
  );
  useEffect(() => {
    if (remote) return;
    setDelegateApi(delegates);
    return () => setDelegateApi(null);
  }, [delegates, remote]);
  useEffect(() => {
    if (remote) return;
    let live = true;
    let off: (() => void) | null = null;
    void onPtyExit((e) => delegates.exited(e.id, e.code)).then((u) => (live ? (off = u) : u()));
    const offClosed = onTabClosed((id) => delegates.closed(id));
    return () => {
      live = false;
      off?.();
      offClosed();
    };
  }, [delegates, remote]);
  const openTerminal = useCallback(
    (sessionId: string, launch: DelegateLaunch) => {
      if (remote) return;
      delegates.start(sessionId, launch).catch((e: unknown) =>
        dispatch({ t: "notice", sessionId, level: "error", text: `Could not open the terminal: ${errMessage(e)}` }),
      );
    },
    [delegates, dispatch, remote],
  );

  /** Flow links waiting for keryx to store a new session (it lists one only after its first save). */
  const pendingFlow = useRef(new Map<string, string>());

  /** Every `_keryx/session_flags` write except the subject binding: see writeSessionFlags. Throws on failure. */
  const writeFlags = useCallback(
    (sessionId: string, change: SessionFlagsChange) =>
      writeSessionFlags(live, cwd, sessionId, change, (id, flags) => dispatch({ t: "flags", sessionId: id, flags })),
    [cwd, dispatch],
  );

  /** Link `sessionId` to its pending flow; quiet, kept for the next try when keryx does not have the session yet. */
  const applyPendingFlow = useCallback(
    async (sessionId: string) => {
      const flow = pendingFlow.current.get(sessionId);
      if (!live.current.client || flow === undefined) return;
      try {
        await writeFlags(sessionId, { flow });
        pendingFlow.current.delete(sessionId);
      } catch {
        /* not stored yet: retried after its turn */
      }
    },
    [writeFlags],
  );

  /** The stored sessions of this project, newest first; null when the list could not be read. */
  const refreshSessions = useCallback(async (): Promise<SessionInfo[] | null> => {
    const l = live.current;
    const client = l.client;
    if (!client || !l.initialized) return null;
    try {
      const all: SessionInfo[] = [];
      let cursor: string | null | undefined;
      for (let page = 0; page < 5; page++) {
        const r: { sessions?: SessionInfo[]; nextCursor?: string | null } = await client.request(
          "session/list",
          cursor ? { cwd, cursor } : { cwd },
        );
        for (const session of r.sessions ?? []) {
          all.push(session.title == null || typeof session.title === "string" ? session : { ...session, title: null });
        }
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      all.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      if (l.client === client) dispatch({ t: "sessions", sessions: all });
      return all;
    } catch {
      /* listing is optional; an agent without session/list just shows none */
      return null;
    }
  }, [cwd, dispatch]);

  /** PR and issue bindings waiting for keryx to store a new session, applied like the pending flow link. */
  const [pendingSubjects, setPendingSubjects] = useState<ReadonlyMap<string, SessionSubject>>(() => new Map());
  const subjects = useMemo(() => new PendingSubjects({
    write: (sessionId, subject) => {
      const client = live.current.client;
      return client ? client.request<SessionFlags>(SESSION_FLAGS, { sessionId, cwd, subject }) : Promise.reject(new Error("keryx is not running"));
    },
    onFlags: (sessionId, flags) => {
      dispatch({ t: "flags", sessionId, flags });
      // The pending binding is dropped only once the stored list (which then holds it) is read.
      return refreshSessions();
    },
    onNotice: (sessionId, text) => dispatch({ t: "notice", sessionId, level: "warn", text }),
    onChange: setPendingSubjects,
  }), [cwd, dispatch, refreshSessions]);

  /**
   * Archive the sessions nobody touched for the retention window (Settings → Sessions). The shown
   * session and any with a running turn are kept; pinned ones are never archived. Best effort.
   */
  const archiveIdle = useCallback(
    async (sessions: readonly SessionInfo[]) => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable || !l.extensions.includes(SESSION_FLAGS)) return;
      const keep = new Set<string>([...(l.reg.shown ? [l.reg.shown] : []), ...l.reg.turns.keys(), ...l.reg.remoteTurns.keys(), ...l.reg.wakeTurns]);
      const ids = idleSessions(sessions, Date.now(), retentionDays(), keep);
      for (const sessionId of ids) {
        try {
          await writeFlags(sessionId, { archived: true });
        } catch {
          /* in use elsewhere or gone: tried again next time */
        }
        if (l.client !== client) return;
      }
    },
    [writeFlags],
  );

  /** Re-list a session's background tasks (keryx sends no output chunks, only start/phase/exit events). */
  const refreshTasks = useCallback(
    async (sessionId: string) => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.initialized || !supportsTasks(l.extensions) || !l.reg.held.has(sessionId)) return;
      try {
        const r = await client.request<unknown>(TASKS_LIST, { sessionId });
        if (l.client === client) dispatch({ t: "tasks", sessionId, tasks: toTasks(r) });
      } catch {
        /* the list is best effort; the panel keeps what it had */
      }
    },
    [dispatch],
  );

  /**
   * The `hub on` / `hub off` command of each session that has one: in flight, or held after a lost answer. One record
   * per command carries all of it, so a release (`drop(sessionId)`), a new connection and the window's close
   * (`drop()`) end the command, its hold and the hold's timer in one place.
   */
  const [hubShareCommands] = useState(() => new HubShareCommands());
  useEffect(() => () => hubShareCommands.drop(), [hubShareCommands]);

  const acceptUpdate = useCallback(
    (u: RoutedUpdate) => {
      const reg = live.current.reg;
      // A turn keryx started for a message from Telegram or the Team Hub: the same slot, whoever sent it.
      const remoteTurn = reg.held.has(u.sessionId) ? readRemoteTurn(u.update) : null;
      if (remoteTurn) {
        const current = reg.remoteTurns.get(u.sessionId);
        if (remoteTurn.phase === "started" && !current) reg.remoteTurns.set(u.sessionId, remoteTurn.turn);
        if (remoteTurn.phase === "finished" && current && sameRemoteTurn(current, remoteTurn.turn)) {
          reg.remoteTurns.delete(u.sessionId);
          notifyWorktreeChanged(cwd);
          dialogs.dropTurn(u.sessionId);
        }
      }
      const hubShare = readHubShareState(u.update);
      if (hubShare) {
        const last = reg.hubShares.get(u.sessionId);
        reg.hubShares.set(u.sessionId, hubShare);
        // Only a state that is the command's outcome ends a held command; keryx has spoken, so its note goes.
        if (hubShareCommands.report(u.sessionId, hubShare, last)) dispatch({ t: "hubShareCommand", sessionId: u.sessionId, pending: false, note: null });
      }
      // The request registry settled one of this session's requests (answered anywhere, withdrawn, expired): its card goes.
      dropSettledCard(dialogs, u.sessionId, u.update);
      if (u.update.sessionUpdate === "_keryx/telegram/delivery" && u.update.status === "unconfirmed") {
        dispatch({ t: "notice", sessionId: u.sessionId, level: "warn", text: "Telegram reply delivery could not be confirmed. The reply is available in Desktop." });
      }
      enqueueUpdate(u);
      if (u.update.sessionUpdate === "session_info_update" &&
        (u.update.title !== undefined || u.update.updatedAt !== undefined || !sessionInfoEffort(u.update))) void refreshSessions();
    },
    [cwd, dialogs, dispatch, enqueueUpdate, refreshSessions],
  );

  /** Every session/update goes to the session it names, shown or not. */
  const handleUpdate = useCallback(
    (params: unknown) => {
      const p = params as { sessionId?: unknown; update?: SessionUpdate } | null;
      if (!p?.update || typeof p.sessionId !== "string") return;
      const u: RoutedUpdate = { sessionId: p.sessionId, update: p.update, at: Date.now() };
      if (live.current.reg.route(u) === "apply") acceptUpdate(u);
    },
    [acceptUpdate],
  );

  /** keryx's idle cap released a session: it stays visible read-only; a return to it loads it. */
  const handleReleased = useCallback(
    (params: unknown) => {
      const sid = (params as { sessionId?: unknown } | null)?.sessionId;
      if (typeof sid !== "string" || !live.current.reg.release(sid)) return;
      hubShareCommands.drop(sid);
      dialogs.dropSession(sid);
      setReviewDrafts(previous => previous.filter(draft => draft.sessionId !== sid));
      dispatch({ t: "released", sessionId: sid });
    },
    [dialogs, dispatch],
  );

  /**
   * One prompt turn of `sessionId`, whatever started it: the busy mark, the turn slot, keryx's stop-reason
   * notices and the end-of-turn bookkeeping. `onFailed` hears a failure on this connection (a busy refusal
   * included); `onLost`, a failure once the window has moved to another connection (a restart replaced the
   * client before the old one's rejection ran). Resolves when the turn is over; never rejects.
   */
  const runTurn = useCallback(
    (client: AcpClient, sessionId: string, params: Record<string, unknown>, onFailed: (e: unknown) => void, onLost?: (e: unknown) => void): Promise<void> => {
      const l = live.current;
      const attempt = crypto.randomUUID();
      rememberPendingTurn(identity, sessionId, attempt);
      dispatch({ t: "busy", sessionId, busy: true, at: Date.now() });
      const turn = { client } as Turn;
      l.reg.turns.set(sessionId, turn);
      // The slot is taken: a hold a load's caller placed for its own turn ends here (that turn, or one that came
      // first, which the caller's send then meets as busy). What waited goes when this turn ends.
      l.reg.heldForCaller.delete(sessionId);
      // Not yet asked for, as this turn was queued behind the ones it is about.
      const unchecked = l.uiChecks.get(sessionId) ?? 0;
      l.uiChecks.delete(sessionId);
      // A turn of the user's own words; the check itself asks for no other check.
      const checkable = params["_meta"] === undefined && !isUiCheck(params["prompt"]);
      turn.done = (async () => {
        let busyRefusal = false;
        try {
          const r = await client.request<{ stopReason?: string; _meta?: { keryx?: { reviewDeadlineReached?: boolean; pendingIssuePreparation?: boolean } } }>("session/prompt", { sessionId, ...params });
          finishPendingTurn(identity, sessionId, attempt);
          if (l.client !== client) return;
          // Known before the slot is free: the check goes before anything that is not waiting for the session yet.
          if (r?.stopReason === "end_turn" && checkable && isTauri() && (await browserProject().catch(() => null))?.selfCheck && l.client === client) l.uiChecks.set(sessionId, unchecked + 1);
          const pending = r?._meta?.keryx?.pendingIssuePreparation;
          if (typeof pending === "boolean") dispatch({ t: "issuePreparationPending", sessionId, pending });
          const notice = (level: "info" | "warn", t: string) => dispatch({ t: "notice", sessionId, level, text: t });
          if (r?._meta?.keryx?.reviewDeadlineReached) notice("warn", "Review stopped at its time limit.");
          else {
            const stop = stopReasonNotice(r?.stopReason);
            if (stop) notice(stop.level, stop.text);
          }
        } catch (e) {
          if (l.client === client) {
            finishPendingTurn(identity, sessionId, attempt);
            busyRefusal = isBusyRefusal(e);
            onFailed(e);
          } else onLost?.(e);
        } finally {
          if (l.reg.turns.get(sessionId) === turn) l.reg.turns.delete(sessionId);
          if (l.client === client) {
            // keryx sends no request for a turn after its prompt reply: anything still queued is stale.
            if (!busyRefusal) dialogs.dropTurn(sessionId);
            dispatch({ t: "busy", sessionId, busy: false });
            notifyWorktreeChanged(cwd);
            // One flags write at a time: the flow link first, then the subject binding.
            void applyPendingFlow(sessionId).then(() => subjects.apply(sessionId)).finally(() => void refreshSessions());
          }
        }
      })();
      return turn.done;
    },
    [cwd, identity, dialogs, dispatch, refreshSessions, applyPendingFlow, subjects],
  );

  /** Starts a turn in the shown session; returns true only when the prompt was accepted (the caller may then clear its draft). */
  const sendPrompt = useCallback(
    (text: string, target?: string, context?: UserPromptContext, literal = false, replaces?: number, issue?: PromptMeta): boolean => {
      const extra = context?.blocks ?? [];
      const l = live.current;
      const client = l.client;
      const sessionId = target ?? l.reg.shown;
      if (!client || !l.initialized || !sessionId || !l.reg.held.has(sessionId) || l.reg.hasTurn(sessionId) ||
        (!text.trim() && extra.length === 0)) return false;
      const restoringQuestions = !!issue && "resumeIssueQuestions" in issue;
      const resumingPreparation = !!issue && "resumeIssuePreparation" in issue;
      const sendId = ++sendSequence.current;
      const source = issue && "source" in issue ? { source: issue.source } : {};
      if (!restoringQuestions) dispatch({ t: "userSent", sessionId, sendId, text, context, ...(replaces !== undefined ? { replaces } : {}), ...source });
      if (resumingPreparation) dispatch({ t: "issuePreparationPending", sessionId, pending: false });
      // What the assistant chat sends is always chat: a `/mode auto` from it is no command.
      const prompt = buildUserPrompt(text, extra, literal || (!!issue && "source" in issue && issue.source === "assistant"));
      void runTurn(client, sessionId, { prompt, ...(issue ? { _meta: { keryx: issue } } : {}) }, (e) => {
        const busyRefusal = isBusyRefusal(e);
        if (!restoringQuestions) dispatch({ t: "userSendFailed", sessionId, sendId, busyRefusal });
        if (resumingPreparation) dispatch({ t: "issuePreparationPending", sessionId, pending: true });
        dispatch({ t: "notice", sessionId, level: busyRefusal ? "warn" : "error",
          text: busyRefusal ? "This session is already running a turn. Edit your message to retry once it finishes." : errMessage(e) });
      });
      return true;
    },
    [dispatch, runTurn],
  );

  /**
   * Run results (flow 523) to `sessionId` as one prompt, when it can take one now (null otherwise). No
   * user bubble: keryx stores its own continuation line for the turn and the run cards show what was sent.
   * A command in flight counts as busy: keryx holds the session's turn slot for /compact and /rewind, and
   * the command's end asks again (`trackCommand`). So does a session whose load's caller holds its slot for its
   * own turn (`holdForCaller`): the results go after that turn, or when the hold ends without one (`releaseHold`).
   * A prompt with no answer from keryx (its connection closed or was replaced) waits to be sent again; keryx
   * answers success for runs it already stored.
   */
  const sendTerminalResults = useCallback(
    (sessionId: string, results: readonly TerminalResultEntry[]): Promise<DeliveryOutcome> | null => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.initialized || !turnSlotFree(l.reg, sessionId)) return null;
      let outcome: DeliveryOutcome = { kind: "done" };
      const params = { prompt: [{ type: "text", text: terminalResultsLine(results) }], _meta: { keryx: { terminalResults: results } } };
      return runTurn(client, sessionId, params, (e) => {
        if (isBusyRefusal(e)) outcome = { kind: "busy" };
        else if (waitsForHold(e, l.reg.held.has(sessionId))) outcome = { kind: "wait" };
        else if (e instanceof RpcError && PRE_TURN_REFUSALS.has(e.code)) outcome = { kind: "refused", error: errMessage(e) };
        // The results were stored and the follow-up turn failed: said like any failed turn.
        else dispatch({ t: "notice", sessionId, level: "error", text: errMessage(e) });
      }, () => {
        outcome = { kind: "wait" };
      }).then(() => outcome);
    },
    [dispatch, runTurn],
  );
  const sendResults = useRef(sendTerminalResults);
  sendResults.current = sendTerminalResults;

  /** Run clicks from this window's transcripts (flow 523): tracked runs whose results go back to their sessions. */
  const terminalRuns = useMemo(
    () =>
      createTerminalRuns({
        acceptsResults: () => (live.current.initialized ? live.current.terminalResults : null),
        send: (sessionId, results) => sendResults.current(sessionId, results),
        tail: (id, lines) => ptyTail(id, lines),
        showTab: showTerminalTab,
        dispatch,
        now: () => Date.now(),
        newRunId,
        later: (fn, ms) => void window.setTimeout(fn, ms),
      }),
    [dispatch],
  );
  useEffect(() => {
    setRunTracker(terminalRuns);
    setTerminalRunApi({ showTab: (runId) => terminalRuns.showTab(runId), sendNow: (runId) => void terminalRuns.sendNow(runId) });
    return () => {
      setRunTracker(null);
      setTerminalRunApi(null);
    };
  }, [terminalRuns]);
  useEffect(() => {
    let alive = true;
    let off: (() => void) | null = null;
    void onPtyExit((e) => void terminalRuns.exited(e.id, e.code)).then((u) => (alive ? (off = u) : u()));
    const offClosed = onTabClosed((id) => terminalRuns.closed(id));
    return () => {
      alive = false;
      off?.();
      offClosed();
    };
  }, [terminalRuns]);

  /** Puts `text` in `sessionId`'s queue; false when the window does not hold the session. */
  const queueText = useCallback((text: string, sessionId: string, source?: "assistant", workOrigin?: string): boolean => {
    if (!text.trim() || !live.current.reg.held.has(sessionId) || !winRef.current.convs[sessionId]) return false;
    dispatch({ t: "queueAdd", sessionId, text, ...(source ? { source } : {}), ...(workOrigin !== undefined ? { workOrigin } : {}) });
    return true;
  }, [dispatch]);

  /**
   * Resume keryx's saved issue questions in `sessionId` now, or queue the resume behind the turn that holds
   * its slot (the queue sends it when that turn ends). False when neither: the session cannot take it.
   */
  const resumeIssueQuestions = useCallback((sessionId: string): boolean => {
    if (sendPrompt(RESUME_ISSUE_QUESTIONS, sessionId, undefined, false, undefined, { resumeIssueQuestions: true })) return true;
    const reg = live.current.reg;
    if (!reg.held.has(sessionId) || !reg.hasTurn(sessionId)) return false;
    dispatch({ t: "queueAdd", sessionId, text: RESUME_ISSUE_QUESTIONS, resumeIssueQuestions: true });
    return true;
  }, [dispatch, sendPrompt]);

  /**
   * One arbiter for every session's free turn slot (spec 3.9.5b), one prompt per session whose slot is free
   * (its turn ended, it is held again), in this order:
   * 1. the issue-question resume a load queued behind a running turn, when it is at the front of that
   *    session's queue (a load's resume takes the session first, as it does when it can send at once);
   * 2. the Run results waiting for the session (`terminalRuns.flush`);
   * 3. the next prompt the user queued, where neither of those took the slot;
   * 4. the check of the UI the last turn changed (`uiCheck.ts`), when the user has nothing queued.
   * Sending takes the slot at once (`runTurn` registers the turn), so a later step finds it taken. A session
   * whose load's caller holds its slot for its own turn (`holdForCaller`) is passed over: the results prompt
   * refuses it too (`sendTerminalResults`), and the hold's end runs this for it (`releaseHold`). So is a session
   * with a keryx command in flight (/compact, /rewind hold its slot): the command's end runs this for it
   * (`trackCommand`). `only` limits the pass to one session.
   */
  const arbitrate = useCallback(
    (convs: WindowState["convs"], only?: string) => {
      const l = live.current;
      const turnRunning = (c: { sessionId: string }) => l.reg.hasTurn(c.sessionId);
      // Judged once, before this pass sends anything: a send in step 1 takes its session's slot, and the later steps
      // see that turn through `turnRunning`.
      const free = Object.values(convs).filter((c) => (only === undefined || c.sessionId === only) && turnSlotFree(l.reg, c.sessionId));
      for (const c of free) {
        const front = pendingQueueSend(c, turnRunning(c));
        if (front?.resumeIssueQuestions && sendPrompt(front.text, c.sessionId, undefined, false, undefined, { resumeIssueQuestions: true })) dispatch({ t: "queueShift", sessionId: c.sessionId });
      }
      const tookSlot = terminalRuns.flush(only);
      for (const c of free) {
        if (tookSlot.has(c.sessionId)) continue;
        const next = pendingQueueSend(c, turnRunning(c));
        // A resume at the front was step 1's: sent there, or refused on the same checks it would meet here.
        const meta = next?.issueLaunchId ? { issueLaunchId: next.issueLaunchId } : next?.source ? { source: next.source, ...(next.workOrigin !== undefined ? { workOrigin: next.workOrigin } : {}) } : undefined;
        if (next && !next.resumeIssueQuestions && sendPrompt(next.text, c.sessionId, undefined, false, undefined, meta)) dispatch({ t: "queueShift", sessionId: c.sessionId });
        // 4. the check of the UI the last turn changed, when the user has nothing more to say.
        else if (!c.busy && !c.remoteTurn && !c.childWake && c.queue.length === 0) {
          const turns = l.uiChecks.get(c.sessionId);
          l.uiChecks.delete(c.sessionId);
          if (turns !== undefined && wantsUiCheck(c.items, turns)) sendPrompt(UI_CHECK, c.sessionId);
        }
      }
    },
    [sendPrompt, dispatch, terminalRuns],
  );

  /**
   * End the hold a load's caller placed on `sessionId` (`holdForCaller`) when it starts no turn after all (it
   * gave up, or its send was refused): what waited for the slot goes now, in the arbiter's order. Nothing
   * happens when there is no hold (its turn took the slot, which already ended it).
   */
  const releaseHold = useCallback(
    (sessionId: string) => {
      if (live.current.reg.heldForCaller.delete(sessionId)) arbitrate(winRef.current.convs, sessionId);
    },
    [arbitrate],
  );

  const showLocal = useCallback((sessionId: string) => {
    live.current.reg.showLocal(sessionId);
    dispatch({ t: "show", sessionId });
  }, [dispatch]);

  /** Native menu rows describe held sessions. A stale row cannot load history or release a reserved turn. */
  const showHeldSession = useCallback((sessionId: string) => {
    const { reg, client, usable } = live.current;
    if (!client || !usable || !reg.held.has(sessionId)) return false;
    if (reg.shown === sessionId) {
      // Reselecting the visible session supersedes any older session/load or session/new.
      reg.nextIntent();
    } else {
      client.notify(SESSION_SHOWN, { sessionId });
      showLocal(sessionId);
    }
    return true;
  }, [showLocal]);

  /**
   * session/load of a session the window does not hold. Its replay lands off screen; the session is
   * shown on success unless the user has switched elsewhere since. A failure changes nothing on screen.
   * When keryx answers that issue questions wait, they are resumed (or queued); `onIssueQuestions` hears
   * whether that happened. `holdForCaller`: the caller starts a turn in the session itself once this resolves
   * (a review, after an awaited mode switch), so the session's free slot is held for that turn: its Run
   * results and queued prompts wait until a turn takes the slot or the caller ends the hold (`releaseHold`).
   * Any other load of the session ends a hold an earlier load placed.
   */
  /**
   * Slice 5: a card the window holds for a session it just loaded may stand for a request keryx settled while the window
   * did not hear the session (its `_keryx/request` update was dropped or never came). keryx is asked what became of the
   * session's open cards; a settled one goes, exactly as on a live `_keryx/request`.
   */
  const catchUpRequests = useCallback(async (client: AcpClient, gen: number, sessionId: string) => {
    const settled = await settledRequestsAfterAttach(client, sessionId, dialogs.requestIds(sessionId));
    if (live.current.gen !== gen || live.current.client !== client) return;
    for (const requestId of settled) dialogs.dropRequest(sessionId, requestId);
  }, [dialogs]);

  const openLoad = useCallback(
    async (client: AcpClient, gen: number, sessionId: string, opts: {
      issueScope?: AbortSignal;
      onIssueQuestions?: (resumed: boolean) => void;
      holdForCaller?: boolean;
      onLeaseRefusal?: () => void;
      /** keryx answered unknown session: the session is gone (any other failure leaves it in place). */
      onGone?: () => void;
    } = {}): Promise<boolean> => {
      const l = live.current;
      const { issueScope, onIssueQuestions } = opts;
      if (issueScope?.aborted) return false;
      if (opts.holdForCaller === true) l.reg.heldForCaller.add(sessionId);
      else releaseHold(sessionId);
      const plan = l.reg.planSwitch(sessionId);
      if (plan === "show") {
        showLocal(sessionId);
        return true;
      }
      if (plan === "pending") {
        l.reg.wantLoad(sessionId, issueScope);
        return true;
      }
      l.reg.beginLoad(sessionId, issueScope);
      dispatch({ t: "loadStart", sessionId });
      try {
        const [r, archive] = await Promise.all([
          client.request<LoadSessionResult>("session/load", { sessionId, cwd, mcpServers: remote ? [] : await panelMcpServers(cwd, panelSessionScope(sessionId) ?? sessionId) }),
          readSubagentHistory(identity, sessionId),
        ]);
        if (l.gen !== gen) return false;
        const show = l.reg.loadDone(sessionId);
        dispatch({ t: "loadDone", sessionId, archive, modes: r?.modes, configOptions: r?.configOptions,
          pendingIssuePreparation: r?._meta?.keryx?.pendingIssuePreparation === true, interrupted: hasPendingTurn(identity, sessionId), show });
        // Held again: Run results that waited for it (released, keryx restarting, a lost connection) may go
        // again, from the window's arbiter. The issue questions resumed below are sent before this returns, so
        // they take the slot first. A caller that starts a turn itself (a review) holds the slot from the
        // load's start (`holdForCaller`): the results go after its turn, or once it gives up (`releaseHold`).
        terminalRuns.resume(sessionId);
        void catchUpRequests(client, gen, sessionId);
        if (!issueScope?.aborted && r?._meta?.keryx?.pendingIssueQuestions) {
          const resumed = resumeIssueQuestions(sessionId);
          onIssueQuestions?.(resumed);
        }
        return true;
      } catch (e) {
        if (l.gen !== gen) return false;
        l.reg.loadFailed(sessionId);
        dispatch({ t: "loadFailed", sessionId });
        if (issueScope?.aborted) return false;
        if (isLeaseError(e)) {
          if (opts.onLeaseRefusal) opts.onLeaseRefusal();
          else setFatal({ kind: "leased", sessionId });
        } else {
          if (isUnknownSession(e)) opts.onGone?.();
          dispatch({ t: "banner", level: "error", text: `Could not load the session: ${errMessage(e)}` });
        }
        return false;
      }
    },
    [cwd, identity, remote, dispatch, resumeIssueQuestions, terminalRuns, releaseHold, showLocal, catchUpRequests],
  );

  /** session/new. The new session is added and shown unless the user switched elsewhere meanwhile; a failure changes nothing on screen. */
  const openNew = useCallback(
    async (client: AcpClient, gen: number): Promise<string | null> => {
      const l = live.current;
      const intent = l.reg.beginCreate();
      dispatch({ t: "creating", delta: 1 });
      const scope = !remote && isTauri() ? `new:${crypto.randomUUID()}` : null;
      let accepted = false;
      try {
        const r = await client.request<NewSessionResult>("session/new", { cwd, mcpServers: scope ? await panelMcpServers(cwd, scope) : [] });
        if (l.gen !== gen) return null;
        if (typeof r?.sessionId !== "string") throw new Error("keryx returned no session id");
        if (scope) bindPanelSessionScope(r.sessionId, scope);
        accepted = true;
        const show = l.reg.created(r.sessionId, intent);
        dispatch({ t: "created", sessionId: r.sessionId, modes: r.modes, configOptions: r.configOptions, show });
        // Updates keryx may have sent for it before the reply was read.
        for (const u of l.reg.takeOrphans(r.sessionId)) acceptUpdate(u);
        return r.sessionId;
      } catch (e) {
        if (l.gen !== gen) return null;
        const why = isLeaseError(e) ? "The session is in use by another keryx" : "Could not start a session";
        dispatch({ t: "banner", level: "error", text: `${why}: ${errMessage(e)}` });
        return null;
      } finally {
        if (scope && !accepted) void discardPanelMcpScope(cwd, scope).catch((error: unknown) => {
          console.warn("Could not discard unused panel registration:", errMessage(error));
        });
        if (l.gen === gen) {
          l.reg.endCreate();
          dispatch({ t: "creating", delta: -1 });
        }
      }
    },
    [cwd, dispatch, acceptUpdate, remote],
  );

  const finishStart = useCallback(
    async (client: AcpClient, gen: number, requested: string | null, fallbackToNew: boolean) => {
      const l = live.current;
      // Opening a project: the newest empty session, else the newest in use; a new one only when
      // there is none (or it fails to load).
      const listed = requested ? null : await refreshSessions();
      if (l.gen !== gen || l.client !== client) return;
      const loadId = requested ?? (listed ? pickStartSession(listed) : null);
      fallbackToNew = fallbackToNew || requested === null;
      let leased = false;
      const onLeaseRefusal = fallbackToNew ? () => { leased = true; } : undefined;
      const loaded = loadId ? await openLoad(client, gen, loadId, { onLeaseRefusal }) : false;
      if (l.gen !== gen || l.client !== client) return;
      if (!loaded && (!loadId || fallbackToNew)) {
        if (loadId) dispatch({ t: "clearBanners" });
        const opened = await openNew(client, gen);
        if (l.gen !== gen || l.client !== client) return;
        if (leased && loadId) {
          if (opened === null) setFatal({ kind: "leased", sessionId: loadId });
          else {
            const title = (listed ?? winRef.current.sessions).find(session => session.sessionId === loadId)?.title?.trim();
            dispatch({ t: "banner", level: "info", text: `${title ? `“${title}”` : "The previous session"} is open in another window or Keryx process. Opened a new session here. Switch to the window that holds it to continue.` });
          }
        }
      }
      if (l.gen !== gen || l.client !== client) return;
      dispatch({ t: "phase", phase: "ready" });
      void refreshSessions().then((all) => {
        if (all && l.gen === gen) void archiveIdle(all);
      });
    },
    [openLoad, openNew, refreshSessions, archiveIdle, dispatch],
  );

  type ConnectOptions = { loadSessionId: string | null; fallbackToNew: boolean; preferBundled?: boolean; forReviewResume?: boolean };
  /** `connect` itself, for the one restart on the bundled keryx it starts from inside. */
  const connectRef = useRef<((opts: ConnectOptions) => Promise<void>) | null>(null);
  const startConnection = useCallback(
    async (opts: ConnectOptions) => {
      const l = live.current;
      const gen = ++l.gen;
      l.unlisten?.();
      l.client?.close("restarting keryx");
      dialogs.dropAll();
      l.initialized = false;
      l.usable = false;
      l.commandMethod = false;
      l.extensions = [];
      l.terminalResults = false;
      l.reviewDeadline = false;
      setExtensions([]);
      setSideEntries([]);
      setCanPrepareIssue(false);
      l.reg.reset();
      hubShareCommands.drop();
      setReviewDrafts([]);
      setFatal(null);
      setFatalHidden(false);
      dispatch({ t: "connectionReset" });
      dispatch({ t: "phase", phase: "starting" });
      dispatch({ t: "clearBanners" });

      const client = new AcpClient(acpTransport);
      l.client = client;
      let canFallBack = false;
      /**
       * Automatic ran a keryx on PATH that cannot serve the app (too old, or no shell profile): start
       * once more on the bundled keryx instead of stopping on the incompatible-keryx dialog.
       */
      const fallBackToBundled = (found: string): boolean => {
        if (!canFallBack || opts.preferBundled === true) return false;
        void connectRef.current?.({ ...opts, preferBundled: true }).then(() => {
          dispatch({
            t: "banner",
            level: "info",
            text: `The keryx on your PATH (${found}) is too old for this app, so the keryx bundled with the app runs instead. \`npm i -g @mrciphersmith/keryx\` updates the PATH one once a newer release is out.`,
          });
        });
        return true;
      };
      client.onNotification = (method, params) => {
        if (method === "session/update") handleUpdate(params);
        else if (method === SESSION_RELEASED) handleReleased(params);
        else if (method === SUBAGENT_NOTIFICATION) {
          const p = params as { sessionId?: unknown; event?: unknown } | null;
          if (typeof p?.sessionId === "string" && p.event) dispatch({ t: "subagent", sessionId: p.sessionId, event: p.event });
        } else if (!remote && method === DELEGATE_TERMINAL) {
          // Model-started external `/delegate` (autoClose) or a nested interactive `keryx shell` (runtime terminal).
          const p = params as Partial<DelegateLaunch> & { sessionId?: unknown } | null;
          if (typeof p?.sessionId === "string" && typeof p.runId === "string" && Array.isArray(p.argv) && typeof p.cwd === "string") {
            openTerminal(p.sessionId, {
              runId: p.runId,
              agentId: typeof p.agentId === "string" ? p.agentId : "agent",
              title: typeof p.title === "string" ? p.title : p.runId,
              argv: p.argv.filter((a): a is string => typeof a === "string"),
              cwd: p.cwd,
              ...(p.autoClose === true ? { autoClose: true } : {}),
              ...(p.runtime === "terminal" ? { runtime: "terminal" as const } : {}),
              ...(typeof p.task === "string" ? { task: p.task } : {}),
            });
          }
        } else if (method === CHILD_WAKE) {
          // keryx started a turn for child messages by itself, or did not because of its cap (child channel §6.3).
          const w = readChildWake(params);
          if (w) {
            // A started wake turn is a running turn of the session until keryx says it finished: the parent's own
            // permission and ask_user requests during it are admitted (sessionRegistry `admit`).
            if (l.reg.childWake(w)) {
              notifyWorktreeChanged(cwd);
              if (!l.reg.hasTurn(w.sessionId)) dialogs.dropTurn(w.sessionId);
            }
            dispatch({ t: "childWake", ...w });
          }
        } else if (method === CANCEL_REQUEST) {
          // keryx withdrew a request it sent (a child's permission request that timed out, or whose child stopped).
          const id = (params as { requestId?: unknown } | null)?.requestId;
          if (typeof id === "string" || typeof id === "number") dialogs.dropRequestId(id);
        } else if (method === DELEGATE_RESULT) {
          const p = params as Partial<DelegateResultParams> | null;
          if (typeof p?.sessionId === "string" && typeof p.runId === "string" && typeof p.text === "string") {
            dispatch({ t: "delegateResult", sessionId: p.sessionId, runId: p.runId, agentId: typeof p.agentId === "string" ? p.agentId : "agent", turn: typeof p.turn === "number" ? p.turn : 1, text: p.text });
            if (p.autoClose === true) delegates.finish(p.runId);
          }
        } else if (method === TASKS_EVENT) {
          const sid = (params as { sessionId?: unknown } | null)?.sessionId;
          if (typeof sid === "string") void refreshTasks(sid);
        } else if (method === PROVIDERS_LOGIN_CHALLENGE) {
          const c = params as LoginChallenge | null;
          if (c && typeof c.userCode === "string") for (const f of challengeListeners.current) f(c);
        }
      };
      client.onRequest = (method, params, id) => answerAgentRequest(method, params, l.reg, dialogs,
        l.gen === gen && l.extensions.includes(PREPARE_REVIEW_METHOD) ? prepareReview : undefined, id,
        l.gen === gen && !remote ? prepareSchedule : undefined);
      client.onReplyFailed = (method, error) => {
        if (l.gen === gen) dispatch({ t: "banner", level: "error", text: `Could not send keryx the answer to ${method}: ${error}` });
      };

      try {
        l.unlisten = await listenBridge({
          onMessage: (line) => {
            if (l.gen === gen) client.handleLine(line);
          },
          onError: (message) => {
            if (l.gen === gen) dispatch({ t: "banner", level: "warn", text: message });
          },
          onExit: (info) => {
            if (l.gen !== gen) return;
            client.close();
            dialogs.dropAll();
            const initialized = l.initialized;
            l.client = null;
            l.initialized = false;
            l.usable = false;
            l.reg.reset();
            hubShareCommands.drop();
            setReviewDrafts([]);
            dispatch({ t: "connectionReset" });
            const usageError =
              isProfileUsageExit(info);
            // A keryx that rejects --profile shell is too old for the app.
            if (!initialized && usageError && fallBackToBundled("unknown")) return;
            if (!initialized && usageError) setFatal({ kind: "noShell", found: "unknown", reason: "no-profile" });
            dispatch({ t: "phase", phase: "exited", exit: info });
          },
        });
        const start = await acpStart(cwd, false, opts.preferBundled === true, sshHost);
        if (l.gen !== gen || l.client !== client) return;
        canFallBack = start.canFallBack === true;
        setKeryxPath(start.keryxPath);
        if (start.note) dispatch({ t: "banner", level: "info", text: start.note });

        const init = await client.request<InitializeResult>("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: !remote, writeTextFile: false },
            terminal: false,
            // `terminal`: /delegate runs the vendor CLI in the side panel's terminal (D-14); only the app has one.
            // `terminalResults`: a Run click is tracked and its result comes back as a `session/prompt`
            // (flow 523); keryx gives the Run guidance and takes results only from a client that says so.
            _meta: { keryx: {
              askUser: true, operatorCards: true,
              // Child channel §7.1: this client shows managed children, their feed and their permission requests.
              managedChildren: true,
              ...(referenceFolders?.length ? { referenceFolders } : {}),
              prepareReview: true,
              // The Schedules screen shows this computer's projects only.
              ...(!remote && { prepareSchedule: true }),
              ...(isTauri() && { terminalResults: true }),
              ...(!remote && isTauri() && { terminal: true, telegramSession: true }),
            } },
          },
          clientInfo: CLIENT_INFO,
        }, opts.forReviewResume ? 15_000 : undefined);
        if (l.gen !== gen || l.client !== client) return;
        l.initialized = true;
        l.commandMethod = hasCommandExtension(init);
        l.extensions = extensionsOf(init);
        l.terminalResults = init._meta?.keryx?.terminalResults === true;
        l.reviewDeadline = init._meta?.keryx?.reviewDeadline === true;
        setExtensions(l.extensions);
        setCanPrepareIssue(init._meta?.keryx?.issuePreparation === true);

        const found = init.agentInfo?.version ?? "unknown";
        const profile = init._meta?.keryx?.profile === "shell" ? "shell" : "editor";
        dispatch({ t: "agent", profile, version: init.agentInfo?.version ?? null, canOrganize: canOrganizeSessions(init) });
        if (profile !== "shell" || !hasLiveSessions(init)) {
          if (fallBackToBundled(found)) return;
          setFatal({ kind: "noShell", found, reason: profile !== "shell" ? "no-profile" : "no-live-sessions" });
          dispatch({ t: "phase", phase: "ready" });
          return;
        }
        const check = await versionCheck(found);
        if (l.gen !== gen || l.client !== client) return;
        if (!check.ok) {
          if (fallBackToBundled(check.found)) return;
          setFatal({ kind: "incompatible", found: check.found, required: check.required });
          return;
        }
        if (referenceFolders?.length && init._meta?.keryx?.referenceFolders !== true) {
          dispatch({ t: "banner", level: "warn", text: "This Keryx version does not support reference folders. Update Keryx to enable them." });
        }
        l.usable = true;
        if (opts.forReviewResume) {
          // The caller loads the exact originating session with its turn slot held.
          dispatch({ t: "phase", phase: "ready" });
        } else {
          await finishStart(client, gen, opts.loadSessionId, opts.fallbackToNew);
        }
      } catch (e) {
        if (l.gen !== gen || l.client !== client) return;
        client.close();
        l.client = null;
        l.initialized = false;
        l.usable = false;
        dispatch({ t: "banner", level: "error", text: errMessage(e) });
        dispatch({ t: "phase", phase: "exited", exit: { code: null, stderrTail: errMessage(e) } });
      }
    },
    [cwd, dialogs, dispatch, handleUpdate, handleReleased, finishStart, refreshTasks, prepareReview, prepareSchedule, sshHost, remote, referenceFolders],
  );
  const connecting = useRef<Promise<void> | null>(null);
  const connect = useCallback((opts: ConnectOptions) => {
    const pending = startConnection(opts).finally(() => {
      if (connecting.current === pending) connecting.current = null;
    });
    connecting.current = pending;
    return pending;
  }, [startConnection]);
  connectRef.current = connect;

  /** A held session can outlive its transport in the UI. Confirm the process can answer
   * before delivering a resume prompt. Restart once for callers sharing the same connection. */
  const ensureReviewConnection = useCallback(async () => {
    const l = live.current;
    const gen = l.gen;
    if (connecting.current) {
      await connecting.current;
    } else {
      const client = l.client;
      if (client && l.usable) {
        try {
          await client.request("session/list", { cwd }, 5_000);
          if (l.client === client && l.usable) return;
        } catch (error) {
          // Agents can reject listing and still answer RPCs normally.
          if (!waitsForHold(error, true) && l.client === client && l.usable) return;
        }
      }
      if (connecting.current) await connecting.current;
      else if (l.gen === gen) await connect({ loadSessionId: null, fallbackToNew: false, forReviewResume: true });
    }
    // An automatic CLI selection can replace the first start with the bundled executable.
    if (connecting.current) await connecting.current;
    if (!l.usable || !l.client) {
      throw new Error(remote ? "Could not reconnect to Keryx over SSH. Check the connection and try resuming the review again."
        : "Could not restart the local Keryx process. Check the CLI in Settings and try resuming the review again.");
    }
  }, [connect, cwd, remote]);

  useEffect(() => {
    void connect({ loadSessionId: null, fallbackToNew: false });
    return () => {
      const l = live.current;
      l.gen++;
      cancelFlush();
      queue.current = [];
      l.unlisten?.();
      l.client?.close("window closed");
      l.client = null;
      l.usable = false;
      dialogs.dropAll();
      void acpStop();
    };
    // connect once per window/cwd
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, sshHost]);

  /** A window left open keeps archiving sessions that go idle, once an hour. */
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (winRef.current.phase === "ready") void archiveIdle(winRef.current.sessions);
    }, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [archiveIdle]);

  const shown = useMemo(() => shownView(win), [win]);
  const commands = useMemo(() => desktopReviewCommands(shown.commands), [shown.commands]);
  const state = useMemo(() => ({ ...shown, commands }), [shown, commands]);
  const shownDialogs = useMemo(
    () => dialogs.forSession(win.shownId),
    // dialogVersion changes whenever the queue does
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dialogs, dialogVersion, win.shownId],
  );
  const marks = useMemo(
    () => sessionMarks(win, dialogs.waiting()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [win, dialogs, dialogVersion],
  );

  // ---- user actions -------------------------------------------------------

  /** Stop one held session's turn; every other session keeps running. False when this window does not hold it. */
  const interruptSession = useCallback((sessionId: string | null, pauseQueue: boolean) => {
    const l = live.current;
    const client = l.client;
    if (!client || !sessionId || !l.reg.held.has(sessionId)) return false;
    if (pauseQueue && winRef.current.convs[sessionId]?.queue.length) dispatch({ t: "queuePause", sessionId, paused: true });
    client.notify("session/cancel", { sessionId });
    dialogs.dropTurn(sessionId);
    return true;
  }, [dialogs, dispatch]);
  /** Stop the shown session's turn only; every other session keeps running. */
  const interruptShown = useCallback((pauseQueue: boolean) => {
    interruptSession(live.current.reg.shown, pauseQueue);
  }, [interruptSession]);
  const cancel = useCallback(() => interruptShown(true), [interruptShown]);
  /** The composer's Stop for a session that need not be shown (a review card's or the Reviews panel's Stop). */
  const cancelSession = useCallback((sessionId: string) => interruptSession(sessionId, true), [interruptSession]);

  /**
   * Show a session: local when the window holds it, session/load otherwise. Nothing is cancelled or released.
   * `holdForCaller`: the caller sends a turn to the session itself once this resolves, and its Run results and
   * queued prompts wait for that turn; a caller that then sends none ends the hold with `releaseHold`.
   */
  const loadSession = useCallback(
    async (id: string, options?: { holdForCaller?: boolean; onGone?: () => void }) => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable) return false;
      const plan = l.reg.planSwitch(id);
      if (plan === "load") {
        setFatal((f) => (f?.kind === "leased" ? null : f));
        dispatch({ t: "clearBanners" });
      } else if (plan === "show" && l.reg.shown !== id) {
        // A local switch sends no request; tell keryx so its idle cap counts this session as in use.
        client.notify(SESSION_SHOWN, { sessionId: id });
      }
      return openLoad(client, l.gen, id, { holdForCaller: options?.holdForCaller === true, onGone: options?.onGone });
    },
    [openLoad, dispatch],
  );

  /** A new session, shown when it opens; resolves its id, or null when it could not start. */
  const newSession = useCallback(async (): Promise<string | null> => {
    const l = live.current;
    const client = l.client;
    if (!client || !l.usable) return null;
    setFatal((f) => (f?.kind === "leased" ? null : f));
    dispatch({ t: "clearBanners" });
    const id = await openNew(client, l.gen);
    void refreshSessions();
    return id;
  }, [openNew, refreshSessions, dispatch]);

  /**
   * The user's "New session": the empty session this window already has, shown again, or a new one when there is none.
   * Work that needs a session of its own (a flow, a pull request, a delivery) asks for `newSession` instead.
   */
  const freshSession = useCallback(async (): Promise<string | null> => {
    const l = live.current;
    const { convs, sessions } = winRef.current;
    const listed = new Map(sessions.map((session) => [session.sessionId, session]));
    const reusable = (id: string): boolean => {
      const conv = convs[id];
      const stored = listed.get(id) ?? { sessionId: id, cwd };
      const { archivedAt, flow, subject } = sessionFlags(stored);
      return !!conv && isUntouched(conv) && (!conv.title?.trim() || conv.title === UNTITLED) && !(messageCount(stored) ?? 0) && !archivedAt && !flow && !subject &&
        reservedRef.current !== id && !pendingFlow.current.has(id) && turnSlotFree(l.reg, id);
    };
    const shownId = l.reg.shown;
    if (shownId && reusable(shownId)) return shownId;
    const other = Object.keys(convs).reverse().find(reusable);
    if (other && (await loadSession(other))) return other;
    return newSession();
  }, [cwd, loadSession, newSession]);

  /**
   * Work on a flow: in a new session linked to the flow (`target` "new"), or in a session already
   * linked to it. Resolves the session that is now shown, or null when none could be opened.
   */
  const workOnFlow = useCallback(
    async (flowDir: string, target: "new" | string): Promise<string | null> => {
      if (target !== "new") {
        await loadSession(target);
        return target;
      }
      const id = await newSession();
      if (id) {
        pendingFlow.current.set(id, flowDir);
        await applyPendingFlow(id);
      }
      return id;
    },
    [loadSession, newSession, applyPendingFlow],
  );

  /**
   * Link a stored session to a flow package (the PR work row's Link). Rejects when keryx refuses or cannot be
   * reached, so the caller can keep its offer and say why; nothing is kept pending for a later retry.
   */
  const linkFlow = useCallback(async (sessionId: string, flowDir: string) => {
    await writeFlags(sessionId, { flow: flowDir });
  }, [writeFlags]);

  /** Bind a session to a GitHub PR or issue; a new session keeps the binding pending until keryx stores it. */
  const bindSubject = useCallback((sessionId: string, subject: SessionSubject) => subjects.bind(sessionId, subject), [subjects]);

  const setMode = useCallback(
    async (modeId: string) => {
      const l = live.current;
      const client = l.client;
      const sessionId = l.reg.shown;
      if (!client || !sessionId || !l.reg.held.has(sessionId)) return;
      try {
        await client.request("session/set_mode", { sessionId, modeId });
        if (l.client === client) {
          dispatch({ t: "updates", updates: [{ sessionId, at: Date.now(), update: { sessionUpdate: "current_mode_update", currentModeId: modeId } }] });
        }
      } catch (e) {
        if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change mode: ${errMessage(e)}` });
      }
    },
    [dispatch],
  );

  /**
   * Raise a held session's permission mode to at least `modeId` (ask < trust < auto). A session already in an equal or
   * more permissive mode keeps it. Used for the session Desktop opens for a review turn, before the turn is sent.
   * Resolves false when the mode could not be set; the session then keeps its mode and a notice says why.
   */
  const raiseMode = useCallback(
    async (sessionId: string, modeId: ReviewSessionMode): Promise<boolean> => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.reg.held.has(sessionId)) return false;
      // A session running a turn gets no review turn (the send is refused as busy), so its mode is left alone and the
      // caller is not held behind a mode change while that turn runs.
      if (l.reg.hasTurn(sessionId)) return false;
      const current = winRef.current.convs[sessionId]?.modes?.currentModeId;
      if (current !== undefined && modeRank(current) >= modeRank(modeId)) return true;
      try {
        await client.request("session/set_mode", { sessionId, modeId });
        if (l.client === client) {
          dispatch({ t: "updates", updates: [{ sessionId, at: Date.now(), update: { sessionUpdate: "current_mode_update", currentModeId: modeId } }] });
        }
        return true;
      } catch (e) {
        if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change mode: ${errMessage(e)}` });
        return false;
      }
    },
    [dispatch],
  );

  /**
   * Set a held session's permission mode to exactly `modeId`, for a session Desktop just opened for the assistant chat
   * (it starts in the chat's mode: owner decision 2026-12-18). Resolves false when it could not be set; the session
   * then keeps its default mode and a notice says why.
   */
  const setSessionMode = useCallback(
    async (sessionId: string, modeId: string): Promise<boolean> => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.reg.held.has(sessionId)) return false;
      try {
        await client.request("session/set_mode", { sessionId, modeId });
        if (l.client === client) {
          dispatch({ t: "updates", updates: [{ sessionId, at: Date.now(), update: { sessionUpdate: "current_mode_update", currentModeId: modeId } }] });
        }
        return true;
      } catch (e) {
        if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change mode: ${errMessage(e)}` });
        return false;
      }
    },
    [dispatch],
  );

  /**
   * Switch a held session to model `value` for that session only, for a session Desktop just opened for the assistant
   * chat (it runs on the chat's model). `_meta.keryx.rememberModel: false` keeps the project's saved default as it was,
   * so the operator's own next session does not start on the assistant's model. Resolves true, or why it could not be
   * set; the session then stays on its default model and a notice says so. A keryx older than this flag ignores it and
   * saves the switch as its default; Desktop runs the keryx it bundles, which knows the flag, so no capability is asked.
   */
  const setSessionModel = useCallback(
    /** `switched`: the session already ran on another model (`project_session_set_model`); its notice on success. */
    async (sessionId: string, value: string, switched?: string): Promise<true | string> => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.reg.held.has(sessionId)) return "the project's session is not open in this window";
      try {
        const r = await client.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", {
          sessionId,
          configId: "model",
          value,
          _meta: { keryx: { rememberModel: false } },
        });
        if (r?.configOptions && l.client === client) dispatch({ t: "config", sessionId, configOptions: r.configOptions });
        if (switched !== undefined && l.client === client) dispatch({ t: "notice", sessionId, level: "info", text: switched });
        return true;
      } catch (e) {
        const reason = errMessage(e) || "keryx refused the model";
        if (l.client === client) {
          const stays = switched !== undefined ? "the session keeps its model" : "the session runs on its default model";
          dispatch({ t: "notice", sessionId, level: "warn", text: `The assistant asked for model ${value}, which this project could not run (${reason}); ${stays}.` });
        }
        return reason;
      }
    },
    [dispatch],
  );

  /**
   * The session the assistant chat's delivery reserved (`reserveForAssistant`), or null: its composer and the operator's
   * sends, queue, commands and mode/model switches wait until the delivery sent its text or gave the session up.
   */
  const [assistantReserved, setAssistantReserved] = useState<string | null>(null);
  const reservedRef = useRef<string | null>(null);
  /** Sessions whose mode or model the operator set in this window: never taken by the assistant as untouched. */
  const operatorConfigured = useRef(new Set<string>());

  /**
   * Reserve the shown session for an assistant delivery that asks for a new session, when it is still untouched
   * (`isUntouched`, and no mode or model the operator set): the view opened it empty on start, so it is the new session.
   * Null when it is not, or another delivery holds it. `untouched()` says, after each wait, whether it still is;
   * `release()` ends the reservation (idempotent).
   */
  const reserveForAssistant = useCallback((sessionId: string): AssistantReservation | null => {
    const l = live.current;
    const stillUntouched = (): boolean => {
      const conv = winRef.current.convs[sessionId];
      return conv !== undefined && isUntouched(conv) && !operatorConfigured.current.has(sessionId) && turnSlotFree(l.reg, sessionId);
    };
    if (reservedRef.current !== null || l.reg.shown !== sessionId || !stillUntouched()) return null;
    return takeReservation(sessionId, stillUntouched);
  }, []);
  /**
   * Hold held session `sessionId` for one assistant action that checks and then acts on it (a model switch,
   * `project_session_set_model`): the operator's composer, sends, queue and mode/model switches wait as for
   * `reserveForAssistant`, so nothing the operator starts lands between the check and the act. Null when the window
   * does not hold it or another delivery holds a session. `untouched()` is true until `release()`.
   */
  const holdForAssistant = useCallback((sessionId: string): AssistantReservation | null => {
    if (reservedRef.current !== null || !live.current.reg.held.has(sessionId)) return null;
    return takeReservation(sessionId, () => true);
  }, []);
  /** Marks `sessionId` as the assistant's until `release()` (idempotent). The caller checked no one holds it. */
  function takeReservation(sessionId: string, still: () => boolean): AssistantReservation {
    reservedRef.current = sessionId;
    setAssistantReserved(sessionId);
    let released = false;
    return {
      sessionId,
      untouched: () => !released && still(),
      release: () => {
        if (released) return;
        released = true;
        if (reservedRef.current === sessionId) {
          reservedRef.current = null;
          setAssistantReserved(null);
        }
      },
    };
  }
  /** The operator's own action on `sessionId` (the shown one when absent) waits while the assistant holds it. */
  const reservedFor = (sessionId: string | null | undefined): boolean => sessionId != null && reservedRef.current === sessionId;

  const setModel = useCallback(
    async (configId: string, value: string) => {
      const l = live.current;
      const client = l.client;
      const sessionId = l.reg.shown;
      if (!client || !sessionId || !l.reg.held.has(sessionId)) return;
      try {
        const r = await client.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId, configId, value });
        if (r?.configOptions && l.client === client) dispatch({ t: "config", sessionId, configOptions: r.configOptions });
      } catch (e) {
        if (l.client === client) dispatch({ t: "notice", sessionId, level: "error", text: `Could not change ${configId === "model" ? "model" : "reasoning effort"}: ${errMessage(e)}` });
      }
    },
    [dispatch],
  );

  /** The arbiter runs on every change of the window's sessions (`arbitrate`). */
  useEffect(() => arbitrate(win.convs), [win.convs, arbitrate]);

  /** Replay a held session from keryx (after /compact or /rewind changed its history). */
  const reloadSession = useCallback(
    async (sessionId: string) => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable || !l.reg.held.has(sessionId)) return;
      l.reg.held.delete(sessionId); // so the switch plan is "load"
      const ok = await openLoad(client, l.gen, sessionId);
      if (!ok && l.client === client && !l.reg.loading.has(sessionId)) l.reg.held.add(sessionId);
    },
    [openLoad],
  );

  /**
   * What a command changed. mode, model, config and plan reach the window through keryx's own
   * session updates (already applied by the reducer); the session list is refreshed because a title may
   * have changed; a rewritten transcript is replayed. Unknown effects are ignored.
   */
  const applyEffects = useCallback(
    (sessionId: string, effects: readonly CommandEffect[]) => {
      if (effects.includes("transcript")) void reloadSession(sessionId);
      if (effects.includes("tasks")) void refreshTasks(sessionId);
      if (effects.some((e) => e === "model" || e === "config" || e === "transcript")) void refreshSessions();
    },
    [reloadSession, refreshSessions, refreshTasks],
  );

  /** The tasks of the session on screen are listed whenever it is shown (and once keryx is ready). */
  useEffect(() => {
    if (win.shownId && win.phase === "ready") void refreshTasks(win.shownId);
  }, [win.shownId, win.phase, extensions, refreshTasks]);

  /** One request to keryx for the Providers dialog and the Activity panel. */
  const rpc = useCallback(<T,>(method: string, params?: unknown, timeoutMs?: number): Promise<T> => {
    const client = live.current.client;
    return client ? client.request<T>(method, params, timeoutMs) : Promise.reject(new Error("keryx is not running"));
  }, []);
  /**
   * The sidebar's "From Hub" list and its restore in flight. Held here, not in the group: a restore that was started
   * ends by showing its session, and the list is kept, while the sidebar or the group is off screen.
   */
  const openRestored = useRef<(sessionId: string) => Promise<void>>(() => Promise.resolve());
  openRestored.current = async (sessionId) => {
    await refreshSessions();
    if (!(await loadSession(sessionId))) throw new Error("keryx could not load it. Open it from the session list.");
  };
  const [hubStore] = useState(() => new HubSessions({ opened: (sessionId) => openRestored.current(sessionId) }));
  // This hook owns what the store is pointed at. Another connection or project voids what was listed and asked for
  // the one before; the window closing voids it too. The group only says when it is on screen.
  useEffect(() => { hubStore.point({ extensions, request: rpc }, cwd); }, [hubStore, extensions, cwd, rpc]);
  useEffect(() => () => hubStore.point(null, ""), [hubStore]);
  /** What the group and the restore question need: that state. */
  const hubSessions = useMemo(() => ({ store: hubStore }), [hubStore]);
  const telegramSession = useCallback(async (sessionId: string, operation: "status" | "attach" | "detach", topicName?: string) => {
    const l = live.current;
    const client = l.client;
    if (!client || !l.reg.held.has(sessionId) || !l.extensions.includes(TELEGRAM_SESSION)) return false;
    const previous = winRef.current.convs[sessionId]?.telegram ?? null;
    const result = await client.request<unknown>(TELEGRAM_SESSION, { sessionId, operation, ...(topicName ? { topicName } : {}) });
    if (l.client !== client || !l.reg.held.has(sessionId)) return false;
    const value = readTelegramAttachment(result, sessionId);
    if (!value) throw new Error("Keryx returned an invalid Telegram session status.");
    dispatch({ t: "telegramStatus", sessionId, previous, value });
    return true;
  }, [dispatch]);
  useEffect(() => {
    if (shown.phase === "ready" && shown.held && shown.sessionId && extensions.includes(TELEGRAM_SESSION)) {
      const sessionId = shown.sessionId;
      const previous = winRef.current.convs[sessionId]?.telegram ?? null;
      void telegramSession(sessionId, "status").catch(() => {
        if (live.current.reg.held.has(sessionId)) dispatch({ t: "telegramStatus", sessionId, previous, value: { state: "unavailable", reason: "serve-unavailable" } });
      });
    }
  }, [dispatch, extensions, shown.phase, shown.held, shown.sessionId, telegramSession]);
  /**
   * Turn a held session's Team Hub share on or off (`/remote-control hub on|off`), allowed while its turn runs.
   * The state shown comes only from keryx's `_keryx/hub_share` updates; this reports the command's answer
   * when it did not do what was asked: a refusal, a failed request, or an `on` that left the share off
   * (the folder is not enrolled). keryx sends the state before the answer, so it is read here. A command whose
   * answer did not come in time is over when keryx had already reported its outcome; otherwise its outcome is
   * unknown: the note says so and the switch stays pending until keryx reports the outcome or the hold's end.
   */
  const setHubShare = useCallback(async (sessionId: string, on: boolean): Promise<void> => {
    const l = live.current;
    const client = l.client;
    const commands = hubShareCommands;
    if (!client || !l.reg.held.has(sessionId) || !supportsHubShare(l.extensions)) return;
    const command = on ? "on" : "off";
    const record = commands.begin(sessionId, command);
    if (!record) return;
    dispatch({ t: "hubShareCommand", sessionId, pending: true, command });
    let note: string | null = null;
    let timedOut = false;
    try {
      const r = await client.request<CommandResult>(COMMAND_METHOD, { sessionId, name: "remote-control", args: hubShareArgs(on) }, hubShareTimeouts.commandMs);
      const stillOff = (l.reg.hubShares.get(sessionId) ?? "off") === "off";
      if (r?._meta?.keryx?.refused === true || (on && stillOff)) note = hubShareAnswer(r?.text) || "Team Hub sharing did not start.";
    } catch (e) {
      timedOut = e instanceof AcpRequestTimeout;
      note = timedOut
        ? `keryx did not answer in time, so Team Hub sharing may still be turning ${on ? "on" : "off"}. The state shown is keryx's last report.`
        : `Could not turn Team Hub sharing ${on ? "on" : "off"}: ${errMessage(e)}`;
    }
    // The session was released, the connection replaced or the window closed while the request waited: the command
    // ended there, and the session (loaded again, with a command of its own or none) is not this request's to touch.
    if (!commands.owns(sessionId, record)) return;
    if (!timedOut || record.settled) {
      commands.end(sessionId, record);
      dispatch({ t: "hubShareCommand", sessionId, pending: false, note: timedOut ? null : note });
      return;
    }
    // The command was written and keryx may still apply it: the switch stays pending until keryx reports its outcome.
    // The backstop frees the switch and leaves the note as the user has it (dismissed stays dismissed).
    commands.hold(sessionId, record, hubShareTimeouts.holdMs, () => dispatch({ t: "hubShareFreed", sessionId }));
    dispatch({ t: "hubShareCommand", sessionId, pending: true, command, note });
  }, [dispatch]);
  const dismissHubShareNote = useCallback((sessionId: string) => {
    dispatch({ t: "hubShareNoteDismissed", sessionId });
  }, [dispatch]);
  /**
   * "Continue in terminal" for a stopped managed child (child channel §8): asks keryx for the vendor command
   * that resumes the child's session and opens it in a terminal tab. Local app only; throws with the reason.
   */
  const continueChildInTerminal = useCallback(async (sessionId: string, runId: string, title: string): Promise<void> => {
    if (remote || !isTauri()) throw new Error("A terminal tab opens only in the desktop app on this machine.");
    const answer = await rpc<unknown>(CHILD_RESUME_COMMAND, { sessionId, runId });
    const launch = readResumeCommand(answer);
    if (!launch) throw new Error(resumeRefusal(answer) ?? "keryx did not give a command to resume this child.");
    showTerminalTab(await ptyOpenRun(launch.cwd, launch.argv, title, 80, 24, panelSessionScope(sessionId)));
  }, [remote, rpc]);
  const onLoginChallenge = useCallback((f: (c: LoginChallenge) => void) => {
    challengeListeners.current.add(f);
    return () => void challengeListeners.current.delete(f);
  }, []);

  /** Run a composer line or a view's command line: a command, the queue, or plain text for the model. Resolves true when the draft may be cleared. */
  const runCommand = useCallback(
    (line: string, ui: UiActions, opts: RunOptions = {}): Promise<boolean> => {
      const l = live.current;
      const sid = l.reg.shown;
      const conv = sid ? winRef.current.convs[sid] : undefined;
      return runCommandLine(
        line,
        {
          client: l.client,
          sessionId: sid,
          busy: (conv?.busy ?? false) || !!conv?.remoteTurn || !!conv?.childWake,
          commands: conv?.commands ?? [],
          hasCommandMethod: l.commandMethod,
          queue: conv?.queue ?? [],
          dispatch,
          sendPrompt: (t) => sendPrompt(t),
          startTurn: (target, t) => sendPrompt(t, target),
          newSession: () => void newSession(),
          interrupt: cancel,
          applyEffects,
          openTerminal,
          prepareReview,
          ui,
          trackCommand: (target) => {
            const end = l.reg.beginCommand(target);
            return () => {
              end();
              // What waited for the command's slot goes now, in the arbiter's order: Run results, then the queue
              // (a command that ends with no card changes nothing else that would run it).
              arbitrate(winRef.current.convs, target);
            };
          },
        },
        opts,
      );
    },
    [dispatch, sendPrompt, newSession, cancel, applyEffects, openTerminal, prepareReview, arbitrate],
  );

  /** Archive/unarchive or pin/unpin a stored session. Errors show as a banner. */
  const setFlags = useCallback(
    async (sessionId: string, change: SessionFlagsChange) => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable) return;
      try {
        await writeFlags(sessionId, change);
      } catch (e) {
        if (l.client === client) dispatch({ t: "banner", level: "error", text: `Could not update the session: ${errMessage(e)}` });
      }
    },
    [dispatch, writeFlags],
  );

  /**
   * Move a stored session to the system trash. keryx refuses one with a running turn or task, or one
   * open in another keryx. The shown one is replaced by another session the window holds, or a new one.
   */
  const trashSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable) return false;
      try {
        await client.request(SESSION_TRASH, { sessionId, cwd });
      } catch (e) {
        if (l.client === client) dispatch({ t: "banner", level: "error", text: `Could not move the session to the Trash: ${errMessage(e)}` });
        return false;
      }
      // What the session's panel scope owns (its terminal and browser tabs, its tool registration) can
      // no longer be listed from any view: the host closes it. Best effort; the trash already happened.
      const scope = panelSessionScope(sessionId);
      if (scope) void closePanelSession(cwd, scope).catch((error: unknown) => {
        console.warn("Could not close the trashed session's panel tabs:", errMessage(error));
      });
      clearPicks(cwd, undefined, sessionId);
      // A trashed session is never shown again: its "Not viewed" mark would pin the ⌘J walk.
      void sessionForgotten(sessionId).catch(() => {});
      if (l.client !== client) return true;
      l.reg.release(sessionId);
      hubShareCommands.drop(sessionId);
      dialogs.dropSession(sessionId);
      setReviewDrafts(previous => previous.filter(draft => draft.sessionId !== sessionId));
      const wasShown = l.reg.shown === sessionId;
      if (wasShown) l.reg.shown = null;
      archiveWriter.remove(sessionId);
      dispatch({ t: "removed", sessionId });
      if (wasShown) {
        const next = [...l.reg.held].pop();
        if (next) await loadSession(next);
        else await newSession();
      }
      void refreshSessions();
      return true;
    },
    [archiveWriter, cwd, dialogs, dispatch, loadSession, newSession, refreshSessions],
  );

  /** A new keryx process; the shown session is reloaded (a new one when that fails). */
  const restart = useCallback(() => {
    void connect({ loadSessionId: live.current.reg.shown ?? winRef.current.shownId, fallbackToNew: true });
  }, [connect]);

  /** Reopen the shown session after keryx released it. */
  const reopen = useCallback(() => {
    const id = live.current.reg.shown;
    if (id) void loadSession(id);
  }, [loadSession]);

  const continueAnyway = useCallback(() => {
    const l = live.current;
    const client = l.client;
    if (!client) return;
    setFatal(null);
    l.usable = true;
    void finishStart(client, l.gen, null, false);
  }, [finishStart]);

  const answerPermission = useCallback((p: PendingPermission, outcome: PermissionOutcome) => dialogs.answerPermission(p, outcome), [dialogs]);
  const answerAsk = useCallback((a: PendingAsk, result: AskUserResult) => dialogs.answerAsk(a, result), [dialogs]);
  const projectTelegramQuestion = useCallback(async (ask: PendingAsk) => {
    if (typeof ask.requestId !== "string" || ask.req._meta?.keryx?.telegramProjectable !== true) return false;
    const l = live.current;
    const client = l.client;
    if (!client || !l.reg.held.has(ask.sessionId) || !l.extensions.includes(TELEGRAM_SESSION)) return false;
    const result = await client.request<{ projected?: boolean }>("_keryx/telegram/project-question",
      { sessionId: ask.sessionId, requestId: ask.requestId });
    return l.client === client && result?.projected === true;
  }, []);

  const askSide = (text: string): boolean => {
    const l = live.current;
    const { client, gen } = l;
    const sessionId = l.reg.shown;
    const question = text.trim();
    if (!client || !sessionId || !l.usable || !l.reg.held.has(sessionId) || !l.extensions.includes(SIDE_QUESTION_METHOD) ||
        (!l.reg.turns.has(sessionId) && !l.reg.remoteTurns.has(sessionId)) || !question) return false;
    if (question.length > MAX_SIDE_QUESTION_LENGTH) {
      dispatch({ t: "notice", sessionId, level: "warn", text: `Side questions are limited to ${MAX_SIDE_QUESTION_LENGTH} characters.` });
      return false;
    }
    const id = ++sideSequence.current;
    setSideEntries(entries => [...entries, { id, sessionId, question, status: "pending" }]);
    const finish = (result: { status: "answered" | "failed"; text: string }) => {
      if (l.gen !== gen) return;
      setSideEntries(entries => entries.map(entry => entry.id === id ? { ...entry, ...result } : entry));
    };
    void (async () => {
      try {
        const result = await client.request<{ answer?: string }>(SIDE_QUESTION_METHOD, { sessionId, question });
        if (typeof result?.answer !== "string") throw new Error("keryx returned no Side answer.");
        finish({ status: "answered", text: result.answer });
      } catch (error) {
        finish({ status: "failed", text: errMessage(error) });
      }
    })();
    return true;
  };

  return {
    state,
    /** Every session the window has, by id (read-only): the assistant's deliveries watch the turns they start here. */
    convs: win.convs,
    /** The shown session's dialogs; other sessions keep theirs queued. */
    supportsReviewDeadline: live.current.reviewDeadline,
    queuedMessages: Object.values(win.convs).reduce((total, conversation) => total + conversation.queue.length, 0),
    reviewDraftRequest: reviewDrafts.find(request => request.sessionId === win.shownId) ?? null,
    dismissReviewDraftRequest,
    scheduleDraft: (win.shownId && scheduleDrafts[win.shownId]) || null,
    takeScheduleDraft,
    permissions: shownDialogs.permissions,
    asks: shownDialogs.asks,
    canAskSide: extensions.includes(SIDE_QUESTION_METHOD) && state.busy && state.held,
    sideQuestions: sideEntries.filter(entry => entry.sessionId === win.shownId),
    askSide,
    dismissSide: (id: number) => setSideEntries(entries => entries.filter(entry => entry.id !== id)),
    sideQueued: (index: number) => {
      const sessionId = live.current.reg.shown;
      if (!sessionId) return;
      const queued = winRef.current.convs[sessionId]?.queue[index];
      if (queued && !queued.issueLaunchId && !queued.resumeIssueQuestions && askSide(queued.text)) {
        dispatch({ t: "queueRemove", sessionId, index });
      }
    },
    /** Busy / waiting / held marks for every session the window has. */
    marks,
    fatal,
    fatalHidden,
    hideFatal: () => setFatalHidden(true),
    /** The operator's send; refused while the assistant holds the session (`reserveForAssistant`). */
    sendPrompt: (...args: Parameters<typeof sendPrompt>): boolean => !reservedFor(args[1] ?? live.current.reg.shown) && sendPrompt(...args),
    /** The session an assistant delivery holds now (`reserveForAssistant`), or null. */
    assistantReserved,
    reserveForAssistant,
    holdForAssistant,
    /**
     * `sessionId`'s turn slot is free ({@link turnSlotFree}). `sendPrompt` checks only that the session is held with no
     * turn: the operator's own send during a command meets keryx's busy refusal and its retry notice, and a load's
     * caller sends its own turn while the load holds the slot for it. `sendAssistantPrompt` checks the whole rule itself.
     */
    canStartTurn: (sessionId: string): boolean => turnSlotFree(live.current.reg, sessionId),
    /**
     * Put `text` in `sessionId`'s queue, the one the composer fills while a turn runs: it is sent when the session's
     * turn slot is free again, once, and shows in the queue where it can be edited or removed. False when the window
     * does not hold the session.
     */
    queuePrompt: (text: string, sessionId: string): boolean => !reservedFor(sessionId) && queueText(text, sessionId),
    /**
     * `sendPrompt` of a text the assistant chat sent: marked as the assistant's (flow 542, review r1 F-024), and sent
     * only when the turn slot is free (review r2 F-002), so keryx never refuses it after this said it was sent.
     */
    sendAssistantPrompt: (text: string, sessionId: string, workOrigin?: string): boolean =>
      turnSlotFree(live.current.reg, sessionId) && sendPrompt(text, sessionId, undefined, false, undefined, { source: "assistant", ...(workOrigin !== undefined ? { workOrigin } : {}) }),
    /** `queuePrompt` of a text the assistant chat sent: it keeps the assistant's mark in the queue and when sent. */
    queueAssistantPrompt: (text: string, sessionId: string, workOrigin?: string): boolean => queueText(text, sessionId, "assistant", workOrigin),
    /** The assistant's stop with a text (Send now): the text goes first, marked the assistant's; a paused queue holds the rest. */
    queueAssistantFirst: (text: string, sessionId: string, workOrigin?: string): boolean => {
      if (!text.trim() || !live.current.reg.held.has(sessionId) || !winRef.current.convs[sessionId]) return false;
      dispatch({ t: "queueAdd", sessionId, text, source: "assistant", ...(workOrigin !== undefined ? { workOrigin } : {}), front: true });
      return true;
    },
    /** The assistant's stop (`project_session_stop`, confirmed on its card): Stop when `pauseQueue`, Send now's stop when not. */
    interruptForAssistant: (sessionId: string, pauseQueue: boolean): boolean => interruptSession(sessionId, pauseQueue),
    /**
     * The assistant's `project_session_ask`: held session `sessionId` answers `question` on its Side path, whether a turn
     * runs or not (keryx answers an idle session too). Never shown in the Side panel, never sends or queues anything.
     */
    askSideFor: async (sessionId: string, question: string): Promise<string> => {
      const l = live.current;
      const client = l.client;
      if (!client || !l.usable || !l.reg.held.has(sessionId)) throw new Error("the session is not open in this window");
      if (!l.extensions.includes(SIDE_QUESTION_METHOD)) throw new Error("this project's keryx has no Side path; update it");
      const result = await client.request<{ answer?: string }>(SIDE_QUESTION_METHOD, { sessionId, question: question.trim().slice(0, MAX_SIDE_QUESTION_LENGTH) });
      if (typeof result?.answer !== "string") throw new Error("keryx returned no Side answer");
      return result.answer;
    },
    /** `sessionId`'s queue is paused: it is not sent when the turn slot frees, only once the operator resumes it. */
    queuePaused: (sessionId: string): boolean => Boolean(winRef.current.convs[sessionId]?.queuePaused),
    // `options`: the launch settings, sent beside the review they belong to. keryx routes reviewers by this copy and by
    // no other, so the model pools the operator chose do not depend on what the agent does with the turn's text.
    sendManagedReviewPrompt: (text: string, id: string, managedReview: ManagedReviewTarget, deadline?: number, options?: DeskReviewOptions) => {
      if (deadline !== undefined && !live.current.reviewDeadline) throw new Error("The selected Keryx CLI cannot enforce this review time limit.");
      if (deadline !== undefined && Date.now() >= deadline) throw new Error("The review time limit has expired.");
      return sendPrompt(text, id, undefined, false, undefined, { managedReview, ...(deadline !== undefined && { reviewDeadline: deadline }),
        ...(options && { reviewOptions: parseDeskReviewOptions(options) }) });
    },
    sendDeadlinePrompt: (text: string, sessionId: string, deadline: number) => {
      if (!live.current.reviewDeadline) throw new Error("The selected Keryx CLI cannot enforce this review time limit. Select a newer CLI in Desktop settings.");
      if (Date.now() >= deadline) throw new Error("The review time limit has expired.");
      return sendPrompt(text, sessionId, undefined, false, undefined, { reviewDeadline: deadline });
    },
    canPrepareIssue,
    resumeIssuePreparation: (sessionId: string) => {
      if (live.current.reg.shown !== sessionId || !winRef.current.convs[sessionId]?.pendingIssuePreparation) return;
      sendPrompt("Resume Flow preparation.", sessionId, undefined, false, undefined, { resumeIssuePreparation: true });
    },
    openIssueSession: async (sessionId: string, initialTurn?: { launchId: string; text: string }, pendingQuestions = false, issueScope?: AbortSignal) => {
      const l = live.current;
      const alreadyHeld = l.reg.held.has(sessionId);
      /** The load's answer said issue questions wait: whether they were resumed (or queued). */
      let loadResumed = true;
      if (!l.client || !l.usable || !await openLoad(l.client, l.gen, sessionId, { issueScope, onIssueQuestions: (resumed) => { loadResumed = resumed; } })) throw new Error("Could not open the linked session.");
      if (issueScope?.aborted) return;
      // Nothing is sent beside a turn running in a held session: a reopen from the board while the resume
      // turn runs must not start a second one.
      const resumed = alreadyHeld && pendingQuestions && !l.reg.turns.has(sessionId) ? resumeIssueQuestions(sessionId) : loadResumed;
      if (!resumed) throw new Error("Reopen the linked session and resume Flow preparation.");
      if (initialTurn && !sendPrompt(initialTurn.text, sessionId, undefined, false, undefined, { issueLaunchId: initialTurn.launchId })) {
        if (!l.reg.hasTurn(sessionId)) throw new Error("Reopen the linked session and resume Flow preparation.");
        dispatch({ t: "queueAdd", sessionId, text: initialTurn.text, issueLaunchId: initialTurn.launchId });
      }
      void refreshSessions();
    },
    runCommand: (...args: Parameters<typeof runCommand>) => (reservedFor(live.current.reg.shown) ? Promise.resolve(false) : runCommand(...args)),
    continueChildInTerminal,
    /** Whether "Continue in terminal" can open a tab here. */
    canOpenChildTerminal: !remote && isTauri(),
    rpc,
    hubSessions,
    telegramSession,
    setHubShare,
    dismissHubShareNote,
    extensions,
    keryxPath,
    onLoginChallenge,
    refreshTasks,
    /** A notice in the shown session's transcript. */
    notify: (level: "info" | "warn" | "error", text: string) => {
      const sessionId = live.current.reg.shown;
      if (sessionId) dispatch({ t: "notice", sessionId, level, text });
    },
    editQueued: (id: number, edit: QueueEdit) => {
      const sessionId = live.current.reg.shown;
      if (sessionId) dispatch({ t: "queueEdit", sessionId, id, edit });
    },
    removeQueued: (index: number) => {
      const sessionId = live.current.reg.shown;
      if (sessionId) dispatch({ t: "queueRemove", sessionId, index });
    },
    /** The queued prompt becomes the next one sent; a running turn is stopped, and the queue then sends it (as `/queue force N`). */
    forceQueued: (index: number) => {
      const sessionId = live.current.reg.shown;
      if (!sessionId) return;
      const conv = winRef.current.convs[sessionId];
      if (!conv?.queue[index]) return;
      dispatch({ t: "queueFront", sessionId, index });
      if (conv.busy || conv.remoteTurn || conv.childWake) interruptShown(false);
    },
    resumeQueue: () => {
      const sessionId = live.current.reg.shown;
      if (sessionId) dispatch({ t: "queuePause", sessionId, paused: false });
    },
    cancel,
    cancelSession,
    newSession,
    freshSession,
    loadSession,
    showHeldSession,
    ensureReviewConnection,
    releaseHold,
    reopen,
    setFlags,
    trashSession,
    workOnFlow,
    linkFlow,
    bindSubject,
    /** Whether `sessionId` is the session shown now (read live, not from the last render). */
    isShown: (sessionId: string) => live.current.reg.shown === sessionId,
    /** Bindings keryx has not stored yet, by session id. */
    pendingSubjects,
    setMode: (modeId: string) => {
      const sessionId = live.current.reg.shown;
      if (reservedFor(sessionId)) return Promise.resolve();
      if (sessionId) operatorConfigured.current.add(sessionId);
      return setMode(modeId);
    },
    raiseMode,
    setSessionMode,
    setSessionModel,
    setModel: (configId: string, value: string) => {
      const sessionId = live.current.reg.shown;
      if (reservedFor(sessionId)) return Promise.resolve();
      if (sessionId) operatorConfigured.current.add(sessionId);
      return setModel(configId, value);
    },
    restart,
    continueAnyway,
    answerPermission,
    answerAsk,
    projectTelegramQuestion,
    dismissFatal: () => setFatal(null),
    dismissBanner: (id: number) => dispatch({ t: "dismissBanner", id }),
  };
}
