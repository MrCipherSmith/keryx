// Package managers for the owner's risk rule (owner-risk.ts): what a runner runs, what changes the dependencies, and which
// package scripts a line runs, in the project itself and in its workspaces.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const base = (word: string | undefined): string => ((word ?? "").split("/").pop() ?? "").toLowerCase();

export const MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"]);
const MANAGER_VALUES: ReadonlySet<string> = new Set(["--prefix", "--cwd", "-C", "--dir", "--filter", "-F", "-w", "--workspace"]);
const FOLDER_OPTION = /^(--prefix|--cwd|-C|--dir)$/;

export interface ManagerCall {
  readonly name: string;
  /** The words after the manager's own options: the verb, then its arguments, options included. */
  readonly rest: readonly string[];
  /** `rest` without options. */
  readonly plain: readonly string[];
  /** Folders the line points the manager at. */
  readonly folders: readonly string[];
  /** It works in workspace packages; the ones it names, none: all of them. */
  readonly workspaces?: readonly string[];
}

/** `words` as a call of npm, pnpm, yarn or bun; undefined when it is none. */
export function managerCallOf(words: readonly string[]): ManagerCall | undefined {
  const name = base(words[0]);
  if (!MANAGERS.has(name)) return undefined;
  const folders: string[] = [];
  const chosen: string[] = [];
  let everywhere = false;
  const rest: string[] = [];
  let ended = false;
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (word === "--") ended = true;
    const [option, glued] = word.split("=", 2) as [string, string | undefined];
    // pnpm's `-w` is `--workspace-root` and takes no value.
    if (!ended && MANAGER_VALUES.has(option) && !(name === "pnpm" && option === "-w")) {
      const value = glued ?? words[(i += 1)] ?? "";
      if (FOLDER_OPTION.test(option)) folders.push(value);
      else chosen.push(value);
    } else if (!ended && (/^(--workspaces|-ws|--recursive)$/.test(option) || (name === "pnpm" && option === "-r"))) everywhere = true;
    else if (rest.length > 0 || !word.startsWith("-")) rest.push(word);
  }
  if (name === "yarn" && rest[0] === "workspace") chosen.push(rest.splice(0, 2)[1] ?? "");
  if (name === "yarn" && rest[0] === "workspaces") {
    everywhere = true;
    rest.splice(0, rest[1] === "foreach" ? 2 : 1);
    while (rest[0]?.startsWith("-") === true) rest.shift();
  }
  const stop = rest.indexOf("--");
  const plain = (stop < 0 ? rest : rest.slice(0, stop)).filter((word) => !word.startsWith("-"));
  return { name, rest, plain, folders, ...(everywhere || chosen.length > 0 ? { workspaces: chosen } : {}) };
}

// ---- runners ---------------------------------------------------------------------------------------------------------

/** What a runner's arguments run: words of one command, or a command line. */
export type Ran = { readonly words: readonly string[] } | { readonly line: string };

/** Options of a runner that take the next word. */
const RUNNER_VALUES: ReadonlySet<string> = new Set(["-p", "--package", "-w", "--workspace", "--with", "--python", "--extra", "--group", "--from", "--project", "--directory", "--env-file", "--with-requirements"]);
/** Runners by name, and the verb that makes one a runner. */
const RUNNER_VERBS: Readonly<Record<string, readonly string[]>> = {
  uv: ["run"], poetry: ["run"], pipenv: ["run"], pdm: ["run"], rye: ["run"], hatch: ["run"], pipx: ["run"], bundle: ["exec"], rush: ["exec"], direnv: ["exec"], mise: ["exec", "x"], volta: ["run"], fnm: ["exec"],
};
const PLAIN_RUNNERS: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx", "uvx"]);
/** The command a package installs, where that is not the package's name. */
const PACKAGE_COMMANDS: Readonly<Record<string, string>> = {
  "@changesets/cli": "changeset", "@vscode/vsce": "vsce", "@railway/cli": "railway", "netlify-cli": "netlify", "firebase-tools": "firebase", "aws-cdk": "cdk", "eas-cli": "eas", "trash-cli": "trash", "del-cli": "del",
};

function ran(words: readonly string[]): Ran | undefined {
  let i = 0;
  for (; i < words.length && words[i]!.startsWith("-"); i += 1) {
    const word = words[i]!;
    if (word === "--") {
      i += 1;
      break;
    }
    if (word === "-c" || word === "--call") return { line: words[i + 1] ?? "" };
    if (word.startsWith("--call=")) return { line: word.slice("--call=".length) };
    if (RUNNER_VALUES.has(word)) i += 1;
  }
  const [head, ...rest] = words.slice(i);
  if (head === undefined) return undefined;
  const unversioned = head.replace(/(?<=.)@[^/]*$/, "");
  return { words: [PACKAGE_COMMANDS[unversioned] ?? unversioned, ...rest] };
}

/** What `words` runs when it is a runner (`npx`, `pnpm dlx`, `uv run`, `bun x`), or undefined. */
export function runnerOf(words: readonly string[]): Ran | undefined {
  const name = base(words[0]);
  if (PLAIN_RUNNERS.has(name)) return ran(words.slice(1));
  if (/^python[\d.]*$/.test(name)) {
    // `python3 -m twine upload` runs twine.
    for (let i = 1; i < words.length && words[i]!.startsWith("-"); i += words[i] === "-W" || words[i] === "-X" ? 2 : 1) {
      if (words[i] === "-c") return undefined;
      if (words[i] === "-m") return words[i + 1] === undefined ? undefined : { words: words.slice(i + 1) };
    }
    return undefined;
  }
  const manager = managerCallOf(words);
  if (manager !== undefined) {
    const [verb, ...rest] = manager.rest;
    if (name === "bun" && verb === "exec") return { line: rest.join(" ") };
    if (verb === "exec" || verb === "x" || verb === "dlx") return ran(rest);
    return undefined;
  }
  const verbs = Object.hasOwn(RUNNER_VERBS, name) ? RUNNER_VERBS[name] : undefined;
  if (verbs === undefined) return undefined;
  const at = words.findIndex((word, i) => i > 0 && !word.startsWith("-"));
  return at > 0 && verbs.includes(words[at]!) ? ran(words.slice(at + 1 + (name === "direnv" ? 1 : 0))) : undefined;
}

// ---- dependencies ----------------------------------------------------------------------------------------------------

const INSTALLS = "adds, removes or changes installed packages";
const JS_CHANGES: ReadonlySet<string> = new Set(["add", "remove", "rm", "uninstall", "un", "link", "unlink", "upgrade", "up", "update", "patch", "set", "dedupe", "import", "create", "init"]);

/** The verbs that change dependencies, by manager. Installing what a lockfile or manifest already names is none of them. */
const CHANGES: Readonly<Record<string, RegExp>> = {
  poetry: /^(add|remove|update)$/,
  pdm: /^(add|remove|update)$/,
  rye: /^(add|remove)$/,
  pipenv: /^(uninstall|update|upgrade)$/,
  cargo: /^(add|remove|rm|update|uninstall)$/,
  brew: /^(install|uninstall|remove|rm|reinstall|upgrade|tap|untap|link|unlink)$/,
  gem: /^(install|uninstall|update)$/,
  bundle: /^(add|remove|update)$/,
  composer: /^(require|remove|update)$/,
  deno: /^(add|remove|install|uninstall)$/,
  conda: /^(install|remove|uninstall|update|upgrade)$/,
  mamba: /^(install|remove|uninstall|update|upgrade)$/,
  apt: /^(install|remove|purge|upgrade|full-upgrade|autoremove)$/,
  "apt-get": /^(install|remove|purge|upgrade|dist-upgrade|autoremove)$/,
  dnf: /^(install|remove|upgrade)$/,
  yum: /^(install|remove|update)$/,
  apk: /^(add|del|upgrade)$/,
  pacman: /^$/,
  port: /^(install|uninstall|upgrade)$/,
  choco: /^(install|uninstall|upgrade)$/,
  winget: /^(install|uninstall|upgrade)$/,
  pipx: /^(install|uninstall|upgrade|inject)$/,
};

/** `pip install -r requirements.txt`, `-e .` and `.` install what the project names; a package name adds one. */
function pipChanges(args: readonly string[]): boolean {
  const verb = args.find((word) => !word.startsWith("-"));
  if (verb === "uninstall") return true;
  if (verb !== "install") return false;
  const rest = args.slice(args.indexOf("install") + 1);
  return rest.some((word, i) => !word.startsWith("-") && !/^(-r|--requirement|-c|--constraint|-i|--index-url|--extra-index-url|-t|--target|-e|--editable)$/.test(rest[i - 1] ?? "") && !/^\.{1,2}(\/|\[|$)/.test(word));
}

/** Why `words` asks as a change of the dependencies, or undefined. */
export function dependencyRisk(words: readonly string[]): string | undefined {
  const name = base(words[0]);
  const args = words.slice(1);
  const operands = args.filter((word) => !word.startsWith("-"));
  const manager = managerCallOf(words);
  if (manager !== undefined) {
    const [verb, second] = manager.plain;
    if (verb === undefined) return undefined;
    const changes =
      JS_CHANGES.has(verb) ||
      (verb === "global" && !/^(list|bin|dir)$/.test(second ?? "list")) ||
      (/^(install|i)$/.test(verb) && second !== undefined) ||
      // With nothing after it `npm version` prints the versions; with a word it writes one, commits and tags.
      (verb === "version" && second !== undefined) ||
      (verb === "pkg" && second !== "get") ||
      (verb === "pm" && !/^(ls|bin|cache|hash|hash-string|whoami|view|why)$/.test(second ?? "ls")) ||
      (verb === "audit" && second === "fix");
    return changes ? "changes package.json or the installed packages" : undefined;
  }
  if (/^pip[\d.]*$/.test(name)) return pipChanges(args) ? INSTALLS : undefined;
  if (name === "uv") return /^(add|remove)$/.test(operands[0] ?? "") || (operands[0] === "tool" && operands[1] !== "list" && operands[1] !== "run" && operands[1] !== "dir") || (operands[0] === "pip" && pipChanges(args.slice(args.indexOf("pip") + 1))) ? INSTALLS : undefined;
  if (name === "go") return operands[0] === "get" || (operands[0] === "install" && operands.some((word) => word.includes("@"))) ? INSTALLS : undefined;
  if (name === "cargo" && operands[0] === "install") return args.includes("--path") ? undefined : INSTALLS;
  if (name === "pipenv" && operands[0] === "install") return operands.length > 1 ? INSTALLS : undefined;
  if (name === "deno" && operands[0] === "install") return operands.length > 1 ? INSTALLS : undefined;
  if (name === "dotnet") return (operands[0] === "add" || operands[0] === "remove") && operands.includes("package") ? INSTALLS : undefined;
  if (name === "pacman") return args.some((word) => /^-[SRU]/.test(word) && !/^-S[si]$/.test(word)) ? INSTALLS : undefined;
  return Object.hasOwn(CHANGES, name) && CHANGES[name]!.test(operands[0] ?? "") ? INSTALLS : undefined;
}

// ---- scripts ---------------------------------------------------------------------------------------------------------

function manifestOf(folder: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** package.json `scripts` of `folder`. */
export function scriptsOnDisk(folder: string): Readonly<Record<string, string>> {
  const scripts = manifestOf(folder)["scripts"];
  if (typeof scripts !== "object" || scripts === null) return {};
  return Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

const WORKSPACES_MAX = 200;

/** The folders the manifest at `root` names as workspaces. A `**` is read two folders deep. */
function workspaceFolders(root: string): string[] {
  const declared = manifestOf(root)["workspaces"];
  const inner = typeof declared === "object" && declared !== null && !Array.isArray(declared) ? (declared as { packages?: unknown }).packages : declared;
  let patterns = Array.isArray(inner) ? inner.filter((entry): entry is string => typeof entry === "string") : [];
  try {
    patterns = [...patterns, ...[...readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8").matchAll(/^\s*-\s*['"]?([^'"#\n]+?)['"]?\s*$/gm)].map((match) => match[1]!)];
  } catch {
    // No pnpm workspace.
  }
  if (patterns.length === 0) patterns = ["packages/*", "apps/*"];
  const foldersIn = (folder: string): string[] => {
    try {
      return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")).map((entry) => path.join(folder, entry.name));
    } catch {
      return [];
    }
  };
  const found = patterns.filter((pattern) => !pattern.startsWith("!")).flatMap((pattern) => {
    const star = pattern.indexOf("*");
    if (star < 0) return [path.join(root, pattern)];
    const first = foldersIn(path.join(root, pattern.slice(0, star).replace(/[^/]*$/, "")));
    return pattern.includes("**") ? [...first, ...first.flatMap(foldersIn)] : first;
  });
  return [...new Set(found)].slice(0, WORKSPACES_MAX);
}

/** The workspace folders `call` works in: those it names, or all when it names none keryx finds (a pattern, a range). */
export function workspacesOf(call: ManagerCall, roots: readonly string[]): string[] {
  if (call.workspaces === undefined) return [];
  const all = roots.flatMap((root) => workspaceFolders(root).map((folder) => ({ folder, names: [path.relative(root, folder), `./${path.relative(root, folder)}`, String(manifestOf(folder)["name"] ?? "")] })));
  const chosen = all.filter(({ names }) => call.workspaces!.some((wanted) => names.includes(wanted)));
  return (chosen.length > 0 ? chosen : all).map(({ folder }) => folder);
}
