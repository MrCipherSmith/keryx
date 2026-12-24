import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isPathInside, toPosix } from "../lib/fs";
import { inferModule, isDeprecated, portableOriginRef } from "./import-skills";
import { OverlayError, redactCredentials } from "./overlay-error";
import { hasProjectSkillSlug, projectSkillSlug, resolveOriginPath } from "./project-skills";

export type SourcePackage = {
  module: string;
  name: string;
  /** What the installed SKILL.md records as its `Origin`. */
  origin: string;
  /** Package-relative posix path to the file's text. Always holds `SKILL.md`. */
  files: Map<string, string>;
};

export type SourceRule = {
  /** Posix path below the source's rules directory, and below `rules/project/`. */
  ref: string;
  content: string;
  origin: string;
};

/** A package or rule the source has but keryx does not read: an installed copy of it is left as it is. */
export type WithheldSource = { kind: "package"; name: string; module?: string } | { kind: "rule"; ref: string };

export type SkippedSource = { path: string; reason: string };

export type OverlayContents = {
  packages: SourcePackage[];
  rules: SourceRule[];
  withheld: WithheldSource[];
  skipped: SkippedSource[];
};

export type OverlaySource = OverlayContents & {
  /** What the record keeps: a repository URL, or a portable directory reference. */
  source: string;
  ref?: string;
  commit?: string;
  path?: string;
};

export type ReadOverlaySourceOptions = {
  projectRoot: string;
  from: string;
  ref?: string | undefined;
  path?: string | undefined;
  /** Where a repository is cloned; default the system's temporary directory. */
  tempRoot?: string | undefined;
};

type Locator = { kind: "git"; url: string } | { kind: "directory"; path: string };

const CREDENTIAL_REFUSAL =
  "--from carries a credential. Give the URL without it and let git's own credential helper or SSH key supply it.";
// eslint-disable-next-line no-control-regex -- control characters and spaces are what is refused.
const UNPRINTABLE = /[\u0000-\u0020\u007f]/;

/** What `--from` names. A refusal never quotes the value: it may hold a credential. */
export function parseOverlayLocator(from: string): Locator {
  if (from === "" || from.startsWith("-")) {
    throw new OverlayError("--from must be a directory or a repository URL.");
  }
  const bare = from.replace(/^git\+/i, "");
  if (/^[a-z][a-z0-9+.-]*::/i.test(bare)) {
    throw new OverlayError("--from uses a git remote helper; only https, ssh and file repositories are read.");
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(bare)?.[1]?.toLowerCase();
  if (scheme !== undefined) return { kind: "git", url: checkedUrl(bare, scheme) };
  const userInfo = /^([^/\\]+)@[^/\\:]+:/.exec(bare)?.[1];
  if (userInfo !== undefined) {
    if (userInfo.includes(":")) throw new OverlayError(CREDENTIAL_REFUSAL);
    if (UNPRINTABLE.test(bare)) throw new OverlayError("--from is not a repository URL.");
    return { kind: "git", url: bare };
  }
  return { kind: "directory", path: from };
}

function checkedUrl(url: string, scheme: string): string {
  if (scheme !== "https" && scheme !== "ssh" && scheme !== "file") {
    throw new OverlayError(`--from uses ${scheme}://; only https, ssh and file repositories are read.`);
  }
  if (/[?#]/.test(url)) {
    throw new OverlayError("--from has a query or fragment, which can carry a credential. Give the plain repository URL.");
  }
  const authority = url.slice(scheme.length + 3).split("/")[0] ?? "";
  if (authority.includes("@")) {
    const userInfo = authority.slice(0, authority.lastIndexOf("@"));
    // An SSH URL names its user; anything else before the `@` is a secret.
    if (scheme !== "ssh" || /:|%3a/i.test(userInfo)) throw new OverlayError(CREDENTIAL_REFUSAL);
  }
  if (UNPRINTABLE.test(url) || !URL.canParse(url)) throw new OverlayError("--from is not a repository URL.");
  return url;
}

function checkedRef(ref: string): string {
  if (ref === "" || /^[-+]/.test(ref) || UNPRINTABLE.test(ref) || /[:\\]|\.\./.test(ref)) {
    throw new OverlayError("--ref must be a branch, tag or commit name.");
  }
  return ref;
}

function checkedInnerPath(value: string): string {
  const trimmed = value.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  const segments = trimmed.split("/");
  const unsafe = segments.some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git");
  // eslint-disable-next-line no-control-regex -- control characters are what is refused.
  if (unsafe || trimmed.startsWith("-") || /[\\\u0000-\u001f]/.test(trimmed)) {
    throw new OverlayError("--path must be a relative directory inside the source.");
  }
  return trimmed;
}

/** How the record spells the source `from` names, for comparing one run's source with the recorded one. */
export function overlaySourceId(projectRoot: string, from: string): string {
  const locator = parseOverlayLocator(from);
  return locator.kind === "git" ? locator.url : portableOriginRef(resolveOriginPath(locator.path, projectRoot), projectRoot);
}

/** Read the whole overlay into memory. A repository's clone is gone again when this returns or throws. */
export async function readOverlaySource(options: ReadOverlaySourceOptions): Promise<OverlaySource> {
  const locator = parseOverlayLocator(options.from);
  const inner = options.path === undefined ? undefined : checkedInnerPath(options.path);
  const source = overlaySourceId(options.projectRoot, options.from);
  const recorded = { source, ...(inner === undefined ? {} : { path: inner }) };

  if (locator.kind === "directory") {
    if (options.ref !== undefined) {
      throw new OverlayError("--ref needs a repository URL; for a local repository use file://<absolute path>.");
    }
    const directory = resolveOriginPath(locator.path, options.projectRoot);
    const info = await stat(directory).catch(() => undefined);
    if (info?.isDirectory() !== true) {
      throw new OverlayError(`--from ${redactCredentials(options.from)} is not a directory.`, 2);
    }
    const contents = await readContents(directory, inner, (relative) =>
      portableOriginRef(path.join(directory, relative), options.projectRoot),
    );
    return { ...recorded, ...contents };
  }

  const ref = options.ref === undefined ? undefined : checkedRef(options.ref);
  const workspace = await mkdtemp(path.join(options.tempRoot ?? tmpdir(), "keryx-overlay-"));
  try {
    const checkout = path.join(workspace, "clone");
    const commit = await fetchRevision(workspace, checkout, locator.url, ref);
    const contents = await readContents(checkout, inner, (relative) => `git+${locator.url}#${commit}:${relative}`);
    return { ...recorded, ...(ref === undefined ? {} : { ref }), commit, ...contents };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

const GIT_TIMEOUT_MS = 60_000;

/** The caller's environment minus anything that would prompt, or point git at another repository. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: `${process.env.GIT_SSH_COMMAND ?? "ssh"} -oBatchMode=yes`,
    GIT_ALLOW_PROTOCOL: "https:ssh:file",
    GIT_LFS_SKIP_SMUDGE: "1",
  };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[name];
  }
  return env;
}

function git(cwd: string, args: string[]): Promise<string> {
  const fixed = ["-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", "-c", "protocol.ext.allow=never"];
  return new Promise((resolve, reject) => {
    execFile("git", [...fixed, ...args], { cwd, env: gitEnvironment(), timeout: GIT_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error === null) return resolve(stdout);
      const fatal = stderr.split("\n").find((line) => /^(fatal|error):/.test(line));
      reject(new Error(redactCredentials(fatal ?? (error.killed ? "git timed out" : "git failed"))));
    });
  });
}

/** A one-commit checkout of `ref` (default: the repository's head) and the commit it resolved to. */
async function fetchRevision(workspace: string, checkout: string, url: string, ref: string | undefined): Promise<string> {
  try {
    await git(workspace, ["init", "--quiet", "--template=", checkout]);
    await git(checkout, [
      "fetch", "--quiet", "--depth", "1", "--no-tags", "--no-recurse-submodules", "--end-of-options", url, ref ?? "HEAD",
    ]);
    await git(checkout, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    return (await git(checkout, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "git failed";
    throw new OverlayError(`cannot fetch ${ref ?? "the default branch"} from ${redactCredentials(url)}: ${reason}`, 2);
  }
}

type Scan = {
  /** Realpath of the source; nothing is read outside it. */
  root: string;
  originFor: (relative: string) => string;
  contents: OverlayContents;
};

/** The first layout under the source that holds anything: metaproject (root, then `.metaproject/`), then flat. */
async function readContents(
  directory: string,
  inner: string | undefined,
  originFor: (relative: string) => string,
): Promise<OverlayContents> {
  const root = await realpath(directory);
  const base = inner === undefined ? root : await innerDirectory(root, inner);
  const layouts = [
    { at: base, skills: "project-skills", rules: "rules/project", nested: true },
    { at: path.join(base, ".metaproject"), skills: "project-skills", rules: "rules/project", nested: true },
    { at: base, skills: "skills", rules: "rules", nested: false },
  ];
  for (const layout of layouts) {
    const scan: Scan = { root, originFor, contents: { packages: [], rules: [], withheld: [], skipped: [] } };
    const skills = await realDirectory(root, path.join(layout.at, layout.skills));
    if (skills !== undefined) {
      if (layout.nested) await scanModules(scan, skills);
      else await scanPackages(scan, skills, undefined);
    }
    const rules = await realDirectory(root, path.join(layout.at, layout.rules));
    if (rules !== undefined) await scanRules(scan, rules, "");
    const { packages, rules: found, withheld } = scan.contents;
    if (packages.length + found.length + withheld.length > 0) {
      refuseSharedNames(scan.contents);
      return scan.contents;
    }
  }
  return { packages: [], rules: [], withheld: [], skipped: [] };
}

async function innerDirectory(root: string, inner: string): Promise<string> {
  const resolved = await realpath(path.join(root, inner)).catch(() => undefined);
  if (resolved === undefined || (resolved !== root && !isPathInside(root, resolved))) {
    throw new OverlayError(`--path ${inner} is not a directory inside the source.`);
  }
  if (!(await stat(resolved)).isDirectory()) throw new OverlayError(`--path ${inner} is not a directory inside the source.`);
  return resolved;
}

/** `directory` when every component below `root` is a real directory, so no link is followed to it. */
async function realDirectory(root: string, directory: string): Promise<string | undefined> {
  let current = root;
  for (const segment of path.relative(root, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await lstat(current).catch(() => undefined);
    if (info?.isDirectory() !== true) return undefined;
  }
  return current;
}

const IGNORED_ENTRIES = new Set([".git", ".DS_Store"]);

async function entriesOf(directory: string): Promise<Dirent[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => !IGNORED_ENTRIES.has(entry.name)).sort((a, b) => a.name.localeCompare(b.name));
}

const relativeTo = (scan: Scan, absolute: string): string => toPosix(path.relative(scan.root, absolute));

function skip(scan: Scan, absolute: string, reason: string): void {
  scan.contents.skipped.push({ path: relativeTo(scan, absolute), reason });
}

/** A file's text, or why it is not read. */
async function readText(entry: Dirent, absolute: string): Promise<{ text: string } | { reason: string }> {
  if (entry.isSymbolicLink()) return { reason: "a symlink is not followed" };
  if (!entry.isFile()) return { reason: "not a regular file" };
  if (entry.name.includes("\\")) return { reason: "a backslash in the name" };
  const bytes = await readFile(absolute);
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? { text } : { reason: "not UTF-8 text" };
}

async function scanModules(scan: Scan, directory: string): Promise<void> {
  for (const entry of await entriesOf(directory)) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) await scanPackages(scan, absolute, entry.name);
    else if (entry.isSymbolicLink()) skip(scan, absolute, "a symlink is not followed");
  }
}

/** The packages that are direct children of `directory`; `module` is absent in the flat layout. */
async function scanPackages(scan: Scan, directory: string, module: string | undefined): Promise<void> {
  for (const entry of await entriesOf(directory)) {
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) skip(scan, absolute, "a symlink is not followed");
    else if (entry.isDirectory()) await scanPackage(scan, absolute, entry.name, module);
  }
}

async function scanPackage(scan: Scan, directory: string, directoryName: string, module: string | undefined): Promise<void> {
  const skillEntry = (await entriesOf(directory)).find((entry) => entry.name === "SKILL.md");
  if (skillEntry === undefined) return skip(scan, directory, "no SKILL.md");
  if (!hasProjectSkillSlug(directoryName) || (module !== undefined && !hasProjectSkillSlug(module))) {
    throw new OverlayError(`${relativeTo(scan, directory)} has no letter or digit to name it by.`);
  }
  const name = projectSkillSlug(directoryName);
  const moduleName = module === undefined ? undefined : projectSkillSlug(module);
  const skillMd = path.join(directory, "SKILL.md");
  const skill = await readText(skillEntry, skillMd);
  if (!("text" in skill)) {
    scan.contents.withheld.push({ kind: "package", name, ...(moduleName === undefined ? {} : { module: moduleName }) });
    return skip(scan, skillMd, skill.reason);
  }
  if (isDeprecated(skill.text)) return skip(scan, directory, "deprecated");

  const files = new Map<string, string>();
  await collectFiles(scan, directory, "", files);
  scan.contents.packages.push({
    module: moduleName ?? moduleOf(scan, directory, name, skill.text),
    name,
    origin: scan.originFor(relativeTo(scan, skillMd)),
    files,
  });
}

function moduleOf(scan: Scan, directory: string, name: string, content: string): string {
  try {
    return inferModule(name, content);
  } catch (error) {
    throw new OverlayError(
      `cannot tell which module ${relativeTo(scan, directory)} belongs to; give its SKILL.md a metadata.category.`,
      1,
      { cause: error },
    );
  }
}

async function collectFiles(scan: Scan, directory: string, prefix: string, into: Map<string, string>): Promise<void> {
  for (const entry of await entriesOf(directory)) {
    const absolute = path.join(directory, entry.name);
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectFiles(scan, absolute, relative, into);
      continue;
    }
    const file = await readText(entry, absolute);
    if ("text" in file) into.set(relative, file.text);
    else skip(scan, absolute, file.reason);
  }
}

const RULE_EXTENSIONS = new Set([".md", ".mdc"]);

async function scanRules(scan: Scan, directory: string, prefix: string): Promise<void> {
  for (const entry of await entriesOf(directory)) {
    const absolute = path.join(directory, entry.name);
    const ref = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await scanRules(scan, absolute, ref);
    } else if (!RULE_EXTENSIONS.has(path.extname(entry.name))) {
      skip(scan, absolute, "not a *.md or *.mdc rule");
    } else {
      const file = await readText(entry, absolute);
      if ("text" in file) {
        scan.contents.rules.push({ ref, content: file.text, origin: scan.originFor(relativeTo(scan, absolute)) });
      } else {
        scan.contents.withheld.push({ kind: "rule", ref });
        skip(scan, absolute, file.reason);
      }
    }
  }
}

function refuseSharedNames(contents: OverlayContents): void {
  const seen = new Set<string>();
  for (const item of contents.packages) {
    const key = `${item.module}/${item.name}`;
    if (seen.has(key)) throw new OverlayError(`two packages of the source install as ${key}; rename one.`);
    seen.add(key);
  }
}
