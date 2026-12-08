// The review floor of the external child channel (keryx-external-child-channel
// specification §2.6, D-13, D-25; AC32, AC43).
//
// The parent merges a child's branch into the session's branch with its own git
// commands; keryx merges nothing. Merged child work is still reviewed:
//
// - When a commit of a child's branch becomes reachable from the session's
//   checked-out branch, the session holds **unreviewed child work**. The record
//   is made by looking at git, not at the command that merged: a merge, a pull, a
//   rebase, a fast-forward or a reset done anywhere (the parent's shell, the
//   operator's terminal) all leave the child's commit reachable. A cherry-pick or
//   a squash leaves a new commit with the same change; that commit is matched by
//   its patch id (`git patch-id --stable`), one child commit or the child's whole
//   change at once (§2.7: "one squashed commit").
// - While an entry of the record is not reviewed, a publish command of the parent
//   (`isPublishCommand`) asks in every permission mode, `auto` included: the
//   channel's sibling of the `git-publish` pause lease (`AgentDeps.publishFloor`).
//   It turns a silent approval into a prompt and never denies by itself.
// - An entry is cleared by a stored pull-request review whose `baseSha..headSha`
//   range contains its commit, matched by ancestry (D-25), and by nothing else
//   (AC43). Stored reviews exist only for pull requests, so the first push of
//   merged child work always asks.
//
// The record lives with the session, in `<session dir>/children/review.json`
// beside `registry.json` (§3), and is read again when the session is loaded.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../lib/fs";
import { withoutGitDiscoveryOverrides } from "../lib/git-env";
import { assertGitRevision, revisionOperand } from "../lib/git-revision";
import { listReviewStates } from "../review/session/service";

/** A child whose branch can carry work into the session's branch. */
export interface ChildWorkSource {
  readonly name: string;
  readonly branch: string | null;
  readonly base: string | null;
}

/** One stored pull-request review: the exact range it reviewed. */
export interface ReviewedRange {
  readonly baseSha: string;
  readonly headSha: string;
  /** How the review is named to the parent: the pull request and the round. */
  readonly label: string;
}

/** The stored reviews of the project, read from the given checkouts. */
export type ReviewedRangeSource = (roots: readonly string[]) => Promise<readonly ReviewedRange[]>;

/** One commit of the session's branch that holds child work. */
export interface UnreviewedEntry {
  /** The commit on the session's branch: a child's own commit, or the cherry-picked or squashed copy of its change. */
  readonly commit: string;
  readonly child: string;
  readonly branch: string | null;
  /** `ancestry`: the child's commit itself is reachable; `patch`: a commit with the same change is. */
  readonly via: "ancestry" | "patch";
  readonly recordedAt: string;
  /** The review that cleared it (AC43). Absent while it holds the floor. */
  reviewedBy?: string;
  reviewedAt?: string;
}

/** What keryx knows of one child's commits, kept after its branch is gone. */
interface KnownChild {
  readonly child: string;
  readonly branch: string | null;
  readonly base: string | null;
  commits: string[];
}

interface ReviewFile {
  readonly version: number;
  readonly known: KnownChild[];
  readonly entries: UnreviewedEntry[];
}

const FILE_VERSION = 1;
const FILE_NAME = "review.json";
/** At most this many commits of the session's branch are hashed for the patch route of one child. */
const PATCH_SCAN_LIMIT = 500;
/** At most this many commits are named in a floor's message. */
const NAMED_COMMITS = 10;

interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** One git call, with optional stdin. Injected in tests that refuse a call; real git otherwise. */
export type ReviewGitRunner = (cwd: string, args: readonly string[], input?: string) => Promise<GitResult>;

export const runReviewGit: ReviewGitRunner = async (cwd, args, input) => {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: withoutGitDiscoveryOverrides({ ...process.env }),
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (input !== undefined && proc.stdin !== undefined && typeof proc.stdin !== "number") {
    proc.stdin.write(input);
    await proc.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};

/**
 * The stored pull-request reviews of the project: every round of every
 * `.metaproject/reviews/pr/<id>/review.json` that ended with a verdict. Each
 * round reviewed an exact `baseSha..headSha` of the pull request. The store is
 * read, never written (`src/review/review-state.ts` owns it).
 */
export const storedPullRequestReviews: ReviewedRangeSource = async (roots) => {
  const out: ReviewedRange[] = [];
  for (const root of roots) {
    let listing: Awaited<ReturnType<typeof listReviewStates>>;
    try {
      listing = await listReviewStates(root);
    } catch {
      continue;
    }
    for (const review of listing.reviews) {
      for (const round of review.rounds) {
        if (round.verdict === null) continue;
        out.push({ baseSha: round.baseSha, headSha: round.headSha, label: `${review.pr.url} round ${round.number} (${round.verdict})` });
      }
    }
  }
  return out;
};

export interface ChildReviewFloorOptions {
  /** The session's checkout: its checked-out branch is the one child work is merged into. */
  readonly cwd: string;
  /** The session's `children/` directory, or undefined while the session has none (the record is then kept in memory). */
  readonly dir: () => string | undefined;
  /** The session's children now. */
  readonly children: () => readonly ChildWorkSource[];
  readonly git?: ReviewGitRunner;
  readonly reviews?: ReviewedRangeSource;
  readonly now?: () => Date;
  readonly logError?: (message: string) => void;
}

/** The unreviewed-child-work record of one session, and the floor it sets on the session's publish. */
export class ChildReviewFloor {
  private known: KnownChild[] = [];
  private entries: UnreviewedEntry[] = [];
  private loaded: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly git: ReviewGitRunner;
  private readonly reviews: ReviewedRangeSource;
  private readonly now: () => Date;

  constructor(private readonly options: ChildReviewFloorOptions) {
    this.git = options.git ?? runReviewGit;
    this.reviews = options.reviews ?? storedPullRequestReviews;
    this.now = options.now ?? (() => new Date());
  }

  /** Every write and scan in call order, so two scans never record the same commit twice. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Reads `review.json` once: the record survives a reload of the session. */
  load(): Promise<void> {
    this.loaded ??= this.readFile();
    return this.loaded;
  }

  private async readFile(): Promise<void> {
    const dir = this.options.dir();
    if (dir === undefined) return;
    const file = path.join(dir, FILE_NAME);
    if (!existsSync(file)) return;
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<ReviewFile>;
      if (parsed.version !== FILE_VERSION) return;
      const known = Array.isArray(parsed.known) ? parsed.known.filter(isKnownChild) : [];
      const entries = Array.isArray(parsed.entries) ? parsed.entries.filter(isEntry) : [];
      // Anything recorded in this process before the read is kept.
      for (const k of known) this.mergeKnown(k.child, k.branch, k.base, k.commits);
      for (const e of entries) if (!this.entries.some((have) => have.commit === e.commit)) this.entries.push({ ...e });
    } catch (cause) {
      // A record that cannot be read must not lift the floor: the next scan records again from git.
      this.options.logError?.(`child review record unreadable: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private async persist(): Promise<void> {
    const dir = this.options.dir();
    if (dir === undefined) return;
    const body: ReviewFile = { version: FILE_VERSION, known: this.known, entries: this.entries };
    try {
      await writeFileAtomic(path.join(dir, FILE_NAME), `${JSON.stringify(body, null, 2)}\n`);
    } catch (cause) {
      this.options.logError?.(`child review record write failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private mergeKnown(child: string, branch: string | null, base: string | null, commits: readonly string[]): boolean {
    let k = this.known.find((have) => have.child === child && have.branch === branch);
    let changed = false;
    if (k === undefined) {
      k = { child, branch, base, commits: [] };
      this.known.push(k);
      changed = true;
    }
    for (const sha of commits) {
      if (!k.commits.includes(sha)) {
        k.commits.push(sha);
        changed = true;
      }
    }
    return changed;
  }

  /** A turn commit keryx made on a child's branch (§2.7): remembered, so it is found after the branch is deleted. */
  noteChildCommit(child: ChildWorkSource, sha: string): Promise<void> {
    return this.serial(async () => {
      await this.load();
      if (this.mergeKnown(child.name, child.branch, child.base, [sha])) await this.persist();
    });
  }

  /** The record as it stands: every entry, reviewed or not. */
  async record(): Promise<readonly UnreviewedEntry[]> {
    await this.load();
    return this.entries.map((e) => ({ ...e }));
  }

  /**
   * Looks at git and at the stored reviews: records every child commit (or its
   * copy) now reachable from the session's branch, and clears every entry a
   * stored pull-request review contains. Returns the entries still unreviewed.
   */
  scan(): Promise<readonly UnreviewedEntry[]> {
    return this.serial(async () => {
      await this.load();
      const changed = await this.detect();
      const cleared = await this.clear();
      if (changed || cleared) await this.persist();
      return this.entries.filter((e) => e.reviewedBy === undefined).map((e) => ({ ...e }));
    });
  }

  /**
   * The floor on a publish of the session (§2.6): undefined when nothing
   * unreviewed stands, otherwise what the operator is asked about and the parent
   * is told: what is unreviewed and how to clear it. A scan that fails while
   * keryx knows of child commits keeps the floor: it never lifts by an error.
   */
  async publishFloor(): Promise<string | undefined> {
    let open: readonly UnreviewedEntry[];
    try {
      open = await this.scan();
    } catch (cause) {
      const anyKnown = this.known.some((k) => k.commits.length > 0) || this.entries.some((e) => e.reviewedBy === undefined);
      if (!anyKnown) return undefined;
      return (
        `keryx could not check whether child work merged into this branch was reviewed ` +
        `(${cause instanceof Error ? cause.message : String(cause)}); this publish asks the operator.`
      );
    }
    if (open.length === 0) return undefined;
    return await this.describe(open);
  }

  private async describe(open: readonly UnreviewedEntry[]): Promise<string> {
    const branch = await this.sessionBranch();
    const children = [...new Set(open.map((e) => (e.branch === null ? e.child : `${e.child} (${e.branch})`)))];
    const named = open.slice(0, NAMED_COMMITS).map((e) => e.commit.slice(0, 12));
    const more = open.length > NAMED_COMMITS ? ` and ${open.length - NAMED_COMMITS} more` : "";
    return (
      `unreviewed child work in ${branch ?? "the session's branch"}: ${open.length} commit(s) from ${children.join(", ")} — ` +
      `${named.join(", ")}${more}. A publish asks the operator in every mode until a stored pull-request review covers ` +
      `these commits: push the branch, open a pull request and review it; the review's base..head range must contain ` +
      `every listed commit. The first push of merged child work always asks.`
    );
  }

  // ---- detection (AC32) -----------------------------------------------------

  private async detect(): Promise<boolean> {
    const cwd = this.options.cwd;
    const head = await this.revision(cwd, "HEAD");
    if (head === undefined) return false;
    let changed = false;

    // What every child's branch holds now, added to what keryx already remembers of it.
    for (const child of this.options.children()) {
      if (child.branch === null || child.base === null) continue;
      const tip = await this.revision(cwd, `refs/heads/${child.branch}`);
      if (tip === undefined) {
        if (this.mergeKnown(child.name, child.branch, child.base, [])) changed = true;
        continue;
      }
      const commits = await this.revList(cwd, `${child.base}..${tip}`);
      if (this.mergeKnown(child.name, child.branch, child.base, commits)) changed = true;
    }

    const recorded = new Set(this.entries.map((e) => e.commit));
    const childCommits = new Set(this.known.flatMap((k) => k.commits));
    const stamp = this.now().toISOString();

    for (const k of this.known) {
      const pending: string[] = [];
      for (const sha of k.commits) {
        if (recorded.has(sha)) continue;
        if (await this.isAncestor(cwd, sha, head)) {
          this.entries.push({ commit: sha, child: k.child, branch: k.branch, via: "ancestry", recordedAt: stamp });
          recorded.add(sha);
          changed = true;
        } else {
          pending.push(sha);
        }
      }
      // The patch route: a cherry-picked or squashed copy of a child's change on the session's branch.
      if (pending.length === 0 || k.base === null) continue;
      const tip = (await this.revision(cwd, k.branch === null ? "" : `refs/heads/${k.branch}`)) ?? k.commits[k.commits.length - 1]!;
      const childIds = new Set<string>();
      for (const [id] of await this.patchIdsOfLog(cwd, `${k.base}..${tip}`)) childIds.add(id);
      const whole = await this.patchIdOfDiff(cwd, k.base, tip);
      if (whole !== undefined) childIds.add(whole);
      if (childIds.size === 0) continue;
      for (const [id, commit] of await this.patchIdsOfLog(cwd, `${k.base}..${head}`)) {
        if (!childIds.has(id) || recorded.has(commit) || childCommits.has(commit)) continue;
        this.entries.push({ commit, child: k.child, branch: k.branch, via: "patch", recordedAt: stamp });
        recorded.add(commit);
        changed = true;
      }
    }
    return changed;
  }

  // ---- clearing (AC43) ------------------------------------------------------

  private async clear(): Promise<boolean> {
    const open = this.entries.filter((e) => e.reviewedBy === undefined);
    if (open.length === 0) return false;
    const reviews = (await this.reviews(await this.checkoutRoots())).filter(
      (r) => SHA.test(r.baseSha) && SHA.test(r.headSha),
    );
    if (reviews.length === 0) return false;
    const cwd = this.options.cwd;
    const stamp = this.now().toISOString();
    let changed = false;
    for (const entry of open) {
      for (const review of reviews) {
        // A range contains a commit when its head has it and its base does not: ancestry, not an equal range (D-25).
        if (!(await this.isAncestor(cwd, entry.commit, review.headSha))) continue;
        if (await this.isAncestor(cwd, entry.commit, review.baseSha)) continue;
        entry.reviewedBy = review.label;
        entry.reviewedAt = stamp;
        changed = true;
        break;
      }
    }
    return changed;
  }

  // ---- git ------------------------------------------------------------------

  /** The session's checkout and the main checkout of the repository: where `.metaproject/reviews/pr/` can be. */
  private async checkoutRoots(): Promise<string[]> {
    const cwd = this.options.cwd;
    const roots = new Set<string>();
    const top = await this.git(cwd, ["rev-parse", "--show-toplevel"]);
    if (top.code === 0 && top.stdout.trim().length > 0) roots.add(top.stdout.trim());
    const common = await this.git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const dir = common.code === 0 ? common.stdout.trim() : "";
    if (dir.length > 0 && path.basename(dir) === ".git") roots.add(path.dirname(dir));
    if (roots.size === 0) roots.add(cwd);
    return [...roots];
  }

  private async sessionBranch(): Promise<string | undefined> {
    const name = await this.git(this.options.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const text = name.code === 0 ? name.stdout.trim() : "";
    return text.length > 0 && text !== "HEAD" ? text : undefined;
  }

  /** The commit a revision names, or undefined when it names none. */
  private async revision(cwd: string, rev: string): Promise<string | undefined> {
    if (rev.length === 0) return undefined;
    const r = await this.git(cwd, ["rev-list", "-n", "1", ...revisionOperand(rev)]);
    const sha = r.code === 0 ? r.stdout.trim() : "";
    return SHA.test(sha) ? sha : undefined;
  }

  private async revList(cwd: string, range: string): Promise<string[]> {
    const r = await this.git(cwd, ["rev-list", "--reverse", ...revisionOperand(range)]);
    return r.code === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter((l) => SHA.test(l)) : [];
  }

  private async isAncestor(cwd: string, commit: string, of: string): Promise<boolean> {
    const r = await this.git(cwd, ["merge-base", "--is-ancestor", "--end-of-options", assertGitRevision(commit), assertGitRevision(of)]);
    return r.code === 0;
  }

  /** `[patch id, commit]` of every non-merge commit of a range. */
  private async patchIdsOfLog(cwd: string, range: string): Promise<[string, string][]> {
    const log = await this.git(cwd, [
      "log",
      "--no-merges",
      "-p",
      "--no-color",
      "--no-ext-diff",
      `--max-count=${PATCH_SCAN_LIMIT}`,
      ...revisionOperand(range),
    ]);
    if (log.code !== 0 || log.stdout.trim().length === 0) return [];
    return parsePatchIds((await this.git(cwd, ["patch-id", "--stable"], log.stdout)).stdout);
  }

  /** The patch id of a child's whole change, the form a squashed merge has. */
  private async patchIdOfDiff(cwd: string, base: string, tip: string): Promise<string | undefined> {
    const diff = await this.git(cwd, ["diff", "--no-color", "--no-ext-diff", "--end-of-options", assertGitRevision(base), assertGitRevision(tip)]);
    if (diff.code !== 0 || diff.stdout.trim().length === 0) return undefined;
    return parsePatchIds((await this.git(cwd, ["patch-id", "--stable"], diff.stdout)).stdout)[0]?.[0];
  }
}

const SHA = /^[0-9a-f]{40}$/;

function parsePatchIds(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of text.split("\n")) {
    const [id, commit] = line.trim().split(/\s+/);
    if (id !== undefined && commit !== undefined && SHA.test(id) && SHA.test(commit)) out.push([id, commit]);
  }
  return out;
}

function isKnownChild(value: unknown): value is KnownChild {
  const v = value as Partial<KnownChild> | null;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.child === "string" &&
    (v.branch === null || typeof v.branch === "string") &&
    (v.base === null || typeof v.base === "string") &&
    Array.isArray(v.commits) &&
    v.commits.every((c) => typeof c === "string" && SHA.test(c))
  );
}

function isEntry(value: unknown): value is UnreviewedEntry {
  const v = value as Partial<UnreviewedEntry> | null;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.commit === "string" &&
    SHA.test(v.commit) &&
    typeof v.child === "string" &&
    (v.via === "ancestry" || v.via === "patch") &&
    typeof v.recordedAt === "string" &&
    (v.reviewedBy === undefined || typeof v.reviewedBy === "string")
  );
}
