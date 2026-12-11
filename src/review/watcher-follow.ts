// Follow mode: on a PR the operator follows from its card, the watcher keeps the operator's Keryx review current. When
// the PR's range moves past the Review's latest round and nothing of that Review is in flight, it opens the update
// round (`keryx review advance`) in the review worker, once per range. Only PRs the viewer reviews are followed: their
// own PRs have the subscription's repair settings. Publication stays the operator's act: an update round never keeps
// automatic publication (review-advance.ts `updateRoundOptions`).
import type { ReviewCard } from "./board-types";
import type { DeskRevision, DeskRun, DeskRunKey } from "./desk-run-types";
import { reviewedAttempt } from "./review-advance";
import { watcherScope, watcherTransaction } from "./watcher-db";
import { appendPrSubscriptionEvent, followedPullRequests } from "./watcher-subscriptions";
import type { WatcherKey } from "./watcher-types";

/** Opens the update round on exactly this range; refuses when the PR has moved again (`stale:`). */
export type AdvanceFollowedReview = (project: string, key: DeskRunKey, revision: DeskRevision) => Promise<{ id?: string } | unknown>;
export type FollowHistory = (key: DeskRunKey) => DeskRun[] | Promise<DeskRun[]>;

const inFlight = new Set<DeskRun["state"]>(["queued", "running", "cancelling"]);
const perPoll = 3;
const short = (sha: string) => sha.slice(0, 7);

const storeHistory: FollowHistory = async (key) => {
  // Loaded only when some PR is followed, like the watcher's other desk-store paths.
  const { DeskRunStore } = await import("./desk-run-store");
  const store = new DeskRunStore();
  try { return store.history(key).runs; } finally { store.close(); }
};

/** The range to update to, or null when the Review is current, absent, or still has a round in flight. */
export function followTarget(runs: readonly DeskRun[], card: Pick<ReviewCard, "baseSha" | "headSha">): DeskRevision | null {
  if (runs.some((run) => inFlight.has(run.state))) return null;
  let latest: DeskRun;
  try {
    latest = reviewedAttempt(runs);
  } catch {
    return null; // No review to keep current yet.
  }
  if (latest.baseSha === card.baseSha && latest.headSha === card.headSha) return null;
  return { baseSha: card.baseSha, headSha: card.headSha };
}

export async function followWatchedPullRequests(
  project: string,
  key: WatcherKey,
  cards: readonly ReviewCard[],
  advance: AdvanceFollowedReview,
  history: FollowHistory = storeHistory,
) {
  const scope = watcherScope(project, key);
  const followed = watcherTransaction((db) => followedPullRequests(db, scope));
  if (!followed.size) return;
  const sha = /^[0-9a-f]{40}$/i;
  const candidates = cards.filter((card) => followed.has(card.number) && card.state === "open" &&
    card.author.toLowerCase() !== key.viewer.toLowerCase() && sha.test(card.baseSha) && sha.test(card.headSha));
  let started = 0;
  for (const card of candidates) {
    if (started >= perPoll) break;
    const deskKey: DeskRunKey = { repo: key.repo, repositoryId: key.repositoryId, viewer: key.viewer, number: card.number };
    let target: DeskRevision | null;
    try {
      target = followTarget(await history(deskKey), card);
    } catch {
      continue;
    }
    if (!target) continue;
    const revision = target;
    const claimed = watcherTransaction((db) => {
      const still = db.query(`SELECT 1 FROM watchers w JOIN review_pr_subscriptions s ON s.watcher=w.id
        WHERE w.id=? AND w.state='enabled' AND s.number=? AND s.follow=1`).get(scope, card.number);
      if (!still) return false;
      return db.run(`INSERT OR IGNORE INTO review_pr_follow_attempts(watcher,number,baseSha,headSha) VALUES(?,?,?,?)`,
        [scope, card.number, revision.baseSha, revision.headSha]).changes === 1;
    });
    if (!claimed) continue;
    started++;
    let description: string;
    let retry = false;
    try {
      await advance(project, deskKey, revision);
      description = `Opened an update round of your review on ${short(revision.headSha)}.`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A transient failure is retried on the next poll; anything else waits for the next head.
      retry = /^unavailable:/.test(message);
      description = `Could not open the update round on ${short(revision.headSha)}: ${message.replace(/^\w+:\s*/, "")}`;
    }
    watcherTransaction((db) => {
      if (retry) {
        db.run("DELETE FROM review_pr_follow_attempts WHERE watcher=? AND number=? AND baseSha=? AND headSha=?",
          [scope, card.number, revision.baseSha, revision.headSha]);
      }
      if (!db.query("SELECT 1 FROM review_pr_subscriptions WHERE watcher=? AND number=?").get(scope, card.number)) return;
      appendPrSubscriptionEvent(db, scope, {
        kind: "follow", number: card.number, headSha: revision.headSha, at: new Date().toISOString(), description,
      });
    });
  }
}
