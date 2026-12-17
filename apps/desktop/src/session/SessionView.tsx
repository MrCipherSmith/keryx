import { panelSessionScope } from "../panels/panelSessionScope";
import { Banner } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { lookupWithRetry } from "../lib/repoLookup";
import { BrandMark } from "../components/BrandMark";
import { createPortal } from "react-dom";
import { PlanCard } from "./PlanCard";
import { errMessage, formatTokens } from "../lib/format";
import { setPrefs, usePrefs, MOD } from "../lib/prefs";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import { Dialog, Kbd, Spinner } from "../components/ui";
import { Composer, type ComposerHandle } from "./Composer";
import { ActivityPanel } from "./ActivityPanel";
import { runningSubagents } from "./activity";
import { isTerminalBackedRuntime } from "./delegateTerminals";
import { focusDelegateRun } from "./delegateBus";
import { isRunning, supportsTasks } from "../acp/providers";
import { setActivityRunning, setChangedFiles, setCodeBranch, setSessionSideMeta, useSlot } from "../panels/sideSlots";
import { openSideGroup, useShownSide } from "../panels/sideGroups";
import { clearPicks, onPicksChange, pickLabel, picksBlock, picksOf, removePick } from "../panels/elementPicks";
import { useCheckoutStatus, type CheckoutStatus } from "./useCheckoutStatus";
import { gitHeadName, GitStatus } from "./GitStatus";
import { SessionInfoPanel } from "./SessionInfoPanel";
import { SessionSidebar } from "./SessionSidebar";
import { useNotViewed, useReportShownSession } from "./nextToCheck";
import { SubagentArchive } from "./SubagentArchive";
import { lastTurn, Transcript, type ReviewCardSlot, type TurnEnd } from "./Transcript";
import { TurnFooter } from "./TurnFooter";
import type { LocalAttachment } from "./chatImages";
import { textWithLineComments, type LineComment } from "./lineComments";
import { ChangesPanel } from "../panels/ChangesPanel";
import { AffectedColumn } from "../changes/AffectedColumn";
import { ReviewMode } from "../changes/ReviewMode";
import { openFileInSidePanel } from "../panels/openFileBus";
import { closeReview, closeReviewFor, openReview, openReviewAt, useReviewOpen, useReviewShortcuts } from "../changes/reviewOpen";
import { commentHandler, reattachHandler, type ReviewPlace } from "../changes/reviewDetach";
import { watchWorktreeChanges } from "../panels/useWorktreeRefresh";
import { userPromptContext, type UserPromptContext } from "./userPrompt";
import { COMMAND_METHOD, findCommand } from "../acp/commands";
import {
  commitChatAttachments,
  discardChatAttachment,
  gitRepository,
  onReviewComment,
  onReviewReattach,
  openPullRequest,
  projectFiles,
  reviewDetach,
  reviewCommentResult,
  reviewOwnerState,
  reviewTurnEnded,
  saveChatFile,
  saveChatImage,
} from "../platform/commands";
import { isTauri } from "../platform/backend";
import { browserOpen } from "../platform/panels";
import type { PrLinks } from "../components/prLinks";
import { lostText, type Usage } from "./reducer";
import { AskUserCard } from "./Approvals";
import { SideQuestionsPanel } from "./SideQuestionsPanel";
import { QueuePanel } from "./QueuePanel";
import { desktopReviewRequest, resolveMode, resolveModel, type UiActions } from "./commandRunner";
import { modelOption, type useAcpSession } from "./useAcpSession";
import type { ProjectGitHubAccount } from "../platform/githubAccounts";
import { reviewSessionTitle, type SessionReviewLink } from "../review/sessionReview";
import { useProjectLocation } from "../project/ProjectLocation";
import { ProjectGitHubAccountButton } from "../project/GitHubSettings";
import { TelegramSessionDialog } from "./TelegramSessionDialog";
import { TELEGRAM_SESSION } from "./telegramSession";
import { HubShareControl, HubShareNotice } from "./HubShareControl";
import { HubRestoreQuestion } from "./HubRestoreQuestion";
import { SessionSyncNotice, SessionSyncStatus } from "./SessionSyncStatus";
import { useVoice } from "./useVoice";
import { hasExtension, VOICE_RECAP } from "../acp/providers";

type Session = ReturnType<typeof useAcpSession>;

interface Props {
  s: Session;
  onDraftsChange?: (dirty: boolean) => void;
  cwd: string;
  projectName: string;
  host?: string;
  onGoFlows: () => void;
  onGoSettings: () => void;
  onTelegramSettings?: () => void;
  visible?: boolean;
  /** The side panel also stays visible on the other project tabs. */
  sidePanelVisible?: boolean;
  githubAccount?: ProjectGitHubAccount;
  onProjectSettings?: () => void;
  narrow: boolean;
  /** Finished review rounds, placed in the transcript where each round started. */
  reviewCards?: readonly ReviewCardSlot[];
  /** Review rounds that run or wait: pinned above the composer, like the plan card. */
  pinnedReviews?: ReactNode;
  /** Card keys of the pinned rounds, for the transcript to note where each started. */
  pinnedReviewKeys?: readonly string[];
  reviewLinks?: readonly SessionReviewLink[];
  /** Open the Providers dialog (`/connect`, `/search-provider`). */
  onRouting?: () => void;
  onProviders: (name: string, args: string) => void;
  /** Builds the code graph (the project's `gdgraph build` run) and says whether it succeeded; the review view's "Rebuild graph". */
  onRebuildGraph?: () => Promise<boolean>;
}

const SUGGESTIONS = [
  { icon: "file" as const, text: "Give me a short tour of this project: what it does and where the main entry points are." },
  { icon: "history" as const, text: "What changed in the last few commits, and is anything half-finished?" },
  { icon: "search" as const, text: "Find TODO and FIXME comments and group them by area." },
];

export const SessionView = forwardRef<ComposerHandle, Props>(function SessionView({ s, cwd, host, projectName, onGoFlows, onGoSettings, onTelegramSettings, visible = true, sidePanelVisible = true, githubAccount, onProjectSettings, narrow, onProviders, onRouting, reviewCards, pinnedReviews, pinnedReviewKeys, reviewLinks, onDraftsChange, onRebuildGraph }, composerRef) {
  const { state } = s;
  const { chooseFolder, identity } = useProjectLocation();
  // The one place the shown session is reported to the host (R8): it clears that session's "Not viewed" mark.
  useReportShownSession(visible, state.sessionId);
  const notViewed = useNotViewed(identity ?? cwd);
  const reviewBySession = useMemo(() => new Map((reviewLinks ?? []).map(link => [link.sessionId, link])), [reviewLinks]);
  const prefs = usePrefs();
  const sidebarOpen = prefs.sessionSidebar && !narrow;
  // The sidebar floats over the conversation when it is not docked: opened by the Sessions button
  // ("pinned", stays until dismissed) or by the pointer reaching the window's left edge ("hover",
  // closes when the pointer leaves it), as the Claude app does.
  const [floating, setFloating] = useState<"pinned" | "hover" | null>(null);
  const narrowSidebar = floating !== null;
  const setNarrowSidebar = useCallback((open: boolean) => setFloating(open ? "pinned" : null), []);
  // Pin in the floating sidebar docks it again. The floating copy unmounts with its Pin button, so focus
  // moves to the docked sidebar's Hide button, which takes that button's place.
  const dockSidebar = useCallback(() => {
    setFloating(null);
    setPrefs({ sessionSidebar: true });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".session-sidebar .sidebar-dock-toggle")?.focus());
  }, []);
  // Session group panes: Agents keeps which subagent is open; the shown group and sub-tab are the side panel's own,
  // resolved once for both (a remembered Tasks or Schedules this session lacks shows Overview).
  const [subagentId, setSubagentId] = useState<string | null>(null);
  const side = useShownSide();
  const sessionGroupOpen = side.group === "session";
  const sessionSub = side.session;
  const codeGroupOpen = side.group === "code";
  const codeSub = side.code;
  const openAgents = useCallback(() => openSideGroup("session", "agents"), []);
  const overviewSlot = useSlot("session:overview");
  const agentsSlot = useSlot("session:agents");
  const tasksSlot = useSlot("session:tasks");
  const schedulesSlot = useSlot("session:schedules");
  const activitySlot =
    sessionSub === "agents" ? agentsSlot : sessionSub === "tasks" ? tasksSlot : sessionSub === "schedules" ? schedulesSlot : null;
  const checkoutEnabled =
    visible ||
    (sidePanelVisible &&
      ((sessionGroupOpen && sessionSub === "overview") || (codeGroupOpen && (codeSub === "changes" || codeSub === "files"))));
  const checkout = useCheckoutStatus(identity || cwd, cwd, checkoutEnabled);
  const changesSlot = useSlot("code:changes");
  // The review view (spec §5.1) replaces the transcript while open. The transcript stays mounted (hidden), so its scroll
  // position and the composer's draft survive: the scroll is remembered here because a hidden box loses its offset.
  const review = useReviewOpen(cwd);
  useReviewShortcuts(cwd, visible);
  // "Reattach" in a detached review window (R9) reopens the view here at the same base, file and change.
  useEffect(() => {
    const off = onReviewReattach(reattachHandler(cwd, openReviewAt));
    return () => void off.then((unlisten) => unlisten()).catch(() => {});
  }, [cwd]);
  const transcriptBox = useRef<HTMLDivElement>(null);
  const scrollKey = state.sessionId ?? "";
  const savedScroll = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    if (review.open) return;
    const el = transcriptBox.current?.querySelector<HTMLElement>(".transcript");
    const at = savedScroll.current.get(scrollKey);
    if (el && at !== undefined) el.scrollTop = at;
  }, [review.open, scrollKey]);
  // Another session is shown (a click in the sidebar, ⌘J): the review of the old one does not cover its transcript.
  const shownSession = useRef(state.sessionId);
  useEffect(() => {
    const before = shownSession.current;
    shownSession.current = state.sessionId;
    // A new session getting its id (null to an id) is the same conversation.
    if (before !== null && before !== state.sessionId) closeReviewFor(cwd);
  }, [state.sessionId, cwd]);
  const sessionControls = useSlot("sessionControls");
  const [telegramDialog, setTelegramDialog] = useState<string | null>(null);
  // Layout effect so a portaled Telegram dialog cannot paint over Settings for a frame after leaving the session view.
  useLayoutEffect(() => { setTelegramDialog(null); }, [state.sessionId, visible]);
  // A sidebar click on another session's subagent loads that session first; the panel opens on it once it is shown.
  const pendingSubagent = useRef<{ sessionId: string; id: string } | null>(null);
  useEffect(() => {
    const p = pendingSubagent.current;
    if (p && p.sessionId === state.sessionId) {
      pendingSubagent.current = null;
      setSubagentId(p.id);
      openAgents();
    } else setSubagentId(null);
  }, [state.sessionId, openAgents]);
  const continueChild = s.continueChildInTerminal;
  const activityApi = useMemo(() => ({
    request: s.rpc,
    extensions: s.extensions,
    ...(s.canOpenChildTerminal ? { continueInTerminal: continueChild } : {}),
  }), [s.rpc, s.extensions, s.canOpenChildTerminal, continueChild]);
  const activityRunning = runningSubagents(state.subagents) + state.tasks.filter(isRunning).length;
  useEffect(() => {
    setActivityRunning(activityRunning);
    return () => setActivityRunning(0);
  }, [activityRunning]);
  useEffect(() => {
    setChangedFiles(checkout.git?.changed ?? 0);
  }, [checkout.git?.changed]);
  // The Code group header names the checkout from the same read as the footer's GitStatus (§7.1).
  const headName = gitHeadName(checkout.git);
  useEffect(() => {
    setCodeBranch(headName);
  }, [headName]);
  useEffect(() => {
    const title =
      state.title?.trim() ||
      state.sessions.find((x) => x.sessionId === state.sessionId)?.title?.trim() ||
      state.sessionId;
    setSessionSideMeta({
      sessionId: state.sessionId,
      title: title ?? null,
      supportsTasks: supportsTasks(s.extensions),
      supportsSchedules: s.extensions.includes(COMMAND_METHOD),
    });
    return () => setSessionSideMeta({ sessionId: null, title: null, supportsTasks: false, supportsSchedules: false });
  }, [state.sessionId, state.title, state.sessions, s.extensions]);
  // A subagent's entry opens Session · Agents; a terminal-backed child also focuses its terminal tab.
  const showSubagent = useCallback(
    (id: string) => {
      setSubagentId(id);
      openAgents();
      const agent = state.subagents.find((s) => s.id === id);
      if (agent && isTerminalBackedRuntime(agent.runtime)) focusDelegateRun(id);
    },
    [openAgents, state.subagents],
  );
  const refreshTasks = useCallback(() => {
    if (state.sessionId) void s.refreshTasks(state.sessionId);
  }, [s, state.sessionId]);
  const ready = state.phase === "ready" && state.sessionId !== null && state.held;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const incompatible = s.fatal?.kind === "incompatible" || s.fatal?.kind === "noShell";

  const disabledReason =
    incompatible
      ? "This keryx is not compatible with the app."
      : state.phase === "starting"
      ? "Starting keryx…"
      : state.phase === "exited"
        ? "keryx is not running. Restart it to continue."
        : state.replaying
            ? "Loading session…"
            : !state.sessionId
              ? state.opening
                ? "Opening a session…"
                : "No session. Start a new one to continue."
              : !state.held
                ? `${lostText(state.lostReason)}. Reopen it to continue.`
                : null;

  const fill = (text: string) => {
    const handle = composerRef && typeof composerRef !== "function" ? composerRef.current : null;
    handle?.setText(text);
  };

  const handle = () => (composerRef && typeof composerRef !== "function" ? composerRef.current : null);
  const focusSessions = useCallback(() => {
    if (narrow) setNarrowSidebar(true);
    else if (!prefs.sessionSidebar) setPrefs({ sessionSidebar: true });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".session-sidebar .session-item.is-current, .session-sidebar .session-item")?.focus());
  }, [narrow, prefs.sessionSidebar]);

  // One confirmation at a time: a command answered with a draft to confirm (`confirmAction`).
  const [ask, setAsk] = useState<{ label: string; confirm: string; resolve: (yes: boolean) => void } | null>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const confirm = useCallback(
    (q: { label: string; confirm: string }) =>
      new Promise<boolean>((resolve) => {
        askRef.current?.resolve(false);
        setAsk({ ...q, resolve });
      }),
    [],
  );
  const answer = (yes: boolean) => {
    askRef.current?.resolve(yes);
    setAsk(null);
  };

  const ui: UiActions = {
    confirm,
    focusSessions,
    openProviders: onProviders,
    openRouting: onRouting,
    mode: (arg) => {
      if (!arg) return handle()?.openMenu("mode");
      const id = resolveMode(state.modes, arg);
      if (id) void s.setMode(id);
      else s.notify("warn", `No mode named "${arg}". Modes: ${(state.modes?.availableModes ?? []).map((m) => m.id).join(", ")}.`);
    },
    model: (arg) => {
      const option = modelOption(state.configOptions);
      if (!arg) return handle()?.openMenu("model");
      const value = resolveModel(option, arg);
      if (option && value) void s.setModel(option.id, value);
      else s.notify("warn", `No model named "${arg}".`);
    },
  };
  const run = (line: string, opts: { display?: string; replaceId?: number } = {}) => s.runCommand(line, ui, opts);
  const toast = useToast();
  // "Detach" moves the review view to a window of its own (R9); it stays here when the window could not open.
  const detaching = useRef(false);
  const detachReview = (place: ReviewPlace) => {
    if (detaching.current) return;
    detaching.current = true;
    reviewDetach(place, readyRef.current)
      .then(
        () => {
          closeReview();
          // The session may have started or stopped taking comments while the window opened: tell it again.
          void reviewOwnerState(readyRef.current).catch(() => {});
        },
        (e) => toast({ level: "error", title: "Could not detach the review", body: errMessage(e) }),
      )
      .finally(() => { detaching.current = false; });
  };
  // The detached review window stays linked to this view: it learns whether the session takes line comments, its
  // comments land in the composer as the view's own do, and a turn that ends here re-reads it.
  useEffect(() => {
    if (isTauri()) void reviewOwnerState(ready).catch(() => {});
  }, [ready]);
  const addForwardedComment = useRef((_: LineComment, __: string | null): boolean => false);
  addForwardedComment.current = (c: LineComment, id: string | null) => {
    const added = handle()?.addLineComment(c) ?? false;
    // The detached window keeps the comment's text until it hears this; the id tells it which comment this answers.
    void reviewCommentResult(added, added ? null : "The session cannot take a comment now.", id).catch(() => {});
    if (!added) toast({ level: "error", title: "Could not add the review comment", body: "The session cannot take a comment now." });
    return added;
  };
  useEffect(() => {
    // A comment sent again under the id of one already added is answered "added" again, not added twice.
    const off = onReviewComment(
      commentHandler(
        cwd,
        (c, id) => addForwardedComment.current(c, id),
        (id) => void reviewCommentResult(true, null, id).catch(() => {}),
      ),
    );
    return () => void off.then((unlisten) => unlisten()).catch(() => {});
  }, [cwd]);
  useEffect(() => {
    if (!isTauri()) return;
    return watchWorktreeChanges(cwd, () => void reviewTurnEnded().catch(() => {}));
  }, [cwd]);
  const voice = useVoice({
    onText: (text) => handle()?.insertText(text),
    onNotice: (level, title, body) => toast({ level, title, ...(body ? { body } : {}) }),
  });
  // What is read is a recap the session's own model writes, where this keryx can make one.
  const rpc = s.rpc;
  const canRecap = hasExtension(s.extensions, VOICE_RECAP);
  // Each turn's recap, once written: shown under the turn, and read again without asking the model twice.
  const [recaps, setRecaps] = useState<ReadonlyMap<string, string>>(() => new Map());
  const recapKey = (sessionId: string, turnKey: number) => `${sessionId}:${turnKey}`;
  const recapOf = (sessionId: string | null, turnKey?: number) => {
    if (!canRecap || !sessionId) return undefined;
    const key = turnKey === undefined ? null : recapKey(sessionId, turnKey);
    return (text: string) => {
      const known = key ? recaps.get(key) : undefined;
      if (known) return Promise.resolve(known);
      return rpc<{ recap: string }>(VOICE_RECAP, { sessionId, text }, 60_000).then((r) => {
        if (key && r.recap.trim()) setRecaps((m) => new Map(m).set(key, r.recap.trim()));
        return r.recap;
      });
    };
  };
  const speakTurn = (t: TurnEnd) => {
    if (t.reply) voice.speak(t.reply, recapOf(state.sessionId, t.key), t.key);
  };
  // With "read replies aloud" on, a turn that ends in the session on screen is read at once; otherwise each turn's
  // row has a button. Switching sessions or replaying one is not a turn ending.
  const turn = useRef({ sessionId: state.sessionId, busy: state.busy });
  useEffect(() => {
    const before = turn.current;
    turn.current = { sessionId: state.sessionId, busy: state.busy };
    if (before.sessionId !== state.sessionId || !before.busy || state.busy || state.replaying) return;
    if (!prefs.speakReplies || !voice.status?.speech) return;
    const last = lastTurn(state.items);
    if (last) speakTurn(last);
  }, [state.sessionId, state.busy]);
  // Turning it on reads the reply already on screen: the button answers at once, not at the next turn's end.
  const toggleSpeakReplies = () => {
    const on = !prefs.speakReplies;
    setPrefs({ speakReplies: on });
    const last = on && !state.busy ? lastTurn(state.items) : null;
    if (last) speakTurn(last);
  };
  const renderTurnEnd = (t: TurnEnd) => {
    const playing = voice.speakingKey === t.key;
    const recap = state.sessionId ? recaps.get(recapKey(state.sessionId, t.key)) : undefined;
    return (
      <TurnFooter
        key={`turn-end-${t.key}`}
        reply={t.reply}
        usage={t.openerId === null ? undefined : state.turnUsage?.[t.openerId]}
        recap={recap}
        voice={voice.status?.speech ? {
          state: playing ? (voice.recapping ? "preparing" : "playing") : "idle",
          onPlay: () => speakTurn(t),
          onStop: voice.stopSpeaking,
        } : undefined}
      />
    );
  };
  const [repo, setRepo] = useState<{ cwd: string; name: string | null } | null>(null);
  // Only a real answer is remembered: a rejection (for example "busy") is retried with jitter and, if it never
  // succeeds, the repository simply stays unknown rather than being cached as "no GitHub remote".
  useEffect(() => lookupWithRetry(() => gitRepository(cwd), (name) => setRepo({ cwd, name })), [cwd]);
  const prLinks = useMemo<PrLinks>(() => ({
    repository: repo?.cwd === cwd ? repo.name ?? undefined : undefined,
    openExternal: (url) => void openPullRequest(url).catch((e) =>
      toast({ level: "error", title: "Could not open pull request", body: errMessage(e) })),
    openInternal: isTauri() ? (url) => {
      openSideGroup("browser");
      void browserOpen(cwd, url, panelSessionScope(state.sessionId)).catch((e) =>
        toast({ level: "error", title: "Could not open Keryx Browser", body: errMessage(e) }));
    } : undefined,
  }), [cwd, repo, toast, state.sessionId]);
  // Page elements picked in the browser panel go out with the next message (not with a command line).
  const picks = useSyncExternalStore(onPicksChange, () => picksOf(cwd, state.sessionId));
  const attachments = useMemo(() => picks.map((p) => ({ key: p.key, label: pickLabel(p), title: `${p.selector}\n${p.url}` })), [picks]);
  const send = async (text: string, imagePaths: readonly string[], local: readonly LocalAttachment[], lineComments: readonly LineComment[] = []) => {
    const hasLocal = imagePaths.length > 0 || local.length > 0 || lineComments.length > 0;
    // An unrecognized slash line never sends and never clears staged page picks.
    const reviewRequest = desktopReviewRequest(text);
    if ((text.startsWith("/") || reviewRequest) && !hasLocal) return run(text);
    const command = findCommand(state.commands, text);
    if ((command || reviewRequest) && hasLocal) {
      toast({ level: "info", title: "Commands cannot carry attachments", body: "Remove the attachments or send a normal chat message." });
      return false;
    }
    if (!picks.length && !hasLocal) return run(text);
    // The picks travel as their own block, marked untrusted, never as the user's text. While a turn
    // runs this returns false and the draft and picks stay for the next send.
    const sent = picks;
    // Line comments are plain text of the message itself: no resource block, nothing marked untrusted.
    const context = userPromptContext(imagePaths, local, sent.length ? { count: sent.length, block: picksBlock(sent) } : undefined);
    const ok = s.sendPrompt(textWithLineComments(text, lineComments), undefined, context, true);
    if (ok && sent.length) clearPicks(cwd, sent, state.sessionId);
    else if (!ok && state.busy) toast({ level: "info", title: "Attachments wait for this turn", body: "Send again when keryx finishes; your draft is kept." });
    return ok;
  };

  const pendingAsk = s.asks[0];
  const inlineAsk = visible && !s.fatal && s.permissions.length === 0 && pendingAsk?.req._meta?.keryx?.irreversible !== true
    ? pendingAsk : undefined;
  const sendPrompt = s.sendPrompt;
  const editMessage = useCallback(
    (text: string, context?: UserPromptContext, replaces?: number) => {
      const ok = sendPrompt(text, undefined, context, true, replaces);
      if (!ok) toast({ level: "error", title: "Could not send the edited message" });
      else {
        // After the row's own focus handling has run (it returns focus to its Edit button), the composer takes it.
        const composer = composerRef && typeof composerRef !== "function" ? composerRef : null;
        requestAnimationFrame(() => composer?.current?.focus());
      }
      return ok;
    },
    [sendPrompt, toast, composerRef],
  );

  const empty = (
    <div className="session-empty">
      <BrandMark className="session-empty-mark" />
      <h1>What should we work on in {projectName}?</h1>
      <p>keryx reads the project, runs tools with your approval, and keeps sessions you can come back to.</p>
      <div className="suggestions">
        {SUGGESTIONS.map((sg) => (
          <button key={sg.text} className="suggestion" onClick={() => fill(sg.text)} disabled={!ready}>
            <Icon name={sg.icon} size={15} />
            <span>{sg.text}</span>
          </button>
        ))}
        <button className="suggestion" onClick={onGoFlows}>
          <Icon name="board" size={15} />
          <span>Pick up a flow from the board</span>
        </button>
      </div>
      <div className="shortcut-row">
        <span>
          <Kbd>{MOD}K</Kbd> commands
        </span>
        <span>
          <Kbd>{MOD}N</Kbd> new session
        </span>
        <span>
          <Kbd>/</Kbd> slash commands
        </span>
      </div>
    </div>
  );

  const showSessions = useRef<HTMLButtonElement>(null);
  const [archive, setArchive] = useState<{ cwd: string; id: string; title: string; terminalRunId?: string } | null>(null);
  useEffect(() => setArchive(null), [cwd]);
  useEffect(() => {
    // Wait for the owning session to be committed and published to the side panel. A held
    // session can finish loadSession before React has committed its selection.
    if (archive?.cwd !== cwd || archive.id !== state.sessionId || !archive.terminalRunId) return;
    const focused = focusDelegateRun(archive.terminalRunId);
    setArchive((current) => current === archive ? (focused ? null : { ...archive, terminalRunId: undefined }) : current);
  }, [archive, cwd, state.sessionId]);
  async function openArchivedTerminal(runId: string) {
    const target = archive;
    if (!target || (target.id !== state.sessionId && !(await s.loadSession(target.id)))) return;
    setArchive((current) => current === target ? { ...target, terminalRunId: runId } : current);
  }
  function openArchive(id: string, title: string) {
    // Its row disappears with the floating sidebar. Give the dialog a mounted focus return target.
    if (!sidebarOpen) showSessions.current?.focus();
    setArchive({ cwd, id, title });
    setNarrowSidebar(false);
    if (!s.marks[id]?.held) void s.loadSession(id);
  }
  const sidebar = (
    <SessionSidebar
      sessions={state.sessions.map(session => {
        const title = reviewSessionTitle(session.title, reviewBySession.get(session.sessionId));
        return title === session.title ? session : { ...session, title };
      })}
      marks={Object.fromEntries(Object.entries(s.marks).map(([sessionId, mark]) => {
        const title = reviewSessionTitle(mark.title, reviewBySession.get(sessionId)) ?? mark.title;
        return [sessionId, title === mark.title ? mark : { ...mark, title }];
      }))}
      loadingIds={state.loadingIds}
      currentId={state.sessionId}
      ready={state.phase === "ready" && !incompatible}
      canOrganize={state.canOrganize}
      hub={s.hubSessions}
      notViewed={notViewed}
      onNew={() => void s.newSession()}
      onLoad={(id) => {
        setNarrowSidebar(false);
        void s.loadSession(id);
      }}
      onOpenArchive={openArchive}
      onShowSubagent={(sessionId, id) => {
        setNarrowSidebar(false);
        if (sessionId === state.sessionId) showSubagent(id);
        else {
          pendingSubagent.current = { sessionId, id };
          void s.loadSession(sessionId);
        }
      }}
      onCollapse={() => (sidebarOpen ? setPrefs({ sessionSidebar: false }) : setNarrowSidebar(false))}
      onPin={!sidebarOpen && !narrow ? dockSidebar : undefined}
      resizable={sidebarOpen}
      onSetFlags={(id, change) => void s.setFlags(id, change)}
      onTrash={s.trashSession}
    />
  );

  return (
    <div
      className={`session-view${sidebarOpen ? " with-sidebar" : ""}${narrow ? " is-narrow" : ""}`}
      style={{ "--sidebar-w": `${prefs.sessionSidebarWidth}px` } as React.CSSProperties}>
      {archive?.cwd === cwd && <SubagentArchive key={archive.id} title={archive.title}
        subagents={s.marks[archive.id]?.subagents ?? []} loading={state.loadingIds.includes(archive.id)}
        unavailable={!s.marks[archive.id]?.held} onRetry={() => void s.loadSession(archive.id)}
        onOpenTerminal={(runId) => void openArchivedTerminal(runId)} onClose={() => setArchive(null)} />}
      {sidebarOpen ? sidebar : null}
      {!sidebarOpen && floating === null ? (
        <div className="sidebar-hover-zone" aria-hidden="true" onMouseEnter={() => setFloating("hover")} />
      ) : null}
      {!sidebarOpen && narrowSidebar ? (
        <div
          className={`sidebar-float${floating === "hover" ? " is-hover" : ""}`}
          onMouseDown={(e) => e.target === e.currentTarget && setNarrowSidebar(false)}
        >
          <div className="sidebar-float-panel" onMouseLeave={() => floating === "hover" && setFloating(null)}>
            {sidebar}
          </div>
        </div>
      ) : null}
      <section className="session-main" aria-label={host ? "Remote conversation" : "Conversation"}>
        {sessionControls && createPortal(<>
          {!sidebarOpen ? (
            <IconButton className="titlebar-toggle" onClick={() => (narrow ? setNarrowSidebar(true) : (setFloating(null), setPrefs({ sessionSidebar: true })))}
              ref={showSessions}
              label="Show sessions"
              title="Show sessions"
>
              <Icon name="list" size={15} />
            </IconButton>
          ) : null}
          {visible && !host && isTauri() && ready ? (
            <IconButton className="titlebar-toggle" label="Telegram session"
              title={state.telegram?.state === "active" ? "Telegram session connected" : "Telegram session"}
              onClick={() => setTelegramDialog(state.sessionId)}>
              <Icon name="telegram" size={15} />
            </IconButton>
          ) : null}
          {visible && !host && ready ? <HubShareControl s={s} /> : null}
          {visible && !host && ready ? <SessionSyncStatus s={s} /> : null}
        </>, sessionControls)}
        {/* Not in the sidebar: the restore asks after its download, when the sidebar may be off screen. Drawn
            wherever the sidebar's From Hub group can be, a remote host's window included: a row chosen there asks too. */}
        {visible ? <HubRestoreQuestion store={s.hubSessions.store} /> : null}
        {visible && ready && telegramDialog !== null && telegramDialog === state.sessionId && (
          <TelegramSessionDialog key={telegramDialog} supported={s.extensions.includes(TELEGRAM_SESSION)} attachment={state.telegram}
            onControl={(operation, name) => s.telegramSession(telegramDialog, operation, name)}
            onClose={() => setTelegramDialog(null)}
            // Dialog calls onClose before onSettings; still clear here so a direct onSettings path cannot stick.
            onSettings={() => { setTelegramDialog(null); (onTelegramSettings ?? onGoSettings)(); }} />
        )}

        {state.banners.length > 0 ? (
          <div className="session-banners">
            {state.banners.map((b) => (
              <Banner key={b.id} className={`tone-${b.level === "error" ? "danger" : b.level === "warn" ? "warn" : "neutral"}`}>
                <Icon name={b.level === "info" ? "info" : "alert"} size={14} />
                <span>{b.text}</span>
                <IconButton size="sm" onClick={() => s.dismissBanner(b.id)} label="Dismiss" title="Dismiss">
                  <Icon name="x" size={12} />
                </IconButton>
              </Banner>
            ))}
          </div>
        ) : null}
        {!host && ready ? <HubShareNotice s={s} /> : null}
        {!host && ready ? <SessionSyncNotice s={s} /> : null}
        {state.phase === "exited" ? <ExitBanner host={host} exit={state.exit} onRestart={s.restart} /> : null}
        {state.interrupted && !state.pendingIssuePreparation && (
          <div className="session-banners">
            <Banner tone="warn" role="status">
              <Icon name="alert" size={14} />
              <span><strong>Interrupted.</strong> You can continue from the saved conversation.</span>
            </Banner>
          </div>
        )}
        {ready && state.sessionId && !state.busy && state.pendingIssuePreparation ? (
          <div className="session-banners">
            <Banner tone="warn" role="status">
              <Icon name="alert" size={14} />
              <span>Flow preparation stopped before it was ready. Continue from the saved work and review any new permission requests.</span>
              <Button size="sm" variant="primary" onClick={() => state.sessionId && s.resumeIssuePreparation(state.sessionId)}>Resume preparation</Button>
            </Banner>
          </div>
        ) : null}
        {state.phase === "ready" && state.sessionId && !state.held && !state.loadingIds.includes(state.sessionId) ? (
          <div className="session-banners">
            <Banner tone="neutral">
              <Icon name="info" size={14} />
              <span>{lostText(state.lostReason)}. What you see is its last state.</span>
              <Button size="sm" variant="primary" onClick={s.reopen}>
                <Icon name="refresh" size={13} /> Reopen
              </Button>
            </Banner>
          </div>
        ) : null}
        {s.fatal && s.fatal.kind !== "leased" ? (
          <div className="session-banners">
            <Banner tone="warn" role="alert">
              <Icon name="alert" size={14} />
              <span>
                {s.fatal.kind === "incompatible"
                  ? `This keryx (${s.fatal.found}) is older than the ${s.fatal.required} the app needs.`
                  : s.fatal.reason === "no-profile"
                    ? "This keryx has no shell profile, which the app runs on."
                    : "This keryx closes a session whenever another one opens, so the app cannot use it."}{" "}
                {host ? `Update Keryx on ${host}, then reconnect.` : "Choose another keryx to continue."}
              </span>
              {!host && <Button size="sm" onClick={onGoSettings}>Choose keryx</Button>}
              <Button size="sm" variant="primary" onClick={s.restart}>
                <Icon name="refresh" size={13} /> Restart
              </Button>
            </Banner>
          </div>
        ) : null}
        {state.phase === "starting" && !incompatible ? (
          <div className="session-banners">
            <Banner tone="neutral">
              <Spinner size={13} />
              <span>{host ? `Connecting to ${projectName} on ${host}…` : `Starting keryx in ${projectName}…`}</span>
            </Banner>
          </div>
        ) : null}

        {/* Keyed by session: item ids restart in every session, so rows must not carry state across. */}
        <div
          ref={transcriptBox}
          style={{ display: review.open ? "none" : "contents" }}
          onScrollCapture={(e) => {
            if (!review.open && e.target instanceof HTMLElement && e.target.classList.contains("transcript")) savedScroll.current.set(scrollKey, e.target.scrollTop);
          }}
        >
        <Transcript
          key={state.sessionId ?? ""}
          hideLocalAttachments={!!host}
          sessionId={state.sessionId}
          items={state.items}
          busy={state.busy}
          reviewCards={reviewCards}
          pinnedReviewKeys={pinnedReviewKeys}
          onRunCommand={(line, o) => run(line, o)}
          prLinks={prLinks}
          onEditMessage={disabledReason === null && !state.busy ? editMessage : undefined}
          editBlocked={state.busy ? "keryx is working — you can edit and resend when it finishes" : disabledReason ?? undefined}
          subagents={state.subagents}
          onShowSubagent={showSubagent}
          replaying={state.replaying || (state.sessionId === null && state.opening)}
          empty={state.phase === "ready" ? empty : null}
          renderTurnEnd={renderTurnEnd}
        />
        </div>
        {review.open ? (
          <ReviewMode
            key={review.seq}
            cwd={cwd}
            initialPath={review.path}
            initialBase={review.baseKind}
            initialCursor={review.hunkPosition}
            openKey={review.req}
            visible={visible}
            onDetach={isTauri() ? detachReview : undefined}
            onClose={closeReview}
            canComment={ready}
            onComment={(c) => handle()?.addLineComment(c) ?? false}
            ask={{ turnRunning: s.canAskSide, busy: state.busy, askSide: s.askSide, sendPrompt: (text) => s.sendPrompt(text, undefined, undefined, true), sideEntries: s.sideQuestions }}
            renderAffected={(ctx) => <AffectedColumn ctx={ctx} onOpenFile={openFileInSidePanel} {...(onRebuildGraph ? { onRebuildGraph } : {})} />}
          />
        ) : null}

        <div className="composer-dock">
          {pinnedReviews}
          {state.plan.length > 0 ? <PlanCard plan={state.plan} updatedAt={state.planUpdatedAt} turnStartedAt={state.turnStartedAt} busy={state.busy} /> : null}
          <QueuePanel
            queue={state.queue}
            busy={state.busy}
            paused={state.queuePaused}
            onResume={s.resumeQueue}
            onForce={s.forceQueued}
            onRemove={s.removeQueued}
            {...(s.canAskSide ? { onSide: s.sideQueued } : {})}
            onEdit={s.editQueued}
          />
          <SideQuestionsPanel key={state.sessionId} entries={s.sideQuestions} onDismiss={s.dismissSide} />
          {inlineAsk ? <AskUserCard key={inlineAsk.id} pending={inlineAsk} queued={s.asks.length - 1}
            onAnswer={s.answerAsk} onSendToTelegram={s.projectTelegramQuestion} /> : null}
          <Composer
            ref={composerRef}
            projectIdentity={identity}
            onDraftsChange={onDraftsChange}
            sessionId={state.sessionId}
            busy={state.busy}
            disabledReason={disabledReason}
            commands={state.commands}
            modes={state.modes}
            model={modelOption(state.configOptions)}
            sendKey={prefs.sendKey}
            onSend={send}
            {...(s.canAskSide ? { onSide: s.askSide } : {})}
            saveImage={host ? undefined : saveChatImage}
            saveFile={host ? undefined : saveChatFile}
            discardFile={discardChatAttachment}
            onAttachmentsSent={host ? undefined : (paths) => void commitChatAttachments([...paths]).catch(() =>
              toast({ level: "error", title: "Attachments may not be kept", body: "Sent files could not be saved for later; previews may disappear after you close this window." }))}
            pickAttachmentFolder={() => chooseFolder("Add folder to message")}
            searchFiles={(q) => projectFiles(cwd, q).then((r) => r.files.slice(0, 200))}
            attachments={attachments}
            onRemoveAttachment={(key) => removePick(cwd, key, state.sessionId)}
            onStop={s.cancel}
            onMode={(id) => void s.setMode(id)}
            onModel={(c, v) => void s.setModel(c, v)}
            onProviders={() => onProviders("connect", "")}
            usage={state.usage}
            onCompact={() => void run("/compact")}
            onDetails={() => openSideGroup("session", "overview")}
            voice={voice.status ? {
              ...(voice.status.dictation ? { dictation: { state: voice.dictation, seconds: voice.seconds, onToggle: voice.toggleDictation } } : {}),
              ...(voice.status.speech ? { speech: { enabled: prefs.speakReplies, speaking: voice.speaking, preparing: voice.recapping, onToggle: toggleSpeakReplies, onStop: voice.stopSpeaking } } : {}),
            } : undefined}
          />
          <UsageFooter githubAccount={githubAccount} onAccountClick={onProjectSettings} usage={state.usage} checkout={checkout} />
        </div>
      </section>
      {ask ? (
        <Dialog
          title="Confirm"
          icon="alert"
          tone="warn"
          onClose={() => answer(false)}
          footer={
            <>
              <Button onClick={() => answer(false)}>
                Cancel
              </Button>
              <Button variant="primary" data-autofocus onClick={() => answer(true)}>
                {ask.label}
              </Button>
            </>
          }
        >
          <pre className="out-pre command-out">{ask.confirm}</pre>
        </Dialog>
      ) : null}
      {sessionGroupOpen && sessionSub !== "overview" && activitySlot && state.sessionId
        ? createPortal(
            <ActivityPanel
              sessionId={state.sessionId}
              subagents={state.subagents}
              tasks={state.tasks}
              api={activityApi}
              tab={sessionSub}
              subagentId={subagentId}
              onSubagent={setSubagentId}
              onRefreshTasks={refreshTasks}
            />,
            activitySlot,
          )
        : null}
      {codeGroupOpen && codeSub === "changes" && changesSlot
        ? createPortal(
            <ChangesPanel cwd={cwd} visible={sidePanelVisible} canComment={ready} onComment={(c) => handle()?.addLineComment(c) ?? false} onReview={(path) => openReview(cwd, path)} />,
            changesSlot,
          )
        : null}
      {sessionGroupOpen && sessionSub === "overview" && overviewSlot
        ? createPortal(
            <SessionInfoPanel
              git={checkout.git}
              gitRefreshing={checkout.refreshing}
              state={state}
              permissions={s.permissions}
              asks={s.asks}
              onShowSubagent={showSubagent}
              cwd={cwd}
              projectName={projectName}
              host={host}
            />,
            overviewSlot,
          )
        : null}
    </div>
  );
});

function ExitBanner({ host, exit, onRestart }: { host?: string; exit: { code: number | null; stderrTail: string } | null; onRestart: () => void }) {
  const [open, setOpen] = useState(false);
  const tail = exit?.stderrTail.trim() ?? "";
  return (
    <div className="session-banners">
      <div className="exit-banner" role="alert">
        <div className="exit-row">
          <Icon name="alert" size={15} />
          <span className="exit-text">
            <strong>{host ? `Disconnected from ${host}` : "keryx stopped"}</strong>
            {exit?.code != null ? <> with exit code {exit.code}</> : null}. Your sessions are saved.
          </span>
          {tail ? (
            <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide output" : "Show output"}
            </Button>
          ) : null}
          <Button size="sm" variant="primary" onClick={onRestart}>
            <Icon name="refresh" size={13} /> {host ? "Reconnect" : "Restart"}
          </Button>
        </div>
        {open && tail ? <pre className="exit-tail">{tail.split("\n").slice(-30).join("\n")}</pre> : null}
      </div>
    </div>
  );
}

function pairText(p: { inputTokens: number; outputTokens: number }): string {
  return `${formatTokens(p.inputTokens)} in · ${formatTokens(p.outputTokens)} out`;
}

function UsageFooter({ usage, checkout, githubAccount, onAccountClick }: {
  usage: Usage | null; checkout: CheckoutStatus;
  githubAccount?: ProjectGitHubAccount; onAccountClick?: () => void;
}) {
  const ctx = usage && usage.size > 0 ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : null;
  const turnTitle = usage?.turn ? `This turn: ${pairText(usage.turn)}` : undefined;
  return (
    <div className="usage-footer">
      {usage && ctx !== null ? (
        <span className="usage-ctx" title={`Last model call used ${formatTokens(usage.used)} of a ${formatTokens(usage.size)} token context window`}>
          <span className="usage-meter" aria-hidden>
            <span style={{ width: `${ctx}%` }} />
          </span>
          {ctx}% context
        </span>
      ) : null}
      {usage && (usage.session ? <span title={turnTitle}>Session {pairText(usage.session)}</span> : <span title={turnTitle}>{formatTokens(usage.used)} tokens last call</span>)}
      {usage?.cost ? (
        <span>
          {usage.cost.amount.toFixed(4)} {usage.cost.currency}
        </span>
      ) : null}
      <GitStatus {...checkout} />
      {githubAccount && <ProjectGitHubAccountButton account={githubAccount} onOpen={onAccountClick} />}
    </div>
  );
}
