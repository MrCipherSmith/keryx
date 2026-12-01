import path from "node:path";
import { listReviewStates, type ReviewRecord, type ReviewRound } from "./review-state";
import { reviewStateId } from "./review-state-id";
import { recordMatches, roundAttempts } from "./review-state-rows";
import type { BadgeRun, BadgeSnapshot } from "./board-badges";
import { isDeskReviewModelName, type DeskReviewModel } from "./desk-run-options";
import { isReviewPackageDir } from "./package-location";
import { scopedFile } from "./report-overlay";

/** Read only model IDs from a package pinned to this saved round. No dispatch or project write. */
export async function savedReviewPlanModels(projectRoot: string, record: ReviewRecord, round: ReviewRound): Promise<DeskReviewModel[] | undefined> {
  if (!round.package) return;
  const directory = path.resolve(projectRoot, round.package);
  if (!isReviewPackageDir(directory, projectRoot)) return;
  try {
    const manifestText = await scopedFile(projectRoot, path.join(round.package, "manifest.json"), 128 * 1024);
    if (!manifestText) return;
    const manifest = JSON.parse(manifestText) as { status?: string; target?: { ref?: string; base?: string; head?: string } };
    if (manifest.status !== "draft" || manifest.target?.ref !== record.pr.url || manifest.target.base !== round.baseSha ||
      manifest.target.head !== round.headSha) return;
    const queueText = await scopedFile(projectRoot, path.join(round.package, "desktop-dispatch.json"), 16 * 1024 * 1024);
    if (!queueText) return;
    const queue = JSON.parse(queueText) as { assignments?: unknown[]; calls?: Array<{ save_result_to?: unknown; expected_model?: Partial<DeskReviewModel> } | null> };
    if (!Array.isArray(queue.assignments) || !Array.isArray(queue.calls)) return;
    const pending = new Set(queue.assignments);
    const models = new Map<string, DeskReviewModel>();
    for (const call of queue.calls) {
      if (!call || !pending.has(call.save_result_to)) continue;
      const { provider, model } = call.expected_model ?? {};
      if (isDeskReviewModelName(provider) && isDeskReviewModelName(model)) models.set(`${provider}/${model}`, { provider, model });
    }
    return [...models.values()];
  } catch { return; } // A missing, unreadable or older plan is not evidence of a route mismatch.
}

/** Omit a PR whose session record cannot be read, so a consumer can retain its last verified badge. */
export async function attachScopedReviewBadges(cwd: string, repo: string, snapshot: BadgeSnapshot,
  attach: (snapshot: BadgeSnapshot, sessionRuns: ReadonlyMap<number, BadgeRun[]>) => void,
  isInterrupted: (sessionId?: string) => boolean): Promise<void> {
  const { records, unreadable } = await listSessionReviewRecords(cwd, repo, snapshot.repositoryId, snapshot.viewer);
  if (unreadable.size) {
    snapshot.cards = snapshot.cards.filter(({ number }) =>
      !unreadable.has(reviewStateId(repo, number, snapshot.viewer)) && !unreadable.has(reviewStateId(repo, number)));
  }
  attach(snapshot, sessionBadgeRuns(records, isInterrupted));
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
