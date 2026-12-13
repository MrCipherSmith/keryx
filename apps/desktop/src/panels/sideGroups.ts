// Side panel groups API (navigation Stage 3): open, toggle and close by group + sub-tab.

import { getPrefs, setPrefs, usePrefs, type Prefs, type SideGroup, type SideSub, type SideSubOf } from "../lib/prefs";
import { useSessionSideMeta, type SessionSideMeta } from "./sideSlots";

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

/** The Session sub-tabs the shown session offers, in order (§3.3): Tasks and Schedules only where it supports them. */
export function sessionSubsFor(meta: Pick<SessionSideMeta, "supportsTasks" | "supportsSchedules">): SideSub["session"][] {
  const subs: SideSub["session"][] = ["overview", "agents"];
  if (meta.supportsTasks) subs.push("tasks");
  if (meta.supportsSchedules) subs.push("schedules");
  return subs;
}

/** What the side panel shows: the open group, and the sub-tab each group with sub-tabs shows. */
export interface ShownSide {
  group: SideGroup | null;
  session: SideSub["session"];
  code: SideSub["code"];
  github: SideSub["github"];
}

/**
 * The side panel as shown. A remembered Session sub-tab the shown session does not offer (Tasks, Schedules; also while
 * its extensions are not known yet) shows as Overview. That is display only: the preference keeps the remembered
 * sub-tab, so it comes back as soon as the session offers it.
 */
export function shownSide(
  prefs: Pick<Prefs, "sidePanel" | "sidePanelSub">,
  meta: Pick<SessionSideMeta, "supportsTasks" | "supportsSchedules">,
): ShownSide {
  const session = sideSubFor("session", prefs.sidePanelSub) as SideSub["session"];
  const offered = sessionSubsFor(meta);
  return {
    group: prefs.sidePanel,
    session: offered.includes(session) ? session : offered[0]!,
    code: sideSubFor("code", prefs.sidePanelSub) as SideSub["code"],
    github: sideSubFor("github", prefs.sidePanelSub) as SideSub["github"],
  };
}

/** `shownSide` for the current prefs and shown session: the one answer the panel and the session view both draw from. */
export function useShownSide(): ShownSide {
  return shownSide(usePrefs(), useSessionSideMeta());
}
