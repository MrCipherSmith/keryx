// Keryx Desktop's project list, as the assistant chat's client states it (`_keryx/assistant/desktop_projects`).
//
// Desktop keeps its projects (the recent ones and those saved with a configuration) in its own settings, apart from the
// CLI project registry, and opening or adding a project there registers nothing. Desktop's assistant chat client sends
// the list right after `initialize` and again whenever it changes; each statement replaces the last, and the assistant
// tools offer those projects beside the registry's
// (`assistant-project-refresh.ts`). Only local projects are listed: a project Desktop reaches over SSH runs its keryx on
// the remote host, where no send can reach it. The list is the operator's own data; every path is still checked to be
// absolute and free of control characters, and the list is bounded.

import path from "node:path";
import { sanitizeForDisplay } from "../lib/project-registry";

/** The most projects one statement carries; the rest are dropped. */
export const MAX_DESKTOP_PROJECTS = 500;

const NAME_MAX = 200;
const PATH_MAX = 4096;

/** One local project Keryx Desktop knows. */
export interface DesktopProject {
  readonly path: string;
  /** The name Desktop shows for it, when it has one of its own (a saved configuration's). */
  readonly name?: string;
}

function hasControl(value: string): boolean {
  return sanitizeForDisplay(value) !== value;
}

/**
 * The notification's `{ projects: [{ path, name? }] }`: the valid entries, deduplicated by path, at most
 * {@link MAX_DESKTOP_PROJECTS}. An entry that is not an absolute local path is dropped; a name that is not a short plain
 * string is dropped from its entry. Params that hold no `projects` array are invalid.
 */
export function parseDesktopProjects(params: unknown): { readonly projects: DesktopProject[]; readonly dropped: number } | { readonly invalid: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return { invalid: "the params are not an object" };
  const list = (params as Record<string, unknown>)["projects"];
  if (!Array.isArray(list)) return { invalid: "`projects` is not an array" };
  const projects: DesktopProject[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of list) {
    const entry = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
    const projectPath = entry["path"];
    if (typeof projectPath !== "string" || projectPath.length > PATH_MAX || !path.isAbsolute(projectPath) || hasControl(projectPath)) {
      dropped += 1;
      continue;
    }
    const key = path.resolve(projectPath);
    if (seen.has(key)) continue;
    if (projects.length >= MAX_DESKTOP_PROJECTS) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    const name = entry["name"];
    const named = typeof name === "string" && name.trim().length > 0 && name.length <= NAME_MAX && !hasControl(name);
    projects.push({ path: projectPath, ...(named ? { name: name.trim() } : {}) });
  }
  return { projects, dropped };
}
