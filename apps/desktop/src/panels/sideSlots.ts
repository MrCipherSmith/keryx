// Portal targets for session controls in the title bar and session content in the side panel.

import { useSyncExternalStore } from "react";

export type SideSlot =
  | "session:overview"
  | "session:agents"
  | "session:tasks"
  | "session:schedules"
  | "code:changes"
  | "sessionControls";

const slots: Record<SideSlot, HTMLElement | null> = {
  "session:overview": null,
  "session:agents": null,
  "session:tasks": null,
  "session:schedules": null,
  "code:changes": null,
  sessionControls: null,
};
let running = 0;
let changedFiles = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};

const refs: Record<SideSlot, (el: HTMLElement | null) => void> = {
  "session:overview": (el) => setSlot("session:overview", el),
  "session:agents": (el) => setSlot("session:agents", el),
  "session:tasks": (el) => setSlot("session:tasks", el),
  "session:schedules": (el) => setSlot("session:schedules", el),
  "code:changes": (el) => setSlot("code:changes", el),
  sessionControls: (el) => setSlot("sessionControls", el),
};
function setSlot(tab: SideSlot, el: HTMLElement | null): void {
  if (slots[tab] === el) return;
  slots[tab] = el;
  emit();
}

/** A (stable) ref callback for the element that hosts `tab`'s content; null on unmount. */
export const slotRef = (tab: SideSlot) => refs[tab];

export const useSlot = (tab: SideSlot): HTMLElement | null => useSyncExternalStore(subscribe, () => slots[tab]);

/** The session view's running subagents and tasks (Session group badge). */
export function setActivityRunning(n: number): void {
  if (running === n) return;
  running = n;
  emit();
}

export const useActivityRunning = (): number => useSyncExternalStore(subscribe, () => running);

/** Changed files in the working copy (Code group badge). */
export function setChangedFiles(n: number): void {
  if (changedFiles === n) return;
  changedFiles = n;
  emit();
}

export const useChangedFiles = (): number => useSyncExternalStore(subscribe, () => changedFiles);

let codeBranch: string | null = null;

/** The working copy's branch, or short commit when detached, as the composer footer shows it (Code group header). */
export function setCodeBranch(name: string | null): void {
  if (codeBranch === name) return;
  codeBranch = name;
  emit();
}

export const useCodeBranch = (): string | null => useSyncExternalStore(subscribe, () => codeBranch);

/** What the Session group header and its sub-tabs need from the shown session. */
export interface SessionSideMeta {
  sessionId: string | null;
  title: string | null;
  supportsTasks: boolean;
  supportsSchedules: boolean;
}

let sessionMeta: SessionSideMeta = {
  sessionId: null,
  title: null,
  supportsTasks: false,
  supportsSchedules: false,
};

export function setSessionSideMeta(next: SessionSideMeta): void {
  if (
    sessionMeta.sessionId === next.sessionId &&
    sessionMeta.title === next.title &&
    sessionMeta.supportsTasks === next.supportsTasks &&
    sessionMeta.supportsSchedules === next.supportsSchedules
  ) {
    return;
  }
  sessionMeta = next;
  emit();
}

export const getSessionSideMeta = (): SessionSideMeta => sessionMeta;

export const useSessionSideMeta = (): SessionSideMeta => useSyncExternalStore(subscribe, () => sessionMeta);
