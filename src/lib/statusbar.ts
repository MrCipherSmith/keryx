import { homedir } from "node:os";

/** Collapse a leading `$HOME` in `path` to `~`. */
export function collapseHome(path: string): string {
  const home = homedir();
  if (home.length > 0 && (path === home || path.startsWith(`${home}/`))) {
    return `~${path.slice(home.length)}`;
  }
  return path;
}
