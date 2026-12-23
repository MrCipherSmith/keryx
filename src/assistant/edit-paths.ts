// The files an edit request touches, and which of them decide what runs next (review of PR #1633, N5).
//
// The assistant may allow ordinary source and test edits for a session it drives, and it may allow that session's
// tests and builds (shell-answerable.ts). Together those would let an edit choose what the next allowed command runs:
// a git hook, a package script, a build script, a package-manager or test-runner config. Edits to those files are the
// operator's. So are the files that decide what an agent or editor runs, may do or is told (`.claude/`, `.codex/`,
// `.cursor/`, `.vscode/tasks.json`, `.envrc`, `.mcp.json`, Keryx's own hook and settings config, AGENTS.md / CLAUDE.md;
// review SEC-02). Running the project's tests still runs the project's own code; that residual is the owner's choice.

import path from "node:path";
import { extractPatchText, parsePatchTargets } from "../lib/patch-risk";
import { realRelative } from "./project-path";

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

/** Argument names that hold a path a read or search reaches. */
const PATH_KEYS = ["path", "file_path", "filePath", "file", "files", "paths", "dir", "directory", "cwd", "root", "glob", "pattern_path"];

/** The paths a read or search request names, as far as its arguments show them; undefined when they cannot be read. */
export function readPaths(input: unknown): string[] | undefined {
  let args: unknown = input;
  if (typeof args === "string") {
    const text = args.trim();
    if (!text.startsWith("{")) return text.length === 0 ? [] : [text];
    try {
      args = JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  const record = args as Record<string, unknown>;
  const found: string[] = [];
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string") found.push(value);
    else if (Array.isArray(value)) for (const entry of value) if (typeof entry === "string") found.push(entry);
  }
  return found;
}

/** Folders whose files decide what git or a hook manager runs. */
const RUN_FOLDERS: ReadonlySet<string> = new Set([".git", ".husky", ".githooks"]);

/**
 * Folders whose files decide what an agent or editor runs or may do: hooks, permission settings, MCP servers, tasks
 * (review SEC-02). Any file in them is the operator's.
 */
const AGENT_FOLDERS: ReadonlySet<string> = new Set([".claude", ".codex", ".cursor"]);

/** What a CI service runs, with the repository's own keys: whole folders, and single files. */
const CI_FOLDERS: ReadonlySet<string> = new Set([".circleci", ".buildkite", ".woodpecker"]);
const CI_FILES: ReadonlySet<string> = new Set([".gitlab-ci.yml", ".travis.yml", ".drone.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", "jenkinsfile"]);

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
 * Files that decide what an agent, editor or shell runs, or what a later agent is told to do: a direnv script, MCP
 * server lists, and the instruction files agents load (they steer the next session; review SEC-02).
 */
const AGENT_FILES: ReadonlySet<string> = new Set([".envrc", ".mcp.json", "agents.md", "claude.md", "gemini.md", ".cursorrules"]);

/** `.vscode/` files that run tasks or change what the editor runs. */
const VSCODE_FILES: ReadonlySet<string> = new Set(["tasks.json", "settings.json", "launch.json"]);

/** Why the parts of one relative path (lower-cased) are the operator's, or undefined. */
function sensitiveParts(parts: readonly string[], target: string): string | undefined {
  const base = parts[parts.length - 1] ?? "";
  if (parts.some((part) => RUN_FOLDERS.has(part))) return `it edits \`${target}\`, which decides what git runs`;
  if (RUN_FILES.has(base)) return `it edits \`${target}\`, which decides what a package manager, build or hook runs`;
  const github = parts.indexOf(".github");
  if (CI_FILES.has(base) || parts.some((part) => CI_FOLDERS.has(part)) || (github >= 0 && ["workflows", "actions"].includes(parts[github + 1] ?? ""))) return `it edits \`${target}\`, which decides what CI runs`;
  if (parts.includes(".cargo") && base.startsWith("config")) return `it edits \`${target}\`, which decides what cargo runs`;
  if (parts.some((part) => AGENT_FOLDERS.has(part))) return `it edits \`${target}\`, an agent's hooks, permissions or settings`;
  if (AGENT_FILES.has(base)) return `it edits \`${target}\`, which decides what an agent runs or is told`;
  if (parts[parts.length - 2] === ".vscode" && VSCODE_FILES.has(base)) return `it edits \`${target}\`, which decides what the editor runs`;
  const meta = parts.indexOf(".metaproject");
  if (meta >= 0 && (parts[meta + 1] === "hooks" || (parts.length === meta + 2 && base.endsWith(".json")))) {
    return `it edits \`${target}\`, Keryx's hook, permission or settings config`;
  }
  return undefined;
}

const partsOf = (relative: string): string[] => relative.split(/[\\/]+/).filter((part) => part.length > 0).map((part) => part.toLowerCase());

/**
 * Why editing `target` (relative to `project`, or absolute) is the operator's, or undefined for an ordinary file.
 * The target must land inside the project once links are followed (review SEC-01; project-path.ts): a link to a
 * folder outside, or one keryx cannot resolve, is the operator's. Both the written path and where it really lands are
 * checked, so a link to `.git/hooks` counts as `.git/hooks`. Compared without case: macOS folders are
 * case-insensitive, so `.GIT/hooks` is `.git/hooks`.
 */
export function sensitiveEditPath(project: string, target: string): string | undefined {
  const real = realRelative(project, target);
  if (real === undefined) return `it edits \`${target}\`, which keryx cannot place inside the project once links are followed`;
  const lexical = path.relative(path.resolve(project), path.resolve(project, target));
  return sensitiveParts(partsOf(lexical), target) ?? sensitiveParts(partsOf(real), target);
}
