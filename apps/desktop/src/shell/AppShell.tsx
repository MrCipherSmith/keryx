import { IconButton } from "../components/Button";
import { useWindowWidth } from "../lib/useWindowWidth";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isTauri, listen } from "../platform/backend";
import { basename } from "../lib/format";
import { documentLayout, fitSidePanelWidth, sidePanelOverlays, SIDE_PANEL_MIN, SIDE_PANEL_MAX, MOD, usePrefs, type SideGroup } from "../lib/prefs";
import { SidePanel, type SideGitHubGroup } from "../panels/SidePanel";
import { SideRail } from "../panels/SideRail";
import { toggleSideGroup } from "../panels/sideGroups";
import { flowDraftOf, useShownFolio } from "../panels/folioBus";
import { slotRef } from "../panels/sideSlots";
import { ConsentDialog } from "../panels/ConsentDialog";
import { overlayOpen } from "../components/ui";
import { Icon, type IconName } from "../components/Icon";
import { BrandMark } from "../components/BrandMark";
import { Menu, type MenuItem } from "../components/Menu";
import { Kbd } from "../components/ui";
import { projectHue, projectInitials, type ProjectActivity } from "./projectRail";
import type { LiveProject } from "../platform/projects";
import type { ReviewsTabIndicator } from "../reviews/ReviewsView";
import { WhatWaitsLine } from "./WhatWaitsLine";
import type { WaitClause, WaitTarget } from "./whatWaits";

/** `assistant` and `schedules` are global like `settings`: they belong to no project, so the project menu is not drawn there. */
export type View = "session" | "flows" | "reviews" | "metaproject" | "assistant" | "schedules" | "settings";
/** The view a project switch lands on: the Assistant and Schedules are opened only from their rail buttons, every other view is kept. */
export function leaveAssistant(view: View): View {
  return view === "assistant" || view === "schedules" ? "session" : view;
}

/** Views that belong to no project: no rail, no project menu and no project side panel. */
export function isGlobalView(view: View | undefined): boolean {
  return view === "assistant" || view === "schedules" || view === "settings";
}

/**
 * The project menu in order (spec §3.2, D5): never hidden; `MOD`+digit follows the order. Pull requests and Issues are
 * not modules: they live in the GitHub side-panel group, with the full boards in the board modal (navigation Stage 4).
 */
export const PROJECT_VIEWS = [
  { id: "session", label: "Sessions", icon: "chat", shortcut: `${MOD}1` },
  { id: "flows", label: "Flows", icon: "board", shortcut: `${MOD}2` },
  { id: "reviews", label: "Reviews", icon: "checklist", shortcut: `${MOD}3` },
  { id: "metaproject", label: "Metaproject", icon: "branch", shortcut: `${MOD}4` },
] as const;

/** The project tab a `MOD`+digit key opens: the digit is the tab's position in `PROJECT_VIEWS`; a later digit opens nothing. */
export function projectViewForKey(key: string): (typeof PROJECT_VIEWS)[number]["id"] | undefined {
  return /^[1-9]$/.test(key) ? PROJECT_VIEWS[Number(key) - 1]?.id : undefined;
}

/**
 * With `titleBarStyle: "Overlay"` the web view runs under the traffic lights and
 * the window has no native title bar height; leave room for the lights then.
 * With a standard title bar the inset collapses to normal padding.
 */
function useTitlebarInset(): boolean {
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    const check = () => setOverlay(window.outerHeight - window.innerHeight < 8);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  return overlay;
}

interface ShellProps {
  cwd: string;
  identity?: string;
  host?: string;
  recents: string[];
  view: View;
  onView: (v: View) => void;
  /** Shows a flow on the Flows board. */
  onOpenFlow?: (dir: string) => void;
  onProjectSettings?: () => void;
  onManageProjects?: () => void;
  projectNames?: ReadonlyMap<string, string>;
  title: ReactNode;
  /** Links shown beside the session title (its Subject and Flow). */
  titleLinks?: ReactNode;
  onOpenSourceIssue?: () => void;
  status: { tone: "ok" | "busy" | "warn" | "danger" | "idle"; label: string; detail?: string };
  flowsActive: number;
  reviewsIndicator?: ReviewsTabIndicator;
  /** The clauses of the "what waits for you" line (see `whatWaitsClauses`); the line is not drawn while there are none. */
  whatWaits?: readonly WaitClause[];
  /** A clause was pressed: show the view it leads to. */
  onWhatWaits?: (target: WaitTarget, clause: WaitClause) => void;
  /** The GitHub side-panel group, given only while GitHub is connected (§7.2); without it that group takes no room. */
  github?: SideGitHubGroup | undefined;
  /** The projects on the rail, in the user's order; `cwd` is one of them. */
  projects: string[];
  /** This window's project's live state. */
  activity: ProjectActivity;
  /** The assistant chat's state (an approval waiting, a turn running), shown on the rail's Assistant item. */
  assistantAttention?: ProjectActivity;
  /** Every project running in a window of the app, this one and those in the background. */
  live: LiveProject[];
  onRemoveProject: (cwd: string) => void;
  onCloseBackgroundProject?: (cwd: string) => void;
  onOpenFolder: () => void;
  onSwitchProject: (cwd: string) => void;
  onNewWindow: (cwd: string) => void;
  onCloseProject: () => void;
  onPalette: () => void;
  /** Title-bar controls before the palette button (the Project menu). */
  actions?: ReactNode;
  children: ReactNode;
}

/** When the page last toggled a group from a shortcut; the native menu's echo of that key press is ignored. */
let lastToggle = 0;

/**
 * A panel shortcut from the native menu (`menu://panel`). The menu also sees keys the page already
 * handled; a toggle the page made a moment ago is that same key press and is not repeated.
 */
export function onMenuPanel(id: string, openPalette: () => void): void {
  if (overlayOpen() && id !== "palette") return;
  if (id === "palette") openPalette();
  else if ((id === "terminal" || id === "browser") && Date.now() - lastToggle > 250) {
    lastToggle = Date.now();
    toggleSideGroup(id);
  }
}

/** `Ctrl+\`` toggles the terminal, `Cmd+Shift+B` the browser; caught before a focused terminal sees them. */
export function sidePanelShortcut(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): SideGroup | null {
  if (e.altKey) return null;
  if (e.code === "Backquote" && e.ctrlKey && !e.metaKey) return "terminal";
  if (e.code === "KeyB" && e.metaKey && e.shiftKey && !e.ctrlKey) return "browser";
  return null;
}

function useSidePanelShortcuts(openPalette: () => void): void {
  const palette = useRef(openPalette);
  palette.current = openPalette;
  useEffect(() => {
    let off: (() => void) | null = null;
    let live = true;
    void listen<string>("menu://panel", (id) => onMenuPanel(id, () => palette.current())).then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const group = sidePanelShortcut(e);
      if (!group || overlayOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      lastToggle = Date.now();
      toggleSideGroup(group);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** The session sidebar shows beside the chat in a window at least this wide (`useNarrow` in App). */
const SIDEBAR_WINDOW_MIN = 1000;

export function AppShell(p: ShellProps) {
  const overlay = useTitlebarInset();
  const prefs = usePrefs();
  const windowWidth = useWindowWidth();
  useSidePanelShortcuts(p.onPalette);
  const showRail = !isGlobalView(p.view);
  // A remembered GitHub group is drawn only while the window gives it; the work area keeps the room otherwise.
  const side = prefs.sidePanel !== null && (prefs.sidePanel !== "github" || !!p.github) && showRail;
  const sidebar = prefs.sessionSidebar && windowWidth >= SIDEBAR_WINDOW_MIN ? prefs.sessionSidebarWidth : 0;
  const sideWidth = fitSidePanelWidth(prefs.sidePanelWidth, windowWidth, sidebar);
  const over = side && sidePanelOverlays(windowWidth, sidebar);
  // A flow's draft is the document in the centre of Sessions, with the chat, unchanged, on its right.
  const shownFolio = useShownFolio();
  const document = side && prefs.sidePanel === "folios" && p.view === "session" && flowDraftOf(shownFolio) !== undefined
    ? documentLayout(windowWidth, sidebar, prefs.documentChatWidth) : undefined;
  // The Pull requests indicator is on the GitHub rail button since Stage 4; the menu keeps the Reviews one.
  const reviewsNotice = p.reviewsIndicator === "attention" ? "Review waiting on you" : "";
  return (
    <div
      className={`app-shell${overlay ? " titlebar-overlay" : ""}${showRail ? " with-side-rail" : ""}${side ? (document ? " side-document" : over ? " side-over" : " with-side") : ""}`}
      style={document ? ({ "--document-left": `${document.left}px`, "--document-chat": `${document.chat}px` } as React.CSSProperties)
        : side ? ({ "--side-w": `${sideWidth}px` } as React.CSSProperties) : undefined}
    >
      <TitleBar {...p} />
      <ProjectRail {...p} cwd={p.identity ?? p.cwd} />
      <main className="app-main" id="main">
        {!isGlobalView(p.view) && (
          <nav className="project-views" aria-label={`Project views for ${basename(p.cwd)}`}>
            {PROJECT_VIEWS.map(({ id, label, icon, shortcut }) => {
              const notice = id === "reviews" ? reviewsNotice : "";
              return <button key={id} aria-current={p.view === id ? "page" : undefined}
                title={`${label} (${shortcut})${notice ? " · " + notice : ""}`} onClick={() => p.onView(id)}>
                <Icon name={icon} size={15} />
                {label}
                {notice && <>
                  <span className="review-tab-dot reviews-tab-dot" data-indicator={p.reviewsIndicator} aria-hidden="true" />
                  <span className="sr-only">, {notice}</span>
                </>}
                {id === "flows" && p.flowsActive > 0 && <span className="sr-only">, {p.flowsActive} active flows</span>}
              </button>;
            })}
          </nav>
        )}
        {!isGlobalView(p.view) && p.whatWaits && p.onWhatWaits ? <WhatWaitsLine clauses={p.whatWaits} onOpen={p.onWhatWaits} /> : null}
        <div className="project-content">{p.children}</div>
      </main>
      <SidePanel
        minWidth={fitSidePanelWidth(SIDE_PANEL_MIN, windowWidth, sidebar)}
        maxWidth={fitSidePanelWidth(SIDE_PANEL_MAX, windowWidth, sidebar)}
        cwd={p.cwd}
        remoteHost={p.host}
        visible={showRail}
        showOpenInSessions={p.view !== "session"}
        onOpenInSessions={() => p.onView("session")}
        github={p.github}
        document={document}
        onOpenFlow={p.onOpenFlow}
      />
      <SideRail visible={showRail} />
      <ConsentDialog />
    </div>
  );
}

function TitleBar(p: ShellProps) {
  const { cwd, recents, title, status, onOpenFolder, onSwitchProject, onNewWindow, onCloseProject, onPalette } = p;
  const [menu, setMenu] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const identity = p.identity ?? cwd;
  const location = p.host ? `${p.host}:${cwd}` : cwd;
  const others = recents.filter((r) => r !== identity).slice(0, 8);
  const items: MenuItem[] = [
    { kind: "header", id: "h-current", label: <span className="truncate" title={location}>{location}</span> },
    ...(p.onProjectSettings ? [{ id: "project-settings", label: "Project Settings", icon: "settings" as const, onSelect: p.onProjectSettings }] : []),
    ...(p.onManageProjects ? [{ id: "manage-projects", label: "Manage Projects", icon: "folder" as const, onSelect: p.onManageProjects }] : []),
    { id: "open", label: "Add Project…", icon: "folderOpen", hint: `${MOD}O`, onSelect: onOpenFolder },
    { id: "newwin", label: "Open this folder in a new window", icon: "external", onSelect: () => onNewWindow(identity) },
    ...(others.length
      ? ([{ kind: "separator", id: "s1" }, { kind: "header", id: "h-recent", label: "Recent projects" }] as MenuItem[])
      : []),
    ...others.map<MenuItem>((r) => ({
      id: `r-${r}`,
      label: p.projectNames?.get(r) ?? basename(r),
      description: <span className="truncate">{r}</span>,
      icon: "folder",
      onSelect: () => onSwitchProject(r),
    })),
    { kind: "separator", id: "s2" },
    { id: "close", label: p.host ? "Disconnect from SSH" : "Close project", icon: "x", onSelect: onCloseProject },
  ];
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" data-tauri-drag-region>
        <button
          ref={btn}
          className="project-switcher"
          onClick={() => setMenu((m) => !m)}
          aria-haspopup="menu"
          aria-expanded={menu}
          title={location}
        >
          <Icon name="folder" size={14} />
          <span className="truncate">{p.projectNames?.get(identity) ?? basename(cwd)}</span>
          <Icon name="chevronDown" size={12} />
        </button>
        {menu ? <Menu anchor={btn.current} items={items} onClose={() => setMenu(false)} label="Project" width={320} /> : null}
        <div className="titlebar-title" data-tauri-drag-region>{title}</div>
        {p.titleLinks}
        {p.view === "session" && <div className="titlebar-session-controls" ref={slotRef("sessionControls")} />}
      </div>
      <div className="titlebar-right" data-tauri-drag-region>
        {p.view === "session" && p.onOpenSourceIssue && <IconButton label="Open source issue"
          title="Open source issue" onClick={p.onOpenSourceIssue}><Icon name="circleDot" size={15} /></IconButton>}
        {p.actions}
        <button className="palette-btn" onClick={onPalette} aria-label="Commands and sessions" title="Commands and sessions">
          <Icon name="search" size={13} />
          <span>Commands</span>
          <Kbd>{MOD}K</Kbd>
        </button>
        <span className={`conn conn-${status.tone}`} title={status.detail ?? status.label} role="status">
          <span className="conn-dot" />
          {status.label}
        </span>
      </div>
    </header>
  );
}

const ACTIVITY_LABEL: Record<ProjectActivity, string> = {
  action: "needs your answer",
  busy: "working",
  idle: "",
};

/** One project on the rail: its initials, a status dot, the full path on hover. */
function ProjectButton({
  path,
  configuredName,
  current,
  active,
  activity,
  running,
  onOpen,
  onMenu,
}: {
  path: string;
  configuredName?: string;
  current: boolean;
  active: boolean;
  activity: ProjectActivity;
  /** Kept running in the background. */
  running: boolean;
  onOpen: () => void;
  onMenu: (anchor: HTMLElement) => void;
}) {
  const remote = /^ssh:([^:]+):(\/.*)$/u.exec(path);
  const name = configuredName ?? (remote ? (basename(remote[2]!) || remote[1]!) : basename(path));
  const label = remote ? `${name}, SSH to ${remote[1]}` : name;
  const state = ACTIVITY_LABEL[activity];
  const where = current ? " (open)" : running ? " (running in the background)" : "";
  const tip = `${label}${where}${state ? ` · ${state}` : ""}\n${remote ? remote[2] : path}`;
  return (
    <button
      className={`rail-project${active ? " is-active" : ""}${current ? " is-current" : ""}${running ? " is-running" : ""}`}
      style={{ "--project-hue": projectHue(path) } as React.CSSProperties}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.currentTarget);
      }}
      aria-current={current || undefined}
      aria-label={`${label}${state ? `, ${state}` : ""}`}
      title={tip}
    >
      <span className="rail-project-mark">{projectInitials(name)}</span>
      {remote && <span className="rail-ssh-badge" aria-hidden="true"><Icon name="terminal" size={13} strokeWidth={2} /></span>}
      {activity !== "idle" ? <span className={`rail-dot rail-dot-${activity}`} aria-hidden /> : null}
    </button>
  );
}

type RailProps = Pick<ShellProps, "cwd" | "projects" | "activity" | "live" | "onSwitchProject" | "onOpenFolder" | "onNewWindow" | "onRemoveProject" | "onCloseBackgroundProject" | "projectNames" | "assistantAttention">
  & Partial<Pick<ShellProps, "view" | "onView">>;

const ASSISTANT_ATTENTION_LABEL: Record<ProjectActivity, string> = {
  action: "an approval waits for you",
  busy: "answering",
  idle: "",
};

export function ProjectRail(p: RailProps) {
  const { view, onView, cwd, projects, activity, live, onSwitchProject, onOpenFolder, onNewWindow, onRemoveProject, onCloseBackgroundProject } = p;
  // Said while the chat is not on screen here: a send to a project may have switched this window away from it.
  const assistantState = view === "assistant" ? "idle" : (p.assistantAttention ?? "idle");
  const assistantNote = ASSISTANT_ATTENTION_LABEL[assistantState];
  const [menu, setMenu] = useState<{ path: string; anchor: HTMLElement } | null>(null);
  const items: MenuItem[] = menu
    ? [
        { kind: "header", id: "h", label: <span className="truncate" title={menu.path}>{menu.path}</span> },
        ...(menu.path !== cwd ? [{ id: "open", label: "Open here", icon: "folder" as IconName, onSelect: () => onSwitchProject(menu.path) }] : []),
        { id: "win", label: "Open in a new window", icon: "external", onSelect: () => onNewWindow(menu.path) },
        ...(onCloseBackgroundProject && menu.path !== cwd && live.some(l => l.cwd === menu.path && !l.visible)
          ? [{ id: "close", label: "Close background project…", icon: "x" as const, onSelect: () => onCloseBackgroundProject(menu.path) }] : []),
        ...(menu.path !== cwd ? [{ id: "rm", label: "Remove from the bar", icon: "x" as IconName, onSelect: () => onRemoveProject(menu.path) }] : []),
      ]
    : [];
  return (
    <nav className="rail" aria-label={onView ? "Projects and settings" : "Projects"}>
      <div className="rail-projects" role="list" aria-label="Projects">
        {projects.map((path) => (
          <div role="listitem" key={path}>
            <ProjectButton
              path={path}
              configuredName={p.projectNames?.get(path)}
              current={path === cwd}
              active={path === cwd && !isGlobalView(view)}
              activity={path === cwd ? activity : (live.find((l) => l.cwd === path)?.activity ?? "idle")}
              running={path !== cwd && live.some((l) => l.cwd === path)}
              onOpen={() => (path === cwd ? onView?.("session") : onSwitchProject(path))}
              onMenu={(anchor) => setMenu({ path, anchor })}
            />
          </div>
        ))}
        <button className="rail-project rail-add" onClick={onOpenFolder} title={`Add a project (${MOD}O)`} aria-label="Add a project">
          <Icon name="plus" size={16} />
        </button>
      </div>
      {menu ? <Menu anchor={menu.anchor} items={items} onClose={() => setMenu(null)} label="Project" width={300} /> : null}
      <div className="grow" />
      {onView && <button className={`rail-btn${view === "schedules" ? " is-active" : ""}`} onClick={() => onView("schedules")}
        aria-current={view === "schedules" ? "page" : undefined} title="Schedules">
        <Icon name="clock" size={18} />
        <span className="rail-label">Schedules</span>
      </button>}
      {onView && <button className={`rail-btn${view === "assistant" ? " is-active" : ""}`} onClick={() => onView("assistant")}
        aria-current={view === "assistant" ? "page" : undefined} title={assistantNote ? `Assistant · ${assistantNote}` : "Assistant"}
        aria-label={assistantNote ? `Assistant, ${assistantNote}` : undefined}>
        <BrandMark className="rail-mark" />
        <span className="rail-label">Assistant</span>
        {assistantState !== "idle" ? <span className={`rail-dot rail-dot-${assistantState}`} aria-hidden /> : null}
      </button>}
      {onView && <button className={`rail-btn${view === "settings" ? " is-active" : ""}`} onClick={() => onView("settings")}
        aria-current={view === "settings" ? "page" : undefined} title={`Settings (${MOD},)`}>
        <Icon name="settings" size={18} />
        <span className="rail-label">Settings</span>
      </button>}
    </nav>
  );
}
