// The projects on the left rail: a stable, user-ordered list (not the most-recent order of
// recentProjects, so icons do not jump around on every switch). Per-viewer, in localStorage.

import { useCallback, useEffect, useState } from "react";
import { onProjectsState, projectsState, reportProjectWork, reportProjectSessions, type ActiveProjectSession, type LiveProject, type ProjectExitWork } from "../platform/projects";
import type { SessionInfo } from "../acp/types";
import { sessionListTitle } from "../session/sessionGroups";
import type { SessionMark } from "../session/reducer";

const KEY = "keryx.railProjects.v1";
export const RAIL_MAX = 12;

export function savedRailProjects(): string[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string" && p.length > 0) : null;
  } catch {
    return null;
  }
}

function write(list: readonly string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: the rail still shows this window's list */
  }
}

/**
 * The rail's projects with `current` on it. The first time, it is seeded from the recent projects;
 * after that, a project opened for the first time is added at the end. At most RAIL_MAX are kept;
 * the oldest ones that are not current fall off.
 */
export function railProjects(current: string, recents: readonly string[], stored: string[] | null = savedRailProjects(), removed: readonly string[] = []): string[] {
  let list = stored?.filter(p => !removed.includes(p))
    ?? recents.filter(p => p !== current && !removed.includes(p)).slice(0, RAIL_MAX - 1).reverse();
  if (!list.includes(current)) list = [...list, current];
  while (list.length > RAIL_MAX) {
    const drop = list.findIndex((p) => p !== current);
    list = list.filter((_, i) => i !== drop);
  }
  return list;
}

/** railProjects, saved. */
export function syncRailProjects(current: string, recents: readonly string[], removed?: readonly string[]): string[] {
  const list = railProjects(current, recents, savedRailProjects(), removed);
  write(list);
  return list;
}

export function removeRailProject(project: string): string[] {
  const list = (savedRailProjects() ?? []).filter((p) => p !== project);
  write(list);
  return list;
}

/** One or two letters for a folder name: "vantage-frontend" → "VF", "keryx" → "KE", "my app 2" → "MA". */
export function projectInitials(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** A stable hue (0–359) for a project path, so each icon keeps its color. */
export function projectHue(path: string): number {
  let h = 0;
  for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) >>> 0;
  return h % 360;
}

export type ProjectActivity = "action" | "busy" | "idle";

/** What the rail shows for a project's live sessions: a dialog waiting beats a turn running. */
export function projectActivity(marks: Readonly<Record<string, SessionMark>>): ProjectActivity {
  const all = Object.values(marks);
  if (all.some((m) => m.waiting)) return "action";
  if (all.some((m) => m.busy || m.running > 0)) return "busy";
  return "idle";
}

export function activeProjectSessions(marks: Readonly<Record<string, SessionMark>>, byId: ReadonlyMap<string, SessionInfo>): ActiveProjectSession[] {
  const active: ActiveProjectSession[] = [];
  for (const [id, mark] of Object.entries(marks)) {
    if (!mark.held) continue;
    const status = mark.waiting ? mark.waitingFor ?? "waiting" : mark.busy ? "working" : mark.running > 0 ? "background" : null;
    if (status) active.push({ id, title: sessionListTitle(byId.get(id), mark), status });
  }
  return active;
}

/** A project view's rail follows the shared saved order and activity of all native views. */
export function useProjectRail(cwd: string, activity: ProjectActivity, work: ProjectExitWork, sessions: ActiveProjectSession[], recents: readonly string[], removed?: readonly string[]) {
  const [projects, setProjects] = useState<string[]>(() => railProjects(cwd, recents, savedRailProjects(), removed));
  useEffect(() => {
    if (removed) setProjects(syncRailProjects(cwd, recents, removed));
  }, [cwd, recents, removed]);
  const removeProject = useCallback((p: string) => setProjects(removeRailProject(p)), []);

  /** Every project running in a window of this app (this one and those in the background). */
  const [live, setLive] = useState<LiveProject[]>([]);
  useEffect(() => {
    void reportProjectWork(cwd, activity, work).catch(() => {});
  }, [cwd, activity, work]);
  useEffect(() => {
    void reportProjectSessions(cwd, sessions).catch(() => {});
  }, [cwd, sessions]);
  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    const take = (list: LiveProject[]) => {
      if (!alive) return;
      setLive(list);
      // Another window may have put a project on the rail.
      if (removed) setProjects(railProjects(cwd, [], savedRailProjects(), removed));
    };
    void projectsState().then(take).catch(() => {});
    void onProjectsState(take).then((u) => (alive ? (off = u) : u()));
    return () => {
      alive = false;
      off?.();
    };
  }, [cwd, removed]);

  return { projects, live, removeProject };
}
