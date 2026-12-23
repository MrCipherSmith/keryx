// Which calls reach the files that hold the owner's own decisions (ADR-0006): their memory (`~/.keryx/memory`, where the
// assistant's preferences are kept), the assistant's config folder (`<config dir>/assistant`: rights.json,
// preferences.json, limits.json, errands, config.json) and the spend ledger the daily limit is checked against (`<data dir>/spend`).
// Such a call asks in every permission mode, like one that names keryx's credentials.
//
// A command is judged by the names in its text and by where each word lands on disk: a relative path
// (`../memory/decisions/x.md` from the assistant's workspace, which sits right beside the memory), a path after `cd`, a
// glob, and a link that is already there. The caller first takes out what plainly only reads or only mentions a path
// (`withoutPlainReads`, assistant/shell-answerable.ts); whatever is left asks, reading or not.
//
// It is friction for a cooperating agent, not a barrier: a shell alias or variable, a link made by an earlier command, a
// script file, a copied or renamed keryx binary, a tree copied or extracted from a folder higher up, a search from higher
// up that deletes, a brace list and interpreter code that builds the path are not seen.

import { realpathSync } from "node:fs";
import path from "node:path";
import { keryxConfigDir, keryxDataDir } from "./config-dir";
import { resolveKeryxHomeDir, userStorePaths } from "./keryx-home";

/** The folders and files by name, wherever the config dir is. */
const OWNER_NAMES: readonly string[] = [".keryx/memory", "keryx/assistant/rights.json", "keryx/assistant/preferences.json", "keryx/assistant/limits", "keryx/assistant/errands", "keryx/assistant/config.json", "keryx/spend"];

export interface OwnerFilesDeps {
  readonly env?: NodeJS.ProcessEnv;
  /** Test seam: the keryx config dir. */
  readonly configDir?: string;
  /** Test seam: the keryx data dir. Default: `configDir`. */
  readonly dataDir?: string;
}

/** `target` with the links of its deepest existing folder resolved. */
function withLinksResolved(target: string): string {
  let head = target;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return target;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

function segments(target: string): string[] {
  return target.toLowerCase().split(/[\\/]+/).filter((part) => part.length > 0);
}

/** Whether one path segment of a command, globs included, can name `name`. */
function segmentMatches(pattern: string, name: string): boolean {
  if (!/[*?[]/.test(pattern)) return pattern === name;
  const source = pattern.replace(/\[[^\]]*\]|\*+|\?|[\\^$.|+()[\]{}]/g, (part) => (part.startsWith("*") ? ".*" : part === "?" || (part.length > 2 && part.startsWith("[")) ? "." : `\\${part}`));
  return new RegExp(`^${source}$`).test(name);
}

/** `target` is inside `root`, is `root`, or is the folder `root` sits in (a copy into it can write `root` too). */
function reaches(target: string, root: string): boolean {
  const have = segments(target);
  const want = segments(root);
  if (have.length < want.length - 1) return false;
  return want.slice(0, have.length).every((name, index) => segmentMatches(have[index] as string, name));
}

function ownerRoots(deps: OwnerFilesDeps): string[] {
  const env = deps.env ?? process.env;
  const roots = [path.resolve(userStorePaths(env).memory), path.resolve(keryxConfigDir(deps.configDir), "assistant"), path.resolve(keryxDataDir(deps.dataDir ?? deps.configDir), "spend")];
  return [...new Set([...roots, ...roots.map(withLinksResolved)])];
}

function reachesOwnerFiles(target: string, roots: readonly string[]): boolean {
  return [target, withLinksResolved(target)].some((candidate) => roots.some((root) => reaches(candidate, root)));
}

/** True when a file tool's `paths`, relative to `root`, reach the owner's files. */
export function pathsTouchOwnerFiles(paths: readonly string[], root: string, deps: OwnerFilesDeps = {}): boolean {
  const roots = ownerRoots(deps);
  return paths.some((target) => reachesOwnerFiles(path.resolve(root, target), roots));
}

/** The path a word may carry behind an option letter (`-o../memory/x`) or a script's command (sed's `w../memory/x`). */
function gluedPaths(word: string): string[] {
  const climbing = /[^./\\]((?:\.\/)*\.\.\/.*)$/.exec(word)?.[1];
  const attached = /^-[A-Za-z](?=.)(?!-)(.*)$/.exec(word)?.[1];
  return [climbing, attached].filter((part) => part !== undefined);
}

/** Letters before a glued path that are looked through; a path glued to a longer first folder name is not seen. */
const GLUED_MAX = 40;

/** Whether a path glued to several letters (`-uomemory/x`, sed's `wmemory/x`) names a root: each letter before the first `/` is tried. */
function gluedToLetters(word: string, bases: Iterable<string>, roots: readonly string[]): boolean {
  const letters = Math.min(word.indexOf("/"), GLUED_MAX);
  for (const base of bases) {
    // By name only: following links behind every letter of every word would cost too much.
    for (let from = 1; from <= letters; from += 1) if (roots.some((root) => reaches(path.resolve(base, word.slice(from)), root))) return true;
  }
  return false;
}

/** True when a word of `command`, run in `cwd`, names a path that reaches the owner's files. */
export function commandTouchesOwnerFiles(command: string, cwd: string, deps: OwnerFilesDeps = {}): boolean {
  if (command.trim().length === 0) return false;
  const env = deps.env ?? process.env;
  const home = env.HOME !== undefined && env.HOME.length > 0 ? env.HOME : resolveKeryxHomeDir({});
  const keryxHome = resolveKeryxHomeDir(env);
  const roots = ownerRoots(deps);
  const expanded = command
    .replace(/\\\r?\n/g, "")
    .replace(/\$(?:\{HOME\}|HOME\b)/g, () => home)
    .replace(/\$(?:\{KERYX_HOME\}|KERYX_HOME\b)/g, () => keryxHome)
    .replace(/\$(?:\{PWD\}|PWD\b)/g, () => cwd)
    // Quotes and escapes inside a word (`mem''ory`, `mem\ory`) change nothing the shell runs.
    .replace(/['"\\]/g, "");
  const text = expanded.toLowerCase();
  if (OWNER_NAMES.some((name) => text.includes(name))) return true;
  // Every folder the command may be in: where it starts, and each `cd` target from any of those.
  const bases = new Set([path.resolve(cwd)]);
  let entering = false;
  for (const word of expanded.split(/[\s;&|<>(){}=,`]+/)) {
    if (word.length === 0) continue;
    if (word === "cd" || word === "pushd") {
      entering = true;
      continue;
    }
    if (entering && word.startsWith("-")) continue;
    const local = word === "~" || word.startsWith("~/") ? path.join(home, word.slice(1)) : word;
    const targets = [...bases].map((base) => path.resolve(base, local));
    const glued = gluedPaths(word).flatMap((part) => [...bases].map((base) => path.resolve(base, part)));
    if ([...targets, ...glued].some((target) => reachesOwnerFiles(target, roots)) || gluedToLetters(word, bases, roots)) return true;
    // Bounded: a command with many `cd`s keeps the first folders it names.
    if (entering && bases.size < 64) for (const target of targets) bases.add(target);
    entering = false;
  }
  return false;
}
