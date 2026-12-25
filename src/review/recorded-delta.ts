// What a delta pass may leave to the passes before it. A delta round reads only prevHead..head, so its package holds only
// those files; readiness may hold it to them, and not to the whole change, only when the package's own record proves both
// halves: the range is the one `review start` recorded, and the pass at its base was completed and covered the rest.
// "Covered" is always by someone: a pass hands on, per file, the reviewers that read its present content. A file a pass
// changed and left unread, waived or not, is handed on as read by nobody, and a reviewer the whole change needs reads what
// it has not read yet (`roundCatchUp`). `review start`, the coverage gate and readiness all ask here.

import path from "node:path";
import { pullRequestPart, samePullRequest } from "../flow/lane";
import { readJsonFileOr } from "../lib/json";
import { decideRoundDepth, dispatchSkips, packageHasBlastRadius, packageScopeFiles, projectRootOfPackage, type RangeStats, rangeStats, requiredReviewers, reviewerGates, wholeChange } from "./coverage";
import { computeCoverage, readManifest } from "./coverage-complete";
import { defaultGitRunner, type GitRunner } from "./git-base";
import { isReviewPackageDir } from "./package-location";
import { asRecord, dispatchRunRecords } from "./record";
import { packageEnabledRoles } from "./role-switches";
import { catchUpFiles, packageFacts, readRoundRecord, readRoundStamp, type RoundRecord, roundRecordTampered, roundStampOf } from "./round-record";
import { isDeltaRound } from "./round-split";
import { requiredSlices, sliceGraph } from "./waves";

/**
 * What the passes up to a head read, by file. The reviewers that read the file's present content; an empty set for a
 * change nobody read; `nothing` for one with nothing to read in it (the pre-filter's reasons: a lockfile, a mode change).
 */
type Reads = ReadonlyMap<string, ReadonlySet<string> | "nothing">;

export type RecordedDelta = {
  base: string;
  head: string;
  /** The files the recorded range changes, as the pre-filter keeps them, and the changed lines it keeps of them. */
  files: string[];
  changedLines: number;
  /** Every file the recorded range changes, review packages aside: the pre-filtered ones too. */
  changed: ReadonlySet<string>;
  /** Where a file the range moved was before. */
  moved: ReadonlyMap<string, string>;
  /** Who read what in the earlier passes. */
  reads: Reads;
  /** Review id of the pass at the range's base. */
  previous: string;
};

export type DeltaCheck = { delta: RecordedDelta } | { refused: string };

const GIT_TIMEOUT_MS = 15_000;
/** Only `review complete` and the steps after it write these: an ingested or partly published pass is not a completed one. */
const COMPLETED = new Set(["decided", "learned", "closed"]);

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const short = (sha: string): string => sha.slice(0, 12);

/** Whether two package manifests name one review target; branch targets spelled differently are told apart by ancestry. */
function sameTarget(mine: Record<string, unknown>, theirs: Record<string, unknown>): boolean {
  const [a, b] = [asRecord(mine.target), asRecord(theirs.target)];
  const [kind, ref, otherRef] = [text(a?.kind), text(a?.ref), text(b?.ref)];
  if (kind === undefined || kind !== text(b?.kind) || ref === undefined || otherRef === undefined) return false;
  if (kind === "branch" || ref === otherRef) return true;
  const key = roundStampOf(mine)?.targetKey;
  if (key !== undefined && key === roundStampOf(theirs)?.targetKey) return true;
  const [left, right] = [pullRequestPart(kind, ref), pullRequestPart(kind, otherRef)];
  return left !== undefined && right !== undefined && samePullRequest(left, right);
}

/** Whether a reviewer read a file in a pass: every slice of it that the reviewer owns has its finished result. */
type ReadBy = (reviewer: string, file: string) => boolean;

async function sliceReads(packageDir: string, dispatch: Record<string, unknown> | undefined): Promise<{ readBy: ReadBy; /** Files in some slice, or left out of the cut under a named reason. */ sliced: ReadonlySet<string> }> {
  const manifest = await readManifest(packageDir);
  const runs = dispatchRunRecords(dispatch);
  const owned = new Map<string, ReadonlySet<string>>();
  /** The files of the reviewer's slices that no finished result accounts for. */
  const unread = (reviewer: string): ReadonlySet<string> => {
    const known = owned.get(reviewer);
    if (known !== undefined) return known;
    const files = new Set<string>();
    if (manifest !== undefined) {
      const claimed = runs.filter((run) => run.reviewer === reviewer && run.status !== "not-run").flatMap((run) => (Array.isArray(run.coveredSlices) ? run.coveredSlices.filter((id): id is string => typeof id === "string") : []));
      const accounted = sliceGraph(manifest, reviewer).accounted(claimed);
      const open = new Set(requiredSlices(manifest, reviewer).filter((id) => !accounted.has(id)));
      for (const slice of manifest.slices) if (open.has(slice.id)) for (const file of slice.files) files.add(file);
    }
    owned.set(reviewer, files);
    return files;
  };
  const ranNot = new Set(runs.filter((run) => run.status === "not-run").map((run) => run.reviewer));
  return {
    readBy: (reviewer, file) => !ranNot.has(reviewer) && !unread(reviewer).has(file),
    sliced: new Set([...(manifest?.slices.flatMap((slice) => slice.files) ?? []), ...(manifest?.omissions ?? []).map((omission) => omission.path)]),
  };
}

const recordedDispatch = async (packageDir: string): Promise<Record<string, unknown> | undefined> =>
  asRecord(asRecord(await readJsonFileOr<unknown>(path.join(packageDir, "research.json"), undefined))?.dispatch);

/** The reviewers a dispatch records as run, without those the operator had left out. */
function reviewersOf(dispatch: Record<string, unknown> | undefined): string[] {
  const skipped = new Set(dispatchSkips(dispatch).map((skip) => skip.reviewer));
  return Array.isArray(dispatch?.selected) ? dispatch.selected.filter((role): role is string => typeof role === "string" && !skipped.has(role)) : [];
}

/**
 * Who has read each file of the change at the head of a completed pass. The pass answers for what it changed: a file it
 * changed is read by those of its reviewers that had read the rest of the file before, or caught up on it now, and by
 * nobody when the pass left it out or closed with it uncovered. Of the files it did not change, the pass before it answers.
 */
async function readsAt(packageDir: string, root: string, seen: Set<string>): Promise<Reads | { error: string }> {
  const checked = await check(packageDir, seen);
  const delta = checked !== undefined && "delta" in checked ? checked.delta : undefined;
  const round = roundOf(packageDir);
  let range: Pick<RangeStats, "changed" | "moved"> | undefined = delta;
  if (range === undefined) {
    const head = text(asRecord(packageFacts(packageDir)?.manifest.target)?.head);
    const stats = typeof round?.mergeBase === "string" && head !== undefined ? await rangeStats(packageDir, root, round.mergeBase, head) : { error: "no recorded range" };
    if ("error" in stats) return stats;
    range = stats;
  }
  const before: Reads = delta?.reads ?? new Map();
  const dispatch = await recordedDispatch(packageDir);
  const reviewers = reviewersOf(dispatch);
  const { readBy } = await sliceReads(packageDir, dispatch);
  const uncovered = new Set((await computeCoverage(packageDir)).files.filter((entry) => entry.status === "uncovered").map((entry) => entry.file));
  const scope = new Set((await packageScopeFiles(packageDir) ?? []).filter((file) => !uncovered.has(file)));
  const filtered = await prefilteredFiles(packageDir);
  const caughtUp = (file: string): string[] => Object.entries(round?.catchUp ?? {}).filter(([role, files]) => files.includes(file) && reviewers.includes(role) && readBy(role, file)).map(([role]) => role);

  const reads = new Map(before);
  for (const file of new Set([...range.changed, ...scope, ...filtered])) {
    const earlier = before.get(range.moved.get(file) ?? file);
    if (filtered.has(file) && !scope.has(file)) reads.set(file, earlier ?? "nothing");
    else if (!scope.has(file)) reads.set(file, new Set());
    else reads.set(file, new Set(reviewers.filter((role) => readBy(role, file) && (earlier === undefined || earlier === "nothing" || earlier.has(role)))));
  }
  for (const file of catchUpFiles(round)) {
    const known = reads.get(file);
    if (known !== "nothing") reads.set(file, new Set([...(known ?? []), ...caughtUp(file)]));
  }
  return reads;
}

/** Files the package's own pre-filter left out whole, each under a recorded reason. */
export async function prefilteredFiles(packageDir: string): Promise<Set<string>> {
  const scope = asRecord(await readJsonFileOr<unknown>(path.join(packageDir, "scope.json"), undefined));
  const retained = new Set(Array.isArray(scope?.files) ? scope.files : []);
  const files = new Set<string>();
  for (const row of Array.isArray(scope?.drops) ? scope.drops : []) {
    const file = text(asRecord(row)?.path);
    if (file !== undefined && !retained.has(file)) files.add(file);
  }
  return files;
}

/**
 * Why a pass cannot vouch for code a later one leaves out, whatever that later pass is; undefined when it can. `review
 * start` asks it too: a delta over such a pass reads the whole change, so the round can still be completed.
 */
export function passProblem(packageDir: string, projectRoot: string): string | undefined {
  if (!isReviewPackageDir(packageDir, projectRoot)) return "its package is not in this checkout";
  const manifest = packageFacts(packageDir)?.manifest;
  if (manifest === undefined) return "its package has no readable manifest";
  if (!COMPLETED.has(String(manifest.status))) return `it was not completed (status ${String(manifest.status)})`;
  const waived = Array.isArray(manifest.readiness_waivers) ? manifest.readiness_waivers.map((waiver) => asRecord(waiver)?.item) : [];
  if (waived.includes("reviewers")) return "it was completed without its required reviewers (readiness item reviewers waived)";
  const tampered = roundRecordTampered(packageDir);
  if (tampered !== undefined) return tampered;
  if (typeof roundOf(packageDir)?.mergeBase !== "string") return "it recorded no merge-base, so the scope it reviewed is unknown";
  return undefined;
}

function roundOf(packageDir: string): ReturnType<typeof readRoundRecord> {
  try {
    return readRoundRecord(packageDir);
  } catch {
    return undefined;
  }
}

/** Why the pass at the range's base does not vouch for what this delta leaves out, or undefined. */
async function previousProblem(
  git: GitRunner,
  previousDir: string,
  mine: { root: string; manifest: Record<string, unknown>; base: string; mergeBase: string | null | undefined },
): Promise<string | undefined> {
  const problem = passProblem(previousDir, mine.root);
  if (problem !== undefined) return problem;
  const manifest = packageFacts(previousDir)?.manifest ?? {};
  if (!sameTarget(mine.manifest, manifest)) return "it reviewed another target";
  const reviewed = text(asRecord(manifest.target)?.head);
  if (reviewed === undefined || !same(reviewed, mine.base)) {
    return `it reviewed ${reviewed === undefined ? "no recorded head" : short(reviewed)}, not the base of this range ${short(mine.base)}`;
  }
  const was = roundOf(previousDir)?.mergeBase;
  if (typeof was !== "string" || typeof mine.mergeBase !== "string") return "the merge-base of this pass is not recorded";
  if (!same(was, mine.mergeBase) && !(await isAncestor(git, was, mine.mergeBase))) {
    return `the base moved: it read ${short(was)}..${short(mine.base)}, and this change starts at ${short(mine.mergeBase)}`;
  }
  return undefined;
}

async function isAncestor(git: GitRunner, ancestor: string, head: string): Promise<boolean> {
  return (await git(["merge-base", "--is-ancestor", "--end-of-options", ancestor, head])).exitCode === 0;
}

/**
 * The package's recorded delta with the files the passes before it covered; why it proves nothing; or undefined when the
 * package is not a delta round. Reads the disk and git every time: a recorded claim about an earlier pass is not proof.
 */
export async function recordedDelta(packageDir: string): Promise<DeltaCheck | undefined> {
  return check(path.resolve(packageDir), new Set());
}

async function check(packageDir: string, seen: Set<string>): Promise<DeltaCheck | undefined> {
  let round: ReturnType<typeof readRoundRecord>;
  try {
    round = readRoundRecord(packageDir);
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
  if (!isDeltaRound(round)) return undefined;
  const refused = (why: string): DeltaCheck => ({ refused: `this package is a delta of an earlier pass, but ${why}` });
  if (seen.has(packageDir)) return refused("its earlier passes name each other");
  seen.add(packageDir);
  if (readRoundStamp(packageDir) === undefined) return refused("its round record carries no stamp of `keryx review start`");
  const tampered = roundRecordTampered(packageDir);
  if (tampered !== undefined) return refused(tampered);
  const [base, head] = [round.range.base!, round.range.head!];
  const manifest = packageFacts(packageDir)?.manifest;
  const target = text(asRecord(manifest?.target)?.head);
  if (manifest === undefined || target === undefined || !same(target, head)) {
    return refused(`its range ends at ${short(head)} and the package reviews ${target === undefined ? "no recorded head" : short(target)}`);
  }
  if (round.weakPrevious !== undefined) return refused(`the ${round.weakPrevious}`);

  const root = projectRootOfPackage(packageDir);
  const git = defaultGitRunner(root, { timeoutMs: GIT_TIMEOUT_MS });
  if (!(await isAncestor(git, base, head))) {
    return refused(`${short(base)} is not an ancestor of ${short(head)} (a force-push or rebase, or a commit this clone does not hold)`);
  }
  const range = await rangeStats(packageDir, root, base, head);
  if ("error" in range) return refused(`git could not read ${short(base)}..${short(head)}: ${range.error}`);

  const recorded = round.previous?.packagePath;
  const previous = round.previous?.reviewId ?? "unknown";
  if (recorded === undefined) return refused(`the package of the earlier pass ${previous} is not recorded`);
  const previousDir = path.resolve(root, recorded);
  const problem = await previousProblem(git, previousDir, { root, manifest, base, mergeBase: round.mergeBase });
  if (problem !== undefined) return refused(`the earlier pass ${previous} does not vouch for the rest: ${problem}`);

  const reads = await readsAt(previousDir, root, seen);
  if ("error" in reads) return refused(`git could not read the change of the earlier pass ${previous}: ${reads.error}`);
  return { delta: { base, head, ...range, reads, previous } };
}

/**
 * The unchanged files each reviewer the whole change needs has not read in the passes before this one, by its path gate. A
 * file is unchanged code here also when the delta edits it: the delta shows a reviewer the edit, not the rest.
 */
async function owedReads(packageDir: string, root: string, previousDir: string, mergeBase: string, delta: RecordedDelta): Promise<Map<string, string[]>> {
  const owed = new Map<string, string[]>();
  const whole = await rangeStats(packageDir, root, mergeBase, delta.head);
  if ("error" in whole) return owed;
  const read = new Map<string, ReadonlySet<string>>();
  for (const file of whole.files) {
    const known = delta.reads.get(delta.moved.get(file) ?? file);
    // Nobody read it before and this delta does not change it: every reviewer owes it. New in this delta: its own scope has it.
    if (known === undefined ? !delta.changed.has(file) : known !== "nothing") read.set(file, known === undefined || known === "nothing" ? new Set() : known);
  }
  if (read.size === 0) return owed;
  const size = await wholeChange(packageDir);
  const { depth } = await decideRoundDepth(root, "auto", { files: size?.files, changedLines: size?.changedLines });
  const files = [...read.keys()].sort();
  const need = await requiredReviewers(root, "all", files, { depth, blastRadius: await packageHasBlastRadius(previousDir), enabledRoles: await packageEnabledRoles(previousDir) });
  const reads = await reviewerGates(root);
  for (const reviewer of need.required) {
    const unread = files.filter((file) => read.get(file)?.has(reviewer) === false && reads(reviewer, file));
    if (unread.length > 0) owed.set(reviewer, unread);
  }
  return owed;
}

/**
 * What a new delta round has reviewers catch up on, for `review start` to record: the unchanged files that the reviewers
 * the whole change needs now have not read. Undefined when there is none, and for a round that reads the whole change
 * anyway (a first one, or a delta over a weak pass).
 */
export async function roundCatchUp(packageDir: string, round: RoundRecord): Promise<Record<string, string[]> | undefined> {
  if (!isDeltaRound(round) || round.weakPrevious !== undefined || typeof round.mergeBase !== "string" || round.previous?.packagePath === undefined) return undefined;
  const root = projectRootOfPackage(packageDir);
  const [base, head] = [round.range.base!, round.range.head!];
  const previousDir = path.resolve(root, round.previous.packagePath);
  const range = await rangeStats(packageDir, root, base, head);
  if ("error" in range) return undefined;
  const reads = await readsAt(previousDir, root, new Set([path.resolve(packageDir)]));
  if ("error" in reads) return undefined;
  const owed = await owedReads(packageDir, root, previousDir, round.mergeBase, { base, head, ...range, reads, previous: round.previous.reviewId });
  return owed.size === 0 ? undefined : Object.fromEntries([...owed].sort(([a], [b]) => a.localeCompare(b)));
}

/** The scope of a package with the unchanged files its round has reviewers catch up on: every file its slices are cut from. */
export async function packageReadFiles(packageDir: string): Promise<string[]> {
  return [...new Set([...(await packageScopeFiles(packageDir) ?? []), ...catchUpFiles(roundOf(packageDir))])];
}

/**
 * The reviewers the whole change needs with the files of it they read neither in an earlier pass nor, as a catch-up the
 * round recorded, in this one. `dispatch` is this pass's. Empty for a package that is not a proven delta: that one is held
 * to the whole change by its own scope.
 */
export async function unreadByReviewer(packageDir: string, dispatch: unknown): Promise<Map<string, string[]>> {
  const checked = await recordedDelta(packageDir);
  const round = roundOf(packageDir);
  if (checked === undefined || !("delta" in checked) || typeof round?.mergeBase !== "string" || round.previous?.packagePath === undefined) return new Map();
  const root = projectRootOfPackage(packageDir);
  const owed = await owedReads(packageDir, root, path.resolve(root, round.previous.packagePath), round.mergeBase, checked.delta);
  const { readBy, sliced } = await sliceReads(packageDir, asRecord(dispatch));
  const unread = new Map<string, string[]>();
  for (const [reviewer, files] of owed) {
    const left = files.filter((file) => !(round.catchUp?.[reviewer]?.includes(file) === true && sliced.has(file) && readBy(reviewer, file)));
    if (left.length > 0) unread.set(reviewer, left);
  }
  return unread;
}

export type DeltaAccount = {
  /** Files accounted for neither by this pass nor by the ones before it. */
  leftOut: string[];
  /** Files the pre-filter left out of this delta, or of the whole change: nothing in them is read by anyone. */
  filtered: string[];
  /** Unchanged files this pass reads because no earlier one had every reviewer read them. */
  caughtUp: string[];
};

/**
 * How a delta accounts for the files of `wanted` outside its scope. A file the range changes is this pass's to read,
 * whatever an earlier one read of it: missing from the scope, it is accounted for only by the pre-filter, and only when
 * the pre-filter does drop it from the range.
 */
export async function deltaAccount(packageDir: string, delta: RecordedDelta, scope: ReadonlySet<string>, wanted: Iterable<string>): Promise<DeltaAccount> {
  const prefiltered = await prefilteredFiles(packageDir);
  const round = roundOf(packageDir);
  const caught = new Set(catchUpFiles(round));
  const kept = new Set(delta.files);
  const whole = typeof round?.mergeBase === "string" ? await rangeStats(packageDir, projectRootOfPackage(packageDir), round.mergeBase, delta.head) : { error: "no merge-base" };
  const wholeKeeps = "error" in whole ? undefined : new Set(whole.files);
  const out: DeltaAccount = { leftOut: [], filtered: [], caughtUp: [] };
  for (const file of new Set([...wanted, ...delta.files])) {
    if (scope.has(file)) continue;
    const reads = delta.reads.get(delta.moved.get(file) ?? file);
    // Nothing in the whole change of the file is kept for review: there is nothing any pass could have left unread.
    const wholeFiltered = !("error" in whole) && whole.changed.has(file) && wholeKeeps?.has(file) === false;
    if (delta.changed.has(file) && (kept.has(file) || !prefiltered.has(file))) out.leftOut.push(file);
    else if (caught.has(file)) out.caughtUp.push(file);
    else if (wholeFiltered || reads === "nothing") out.filtered.push(file);
    else if (reads?.size === 0 || (reads === undefined && !delta.changed.has(file))) out.leftOut.push(file);
    else if (delta.changed.has(file)) out.filtered.push(file);
  }
  return out;
}
