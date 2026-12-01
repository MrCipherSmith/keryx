import { isSessionId } from "../remote/protocol";
import { sessionLeaseState } from "../session/lease";
import { listReviewStates, type ReviewRecord } from "./review-state";
import { reviewStateId } from "./review-state-id";
import { recordMatches, roundAttempts } from "./review-state-rows";
import type { BadgeRun, BadgeSnapshot } from "./board-badges";

export function interruptedReviewSession(projectRoot: string, sessionId: string | null | undefined, warnings?: string[]): boolean {
  if (!isSessionId(sessionId)) return false;
  try { return sessionLeaseState(projectRoot, sessionId).state === "free"; }
  catch {
    // Unreadable ownership is not evidence that a round can safely be resumed.
    const warning = "Some review sessions could not be checked for an active owner.";
    if (warnings && !warnings.includes(warning)) warnings.push(warning);
    return false;
  }
}

/** Omit a PR whose session record cannot be read, so a consumer can retain its last verified badge. */
export async function attachScopedReviewBadges(cwd: string, repo: string, snapshot: BadgeSnapshot,
  attach: (snapshot: BadgeSnapshot, sessionRuns: ReadonlyMap<number, BadgeRun[]>) => void): Promise<void> {
  const { records, unreadable } = await listSessionReviewRecords(cwd, repo, snapshot.repositoryId, snapshot.viewer);
  if (unreadable.size) {
    snapshot.cards = snapshot.cards.filter(({ number }) =>
      !unreadable.has(reviewStateId(repo, number, snapshot.viewer)) && !unreadable.has(reviewStateId(repo, number)));
  }
  attach(snapshot, sessionBadgeRuns(records, id => interruptedReviewSession(cwd, id)));
}

/** The directory names of unreadable records survive even when their review.json does not parse. */
export async function listSessionReviewRecords(projectRoot: string, repo: string, repositoryId: string, viewer: string) {
  const listing = await listReviewStates(projectRoot);
  return { records: listing.reviews.filter(record => recordMatches(record, repo, repositoryId, viewer)),
    unreadable: new Set(listing.unreadable.map(entry => entry.id)) };
}

/** The project's review.json records for this repository and viewer. An unreadable store or record adds one warning
 * and is left out; the stored attempts are still listed. */
export async function sessionReviewRecords(projectRoot: string, repo: string, repositoryId: string, viewer: string, warnings: string[]): Promise<ReviewRecord[]> {
  try {
    const { records, unreadable } = await listSessionReviewRecords(projectRoot, repo, repositoryId, viewer);
    if (unreadable.size) warnings.push(`${unreadable.size} session review record(s) could not be read.`);
    return records;
  } catch {
    warnings.push("Session reviews could not be read.");
    return [];
  }
}

/** The current durable round and historic results, in the units used by the PR board. */
export function sessionBadgeRuns(records: readonly ReviewRecord[], isInterrupted: (sessionId?: string) => boolean): Map<number, BadgeRun[]> {
  const byPr = new Map<number, BadgeRun[]>();
  for (const record of records) {
    if (record.state === "closed") continue;
    const attempts = roundAttempts(record);
    const runs = byPr.get(record.pr.number) ?? [];
    for (const attempt of attempts) {
      if (attempt.state === "running" && attempt !== attempts.at(-1)) continue;
      runs.push({
        id: attempt.id,
        ...(attempt.sessionId && { sessionId: attempt.sessionId }),
        source: "session",
        state: attempt.state,
        ...(attempt.sessionTimeExpired && { timeExpired: true }),
        baseSha: attempt.baseSha,
        headSha: attempt.headSha,
        round: attempt.round,
        createdAt: attempt.createdAt,
        interrupted: attempt.state === "running" && isInterrupted(attempt.sessionId),
        result: attempt.reviewed ? { reviewed: attempt.reviewed } : null,
        // Only desk-worker drafts can be submitted by the publication dialog.
        ...(attempt.publication === "published" && { publication: "published" }),
      });
    }
    if (runs.length) byPr.set(record.pr.number, runs);
  }
  return byPr;
}
