import { IconButton, Button } from "../components/Button";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { onAgentTerminal, onBrowserEvent } from "../platform/panels";
import { Icon } from "../components/Icon";
import { setPrefs, usePrefs, type SideGroup, type SideSub } from "../lib/prefs";
import { WidthResizer } from "../components/WidthResizer";
import { Spinner } from "../components/ui";
import { Tabs, type TabItem } from "../components/Tabs";
import { closeSidePanel, openSideGroup, sideSubFor } from "./sideGroups";
import { slotRef, useSessionSideMeta, type SideSlot } from "./sideSlots";

const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
const BrowserPanel = lazy(() => import("./BrowserPanel").then((m) => ({ default: m.BrowserPanel })));
const FilesPanel = lazy(() => import("./FilesPanel").then((m) => ({ default: m.FilesPanel })));

const GROUP_LABEL: Record<Exclude<SideGroup, "github">, string> = {
  session: "Session",
  code: "Code",
  terminal: "Terminal",
  browser: "Browser",
};

/** The agent used a panel tool: show that group, even when the panel is closed. */
function useAgentReveal(): void {
  useEffect(() => {
    let live = true;
    const offs: Array<() => void> = [];
    const keep = (u: () => void) => (live ? offs.push(u) : u());
    void onAgentTerminal(() => openSideGroup("terminal")).then(keep);
    void onBrowserEvent((e) => {
      if (e.kind === "show") openSideGroup("browser");
    }).then(keep);
    return () => {
      live = false;
      offs.forEach((u) => u());
    };
  }, []);
}

/** The right side panel: one open group, optional sub-tabs, content (navigation Stage 3). */
export function SidePanel({
  cwd,
  visible = true,
  remoteHost,
  minWidth,
  maxWidth,
  showOpenInSessions = false,
  onOpenInSessions,
}: {
  minWidth: number;
  maxWidth: number;
  cwd: string;
  visible?: boolean;
  remoteHost?: string;
  showOpenInSessions?: boolean;
  onOpenInSessions?: () => void;
}) {
  const prefs = usePrefs();
  const sessionMeta = useSessionSideMeta();
  useAgentReveal();
  const group = prefs.sidePanel;
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const [shown, setShown] = useState<ReadonlySet<SideGroup>>(new Set());
  if (group && group !== "github" && !shown.has(group)) setShown(new Set([...shown, group]));

  const sessionTabs = buildSessionTabs(sessionMeta.supportsTasks, sessionMeta.supportsSchedules);
  const sub =
    group === "session" || group === "code" || group === "github"
      ? sideSubFor(group, prefs.sidePanelSub)
      : "overview";
  const activeSub =
    group === "session" && !sessionTabs.some((t) => t.id === sub) ? sessionTabs[0]!.id : sub;
  useEffect(() => {
    if (group === "session" && activeSub !== sub) {
      openSideGroup("session", activeSub as SideSub["session"]);
    }
  }, [group, activeSub, sub]);

  if (!group || group === "github") return null;

  const codeTabs: TabItem<SideSub["code"]>[] = [
    { id: "changes", label: "Changes" },
    { id: "files", label: "Files" },
  ];
  const tabs = group === "session" ? sessionTabs : group === "code" ? codeTabs : null;
  const showTabs = tabs !== null && tabs.length > 1;
  const sessionSlot = `session:${activeSub}` as SideSlot;

  return (
    <aside id={panelId} ref={panel} className="side-panel" aria-label="Side panel" hidden={!visible}>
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
          idBase={`side-${group}`}
        />
      ) : null}
      <div className="side-body">
        <Suspense fallback={<Spinner size={14} />}>
          {(shown.has("terminal") || group === "terminal") && (
            <div className="side-pane" hidden={group !== "terminal"}>
              <TerminalPanel cwd={cwd} />
            </div>
          )}
          {(shown.has("browser") || group === "browser") && (
            <div className="side-pane" hidden={group !== "browser"}>
              <BrowserPanel cwd={cwd} remoteHost={remoteHost} visible={visible && group === "browser"} />
            </div>
          )}
          {group === "code" && (shown.has("code") || activeSub === "files") ? (
            <div className="side-pane" hidden={activeSub !== "files"}>
              <FilesPanel cwd={cwd} visible={visible && activeSub === "files"} />
            </div>
          ) : null}
        </Suspense>
        {group === "session" ? (
          <div key={sessionSlot} className="side-pane side-slot" data-slot={sessionSlot} ref={slotRef(sessionSlot)} />
        ) : null}
        {group === "code" && activeSub === "changes" ? (
          <div key="code:changes" className="side-pane side-slot" data-slot="code:changes" ref={slotRef("code:changes")} />
        ) : null}
      </div>
    </aside>
  );
}

function buildSessionTabs(supportsTasks: boolean, supportsSchedules: boolean): TabItem<SideSub["session"]>[] {
  const tabs: TabItem<SideSub["session"]>[] = [
    { id: "overview", label: "Overview" },
    { id: "agents", label: "Agents" },
  ];
  if (supportsTasks) tabs.push({ id: "tasks", label: "Tasks" });
  if (supportsSchedules) tabs.push({ id: "schedules", label: "Schedules" });
  return tabs;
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
