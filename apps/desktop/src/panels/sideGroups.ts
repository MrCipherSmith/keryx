// Side panel groups API (navigation Stage 3): open, toggle and close by group + sub-tab.

import { getPrefs, setPrefs, type SideGroup, type SideSub, type SideSubOf } from "../lib/prefs";

export const SIDE_GROUP_RAIL_W = 44;

/** Open the side panel on `group`, optionally choosing that group's sub-tab. */
export function openSideGroup<G extends SideGroup>(group: G, sub?: SideSubOf<G>): void {
  const prefs = getPrefs();
  const patch: Parameters<typeof setPrefs>[0] = { sidePanel: group };
  if (sub !== undefined) {
    patch.sidePanelSub = { ...prefs.sidePanelSub, [group]: sub };
  }
  setPrefs(patch);
}

/** Open `group`, or close the panel when that group is already open. */
export function toggleSideGroup(group: SideGroup): void {
  const current = getPrefs().sidePanel;
  setPrefs({ sidePanel: current === group ? null : group });
}

export function closeSidePanel(): void {
  setPrefs({ sidePanel: null });
}

/** The remembered (or default) sub-tab for an open group that has sub-tabs. */
export function sideSubFor(group: keyof SideSub, subs = getPrefs().sidePanelSub): string {
  const defaults: SideSub = { session: "overview", code: "changes", github: "pulls" };
  const value = subs[group];
  return typeof value === "string" ? value : defaults[group];
}
