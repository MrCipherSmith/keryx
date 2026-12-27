// Sessions of any project, as every view sees them: which have live work (src-tauri/src/projects.rs), and opening one
// in its own project.

import { invoke, isTauri, listen, type Unlisten } from "./backend";
import type { ActiveProjectSession } from "./projects";

export interface LiveSession {
  /** Native project identity (`ssh:<host>:<path>` for an SSH project). */
  project: string;
  sessionId: string;
  status: ActiveProjectSession["status"];
}

/** Every session with live work, across all windows. None in browser dev mode, which has no windows. */
export const liveSessions = (): Promise<LiveSession[]> =>
  isTauri() ? invoke<LiveSession[]>("project_live_sessions") : Promise.resolve([]);

/** Live work or a "Not viewed" mark may have changed somewhere. */
export const onLiveSessions = (handler: () => void): Promise<Unlisten> =>
  isTauri() ? listen<unknown>("projects://live-sessions", () => handler(), "app") : Promise.resolve(() => {});

/**
 * Show session `sessionId` in the view of `project`, opened when it is closed. True: this view shows that project, so
 * the caller opens the session itself.
 */
export const openProjectSession = (project: string, sessionId: string): Promise<boolean> =>
  invoke<boolean>("project_open_session", { project, sessionId });

/**
 * A session another view asked this one to show. Watched once the view can load a session: one asked for while the
 * project was still opening is taken then.
 */
export function watchAskedSession(open: (sessionId: string) => void): () => void {
  if (!isTauri()) return () => {};
  let active = true;
  const take = async () => {
    // Taken only while watching, so an ask that arrives during a restart waits for the next watch.
    if (!active) return;
    const id = await invoke<string | null>("project_take_session");
    if (id) open(id);
  };
  const listening = listen("projects://take-session", () => void take().catch(() => {}));
  void listening.then(take).catch(() => {});
  return () => { active = false; void listening.then(off => off()).catch(() => {}); };
}
