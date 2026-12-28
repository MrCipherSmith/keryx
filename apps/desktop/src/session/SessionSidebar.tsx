import { Button, IconButton } from "../components/Button";
import { ExternalBadge } from "./ExternalBadge";
import { TerminalChildBadge } from "./TerminalChildBadge";
import { isTerminalBackedRuntime } from "./delegateTerminals";
import { memo, useCallback, useMemo, useState, useId, useRef } from "react";
import { sessionFlags, type SessionInfo } from "../acp/types";
import { absoluteTime, relativeTime } from "../lib/format";
import { MOD, setPrefs, usePrefs, SESSION_SIDEBAR_MIN, SESSION_SIDEBAR_MAX } from "../lib/prefs";
import { useWindowWidth } from "../lib/useWindowWidth";
import { WidthResizer } from "../components/WidthResizer";
import { Icon } from "../components/Icon";
import { Menu, type MenuItem } from "../components/Menu";
import { Dialog, Spinner } from "../components/ui";
import { partitionSubagents, runningSubagents, shownStatus, statusLabel, type Subagent } from "./activity";
import { branchState, childHandle } from "./children";
import { TierBadge } from "./ChildPanel";
import { lostText, type SessionMark } from "./reducer";
import { NOT_VIEWED_LABEL, showsNotViewed } from "./nextToCheck";
import { HUB_GROUP_LABEL, HubSessionsGroup, matchingHubRows, useHubRows, type HubSessionsAccess } from "./HubSessionsGroup";

const NO_KIDS: readonly Subagent[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
import { countViews, depthOf, groupSessions, sessionListTitle, sessionListTooltip, type SidebarView } from "./sessionGroups";

interface Props {
  sessions: SessionInfo[];
  /** Every session the window has, held or released, with its marks. */
  marks: Readonly<Record<string, SessionMark>>;
  /** Sessions whose session/load is in flight. */
  loadingIds: readonly string[];
  currentId: string | null;
  ready: boolean;
  /** keryx can archive, pin and trash (older keryx: no ⋯ menu, no Archived view). */
  canOrganize: boolean;
  onNew: () => void;
  onLoad: (id: string) => void;
  /** Show a session (if not shown) and open the Activity panel on one of its subagents. */
  onShowSubagent: (sessionId: string, subagentId: string) => void;
  onOpenArchive: (sessionId: string, title: string) => void;
  onCollapse: () => void;
  /** Dock the floating sidebar. When set, the Pin button takes the Hide button's place. */
  onPin?: () => void;
  /** The docked sidebar is resizable; the floating sidebar is fixed. */
  resizable?: boolean;
  onSetFlags: (
    id: string,
    change: { archived?: boolean; pinned?: boolean },
  ) => void;
  /** Resolves true when the session went to the trash. */
  onTrash: (id: string) => Promise<boolean>;
  /** The sessions stored on the Team Hub, when the window can ask keryx for them. */
  hub?: HubSessionsAccess;
  /** Sessions of this project that hold the "Not viewed" mark (R8). */
  notViewed?: ReadonlySet<string>;
}

/** What the sidebar says about a session: working, waiting for you, or loading. */
function Mark({ mark, loading, notViewed = false }: { mark: SessionMark | undefined; loading: boolean; notViewed?: boolean }) {
  const running = mark?.running ?? 0;
  return (
    <>
      {running > 0 ? (
        <span className="session-item-badge" title={`${running} running (subagents and tasks)`} aria-label={`${running} running`}>
          {running}
        </span>
      ) : null}
      <StateMark mark={mark} loading={loading} notViewed={notViewed} />
    </>
  );
}

function StateMark({ mark, loading, notViewed }: { mark: SessionMark | undefined; loading: boolean; notViewed: boolean }) {
  if (mark?.waiting) {
    return (
      <span
        className="session-item-mark is-waiting"
        title="Waiting for your answer"
        aria-label="Waiting for your answer"
      >
        <Icon name="alert" size={12} />
      </span>
    );
  }
  if (mark?.busy || loading) {
    return (
      <span
        className="session-item-mark"
        title={loading ? "Opening" : "Working"}
        aria-label={loading ? "Opening" : "Working"}
      >
        <Spinner size={11} />
      </span>
    );
  }
  if (notViewed) {
    return (
      <span
        className="session-item-mark is-not-viewed"
        title={NOT_VIEWED_LABEL}
        aria-label={NOT_VIEWED_LABEL}
      >
        <span className="session-item-dot" aria-hidden="true" />
      </span>
    );
  }
  return null;
}

function markTitle(mark: SessionMark | undefined, fallback: string): string {
  if (mark && !mark.held)
    return `${lostText(mark.lostReason)}; opening it loads it again`;
  return fallback;
}

export const SessionSidebar = memo(function SessionSidebar({
  sessions,
  marks,
  loadingIds,
  currentId,
  ready,
  canOrganize,
  onNew,
  onLoad,
  onShowSubagent,
  onOpenArchive,
  onCollapse,
  onPin,
  resizable,
  onSetFlags,
  onTrash,
  hub,
  notViewed,
}: Props) {
  const [q, setQ] = useState("");
  const [view, setView] = useState<SidebarView>("active");
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<SessionInfo | null>(null);
  const [trashing, setTrashing] = useState(false);
  const prefs = usePrefs();
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const windowWidth = useWindowWidth();
  const maxWidth = Math.max(SESSION_SIDEBAR_MIN, Math.min(SESSION_SIDEBAR_MAX, Math.floor(windowWidth / 5)));
  const collapsed = useMemo(
    () =>
      new Set(
        Array.isArray(prefs.collapsedGroups) ? prefs.collapsedGroups : [],
      ),
    [prefs.collapsedGroups],
  );
  const toggleGroup = useCallback(
    (label: string) => {
      const next = new Set(collapsed);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      setPrefs({ collapsedGroups: [...next] });
    },
    [collapsed],
  );

  // A session's subagents show while any runs, unless the user chose either way for that session.
  const subagentsOpen = (sid: string, kids: readonly Subagent[]): boolean =>
    prefs.subagentTree?.[sid] ?? runningSubagents(kids) > 0;
  const toggleSubagents = (sid: string, open: boolean) =>
    setPrefs({ subagentTree: { ...prefs.subagentTree, [sid]: !open } });

  const counts = useMemo(() => countViews(sessions), [sessions]);
  const needle = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const list = needle
      ? sessions.filter((s) => (s.title ?? "").toLowerCase().includes(needle))
      : sessions;
    return groupSessions(list, view);
  }, [sessions, needle, view]);
  // Sessions the window has that keryx has not listed yet (a new one, before its first save).
  const unlisted = useMemo(() => {
    const listed = new Set(sessions.map((s) => s.sessionId));
    return Object.entries(marks).filter(([sid]) => !listed.has(sid));
  }, [sessions, marks]);
  const loading = useMemo(() => new Set(loadingIds), [loadingIds]);
  // Archived sessions count too: a Hub session whose local one is archived is still that local session. The set
  // keeps its identity while the ids do: `sessions` is a new array at each render of the window, and the Hub rows
  // must not be filtered and drawn again for that alone.
  const localKey = sessions.map((s) => s.sessionId).join("\n");
  const localIds = useMemo(() => new Set(localKey.length > 0 ? localKey.split("\n") : []), [localKey]);
  // The Hub rows are sessions of the Active view, and the search narrows them as it narrows the local ones.
  const hubListed = useHubRows(hub?.store ?? null, localIds);
  const hubRows = useMemo(() => matchingHubRows(hubListed, needle), [hubListed, needle]);
  const hubCount = view === "active" ? hubListed.length : 0;
  const shownCount = groups.reduce((n, g) => n + g.sessions.length, 0) + (view === "active" ? hubRows.length : 0);

  const menuSession = menu
    ? sessions.find((s) => s.sessionId === menu.id)
    : undefined;
  const openArchiveItem = (id: string, title: string): MenuItem => ({
    id: "subagents", label: "Subagent archive", icon: "history", onSelect: () => {
      menu?.anchor.focus();
      onOpenArchive(id, title);
    },
  });
  const moreButton = (id: string, title: string) => <IconButton className="session-more" label={`More for ${title}`} aria-haspopup="menu" aria-expanded={menu?.id === id} title="More" disabled={!ready}
    onClick={event => setMenu(menu?.id === id ? null : { id, anchor: event.currentTarget })}>
    <Icon name="more" size={14} />
  </IconButton>;
  const menuItems = (s: SessionInfo): MenuItem[] => {
    const flags = sessionFlags(s);
    const archived = flags.archivedAt !== undefined;
    const pinned = flags.pinnedAt !== undefined;
    const busy = marks[s.sessionId]?.busy === true;
    const archiveItem = openArchiveItem(s.sessionId, sessionListTitle(s, marks[s.sessionId]));
    if (!canOrganize) return [archiveItem];
    return [
      archiveItem,
      ...(archived
        ? []
        : [
            {
              id: "pin",
              label: pinned ? "Unpin" : "Pin",
              icon: "pin" as const,
              onSelect: () => onSetFlags(s.sessionId, { pinned: !pinned }),
            },
          ]),
      {
        id: "archive",
        label: archived ? "Unarchive" : "Archive",
        icon: "archive",
        onSelect: () => onSetFlags(s.sessionId, { archived: !archived }),
      },
      { kind: "separator", id: "sep" },
      {
        id: "trash",
        label: "Move to Trash…",
        icon: "trash",
        disabled: busy,
        description: busy ? "Stop its turn first" : undefined,
        onSelect: () => setConfirm(s),
      },
    ];
  };

  const trash = async () => {
    if (!confirm) return;
    setTrashing(true);
    const ok = await onTrash(confirm.sessionId);
    setTrashing(false);
    if (ok) setConfirm(null);
  };

  return (
    <aside id={panelId} ref={panel} className="session-sidebar" aria-label="Sessions">
      {resizable ? (
        <WidthResizer panel={panel} panelId={panelId} width={prefs.sessionSidebarWidth} min={SESSION_SIDEBAR_MIN} max={maxWidth}
          edge="right" className="sidebar-resize" label="Resize sessions sidebar" onResize={sessionSidebarWidth => setPrefs({ sessionSidebarWidth })} />
      ) : null}
      <div className="sidebar-head">
        <h2>Sessions</h2>
        <div className="grow" />
        <IconButton onClick={onNew}
          disabled={!ready}
          title={`New session (${MOD}N)`}
          label="New session"
>
          <Icon name="plus" size={16} />
        </IconButton>
        {onPin ? (
          <IconButton className="sidebar-dock-toggle" onClick={onPin}
            title="Keep sessions open"
            label="Pin sessions"
>
            <Icon name="pin" size={14} />
          </IconButton>
        ) : (
          <IconButton className="sidebar-dock-toggle" onClick={onCollapse}
            title="Hide sessions"
            label="Hide sessions"
>
            <Icon name="chevronRight" size={14} className="flip" />
          </IconButton>
        )}
      </div>
      {canOrganize ? (
        <div
          className="sidebar-views"
          role="radiogroup"
          aria-label="Which sessions"
        >
          {(["active", "archived"] as const).map((v) => (
            <button
              key={v}
              role="radio"
              aria-checked={view === v}
              className={`sidebar-view${view === v ? " is-on" : ""}`}
              onClick={() => setView(v)}
            >
              {v === "active" ? "Active" : "Archived"}
              <span className="sidebar-view-count">{counts[v]}</span>
            </button>
          ))}
        </div>
      ) : null}
      {sessions.length + hubCount > 6 || q.length > 0 ? (
        <div className="sidebar-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            placeholder="Search sessions"
            aria-label="Search sessions"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      ) : null}
      <ul className="session-list">
        {view === "active"
          ? unlisted.map(([sid, mark]) => {
              const current = sid === currentId;
              return (
                <li key={sid} className={menu?.id === sid ? "session-row is-menu" : "session-row"}>
                  <button
                    className={`session-item${current ? " is-current" : ""}${mark.held ? "" : " is-released"}`}
                    aria-current={current ? "true" : undefined}
                    onClick={() => onLoad(sid)}
                    title={markTitle(mark, mark.title?.trim() || "Open in this window")}
                  >
                    <span className="session-item-title truncate">
                      {mark.title?.trim() || "New session"}
                    </span>
                    <Mark mark={mark} loading={loading.has(sid)} notViewed={showsNotViewed(sid, notViewed ?? NO_IDS, mark.waiting === true, currentId)} />
                    <span className="session-item-time">now</span>
                  </button>
                  {moreButton(sid, mark.title?.trim() || "New session")}
                </li>
              );
            })
          : null}
        {groups.map((g) => {
          const folded = collapsed.has(g.label);
          return (
            <li key={g.label} className="session-group">
              <button
                className="session-bucket"
                aria-expanded={!folded}
                onClick={() => toggleGroup(g.label)}
              >
                <Icon
                  name={folded ? "chevronRight" : "chevronDown"}
                  size={11}
                />
                <span>{g.label}</span>
                {folded ? (
                  <span className="session-bucket-count">
                    {g.sessions.length}
                  </span>
                ) : null}
              </button>
              {folded ? null : (
                <ul className="session-group-list">
                  {g.sessions.map((s) => {
                    const current = s.sessionId === currentId;
                    const mark = marks[s.sessionId];
                    const menuOpen = menu?.id === s.sessionId;
                    const kids = mark?.held && mark.subagents.length ? partitionSubagents(mark.subagents).current : NO_KIDS;
                    const open = subagentsOpen(s.sessionId, kids);
                    // A child session (a fork, or one started from another) sits under its parent.
                    const depth = depthOf(g, s.sessionId);
                    return (
                      <li key={s.sessionId} className={`session-node${depth > 0 ? " is-child-session" : ""}`}
                        style={depth > 0 ? { paddingLeft: `${Math.min(depth, 4) * 14}px` } : undefined}
                        data-depth={depth > 0 ? depth : undefined}>
                      <div
                        className={`session-row${menuOpen ? " is-menu" : ""}${kids.length > 0 ? " has-children" : ""}`}
                      >
                        <button
                          className={`session-item${current ? " is-current" : ""}${mark && !mark.held ? " is-released" : ""}`}
                          aria-current={current ? "true" : undefined}
                          onClick={() => onLoad(s.sessionId)}
                          title={markTitle(mark, sessionListTooltip(s, mark))}
                        >
                          {depth > 0 ? <span className="session-item-fork" aria-label="child of the session above" title="Started from the session above">↳</span> : null}
                          <span className="session-item-title truncate">
                            {sessionListTitle(s, mark)}
                          </span>
                          <Mark
                            mark={mark}
                            loading={loading.has(s.sessionId)}
                            notViewed={showsNotViewed(s.sessionId, notViewed ?? NO_IDS, mark?.waiting === true, currentId)}
                          />
                          <span className="session-item-time" title={absoluteTime(s.updatedAt)}>
                            {relativeTime(s.updatedAt)}
                          </span>
                        </button>
                        {kids.length > 0 ? (
                          <button
                            className="session-agents"
                            aria-expanded={open}
                            aria-controls={`subagents-${s.sessionId}`}
                            aria-label={`${open ? "Hide" : "Show"} ${kids.length} subagent${kids.length === 1 ? "" : "s"} of ${sessionListTitle(s, mark)}`}
                            title={`${open ? "Hide" : "Show"} subagents`}
                            onClick={() => toggleSubagents(s.sessionId, open)}
                          >
                            {runningSubagents(kids) > 0 ? <span className="session-agents-dot" aria-hidden="true" /> : null}
                            {kids.length} {kids.length === 1 ? "agent" : "agents"}
                          </button>
                        ) : null}
                        {moreButton(s.sessionId, sessionListTitle(s, mark))}
                      </div>
                      {kids.length > 0 && open ? (
                        <ul
                          className="session-children"
                          id={`subagents-${s.sessionId}`}
                          role="group"
                          aria-label={`Subagents of ${sessionListTitle(s, mark)}`}
                        >
                          {kids.map((a) => (
                            <li key={a.id}>
                              <button
                                className={"session-child" + (isTerminalBackedRuntime(a.runtime) ? " is-external" : "")}
                                title={a.managed ? [a.brief?.title ?? a.task, a.branch].filter(Boolean).join(" · ") || a.label : (a.task ?? a.detail ?? a.label)}
                                data-child={a.managed ? a.name : undefined}
                                onClick={() => onShowSubagent(s.sessionId, a.id)}
                              >
                                <span
                                  className={`session-child-dot status-${shownStatus(a)}`}
                                  role="img"
                                  aria-label={statusLabel(shownStatus(a))}
                                  title={statusLabel(shownStatus(a))}
                                />
                                <span className="session-child-label truncate">
                                  {a.managed ? childHandle(a) : a.label}
                                </span>
                                {a.managed ? <TierBadge tier={a.tier} /> : null}
                                {a.managed && branchState(a) ? (
                                  <span className="session-child-meta" data-branch-state>{branchState(a)}</span>
                                ) : null}
                                {a.runtime === "external" ? <ExternalBadge /> : null}
                                {a.runtime === "terminal" ? <TerminalChildBadge /> : null}
                                {a.model ? (
                                  <span className="session-child-model truncate">
                                    {a.model}
                                  </span>
                                ) : null}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        {view === "active" ? (
          <HubSessionsGroup hub={hub ?? null} rows={hubRows} searching={needle.length > 0} folded={collapsed.has(HUB_GROUP_LABEL)} onToggle={toggleGroup} />
        ) : null}
        {view === "active" && sessions.length === 0 && unlisted.length === 0 ? (
          <li className="sidebar-empty">
            Sessions you start here are saved by keryx and listed here.
          </li>
        ) : null}
        {view === "archived" && counts.archived === 0 ? (
          <li className="sidebar-empty">
            No archived sessions. Archive one from its ⋯ menu.
          </li>
        ) : null}
        {needle && shownCount === 0 && counts[view] + hubCount > 0 ? (
          <li className="sidebar-empty">No session matches “{q}”.</li>
        ) : null}
      </ul>
      {menu && (menuSession || marks[menu.id]) ? (
        <Menu
          anchor={menu.anchor}
          items={menuSession ? menuItems(menuSession) : [openArchiveItem(menu.id, marks[menu.id]?.title?.trim() || "New session")]}
          onClose={() => setMenu(null)}
          label="Session actions"
          width={220}
        />
      ) : null}
      {confirm ? (
        <Dialog
          title="Move session to Trash?"
          icon="trash"
          tone="danger"
          onClose={trashing ? null : () => setConfirm(null)}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}
                disabled={trashing}
>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void trash()}
                disabled={trashing}
>
                {trashing ? <Spinner size={12} /> : null} Move to Trash
              </Button>
            </>
          }
        >
          <p>
            “{sessionListTitle(confirm, marks[confirm.sessionId])}” leaves keryx and goes
            to the system Trash. You can restore it from there until the Trash
            is emptied.
          </p>
        </Dialog>
      ) : null}
    </aside>
  );
});
