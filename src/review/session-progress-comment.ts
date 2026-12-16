/**
 * KER-18 for reviews an agent session runs (Attempt `source: "session"`).
 *
 * A Desktop desk worker ticks and finalizes the PR progress comment from its own loop
 * (`desk-run-service.ts`). A session review has no such worker: the agent runs `keryx review …`
 * commands in its shell, and the run's state changes in the Desktop store from those commands and
 * from the session host (a turn that ends before ingest settles the draft as `partial`). This module
 * mirrors that state onto the comment `review start` posted:
 *
 * - a running attempt ticks `in_progress` with the stage a review command reached;
 * - an attempt that ended (completed, partial, failed, cancelled) finalizes with that status.
 *
 * It only updates a comment that exists (`updateOnly`), never one a newer round owns
 * (`onlyOwnReview`), and throttles through the stored state because each command is its own process.
 * Every entry point soft-fails: the review and the session never wait on GitHub.
 */

import path from "node:path";
import { readJsonFileOr } from "../lib/json";
import type { DeskRun, DeskRunKey } from "./desk-run-types";
import {
  DEFAULT_PROGRESS_COMMENT_INTERVAL_MS,
  createProjectProgressGhPort,
  ensurePrProgressComment,
  findingsFromCounts,
  progressStatusFromDeskFinish,
  type ProgressCommentResult,
  type ProgressGitHubPort,
} from "./pr-progress-comment";
import type { ManagedReviewManifest } from "./types";

export type SessionProgressAttempt = {
  /** The project the Attempt is recorded under: where `review start` kept the comment state. */
  cwd: string;
  key: DeskRunKey;
  run: DeskRun;
  /** A package directory holding the round's `manifest.json` (the session package or the Attempt's copy). */
  packageDir: string;
};

export type SessionProgressOptions = {
  port?: ProgressGitHubPort;
  now?: () => string;
  intervalMs?: number;
};

/** The stage line of an ended session attempt: its phase and, when it has one, the reason. */
export function sessionTerminalStage(run: Pick<DeskRun, "phase" | "reason" | "state">): string {
  const phase = run.phase?.trim() || run.state;
  const reason = run.reason?.trim();
  return reason ? `${phase}: ${reason}` : phase;
}

async function packageReviewId(packageDir: string): Promise<string | undefined> {
  const manifest = await readJsonFileOr<ManagedReviewManifest | undefined>(path.join(packageDir, "manifest.json"), undefined);
  const id = manifest?.reviewId;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
}

/**
 * Mirror one session attempt onto the PR progress comment: `in_progress` with `stageLabel`
 * (default: the run's phase) while it runs, its terminal status once it ended.
 */
export async function mirrorSessionAttemptProgress(
  attempt: SessionProgressAttempt,
  stageLabel?: string,
  options: SessionProgressOptions = {},
): Promise<ProgressCommentResult> {
  try {
    if (attempt.run.source !== "session") return { ok: false, reason: "not a session review" };
    const reviewId = await packageReviewId(attempt.packageDir);
    if (reviewId === undefined) return { ok: false, reason: "the review package has no readable review id" };
    if (Bun.which("gh") === null && options.port === undefined) return { ok: false, reason: "gh is not installed" };
    const port = options.port ?? (await createProjectProgressGhPort(attempt.cwd));
    const running = attempt.run.state === "running";
    const status = running ? "in_progress" : progressStatusFromDeskFinish(attempt.run.state);
    const stage = running ? stageLabel?.trim() || attempt.run.phase || "in progress" : sessionTerminalStage(attempt.run);
    const findings = running ? [] : findingsFromCounts(attempt.run.result?.findings);
    return await ensurePrProgressComment({
      cwd: attempt.cwd,
      repo: attempt.key.repo,
      number: attempt.key.number,
      port,
      ...(options.now === undefined ? {} : { now: options.now }),
      updateOnly: true,
      onlyOwnReview: true,
      persistentThrottleMs: options.intervalMs ?? DEFAULT_PROGRESS_COMMENT_INTERVAL_MS,
      snapshot: {
        status,
        stageLabel: stage,
        findings,
        reviewId,
        ...(/^[0-9a-f]{40}$/i.test(attempt.run.headSha) ? { headSha: attempt.run.headSha } : {}),
      },
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Finalize the comments of session attempts the store just settled (a turn that ended before
 * ingest, an owner process that is gone). Each attempt's package copy sits in its directory.
 */
export async function finalizeSettledSessionAttempts(
  attempts: ReadonlyArray<{ cwd: string; key: DeskRunKey; run: DeskRun }>,
  directory: (attemptId: string) => string,
  options: SessionProgressOptions = {},
): Promise<ProgressCommentResult[]> {
  const results: ProgressCommentResult[] = [];
  for (const attempt of attempts) {
    results.push(await mirrorSessionAttemptProgress({ ...attempt, packageDir: path.join(directory(attempt.run.id), "package") }, undefined, options));
  }
  return results;
}

/**
 * After a review command on a session package: mirror the package's Attempt (looked up in the
 * Desktop store) with the stage the command reached. Silent when the package is no session review.
 */
export async function mirrorSessionPackageProgress(
  packageDir: string,
  stageLabel: string,
  options: SessionProgressOptions & { storeRoot?: string } = {},
): Promise<ProgressCommentResult> {
  try {
    const { readSessionAttempt } = await import("./session-attempt");
    const record = await readSessionAttempt(packageDir);
    if (record === undefined) return { ok: false, reason: "not a session review package" };
    const { DeskRunStore } = await import("./desk-run-store");
    let store: InstanceType<typeof DeskRunStore>;
    try {
      store = new DeskRunStore(options.storeRoot, true);
    } catch {
      return { ok: false, reason: "the Desktop review store is unavailable" };
    }
    let attempt: ReturnType<typeof store.byId>;
    try {
      attempt = store.byId(record.attemptId);
    } finally {
      store.close();
    }
    if (attempt === undefined) return { ok: false, reason: "the session attempt is not in the Desktop review store" };
    return await mirrorSessionAttemptProgress({ cwd: attempt.cwd, key: attempt.key, run: attempt.run, packageDir }, stageLabel, options);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
