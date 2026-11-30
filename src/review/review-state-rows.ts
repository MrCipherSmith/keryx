// Desktop Review v3, stage 2 (minimal): the Reviews list reads the rounds of review.json beside the v2 attempts of
// runs.sqlite. A review started as a turn in a live session writes only review.json, so without this its round never
// reaches the list: a retry left the card on its old v2 state and no card showed in Running.
// Pure: the caller reads the records (`listReviewStates`) and the stored rows (`readReviewRows`).
import { readDeskOptionsJson } from "./desk-run-options";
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
  return sameRepository && (record.viewer === null || record.viewer === viewer);
}

const sameRange = (a: { baseSha: string; headSha: string }, b: { baseSha: string; headSha: string }) =>
  a.baseSha === b.baseSha && a.headSha === b.headSha;

/**
 * A stored range can supply one matching number to a session round. Distinct rounds in the
 * durable record stay distinct even when a settings change leaves both SHAs unchanged.
 */
export function roundAttempts(record: ReviewRecord, stored: readonly ReviewAttemptSummary[]): ReviewAttemptSummary[] {
  let highest = stored.reduce((max, attempt) => Math.max(max, attempt.round), 0);
  let previous = 0;
  return [...record.rounds].sort((a, b) => a.number - b.number).map(round => {
    const matches = stored.filter(attempt => sameRange(attempt, round) && attempt.round > previous);
    const known = matches.find(attempt => attempt.round === round.number) ?? matches[0];
    const number = known?.round ?? Math.max(round.number, highest + 1);
    highest = Math.max(highest, number);
    previous = number;
    return roundAttempt(record, round, number);
  });
}

/** A Desktop launch stores its normalized options as JSON. Older custom keys were plain labels. */
function sessionBudget(settingsKey: string | null): ReviewAttemptSummary["sessionBudget"] {
  if (!settingsKey?.trimStart().startsWith("{")) return {};
  try {
    const { maxMinutes, maxTokens } = readDeskOptionsJson(settingsKey);
    return { ...(maxMinutes !== undefined && { maxMinutes }), ...(maxTokens !== undefined && { maxTokens }) };
  } catch { return undefined; }
}

function roundAttempt(record: ReviewRecord, round: ReviewRound, number: number): ReviewAttemptSummary {
  const state = ROUND_ATTEMPT_STATE[round.state];
  const finished = state === "completed";
  const budget = sessionBudget(round.settingsKey);
  const published = record.publications.some(publication => publication.round === round.number);
  return {
    ...(budget && { sessionBudget: budget }),
    ...(round.deadline && { sessionDeadline: round.deadline }),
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
    row.attempts.push(...roundAttempts(record, row.attempts));
    row.attempts.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // A closed record closes the Review only while nothing started after it: an update round run elsewhere (a v2 attempt
    // on the moved head) reopens it, and the card must follow that attempt, not read Closed beside it.
    const reopened = row.attempts.some(attempt => attempt.createdAt > record.updatedAt);
    if (record.state === "closed" && row.closedAt === null && !reopened) row.closedAt = record.updatedAt;
    byNumber.set(record.pr.number, row);
  }
  return [...byNumber.values()];
}
