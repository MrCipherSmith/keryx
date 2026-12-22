import { useEffect, useState } from "react";
import { basename } from "../lib/format";
import { isTauri, listen } from "../platform/backend";
import { settingsGet, settingsRestoreProject, type Settings } from "../platform/commands";
import { removeRegisteredProject } from "../platform/projects";
import { absolutePath, projectConfigs, watchProjectConfigs, type ProjectConfig } from "./projectConfig";

const REMOVED = "keryx.desktop.devRemovedProjects";
const INTENT_PREFIX = "keryx.desktop.projectSettings:";

export function projectFromTarget(target: string): ProjectConfig | undefined {
  const remote = /^ssh:([A-Za-z0-9._][A-Za-z0-9._-]*):(\/.*)$/u.exec(target);
  const path = remote?.[2] ?? target;
  if (!absolutePath(path)) return;
  return { path, name: basename(path) || path, references: [], host: remote?.[1] };
}

function devRemoved(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(REMOVED) ?? "[]");
    return Array.isArray(saved) ? saved.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

/** `failed`: the last read of the catalog failed, so `recent` and `removed` are not a list that was read (review 2026-12-16 UX-101). */
export type ProjectCatalog = { recent: string[]; removed: string[]; ready: boolean; failed: boolean };

/**
 * The local projects Desktop knows (opened lately, or saved with a configuration, minus the removed ones), or why there
 * is no list: `loading` until the catalog is read, `failed` when it could not be. A remote (`ssh:`) project is not
 * here. Only a list that was read can say a project is unknown.
 */
export function desktopProjectsOf(catalog: ProjectCatalog, configs: readonly ProjectConfig[]): readonly string[] | "loading" | "failed" {
  if (catalog.failed) return "failed";
  if (!catalog.ready) return "loading";
  const removed = new Set(catalog.removed);
  return [...catalog.recent, ...configs.filter(project => project.host === undefined).map(project => project.path)]
    .filter(path => absolutePath(path) && !removed.has(path));
}

/** One local project Desktop knows, as the assistant chat is told (`_keryx/assistant/desktop_projects`). */
export interface DesktopProjectEntry {
  path: string;
  /** The name of its saved configuration, when it has one. */
  name?: string;
}

/** `desktopProjectsOf` once each, with the name a saved configuration gives it. Empty while the catalog is not read. */
export function desktopProjectEntries(catalog: ProjectCatalog, configs: readonly ProjectConfig[]): DesktopProjectEntry[] {
  const paths = desktopProjectsOf(catalog, configs);
  if (typeof paths === "string") return [];
  const names = new Map(configs.filter(project => project.host === undefined).map(project => [project.path, project.name.trim()]));
  return [...new Set(paths)].map(path => {
    const name = names.get(path);
    return name ? { path, name } : { path };
  });
}

/** The local projects Desktop knows now, read afresh; null when its settings could not be read. */
export async function readDesktopProjects(): Promise<DesktopProjectEntry[] | null> {
  try {
    const settings: Settings = await settingsGet();
    const removed = isTauri() ? settings.removedProjects ?? [] : devRemoved();
    return desktopProjectEntries({ recent: settings.recentProjects, removed, ready: true, failed: false }, projectConfigs());
  } catch {
    return null;
  }
}

/** Calls `update` on each change of the projects Desktop knows (opened, saved, removed, restored); returns the stop. */
export function watchDesktopProjects(update: () => void): () => void {
  let alive = true;
  let stopCatalog: (() => void) | undefined;
  if (isTauri()) {
    void listen("projects://catalog", update, "app").then(
      off => { if (alive) stopCatalog = off; else off(); },
      () => undefined,
    );
  }
  const stopConfigs = watchProjectConfigs(update);
  window.addEventListener(REMOVED, update);
  return () => {
    alive = false;
    stopCatalog?.();
    stopConfigs();
    window.removeEventListener(REMOVED, update);
  };
}

export function useProjectCatalog(): ProjectCatalog {
  const [catalog, setCatalog] = useState<ProjectCatalog>({ recent: [], removed: [], ready: false, failed: false });
  useEffect(() => {
    let alive = true;
    let request = 0;
    let stop: (() => void) | undefined;
    const refresh = async () => {
      const latest = ++request;
      try {
        const settings: Settings = await settingsGet();
        if (alive && latest === request) {
          setCatalog({ recent: settings.recentProjects, ready: true, failed: false, removed: isTauri() ? settings.removedProjects ?? [] : devRemoved() });
        }
      } catch {
        if (alive && latest === request) setCatalog(state => ({ ...state, ready: true, failed: true }));
      }
    };
    void (async () => {
      if (isTauri()) {
        const off = await listen("projects://catalog", () => void refresh(), "app");
        if (alive) stop = off;
        else off();
      }
      await refresh();
    })().catch(() => { if (alive) setCatalog(state => ({ ...state, ready: true, failed: true })); });
    const refreshDev = () => setCatalog(state => ({ ...state, removed: devRemoved() }));
    window.addEventListener(REMOVED, refreshDev);
    return () => {
      alive = false;
      stop?.();
      window.removeEventListener(REMOVED, refreshDev);
    };
  }, []);
  return catalog;
}

export async function restoreProject(target: string) {
  if (isTauri()) await settingsRestoreProject(target);
  else updateDevRemoved(devRemoved().filter(project => project !== target));
}

export async function removeProjectRegistration(target: string) {
  if (isTauri()) return removeRegisteredProject(target);
  updateDevRemoved([...new Set([...devRemoved(), target])]);
  return true;
}

function updateDevRemoved(removed: string[]) {
  localStorage.setItem(REMOVED, JSON.stringify(removed));
  window.dispatchEvent(new Event(REMOVED));
}

/** Browser development mode has one view, so it can consume a local intent on mount. */
export function prepareProjectSettings(target: string) {
  const key = INTENT_PREFIX + target;
  const expires = String(Date.now() + 60_000);
  localStorage.setItem(key, expires);
  return () => {
    if (localStorage.getItem(key) === expires) localStorage.removeItem(key);
  };
}

export function watchProjectSettings(target: string, open: () => void) {
  const key = INTENT_PREFIX + target;
  const consume = () => {
    const expires = localStorage.getItem(key);
    if (expires === null) return;
    localStorage.removeItem(key);
    if (Number(expires) >= Date.now()) open();
  };
  const onStorage = (event: StorageEvent) => { if (event.key === key && event.newValue) consume(); };
  window.addEventListener("storage", onStorage);
  consume();
  return () => window.removeEventListener("storage", onStorage);
}
