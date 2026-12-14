// What a session's host said about the review it started there, kept beside the session's transcript.
//
// The ACP server learns of a review from the turn its host sends (`session/prompt` `_meta.keryx.managedReview`, with
// the launch settings in `reviewOptions`). Reviewer dispatch resolves the Review category and the operator's model
// pools on that word. Held in memory alone it is lost when keryx restarts or the idle cap releases the session, and
// the turn that continues the review carries neither field: the round would finish on other models than it began on.
// This file is the server's own record of what it was told, written when it is told and read back when the session is
// held again. It is not `review.json`, which the agent writes through `keryx review state`.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { DeskRunStore } from "../review/desk-run-store";
import { publicationReviewId, readPublicationCopies } from "../review/publication-guard";
import { isReviewPackageDir } from "../review/package-location";
import { readReviewState, type ReviewRound } from "../review/review-state";
import { readSessionAttemptBinding, readSessionPublicationSource, sessionAttemptId } from "../review/session-attempt";
import { sessionRoundDeadline } from "../review/session-round-budget";
import { readRoundNumber } from "../review/round-record";
import { deskOptionsKey } from "../review/desk-run-options";
import type { ManagedReviewTarget } from "../review/review-state-id";
import type { AutomaticReviewStart } from "./session-reviews-contract";
import { parseDeskReviewOptions, type DeskReviewOptions } from "../review/session/service";

/**
 * The launch settings a Desktop host sends with a review's turn (`session/prompt` `_meta.keryx.reviewOptions`).
 * `undefined` when the turn carries none; throws on a malformed value, so a host never believes settings were applied
 * that were not. This is the only way the settings reach routing: `review.json` holds a copy the agent wrote.
 */
export function reviewLaunchOptions(value: unknown): DeskReviewOptions | undefined {
  return value === undefined ? undefined : parseDeskReviewOptions(value);
}

/** The review a session runs, as its host started it: `options` when the host sent launch settings with it. */
export interface HostedSessionReview { readonly options?: DeskReviewOptions }

const FILE = "review-launch.json";

/** Record the review the host started in the session stored at `dir`. Returns false when it could not be written. */
export function writeHostedSessionReview(dir: string, review: HostedSessionReview): boolean {
  const file = path.join(dir, FILE);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...(review.options && { options: review.options }) })}\n`, { mode: 0o600 });
    renameSync(temp, file);
    return true;
  } catch {
    // A session with no directory yet, or a read-only store: the word stays in memory for this process's life.
    return false;
  }
}

/**
 * The review recorded for the session stored at `dir`; `undefined` when none was, or when the record does not parse.
 * A record whose settings are unreadable is no record: settings the operator did not choose are never applied.
 */
export function readHostedSessionReview(dir: string): HostedSessionReview | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(path.join(dir, FILE), "utf8"));
    if (!raw || typeof raw !== "object" || Reflect.get(raw, "version") !== 1) return undefined;
    const options: unknown = Reflect.get(raw, "options");
    return options === undefined ? {} : { options: parseDeskReviewOptions(options) };
  } catch {
    return undefined;
  }
}

/** Workspace state can veto a start, but can never supply its authority. */
export async function automaticStartRound(root: string, start: AutomaticReviewStart, target: ManagedReviewTarget, settings: DeskReviewOptions): Promise<number | undefined> {
  const review = await readReviewState(root, target.reviewId);
  if (!review) return target.round === undefined ? 1 : undefined;
  if (review.pr.repo.toLowerCase() !== start.repo.toLowerCase() || review.pr.number !== start.number ||
      (review.pr.repositoryId !== undefined && review.pr.repositoryId !== start.repositoryId) ||
      review.viewer?.toLowerCase() !== start.viewer.toLowerCase()) return;
  const round = review.rounds.at(-1);
  const unbound = round && !round.package && matchesActiveRound(round, start, target, settings);
  if (target.round !== undefined) return unbound && round.number === target.round ? round.number : undefined;
  // A fresh start must not later inherit a package that was already attached.
  return unbound ? round.number : (round?.number ?? 0) + 1;
}

export type HostedAutomaticReview = {
  start: AutomaticReviewStart;
  target: ManagedReviewTarget & { round: number };
  settings: DeskReviewOptions;
  deadline?: number;
  package?: AutomaticPackage;
};

type AutomaticPackage = { id: string; dir: string; attemptId: string };

function matchesActiveRound(round: ReviewRound, start: AutomaticReviewStart, target: ManagedReviewTarget, settings: DeskReviewOptions): boolean {
  return round.sessionId === start.sessionId && ["planning", "dispatching", "reconciling", "paused"].includes(round.state) &&
    round.baseSha === target.baseSha && round.headSha === target.headSha && round.settingsKey === deskOptionsKey(settings);
}

export async function automaticContinuationPackage(root: string, run: HostedAutomaticReview, storeRoot?: string): Promise<{ pkg: AutomaticPackage; deadline: number | undefined } | undefined> {
  try {
    const { start, target, settings } = run;
    const review = await readReviewState(root, target.reviewId);
    const round = review?.rounds.at(-1);
    if (review?.state !== "reviewing" || review.id !== target.reviewId || round?.number !== target.round ||
        !round.package || !matchesActiveRound(round, start, target, settings)) return;
    const dir = path.resolve(root, round.package);
    const id = path.basename(dir);
    const pkg = await verifiesAutomaticPackage(root, start, target, id, dir, storeRoot, settings);
    if (!pkg || (run.package && (run.package.id !== id || run.package.dir !== dir || run.package.attemptId !== pkg.attemptId))) return;
    const savedDeadline = sessionRoundDeadline(round.openedAt, settings, round.deadline);
    const deadline = Math.min(savedDeadline ?? Infinity, run.deadline ?? Infinity);
    if (deadline !== Infinity && (!Number.isSafeInteger(deadline) || deadline <= Date.now())) return;
    return { pkg, deadline: deadline === Infinity ? undefined : deadline };
  } catch {
    // Unreadable or changed workspace state cannot authorize continuation.
    return undefined;
  }
}

/** Successful start output names a candidate. The private Desktop registry, not the workspace file, proves ownership. */
export async function verifiesAutomaticPackage(root: string, start: AutomaticReviewStart, target: ManagedReviewTarget, id: string, dir: string, storeRoot?: string, resumeSettings?: DeskReviewOptions): Promise<AutomaticPackage | undefined> {
  try {
    if (!isReviewPackageDir(dir, root)) return undefined;
    const realDir = await realpath(dir);
    if (realDir !== path.resolve(await realpath(root), path.relative(root, dir))) return undefined;
    const manifestFile = path.join(realDir, "manifest.json");
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(id) || await realpath(manifestFile) !== manifestFile) return undefined;
    const [text, record, saved] = await Promise.all([readFile(manifestFile, "utf8"), readSessionAttemptBinding(dir), readReviewState(root, target.reviewId)]);
    const manifest: unknown = JSON.parse(text);
    if (!manifest || typeof manifest !== "object") return undefined;
    const fields = manifest as { reviewId?: unknown; automatic?: unknown; status?: unknown; target?: { kind?: unknown; base?: unknown; head?: unknown; ref?: unknown } };
    const round = readRoundNumber(dir);
    const current = saved?.rounds.at(-1);
    if (!record || round === undefined || (target.round !== undefined && round !== target.round) ||
        fields.reviewId !== id || fields.automatic !== true || (fields.status !== "draft" && fields.status !== "reviewed") || fields.target?.kind !== "pr" ||
        fields.target.base !== target.baseSha || fields.target.head !== target.headSha || typeof fields.target.ref !== "string" ||
        fields.target.ref.toLowerCase() !== `https://github.com/${start.repo}/pull/${start.number}`.toLowerCase() ||
        saved?.pr.repo.toLowerCase() !== start.repo.toLowerCase() || saved.pr.number !== start.number ||
        saved.pr.url.toLowerCase() !== fields.target.ref.toLowerCase() ||
        (saved.pr.repositoryId !== undefined && saved.pr.repositoryId !== start.repositoryId) || saved.viewer?.toLowerCase() !== start.viewer.toLowerCase() ||
        current?.number !== round || current.sessionId !== start.sessionId || current.baseSha !== target.baseSha || current.headSha !== target.headSha ||
        record.repositoryId !== start.repositoryId || record.viewer.toLowerCase() !== start.viewer.toLowerCase() || record.number !== start.number ||
        (record.attemptId !== sessionAttemptId(start, id, round) && record.attemptId !== sessionAttemptId(start, id, round, target.headSha))) return undefined;
    if (resumeSettings && (saved.state !== "reviewing" || !current.package || path.resolve(root, current.package) !== dir ||
        !matchesActiveRound(current, start, target, resumeSettings))) return undefined;
    const store = new DeskRunStore(storeRoot, true);
    try {
      const attempt = store.byId(record.attemptId);
      const source = await readSessionPublicationSource(store.directory(record.attemptId));
      const valid = source === realDir && attempt?.cwd === root &&
        attempt.key.repositoryId === start.repositoryId && attempt.key.repo.toLowerCase() === start.repo.toLowerCase() &&
        attempt.key.viewer.toLowerCase() === start.viewer.toLowerCase() && attempt.key.number === start.number &&
        attempt.run.source === "session" && attempt.run.sessionId === start.sessionId &&
        (attempt.run.state === "running" || attempt.run.state === "partial") &&
        attempt.run.baseSha === target.baseSha && attempt.run.headSha === target.headSha;
      return valid ? { id, dir, attemptId: record.attemptId } : undefined;
    } finally { store.close(); }
  } catch {
    // Missing or unreadable registration leaves all operations under the ordinary approval gate.
    return undefined;
  }
}

/** A prior publication must be reconciled by the publication owner, not retried by a resumed model. */
export async function automaticContinuationPublicationProblem(start: AutomaticReviewStart, pkg: AutomaticPackage, storeRoot?: string): Promise<string | undefined> {
  try {
    const store = new DeskRunStore(storeRoot, true);
    let privateDir: string;
    try { privateDir = store.directory(pkg.attemptId); } finally { store.close(); }
    const publication = await readPublicationCopies([privateDir, pkg.dir], start);
    if (publication.conflict) return "Auto review has conflicting publication receipts. Reconcile publication before continuing.";
    const receipt = publication.receipt;
    if (!receipt) return;
    if (receipt.event && publicationReviewId(receipt.url, start) !== undefined) {
      return "This Auto review already has a publication receipt. Refresh the review.";
    }
  } catch {
    // Failure to inspect the receipt cannot be treated as absence.
  }
  return "Auto review publication is uncertain. Reconcile publication before continuing.";
}

/** Re-read the open PR and current project account before continuing any package work. */
export async function verifyAutomaticContinuationTarget(root: string, start: AutomaticReviewStart): Promise<boolean> {
  const [{ projectGithubConnection, verifyGithubBindingUnchanged }, { verifyDeskSubject }] = await Promise.all([
    import("../review/board-github"), import("../review/desk-run-service"),
  ]);
  const auth = await projectGithubConnection(root, process.env, start.viewer);
  await verifyDeskSubject(root, start, start, auth);
  verifyGithubBindingUnchanged(auth);
  return true;
}
