// The checkouts a review round leaves inside its package.
//
// A round reads and tests the reviewed head in a scratch checkout, and orchestrators put it inside the review package
// (`<package>/head-worktree`). With its installed dependencies one such checkout is gigabytes, and nothing removed it:
// three closed rounds of one project held ten gigabytes between them. A closed round has no further use for the
// checkout (its report, findings and evidence are files of the package), so closing the round removes it, through the
// shared worktree mechanism, which also frees what keryx recorded for the checkout.

import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../lib/fs";
import { runGit } from "../worktree/git";
import { removeWorktree } from "../worktree/remove";

export interface RemovedCheckouts {
  /** Checkouts removed, as paths relative to the package. */
  removed: string[];
  /** Checkouts that could not be removed, each with the reason. */
  failed: Array<{ path: string; reason: string }>;
}

async function canonical(target: string): Promise<string> {
  return realpath(target).catch(() => path.resolve(target));
}

/**
 * Remove every linked worktree of the project that lies inside `packageDir`. Uncommitted and untracked files in such a
 * checkout are discarded with it: it is a scratch copy of a commit, and what a round keeps it writes to the package.
 * Never throws and never touches the main checkout or a worktree outside the package.
 */
export async function removePackageCheckouts(projectRoot: string, packageDir: string): Promise<RemovedCheckouts> {
  const result: RemovedCheckouts = { removed: [], failed: [] };
  const listed = await runGit(projectRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
  if (listed === undefined || listed.code !== 0) return result;
  const root = await canonical(packageDir);
  const paths = listed.stdout.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice("worktree ".length));
  // The first entry is the main checkout.
  for (const candidate of paths.slice(1)) {
    const relative = path.relative(root, await canonical(candidate));
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    try {
      await removeWorktree({ cwd: projectRoot, name: candidate, force: true });
      result.removed.push(relative);
    } catch (error) {
      result.failed.push({ path: relative, reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) });
    }
  }
  return result;
}

/**
 * A scratch checkout a review round left behind, found by {@link findLeftoverCheckouts}. `interrupted` marks one whose
 * removal was started and cut off (the process died): what is left of it is removed whatever the round's state.
 * `remnant` marks a directory nothing vouches for: git does not list it and no removal wrote it down, but it holds
 * part of the project's tree. That is what a removal cut off under an earlier version leaves. It is a guess from the
 * directory's contents, so it is removed only when the caller asks for remnants by name.
 */
export type LeftoverCheckout =
  /** A linked worktree of the project inside one of its review packages; `closed` says whether that round is closed. */
  | { kind: "package"; path: string; package: string; closed: boolean; interrupted?: true; remnant?: true }
  /** A copy of such a checkout inside a Desktop attempt: a plain directory, never a registered worktree. */
  | { kind: "attempt"; path: string; attempt: string; interrupted?: true; remnant?: true };

/** A remnant must hold at least this many files that sit where the project's committed tree has them. */
const REMNANT_MIN_FILES = 5;
/** How many files of a candidate are looked at; a checkout holds thousands, a sample tells as much. */
const REMNANT_SAMPLE = 400;

/** The names at the top of the project's committed tree; empty when they cannot be read. */
async function trackedTopLevel(projectRoot: string): Promise<Set<string>> {
  const listed = await runGit(projectRoot, ["ls-tree", "--name-only", "-z", "HEAD"]).catch(() => undefined);
  return new Set(listed === undefined || listed.code !== 0 ? [] : listed.stdout.split("\0").filter(name => name !== ""));
}

/** Up to `limit` regular files under `dir`, as paths relative to `base`. Symbolic links are not followed. */
async function sampleFiles(base: string, dir: string, limit: number, into: string[] = []): Promise<string[]> {
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    if (into.length >= limit) break;
    const target = path.join(dir, name);
    const stats = await lstat(target).catch(() => undefined);
    if (stats?.isDirectory() === true) await sampleFiles(base, target, limit, into);
    else if (stats?.isFile() === true) into.push(path.relative(base, target).split(path.sep).join("/"));
  }
  return into;
}

/** `dir` and the directories under it, up to `limit`, as paths relative to `base`. Symbolic links are not followed. */
async function sampleDirectories(base: string, dir: string, limit: number, into: string[]): Promise<string[]> {
  if (into.length >= limit) return into;
  into.push(path.relative(base, dir).split(path.sep).join("/"));
  for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
    const target = path.join(dir, name);
    if (await isDirectory(target)) await sampleDirectories(base, target, limit, into);
  }
  return into;
}

/**
 * Whether a directory reads as what is left of a checkout of this project. All three must hold:
 * - it has entries named like the top of the project's committed tree;
 * - every other entry is something the project's ignore rules cover (installed dependencies, build output), so a
 *   directory with files of its own is never one;
 * - of the files sampled under the entries it shares with the project, at least {@link REMNANT_MIN_FILES}, and at
 *   least half, sit exactly where the committed tree has a file. A removal cut off late leaves less than that, so
 *   two thinner shapes count too: a few files that ALL sit where the committed tree has them, or no file at all and
 *   only directories that the committed tree has.
 * A review package's own directories hold files named after findings and tools, which the second rule excludes; one
 * that mirrors project paths (a copy of the reviewed files) can still pass, which is why a remnant is only listed and
 * never removed unless asked for.
 */
async function looksLikeCheckout(projectRoot: string, dir: string, tracked: ReadonlySet<string>): Promise<boolean> {
  const entries = (await readdir(dir).catch(() => [] as string[])).filter(name => name !== ".git");
  const known = entries.filter(name => tracked.has(name));
  if (known.length === 0) return false;
  const others = entries.filter(name => !tracked.has(name));
  if (others.length > 0) {
    // `--no-index`: the names are judged by the ignore rules alone, as if they sat at the top of the project. A
    // directory is asked about with a trailing slash, or a rule such as `node_modules/` would not match its name.
    const asked = await Promise.all(others.map(async name => ((await isDirectory(path.join(dir, name))) ? `${name}/` : name)));
    // One name per line; git quotes an unusual name, which then matches nothing and the directory is left alone.
    const ignored = await runGit(projectRoot, ["check-ignore", "--no-index", "--", ...asked]).catch(() => undefined);
    const covered = new Set(ignored === undefined ? [] : ignored.stdout.split("\n"));
    if (asked.some(name => !covered.has(name))) return false;
  }
  const files: string[] = [];
  for (const name of known) {
    if (files.length >= REMNANT_SAMPLE) break;
    const target = path.join(dir, name);
    const stats = await lstat(target).catch(() => undefined);
    if (stats?.isDirectory() === true) await sampleFiles(dir, target, REMNANT_SAMPLE, files);
    else if (stats?.isFile() === true) files.push(name);
  }
  const listed = await runGit(projectRoot, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...known]).catch(() => undefined);
  if (listed === undefined || listed.code !== 0) return false;
  const committed = new Set(listed.stdout.split("\0").filter(file => file !== ""));
  const placed = files.filter(file => committed.has(file)).length;
  if (placed >= REMNANT_MIN_FILES && placed * 2 >= files.length) return true;
  // Little is left. Every file must then be in its committed place (one file of the directory's own is enough to
  // say it is something else), and one of them inside a directory: a lone README.md or package.json is what many
  // directories hold.
  if (files.length > 0) return placed === files.length && files.some(file => file.includes("/"));
  // Nothing but directories: each must be a directory of the committed tree, and there must be one.
  const trees = new Set<string>();
  for (const file of committed) for (let cut = file.lastIndexOf("/"); cut > 0; cut = file.lastIndexOf("/", cut - 1)) trees.add(file.slice(0, cut));
  const dirs: string[] = [];
  for (const name of known) if (await isDirectory(path.join(dir, name))) await sampleDirectories(dir, path.join(dir, name), REMNANT_SAMPLE, dirs);
  return dirs.length > 0 && dirs.length < REMNANT_SAMPLE && dirs.every(entry => trees.has(entry)) && known.every(name => trees.has(name));
}

// Removals that were started and not finished.
//
// Deleting a checkout is not one step: its `.git` entry can go before its files, and git can forget a worktree whose
// directory still holds them. What is left then looks like neither a worktree nor an attempt copy, and nothing would
// find it again. So a removal writes the path down first and takes it off when the directory is gone. The list for a
// project lives in the clone's git directory, which a cloned repository cannot ship; the one for attempt copies lives
// beside the attempt store. Both hold absolute paths, and a path is only acted on where a checkout may be.

async function projectPendingFile(projectRoot: string): Promise<string | undefined> {
  const common = await runGit(projectRoot, ["rev-parse", "--git-common-dir"]).catch(() => undefined);
  if (common === undefined || common.code !== 0 || common.stdout.trim() === "") return undefined;
  return path.join(path.resolve(projectRoot, common.stdout.trim()), "keryx-review-checkouts-removing.json");
}

const attemptsPendingFile = (attemptsRoot: string): string => path.join(path.dirname(path.resolve(attemptsRoot)), "review-attempt-checkouts-removing.json");

async function readPending(file: string | undefined): Promise<string[]> {
  if (file === undefined) return [];
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
    return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Rewrite the list through `change`. A list that cannot be written is not an error: the removal itself still runs. */
async function changePending(file: string | undefined, change: (paths: string[]) => string[]): Promise<void> {
  if (file === undefined) return;
  try {
    const next = [...new Set(change(await readPending(file)))];
    if (next.length === 0) await rm(file, { force: true });
    else await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    // best effort
  }
}

const isDirectory = (target: string): Promise<boolean> => lstat(target).then(stats => stats.isDirectory(), () => false);

/** `<package>/<inside…>` when `real` lies inside a review package, deeper than the package directory itself. */
function insidePackage(reviews: string, real: string): { name: string } | undefined {
  const relative = path.relative(reviews, real);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  const [name, ...inside] = relative.split(path.sep);
  return name === undefined || inside.length === 0 ? undefined : { name };
}

/** The attempt id when `real` is `<attempts>/<id>/package/<name>`. */
function insideAttempt(attempts: string, real: string): { attempt: string } | undefined {
  const relative = path.relative(attempts, real);
  const [attempt, holder, ...rest] = relative.split(path.sep);
  if (relative.startsWith("..") || path.isAbsolute(relative) || attempt === undefined || holder !== "package" || rest.length !== 1) return undefined;
  return { attempt };
}

async function packageClosed(packageDir: string): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(path.join(packageDir, "manifest.json"), "utf8")) as { status?: unknown }).status === "closed";
  } catch {
    // No manifest, or one that does not parse: the round is not known to be closed.
    return false;
  }
}

/**
 * The checkouts earlier rounds left on this machine. Closing a round removes its own (above) and an attempt no longer
 * copies one; this finds what was left before either held, and what a round that was never closed still keeps:
 * - linked worktrees of the project inside `<project>/.metaproject/reviews/<package>/`;
 * - directories holding a `.git` entry at the top of `<attempts>/<id>/package/`, when `attemptsRoot` is given;
 * - what a removal that was cut off left in either place, whether or not it still looks like a checkout;
 * - directories at the top of a package, or of an attempt's package, that nothing vouches for but that hold part of
 *   the project's tree (`remnant`).
 * Reads only; never throws.
 */
export async function findLeftoverCheckouts(projectRoot: string, attemptsRoot?: string): Promise<LeftoverCheckout[]> {
  const found: LeftoverCheckout[] = [];
  const reviews = await canonical(path.join(projectRoot, ".metaproject", "reviews"));
  const pending = new Set(await Promise.all((await readPending(await projectPendingFile(projectRoot))).map(canonical)));
  const cut = (real: string): { interrupted?: true } => (pending.has(real) ? { interrupted: true } : {});
  const listed = await runGit(projectRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
  if (listed !== undefined && listed.code === 0) {
    const paths = listed.stdout.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice("worktree ".length));
    for (const candidate of paths.slice(1)) {
      const real = await canonical(candidate);
      // The package directory itself is never a checkout to remove; only what lies inside it.
      const holder = insidePackage(reviews, real);
      if (holder === undefined) continue;
      found.push({ kind: "package", path: real, package: holder.name, closed: await packageClosed(path.join(reviews, holder.name)), ...cut(real) });
    }
  }
  // What git no longer lists but a cut-off removal left on disk.
  for (const real of pending) {
    const holder = insidePackage(reviews, real);
    if (holder === undefined || found.some(checkout => checkout.path === real) || !(await isDirectory(real))) continue;
    found.push({ kind: "package", path: real, package: holder.name, closed: await packageClosed(path.join(reviews, holder.name)), interrupted: true });
  }
  const tracked = await trackedTopLevel(projectRoot);
  if (tracked.size > 0) {
    for (const name of (await readdir(reviews).catch(() => [] as string[])).sort()) {
      for (const entry of (await readdir(path.join(reviews, name)).catch(() => [] as string[])).sort()) {
        const candidate = path.join(reviews, name, entry);
        if (found.some(checkout => checkout.path === candidate) || !(await isDirectory(candidate))) continue;
        if (await looksLikeCheckout(projectRoot, candidate, tracked)) found.push({ kind: "package", path: candidate, package: name, closed: await packageClosed(path.join(reviews, name)), remnant: true });
      }
    }
  }
  if (attemptsRoot !== undefined) {
    const store = await canonical(attemptsRoot);
    const pendingCopies = new Set(await Promise.all((await readPending(attemptsPendingFile(attemptsRoot))).map(canonical)));
    for (const real of pendingCopies) {
      const holder = insideAttempt(store, real);
      if (holder !== undefined && (await isDirectory(real))) found.push({ kind: "attempt", path: real, attempt: holder.attempt, interrupted: true });
    }
    const attempts = await readdir(attemptsRoot).catch(() => [] as string[]);
    for (const attempt of attempts.sort()) {
      const pkg = path.join(attemptsRoot, attempt, "package");
      for (const entry of (await readdir(pkg).catch(() => [] as string[])).sort()) {
        const candidate = path.join(pkg, entry);
        const stats = await lstat(candidate).catch(() => undefined);
        if (stats === undefined || !stats.isDirectory()) continue;
        if (found.some(checkout => checkout.path === candidate || checkout.path === path.join(store, attempt, "package", entry))) continue;
        if (await lstat(path.join(candidate, ".git")).then(() => true, () => false)) found.push({ kind: "attempt", path: candidate, attempt });
        else if (tracked.size > 0 && (await looksLikeCheckout(projectRoot, candidate, tracked))) found.push({ kind: "attempt", path: candidate, attempt, remnant: true });
      }
    }
  }
  return found;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * How long ago anything last changed at the top of a review package: the newest modification time of the package
 * directory and of its direct entries. A round that is working adds or rewrites files there (the manifest, findings,
 * raw output). Undefined when the package cannot be read, which never counts as idle.
 */
async function packageIdleMs(packageDir: string, now: number): Promise<number | undefined> {
  const names = await readdir(packageDir).catch(() => undefined);
  if (names === undefined) return undefined;
  let newest = 0;
  for (const target of [packageDir, ...names.map(name => path.join(packageDir, name))]) {
    const stats = await lstat(target).catch(() => undefined);
    if (stats !== undefined) newest = Math.max(newest, stats.mtimeMs);
  }
  return newest === 0 ? undefined : now - newest;
}

/**
 * Remove the checkouts {@link findLeftoverCheckouts} found. A package checkout goes through the shared worktree
 * mechanism, so git forgets it too; an attempt copy is a plain directory and is deleted, only when it really lies
 * inside `attemptsRoot`. A checkout of a round that is not closed is left unless `includeOpen`: that round may still
 * be reading it. `openIdleDays` removes such a checkout too once nothing in its package changed for that many days:
 * a round nobody closed and nobody touches is abandoned, and it is the one kind closing a round never cleans.
 * Once `signal` is aborted no further checkout is started; those not reached are in none of the three lists.
 * A `remnant` is only removed with `includeRemnants`: it was recognised by its contents alone.
 * Each removal is written down before it starts and taken off when the directory is gone, so one that is cut off is
 * found and finished by the next call. Never throws.
 */
export async function removeLeftoverCheckouts(
  projectRoot: string, checkouts: readonly LeftoverCheckout[],
  options: { attemptsRoot?: string | undefined; includeOpen?: boolean; includeRemnants?: boolean; openIdleDays?: number | undefined; now?: () => Date; signal?: AbortSignal | undefined } = {},
): Promise<{ removed: LeftoverCheckout[]; kept: LeftoverCheckout[]; failed: Array<{ checkout: LeftoverCheckout; reason: string }> }> {
  const result = { removed: [] as LeftoverCheckout[], kept: [] as LeftoverCheckout[], failed: [] as Array<{ checkout: LeftoverCheckout; reason: string }> };
  const attempts = options.attemptsRoot === undefined ? undefined : await canonical(options.attemptsRoot);
  const reviews = await canonical(path.join(projectRoot, ".metaproject", "reviews"));
  const abandoned = async (name: string): Promise<boolean> => {
    if (options.openIdleDays === undefined) return false;
    const idle = await packageIdleMs(path.join(reviews, name), (options.now?.() ?? new Date()).getTime());
    return idle !== undefined && idle >= options.openIdleDays * DAY_MS;
  };
  const projectPending = await projectPendingFile(projectRoot);
  const copiesPending = options.attemptsRoot === undefined ? undefined : attemptsPendingFile(options.attemptsRoot);
  // Entries whose directory is gone were finished by a removal that died before it could take them off; entries
  // that name anything but a place a checkout may be were never written by a removal. Both are dropped.
  const mayHold: Array<[string | undefined, (real: string) => boolean]> = [
    [projectPending, real => insidePackage(reviews, real) !== undefined],
    [copiesPending, real => attempts !== undefined && insideAttempt(attempts, real) !== undefined],
  ];
  for (const [file, allowed] of mayHold) {
    const recorded = await readPending(file);
    const live: string[] = [];
    for (const entry of recorded) if (allowed(await canonical(entry)) && (await isDirectory(entry))) live.push(entry);
    if (live.length !== recorded.length) await changePending(file, () => live);
  }
  for (const checkout of checkouts) {
    if (options.signal?.aborted === true) break;
    if (checkout.remnant === true && options.includeRemnants !== true) { result.kept.push(checkout); continue; }
    try {
      if (checkout.kind === "package") {
        if (checkout.remnant !== true && checkout.interrupted !== true && !checkout.closed && options.includeOpen !== true && !(await abandoned(checkout.package))) { result.kept.push(checkout); continue; }
        const real = await canonical(checkout.path);
        if (insidePackage(reviews, real) === undefined) throw new Error("not a directory inside a review package");
        await changePending(projectPending, paths => [...paths, real]);
        try {
          // A remnant is a plain directory git does not list: there is no worktree to remove.
          if (checkout.remnant !== true) await removeWorktree({ cwd: projectRoot, name: checkout.path, force: true });
        } catch (error) {
          // Git may have forgotten the worktree already (a prune after a removal that was cut off): then what is
          // left is a plain directory inside a review package. Anything git still lists stays a failure.
          const listed = await runGit(projectRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
          const paths = listed === undefined || listed.code !== 0 ? undefined : listed.stdout.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice("worktree ".length));
          if (paths === undefined || (await Promise.all(paths.map(canonical))).includes(real)) throw error;
        }
        await rm(real, { recursive: true, force: true });
        await changePending(projectPending, paths => paths.filter(entry => entry !== real));
      } else {
        const real = await canonical(checkout.path);
        if (attempts === undefined || insideAttempt(attempts, real) === undefined) throw new Error("not a directory of an attempt's package");
        await changePending(copiesPending, paths => [...paths, real]);
        await rm(checkout.path, { recursive: true, force: true });
        await changePending(copiesPending, paths => paths.filter(entry => entry !== real));
      }
      result.removed.push(checkout);
    } catch (error) {
      result.failed.push({ checkout, reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) });
    }
  }
  return result;
}
