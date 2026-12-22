// Where a path a request names really lands, links followed (review SEC-01).
//
// A lexical check (`path.resolve` + `path.relative`) is fooled by a link committed in the project: `notes -> ~/.ssh`
// makes `notes/id_rsa` look inside while the read or write reaches the home folder. The floor therefore resolves the
// path on disk: the path itself when it exists, else its nearest existing parent with the missing tail put back (a
// write target that is not there yet lands under its parent's real folder). Fail-closed: a root that cannot be
// resolved, a `~`, a `..` step (the kernel resolves `link/..` from the link's target, `path.resolve` does not), a
// dangling link, or any error other than "not there" leaves the path unplaced, and the request goes to the operator.

import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

/** Where `operand` lands, as the project's real root and the operand's real path; undefined when it cannot be placed. */
export interface PlacedPath {
  readonly root: string;
  readonly real: string;
}

function within(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** Where `operand` (relative to `project`, or absolute) lands once links are followed; undefined when keryx cannot say. */
export function placePath(project: string, operand: string): PlacedPath | undefined {
  if (operand.length === 0 || operand.includes("\0") || operand.startsWith("~")) return undefined;
  if (operand.split(/[\\/]+/).includes("..")) return undefined;
  let root: string;
  try {
    root = realpathSync(project);
  } catch {
    return undefined;
  }
  const lexicalRoot = path.resolve(project);
  let probe = path.resolve(lexicalRoot, operand);
  // An absolute operand may name the project by its real path (`/private/var/...` for `/var/...`) or its given one.
  if (!within(lexicalRoot, probe) && !within(root, probe)) return undefined;
  const tail: string[] = [];
  for (;;) {
    try {
      lstatSync(probe);
    } catch (error) {
      // Not there, or a name too long to be there (the program run would fail on it the same way): try the parent.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENAMETOOLONG") return undefined;
      const parent = path.dirname(probe);
      if (parent === probe) return undefined;
      tail.unshift(path.basename(probe));
      probe = parent;
      continue;
    }
    try {
      // A dangling link throws here: where a write through it lands is not shown, so it is not placed.
      return { root, real: path.join(realpathSync(probe), ...tail) };
    } catch {
      return undefined;
    }
  }
}

/** Whether `operand` stays inside `project` once links are followed (see the file header); fail-closed. */
export function staysInProject(project: string, operand: string): boolean {
  const placed = placePath(project, operand);
  return placed !== undefined && within(placed.root, placed.real);
}

/** `operand`'s real path relative to the project's real root, or undefined when it cannot be placed inside it. */
export function realRelative(project: string, operand: string): string | undefined {
  const placed = placePath(project, operand);
  if (placed === undefined || !within(placed.root, placed.real)) return undefined;
  return path.relative(placed.root, placed.real);
}
