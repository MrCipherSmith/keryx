// Follow mode (flow 566, R4/R5): the watcher keeps the operator's Keryx review current on PRs whose Review follows its
// head. A PR follows when the operator turned "Follow review" on from its card, or when its Review's stored
// `on_head_move` is `follow`; `ask` and `ignore` queue nothing (the Review shows the action under `ask`, head-move.ts).
// What a followed PR gets depends on the round's publication state (round-continuation.ts):
// - an unpublished round whose head moved gets a PASS of the same round (`keryx review catch-up`), once nothing of the
//   Review is in flight: a running pass is never interrupted, the next poll after it finishes queues the pass (R1.5);
// - a published or skipped round gets a NEW ROUND (`keryx review advance`) only after an author response: a new head
//   or a review request for this account seen by the watcher after the closure. A comment never counts (D-C2);
// - a base-only change is not a new revision and queues nothing (R2).
// Each (round, head) is attempted once. Only PRs the viewer reviews are followed: their own PRs have the subscription's
// repair settings. Publication stays the operator's act: neither a pass nor a new round keeps automatic publication.
import type { ReviewCard } from "./board-types";
import type { DeskRevision, DeskRun, DeskRunKey } from "./desk-run-types";
import { headMoveResponse, parseOnHeadMove, type OnHeadMove } from "./head-move";
import { reviewedAttempt } from "./review-advance";
import type { ReviewRecord } from "./review-state";
import { nextStep, roundStatus, type AuthorEvent } from "./round-continuation";
import { watcherScope, watcherTransaction } from "./watcher-db";
import { appendPrSubscriptionEvent, followedPullRequests } from "./watcher-subscriptions";
import type { WatcherEvent, WatcherKey } from "./watcher-types";

/** A pass of the unpublished round (`catch-up`) or the next round after an author response (`new-round`). */
export type FollowStep = "catch-up" | "new-round";
export interface FollowRequest {
  step: FollowStep;
  /** The author events the watcher saw on this PR (push, review requests for this account), for the R4 gate. */
  events: readonly AuthorEvent[];
}
/** Starts the step on exactly this range; refuses when the PR has moved again (`stale:`) or the round gate says no. */
export type AdvanceFollowedReview = (project: string, key: DeskRunKey, revision: DeskRevision, request: FollowRequest) => Promise<{ id?: string } | unknown>;
export interface FollowHistory { runs: DeskRun[]; records?: ReviewRecord[] }
/** Where the watcher reads Reviews: their attempts and review.json records, and their stored `on_head_move`. */
export interface FollowReviews {
  history: (key: DeskRunKey) => FollowHistory | Promise<FollowHistory>;
  /** The stored `on_head_move` of the PRs that have a Review, by PR number. */
  policies: () => ReadonlyMap<number, OnHeadMove> | Promise<ReadonlyMap<number, OnHeadMove>>;
}

const inFlight = new Set<DeskRun["state"]>(["queued", "running", "cancelling"]);
const perPoll = 3;
const short = (sha: string) => sha.slice(0, 7);
const isSha = (value: string) => /^[0-9a-f]{40}$/i.test(value);

/** The default reader: the attempt store and the project's review.json, each read at most once per poll. */
function storeReviews(project: string, key: WatcherKey): FollowReviews {
  let records: Promise<ReviewRecord[]> | undefined;
  const allRecords = () => records ??= (async () => {
    try {
      const [{ resolveWatcherCheckout }, { resolveProjectRoot }, { listReviewStates }] = await Promise.all([
        import("./watcher-project"), import("../lib/contained-path"), import("./review-state"),
      ]);
      const listing = await listReviewStates(resolveProjectRoot(await resolveWatcherCheckout(project, key.repo)));
      return listing.reviews.filter((record) => record.pr.repo.toLowerCase() === key.repo.toLowerCase() &&
        (record.viewer === null || record.viewer.toLowerCase() === key.viewer.toLowerCase()));
    } catch {
      return []; // review.json is optional context: an unreadable one never stops the watcher.
    }
  })();
  return {
    history: async (deskKey) => {
      // Loaded only when some PR is followed, like the watcher's other desk-store paths.
      const { DeskRunStore } = await import("./desk-run-store");
      const store = new DeskRunStore();
      let runs: DeskRun[];
      try { runs = store.history(deskKey).runs; } finally { store.close(); }
      return { runs, records: (await allRecords()).filter((record) => record.pr.number === deskKey.number) };
    },
    policies: async () => {
      const { readReviewRows } = await import("./desk-run-store");
      const stored = new Map<number, OnHeadMove>();
      for (const row of readReviewRows(key.repositoryId, key.viewer)) {
        stored.set(row.number, parseOnHeadMove(row.onHeadMove, row.attempts.at(-1)?.source === "scheduled" ? "scheduled" : "manual"));
      }
      // review.json is where `keryx review state --on-head-move` records the choice; it wins over the store's column.
      const newest = [...await allRecords()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      for (const record of newest) stored.set(record.pr.number, parseOnHeadMove(record.onHeadMove, record.source === "scheduled" ? "scheduled" : "manual"));
      return stored;
    },
  };
}

/**
 * The PR's `on_head_move` as the watcher applies it: the card's "Follow review" toggle is the operator's explicit
 * choice for that PR and reads as `follow`; otherwise the Review's stored value; a PR without a Review has nothing to
 * follow (`ignore`).
 */
export function followMode(followed: boolean, stored: OnHeadMove | undefined): OnHeadMove {
  return followed ? "follow" : stored ?? "ignore";
}

/** The author events the watcher recorded for one PR: new heads, and review requests for this account (R4, C7). */
export function authorEvents(events: readonly WatcherEvent[], number: number, viewer: string): AuthorEvent[] {
  const result: AuthorEvent[] = [];
  for (const event of events) {
    if (event.number !== number) continue;
    if (event.kind === "push") result.push({ kind: "push", at: event.at, headSha: event.headSha });
    else if (event.kind === "review_requested" && event.reviewer?.toLowerCase() === viewer.toLowerCase()) {
      result.push({ kind: "review_requested", at: event.at });
    }
  }
  return result;
}

export interface FollowTarget {
  step: FollowStep;
  /** The round the step works in: the open round for a pass, the next one for a new round. One attempt each per head. */
  round: number;
  revision: DeskRevision;
}

/**
 * What the watcher queues for a PR now, or null. `mode` goes through the R5 table (head-move.ts): only `follow` queues,
 * and only once nothing of the Review is in flight. Then the round's publication state decides: an unpublished round
 * whose head moved takes a pass; a closed round the author answered takes a new round; a base-only change, an
 * unanswered closed round, or a Review with no reviewed attempt takes nothing.
 */
export function followTarget(
  runs: readonly DeskRun[],
  card: Pick<ReviewCard, "baseSha" | "headSha">,
  { mode = "follow", events = [], records = [] }: { mode?: OnHeadMove; events?: readonly AuthorEvent[]; records?: readonly ReviewRecord[] } = {},
): FollowTarget | null {
  const response = headMoveResponse(mode, runs.some((run) => inFlight.has(run.state)) ? "running" : "finished");
  // `after-finish`: the next poll after the running pass ends queues it; nothing interrupts a running pass.
  if (response.kind !== "queue-update" || response.when !== "now") return null;
  try {
    reviewedAttempt(runs);
  } catch {
    return null; // No review to keep current yet.
  }
  const status = roundStatus(runs, records);
  if (!status) return null;
  const revision = { baseSha: card.baseSha, headSha: card.headSha };
  const step = nextStep(status, { state: "OPEN", ...revision }, events);
  if (step === "catch-up") return { step, round: status.round, revision };
  if (step === "new-round") return { step, round: status.round + 1, revision };
  return null;
}

export async function followWatchedPullRequests(
  project: string,
  key: WatcherKey,
  cards: readonly ReviewCard[],
  advance: AdvanceFollowedReview,
  reviews: FollowReviews = storeReviews(project, key),
) {
  const scope = watcherScope(project, key);
  const { followed, recorded } = watcherTransaction((db) => ({
    followed: followedPullRequests(db, scope),
    recorded: db.query<{ event: string }, [string]>("SELECT event FROM watcher_events WHERE watcher=? ORDER BY id")
      .all(scope).map((row) => JSON.parse(row.event) as WatcherEvent),
  }));
  const candidates = cards.filter((card) => card.state === "open" &&
    card.author.toLowerCase() !== key.viewer.toLowerCase() && isSha(card.baseSha) && isSha(card.headSha));
  if (!candidates.length) return;
  let stored: ReadonlyMap<number, OnHeadMove>;
  try {
    stored = await reviews.policies();
  } catch {
    stored = new Map(); // Followed PRs still follow when the stored choices cannot be read.
  }
  let started = 0;
  for (const card of candidates) {
    if (started >= perPoll) break;
    const isFollowed = followed.has(card.number);
    const mode = followMode(isFollowed, stored.get(card.number));
    // `ask` leaves the action to the operator and `ignore` stays behind: neither reads the Review.
    if (headMoveResponse(mode, "finished").kind !== "queue-update") continue;
    const deskKey: DeskRunKey = { repo: key.repo, repositoryId: key.repositoryId, viewer: key.viewer, number: card.number };
    const events = authorEvents(recorded, card.number, key.viewer);
    let target: FollowTarget | null;
    try {
      const { runs, records } = await reviews.history(deskKey);
      target = followTarget(runs, card, { mode, events, ...(records && { records }) });
    } catch {
      continue;
    }
    if (!target) continue;
    const { step, round, revision } = target;
    // One attempt per (round, head): the slot names the round, so a base-only move never repeats it (R2) and a new
    // round on the head a pass already reviewed is still its own attempt.
    const slot = `round:${round}`;
    const claimed = watcherTransaction((db) => {
      if (isFollowed) {
        const still = db.query(`SELECT 1 FROM watchers w JOIN review_pr_subscriptions s ON s.watcher=w.id
          WHERE w.id=? AND w.state='enabled' AND s.number=? AND s.follow=1`).get(scope, card.number);
        if (!still) return false;
      } else if (!db.query("SELECT 1 FROM watchers WHERE id=? AND state='enabled'").get(scope)) {
        return false;
      }
      return db.run(`INSERT OR IGNORE INTO review_pr_follow_attempts(watcher,number,baseSha,headSha) VALUES(?,?,?,?)`,
        [scope, card.number, slot, revision.headSha]).changes === 1;
    });
    if (!claimed) continue;
    started++;
    let description: string;
    let retry = false;
    try {
      await advance(project, deskKey, revision, { step, events });
      description = step === "catch-up"
        ? `Queued pass of round ${round} of your review on ${short(revision.headSha)}.`
        : `Opened round ${round} of your review on ${short(revision.headSha)} after the author's response.`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A transient failure is retried on the next poll; anything else waits for the next head.
      retry = /^unavailable:/.test(message);
      const what = step === "catch-up" ? `catch round ${round} up to` : `open round ${round} on`;
      description = `Could not ${what} ${short(revision.headSha)}: ${message.replace(/^[\w-]+:\s*/, "")}`;
    }
    watcherTransaction((db) => {
      if (retry) {
        db.run("DELETE FROM review_pr_follow_attempts WHERE watcher=? AND number=? AND baseSha=? AND headSha=?",
          [scope, card.number, slot, revision.headSha]);
      }
      if (!db.query("SELECT 1 FROM review_pr_subscriptions WHERE watcher=? AND number=?").get(scope, card.number)) return;
      appendPrSubscriptionEvent(db, scope, {
        kind: "follow", number: card.number, headSha: revision.headSha, at: new Date().toISOString(), description,
      });
    });
  }
}
