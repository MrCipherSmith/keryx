// Desktop Review v3, stage 2 (minimal): the Reviews list reads the rounds of review.json beside the v2 attempts of
// runs.sqlite. A review started as a turn in a live session writes only review.json, so without this its round never
// reaches the list: a retry left the card on its old v2 state and no card showed in Running.
// Pure: the caller reads the records (`listReviewStates`) and the stored rows (`readReviewRows`).
import { sessionBudget, sessionRoundDeadline } from "./session-round-budget";
import { deskOptionsKey, readDeskOptionsJson } from "./desk-run-options";
import type { DeskRunState } from "./desk-run-types";
import type { ReviewAttemptSummary, ReviewRow } from "./review-entity";
import type { ReviewRecord, ReviewRound, RoundState } from "./review-state";

/** A round still planning, dispatching or reconciling is a running attempt; `paused` stopped; `ready` finished. */
const ROUND_ATTEMPT_STATE: Readonly<Record<RoundState, DeskRunState>> = {
  planning: "running",
  dispatching: "running",
  reconciling: "running",
  paused: "cancelled",
  ready: "completed",
};

/** Whether a review.json record belongs to this repository and viewer. */
export function recordMatches(record: ReviewRecord, repo: string, repositoryId: string, viewer: string): boolean {
  const sameRepository = record.pr.repositoryId ? record.pr.repositoryId === repositoryId : record.pr.repo.toLowerCase() === repo.toLowerCase();
  return sameRepository && (record.viewer === null || record.viewer.toLowerCase() === viewer.toLowerCase());
}

const sameRange = (a: { baseSha: string; headSha: string }, b: { baseSha: string; headSha: string }) =>
  a.baseSha === b.baseSha && a.headSha === b.headSha;

/** Session attempt IDs always identify the round in review.json, regardless of its position in the merged history. */
export function roundAttempts(record: ReviewRecord): ReviewAttemptSummary[] {
  const rounds = [...record.rounds].sort((a, b) => a.number - b.number);
  return rounds.map(round => roundAttempt(record, round, round === rounds.at(-1) && record.state !== "closed"));
}

function roundAttempt(record: ReviewRecord, round: ReviewRound, current: boolean): ReviewAttemptSummary {
  const budget = sessionBudget(round.settingsKey);
  const deadline = sessionRoundDeadline(round.openedAt, budget, round.deadline);
  const elapsed = ROUND_ATTEMPT_STATE[round.state] === "running" && deadline !== undefined && deadline <= Date.now();
  const state = elapsed ? "budget" : !current && ROUND_ATTEMPT_STATE[round.state] === "running" ? "cancelled" : ROUND_ATTEMPT_STATE[round.state];
  const finished = state === "completed";
  const published = record.publications.some(publication => publication.round === round.number);
  const settings = savedReviewSettings(round.settingsKey);
  const assignments = round.plan?.assignments;
  const partial = settings?.orchestrator === false || (assignments && assignments.done < assignments.total);
  return {
    ...(budget && { sessionBudget: budget }),
    ...(elapsed && { sessionTimeExpired: true }),
    ...(round.deadline && { sessionDeadline: round.deadline }),
    ...(round.sessionId ? { sessionId: round.sessionId } : {}),
    savedRound: round.number,
    ...(settings && { settings }),
    ...(round.usage.costUsd !== null && { costUsd: round.usage.costUsd }),
    ...(assignments && { assignments }),
    id: `${record.id}#${round.number}`,
    round: round.number,
    previousRunId: round.previousRound === null ? null : `${record.id}#${round.previousRound}`,
    state,
    source: "session",
    baseSha: round.baseSha,
    headSha: round.headSha,
    reviewed: finished ? { baseSha: round.baseSha, headSha: round.headSha } : null,
    coverage: finished && partial ? "partial" : null,
    findings: round.findings
      ? { blocker: round.findings.blocker, major: round.findings.major, minor: round.findings.minor, info: round.findings.info }
      : null,
    verdict: round.verdict,
    publication: published ? "published" : finished ? "pending" : null,
    decision: null,
    flowId: null,
    tokens: round.usage.tokens > 0 || round.usage.costUsd !== null ? round.usage.tokens : null,
    // A question the session asks is shown by the session itself; review.json does not record it.
    awaitingAnswer: false,
    archived: false,
    createdAt: round.openedAt,
    finishedAt: elapsed ? new Date(deadline).toISOString() : finished || state === "cancelled" ? round.updatedAt : null,
  };
}

/** Historical labels and malformed settings have no structured settings to display. */
export function savedReviewSettings(key: string | null) {
  if (!key) return;
  try { return readDeskOptionsJson(key); }
  catch { return; }
}

/** Both stores number rounds independently. Number their combined history by opening time. A retry on the same
 * range can join the adjacent round from the other store; distinct rounds from one store always remain distinct. */
function chronologicalRounds(stored: readonly ReviewAttemptSummary[], session: readonly ReviewAttemptSummary[]): ReviewAttemptSummary[] {
  const workers = new Map<number, ReviewAttemptSummary[]>();
  for (const attempt of stored) {
    const group = workers.get(attempt.round);
    if (group) group.push(attempt);
    else workers.set(attempt.round, [attempt]);
  }
  const groups = [
    ...[...workers.values()].map(attempts => ({ attempts, session: false })),
    ...session.map(attempt => ({ attempts: [attempt], session: true })),
  ].sort((a, b) => a.attempts[0]!.createdAt.localeCompare(b.attempts[0]!.createdAt) || a.attempts[0]!.round - b.attempts[0]!.round);

  let number = 0;
  let unpaired: typeof groups[number] | undefined;
  const output: ReviewAttemptSummary[] = [];
  for (const group of groups) {
    const first = group.attempts[0]!;
    const prior = unpaired?.attempts[0];
    if (unpaired && prior && unpaired.session !== group.session && sameRange(prior, first) &&
        (!prior.settings || !first.settings || deskOptionsKey(prior.settings) === deskOptionsKey(first.settings))) {
      unpaired = undefined;
    } else {
      number = Math.max(number + 1, first.round);
      unpaired = group;
    }
    for (const attempt of group.attempts) output.push({ ...attempt, round: number });
  }
  return output.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The stored rows with their project's matching review.json rounds added. */
export function mergeReviewStateRows(rows: readonly ReviewRow[], records: readonly ReviewRecord[], repositoryId: string, viewer: string): ReviewRow[] {
  const byNumber = new Map(rows.map(row => [row.number, row]));
  const recordsByPr = new Map<number, ReviewRecord[]>();
  for (const record of records) {
    if (!record.rounds.length) continue;
    const group = recordsByPr.get(record.pr.number);
    if (group) group.push(record);
    else recordsByPr.set(record.pr.number, [record]);
  }
  for (const [number, group] of recordsByPr) {
    const first = group[0]!;
    const row = byNumber.get(number) ?? {
      id: first.id, repositoryId, number, viewer, closedAt: null, onHeadMove: first.onHeadMove, attempts: [],
    };
    const attempts = chronologicalRounds(row.attempts, group.flatMap(roundAttempts));
    // A round started after a local close reopens the Review.
    const lastStart = attempts[attempts.length - 1]!.createdAt;
    const closed = group.find(record => record.state === "closed" && record.updatedAt >= lastStart);
    byNumber.set(number, { ...row, attempts, closedAt: row.closedAt ?? closed?.updatedAt ?? null });
  }
  return [...byNumber.values()];
}
