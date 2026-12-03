// Projects kept live in the background (src-tauri/src/projects.rs). Each project runs in its own
// view inside a host window; switching hides the view you leave (its keryx keeps running) and shows
// the target's view in the same window. Browser dev mode has one page and no windows: there these
// calls do nothing and switching reloads the page instead.

import { invoke, isTauri, listen, type Unlisten } from "./backend";
import type { ProjectActivity } from "../shell/projectRail";

export interface LiveProject {
  cwd: string;
  activity: ProjectActivity;
  /** Its view is the one in front of a window (the open project, or one open in another window). */
  visible: boolean;
}

export interface ProjectExitWork {
  activeTurns: number;
  backgroundTasks: number;
  waitingSessions: number;
  queuedMessages: number;
  drafts: number;
}

export interface ActiveProjectSession {
  id: string;
  title: string;
  status: "waiting" | "working" | "background";
}

// Each webview owns a project. Keep registration and activity updates in order across project
// switches, and discard superseded updates that have not reached the native host yet.
let delivery = Promise.resolve();
let latestActivity: { fingerprint: string } | null = null;

function inOrder(send: () => Promise<void>): Promise<void> {
  const request = delivery.then(send);
  delivery = request.catch(() => {});
  return request;
}

/** Tell the other windows which project this window shows (null: none, e.g. the welcome screen). */
export function projectRegister(cwd: string | null): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  latestActivity = null;
  return inOrder(() => invoke<void>("project_register", { cwd }));
}

export function reportProjectActivity(activity: ProjectActivity, work: ProjectExitWork, sessions: ActiveProjectSession[]): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  const payload = { activity, work, sessions };
  const fingerprint = JSON.stringify(payload);
  if (latestActivity?.fingerprint === fingerprint) return delivery;
  const update = latestActivity = { fingerprint };
  return inOrder(async () => {
    if (latestActivity !== update) return;
    try { await invoke<void>("project_activity", payload); }
    catch (error) {
      if (latestActivity === update) latestActivity = null;
      throw error;
    }
  });
}

/** Native menu clicks go only to the webview that owns the session. */
export function watchNativeOpenSession(open: (sessionId: string) => void): () => void {
  if (!isTauri()) return () => {};
  let active = true;
  const off = listen<string>("projects://open-session", id => {
    if (active && typeof id === "string" && id.length > 0) open(id);
  }).catch(() => () => {});
  return () => { active = false; void off.then(unlisten => unlisten()).catch(() => {}); };
}

/** Switch this window to `cwd`, keeping the current project running in the background. False when the host cannot (browser dev mode). */
export async function projectSwitch(cwd: string, openSettings?: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  await invoke<void>("project_switch", { cwd, ...(openSettings ? { openSettings } : {}) });
  return true;
}

export function projectsState(): Promise<LiveProject[]> {
  return isTauri() ? invoke<LiveProject[]>("projects_state") : Promise.resolve([]);
}

export function onProjectsState(handler: (projects: LiveProject[]) => void): Promise<Unlisten> {
  return isTauri() ? listen<LiveProject[]>("projects://state", handler, "app") : Promise.resolve(() => {});
}

/** Close this project view, or leave all of its work running in the background. */
export const requestProjectClose = (work: ProjectExitWork): Promise<void> => invoke<void>("project_request_close", { work });

/** Close a single background view without switching away from this window. */
export const requestBackgroundProjectClose = (cwd: string): Promise<void> => invoke<void>("project_request_background_close", { cwd });

export const removeRegisteredProject = (cwd: string): Promise<boolean> => invoke<boolean>("project_remove", { cwd });


export function watchNativeProjectSettings(open: () => void): () => void {
  let active = true;
  const take = async () => {
    if (active && await invoke<boolean>("project_take_settings") && active) open();
  };
  const listenForRequest = listen("projects://open-settings", () => void take().catch(() => {}));
  void listenForRequest.then(take).catch(() => {});
  return () => { active = false; void listenForRequest.then(off => off()).catch(() => {}); };
}
