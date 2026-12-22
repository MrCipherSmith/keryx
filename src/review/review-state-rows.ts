// Desktop Review v3, stage 2 (minimal): the Reviews list reads the rounds of review.json beside the v2 attempts of
// runs.sqlite. A review started as a turn in a live session writes only review.json, so without this its round never
// reaches the list: a retry left the card on its old v2 state and no card showed in Running.
// Pure: the caller reads the records (`listReviewStates`) and the stored rows (`readReviewRows`).
import { sessionBudget, sessionRoundDeadline } from "./session-round-budget";
import { deskOptionsKey, readDeskOptionsJson } from "./desk-run-options";
import type { DeskRun, DeskRunState } from "./desk-run-types";
import type { ReviewRunUsage } from "./run-usage";
import type { ReviewAttemptSummary, ReviewRow } from "./review-entity";
import { lastPassOf, passesOf, roundClosure, type ReviewRecord, type ReviewRound, type RoundState } from "./review-state";

/**
 * A round still planning, dispatching or reconciling is a running attempt; `paused` stopped; `ready` finished;
 * `abandoned` (replaced by a fresh round) is a finished attempt nobody resumes.
 */
const ROUND_ATTEMPT_STATE: Readonly<Record<RoundState, DeskRunState>> = {
  planning: "running",
  dispatching: "running",
  reconciling: "running",
  paused: "cancelled",
  ready: "completed",
  abandoned: "cancelled",
};

const ABANDONED_REASON = "Replaced by a fresh round of this review.";

/** Why an abandoned round ended: the operator decision that ended it, else a fresh round that replaced it. */
function abandonedReason(round: ReviewRound): string {
  const reason = round.abandonedReason?.trim();
  return reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? "" : "."}` : ABANDONED_REASON;
}

/** Whether a review.json record belongs to this repository and viewer. */
export function recordMatches(record: ReviewRecord, repo: string, repositoryId: string, viewer: string): boolean {
  const sameRepository = record.pr.repositoryId ? record.pr.repositoryId === repositoryId : record.pr.repo.toLowerCase() === repo.toLowerCase();
  return sameRepository && (record.viewer === null || record.viewer.toLowerCase() === viewer.toLowerCase());
}

const sameRange = (a: { baseSha: string; headSha: string }, b: { baseSha: string; headSha: string }) =>
  a.baseSha === b.baseSha && a.headSha === b.headSha;

/**
 * The number review.json gives the round of `repo`#`number` on `head`, or undefined when it records none. A round
 * opened there (`keryx review state open`) is numbered whether or not the earlier rounds' packages still exist, so it
 * is the floor for the number a new package records.
 */
export function savedRoundNumber(records: readonly ReviewRecord[], repo: string, number: number, head: string): number | undefined {
  return savedRoundPass(records, repo, number, head)?.round;
}

/**
 * {@link savedRoundNumber} with the pass (flow 566): the highest round that reviews `head` in one of its passes, and the
 * latest such pass. A round recorded before passes is one pass on its own head.
 */
export function savedRoundPass(records: readonly ReviewRecord[], repo: string, number: number, head: string): { round: number; pass: number } | undefined {
  const wanted = head.toLowerCase();
  let found: { round: number; pass: number } | undefined;
  for (const round of records.filter(record => record.pr.number === number && record.pr.repo.toLowerCase() === repo.toLowerCase()).flatMap(record => record.rounds)) {
    const pass = passesOf(round).filter(item => item.headSha.toLowerCase() === wanted).at(-1);
    if (pass && (found === undefined || round.number > found.round)) found = { round: round.number, pass: pass.number };
  }
  return found;
}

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
  // A round is closed by its publication or by a skipped publication (flow 566, D-C1): both end the round's offer.
  const closure = roundClosure(record, round.number);
  // The attempt is the round's current pass (flow 566, R1): its number and its package's round.json mode, as review.json
  // records them; a round written before passes reads as pass 1 with no mode.
  const pass = lastPassOf(round);
  const settings = savedReviewSettings(round.settingsKey);
  const assignments = round.plan?.assignments;
  const partial = settings?.orchestrator === false || (assignments && assignments.done < assignments.total);
  return {
    ...(budget && { sessionBudget: budget }),
    ...(elapsed && { sessionTimeExpired: true }),
    ...(round.state === "abandoned" && { reason: abandonedReason(round) }),
    ...(round.deadline && { sessionDeadline: round.deadline }),
    ...(round.sessionId ? { sessionId: round.sessionId } : {}),
    savedRound: round.number,
    pass: pass.number,
    ...(pass.mode && { passMode: pass.mode }),
    ...(round.prRound !== undefined && { prRound: round.prRound }),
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
    publication: closure ? closure.kind : finished ? "pending" : null,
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

/**
 * A round's package, once ingested, is registered as a `session` attempt of runs.sqlite (session-attempt.ts): the same
 * round, not a second attempt. That attempt holds the report and coverage; review.json holds the verdict and the
 * tokens. Each round joins the stored `session` attempt of its range, oldest first on both sides, so a retry of the
 * same range joins the attempt its own package made; a round with no such attempt stays an attempt of its own.
 */
function joinSessionAttempts(stored: readonly ReviewAttemptSummary[], records: readonly ReviewRecord[]): { stored: ReviewAttemptSummary[]; session: ReviewAttemptSummary[] } {
  const output = [...stored];
  const session: ReviewAttemptSummary[] = [];
  const taken = new Set<string>();
  for (const record of records) {
    const rounds = [...record.rounds].sort((a, b) => a.number - b.number);
    for (const [index, attempt] of roundAttempts(record).entries()) {
      const at = output.findIndex(candidate => candidate.source === "session" && !taken.has(candidate.id) && sameRange(candidate, attempt));
      if (at < 0) {
        session.push(attempt);
        continue;
      }
      taken.add(output[at]!.id);
      output[at] = joinSessionAttempt(output[at]!, rounds[index]!, attempt);
    }
  }
  return { stored: output, session };
}

/**
 * A stored `session` attempt with what review.json alone records of its round: the verdict, the tokens, a publication,
 * and that the session resumed the round after the attempt was settled (a turn that ended before ingest).
 */
function joinSessionAttempt(stored: ReviewAttemptSummary, round: ReviewRound, attempt: ReviewAttemptSummary): ReviewAttemptSummary {
  // A replaced round is finished whatever its stored draft says: never running, interrupted or resumable.
  // The package's PR round: the stored attempt's own (its row took it from round.json), else the one review.json recorded.
  const prRound = stored.prRound ?? attempt.prRound;
  const pr = prRound === undefined ? {} : { prRound };
  if (round.state === "abandoned" && !(stored.state === "completed" && stored.reviewed !== null)) {
    return { ...stored, ...pr, state: "cancelled", reason: abandonedReason(round), finishedAt: stored.finishedAt ?? attempt.finishedAt, awaitingAnswer: false };
  }
  const resumed = attempt.state === "running" && stored.state !== "running" && stored.finishedAt !== null && round.updatedAt > stored.finishedAt;
  return {
    ...stored,
    ...pr,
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
    const joined = joinSessionAttempts(row.attempts, group);
    const attempts = chronologicalRounds(joined.stored, joined.session);
    // A round started after a local close reopens the Review.
    const lastStart = attempts[attempts.length - 1]!.createdAt;
    const closed = group.find(record => record.state === "closed" && record.updatedAt >= lastStart);
    byNumber.set(number, { ...row, attempts, closedAt: row.closedAt ?? closed?.updatedAt ?? null });
  }
  return [...byNumber.values()];
}
