// What a delta pass may leave to the pass before it. A delta round reads only prevHead..head, so its package holds only
// those files; readiness and the round's depth may hold it to them, and not to the whole change, only when the package's
// own record proves both halves: the range is the one `review start` recorded, and the pass at its base was completed and
// covered the rest. `review plan`, the coverage gate and readiness all ask here, so they judge a pass by one scope.

import path from "node:path";
import { pullRequestPart, samePullRequest } from "../flow/lane";
import { readJsonFileOr } from "../lib/json";
import { packageScopeFiles, projectRootOfPackage, rangeStats } from "./coverage";
import { computeCoverage } from "./coverage-complete";
import { defaultGitRunner, type GitRunner } from "./git-base";
import { isReviewPackageDir } from "./package-location";
import { asRecord } from "./record";
import { packageFacts, readRoundRecord, readRoundStamp, roundRecordTampered, roundStampOf } from "./round-record";
import { isDeltaRound } from "./round-split";

export type RecordedDelta = {
  base: string;
  head: string;
  /** The files the recorded range changes, as the pre-filter keeps them, and the changed lines it keeps of them. */
  files: string[];
  changedLines: number;
  /** Every file the recorded range changes, review packages aside: the pre-filtered ones too. */
  changed: ReadonlySet<string>;
  /** Files the earlier passes covered or left out under a named reason. */
  covered: ReadonlySet<string>;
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

/** The files a completed pass read, or left out under a named reason: nothing it closed with uncovered, waived or not. */
async function coveredFiles(packageDir: string): Promise<Set<string>> {
  const coverage = await computeCoverage(packageDir);
  const uncovered = new Set(coverage.files.filter((entry) => entry.status === "uncovered").map((entry) => entry.file));
  const files = new Set((await packageScopeFiles(packageDir) ?? []).filter((file) => !uncovered.has(file)));
  for (const file of await prefilteredFiles(packageDir)) files.add(file);
  return files;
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

  const covered = await coveredFiles(previousDir);
  const earlier = await check(previousDir, seen);
  // An earlier delta that proves nothing itself vouches for its own scope only.
  if (earlier !== undefined && "delta" in earlier) for (const file of earlier.delta.covered) covered.add(file);
  return { delta: { base, head, ...range, covered, previous } };
}

/**
 * The files of `wanted` this delta accounts for neither by its own scope nor by the passes before it. A file the range
 * changes is this pass's to read, whatever an earlier one read of it: missing from the scope, it is accounted for only by
 * the package's own pre-filter, and only when the pre-filter does drop it from the range.
 */
export async function deltaLeavesOut(packageDir: string, delta: RecordedDelta, scope: ReadonlySet<string>, wanted: Iterable<string>): Promise<string[]> {
  const prefiltered = await prefilteredFiles(packageDir);
  const kept = new Set(delta.files);
  return [...new Set([...wanted, ...delta.files])].filter((file) => {
    if (scope.has(file)) return false;
    if (delta.changed.has(file)) return kept.has(file) || !prefiltered.has(file);
    return !delta.covered.has(file);
  });
}
