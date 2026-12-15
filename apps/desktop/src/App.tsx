import { Button } from "./components/Button";
import { reviewStateId } from "../../../src/review/review-state-id";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { DeskRevision, DeskRun, DeskRunKey, DeskRunSnapshot } from "../../../src/review/desk-run-types";
import { SESSION_AUTO_REVIEW_METHOD, SESSION_REVIEWS_METHOD, type AutoReviewAction, type AutoReviewBinding, type AutoReviewStatus, type SessionReviewSummary } from "../../../src/acp/session-reviews-contract";
import type { DeskReviewOptions } from "../../../src/review/desk-run-options";
import { isTauri } from "./platform/backend";
import {
  setFolderPrompter,
  setWindowTitle,
  settingsAddRecent,
  windowInitialCwd,
  windowOpenProject,
} from "./platform/commands";
import { watchAppearance, setPrefs, MOD } from "./lib/prefs";
import { basename, errMessage } from "./lib/format";
import { Dialog, overlayOpen } from "./components/ui";
import { AppShell, PROJECT_VIEWS, projectViewForKey, type View } from "./shell/AppShell";
import { CommandPalette, type PaletteItem } from "./shell/CommandPalette";
import { navigationPaletteItems, type BoardKind, type NavigationPaletteInput } from "./shell/paletteNav";
import { SettingsView, type SettingsTab } from "./shell/SettingsView";
import { ProjectsSettings } from "./shell/ProjectsSettings";
import { prepareProjectSettings, restoreProject, useProjectCatalog, watchProjectSettings } from "./shell/projectCatalog";
import { Welcome } from "./shell/Welcome";
import { AddProject } from "./shell/AddProject";
import { projectConfigs, projectTarget, rememberProject, showRecentProject, watchProjectConfigs, type ProjectConfig } from "./shell/projectConfig";
import { UpdateBanner } from "./shell/UpdateBanner";
import { ProjectReviewBoard } from "./review/ReviewBoard";
import type { ReviewIntent } from "./review/ReviewWorkspace";
import type { FixFindingsFlow } from "./reviews/model";
import { ReviewsView, type ReviewsFocus, type ReviewsTabIndicator } from "./reviews/ReviewsView";
import { choosePullRequest, pullRequestsUnavailable, ReviewsGate } from "./reviews/reviewsGate";
import { RoutingSettings } from "./shell/RoutingSettings";
import { ReviewLaunchDialog, SessionAutoReviewSupport, SessionReviewDeadlineSupport, reviewDeadlineUpgrade } from "./review/ReviewLaunchDialog";
import { AutoReviewPanel } from "./review/AutoReviewPanel";
import { ManualUpdateDialog } from "./review/ManualUpdateDialog";
import { SessionReviewActivity, type ReviewCardMemory } from "./review/SessionReviewActivity";
import { oneCardPerRange, reviewCardAnchors, reviewCardGroup, splitReviewCards, withReviewActive } from "./review/reviewPlacement";
import { loadSessionReviewTargets, readSessionReviewLinks, reviewFlowId, reviewSessionTitle, type SessionReviewLink } from "./review/sessionReview";
import { publishSessionReview, reviewRun } from "./platform/reviewRuns";
import { fetchReviews } from "./platform/review";
import { resumeReviewRound } from "./review/reviewRecovery";
import type { ReviewSummary, ReviewsSnapshot } from "../../../src/review/review-entity";
import { manualUpdateRound, updateRoundTurn, type UpdateRoundTurn } from "./review/updateRound";
import { assertReviewLaunch, assertSessionReviewBudget, reviewContinueTurn, reviewPullRequestUrl, reviewStartTurn } from "./review/reviewTurn";
import { modelChoices, providerOf } from "./session/Composer";
import { IssuesView } from "./issues/IssuesView";
import { useIssueWork } from "./issues/IssueWork";
import { FlowsBoard, type FlowFilters } from "./flows/FlowsBoard";
import type { LinkedSession } from "./flows/FlowDetail";
import { boundSessions, sessionFlags, type SessionSubject } from "./acp/types";
import { flowPrompt, prFlows, prSubject, reviewLaunchTarget, sendReviewTurn, subjectOpener, withPendingSubjects, type PrFlowOffer, type ReviewTurnTarget, type SubjectSessionTarget } from "./review/prWork";
import { usePendingFlowLinks } from "./review/usePendingFlowLinks";
import type { ReviewCard } from "./review/types";
import { SessionSubjectLinks } from "./session/SessionSubjectLinks";
import type { FlowCard } from "./platform/commands";
import { laneOf, workPrompt } from "./flows/model";
import { useFlows } from "./flows/useFlows";
import { AskUserDialog, FatalDialog, PermissionDialog } from "./session/Approvals";
import type { ComposerHandle } from "./session/Composer";
import { ProvidersDialog, useProvidersDialog, type ProvidersApi } from "./session/ProvidersDialog";
import { SessionView } from "./session/SessionView";
import { modelOption, reviewSessionMode, useAcpSession } from "./session/useAcpSession";
import { DesktopImagePreviews } from "./components/Markdown";
import { ProjectLocationProvider } from "./project/ProjectLocation";
import { showTerminalTab } from "./panels/panelBus";
import { openSideGroup } from "./panels/sideGroups";
import { ptyOpenRun } from "./platform/panels";
import { ProjectMenu } from "./project/ProjectMenu";
import { GitHubIntegrations, ProjectGitHubAccountButton, ProjectGitHubSettings, SshGitHubUnavailable } from "./project/GitHubSettings";
import { TelegramServeSettings } from "./project/TelegramServeSettings";
import { TelegramBotSettings } from "./project/TelegramBotSettings";
import { GitHubBoardModal } from "./github/GitHubBoardModal";
import { GitHubItemModal } from "./github/GitHubItemModal";
import { GitHubPanelContent, GitHubPanelHead } from "./github/GitHubPanel";
import { GitHubWorkspaceContext, useGitHubWorkspaceState, type GitHubNavigation } from "./github/workspace";
import { requestIssues } from "./platform/issues";
import { PROJECT_COMMANDS } from "./project/projectCommands";
import { useProjectRunner, useSetupRunner } from "./project/useProjectRunner";
import { providersLister, WikiEnrichDialog } from "./project/WikiEnrichDialog";
import { supportsProviders, supportsRouting } from "./acp/providers";
import { projectRegister, projectSwitch, requestBackgroundProjectClose, requestProjectClose, watchNativeOpenSession, watchNativeProjectSettings } from "./platform/projects";
import { activeProjectSessions, projectActivity, useProjectRail } from "./shell/projectRail";

const LazyMetaprojectView = lazy(() => import("./metaproject/MetaprojectView").then(module => ({ default: module.MetaprojectView })));

export function App() {
  const [cwd, setCwd] = useState<string | null | undefined>(undefined);
  const [saved, setSaved] = useState(projectConfigs);
  const catalog = useProjectCatalog();
  useEffect(() => watchProjectConfigs(() => setSaved(projectConfigs())), []);
  const [addProject, setAddProject] = useState(false);
  const showAddProject = useCallback(() => setAddProject(true), []);
  const [welcomeSettings, setWelcomeSettings] = useState(false);
  const [prompt, setPrompt] = useState<{ title: string; resolve: (v: string | null) => void } | null>(null);

  useEffect(() => {
    const stopAppearance = watchAppearance();
    void windowInitialCwd()
      .then(target => {
        const unknownRemote = target?.startsWith("ssh:") && (!isTauri() || !projectConfigs().some(project => projectTarget(project) === target));
        setCwd(unknownRemote ? null : target ?? null);
      })
      .catch(() => setCwd(null));
    if (!isTauri()) setFolderPrompter((title) => new Promise((resolve) => setPrompt({ title, resolve })));
    return () => { stopAppearance(); setFolderPrompter(null); };
  }, []);

  useEffect(() => {
    if (cwd === null) void setWindowTitle(welcomeSettings ? "Settings — Keryx" : "Choose a project — Keryx");
  }, [cwd, welcomeSettings]);

  useEffect(() => {
    if (cwd) showRecentProject(cwd);
    if (cwd && !cwd.startsWith("ssh:")) void settingsAddRecent(cwd).catch(() => {});
    if (cwd === null) void projectRegister(null).catch(() => {});
    if (!isTauri() && cwd !== undefined) {
      const url = cwd ? `?cwd=${encodeURIComponent(cwd)}` : window.location.pathname;
      window.history.replaceState(null, "", url);
    }
  }, [cwd]);

  const openLocal = async (folder: string, configure?: boolean) => {
    if (isTauri()) await projectSwitch(folder, configure);
    else {
      if (configure) prepareProjectSettings(folder);
      setCwd(folder || null);
    }
    if (folder) showRecentProject(folder);
  };
  const openConfigured = async (project: ProjectConfig) => {
    rememberProject(project);
    if (project.host !== undefined && !isTauri()) throw new Error("Open the desktop app to connect over SSH.");
    const target = projectTarget(project);
    if (catalog.removed.includes(target)) await restoreProject(target);
    await openLocal(target);
    setAddProject(false);
  };
  const visibleSaved = saved.filter(project => !catalog.removed.includes(projectTarget(project)));
  const names = new Map(visibleSaved.map(project => [projectTarget(project), project.name]));
  const manager = (props: { current?: string; onCurrentSettings?: () => void } = {}) => <ProjectsSettings saved={visibleSaved} recent={catalog.recent} removed={catalog.removed} onAdd={showAddProject} onOpen={openLocal} {...props} />;
  const config = saved.find(project => projectTarget(project) === cwd);

  if (cwd === undefined) return null;
  return (
    <>
      {cwd ? (
        // Keyed by folder so switching folders gets a fresh keryx process.
        <ProjectLocationProvider key={cwd} cwd={config?.path ?? cwd} host={config?.host} identity={cwd}>
          <DesktopImagePreviews.Provider value={!config?.host}>
            <ProjectWindow identity={cwd} cwd={config?.path ?? cwd} config={config} removedProjects={catalog.ready ? catalog.removed : undefined} recentProjects={catalog.recent} projectNames={names} projectsSettings={manager} onAddProject={showAddProject} onOpenProject={setCwd} onCloseProject={() => setCwd(null)} />
          </DesktopImagePreviews.Provider>
        </ProjectLocationProvider>
      ) : welcomeSettings ? (
        <div className="standalone">
          <div className="welcome-drag" data-tauri-drag-region />
        <SettingsView onBack={() => setWelcomeSettings(false)} projects={manager()} integrations={<GitHubIntegrations />} telegramIntegration={<TelegramServeSettings>{(refreshKey) => <TelegramBotSettings refreshKey={refreshKey} />}</TelegramServeSettings>} />
        </div>
      ) : (
        <Welcome onOpen={openLocal} onSettings={() => setWelcomeSettings(true)} onAddProject={showAddProject}
          removed={catalog.removed} saved={visibleSaved.filter(project => !project.host || isTauri())} onOpenConfigured={openConfigured} modalOpen={addProject} />
      )}
      {addProject && <AddProject onClose={() => setAddProject(false)} onOpen={openConfigured} allowSsh={isTauri()} />}
      <UpdateBanner />
      {prompt ? (
        <PathPrompt
          title={prompt.title}
          onDone={(v) => {
            prompt.resolve(v);
            setPrompt(null);
          }}
        />
      ) : null}
    </>
  );
}

/** Browser dev mode has no native picker: ask for a path. */
function PathPrompt({ title, onDone }: { title: string; onDone: (v: string | null) => void }) {
  const [value, setValue] = useState("");
  return (
    <Dialog
      title={title}
      icon="folderOpen"
      onClose={() => onDone(null)}
      footer={
        <>
          <Button onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!value.trim()} onClick={() => onDone(value.trim())}>
            Open
          </Button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Absolute path</span>
        <input
          className="mono"
          data-autofocus
          placeholder="/Users/you/project"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && value.trim() && onDone(value.trim())}
        />
        <span className="field-hint">Browser dev mode has no folder picker. The bridge opens this path on your machine.</span>
      </label>
    </Dialog>
  );
}

/** Mounts a view on its first visit and keeps it mounted, hidden, afterwards, so its state survives view switches. */
export function RetainedView({ active, visible, children }: { active: boolean; visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return visited || active ? <div className="view" hidden={!visible}>{children}</div> : null;
}

type ExplorerProps = { cwd: string; visible?: boolean; onRebuild: () => Promise<boolean>; onDraft?: (task: string) => Promise<void> };

/**
 * The Metaproject explorer in the work area: mounted on its first visit and kept, and told whether it is the
 * shown view, so it closes its Filters popover on leaving and re-reads its catalog on return.
 * `explorer` is a test seam (the app passes nothing); bun's module mocks would outlive one test file.
 */
export function MetaprojectWork({ cwd, view, workView, onRebuild, onDraft, explorer: MetaprojectView = LazyMetaprojectView }: {
  cwd: string;
  view: View;
  workView: Exclude<View, "settings">;
  onRebuild: () => Promise<boolean>;
  onDraft: (task: string) => Promise<void>;
  explorer?: ComponentType<ExplorerProps>;
}) {
  return (
    <RetainedView active={workView === "metaproject"} visible={view === "metaproject"}>
      <Suspense fallback={<p role="status">Loading Metaproject…</p>}>
        <MetaprojectView cwd={cwd} visible={view === "metaproject"} onRebuild={onRebuild} onDraft={onDraft} />
      </Suspense>
    </RetainedView>
  );
}

function useNarrow(px: number): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < px);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${px - 1}px)`);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [px]);
  return narrow;
}

type Status = { tone: "ok" | "busy" | "warn" | "danger" | "idle"; label: string; detail?: string };

function ProjectWindow({ identity, cwd, config, removedProjects, recentProjects, projectNames, projectsSettings, onAddProject, onOpenProject, onCloseProject }: {
  identity: string; cwd: string; config?: ProjectConfig; onAddProject: () => void; onOpenProject: (cwd: string) => void; onCloseProject: () => void;
  removedProjects?: string[]; recentProjects: string[]; projectNames: ReadonlyMap<string, string>;
  projectsSettings: (props: { current: string; onCurrentSettings: () => void }) => ReactNode;
}) {
  const projectName = config?.name ?? basename(cwd);
  const host = config?.host;
  const s = useAcpSession(cwd, host, config?.references, identity);
  const [confirmClose, setConfirmClose] = useState(false);
  const [hasDrafts, setHasDrafts] = useState(false);
  const flows = useFlows(cwd);
  const providers = useProvidersDialog();
  const providersApi = useMemo<ProvidersApi>(() => ({ request: s.rpc, extensions: s.extensions, onChallenge: s.onLoginChallenge }), [s.rpc, s.extensions, s.onLoginChallenge]);
  const [view, setView] = useState<View>("session");
  // The board modal (spec §7.8): the full Pull requests or Issues board over the window, opened by Expand or the palette.
  const [board, setBoard] = useState<BoardKind | null>(null);
  const openBoard = useCallback((kind: BoardKind) => setBoard(kind), []);
  const closeBoard = useCallback(() => setBoard(null), []);
  /** Shows a module. Navigating out of the board modal (a session, a Flow, Reviews) closes it. */
  const showView = useCallback((next: View) => {
    setBoard(null);
    setView(next);
  }, []);
  const settingsReturn = useRef<Exclude<View, "settings">>("session");
  const settingsFocus = useRef<HTMLElement | null>(null);
  const settingsProjectReturn = useRef(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [localIntegrations, setLocalIntegrations] = useState(false);
  // The window's GitHub data layer: the project account, the PR snapshot with its indicator and the issue collection.
  const githubNavigation = useRef<GitHubNavigation | null>(null);
  const github = useGitHubWorkspaceState({ identity, cwd, host, navigation: githubNavigation });
  const githubAccount = github.account.project;
  const githubAccountError = github.account.error;
  const reviewViewer = github.viewers.review ?? undefined;
  const boardViewer = github.viewers.board ?? undefined;
  const { localBrowsing, localGitHub, desktopLogin, ssh: sshGitHub, browsing, reload: refreshGitHubAccount, ghLogin } = github.account;
  const githubConnected = github.connected;
  // The boards exist only while GitHub is connected (§7.2): losing the connection closes the board modal for good.
  useEffect(() => {
    if (!githubConnected && board) setBoard(null);
  }, [githubConnected, board]);
  // Settings replaces the work area and has no rail: the board modal is kept but not drawn there, and Back shows it again
  // (the Issues board links to Integrations).
  const shownBoard = githubConnected && view !== "settings" ? board : null;
  const [reviewsNotice, setReviewsNotice] = useState<{ binding?: string; indicator: ReviewsTabIndicator }>();
  const updateReviewsNotice = useCallback((indicator: ReviewsTabIndicator) => {
    setReviewsNotice({ binding: reviewViewer, indicator });
  }, [reviewViewer]);
  const [reviewsFocus, setReviewsFocus] = useState<ReviewsFocus | null>(null);
  const reviewsFocusNonce = useRef(0);
  const openInReviews = useCallback((target: Pick<ReviewsFocus, "repo" | "repositoryId" | "viewer" | "number">, intent?: ReviewIntent) => {
    setReviewsFocus({ ...target, intent, nonce: ++reviewsFocusNonce.current });
    showView("reviews");
  }, [showView]);
  // A focus request is handed over once: dropped as soon as the Reviews tab took it, so a remount cannot replay it.
  const reviewsFocusHandled = useCallback((nonce: number) => {
    setReviewsFocus(old => old?.nonce === nonce ? null : old);
  }, []);
  // The PR watcher's background polls reach the Reviews tab through the GitHub layer. The board's identity is taken
  // from the layer while it reads pull requests; while it does not, the last one stays, as the unmounted board left it.
  const [boardIdentity, setBoardIdentity] = useState<{ repo: string; repositoryId: string; viewer: string } | null>(null);
  const pullsTarget = github.pulls.board.target;
  const pullsReading = github.pulls.board.enabled;
  useEffect(() => { if (pullsReading) setBoardIdentity(pullsTarget); }, [pullsReading, pullsTarget]);
  const [verifiedReviewList, setVerifiedReviewList] = useState<ReviewsSnapshot | null>(null);
  const [projectSettings, setProjectSettings] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [linkedFlow, setLinkedFlow] = useState<string | null>(null);
  const [flowFilters, setFlowFilters] = useState<FlowFilters>({ query: "", owner: "" });
  const [palette, setPalette] = useState<string | null>(null);
  const [enrich, setEnrich] = useState(false);
  const windowKeryx = host && s.keryxPath ? "keryx" : s.keryxPath;
  const runProject = useProjectRunner(cwd, windowKeryx);
  const runSetup = useSetupRunner(cwd, windowKeryx);
  const rebuildGraph = useCallback(() => new Promise<boolean>(resolve => {
    void runProject(["gdgraph", "build"], "Build Metaproject graph", code => resolve(code === 0))
      .then(started => { if (!started) resolve(false); });
  }), [runProject]);
  const listProviders = useMemo(() => (supportsProviders(s.extensions) ? providersLister(s.rpc) : null), [s.extensions, s.rpc]);
  const composer = useRef<ComposerHandle>(null);
  const paletteOpen = useRef(false);
  paletteOpen.current = palette !== null;
  const narrow = useNarrow(1000);
  const { state } = s;

  const activity = useMemo(() => projectActivity(s.marks), [s.marks]);
  const menuIndex = useMemo(() => isTauri() ? new Map(state.sessions.map(session => [session.sessionId, session])) : null, [state.sessions]);
  const menuSessions = useMemo(() => menuIndex ? activeProjectSessions(s.marks, menuIndex) : [], [s.marks, menuIndex]);
  const activeTurns = Object.values(s.marks).filter(mark => mark.busy).length;
  const backgroundTasks = Object.values(s.marks).reduce((total, mark) => total + mark.running, 0);
  const waitingSessions = Object.values(s.marks).filter(mark => mark.waiting).length;
  const queuedMessages = s.queuedMessages;
  const exitWork = useMemo(() => ({ activeTurns, backgroundTasks, waitingSessions, queuedMessages, drafts: hasDrafts ? 1 : 0 }),
    [activeTurns, backgroundTasks, waitingSessions, queuedMessages, hasDrafts]);
  const { projects, live, removeProject } = useProjectRail(identity, activity, exitWork, menuSessions, recentProjects, removedProjects);
  const recents = useMemo(() => recentProjects.filter(project => !removedProjects?.includes(project)), [recentProjects, removedProjects]);

  /** Switch to another project; the one we leave keeps running in its own (hidden) window. */
  const switchProject = useCallback(
    (p: string) => {
      if (p === identity) return;
      void projectSwitch(p)
        .then((done) => {
          if (done) showRecentProject(p);
          else onOpenProject(p);
        })
        .catch((e: unknown) => s.notify("error", `Could not open ${basename(p)}: ${e instanceof Error ? e.message : String(e)}`));
    },
    [identity, onOpenProject, s],
  );

  const closeProject = async () => {
    try {
      if (isTauri()) await requestProjectClose({ ...exitWork, drafts: composer.current?.hasDrafts() ? 1 : exitWork.drafts });
      else onCloseProject();
    } catch (error) {
      s.notify("error", `Could not close the project: ${errMessage(error)}`);
    }
  };

  const openSettings = useCallback((tab: SettingsTab = "appearance", local = false) => {
    setLocalIntegrations(local);
    if (view !== "settings") {
      settingsReturn.current = view;
      settingsFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setSettingsTab(tab);
    // Not `showView`: a board modal open under Settings is kept (hidden there, `shownBoard`) and comes back with Back.
    setView("settings");
  }, [view]);

  const closeSettings = useCallback(() => {
    setView(settingsReturn.current);
    if (settingsProjectReturn.current) {
      settingsProjectReturn.current = false;
      setProjectSettings(true);
      return;
    }
    requestAnimationFrame(() => {
      // A board modal shown again (or any other layer) holds focus with its own trap.
      if (overlayOpen()) return;
      if (settingsFocus.current?.isConnected) settingsFocus.current.focus();
      else if (settingsReturn.current === "session") composer.current?.focus();
    });
  }, []);

  /**
   * Leaves Settings for somewhere else rather than going back: the board modal kept under Settings and a Project Settings
   * return are dropped, since either would be drawn over the destination.
   */
  const leaveSettings = useCallback(() => {
    settingsProjectReturn.current = false;
    setBoard(null);
    closeSettings();
  }, [closeSettings]);
  // The Project Settings return belongs to the Settings session it was armed for: leaving Settings any way other than Back
  // (⌘1–4, ⌘N, the palette's Go to, New session, slash command and Open session items, a native open-session request)
  // drops it, so a later Settings session opened elsewhere does not end in Project Settings. Back reads it before the view
  // changes, and both arming sites set it before switching to Settings, so neither is affected. A layout effect, so no
  // disarm left pending from an earlier view change can run after an arming handler.
  useLayoutEffect(() => {
    if (view !== "settings") settingsProjectReturn.current = false;
  }, [view]);

  const remoteLogin = host ? async () => {
    const login = ["gh", "auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"];
    const tab = await ptyOpenRun(cwd, login, `GitHub sign-in · ${host}`, 100, 30);
    // The sign-in runs in a terminal tab, which a kept board modal or Project Settings would cover.
    leaveSettings();
    showTerminalTab(tab);
  } : undefined;

  const openProjectSettings = useCallback(() => {
    setProjectSettings(true);
    void refreshGitHubAccount();
  }, [refreshGitHubAccount]);

  const go = useCallback((v: View) => {
    if (v === "settings") {
      openSettings();
      return;
    }
    setLinkedFlow(null);
    showView(v);
    if (v === "session") requestAnimationFrame(() => composer.current?.focus());
  }, [openSettings, showView]);

  const openFolder = onAddProject;

  /** Prefill the composer; never sends. */
  const fillComposer = useCallback((text: string, sessionId?: string) => {
    showView("session");
    composer.current?.setText(text, sessionId);
  }, [showView]);

  /** Sessions linked to a flow package (their `_meta.keryx.flow`), newest first. */
  const linkedSessions = useCallback(
    (dir: string): LinkedSession[] =>
      state.sessions
        .filter((x) => sessionFlags(x).flow === dir && sessionFlags(x).archivedAt === undefined)
        .map((x) => ({ id: x.sessionId, title: x.title?.trim() || "Untitled session", updatedAt: x.updatedAt ?? null })),
    [state.sessions],
  );

  /** Work on a flow: a new session linked to it gets the work prompt; a linked one is just shown. */
  const workOn = useCallback(
    async (card: FlowCard, target: "new" | string) => {
      showView("session");
      const id = await s.workOnFlow(card.dir, target);
      if (id && target === "new" && s.isShown(id)) fillComposer(workPrompt(card), id);
    },
    [s, fillComposer, showView],
  );

  const openSessionWith = useCallback(async (reference: string, flow?: FlowCard) => {
    const id = flow ? await s.workOnFlow(flow.dir, "new") : await s.newSession();
    if (id && s.isShown(id)) fillComposer(reference, id);
    return id;
  }, [s, fillComposer]);

  /** The sessions the cards see: the stored list plus Subject bindings keryx has not stored yet. */
  const subjectSessions = useMemo(() => withPendingSubjects(state.sessions, s.pendingSubjects), [state.sessions, s.pendingSubjects]);
  const subjectSessionsRef = useRef(subjectSessions);
  subjectSessionsRef.current = subjectSessions;
  // Read at call time, so the board's callbacks below keep their identity and its work rows can stay memoised.
  const acp = useRef(s);
  acp.current = s;

  const revealSession = useCallback(() => {
    setLinkedFlow(null);
    showView("session");
    requestAnimationFrame(() => {
      if (!overlayOpen()) composer.current?.focus();
    });
  }, [showView]);
  const openListedSession = useCallback((sessionId: string) => {
    revealSession();
    void acp.current.loadSession(sessionId);
  }, [revealSession]);
  useEffect(() => watchNativeOpenSession(id => {
    if (acp.current.showHeldSession(id)) revealSession();
  }), [revealSession]);
  const flowCards = useRef(flows.cards);
  flowCards.current = flows.cards;
  /** One open per PR at a time: a second press while `session/new` is in flight gets the same open. */
  const openSubject = useMemo(() => subjectOpener(), []);

  /** Open the PR's bound session (newest, named or new); a new one is bound to the PR and gets `prompt`, never sent. */
  const openPrSession = useCallback((card: ReviewCard, target: SubjectSessionTarget, subject: SessionSubject, prompt: string, prefillExisting = false) => {
    showView("session");
    const s = acp.current;
    const flow = prFlows(card, flowCards.current, boundSessions(subjectSessionsRef.current, subject))[0];
    return openSubject({
      sessions: () => subjectSessionsRef.current,
      loadSession: async id => { await s.loadSession(id); },
      // The PR's Flow (one naming it, or one a bound session works on) is linked to the new session.
      newSession: () => flow ? s.workOnFlow(flow.dir, "new") : s.newSession(),
      bind: (id, value) => void s.bindSubject(id, value),
      fill: fillComposer,
      isShown: s.isShown,
    }, subject, target, prompt, prefillExisting);
  }, [fillComposer, openSubject, showView]);

  /**
   * "Create Flow": the PR's session with a flow prompt. The one package that then appears is offered on the
   * PR's work row ("Link Flow #<id>?"); only Link writes the session's `flow` flag. "Fix findings" on the Reviews
   * tab takes the same path with its own prompt on a PR without a Flow.
   */
  const flowLinks = usePendingFlowLinks(flows.cards, flows.refreshedAt !== null, state.sessions, (id, dir) => acp.current.linkFlow(id, dir));
  const flowLinkActions = flowLinks.actions;
  const createPrFlow = useCallback(async (card: ReviewCard, subject: SessionSubject, prompt = flowPrompt(card.url)) => {
    const known = flowLinkActions.known();
    const opened = await openPrSession(card, "latest", subject, prompt, true);
    // Only a prompt this press put into the shown session can make the package: a press coalesced into an open in
    // flight, or an open the user switched away from, registers nothing.
    if (opened?.filled) flowLinkActions.expect(opened.sessionId, known);
  }, [flowLinkActions, openPrSession]);
  const flowOffers = useMemo(() => flowLinks.offers.flatMap((offer): PrFlowOffer[] => {
    const flow = flows.cards.find(card => card.dir === offer.dir);
    return flow ? [{ sessionId: offer.sessionId, flow, ...(offer.linking && { linking: true }), ...(offer.error && { error: offer.error }) }] : [];
  }), [flowLinks.offers, flows.cards]);
  const linkFlowOffer = useCallback((offer: PrFlowOffer) => void flowLinkActions.accept(offer.sessionId), [flowLinkActions]);
  const dismissFlowOffer = useCallback((offer: PrFlowOffer) => flowLinkActions.dismiss(offer.sessionId), [flowLinkActions]);

  // Stage 2 opens PRs in the item modal; the Pull requests board (in the board modal since Stage 4) still accepts focus for
  // in-board opens until stage 5.
  const openPrFromBoard = useCallback((card: ReviewCard, target: SubjectSessionTarget, subject: SessionSubject) =>
    void openPrSession(card, target, subject, card.url), [openPrSession]);
  const createFlowFromBoard = useCallback((card: ReviewCard, subject: SessionSubject) => void createPrFlow(card, subject), [createPrFlow]);
  /**
   * "Fix findings" on the Reviews tab. On a PR with a Flow (by the work row's rule: its prUrl, or a bound session's flow
   * flag) the Flow's session gets a fix-round prompt for that Flow and no link is expected; otherwise Create Flow's path.
   */
  const fixFindingsFromReviews = useCallback((card: ReviewCard, repository: { repo: string; repositoryId: string }, prompt: string,
    fixRoundPrompt: (flow: FixFindingsFlow) => string) => {
    const subject = prSubject(card, repository.repo, repository.repositoryId);
    const flow = prFlows(card, flowCards.current, boundSessions(subjectSessionsRef.current, subject))[0];
    // openPrSession opens the bound session, else a new one working on this same Flow.
    if (flow) void openPrSession(card, "latest", subject, fixRoundPrompt(flow), true);
    else void createPrFlow(card, subject, prompt);
  }, [createPrFlow, openPrSession]);
  /** Shows a Flow on the Flows board (from a board, a Review, the item modal or the session's title link). */
  const openFlow = useCallback((dir: string) => {
    setLinkedFlow(dir);
    showView("flows");
  }, [showView]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      // While any dialog or overlay is up (an approval above all) the shortcuts stand down;
      // only the palette itself may be toggled closed again.
      if (overlayOpen()) {
        if (k === "k" && paletteOpen.current) {
          e.preventDefault();
          setPalette(null);
        }
        return;
      }
      const projectView = projectViewForKey(k);
      if (k === "k") {
        e.preventDefault();
        setPalette("");
      } else if (projectView) {
        e.preventDefault();
        go(projectView);
      } else if (k === ",") {
        e.preventDefault();
        go("settings");
      } else if (k === "n" && !e.shiftKey) {
        e.preventDefault();
        if (state.phase === "ready") {
          go("session");
          void s.newSession();
        }
      } else if (k === "o") {
        e.preventDefault();
        void openFolder();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, openFolder, s, state.phase]);

  const flowsActive = useMemo(() => flows.cards.filter((c) => laneOf(c) !== "done").length, [flows.cards]);

  const status = useMemo<Status>(() => {
    if (s.fatal?.kind === "incompatible" || s.fatal?.kind === "noShell") {
      return { tone: "warn", label: "Incompatible", detail: host ? `Update Keryx on ${host} and reconnect.` : "This keryx cannot run the app. Restart it or choose another keryx in Settings." };
    }
    if (state.phase === "starting") return { tone: "idle", label: host ? "Connecting" : "Starting" };
    if (state.phase === "exited") return { tone: "danger", label: host ? "Disconnected" : "Stopped", detail: host ? `SSH session on ${host} has stopped` : "keryx is not running" };
    if (state.busy) return { tone: "busy", label: "Working" };
    return { tone: "ok", label: "Ready", detail: state.agentVersion ? `keryx ${state.agentVersion} · ${state.profile} profile` : undefined };
  }, [state.phase, state.busy, state.agentVersion, state.profile, s.fatal, host]);

  // The palette's side-panel and board commands. Settings has no rail or panel and hides the board modal, so they leave
  // Settings first for the module it was opened from, without the board or Project Settings that Back would bring back
  // over the group or the board asked for; anywhere else they only open the group or the board.
  const paletteSideGroup = useCallback<NavigationPaletteInput["openSideGroup"]>((group, sub) => {
    if (view === "settings") leaveSettings();
    openSideGroup(group, sub);
  }, [view, leaveSettings]);
  const paletteBoard = useCallback((kind: BoardKind) => {
    if (view === "settings") leaveSettings();
    openBoard(kind);
  }, [view, leaveSettings, openBoard]);

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      // Spec §6.2: the modules and Settings, the side-panel groups and, while GitHub is connected, its lists and boards.
      ...navigationPaletteItems({ project: basename(cwd), connected: githubConnected, go, openSideGroup: paletteSideGroup, openBoard: paletteBoard }),
      {
        id: "a-new",
        group: "Session",
        label: "New session",
        icon: "plus",
        hint: `${MOD}N`,
        run: () => {
          go("session");
          void s.newSession();
        },
      },
    ];
    if (state.busy) items.push({ id: "a-stop", group: "Session", label: "Stop the current turn", icon: "stop", run: s.cancel });
    if (state.phase === "exited") items.push({ id: "a-restart", group: "Session", label: "Restart keryx", icon: "refresh", run: s.restart });
    for (const m of state.modes?.availableModes ?? []) {
      if (m.id === state.modes?.currentModeId) continue;
      items.push({
        id: `m-${m.id}`,
        group: "Session",
        label: `Switch to ${m.name} mode`,
        detail: m.description ?? undefined,
        icon: "shield",
        run: () => void s.setMode(m.id),
      });
    }
    for (const c of state.commands) {
      items.push({ id: `c-${c.name}`, group: "Slash commands", label: `/${c.name}`, detail: c.description, icon: "command", run: () => fillComposer(`/${c.name} `) });
    }
    for (const ses of state.sessions.slice(0, 30)) {
      if (ses.sessionId === state.sessionId) continue;
      items.push({
        id: `s-${ses.sessionId}`,
        group: "Open session",
        label: ses.title?.trim() || "Untitled session",
        icon: "history",
        run: () => openListedSession(ses.sessionId),
      });
    }
    for (const c of PROJECT_COMMANDS) {
      items.push({ id: `k-${c.id}`, group: "Run", label: `keryx ${c.args.join(" ")}`, detail: c.description, icon: "play", run: () => void runProject(c.args, `keryx ${c.args.join(" ")}`) });
    }
    items.push({ id: "k-wiki-enrich", group: "Run", label: "keryx wiki enrich…", detail: "Fill draft pages with a model: one job or waves", icon: "wand", run: () => setEnrich(true) });
    items.push({ id: "p-open", group: "Projects", label: "Add Project…", icon: "folderOpen", hint: `${MOD}O`, run: () => void openFolder() });
    for (const r of recents) {
      if (r === identity) continue;
      items.push({ id: `p-${r}`, group: "Projects", label: projectNames.get(r) ?? basename(r), detail: r, icon: "folder", run: () => switchProject(r) });
    }
    items.push(
      { id: "t-system", group: "Appearance", label: "Theme: System", icon: "sun", run: () => setPrefs({ theme: "system" }) },
      { id: "t-light", group: "Appearance", label: "Theme: Light", icon: "sun", run: () => setPrefs({ theme: "light" }) },
      { id: "t-dark", group: "Appearance", label: "Theme: Dark", icon: "moon", run: () => setPrefs({ theme: "dark" }) },
    );
    return items;
  }, [go, s, state.busy, state.phase, state.modes, state.commands, state.sessions, state.sessionId, recents, projectNames, cwd, identity, openFolder, switchProject, fillComposer, runProject, openListedSession, githubConnected, paletteSideGroup, paletteBoard]);

  const topPermission = s.permissions[0];
  const topAsk = s.asks[0];
  const workView = view === "settings" ? settingsReturn.current : view;
  const offerGitHub = !localBrowsing && githubAccount?.eligible && !githubAccount.configured && !onboardingDismissed
    && view !== "settings" && !s.fatal && !topAsk && !topPermission && !providers.request && !enrich && palette === null;
  const reviewDisconnected = host ? !reviewViewer : githubAccount?.configured && !githubAccount.login;
  const reviewAccount = useRef({ viewer: reviewViewer, disconnected: reviewDisconnected });
  reviewAccount.current = { viewer: reviewViewer, disconnected: reviewDisconnected };

  // An issue-origin item open in the modal on an SSH project read through this computer works with the host account (§7.4),
  // not the local browsing login: its issue work is scoped to that account and is not blocked.
  const hostIssueOrigin = localBrowsing && github.opened?.item.kind === "issue-origin" ? github.opened.item.origin : null;
  const issueViewer = hostIssueOrigin ? reviewViewer : boardViewer;
  const issueWork = useIssueWork({
    cwd, ready: state.phase === "ready" && (!sshGitHub || (localBrowsing && !hostIssueOrigin ? !!localGitHub : !!(sshGitHub.list || sshGitHub.error))), canPrepare: s.canPrepareIssue,
    blocked: localBrowsing && !hostIssueOrigin && (!githubAccount?.eligible || reviewViewer?.toLowerCase() !== desktopLogin?.toLowerCase())
      ? "Use the SSH host connection in Project Settings to work on this issue in the remote checkout." : undefined,
    showSession: async (id, turn, pendingQuestions, signal) => {
      await s.openIssueSession(id, turn, pendingQuestions, signal);
      if (!signal?.aborted) { github.closeItem(); showView("session"); }
    },
    showFlow: dir => { github.closeItem(); setLinkedFlow(dir); showView("flows"); },
    notifyError: message => s.notify("error", message),
  });
  useLayoutEffect(() => {
    if (host) issueWork.setViewer(issueViewer ?? "");
  }, [host, issueViewer, localGitHub, hostIssueOrigin, issueWork.setViewer]);

  // The board's account (the Pull requests indicator is the GitHub rail button's since Stage 4).
  const pullsViewer = github.pulls.snapshot?.viewer;
  const reviewsIndicator = !reviewDisconnected && reviewsNotice?.binding === reviewViewer ? reviewsNotice?.indicator ?? null : null;
  const sessionModel = modelOption(state.configOptions);
  const reviewModels = useMemo(() => modelChoices(sessionModel).flatMap(option => {
    const provider = providerOf(option);
    const model = provider ? option.value.slice(provider.length + 1) : "";
    return provider && model ? [{ provider, model, label: option.name }] : [];
  }), [sessionModel]);
  // Routing is the user's, not a session's: keryx serves it with no session. An older keryx only has the session's commands.
  const routingSettings = supportsRouting(s.extensions)
    ? <RoutingSettings key={cwd} cwd={cwd} models={reviewModels} rpc={s.rpc} />
    : state.sessionId
      ? <RoutingSettings key={state.sessionId} sessionId={state.sessionId} models={reviewModels} rpc={s.rpc} />
      : s.extensions.length > 0 ? <p className="settings-row-help">Start a session to set up model routing with this keryx version.</p> : undefined;
  const currentReviewModel = reviewModels.find(choice => `${choice.provider}/${choice.model}` === sessionModel?.currentValue);
  const reviewModelInventory = useRef(reviewModels);
  reviewModelInventory.current = reviewModels;
  // Links Desktop remembered from v2 launches; v3 starts are turns in the session, so nothing is added here any more.
  const [reviewLinks] = useState(() => readSessionReviewLinks(identity));
  const openOriginReviewSession = useCallback(async (sessionId: string) => {
    if (!(await s.loadSession(sessionId))) {
      throw new Error("The originating session could not be opened in this project.");
    }
    showView("session");
  }, [s.loadSession, showView]);
  const checkReviewRouting = useCallback(async (sessionId: string) => {
    await acp.current.ensureReviewConnection();
    await openOriginReviewSession(sessionId);
    openSettings("routing");
  }, [openOriginReviewSession, openSettings]);
  const resumingSessions = useRef(new Set<string>());
  const resumeInterruptedReview = useCallback(async (key: DeskRunKey, review: ReviewSummary) => {
    const id = review.sessionId;
    if (!id || resumingSessions.current.has(id)) throw new Error("This session is already being resumed.");
    resumingSessions.current.add(id);
    try {
      await resumeReviewRound(acp.current, key, review, () => fetchReviews(cwd, key.repo, key.viewer), () => reviewModelInventory.current);
      showView("session");
    } finally {
      resumingSessions.current.delete(id);
    }
  }, [cwd, showView]);
  const openReviewWorkspace = useCallback(async (_key: DeskRunKey, run: DeskRun) => {
    if (!run.sessionId) throw new Error("This review has no originating session.");
    await openOriginReviewSession(run.sessionId);
  }, [openOriginReviewSession]);
  /**
   * Desktop Review v3, stage 1: a manual review is a turn in a live session, never a detached worker. The `/review`
   * dialog's own session (`owner`) gets the turn; a board or Reviews tab start goes to the PR's newest bound session, or
   * a new session bound to the PR. A busy session gets no turn and nothing is queued: the caller shows the error.
   * Resolves the PR's current attempt history (empty when it cannot be read) with the session the turn went into.
   */
  // One reservation per PR and account, shared by starts from both boards and from Sessions.
  const launchingReviews = useRef(new Map<string, string | null>());
  const [sessionReviewLaunch, noteSessionReviewLaunch] = useState(0);
  const startSessionReview = useCallback(async (key: DeskRunKey, revision: DeskRevision, options?: DeskReviewOptions, owner?: string, prompt?: string,
    update?: Pick<UpdateRoundTurn, "mode" | "reopen" | "reviewedHead">): Promise<DeskRunSnapshot> => {
    if (options?.mode === "auto" && !acp.current.supportsAutoReviewStatus) {
      throw new Error("This CLI does not support Desktop Auto review controls. Choose Manual or update the CLI.");
    }
    if (options?.mode !== "auto") assertSessionReviewBudget(options);
    if (options?.maxMinutes && !acp.current.supportsReviewDeadline) {
      throw new Error(reviewDeadlineUpgrade(host));
    }
    const scope = JSON.stringify([key.repositoryId, key.viewer.toLowerCase(), key.number]);
    const pending = launchingReviews.current.get(scope);
    const mark = pending ? acp.current.marks[pending] : undefined;
    if (pending === null || mark?.busy || mark?.waiting) throw new Error("A review is already starting for this pull request.");
    launchingReviews.current.set(scope, null);
    try {
      const checkAccount = () => {
        const { viewer, disconnected } = reviewAccount.current;
        if (disconnected || (viewer && viewer.toLowerCase() !== key.viewer.toLowerCase())) {
          throw new Error("access: The GitHub account changed. Open the review again under the current account.");
        }
      };
      const before = await reviewRun(cwd, key, { kind: "status" });
      checkAccount();
      assertReviewLaunch(before, revision, owner !== undefined);
      // A typed `/review [target]` opened the form. Only a free-form request is attached to the turn.
      const request = prompt && !/^\/review(\s|$)/.test(prompt.trim()) ? prompt : undefined;
      // Board launches keep the existing Manual mode behavior; a scoped Auto start never raises the mode.
      const target: ReviewTurnTarget = owner ? { owner } : {
        subject: prSubject({ number: key.number, url: reviewPullRequestUrl(key) }, key.repo, key.repositoryId),
        mode: update?.mode ?? reviewSessionMode(options?.mode),
        sessions: () => subjectSessionsRef.current,
        open: openSubject,
      };
      const deadline = options?.maxMinutes ? Date.now() + options.maxMinutes * 60_000 : undefined;
      const sessionId = await sendReviewTurn(acp.current, target, id => {
        checkAccount();
        return reviewStartTurn({ key, revision, sessionId: id, options, request, deadline, ...(update?.reopen && { reopen: true }), ...(update?.reviewedHead && { updateFrom: update.reviewedHead }) });
      }, deadline,
        { reviewId: reviewStateId(key.repo, key.number, key.viewer || null), baseSha: revision.baseSha, headSha: revision.headSha }, options, options?.mode === "auto" ? key : undefined);
      // The prompt was accepted. Update the board before a slower status read or a tab switch.
      const accepted: NonNullable<DeskRunSnapshot["review"]> = {
        baseSha: revision.baseSha, headSha: revision.headSha, number: key.number, open: true,
        localReview: { active: true, ready: false, runState: "running", sessionId, source: "session" },
      };
      publishSessionReview(cwd, key, { version: 1, runs: [], startedSessionId: sessionId, review: accepted });
      if (!owner) showView("session");
      // The turn was accepted. A failed history read does not undo the launch.
      const history = await reviewRun(cwd, key, { kind: "status" }).catch((): DeskRunSnapshot => ({ version: 1, runs: [] }));
      launchingReviews.current.set(scope, sessionId);
      const saved = history.review?.localReview;
      const review = saved?.sessionId === sessionId && (saved.active || (saved.runId && saved.runId !== before.review?.localReview?.runId))
        ? history.review : accepted;
      const result: DeskRunSnapshot = { ...history, startedSessionId: sessionId, review };
      if (review !== accepted) publishSessionReview(cwd, key, result);
      noteSessionReviewLaunch(value => value + 1);
      return result;
    } finally {
      if (launchingReviews.current.get(scope) === null) launchingReviews.current.delete(scope);
    }
  }, [cwd, host, openSubject, showView]);
  const continueSessionReview = useCallback(async (link: SessionReviewLink, note: string, deadline?: number) => {
    const text = reviewContinueTurn({ key: link.key, note, attemptId: link.id, revision: link.revision, sessionId: link.sessionId });
    const saved = link.joinedRound ?? link.savedRound;
    const round = saved?.savedRound ?? saved?.round;
    if (saved?.settings?.mode === "auto" && round !== undefined) {
      const { viewer, disconnected } = reviewAccount.current;
      if (disconnected || (viewer && viewer.toLowerCase() !== link.key.viewer.toLowerCase())) {
        throw new Error("access: The GitHub account changed. Open the review again under the current account.");
      }
      const reviewId = reviewStateId(link.key.repo, link.key.number, link.key.viewer);
      const session = acp.current;
      const status = await session.rpc<{ runs: AutoReviewStatus[] }>(SESSION_AUTO_REVIEW_METHOD, { sessionId: link.sessionId }, 5000);
      const matches = status.runs.filter(({ binding, actions }) => actions.includes("continue") && binding.sessionId === link.sessionId &&
        binding.repo === link.key.repo && binding.viewer === link.key.viewer && binding.repositoryId === link.key.repositoryId &&
        binding.number === link.key.number && binding.reviewId === reviewId && binding.round === round &&
        binding.baseSha === link.revision.baseSha && binding.headSha === link.revision.headSha);
      if (matches.length !== 1 || reviewAccount.current.disconnected || (reviewAccount.current.viewer && reviewAccount.current.viewer?.toLowerCase() !== link.key.viewer.toLowerCase())) {
        throw new Error("The Auto review checkpoint or account changed. Refresh the review before continuing.");
      }
      return session.sendAutomaticReviewContinue(text, link.sessionId, { reviewId, round, ...link.revision }, deadline, matches[0]?.binding);
    }
    return deadline === undefined ? acp.current.sendPrompt(text, link.sessionId) : acp.current.sendDeadlinePrompt(text, link.sessionId, deadline);
  }, []);
  /**
   * "Update review" on a moved head is the next round of the same Review, so it is a session turn like a start, not a
   * detached worker (which ran with nothing in the session and left the card on a stale state). What may start and how:
   * review/updateRound.ts.
   */
  const manualUpdate = useRef<((confirmed: boolean) => void) | null>(null);
  const [manualUpdateKey, setManualUpdateKey] = useState<DeskRunKey | null>(null);
  const finishManualUpdate = useCallback((confirmed: boolean) => {
    const resolve = manualUpdate.current;
    manualUpdate.current = null;
    setManualUpdateKey(null);
    resolve?.(confirmed);
  }, []);
  useEffect(() => () => { manualUpdate.current?.(false); manualUpdate.current = null; }, []);
  const advanceSessionReview = useCallback(async (key: DeskRunKey, revision: DeskRevision, id: string): Promise<DeskRunSnapshot> => {
    let history = await reviewRun(cwd, key, { kind: "status" });
    let next = updateRoundTurn(history.runs, id, revision);
    if (next.options?.mode === "auto" && !acp.current.supportsAutoReviewStatus) {
      if (manualUpdate.current) throw new Error("Choose how to update the other review first.");
      const confirmed = await new Promise<boolean>(resolve => { manualUpdate.current = resolve; setManualUpdateKey(key); });
      if (!confirmed) throw new Error("Manual review update cancelled.");
      // Confirmation may have taken time: recheck the attempt and range before starting.
      history = await reviewRun(cwd, key, { kind: "status" });
      const refreshed = updateRoundTurn(history.runs, id, revision);
      if (JSON.stringify(refreshed) !== JSON.stringify(next)) throw new Error("This review changed. Check its latest status before updating.");
      next = manualUpdateRound(refreshed);
    }
    const { options, ...update } = next;
    return startSessionReview(key, revision, options, undefined, undefined, update);
  }, [cwd, startSessionReview]);
  const boardReviewRun = useCallback<typeof reviewRun>((project, key, action) => {
    if (action.kind === "start") return startSessionReview(key, action, action.options);
    if (action.kind === "advance") return advanceSessionReview(key, { baseSha: action.baseSha, headSha: action.headSha }, action.id);
    return reviewRun(project, key, action);
  }, [startSessionReview, advanceSessionReview]);

  const draftReview = s.reviewDraftRequest;
  const sessionFlow = state.sessions.find(session => session.sessionId === state.sessionId);
  const shownSubject = (sessionFlow && sessionFlags(sessionFlow).subject) ?? (state.sessionId ? s.pendingSubjects.get(state.sessionId) : undefined);
  const shownFlowDir = sessionFlow && sessionFlags(sessionFlow).flow;
  const shownFlow = shownFlowDir ? flows.cards.find(card => card.dir === shownFlowDir) : undefined;
  const flowId = reviewFlowId(flows.cards, sessionFlow && sessionFlags(sessionFlow).flow, draftReview?.flowId);
  const viewer = reviewViewer ?? pullsViewer;
  const [durableReviewLinks, setDurableReviewLinks] = useState<{ sessionId: string; viewer: string | undefined; links: SessionReviewSummary[] }>();
  const reviewSessionId = state.sessionId;
  const readAutoReview = useCallback((sessionId: string) =>
    s.rpc<{ runs: AutoReviewStatus[] }>(SESSION_AUTO_REVIEW_METHOD, { sessionId }, 5000), [s.rpc]);
  const actOnAutoReview = useCallback(async (action: AutoReviewAction, binding: AutoReviewBinding) => {
    const session = acp.current;
    const account = reviewAccount.current;
    if (!session.supportsAutoReviewStatus || !session.isShown(binding.sessionId) || account.disconnected ||
        viewer?.toLowerCase() !== binding.viewer.toLowerCase() || (account.viewer && account.viewer.toLowerCase() !== binding.viewer.toLowerCase())) {
      throw new Error("The session or GitHub account changed. Reopen the Auto review.");
    }
    if (action === "continue") {
      const { sessionId, attemptId, reviewId, round, baseSha, headSha } = binding;
      const revision = { baseSha, headSha };
      const text = reviewContinueTurn({ key: binding, attemptId, revision, sessionId });
      if (!await session.sendAutomaticReviewContinue(text, sessionId, { reviewId, round, ...revision }, undefined, binding)) {
        throw new Error("The session is busy. Try Continue when it finishes.");
      }
    } else {
      await session.rpc(SESSION_AUTO_REVIEW_METHOD, { sessionId: binding.sessionId, action, binding }, 5000);
    }
  }, [viewer]);
  const autoReviewPanel = s.supportsAutoReviewStatus && state.held && reviewSessionId && !reviewDisconnected && view === "session"
    ? <AutoReviewPanel key={JSON.stringify([identity, reviewSessionId, viewer])} sessionId={reviewSessionId} viewer={viewer}
      busy={state.busy} read={readAutoReview} actOnRun={actOnAutoReview} /> : undefined;
  const canReadSessionReviews = state.held && s.extensions.includes(SESSION_REVIEWS_METHOD);
  useEffect(() => {
    if (!reviewSessionId || !canReadSessionReviews || reviewDisconnected || view !== "session") return;
    let active = true;
    const read = () => {
      void s.rpc<SessionReviewSummary[]>(SESSION_REVIEWS_METHOD, { sessionId: reviewSessionId }).then(links => {
        if (active) setDurableReviewLinks({ sessionId: reviewSessionId, viewer, links });
      }).catch(() => {
        if (active) setDurableReviewLinks(undefined);
      });
    };
    read();
    const timer = state.busy ? window.setInterval(read, 6000) : undefined;
    return () => { active = false; window.clearInterval(timer); };
  }, [reviewSessionId, canReadSessionReviews, reviewDisconnected, view, viewer, state.busy, s.rpc, sessionReviewLaunch]);
  const sessionReviews = useMemo(() => {
    const durable = durableReviewLinks?.sessionId === reviewSessionId && durableReviewLinks?.viewer === viewer
      ? durableReviewLinks.links : [];
    const remembered = reviewLinks.filter(link => link.sessionId === reviewSessionId &&
      (!viewer || viewer.toLowerCase() === link.key.viewer.toLowerCase()));
    return [...remembered.filter(link => !durable.some(item => link.id === item.id)), ...durable.map(link => ({
      ...link,
      ...(link.prompt === undefined && { prompt: remembered.find(item => item.id === link.id)?.prompt }),
    }))];
  }, [durableReviewLinks, reviewLinks, reviewSessionId, viewer]);
  // One card per review round: pinned above the composer while it runs or waits, in the timeline where it started after.
  const [activeReviews, setActiveReviews] = useState<ReadonlySet<string>>(() => new Set());
  const markReviewActive = useCallback((id: string, active: boolean) => setActiveReviews(previous => withReviewActive(previous, id, active)), []);
  // Both placements share this memory, but a different project or account cannot reuse it.
  const reviewCardMemory = useMemo<ReviewCardMemory>(() => new Map(), [identity, viewer, reviewDisconnected]);
  const reviewSlots = useMemo(() => {
    if (reviewDisconnected || !sessionReviews.length) return { pinned: undefined, pinnedKeys: undefined, cards: undefined };
    const { pinned, timeline } = splitReviewCards(oneCardPerRange(sessionReviews), activeReviews);
    const placeKey = (link: SessionReviewLink) => host ? JSON.stringify([identity, link.sessionId, link.id]) : `${link.sessionId}:${link.id}`;
    const common = { cwd, allLinks: sessionReviews, visible: view === "session", onContinueTurn: continueSessionReview, onActiveChange: markReviewActive,
      memory: reviewCardMemory, onOpenInReviews: (key: DeskRunKey) => openInReviews({ repo: key.repo, repositoryId: key.repositoryId, number: key.number }),
      onUpdateReview: (link: SessionReviewLink, revision: DeskRevision, id: string) => advanceSessionReview(link.key, revision, id) };
    return {
      pinned: pinned.length ? <SessionReviewActivity {...common} links={pinned} pinned /> : undefined,
      pinnedKeys: pinned.map(placeKey),
      // Oldest round first: each round claims the first start message after the previous round's (see reviewCardPlacement).
      cards: [...timeline].reverse().map(link => ({ key: placeKey(link), group: reviewCardGroup(link), anchors: reviewCardAnchors(link),
        node: <SessionReviewActivity {...common} links={[link]} /> })),
    };
  }, [reviewDisconnected, sessionReviews, activeReviews, reviewCardMemory, cwd, host, identity, view, continueSessionReview, markReviewActive, openInReviews, advanceSessionReview]);
  const sessionTitle = state.sessionId === null ? "No session open" :
    reviewSessionTitle(state.title?.trim(), sessionReviews.at(-1)) ||
    state.sessions.find(session => session.sessionId === state.sessionId)?.title?.trim() || "New session";
  const viewTitle = view === "session" ? sessionTitle : PROJECT_VIEWS.find(item => item.id === view)?.label ?? "Settings";
  const windowTitle = `${viewTitle} — ${projectName}${host ? ` (SSH: ${host})` : ""}`;
  useEffect(() => { void setWindowTitle(windowTitle); }, [windowTitle]);
  const leasedSessionId = s.fatal?.kind === "leased" ? s.fatal.sessionId : undefined;
  const leasedSessionTitle = leasedSessionId ? state.sessions.find(session => session.sessionId === leasedSessionId)?.title?.trim() : undefined;
  const loadReviewTargets = useCallback((hint?: string, signal?: AbortSignal) => {
    if (reviewDisconnected) return Promise.reject(new Error("Choose the project's GitHub account in Project Settings."));
    return loadSessionReviewTargets(cwd, reviewViewer, hint, signal);
  }, [cwd, reviewViewer, reviewDisconnected]);
  const sshGitHubBlocked = sshGitHub && !reviewViewer
    ? <SshGitHubUnavailable ssh={sshGitHub} account={githubAccount} onSettings={openProjectSettings} /> : null;
  // The layer reaches the window's navigation through this ref (read when called, so defined here, after the layer).
  // `open` owns the item modal on the layer; `openBoard` opens the board modal (Stage 4).
  githubNavigation.current = {
    openBoard,
    openLocalIntegrations: () => { settingsProjectReturn.current = true; setProjectSettings(false); openSettings("integrations", true); },
  };
  const issueRequest = useCallback<typeof requestIssues>(async (cwd, login, action, input) => {
    if (!localGitHub) return requestIssues(cwd, login, action, input);
    return requestIssues(cwd, login, action, input, localGitHub);
  }, [localGitHub]);
  useEffect(() => isTauri() ? watchNativeProjectSettings(openProjectSettings) : watchProjectSettings(identity, openProjectSettings), [identity, openProjectSettings]);
  // §3.4: the SSH project's account button stays in the title on Reviews only, with Reviews' account (the host's).
  const showSshGitHub = host && view === "reviews";
  // The GitHub side-panel group (§3.3), given only while GitHub is connected; the group closes itself otherwise (SideRail).
  const githubGroup = githubConnected ? {
    head: <GitHubPanelHead onChooseAccount={openProjectSettings} />,
    content: <GitHubPanelContent cwd={cwd} sessionSubject={shownSubject} issueLogin={boardViewer ?? ghLogin ?? null} issueRequest={issueRequest}
      flows={flows.cards} sessions={subjectSessions} boardOpen={shownBoard} onChooseAccount={openProjectSettings} />,
  } : undefined;
  // Reviews works while GitHub is not connected (this computer has no account or repository for an SSH project, or the
  // first account read failed): its empty list then says why no pull request can be chosen, and leads to Project Settings.
  const accountState = github.account.state;
  const accountReason = github.reason;
  const accountReadError = github.account.error || github.account.ghError;
  const noPullRequests = useMemo(() => pullRequestsUnavailable({
    state: accountState, connected: githubConnected, reason: accountReason, error: accountReadError, browsing, onAction: openProjectSettings,
  }), [accountState, githubConnected, accountReason, accountReadError, browsing, openProjectSettings]);
  const reviewsList = (
    <ReviewsView key={reviewViewer ?? "active-gh"} expectedViewer={reviewViewer} active={workView === "reviews"} cwd={cwd}
      focus={reviewsFocus} onFocusHandled={reviewsFocusHandled} reloadSignal={github.watcher.polls}
      rulesTarget={boardIdentity} onIndicatorChange={updateReviewsNotice} onVerifiedList={setVerifiedReviewList} flows={flows.cards} reviewModels={reviewModels}
      onChoosePullRequest={choosePullRequest(githubConnected)} pullRequestsUnavailable={noPullRequests} onCheckReviewRouting={checkReviewRouting}
      sessionMarks={s.marks} onResumeReview={resumeInterruptedReview} runCommand={boardReviewRun} onOpenOriginSession={openOriginReviewSession} onOpenReviewSession={openReviewWorkspace} onFixFindings={fixFindingsFromReviews} onOpenFlow={openFlow} />
  );

  return (
    <GitHubWorkspaceContext.Provider value={github}>
    <SessionAutoReviewSupport.Provider value={s.supportsAutoReviewStatus}>
    <SessionReviewDeadlineSupport.Provider value={s.supportsReviewDeadline}>
    <AppShell
      cwd={cwd}
      identity={identity}
      host={host}
      recents={recents}
      projectNames={projectNames}
      view={view}
      onView={go}
      onProjectSettings={openProjectSettings}
      onManageProjects={() => openSettings("projects")}
      title={<span className="truncate">{view === "session" || view === "settings" ? viewTitle : `${projectName} · ${viewTitle}`}</span>}
      titleLinks={showSshGitHub ? <ProjectGitHubAccountButton host={host}
        account={{ configured: true, login: reviewViewer ?? null }} onOpen={openProjectSettings} />
        : view === "session" && <SessionSubjectLinks subject={shownSubject} flow={shownFlow}
        onOpenSubject={subject => {
          if (subject.kind === "issue") {
            if (state.sessionId) github.open({ kind: "issue-origin", origin: { sessionId: state.sessionId } });
            return;
          }
          github.open({ kind: "pr", repo: subject.repo, number: subject.number });
        }}
        onOpenFlow={openFlow} />}
      onOpenSourceIssue={sessionFlow && sessionFlags(sessionFlow).hasIssue
        ? () => github.open({ kind: "issue-origin", origin: { sessionId: sessionFlow.sessionId } }) : undefined}
      status={status}
      flowsActive={flowsActive}
      reviewsIndicator={reviewsIndicator}
      github={githubGroup}
      projects={projects.filter(project => !removedProjects?.includes(project))}
      activity={activity}
      live={live}
      onRemoveProject={removeProject}
      onCloseBackgroundProject={isTauri() ? p => void requestBackgroundProjectClose(p).catch(error => s.notify("error", errMessage(error))) : undefined}
      onOpenFolder={() => void openFolder()}
      onSwitchProject={switchProject}
      onNewWindow={(p) => void windowOpenProject(p)}
      onCloseProject={() => !isTauri() && (activity !== "idle" || queuedMessages > 0 || composer.current?.hasDrafts()) ? setConfirmClose(true) : void closeProject()}
      onPalette={() => setPalette("")}
      actions={<ProjectMenu run={runProject} runSetup={(sc) => void runSetup(sc)} onEnrich={() => setEnrich(true)} />}
    >
      {/* The session view stays mounted so the transcript and draft survive view switches. */}
      <div className="view" hidden={view !== "session"}>
        <SessionView ref={composer} onDraftsChange={setHasDrafts} s={s} cwd={cwd} host={host} projectName={projectName} sidePanelVisible={view !== "settings"} visible={view === "session"} onGoFlows={() => go("flows")} onGoSettings={() => go("settings")} onTelegramSettings={() => openSettings("integrations")} narrow={narrow} onProviders={providers.openProviders} onRouting={() => openSettings("routing")}
          reviewLinks={reviewLinks}
          reviewCards={reviewSlots.cards} pinnedReviews={autoReviewPanel ? <>{autoReviewPanel}{reviewSlots.pinned}</> : reviewSlots.pinned} pinnedReviewKeys={reviewSlots.pinnedKeys}
          githubAccount={githubAccount?.eligible ? githubAccount : undefined} onProjectSettings={openProjectSettings} />
      </div>
      {workView === "flows" ? (
        <div className="view" hidden={view !== "flows"}>
          <FlowsBoard onOpenIssue={dir => github.open({ kind: "issue-origin", origin: { flowDir: dir } })} initialOpenDir={linkedFlow} cwd={cwd} flows={flows}
            filters={flowFilters} onFiltersChange={setFlowFilters} linkedSessions={linkedSessions}
            onOpenSession={(card) => void openSessionWith(card.prUrl ?? `.metaproject/flows/${card.dir}`, card)} onWorkOn={(c, target) => void workOn(c, target)} />
        </div>
      ) : null}
      {/* Kept mounted after its first visit so mode, query, selection, filters and Back survive view switches. */}
      <MetaprojectWork cwd={cwd} view={view} workView={workView} onRebuild={rebuildGraph} onDraft={async task => {
        if (!(await openSessionWith(task))) throw new Error("Could not open a draft session.");
        showView("session");
      }} />
      {/* Mounted while hidden: it re-reads on a session review, a PR watcher poll and, while a Review runs, every minute,
          so the Reviews indicator follows those on every tab. Nothing is drawn while the account is read, so it reads once. */}
      <div className="view" hidden={view !== "reviews"}>
        <ReviewsGate state={github.account.state} reviewConnected={github.reviewConnected} reviewReason={github.reviewReason}
          ssh={sshGitHub} account={githubAccount} onChooseAccount={openProjectSettings}
          // After a failed first account read (the D7 case, owner decision 2026-12-13) Reviews renders as before Stage 4. That
          // read never holds a configured binding without a login, so of today's expression only the SSH screen (an SSH
          // project) and the Reviews list (a local one) can be reached.
          legacy={sshGitHubBlocked ?? reviewsList}>
          {reviewsList}
        </ReviewsGate>
      </div>
      {/* The full boards (§7.8), over the window: the PR board with its one ReviewWatcher, and the Issues board, as their
          screens drew them before Stage 4. They exist only while GitHub is connected. */}
      {shownBoard ? (
        <GitHubBoardModal kind={shownBoard} onClose={closeBoard}>
          {shownBoard === "pulls" ? (
            <ProjectReviewBoard key={JSON.stringify([boardViewer, localGitHub])} active cwd={cwd} flows={flows.cards} reviewModels={reviewModels} currentRepairModel={currentReviewModel} runCommand={boardReviewRun} onOpenReviewSession={openOriginReviewSession} onOpenInReviews={localBrowsing ? undefined : openInReviews}
              sessions={subjectSessions} sessionMarks={s.marks} reviewList={localBrowsing ? null : verifiedReviewList}
              onOpenSubjectSession={openPrFromBoard} onCreateFlow={createFlowFromBoard} onOpenFlow={openFlow}
              flowOffers={flowOffers} onLinkFlowOffer={linkFlowOffer} onDismissFlowOffer={dismissFlowOffer} />
          ) : (
            <IssuesView key={JSON.stringify(localGitHub)} onViewerChange={issueWork.setViewer} cwd={cwd}
              preferred={host ? undefined : reviewViewer} projectLogin={host ? boardViewer : undefined} onSettings={host ? openProjectSettings : () => openSettings("integrations")}
              request={localBrowsing ? issueRequest : undefined} readOnly={localBrowsing}
              sessions={state.sessions}
              onWork={(login, action, ref, flowDir, origin) => issueWork.run({login, action, ref, flowDir, origin})} />
          )}
        </GitHubBoardModal>
      ) : null}
      {/* After the board modal, so the issue work chooser opened from the Issues board is drawn over it. */}
      {issueWork.chooser}
      {view === "settings" ? (
        <div className="view">
          <SettingsView agentVersion={state.agentVersion} onBack={closeSettings} initialTab={settingsTab} routing={routingSettings} projects={projectsSettings({ current: identity, onCurrentSettings: openProjectSettings })} integrations={<GitHubIntegrations onRemoteLogin={localIntegrations ? undefined : remoteLogin} ssh={localIntegrations ? undefined : sshGitHub} />} telegramIntegration={host
            ? <p className="settings-row-help">Manage the Telegram bot and serve settings on {host} with the remote Keryx CLI.</p>
            : <TelegramServeSettings>{(refreshKey) => <TelegramBotSettings refreshKey={refreshKey} />}</TelegramServeSettings>} />
        </div>
      ) : null}

      {view === "session" && draftReview && !topPermission && !topAsk && !providers.request && !projectSettings && !offerGitHub &&
        <ReviewLaunchDialog key={JSON.stringify([draftReview.nonce, reviewViewer])} flows={flows.cards} defaultFlow={flowId}
          initialTarget={reviewLaunchTarget(draftReview.target, shownSubject)} models={reviewModels} loadTargets={loadReviewTargets}
          onApply={async (key, revision, options) => {
            await startSessionReview(key, revision, options, draftReview.sessionId, draftReview.prompt);
          }}
          onClose={() => s.dismissReviewDraftRequest(draftReview.nonce)} />}

      {projectSettings || offerGitHub ? (
        <ProjectGitHubSettings cwd={cwd} account={githubAccount} ssh={sshGitHub} browsing={browsing} effectiveLogin={host ? reviewViewer : undefined}
          accountError={githubAccountError} onRetryAccount={() => void refreshGitHubAccount()}
          onboarding={!projectSettings}
          onSaved={(account) => {
            github.account.applySaved(account);
            setProjectSettings(false);
          }}
          onClose={() => {
            setOnboardingDismissed(true);
            setProjectSettings(false);
          }}
          onIntegrations={() => {
            settingsProjectReturn.current = projectSettings;
            setProjectSettings(false);
            openSettings("integrations");
          }} />
      ) : null}

      {manualUpdateKey && <ManualUpdateDialog review={manualUpdateKey} onChoice={finishManualUpdate} />}
      {confirmClose && <Dialog title="Close this project?" onClose={() => setConfirmClose(false)} footer={<>
        <Button data-autofocus onClick={() => setConfirmClose(false)}>Keep project open</Button>
        <Button variant="danger" onClick={() => void closeProject()}>Close project</Button>
      </>}>
        <p>Closing stops active work and clears queued messages. Draft text and line comments are saved for reopening. Reattach files, images and folders after reopening.</p>
      </Dialog>}
      {providers.request ? <ProvidersDialog request={providers.request} api={providersApi} onClose={providers.close} /> : null}
      {enrich ? <WikiEnrichDialog listProviders={listProviders} onRun={(args, title) => void runProject(args, title)} onClose={() => setEnrich(false)} /> : null}
      {palette !== null ? <CommandPalette items={paletteItems} initialQuery={palette} onClose={() => setPalette(null)} /> : null}

      {/* Item modal under PermissionDialog / AskUserDialog so those keep focus when they open (§7.7). */}
      <GitHubItemModal
        cwd={cwd}
        hasSession={state.sessionId !== null}
        onMention={url => composer.current?.insertText(url)}
        onChooseAccount={openProjectSettings}
        onOpenInReviews={localBrowsing ? undefined : openInReviews}
        onOpenSession={card => {
          const subject = prSubject(card, github.pulls.snapshot?.repo ?? "", github.pulls.snapshot?.repositoryId ?? "");
          github.closeItem();
          void openPrSession(card, "latest", subject, card.url);
        }}
        onOpenFlow={dir => { github.closeItem(); openFlow(dir); }}
        flows={flows.cards}
        reviewModels={reviewModels}
        sessionMarks={s.marks}
        onOpenReviewSession={openOriginReviewSession}
        runCommand={boardReviewRun}
        // issue-origin on SSH-through-this-computer reads the host account (§7.4), not the local browsing login.
        requestIssues={localBrowsing && github.opened?.item.kind === "issue-origin" ? undefined : issueRequest}
        // A local project with no binding (D7) has no board or review viewer: it works with `gh`'s active login, as the Issues
        // screen did before Stage 4.
        onIssueWork={(action, ref, origin, flowDir) => issueWork.run({
          login: (origin && reviewViewer) || boardViewer || reviewViewer || ghLogin || "",
          action, ref, flowDir, origin,
        })}
        issueLogin={(github.opened?.item.kind === "issue-origin" ? reviewViewer : boardViewer) ?? reviewViewer ?? ghLogin ?? null}
        viewOnly={localBrowsing && github.opened?.item.kind !== "issue-origin"}
        ssh={sshGitHub}
        browsing={browsing}
        githubAccount={githubAccount}
      />

      {s.fatal && !(s.fatalHidden && (s.fatal.kind === "incompatible" || s.fatal.kind === "noShell")) ? (
        <FatalDialog
          host={host}
          onRestart={s.restart}
          fatal={s.fatal}
          agentVersion={state.agentVersion}
          onContinue={s.continueAnyway}
          onNewSession={() => void s.newSession()}
          leasedSessionTitle={leasedSessionTitle}
          onRetrySession={() => { if (leasedSessionId) void s.loadSession(leasedSessionId); }}
          onDismiss={s.dismissFatal}
          onSettings={() => {
            // The failure stays on the window (banner, status); only the dialog gives way to Settings.
            s.hideFatal();
            go("settings");
          }}
          onClose={() => void closeProject()}
        />
      ) : null}
      {!s.fatal && topPermission ? (
        <PermissionDialog
          key={topPermission.id}
          pending={topPermission}
          modeId={state.modes?.currentModeId ?? null}
          queued={s.permissions.length - 1}
          onAnswer={s.answerPermission}
        />
      ) : null}
      {!s.fatal && !topPermission && topAsk ? <AskUserDialog key={topAsk.id} pending={topAsk} onAnswer={s.answerAsk} onSendToTelegram={s.projectTelegramQuestion} /> : null}
    </AppShell>
    </SessionReviewDeadlineSupport.Provider>
    </SessionAutoReviewSupport.Provider>
    </GitHubWorkspaceContext.Provider>
  );
}
