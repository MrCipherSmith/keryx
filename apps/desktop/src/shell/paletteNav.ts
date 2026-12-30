// The command palette's navigation items (navigation Stage 4, spec §6.2): the modules and Settings, the side-panel groups
// and, while GitHub is connected, the GitHub lists and boards.

import { MOD, type SideGroup, type SideSubOf } from "../lib/prefs";
import { PROJECT_VIEWS, isGlobalView, type View } from "./AppShell";
import type { PaletteItem } from "./CommandPalette";

/** How the window leaves a global view before a palette command opens a project side panel or the board modal. */
export interface GlobalViewExit {
  /** Leave Settings for the module it was opened from, dropping the board and Project Settings that Back would bring back. */
  leaveSettings: boolean;
  /** Then go to the session view: the view (or the one Settings returns to) is global, so no side panel or board is drawn there. */
  goSession: boolean;
}

/**
 * A global view (Settings, the Assistant) has no rail or side panel, and the board modal is not drawn over it, so a palette
 * command that opens either must leave it first or it has no visible effect (review RG2-001, logic F-002). Settings is left
 * the way it always was; when Settings would return to a global view, or the view is the Assistant, the window goes to
 * the session view. A project view needs nothing.
 */
export function globalViewExit(view: View, settingsReturn: View): GlobalViewExit {
  if (view === "settings") return { leaveSettings: true, goSession: isGlobalView(settingsReturn) };
  return { leaveSettings: false, goSession: isGlobalView(view) };
}

/** A module of the project menu (§3.2). */
export type ProjectViewId = (typeof PROJECT_VIEWS)[number]["id"];
/** The full board the board modal holds (§7.8). */
export type BoardKind = "pulls" | "issues";

export interface NavigationPaletteInput {
  /** The palette group the Go to items are listed under: the project's name. */
  project: string;
  /** GitHub is connected (§7.2): the GitHub items are offered only then. */
  connected: boolean;
  /** Shows a module, or Settings. */
  go(view: ProjectViewId | "settings" | "assistant" | "schedules"): void;
  /**
   * Opens the side panel on a group, and on one of its sub-tabs when given (`openSideGroup`). A global view (Settings, the
   * Assistant) has no rail or panel: the window's opener leaves it first (`globalViewExit`).
   */
  openSideGroup<G extends SideGroup>(group: G, sub?: SideSubOf<G>): void;
  /** Opens the board modal on a full board (the window's opener leaves a global view first, as for the side panel). */
  openBoard(kind: BoardKind): void;
  /** Opens the full-width review view over the transcript (the window goes to the session view first). */
  openReview?(): void;
}

/**
 * The palette's navigation items, in order: Go to for each module and then Settings, Show session panel and Show changed
 * files, then the GitHub lists and boards only while GitHub is connected. Pull requests and Issues are not modules, so
 * there is no Go to for them (spec AC2).
 */
export function navigationPaletteItems({ project, connected, go, openSideGroup, openBoard, openReview }: NavigationPaletteInput): PaletteItem[] {
  const items: PaletteItem[] = PROJECT_VIEWS.map(({ id, label, icon, shortcut }) => ({
    id: `v-${id}`, group: project, label: `Go to ${label}`, icon, hint: shortcut, run: () => go(id),
  }));
  // Settings right after the modules, where it stood before the side-panel and GitHub groups were added.
  items.push({ id: "v-settings", group: "Go to", label: "Settings", icon: "settings", hint: `${MOD},`, run: () => go("settings") });
  items.push({ id: "v-assistant", group: "Go to", label: "Assistant", detail: "Chat with the assistant; sessions and pending requests across projects", icon: "keryx", run: () => go("assistant") });
  items.push({ id: "v-schedules", group: "Go to", label: "Schedules", detail: "Tasks that run on a timer, in every project on this computer", icon: "clock", run: () => go("schedules") });
  items.push(
    { id: "side-session", group: "Side panel", label: "Show session panel", icon: "activity", run: () => openSideGroup("session") },
    { id: "side-changes", group: "Side panel", label: "Show changed files", icon: "fileDiff", run: () => openSideGroup("code", "changes") },
  );
  if (openReview) {
    items.push({ id: "review-changes", group: "Side panel", label: "Review changes", detail: "Full-width diff of the changed files", icon: "fileDiff", hint: `${MOD}⇧D`, run: openReview });
  }
  if (connected) {
    items.push(
      { id: "github-pulls", group: "GitHub", label: "Open pull requests", icon: "pr", run: () => openSideGroup("github", "pulls") },
      { id: "github-issues", group: "GitHub", label: "Open issues", icon: "circleDot", run: () => openSideGroup("github", "issues") },
      { id: "github-pull-board", group: "GitHub", label: "Open pull request board", icon: "board", run: () => openBoard("pulls") },
      { id: "github-issue-board", group: "GitHub", label: "Open issue board", icon: "board", run: () => openBoard("issues") },
    );
  }
  return items;
}
