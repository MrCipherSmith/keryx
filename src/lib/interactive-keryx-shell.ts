// Detect an interactive nested `keryx shell` on a shell_exec command line so Desktop can open it
// as a terminal child (not a sidebar chat session). Pure: no filesystem, env, or network.
//
// Shares the same notion of "interactive keryx" as command-risk's M3b detector (`keryx` / `keryx shell`,
// not `-p`/`--print`), plus a narrow `cd … && keryx shell` cwd walk for the launch plan.

import path from "node:path";
import { isPermissionMode, type PermissionMode } from "../commands/permission-mode";
import { splitSegments, stripAssignments } from "./shell-syntax";

/** How keryx is named on a command line: the binary, or its entry script run by a JS runtime. */
const KERYX_ENTRY_NAMES: ReadonlySet<string> = new Set(["keryx", "cli.ts", "cli.js"]);
/** Runtimes that run keryx's entry script (`bun src/cli.ts shell`, `npx keryx shell`). */
const JS_RUNNERS: ReadonlySet<string> = new Set(["bun", "bunx", "node", "npx", "pnpx", "tsx", "deno"]);
const WRAPPERS: ReadonlySet<string> = new Set([
  "env", "sudo", "nice", "nohup", "command", "builtin", "time", "timeout", "ionice", "stdbuf", "unbuffer",
]);
const WRAPPER_FLAGS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-u", "-g", "-n", "-C", "-p", "-U", "-h", "--unset", "--user", "--group", "--chdir", "-s", "-k", "-o", "-e", "-i0",
]);

function baseName(word: string | undefined): string {
  return ((word ?? "").split("/").pop() ?? "").toLowerCase();
}

function unescapeWord(word: string): string {
  return word.replace(/\\(.)/g, "$1");
}

/**
 * True when `words` start an INTERACTIVE keryx — bare `keryx`, or `keryx shell` without `-p`/`--print`.
 * Same rule as `launchesInteractiveKeryx` in command-risk (M3b).
 */
export function launchesInteractiveKeryx(words: readonly string[]): boolean {
  let at = 0;
  if (JS_RUNNERS.has(baseName(words[0]))) {
    at = words.findIndex((w, i) => i > 0 && !w.startsWith("-") && !["run", "x", "exec"].includes(w));
    if (at < 0) return false;
  }
  if (!KERYX_ENTRY_NAMES.has(baseName(words[at]))) return false;
  const after = words.slice(at + 1);
  const sub = after.find((w) => !w.startsWith("-"));
  if (sub === undefined) return !after.some((w) => w === "--help" || w === "-h" || w === "--version" || w === "-v");
  if (sub !== "shell") return false;
  return !after.some((w) => w === "-p" || w === "--print" || w.startsWith("--print="));
}

/** Peel `env`/`sudo`/`nice`/… wrappers; leave `sh -c` alone (caller must not promote those). */
function peelWrappers(input: readonly string[]): string[] {
  let words = stripAssignments(input.map(unescapeWord));
  for (let guard = 0; guard < 16 && words.length > 0; guard++) {
    const cmd = baseName(words[0]);
    if (!WRAPPERS.has(cmd)) return words;
    let i = 1;
    while (i < words.length) {
      const w = words[i]!;
      if (w === "--") {
        i++;
        break;
      }
      if (w.startsWith("-")) {
        i += WRAPPER_FLAGS_WITH_VALUE.has(w) ? 2 : 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
        i++;
        continue;
      }
      if ((cmd === "timeout" || cmd === "nice") && /^[0-9.]+[smhd]?$/.test(w)) {
        i++;
        continue;
      }
      break;
    }
    words = words.slice(i);
  }
  return words;
}

/** A cwd the Desktop PTY can open: absolute, under or equal to `projectRoot`, no `..` escape after resolve. */
function resolveCdTarget(projectRoot: string, current: string, target: string): string | null {
  if (target === "" || target === "-") return null;
  if (/[`$]/.test(target) || target.includes("~")) return null;
  const next = path.resolve(current, target);
  const root = path.resolve(projectRoot);
  if (next !== root && !next.startsWith(root + path.sep)) return null;
  return next;
}

/** What Desktop opens for a promoted nested `keryx shell`. */
export interface InteractiveKeryxShellLaunch {
  /** Absolute cwd for the PTY tab. */
  readonly cwd: string;
  /** Argv handed to the PTY (never a shell string). */
  readonly argv: readonly string[];
  /** Tab / child label. */
  readonly title: string;
  /** Fleet `task` / detail string. */
  readonly task: string;
}

/**
 * Force a nested `keryx shell` argv onto the parent session's permission mode.
 *
 * The model may put `--ask` / `--trust` / `--auto` (or `--permission-mode`) on the
 * command line; those must not override the operator's session mode. Strips every
 * mode flag, then inserts `--<mode>` after the `shell` subcommand (or expands a bare
 * interactive `keryx` into `keryx shell --<mode>`).
 */
export function applyInheritedShellPermissionMode(
  argv: readonly string[],
  mode: PermissionMode,
): string[] {
  if (!isPermissionMode(mode)) return [...argv];
  const stripped: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i]!;
    if (w === "--ask" || w === "--trust" || w === "--auto") continue;
    if (w === "--permission-mode") {
      i++;
      continue;
    }
    if (w.startsWith("--permission-mode=")) continue;
    stripped.push(w);
  }
  const flag = `--${mode}`;
  const shellAt = stripped.findIndex((w, i) => {
    if (w !== "shell") return false;
    // `shell` is the subcommand after a keryx entry (or JS runner + entry).
    if (i === 0) return false;
    return KERYX_ENTRY_NAMES.has(baseName(stripped[i - 1])) || JS_RUNNERS.has(baseName(stripped[0]));
  });
  if (shellAt >= 0) {
    const out = [...stripped];
    out.splice(shellAt + 1, 0, flag);
    return out;
  }
  // Bare interactive `keryx` / `bun cli.ts` → make the shell subcommand explicit.
  let entryAt = -1;
  if (JS_RUNNERS.has(baseName(stripped[0]))) {
    entryAt = stripped.findIndex((w, i) => i > 0 && !w.startsWith("-") && !["run", "x", "exec"].includes(w));
  } else if (KERYX_ENTRY_NAMES.has(baseName(stripped[0]))) {
    entryAt = 0;
  }
  if (entryAt < 0 || !KERYX_ENTRY_NAMES.has(baseName(stripped[entryAt]))) return [...stripped, flag];
  const out = [...stripped];
  out.splice(entryAt + 1, 0, "shell", flag);
  return out;
}

/**
 * When `command` is only `cd` steps (optional) plus one interactive `keryx shell` (or bare `keryx`),
 * return the launch plan. Otherwise `null` — shell_exec keeps running the command locally.
 *
 * Examples that promote: `keryx shell`, `cd .keryx-flow-025 && keryx shell`, `bun src/cli.ts shell`.
 * Examples that do not: `keryx shell -p hi`, `keryx shell && sleep 1`, `bash -c 'keryx shell'`.
 */
export function parseInteractiveKeryxShellCommand(
  command: string,
  projectRoot: string,
): InteractiveKeryxShellLaunch | null {
  const root = path.resolve(projectRoot);
  let cwd = root;
  let launchWords: string[] | null = null;
  for (const seg of splitSegments(command)) {
    const words = seg.words.map(unescapeWord);
    if (words.length === 0) continue;
    if (baseName(words[0]) === "cd") {
      if (words.length !== 2) return null;
      const next = resolveCdTarget(root, cwd, words[1]!);
      if (next === null) return null;
      cwd = next;
      continue;
    }
    // A shell that wraps the line (`bash -c '…'`) is not promoted: argv would be the outer shell.
    if (["sh", "bash", "zsh", "dash", "ksh", "fish", "busybox"].includes(baseName(words[0]))) return null;
    const peeled = peelWrappers(words);
    if (!launchesInteractiveKeryx(peeled)) return null;
    if (launchWords !== null) return null;
    launchWords = peeled;
  }
  if (launchWords === null) return null;
  const leaf = path.basename(cwd);
  const title = cwd === root ? "keryx shell" : `keryx shell · ${leaf}`;
  return {
    cwd,
    argv: launchWords,
    title,
    task: cwd === root ? "nested keryx shell" : `nested keryx shell in ${leaf}`,
  };
}
