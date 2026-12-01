import path from "node:path";
import { readConfigFile } from "../lib/config-dir";
import { withFileLock, writeFileAtomic } from "../lib/fs";
import { redactSensitiveText } from "../security/service";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { boardGraphql, projectGithubConnection, verifyGithubBindingUnchanged, type GithubConnection } from "../review/board-github";
import { readVisibleSavedSessionReviews, readVisibleSessionReviews, reviewBelongsToSession, type SessionReviewAttempt } from "../review/session/service";
import { SESSION_REVIEW_REQUEST_LIMIT, type SessionReviewSummary } from "./session-reviews-contract";

export { readVisibleSessionReviews };
const MAX_REPORT = 12_000;
const MAX_REVIEWERS = 32;
const ATTEMPT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function receiptPath(sessionDir: string, attemptId: string) {
  return ATTEMPT_ID.test(attemptId) ? path.join(sessionDir, `review-request-${attemptId}.txt`) : undefined;
}

export async function recordSessionReviewRequest(cwd: string, sessionId: string, sessionDir: string, attemptId: string, text: string,
  storeRoot?: string,
): Promise<string | null> {
  const receipt = receiptPath(sessionDir, attemptId);
  if (!receipt || !text.trim() || text.length > SESSION_REVIEW_REQUEST_LIMIT) return null;
  if (!reviewBelongsToSession(cwd, sessionId, attemptId, storeRoot)) return null;
  return withFileLock(receipt + ".lock", async () => {
    const previous = readConfigFile(receipt);
    if (previous.ok) return previous.text;
    const safe = redactSensitiveText(text);
    await writeFileAtomic(receipt, safe, { mode: 0o600 });
    return safe;
  });
}

export function sessionReviewSummaries(attempts: readonly SessionReviewAttempt[], sessionId: string, sessionDir?: string): SessionReviewSummary[] {
  return attempts.map(({ key, run }) => {
    const receipt = sessionDir && receiptPath(sessionDir, run.id);
    const stored = receipt ? readConfigFile(receipt) : undefined;
    return {
      id: run.id,
      sessionId,
      key,
      revision: { baseSha: run.baseSha, headSha: run.headSha },
      ...(run.round !== undefined && { round: run.round }),
      ...(run.createdAt && { createdAt: run.createdAt }),
      ...(stored?.ok && { prompt: stored.text.slice(0, SESSION_REVIEW_REQUEST_LIMIT) }),
    };
  });
}

export async function readSessionReviewSummaries(cwd: string, sessionId: string, sessionDir: string): Promise<SessionReviewSummary[]> {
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
  return [...sessionReviewSummaries(attempts, sessionId, sessionDir), ...rounds]
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || (b.round ?? 0) - (a.round ?? 0)).slice(0, 10);
}

export function sessionReviewsTool(read: () => Promise<SessionReviewAttempt[]>): InteractiveTool {
  return {
    definition: {
      name: "session_reviews",
      description: "Read current PR review status, reviewer progress, pending questions and results for this conversation. Use it when the user asks about a review launched from this chat or the Desktop PR board. Use progress.planned, finished and completed for assignment totals. The activity and plan lists may be partial.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      risk: "read",
    },
    invoke: async () => {
      try {
        const attempts = await read();
        const output = attempts.map(({ key, run }, index) => ({
          pullRequest: `https://github.com/${key.repo}/pull/${key.number}`,
          title: run.pullRequestTitle,
          baseSha: run.baseSha,
          headSha: run.headSha,
          state: run.state,
          phase: run.phase,
          reason: run.reason,
          publication: run.publication,
          plan: run.reviewerProgress?.planSummary,
          settings: run.options,
          progress: run.reviewerProgress && {
            planned: run.reviewerProgress.planned,
            finished: run.reviewerProgress.finished,
            completed: run.reviewerProgress.completed ?? null,
            wave: run.reviewerProgress.wave,
            activityTruncated: run.reviewerProgress.sessions.length > MAX_REVIEWERS,
            activity: run.reviewerProgress.sessions.slice(0, MAX_REVIEWERS)
              .map(({ reviewer, state, outcomeReason }) => ({ reviewer, state, outcomeReason })),
          },
          pendingQuestions: run.pendingQuestions?.map(({ reviewer, question }) => ({ reviewer, question })),
          result: run.result && {
            ...run.result,
            report: index === 0 ? run.result.report.slice(0, MAX_REPORT) : undefined,
            reportTruncated: index !== 0 || run.result.reportDeferred || run.result.report.length > MAX_REPORT,
          },
        }));
        return { output: JSON.stringify(output), isError: false, untrusted: true };
      } catch {
        return { output: "Review status is unavailable for this project's current GitHub account.", isError: true };
      }
    },
  };
}
