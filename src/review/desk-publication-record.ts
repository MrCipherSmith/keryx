// Desktop's publish path records what it posted in the pull request's managed review (review.json), the record the
// review card and `keryx review state` read. Without it a Desktop-published round reads `publications: []`.
import type { PublicationVerdict } from "./desk-publication-types";
import type { DeskRunKey } from "./desk-run-types";
import { readReviewState, recordPublication, type ReviewRecord, type ReviewRound, type Verdict } from "./review-state";
import { reviewStateId } from "./review-state-id";

/** What recording did: `unchanged` when nothing matches or the round is already recorded, `failed` when it could not tell. */
export type DeskPublicationRecord =
  | { kind: "recorded"; note: string }
  | { kind: "unchanged"; note: string }
  | { kind: "failed"; note: string };

/** The attempt as the record needs it: its reviewed range, and what ties it to one round when several share that range. */
export interface PublishedAttempt { baseSha: string; headSha: string; sessionId?: string | undefined; prRound?: number | undefined }

const RECORDED_VERDICT: Readonly<Record<PublicationVerdict, Verdict>> = {
  approve: "approve", suggestions: "approve", changes: "request-changes", comment: "comment",
};

/** Whether a record is this pull request's review for this account; a record without a viewer is anyone's. */
function belongsTo(review: ReviewRecord, key: Pick<DeskRunKey, "repo" | "number" | "viewer">): boolean {
  const viewer = typeof review.viewer === "string" ? review.viewer.toLowerCase() : null;
  return String(review.pr.repo).toLowerCase() === key.repo.toLowerCase() && review.pr.number === key.number &&
    (viewer === null || viewer === key.viewer.toLowerCase());
}

/**
 * The round of `review` the attempt published: not abandoned and with the attempt's head as its current head, i.e. the
 * head of its last pass (flow 566: a round publishes its last pass, and a base-only move is not a revision change, R2),
 * narrowed to the rounds on the attempt's base too, then to the rounds its session ran, then to its PR round, when the
 * attempt names them. The newest of what remains.
 */
export function publishedRound(review: ReviewRecord, attempt: PublishedAttempt): ReviewRound | undefined {
  const base = attempt.baseSha.toLowerCase();
  const head = attempt.headSha.toLowerCase();
  const narrow = (rounds: ReviewRound[], keep: (round: ReviewRound) => boolean) => {
    const kept = rounds.filter(keep);
    return kept.length > 0 ? kept : rounds;
  };
  const onHead = review.rounds.filter(round => round.headSha === head && round.state !== "abandoned");
  const onRange = narrow(onHead, round => round.baseSha === base);
  const { sessionId, prRound } = attempt;
  const bySession = sessionId === undefined ? onRange
    : narrow(onRange, round => round.sessionId === sessionId || round.sessions.some(session => session.id === sessionId));
  const byRound = prRound === undefined ? bySession : narrow(bySession, round => round.prRound === prRound);
  return byRound.at(-1);
}

/**
 * Record a confirmed Desktop publication in the review.json of the attempt's pull request, once per round and head: a
 * repeated call (retry, re-confirm, crash-resume) adds nothing. Tried in each project root in turn (the attempt's own
 * first), with the account's review before one recorded without an account. Never throws: the publication already
 * happened on GitHub, so a failure to record it is returned for the caller to report, never to undo it.
 */
export async function recordDeskPublication(roots: readonly string[], key: Pick<DeskRunKey, "repo" | "number" | "viewer">,
  attempt: PublishedAttempt, publication: { verdict: PublicationVerdict; url: string }): Promise<DeskPublicationRecord> {
  let unchanged = "no review.json round matches this attempt";
  try {
    const ids = [...new Set([reviewStateId(key.repo, key.number, key.viewer || null), reviewStateId(key.repo, key.number, null)])];
    for (const root of [...new Set(roots.filter(Boolean))]) {
      for (const id of ids) {
        const review = await readReviewState(root, id);
        if (!review || !belongsTo(review, key)) continue;
        // The same post recorded on an earlier round of this range (a later round reopened the head) is not recorded twice.
        const earlier = review.publications.find(entry => entry.url === publication.url);
        if (earlier) return { kind: "unchanged", note: `round ${earlier.round} of ${id} already records ${publication.url}` };
        const round = publishedRound(review, attempt);
        if (!round) {
          unchanged = `no round of ${id} is at this attempt's head`;
          continue;
        }
        const result = await recordPublication(root, id,
          { verdict: RECORDED_VERDICT[publication.verdict], url: publication.url, round: round.number, once: true });
        return result.recorded
          ? { kind: "recorded", note: `recorded round ${round.number} of ${id}` }
          : { kind: "unchanged", note: `round ${round.number} of ${id} is already recorded at its head` };
      }
    }
    return { kind: "unchanged", note: unchanged };
  } catch (error) {
    return { kind: "failed", note: `The review was published, but review.json could not record it: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}
