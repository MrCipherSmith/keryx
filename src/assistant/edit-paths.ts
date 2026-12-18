// The files an edit request touches, and which of them decide what runs next (review of PR #1633, N5).
//
// The assistant may allow ordinary source and test edits for a session it drives, and it may allow that session's
// tests and builds (shell-answerable.ts). Together those would let an edit choose what the next allowed command runs:
// a git hook, a package script, a build script, a package-manager or test-runner config. Edits to those files are the
// operator's. Running the project's tests still runs the project's own code; that residual is the owner's choice.

import path from "node:path";
import { extractPatchText, parsePatchTargets } from "../lib/patch-risk";

/** The paths an edit call names: `apply_patch`'s diff targets, or a `path`, `file_path` or `paths` argument. */
export function editTargets(input: string): string[] {
  const paths = parsePatchTargets(extractPatchText(input)).map((target) => target.path).filter((target) => target !== "/dev/null");
  try {
    const value: unknown = JSON.parse(input);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      for (const key of ["path", "file_path"]) if (typeof record[key] === "string") paths.push(record[key] as string);
      if (Array.isArray(record["paths"])) for (const entry of record["paths"]) if (typeof entry === "string") paths.push(entry);
    }
  } catch {
    // Not JSON: only the diff targets, if any.
  }
  return paths;
}

/** Folders whose files decide what git or a hook manager runs. */
const RUN_FOLDERS: ReadonlySet<string> = new Set([".git", ".husky", ".githooks"]);

/** Files that decide what a package manager, build or test runner runs. */
const RUN_FILES: ReadonlySet<string> = new Set([
  "package.json",
  "build.rs",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmfile.cjs",
  "bunfig.toml",
  ".gitattributes",
  ".gitmodules",
  "lefthook.yml",
  ".pre-commit-config.yaml",
]);

/**
 * Why editing `target` (relative to `project`, or absolute) is the operator's, or undefined for an ordinary file.
 * Compared without case: macOS folders are case-insensitive, so `.GIT/hooks` is `.git/hooks`.
 */
export function sensitiveEditPath(project: string, target: string): string | undefined {
  const relative = path.relative(path.resolve(project), path.resolve(project, target));
  const parts = relative.split(/[\\/]+/).map((part) => part.toLowerCase());
  const base = parts[parts.length - 1] ?? "";
  if (parts.some((part) => RUN_FOLDERS.has(part))) return `it edits \`${target}\`, which decides what git runs`;
  if (RUN_FILES.has(base)) return `it edits \`${target}\`, which decides what a package manager, build or hook runs`;
  if (parts.includes(".cargo") && base.startsWith("config")) return `it edits \`${target}\`, which decides what cargo runs`;
  return undefined;
}
