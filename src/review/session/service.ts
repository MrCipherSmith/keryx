import { existsSync } from "node:fs";
import path from "node:path";
import { verifyVisiblePullNumbers } from "../board-badge-read";
import { boardGraphql, projectGithubConnection, verifyGithubBindingUnchanged, type GithubConnection } from "../board-github";
import { readDeskReviewerProgress } from "../desk-reviewer-progress";
import { DeskRunStore, deskRunRoot, type Attempt } from "../desk-run-store";
import { finalizeSettledSessionAttempts } from "../session-progress-comment";
import type { DeskRun, DeskRunKey } from "../desk-run-types";
import type { SessionReviewSummary } from "./contract";
import { listReviewStates, type ReviewRecord } from "../review-state";
import { recordMatches, roundAttempts } from "../review-state-rows";

import { resumeManagedReviewRound } from "../review-state";
import type { ManagedReviewTarget } from "../review-state-id";

export { hasReadySoloReview, listReviewStates, resumeManagedReviewRound, stopManagedReviewRound } from "../review-state";
// The launch settings a host sends with a session review's turn, for the ACP server that receives and keeps them.
export { parseDeskReviewOptions, SESSION_REVIEW_HOSTED_ENV, SESSION_REVIEW_OPTIONS_ENV, type DeskReviewOptions } from "../desk-run-options";

export type SessionReviewAttempt = { key: DeskRunKey; run: DeskRun };
const MAX_ATTEMPTS = 10;

/** A previous owner keeps its round in that conversation's history. Only the current owner can show it active. */
export function savedSessionReviewSummaries(record: ReviewRecord, sessionId: string, key: DeskRunKey): SessionReviewSummary[] {
  if (!recordMatches(record, key.repo, key.repositoryId, key.viewer)) return [];
  const rounds = new Map(record.rounds.map(round => [round.number, round]));
  return roundAttempts(record).flatMap(attempt => {
    const round = rounds.get(attempt.round)!;
    if (round.sessionId !== sessionId && !round.sessions.some(owner => owner.id === sessionId)) return [];
    const historical = round.sessionId !== sessionId;
    const savedRound: SessionReviewSummary["savedRound"] = historical && attempt.state === "running"
      ? { ...attempt, state: "cancelled" } : attempt;
    return [{ id: attempt.id, sessionId, key, round: attempt.round, createdAt: attempt.createdAt,
      revision: { baseSha: attempt.baseSha, headSha: attempt.headSha }, savedRound }];
  });
}

/** Desktop's owning conversation may read its durable session rounds after verifying the repository, account and PRs. */
async function readVisibleSavedSessionReviews(cwd: string, sessionId: string,
  connection: () => Promise<GithubConnection>,
): Promise<SessionReviewSummary[]> {
  const { reviews } = await listReviewStates(cwd);
  const records = reviews.filter(record => record.rounds.some(round => round.sessionId === sessionId || round.sessions.some(owner => owner.id === sessionId)));
  if (!records.length) return [];
  const auth = await connection();
  const read = <T>(query: string, vars: Record<string, string | number>) => boardGraphql<T>(cwd, query, vars, auth);
  const repositories = new Map<string, ReviewRecord[]>();
  for (const record of records) {
    const repo = record.pr.repo.toLowerCase();
    const group = repositories.get(repo);
    if (group) group.push(record);
    else repositories.set(repo, [record]);
  }
  const groups = await Promise.all([...repositories].map(async ([repo, group]) => {
    try {
      const [owner, name] = repo.split("/") as [string, string];
      const identity = await read<{ viewer?: { login?: string }; repository?: { id?: string } }>(
        "query SessionReviewIdentity($owner:String!, $name:String!) { viewer { login } repository(owner:$owner,name:$name) { id } }", { owner, name });
      const repositoryId = identity.repository?.id;
      const viewer = identity.viewer?.login;
      if (!repositoryId || !viewer || (auth.login && auth.login.toLowerCase() !== viewer.toLowerCase())) return [];
      const key = { repo, repositoryId, viewer };
      const visible = await verifyVisiblePullNumbers(key, [...new Set(group.map(record => record.pr.number))], read);
      return group.flatMap(record => visible.has(record.pr.number)
        ? savedSessionReviewSummaries(record, sessionId, { ...key, repo: record.pr.repo, number: record.pr.number }) : []);
    } catch {
      return [];
    }
  }));
  verifyGithubBindingUnchanged(auth);
  return groups.flat();
}

/** Read both histories against one GitHub binding and reject a mid-read account switch. */
export async function readSessionReviewRecords(cwd: string, sessionId: string): Promise<{
  attempts: SessionReviewAttempt[];
  rounds: SessionReviewSummary[];
}> {
  let auth: Promise<GithubConnection> | undefined;
  const connection = () => auth ??= projectGithubConnection(cwd).then(async resolved => {
    if (resolved.login) return resolved;
    const { viewer } = await boardGraphql<{ viewer?: { login?: string } }>(cwd, "query { viewer { login } }", {}, resolved);
    if (!viewer?.login) throw new Error("access: The active GitHub account could not be identified.");
    return { ...resolved, login: viewer.login };
  });
  const [attempts, rounds] = await Promise.all([
    readVisibleSessionReviews(cwd, sessionId, false, connection),
    readVisibleSavedSessionReviews(cwd, sessionId, connection).catch(() => []),
  ]);
  if (auth && (attempts.length || rounds.length)) verifyGithubBindingUnchanged(await auth);
  return { attempts, rounds };
}

export function reviewBelongsToSession(cwd: string, sessionId: string, attemptId: string, storeRoot?: string): boolean {
  const store = new DeskRunStore(storeRoot, true);
  try {
    const attempt = store.byId(attemptId);
    return attempt?.cwd === cwd && attempt.run.sessionId === sessionId;
  } finally {
    store.close();
  }
}

/**
 * Session teardown must succeed even if its optional review registry is unavailable. The PR progress comment of each
 * draft it settles is finalized in the background (KER-18); the returned promise is for callers and tests that wait.
 */
export function settleSessionReviews(cwd: string, sessionId: string, activeTokens?: readonly string[],
  finalize: SettledSessionFinalizer = finalizeSettledSessionAttempts): Promise<void> {
  let settled: Attempt[] = [];
  let directory: (id: string) => string = () => "";
  try {
    if (!existsSync(path.join(deskRunRoot(), "runs.sqlite"))) return Promise.resolve();
    const store = new DeskRunStore();
    try {
      settled = store.settleSessionDrafts(cwd, sessionId, undefined, activeTokens);
      const root = store.root;
      directory = (id) => path.join(root, "attempts", id);
    } finally { store.close(); }
  } catch { /* Review tracking is best effort at turn and task completion. */ }
  if (!settled.length) return Promise.resolve();
  return finalize(settled, directory).then(() => undefined, () => undefined);
}

/**
 * An operator continued a managed review: its paused review.json round goes back to work and the session's settled
 * runs.sqlite draft for the range runs again, so Desktop stops showing the review as paused. Best effort and
 * independent: neither a failure nor a round another session owns is an error. The PR progress comment the settle
 * finalized as paused goes back to in progress (KER-18) in the background: the turn never waits on GitHub. Returns
 * what it resumed, and the comment update, for callers and tests.
 */
export async function resumeSessionReview(cwd: string, sessionId: string, target: ManagedReviewTarget, ownsSession: () => boolean,
  logError: (message: string) => void = () => undefined,
  mirror: SettledSessionFinalizer = finalizeSettledSessionAttempts): Promise<{ round: boolean; drafts: string[]; progress: Promise<void> }> {
  const failed = (what: string) => (error: unknown) => logError(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  let round = false;
  try { round = await resumeManagedReviewRound(cwd, sessionId, target, ownsSession); }
  catch (error) { failed("could not resume the session review round")(error); }
  let drafts: string[] = [];
  let resumed: Attempt[] = [];
  let directory: (id: string) => string = () => "";
  try {
    if (ownsSession() && existsSync(path.join(deskRunRoot(), "runs.sqlite"))) {
      const store = new DeskRunStore();
      try {
        drafts = store.resumeSessionDrafts(cwd, sessionId, { baseSha: target.baseSha, headSha: target.headSha });
        resumed = drafts.flatMap((id) => store.byId(id) ?? []);
        const root = store.root;
        directory = (id) => path.join(root, "attempts", id);
      } finally { store.close(); }
    }
  } catch (error) { failed("could not resume the session review draft")(error); }
  // A running attempt mirrors as `in_progress`; the same entry point finalizes the settled ones.
  const progress = resumed.length ? mirror(resumed, directory).then(() => undefined, () => undefined) : Promise.resolve();
  return { round, drafts, progress };
}

export type SettledSessionFinalizer = (attempts: Attempt[], directory: (attemptId: string) => string) => Promise<unknown>;

export async function readVisibleSessionReviews(cwd: string, sessionId: string, detailed = false,
  connection = () => projectGithubConnection(cwd),
): Promise<SessionReviewAttempt[]> {
  let store: DeskRunStore;
  try {
    store = new DeskRunStore(undefined, true);
  } catch {
    return [];
  }
  try {
    if (!store.hasSessionAttempts(cwd, sessionId)) return [];
    const auth = await connection();
    const read = <T>(query: string, vars: Record<string, string | number>) => boardGraphql<T>(cwd, query, vars, auth);
    const viewer = auth.login ?? (await read<{ viewer?: { login?: string } }>("query { viewer { login } }", {})).viewer?.login;
    if (!viewer) return [];
    const attempts = store.sessionAttempts(cwd, sessionId, viewer, MAX_ATTEMPTS);
    const repositories = new Map<string, SessionReviewAttempt[]>();
    for (const attempt of attempts) {
      const group = repositories.get(attempt.key.repositoryId) ?? [];
      group.push(attempt);
      repositories.set(attempt.key.repositoryId, group);
    }
    const visibleGroups = await Promise.all([...repositories.values()].map(async group => {
      try {
        const visible = await verifyVisiblePullNumbers(group[0]!.key, [...new Set(group.map(({ key }) => key.number))], read);
        return group.filter(({ key }) => visible.has(key.number));
      } catch {
        return [];
      }
    }));
    verifyGithubBindingUnchanged(auth);
    const visible = new Set(visibleGroups.flat());
    return attempts.filter(attempt => visible.has(attempt)).map(attempt => {
      if (!detailed || attempt.run.source !== "manual") return attempt;
      const { run, key } = attempt;
      const pending = run.state === "running" ? store.pendingQuestions(run.id) : [];
      const progress = readDeskReviewerProgress(store.directory(run.id), key, run, true);
      return { key, run: { ...run, pendingQuestions: pending, ...(progress && { reviewerProgress: progress }) } };
    });
  } finally {
    store.close();
  }
}
