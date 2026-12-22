import { Badge } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "../components/BrandMark";
import { hostKind, settingsGet, type Settings } from "../platform/commands";
import { basename, errMessage } from "../lib/format";
import { MOD } from "../lib/prefs";
import { Icon } from "../components/Icon";
import { Kbd } from "../components/ui";

import { hiddenRecentProjects, hideRecentProjects, projectTarget, watchHiddenRecentProjects, type ProjectConfig } from "./projectConfig";

const PREVIEW_COUNT = 5;
const COLLAPSED_KEY = "keryx.desktop.recentProjectsCollapsed";

export function Welcome({ onOpen, onSettings, onAssistant, onAddProject, saved, removed = [], onOpenConfigured, modalOpen }: {
  onOpen: (cwd: string) => Promise<void>; onSettings: () => void; onAddProject: () => void;
  /** Opens the assistant chat here, with no project (flow 541). */
  onAssistant?: () => void;
  saved: ProjectConfig[]; removed?: string[]; onOpenConfigured: (project: ProjectConfig) => Promise<void>; modalOpen: boolean;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState<string>("");
  const [hidden, setHidden] = useState(hiddenRecentProjects);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === "true"; } catch { return false; }
  });
  const [showAll, setShowAll] = useState(false);
  const disclosure = useRef<HTMLButtonElement>(null);
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => watchHiddenRecentProjects(setHidden), []);

  useEffect(() => {
    void settingsGet()
      .then(setSettings)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    void hostKind().then(setHost);
  }, []);

  const open = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!modalOpen && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        onAddProject();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen, onAddProject]);

  const projects = new Map<string, ProjectConfig | undefined>(saved.map(project => [projectTarget(project), project]));
  for (const path of settings?.recentProjects ?? []) {
    if (!projects.has(path)) projects.set(path, undefined);
  }
  const recents = [...projects].filter(([key]) => !hidden.has(key) && !removed.includes(key));
  const shown = showAll ? recents : recents.slice(0, PREVIEW_COUNT);
  const olderCount = recents.length - PREVIEW_COUNT;

  function toggleRecents() {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSED_KEY, String(next)); } catch { /* retain the current view state */ }
  }

  function removeRecents(targets: string[], nextFocus = disclosure.current) {
    try {
      setHidden(hideRecentProjects(targets));
      setError(null);
      nextFocus?.focus();
    } catch (cause) {
      setError(`Could not update recent projects. ${errMessage(cause)}`);
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-drag" data-tauri-drag-region />
      <div className="welcome-col">
        <div className="welcome-brand">
          <BrandMark className="brand-mark" />
          <div>
            <h1>Keryx</h1>
            <p>Open a project folder to work on it with keryx.</p>
          </div>
        </div>

        <button className="welcome-open" onClick={onAddProject} autoFocus>
          <span className="welcome-open-icon">
            <Icon name="folderOpen" size={18} />
          </span>
          <span className="welcome-open-text">
            <strong>Add Project…</strong>
            <span>Choose a local folder or connect via SSH in the desktop app</span>
          </span>
          <Kbd>{MOD}O</Kbd>
        </button>

        <section className="recents" aria-labelledby="recents-h">
          <div className="recents-head">
            <h2 id="recents-h">
              <button type="button" ref={disclosure} className="recents-toggle" aria-expanded={!collapsed}
                aria-controls="recent-projects" onClick={toggleRecents}>
                <Icon name={collapsed ? "chevronRight" : "chevronDown"} size={14} /> Recent projects
              </button>
            </h2>
            {!collapsed && settings && recents.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => removeRecents(recents.map(([key]) => key))}>Clear list</Button>
            )}
          </div>
          {error && <p className="recents-empty" role="alert">{error}</p>}
          <div id="recent-projects" hidden={collapsed}>
            {shown.length > 0 ? <>
              <ul role="list">
                {shown.map(([key, project], index) => {
                  const target = project?.host ? `${project.host}:${project.path}` : key;
                  const next = shown[index + 1]?.[0] ?? shown[index - 1]?.[0];
                  return <li key={key}>
                    <button type="button" className="recent"
                      onClick={() => void open(() => project ? onOpenConfigured(project) : onOpen(key))} title={target}>
                      <Icon name={project?.host ? "terminal" : "folder"} size={15} />
                      <span className="recent-info">
                        <span className="recent-label">
                          <span className="recent-name">{project?.name ?? basename(key)}</span>
                          {project?.host && <span className="recent-ssh">SSH</span>}
                        </span>
                        <span className="recent-path">{target}</span>
                      </span>
                    </button>
                    <IconButton type="button" className="recent-remove" ref={button => {
                        if (button) removeButtons.current.set(key, button);
                        else removeButtons.current.delete(key);
                      }}
                      label={`Remove ${target} from recent projects`}
                      title="Remove from recent projects" onClick={() => {
                        const nextButton = next ? removeButtons.current.get(next) : null;
                        removeRecents([key], nextButton ?? disclosure.current);
                      }}>
                      <Icon name="x" size={14} />
                    </IconButton>
                  </li>;
                })}
              </ul>
              {olderCount > 0 && (
                <Button type="button" variant="ghost" size="sm" className="recents-more" onClick={() => setShowAll(value => !value)}>
                  {showAll ? "Show less" : `Show ${olderCount} more`}
                </Button>
              )}
            </> : settings && <p className="recents-empty">Projects you open appear here.</p>}
          </div>
        </section>

        <footer className="welcome-foot">
          <span className="welcome-foot-actions">
            <Button variant="ghost" size="sm" onClick={onSettings}>
              <Icon name="settings" size={13} /> Settings
            </Button>
            {onAssistant ? (
              <Button variant="ghost" size="sm" onClick={onAssistant}>
                <BrandMark className="inline-mark" /> Assistant
              </Button>
            ) : null}
          </span>
          {host === "browser-dev" ? <Badge tone="info">Browser dev mode</Badge> : null}
        </footer>
      </div>
    </div>
  );
}
