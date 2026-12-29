import { panelSessionScope } from "./panelSessionScope";
import { IconButton, Button } from "../components/Button";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { onAgentFolio } from "../platform/folios";
import { onAgentTerminal } from "../platform/panels";
import { openFolio } from "./folioBus";
import { useBrowserActivity } from "./browserActivity";
import { Icon } from "../components/Icon";
import { DOCUMENT_CHAT_MIN, setPrefs, usePrefs, type SideGroup, type SideSub } from "../lib/prefs";
import { WidthResizer } from "../components/WidthResizer";
import { EmptyState, Spinner } from "../components/ui";
import { tabPanelProps, Tabs, type TabItem } from "../components/Tabs";
import { closeSidePanel, openSideGroup, sessionSubsFor, useShownSide } from "./sideGroups";
import { slotRef, useCodeBranch, useSessionSideMeta, type SideSlot } from "./sideSlots";

const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
const BrowserPanel = lazy(() => import("./BrowserPanel").then((m) => ({ default: m.BrowserPanel })));
const FolioPanel = lazy(() => import("./FolioPanel").then((m) => ({ default: m.FolioPanel })));
const FilesPanel = lazy(() => import("./FilesPanel").then((m) => ({ default: m.FilesPanel })));

const GROUP_LABEL: Record<SideGroup, string> = {
  session: "Session",
  code: "Code",
  terminal: "Terminal",
  browser: "Browser",
  folios: "Folios",
  github: "GitHub",
};

const GITHUB_TABS: TabItem<SideSub["github"]>[] = [
  { id: "pulls", label: "Pull requests" },
  { id: "issues", label: "Issues" },
];

/** The GitHub group's head meta and its content, from the project window (it holds the GitHub layer's callers). */
export interface SideGitHubGroup {
  head: ReactNode;
  content: ReactNode;
}

/** The panes the panel itself draws and keeps mounted once shown (the rest are the session view's portals). */
type KeptPane = "terminal" | "browser" | "folios" | "files";

const SESSION_SUB_LABEL: Record<SideSub["session"], string> = {
  overview: "Overview",
  agents: "Agents",
  tasks: "Tasks",
  schedules: "Schedules",
};

const revealBrowser = () => openSideGroup("browser");

/** The agent used a terminal tool or showed a folio: show that group, even when the panel is closed. */
function useAgentReveal(sessionId: string | null): void {
  const shownSession = useRef(sessionId);
  shownSession.current = sessionId;
  useEffect(() => {
    let live = true;
    const offs: Array<() => void> = [];
    const keep = (u: () => void) => (live ? offs.push(u) : u());
    void onAgentTerminal((tab) => { if (live && (tab.sessionId ?? null) === shownSession.current) openSideGroup("terminal"); }).then(keep);
    void onAgentFolio((folio) => { if (live && folio.sessionId === shownSession.current) openFolio(folio.path); }).then(keep);
    return () => {
      live = false;
      offs.forEach((u) => u());
    };
  }, []);
}

/** The right side panel: one open group, optional sub-tabs, content (navigation Stage 3; GitHub since Stage 4). */
export function SidePanel({
  cwd,
  visible = true,
  remoteHost,
  minWidth,
  maxWidth,
  showOpenInSessions = false,
  onOpenInSessions,
  github,
  document,
  onOpenFlow,
}: {
  minWidth: number;
  maxWidth: number;
  cwd: string;
  visible?: boolean;
  remoteHost?: string;
  showOpenInSessions?: boolean;
  onOpenInSessions?: () => void;
  /** Set while the panel is the document in the centre and the chat is on its right (`documentLayout`). */
  document?: { chat: number; chatMax: number } | undefined;
  onOpenFlow?: ((dir: string) => void) | undefined;
  /** The GitHub group, given only while GitHub is connected; without it the panel draws nothing for that group. */
  github?: SideGitHubGroup | undefined;
}) {
  const prefs = usePrefs();
  const sessionMeta = useSessionSideMeta();
  const codeBranch = useCodeBranch();
  // The same resolved sub-tabs the session view portals into: a Session sub-tab the shown session lacks shows as
  // Overview without touching the remembered one.
  const view = useShownSide();
  const browserScope = panelSessionScope(sessionMeta.sessionId);
  useAgentReveal(browserScope);
  const browserActivity = useBrowserActivity(cwd, browserScope, revealBrowser);
  const group = view.group;
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  // Terminal, Browser and Files mount when first shown and then stay (hidden) while the panel is open, so switching
  // groups or sub-tabs keeps their tabs, tree and search; as before Stage 3, a terminal is not started for a panel
  // opened on another group.
  const pane: KeptPane | null =
    group === "terminal" || group === "browser" || group === "folios" ? group : group === "code" && view.code === "files" ? "files" : null;
  const [shown, setShown] = useState<ReadonlySet<KeptPane>>(new Set());
  if (pane && !shown.has(pane)) setShown(new Set([...shown, pane]));

  if (!group || (group === "github" && !github)) return null;

  const activeSub = group === "session" ? view.session : group === "github" ? view.github : view.code;
  const sessionTabs: TabItem<SideSub["session"]>[] = sessionSubsFor(sessionMeta).map((id) => ({ id, label: SESSION_SUB_LABEL[id] }));
  const codeTabs: TabItem<SideSub["code"]>[] = [
    { id: "changes", label: "Changes" },
    { id: "files", label: "Files" },
  ];
  const tabs = group === "session" ? sessionTabs : group === "code" ? codeTabs : group === "github" ? GITHUB_TABS : null;
  // No session shown: every Session sub-tab is the same empty screen (AC6), so there is no row to choose from.
  const noSession = group === "session" && !sessionMeta.sessionId;
  const showTabs = !noSession && tabs !== null && tabs.length > 1;
  const idBase = `side-${group}`;
  // The pane that holds the chosen sub-tab's content is the tab row's panel; hidden kept panes are not.
  const subPanel = showTabs ? tabPanelProps(idBase, activeSub) : undefined;
  const sessionSlot = `session:${activeSub}` as SideSlot;

  return (
    <aside id={panelId} ref={panel} className="side-panel" aria-label="Side panel" hidden={!visible}>
      {document ? (
        <DocumentResizer panel={panel} panelId={panelId} {...document} />
      ) : (
        <WidthResizer
          panel={panel}
          panelId={panelId}
          width={prefs.sidePanelWidth}
          min={minWidth}
          max={maxWidth}
          edge="left"
          className="side-resize"
          label="Resize side panel"
          onResize={(sidePanelWidth) => setPrefs({ sidePanelWidth })}
        />
      )}
      <div className="side-head">
        <div className="side-group-head">
          <strong className="side-group-title">{GROUP_LABEL[group]}</strong>
          {group === "session" ? (
            <SessionHeadMeta
              sessionId={sessionMeta.sessionId}
              title={sessionMeta.title}
              showOpenInSessions={showOpenInSessions}
              onOpenInSessions={onOpenInSessions}
            />
          ) : group === "code" && codeBranch ? (
            <span className="side-group-meta">
              <Icon name="branch" size={12} />
              <span className="truncate" title={`Branch ${codeBranch}`}>
                {codeBranch}
              </span>
            </span>
          ) : group === "github" && github ? (
            <span className="side-group-meta">{github.head}</span>
          ) : null}
        </div>
        <span className="grow" />
        <IconButton size="sm" onClick={() => closeSidePanel()} label="Close side panel" title="Close panel">
          <Icon name="x" size={13} />
        </IconButton>
      </div>
      {showTabs && tabs ? (
        <Tabs
          label={`${GROUP_LABEL[group]} sections`}
          className="side-group-tabs"
          tabs={tabs}
          value={activeSub as never}
          onChange={(id) => openSideGroup(group, id as never)}
          idBase={idBase}
        />
      ) : null}
      <div className="side-body">
        <Suspense fallback={<Spinner size={14} />}>
          {(shown.has("terminal") || pane === "terminal") && (
            <div className="side-pane" hidden={pane !== "terminal"}>
              <TerminalPanel cwd={cwd} sessionId={browserScope} visible={visible && pane === "terminal"} />
            </div>
          )}
          {(shown.has("browser") || pane === "browser") && (
            <div className="side-pane" hidden={pane !== "browser"}>
              <BrowserPanel
                cwd={cwd}
                sessionId={browserScope}
                pickSessionId={sessionMeta.sessionId}
                activity={browserActivity}
                remoteHost={remoteHost}
                visible={visible && pane === "browser"}
              />
            </div>
          )}
          {(shown.has("folios") || pane === "folios") && (
            <div className="side-pane" hidden={pane !== "folios"}>
              <FolioPanel cwd={cwd} visible={visible && pane === "folios"} onOpenFlow={onOpenFlow} />
            </div>
          )}
          {(shown.has("files") || pane === "files") && (
            <div className="side-pane" hidden={pane !== "files"} {...(pane === "files" ? subPanel : undefined)}>
              <FilesPanel cwd={cwd} visible={visible && pane === "files"} />
            </div>
          )}
        </Suspense>
        {noSession ? (
          <div className="side-pane side-empty">
            <EmptyState
              icon="activity"
              title="No session"
              actions={
                showOpenInSessions && onOpenInSessions ? (
                  <Button size="sm" onClick={onOpenInSessions}>
                    Go to Sessions
                  </Button>
                ) : undefined
              }
            >
              Open a session to see this.
            </EmptyState>
          </div>
        ) : group === "session" ? (
          <div key={sessionSlot} className="side-pane side-slot" data-slot={sessionSlot} ref={slotRef(sessionSlot)} {...subPanel} />
        ) : null}
        {group === "code" && activeSub === "changes" ? (
          <div key="code:changes" className="side-pane side-slot" data-slot="code:changes" ref={slotRef("code:changes")} {...subPanel} />
        ) : null}
        {group === "github" && github ? (
          <div key="github" className="side-pane github-pane" {...subPanel}>
            {github.content}
          </div>
        ) : null}
      </div>
    </aside>
  );
}

/** The line between the document and the chat on its right. What is stored is the chat's width: the document takes the rest. */
function DocumentResizer({ panel, panelId, chat, chatMax }: { panel: RefObject<HTMLElement | null>; panelId: string; chat: number; chatMax: number }) {
  const width = panel.current?.offsetWidth ?? 0;
  // The document and the chat share one room, so the panel's own limits follow from the chat's.
  const room = width + chat;
  return (
    <WidthResizer
      panel={panel}
      panelId={panelId}
      width={width}
      min={room - chatMax}
      max={room - DOCUMENT_CHAT_MIN}
      edge="right"
      className="side-resize"
      label="Resize document"
      onResize={(next) => setPrefs({ documentChatWidth: room - next })}
    />
  );
}

function SessionHeadMeta({
  sessionId,
  title,
  showOpenInSessions,
  onOpenInSessions,
}: {
  sessionId: string | null;
  title: string | null;
  showOpenInSessions: boolean;
  onOpenInSessions?: () => void;
}) {
  if (!sessionId) {
    return <span className="side-group-meta side-group-meta-muted">No session</span>;
  }
  return (
    <span className="side-group-meta">
      <span className="truncate" title={title ?? sessionId}>
        {title || sessionId}
      </span>
      {showOpenInSessions && onOpenInSessions ? (
        <Button size="sm" variant="ghost" onClick={onOpenInSessions}>
          Open in Sessions
        </Button>
      ) : null}
    </span>
  );
}
