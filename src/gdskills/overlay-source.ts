import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isPathInside, toPosix } from "../lib/fs";
import { OVERLAY_LAYOUTS, type OverlayLayout } from "./copy-state";
import { categoryAdvice, inferModule, isDeprecated, portableOriginRef } from "./import-skills";
import { redactCredentials } from "../lib/url-credentials";
import { OverlayError } from "./overlay-error";
import { hasProjectSkillSlug, projectSkillSlug, resolveOriginPath } from "./project-skills";
import { canonicalRuleReference } from "./rule-references";

export type SourcePackage = {
  module: string;
  name: string;
  /** The address of the source and `path` in it: what the installed SKILL.md records as its `Origin`. */
  origin: string;
  /** Posix path of its SKILL.md below the root of the source. */
  path: string;
  /** Package-relative posix path to the file's text. Always holds `SKILL.md`. */
  files: Map<string, string>;
  /** Files and directories of the package that were not read, and why. */
  unread: SkippedSource[];
};

export type SourceRule = {
  /** Posix path below `rules/project/`: the one below the source's rules directory, spelled as a citation of it is read: {@link canonicalRuleReference}. */
  ref: string;
  /** `ref` as the source spells it. */
  spelled: string;
  /** Posix path below the root of the source. */
  path: string;
  content: string;
  origin: string;
};

export type SkippedSource = { path: string; reason: string };

/**
 * Packages or rules the source has at `path` but keryx does not read: what is
 * installed of them is left as it is. An absent `module` or `name` stands for
 * any; `under` is a rule's ref or a directory of rules, empty for all of them.
 */
export type WithheldSource = SkippedSource & {
  /** From a layout that was tried and passed over for the one that was read. */
  passedOver?: boolean;
} & ({ kind: "packages"; module?: string | undefined; name?: string | undefined } | { kind: "rules"; under: string });

/** A directory of a layout this run does not read, which holds packages or rules. */
export type OtherLayout = {
  layout: OverlayLayout;
  path: string;
  kind: WithheldSource["kind"];
  /** The names of its packages or the refs of its rules, those that could not be read included. */
  unitNames: ReadonlySet<string>;
};

export type OverlayContents = {
  /** The layout that was read; absent when none has anything that can be. */
  layout?: OverlayLayout;
  elsewhere?: OtherLayout[];
  packages: SourcePackage[];
  rules: SourceRule[];
  /** The packages marked deprecated: the source has them and drops them. No `module` in the flat layout, where it is not known. */
  deprecated: { module?: string | undefined; name: string }[];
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
  /** Read this layout only; default the first with something to read. */
  layout?: OverlayLayout | undefined;
  /** Where a repository is cloned; default the system's temporary directory. */
  tempRoot?: string | undefined;
};

type Locator = { kind: "git"; url: string } | { kind: "directory"; path: string };

const CREDENTIAL_REFUSAL =
  "--from carries a credential. Give the URL without it and let git's own credential helper or SSH key supply it.";
const QUERY_REFUSAL = "--from has a query or fragment, which can carry a credential. Give the plain repository URL.";
const URL_REFUSAL = "--from is not a repository URL.";
// eslint-disable-next-line no-control-regex -- control characters and spaces are what is refused.
const UNPRINTABLE = /[\u0000-\u0020\u007f]/;
/** `user@…` or `token@…`, bare or after a scheme with too few slashes to be a URL. */
const LEADING_USER_INFO = /^(?:[a-z][a-z0-9+.-]*:[/\\]*)?[^/\\]+@/i;

/** Where a masked address could be cut short: quotes, brackets and commas are no part of a user name. */
const UNMASKABLE = /['"`(),]/;

/**
 * An `@` behind a slash that can end a user info with that slash in it. One that starts a name without a dot or a port
 * is a scope (`/@acme/repo.git`), not a host; any other `@` in a path is written `%40`.
 */
const LATE_USER_INFO = /\/(?:[^/@]+@|@[^/]*[.:])/;

/** What `--from` names. A refusal never quotes the value: it may hold a credential. */
export function parseOverlayLocator(from: string): Locator {
  const bare = from.replace(/^git\+/i, "");
  if (bare === "" || bare.startsWith("-")) {
    throw new OverlayError("--from must be a directory or a repository URL.");
  }
  if (/^[a-z][a-z0-9+.-]*::/i.test(bare)) {
    throw new OverlayError("--from uses a git remote helper; only https, ssh and file repositories are read.");
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(bare)?.[1]?.toLowerCase();
  if (scheme !== undefined) return { kind: "git", url: checkedUrl(bare, scheme) };
  const userInfo = /^([^/\\]+)@[^/\\:]+:/.exec(bare)?.[1];
  if (userInfo !== undefined) {
    if (userInfo.includes(":")) throw new OverlayError(CREDENTIAL_REFUSAL);
    if (/[?#]/.test(bare)) throw new OverlayError(QUERY_REFUSAL);
    if (UNPRINTABLE.test(bare) || UNMASKABLE.test(userInfo)) throw new OverlayError(URL_REFUSAL);
    return { kind: "git", url: bare };
  }
  return { kind: "directory", path: from };
}

function checkedUrl(url: string, scheme: string): string {
  if (scheme !== "https" && scheme !== "ssh" && scheme !== "file") {
    throw new OverlayError(`--from uses ${scheme}://; only https, ssh and file repositories are read.`);
  }
  if (/[?#]/.test(url)) throw new OverlayError(QUERY_REFUSAL);
  const authority = url.slice(scheme.length + 3).split("/")[0] ?? "";
  if (authority.includes("@")) {
    const userInfo = authority.slice(0, authority.lastIndexOf("@"));
    // An SSH URL names its user; anything else before the `@` is a secret.
    if (scheme !== "ssh" || /:|%3a/i.test(userInfo)) throw new OverlayError(CREDENTIAL_REFUSAL);
    if (UNMASKABLE.test(userInfo)) throw new OverlayError(URL_REFUSAL);
  } else if (scheme !== "file" && LATE_USER_INFO.test(url.slice(scheme.length + 3 + authority.length))) {
    throw new OverlayError(CREDENTIAL_REFUSAL);
  }
  // With no host before the path, `https:///secret@host` hides its user info from the check above.
  const hostless = authority === "" && scheme !== "file";
  if (hostless || UNPRINTABLE.test(url) || !URL.canParse(url)) throw new OverlayError(URL_REFUSAL);
  return url;
}

function checkedRef(ref: string): string {
  if (ref === "" || /^[-+]/.test(ref) || UNPRINTABLE.test(ref) || /[:\\]|\.\./.test(ref)) {
    throw new OverlayError("--ref must be a branch, tag or commit name.");
  }
  return ref;
}

/** `--path` as the record keeps it: no leading `./`, no trailing slash; nothing for `.`, the root of the source. */
export function checkedInnerPath(value: string): string | undefined {
  if (/^\.(?:\/+\.?)*$/.test(value)) return undefined;
  const trimmed = value.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  const segments = trimmed.split("/");
  const unsafe = segments.some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git");
  // eslint-disable-next-line no-control-regex -- control characters are what is refused.
  if (unsafe || /[\\\u0000-\u001f]/.test(trimmed)) {
    throw new OverlayError("--path must be a relative directory inside the source.");
  }
  return trimmed;
}

/** How the record spells the source `from` names, for comparing one run's source with the recorded one. */
export function overlaySourceId(projectRoot: string, from: string): string {
  const locator = parseOverlayLocator(from);
  if (locator.kind === "git") return locator.url;
  const directory = resolveOriginPath(locator.path, projectRoot);
  const id = portableOriginRef(directory, projectRoot);
  return isPathInside(path.resolve(projectRoot), directory) && !namesDirectory(id, directory, projectRoot) ? `./${id}` : id;
}

/** Whether the next run reads `id` as `directory`, and not as an option, an address or a place below the home directory. */
function namesDirectory(id: string, directory: string, projectRoot: string): boolean {
  try {
    const locator = parseOverlayLocator(id);
    return locator.kind === "directory" && resolveOriginPath(locator.path, projectRoot) === directory;
  } catch (error) {
    if (error instanceof OverlayError) return false;
    throw error;
  }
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
    const found = await directoryAt(directory);
    if (!("directory" in found)) {
      if (LEADING_USER_INFO.test(options.from)) throw new OverlayError(CREDENTIAL_REFUSAL);
      const problem = found.unreadable === undefined ? "is not a directory or a repository URL" : found.unreadable;
      throw new OverlayError(`--from ${problem}.`, 2, { cause: found.cause });
    }
    const contents = await readContents({ directory, inner, layout: options.layout }, (relative) =>
      portableOriginRef(path.join(directory, relative), options.projectRoot),
    );
    return { ...recorded, ...contents };
  }

  const ref = options.ref === undefined ? undefined : checkedRef(options.ref);
  const workspace = await mkdtemp(path.join(options.tempRoot ?? tmpdir(), "keryx-overlay-"));
  try {
    const checkout = path.join(workspace, "clone");
    const commit = await fetchRevision({ workspace, checkout, url: locator.url, ref });
    const contents = await readContents({ directory: checkout, inner, layout: options.layout }, (relative) => `git+${locator.url}#${commit}:${relative}`);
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
    GIT_ALLOW_PROTOCOL: "https:ssh:file",
    GIT_LFS_SKIP_SMUDGE: "1",
  };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[name];
  }
  return env;
}

/** The same on every machine: no hooks, no other protocols, and the repository's own line ends. */
const GIT_CONFIG = ["core.hooksPath=/dev/null", "submodule.recurse=false", "protocol.ext.allow=never", "core.autocrlf=false", "core.eol=lf"];

function git(cwd: string, args: string[], environment: NodeJS.ProcessEnv = {}): Promise<string> {
  const fixed = GIT_CONFIG.flatMap((setting) => ["-c", setting]);
  const env = { ...gitEnvironment(), ...environment };
  return new Promise((resolve, reject) => {
    execFile("git", [...fixed, ...args], { cwd, env, timeout: GIT_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error === null) return resolve(stdout);
      const fatal = stderr.split("\n").find((line) => /^(fatal|error):/.test(line));
      // Without `error` as its cause: that one quotes the whole output, unmasked.
      reject(new Error(redactCredentials(fatal ?? (error.killed ? "git timed out" : "git failed"))));
    });
  });
}

/** The user's setting, or nothing: `git config` fails when the key is not set. */
const gitSetting = async (cwd: string, key: string): Promise<string> =>
  (await git(cwd, ["config", "--get", key]).catch(() => "")).trim();

/** The SSH command git would run for this user, in git's own order, told never to prompt. */
async function sshCommand(cwd: string): Promise<string> {
  const { GIT_SSH_COMMAND: command, GIT_SSH: program, GIT_SSH_VARIANT: variantOverride } = process.env;
  const [configured, variant] = await Promise.all([
    command || gitSetting(cwd, "core.sshCommand"),
    variantOverride ?? gitSetting(cwd, "ssh.variant").then((setting) => setting || "auto"),
  ]);
  const base = configured || (program ? `'${program.replaceAll("'", "'\\''")}'` : "ssh");
  return [base, ...batchOption(variant, programName(base))].join(" ");
}

/** What tells the program not to prompt. `variant` is git's own setting for which options it takes; `simple` takes none. */
function batchOption(variant: string, program: string): string[] {
  if (variant === "simple") return [];
  const plink = variant === "auto" ? ["plink", "tortoiseplink"].includes(program) : ["plink", "putty", "tortoiseplink"].includes(variant);
  return [plink ? "-batch" : "-oBatchMode=yes"];
}

/** The program a shell starts for `command`, without its directory and `.exe`: the first word that is no assignment. */
function programName(command: string): string {
  const words = command.match(/(?:[^\s'"\\]|\\.|'[^']*'|"(?:[^"\\]|\\.)*")+/gs) ?? [];
  const word = words.find((candidate) => !/^[a-z_]\w*=/i.test(candidate)) ?? "";
  const program = word.replace(
    /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/gs,
    (_quoted, single?: string, double?: string, escaped?: string) => single ?? double?.replace(/\\([$`"\\])/g, "$1") ?? escaped ?? "",
  );
  return (program.split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/\.exe$/, "");
}

type Revision = { workspace: string; checkout: string; url: string; ref: string | undefined };

/** A one-commit checkout of `ref` (default: the repository's head) and the commit it resolved to. */
async function fetchRevision({ workspace, checkout, url, ref }: Revision): Promise<string> {
  try {
    await git(workspace, ["init", "--quiet", "--template=", checkout]);
    await git(checkout, [
      "fetch", "--quiet", "--depth", "1", "--no-tags", "--no-recurse-submodules", "--end-of-options", url, ref ?? "HEAD",
    ], { GIT_SSH_COMMAND: await sshCommand(checkout) });
    await git(checkout, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    return (await git(checkout, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "git failed";
    throw new OverlayError(`cannot fetch ${ref ?? "the default branch"} from ${redactCredentials(url)}: ${reason}`, 2, { cause: error });
  }
}

type Scan = {
  /** Realpath of the source; nothing is read outside it. */
  root: string;
  originFor: (relative: string) => string;
  contents: OverlayContents;
  /** Of a layout this run does not read: a package that would stop a run is withheld instead. */
  survey: boolean;
};

type LayoutPlace = {
  name: OverlayLayout;
  at: string;
  skills: string;
  rules: string;
  nested: boolean;
  /** An entry of `rules` that is the rules directory of another layout. */
  foreignRules?: string;
};

function layoutsUnder(base: string): LayoutPlace[] {
  const places: Record<OverlayLayout, Omit<LayoutPlace, "name">> = {
    "project-skills": { at: base, skills: "project-skills", rules: "rules/project", nested: true },
    ".metaproject/project-skills": { at: path.join(base, ".metaproject"), skills: "project-skills", rules: "rules/project", nested: true },
    skills: { at: base, skills: "skills", rules: "rules", nested: false, foreignRules: "project" },
  };
  return OVERLAY_LAYOUTS.map((name) => ({ name, ...places[name] }));
}

type ReadScope = { directory: string; inner: string | undefined; layout: OverlayLayout | undefined };

/** What one layout of the source holds: the recorded one, or else the first with a package or a rule that can be read. */
async function readContents(
  { directory, inner, layout: recorded }: ReadScope,
  originFor: (relative: string) => string,
): Promise<OverlayContents> {
  const root = await realpath(directory);
  const base = inner === undefined ? root : await innerDirectory(root, inner);
  const places = layoutsUnder(base);
  const emptyScan = (survey: boolean): Scan => ({
    root, originFor, survey, contents: { packages: [], rules: [], deprecated: [], withheld: [], skipped: [] },
  });
  const passedOver: OverlayContents[] = [];
  for (const place of places) {
    if (recorded !== undefined && place.name !== recorded) continue;
    const scan = emptyScan(false);
    await scanLayout(scan, place);
    const { contents } = scan;
    if (recorded === undefined && contents.packages.length + contents.rules.length === 0) {
      passedOver.push(contents);
      continue;
    }
    refuseSharedNames(contents);
    // Tried before this one and already listed; a recorded layout was tried alone.
    const others = places.filter((other) => other !== place && (recorded !== undefined || places.indexOf(other) > places.indexOf(place)));
    const elsewhere: OtherLayout[] = [];
    for (const other of others) elsewhere.push(...(await otherLayout(emptyScan(true), other, contents)));
    return joinContents({ ...contents, layout: place.name, elsewhere }, passedOver);
  }
  return joinContents({ packages: [], rules: [], deprecated: [], withheld: [], skipped: [] }, passedOver);
}

/** `contents` with what the layouts tried before it could not read, so that nothing installed counts as dropped for it. */
function joinContents(contents: OverlayContents, passedOver: readonly OverlayContents[]): OverlayContents {
  const withheld = passedOver.flatMap((other) => other.withheld).map((entry) => ({ ...entry, passedOver: true }));
  const others = (contents.elsewhere ?? []).map(({ path: at, layout }) => ({
    path: at,
    reason: `another layout of the source (${layout}/); this run reads ${contents.layout}/`,
  }));
  const skipped = new Map(
    [...contents.skipped, ...passedOver.flatMap((other) => other.skipped), ...others].map((entry) => [entry.path, entry]),
  );
  return { ...contents, withheld: [...contents.withheld, ...withheld], skipped: [...skipped.values()] };
}

async function scanLayout(scan: Scan, { at, skills, rules, nested, foreignRules }: LayoutPlace): Promise<void> {
  const skillsAt = await layoutDirectory(scan, path.join(at, skills));
  if ("reason" in skillsAt) withhold(scan, { kind: "packages" }, { at: path.join(scan.root, skillsAt.path), reason: skillsAt.reason });
  else if ("directory" in skillsAt && nested) await scanModules(scan, skillsAt.directory);
  else if ("directory" in skillsAt) await scanPackages(scan, skillsAt.directory, undefined);
  const rulesAt = await layoutDirectory(scan, path.join(at, rules));
  if ("reason" in rulesAt) withhold(scan, { kind: "rules", under: "" }, { at: path.join(scan.root, rulesAt.path), reason: rulesAt.reason });
  else if ("directory" in rulesAt) await scanRules(scan, { directory: rulesAt.directory, prefix: "", except: foreignRules });
}

/**
 * The directories of a layout this run does not read that hold packages or
 * rules, whether `read` has them too or not; an entry that both scans could
 * not read is one entry, not two.
 */
async function otherLayout(scan: Scan, place: LayoutPlace, read: OverlayContents): Promise<OtherLayout[]> {
  await scanLayout(scan, place);
  // Two layouts share `rules/`: when that is a symlink, say, both scans meet it.
  const known = new Set(read.withheld.map((entry) => entry.path));
  const unitNames = { packages: new Set<string>(), rules: new Set<string>() };
  for (const { name } of scan.contents.packages) unitNames.packages.add(name);
  for (const { ref } of scan.contents.rules) unitNames.rules.add(ref);
  for (const entry of scan.contents.withheld) {
    if (known.has(entry.path)) continue;
    // An entry that stands for any package has no name; the empty one matches none.
    if (entry.kind === "packages") unitNames.packages.add(entry.name ?? "");
    else unitNames.rules.add(canonicalRuleReference(entry.under));
  }
  return (["packages", "rules"] as const).flatMap((kind) => {
    if (unitNames[kind].size === 0) return [];
    const directory = path.join(place.at, kind === "packages" ? place.skills : place.rules);
    return [{ layout: place.name, path: relativeTo(scan, directory), kind, unitNames: unitNames[kind] }];
  });
}

/** Whether a directory is at `file`, links followed. `unreadable`: something is, or may be, but it could not be told. */
async function directoryAt(file: string): Promise<{ directory: string } | { cause?: unknown; unreadable?: string }> {
  try {
    const directory = await realpath(file);
    return (await stat(directory)).isDirectory() ? { directory } : {};
  } catch (error) {
    const absent = codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR";
    return { cause: error, ...(absent ? {} : { unreadable: unreadableReason(error) }) };
  }
}

async function innerDirectory(root: string, inner: string): Promise<string> {
  const found = await directoryAt(path.join(root, inner));
  if (!("directory" in found)) {
    const { cause, unreadable } = found;
    if (unreadable !== undefined) throw new OverlayError(`--path ${inner} ${unreadable}.`, 2, { cause });
    throw new OverlayError(`--path ${inner} is not a directory inside the source.`, 1, { cause });
  }
  const { directory } = found;
  if (directory === root || isPathInside(root, directory)) return directory;
  throw new OverlayError(`--path ${inner} is not a directory inside the source.`);
}

type LayoutDirectory = { directory: string } | { absent: true } | SkippedSource;

/** `directory` when every component below the root is a real directory, so no link is followed to it. */
async function layoutDirectory(scan: Scan, directory: string): Promise<LayoutDirectory> {
  let current = scan.root;
  for (const segment of path.relative(scan.root, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isDirectory()) continue;
      return { path: relativeTo(scan, current), reason: info.isSymbolicLink() ? LINK_REASON : "not a directory" };
    } catch (error) {
      if (codeOf(error) === "ENOENT") return { absent: true };
      return { path: relativeTo(scan, current), reason: unreadableReason(error) };
    }
  }
  return { directory: current };
}

const LINK_REASON = "a symlink is not followed";
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "unknown error";
const unreadableReason = (error: unknown): string => `cannot be read (${codeOf(error)})`;

const IGNORED_ENTRIES = new Set([".git", ".DS_Store"]);

type Listing = { entries: Dirent[] } | { reason: string };

async function entriesOf(directory: string): Promise<Listing> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return { entries: entries.filter((entry) => !IGNORED_ENTRIES.has(entry.name)).sort((a, b) => a.name.localeCompare(b.name)) };
  } catch (error) {
    return { reason: unreadableReason(error) };
  }
}

const relativeTo = (scan: Scan, absolute: string): string => toPosix(path.relative(scan.root, absolute));

function skip(scan: Scan, absolute: string, reason: string): void {
  scan.contents.skipped.push({ path: relativeTo(scan, absolute), reason });
}

type Withheld = { kind: "packages"; module?: string | undefined; name?: string | undefined } | { kind: "rules"; under: string };

/** Report the entry `at` as not read, and keep what is installed of it. */
function withhold(scan: Scan, what: Withheld, { at, reason }: { at: string; reason: string }): void {
  skip(scan, at, reason);
  scan.contents.withheld.push({ ...what, path: relativeTo(scan, at), reason });
}

/** The entries of `directory`; one that cannot be listed is withheld as `what`. */
async function listOrWithhold(scan: Scan, directory: string, what: Withheld): Promise<Dirent[]> {
  const listing = await entriesOf(directory);
  if ("entries" in listing) return listing.entries;
  withhold(scan, what, { at: directory, reason: listing.reason });
  return [];
}

/** Why an entry is not read for its name alone: it would end up in a header line, a registry and a terminal. */
function nameProblem(name: string): string | undefined {
  return /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) ? "a control character in the name" : undefined;
}

/** Why a file or a directory inside a package or the rules is not read, whatever it holds. */
function pathProblem(entry: Dirent): string | undefined {
  if (entry.isSymbolicLink()) return LINK_REASON;
  return nameProblem(entry.name) ?? (entry.name.includes("\\") ? "a backslash in the name" : undefined);
}

/** A file's text, or why it is not read. */
async function readText(entry: Dirent, absolute: string): Promise<{ text: string } | { reason: string }> {
  const problem = pathProblem(entry);
  if (problem !== undefined) return { reason: problem };
  if (!entry.isFile()) return { reason: "not a regular file" };
  try {
    const bytes = await readFile(absolute);
    const text = bytes.toString("utf8");
    return Buffer.from(text, "utf8").equals(bytes) ? { text } : { reason: "not UTF-8 text" };
  } catch (error) {
    return { reason: unreadableReason(error) };
  }
}

async function scanModules(scan: Scan, directory: string): Promise<void> {
  for (const entry of await listOrWithhold(scan, directory, { kind: "packages" })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const absolute = path.join(directory, entry.name);
    const problem = entry.isSymbolicLink() ? LINK_REASON : nameProblem(entry.name);
    if (problem === undefined) await scanPackages(scan, absolute, entry.name);
    else withhold(scan, { kind: "packages", module: projectSkillSlug(entry.name) }, { at: absolute, reason: problem });
  }
}

/** The packages that are direct children of `directory`; `module` is absent in the flat layout. */
async function scanPackages(scan: Scan, directory: string, module: string | undefined): Promise<void> {
  const moduleName = module === undefined ? undefined : projectSkillSlug(module);
  for (const entry of await listOrWithhold(scan, directory, { kind: "packages", module: moduleName })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const at = path.join(directory, entry.name);
    const self: Withheld = { kind: "packages", module: moduleName, name: projectSkillSlug(entry.name) };
    const problem = entry.isSymbolicLink() ? LINK_REASON : nameProblem(entry.name);
    if (problem !== undefined) {
      withhold(scan, self, { at, reason: problem });
      continue;
    }
    try {
      await scanPackage(scan, at, module);
    } catch (error) {
      if (!scan.survey || !(error instanceof OverlayError)) throw error;
      withhold(scan, self, { at, reason: error.message });
    }
  }
}

async function scanPackage(scan: Scan, directory: string, module: string | undefined): Promise<void> {
  const directoryName = path.basename(directory);
  const name = projectSkillSlug(directoryName);
  const moduleName = module === undefined ? undefined : projectSkillSlug(module);
  const self: Withheld = { kind: "packages", module: moduleName, name };
  const listing = await entriesOf(directory);
  if ("reason" in listing) return withhold(scan, self, { at: directory, reason: listing.reason });
  const skillEntry = listing.entries.find((entry) => entry.name === "SKILL.md");
  if (skillEntry === undefined) return skip(scan, directory, "no SKILL.md");
  if (!hasProjectSkillSlug(directoryName) || (module !== undefined && !hasProjectSkillSlug(module))) {
    throw new OverlayError(`${relativeTo(scan, directory)} has no letter or digit to name it by.`);
  }
  const skillMd = path.join(directory, "SKILL.md");
  const skill = await readText(skillEntry, skillMd);
  if (!("text" in skill)) return withhold(scan, self, { at: skillMd, reason: skill.reason });
  if (isDeprecated(skill.text)) {
    scan.contents.deprecated.push({ module: moduleName, name });
    return skip(scan, directory, "deprecated");
  }

  const files = new Map<string, string>();
  const unread: SkippedSource[] = [];
  await collectFiles(directory, "", { files, unread });
  for (const { path: file, reason } of unread) skip(scan, path.join(directory, file), reason);
  scan.contents.packages.push({
    module: moduleName ?? moduleOf(name, skill.text, relativeTo(scan, directory)),
    name,
    origin: scan.originFor(relativeTo(scan, skillMd)),
    path: relativeTo(scan, skillMd),
    files,
    unread,
  });
}

function moduleOf(name: string, content: string, shownPath: string): string {
  try {
    return inferModule(name, content);
  } catch (error) {
    throw new OverlayError(
      `cannot tell which module ${shownPath} belongs to${categoryAdvice(content)}.`,
      1,
      { cause: error },
    );
  }
}

async function collectFiles(directory: string, prefix: string, into: Pick<SourcePackage, "files" | "unread">): Promise<void> {
  const listing = await entriesOf(directory);
  if ("reason" in listing) {
    into.unread.push({ path: prefix, reason: listing.reason });
    return;
  }
  for (const entry of listing.entries) {
    const absolute = path.join(directory, entry.name);
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory() && pathProblem(entry) === undefined) {
      await collectFiles(absolute, relative, into);
      continue;
    }
    const file = await readText(entry, absolute);
    if ("text" in file) into.files.set(relative, file.text);
    else into.unread.push({ path: relative, reason: file.reason });
  }
}

const RULE_EXTENSIONS = new Set([".md", ".mdc"]);

type RulesDirectory = { directory: string; prefix: string; except?: string | undefined };

async function scanRules(scan: Scan, { directory, prefix, except }: RulesDirectory): Promise<void> {
  for (const entry of await listOrWithhold(scan, directory, { kind: "rules", under: prefix })) {
    if (entry.name === except) continue;
    const absolute = path.join(directory, entry.name);
    const ref = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory() && pathProblem(entry) === undefined) {
      await scanRules(scan, { directory: absolute, prefix: ref });
    } else if (entry.isFile() && !RULE_EXTENSIONS.has(path.extname(entry.name))) {
      skip(scan, absolute, "not a *.md or *.mdc rule");
    } else {
      const file = await readText(entry, absolute);
      if ("text" in file) {
        const at = relativeTo(scan, absolute);
        scan.contents.rules.push({ ref: canonicalRuleReference(ref), spelled: ref, path: at, content: file.text, origin: scan.originFor(at) });
      } else {
        withhold(scan, { kind: "rules", under: ref }, { at: absolute, reason: file.reason });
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
