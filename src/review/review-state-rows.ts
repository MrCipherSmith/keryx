// Desktop Review v3, stage 2 (minimal): the Reviews list reads the rounds of review.json beside the v2 attempts of
// runs.sqlite. A review started as a turn in a live session writes only review.json, so without this its round never
// reaches the list: a retry left the card on its old v2 state and no card showed in Running.
// Pure: the caller reads the records (`listReviewStates`) and the stored rows (`readReviewRows`).
import type { DeskRun, DeskRunState } from "./desk-run-types";
import type { ReviewRunUsage } from "./run-usage";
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
  return sameRepository && (record.viewer === null || record.viewer === viewer);
}

const sameRange = (a: { baseSha: string; headSha: string }, b: { baseSha: string; headSha: string }) =>
  a.baseSha === b.baseSha && a.headSha === b.headSha;

/**
 * One attempt per review.json round. A round over a range the stored attempts already hold joins that round (a retry
 * of the same revision); any other round is numbered after every round the Review already has, so v2 and v3 numbers
 * never collide on different ranges.
 */
export function roundAttempts(record: ReviewRecord, stored: readonly ReviewAttemptSummary[]): ReviewAttemptSummary[] {
  let highest = stored.reduce((max, attempt) => Math.max(max, attempt.round), 0);
  const assigned: Array<{ baseSha: string; headSha: string; round: number }> = [];
  return [...record.rounds].sort((a, b) => a.number - b.number).map(round => {
    const known = stored.find(attempt => sameRange(attempt, round)) ?? assigned.find(entry => sameRange(entry, round));
    const number = known ? known.round : ++highest;
    if (!known) assigned.push({ baseSha: round.baseSha, headSha: round.headSha, round: number });
    return roundAttempt(record, round, number);
  });
}

function roundAttempt(record: ReviewRecord, round: ReviewRound, number: number): ReviewAttemptSummary {
  const state = ROUND_ATTEMPT_STATE[round.state];
  const finished = state === "completed";
  const published = record.publications.some(publication => publication.round === round.number);
  return {
    ...(round.sessionId ? { sessionId: round.sessionId } : {}),
    id: `${record.id}#${round.number}`,
    round: number,
    previousRunId: null,
    state,
    source: "session",
    baseSha: round.baseSha,
    headSha: round.headSha,
    reviewed: finished ? { baseSha: round.baseSha, headSha: round.headSha } : null,
    coverage: null,
    findings: round.findings
      ? { blocker: round.findings.blocker, major: round.findings.major, minor: round.findings.minor, info: round.findings.info }
      : null,
    verdict: round.verdict,
    publication: published ? "published" : finished ? "pending" : null,
    decision: null,
    flowId: null,
    tokens: round.usage.tokens > 0 ? round.usage.tokens : null,
    // A question the session asks is shown by the session itself; review.json does not record it.
    awaitingAnswer: false,
    archived: false,
    createdAt: round.openedAt,
    finishedAt: finished || state === "cancelled" ? round.updatedAt : null,
  };
}

/**
 * A stored `session` attempt with what review.json alone records of its round: the verdict, the tokens, a publication,
 * and that the session resumed the round after the attempt was settled (a turn that ended before ingest).
 */
function joinSessionAttempt(stored: ReviewAttemptSummary, round: ReviewRound, attempt: ReviewAttemptSummary): ReviewAttemptSummary {
  const resumed = attempt.state === "running" && stored.state !== "running" && stored.finishedAt !== null && round.updatedAt > stored.finishedAt;
  return {
    ...stored,
    ...(stored.sessionId === undefined && attempt.sessionId !== undefined && { sessionId: attempt.sessionId }),
    ...(resumed && { state: "running" as const, finishedAt: null }),
    findings: stored.findings ?? attempt.findings,
    verdict: stored.verdict ?? attempt.verdict,
    tokens: stored.tokens ?? attempt.tokens,
    publication: attempt.publication === "published" ? "published" : stored.publication ?? attempt.publication,
  };
}

/**
 * The attempts of one PR as `desk-run status` lists them, each `session` attempt carrying what review.json alone
 * records of its round: the verdict the session set and the tokens it reported. The attempt is built from the package
 * (session-attempt.ts), which holds neither, so without this the card of a finished round shows no verdict and no usage.
 * A round of the attempt's own session wins over another session's round on the same range; then the latest one.
 */
export function withSessionRounds<T extends DeskRun>(runs: readonly T[], records: readonly ReviewRecord[]): T[] {
  const rounds = records.flatMap(record => record.rounds);
  if (!rounds.length) return [...runs];
  return runs.map(run => {
    if (run.source !== "session") return run;
    const matching = rounds.filter(round => sameRange(round, run)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const round = matching.filter(item => item.sessionId !== null && item.sessionId === run.sessionId).at(-1) ?? matching.at(-1);
    if (!round) return run;
    const verdict = run.result && run.result.verdict === null && round.verdict ? { result: { ...run.result, verdict: round.verdict } } : {};
    const usage = !run.usage && round.usage.tokens > 0 ? { usage: sessionUsage(round) } : {};
    return { ...run, ...verdict, ...usage };
  });
}

/** The one total a session reports with `keryx review state round --usage`: no split by agent, so it reads partial. */
function sessionUsage(round: ReviewRound): ReviewRunUsage {
  return {
    total: { totalTokens: round.usage.tokens, ...(round.usage.costUsd !== null && { cost: { amount: round.usage.costUsd, currency: "USD" } }) },
    coordinator: {},
    reviewers: [],
    partial: true,
  };
}

/**
 * The stored rows with the matching review.json rounds added: to the row of the same PR, or as a new row. Attempts
 * stay oldest first by creation time, so a round opened after the last v2 attempt is the Review's latest attempt.
 */
export function mergeReviewStateRows(rows: readonly ReviewRow[], records: readonly ReviewRecord[], repositoryId: string, viewer: string): ReviewRow[] {
  const byNumber = new Map(rows.map(row => [row.number, { ...row, attempts: [...row.attempts] }]));
  for (const record of records) {
    if (!record.rounds.length) continue;
    const existing = byNumber.get(record.pr.number);
    const row: ReviewRow = existing ?? {
      id: record.id,
      repositoryId,
      number: record.pr.number,
      viewer,
      closedAt: null,
      onHeadMove: record.onHeadMove,
      attempts: [],
    };
    const rounds = [...record.rounds].sort((a, b) => a.number - b.number);
    const joined = new Set<string>();
    for (const [index, attempt] of roundAttempts(record, row.attempts).entries()) {
      const round = rounds[index]!;
      // The round's package, once ingested, is registered as a `session` attempt of runs.sqlite (session-attempt.ts): the
      // same round, not a second attempt. That attempt holds the report and coverage; review.json holds the verdict and
      // the tokens. Oldest first on both sides, so a retry of the same range joins the attempt its own package made.
      const stored = row.attempts.find(candidate => candidate.source === "session" && !joined.has(candidate.id) && sameRange(candidate, round));
      if (!stored) {
        row.attempts.push(attempt);
        continue;
      }
      joined.add(stored.id);
      row.attempts[row.attempts.indexOf(stored)] = joinSessionAttempt(stored, round, attempt);
    }
    row.attempts.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (record.state === "closed" && row.closedAt === null) row.closedAt = record.updatedAt;
    byNumber.set(record.pr.number, row);
  }
  return [...byNumber.values()];
}
