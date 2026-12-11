// The composition root that lets `keryx serve` remove leftover review checkouts once a day.
//
// The job (`../scheduler/review-checkouts-job.ts`) knows nothing about serve, git or what a checkout is. This file
// connects it the way `serve-research-sync.ts` connects the daily sync: the project roots to look in, the removal
// `keryx review checkouts --remove` performs as the sweep, and serve's notice line as the place a result is reported.
// The removal runs in this process and nothing it does can throw out of the tick.

import path from "node:path";
import { deskRunRoot } from "../review/desk-run-store";
import { findLeftoverCheckouts, removeLeftoverCheckouts } from "../review/package-checkouts";
import {
  reviewCheckoutsEntryPath, runReviewCheckoutsPass,
  type ReviewCheckoutsEntry, type ReviewCheckoutsJobDeps, type ReviewCheckoutsReport, type ReviewCheckoutsSweep,
} from "../scheduler/review-checkouts-job";
import { runGit } from "../worktree/git";
import { serveDigestRoots } from "./serve-digest";

/**
 * True when the project's daily entry is NOT tracked by git, so it was made on this machine by `--schedule daily`
 * and not shipped inside a clone. `git ls-files --error-unmatch` exits 1 for an untracked path; every other outcome
 * (tracked, not a repository, git missing) counts as not trusted and the project is skipped.
 */
export async function reviewCheckoutsEntryUntracked(root: string): Promise<boolean> {
  const listed = await runGit(root, ["ls-files", "--error-unmatch", "--", reviewCheckoutsEntryPath(root)]).catch(() => undefined);
  return listed !== undefined && listed.code === 1;
}

/** What a scheduled pass removes: closed rounds' checkouts, attempt copies, and rounds idle past the entry's limit. */
export async function sweepReviewCheckouts(
  root: string, entry: ReviewCheckoutsEntry, attemptsRoot: string = path.join(deskRunRoot(), "attempts"), signal?: AbortSignal,
): Promise<ReviewCheckoutsSweep> {
  const found = await findLeftoverCheckouts(root, attemptsRoot);
  const result = await removeLeftoverCheckouts(root, found, { attemptsRoot, openIdleDays: entry.idleDays, signal });
  return { removed: result.removed.length, kept: result.kept.length, failed: result.failed.length };
}

/** The day only changes once in 24 hours: a few minutes between looks is plenty, and the first look is immediate. */
export const SERVE_REVIEW_CHECKOUTS_EVERY_MS = 5 * 60_000;

export interface ServeReviewCheckoutsOptions {
  readonly cwd?: string;
  readonly onNotice?: (message: string) => void;
  /** Test seams. Defaults: the real roots, the real removal, the git check of the entry. */
  readonly roots?: () => readonly string[];
  readonly sweep?: ReviewCheckoutsJobDeps["sweep"];
  readonly entryTrusted?: ReviewCheckoutsJobDeps["entryTrusted"];
  readonly deadlineMs?: number;
  readonly now?: () => Date;
  readonly everyMs?: number;
  readonly arm?: (tick: () => void, everyMs: number) => () => void;
}

export interface ServeReviewCheckouts {
  /** One pass over every project that opted in. Resolves when it is done; never rejects. */
  tick(): Promise<ReviewCheckoutsReport[]>;
  start(): void;
  /** Stop ticking, cut a pass in progress short after the checkout it is on, and wait for it. */
  stop(): Promise<void>;
}

export function createServeReviewCheckouts(options: ServeReviewCheckoutsOptions = {}): ServeReviewCheckouts {
  const everyMs = options.everyMs ?? SERVE_REVIEW_CHECKOUTS_EVERY_MS;
  let stopTimer: (() => void) | undefined;
  let running: Promise<ReviewCheckoutsReport[]> | undefined;
  // Aborted by `stop`: removing one checkout with its dependencies takes minutes, and a stop must not wait for all.
  const stopping = new AbortController();
  // A serve that finds the day's pass claimed says so once per project and day: the pass looks again every few minutes.
  const announced = new Set<string>();
  const announceWaiting = (reports: ReviewCheckoutsReport[]): void => {
    for (const report of reports) {
      const key = `${report.root}\0${report.day}`;
      if (report.action !== "waiting" || announced.has(key)) continue;
      announced.add(key);
      options.onNotice?.(`review checkouts of ${report.root}: today's pass is already claimed by another serve`);
    }
  };

  const pass = (): Promise<ReviewCheckoutsReport[]> =>
    runReviewCheckoutsPass({
      roots: options.roots ?? (() => serveDigestRoots(options.cwd)),
      sweep: options.sweep ?? ((root, entry, signal) => sweepReviewCheckouts(root, entry, undefined, signal)),
      signal: stopping.signal,
      entryTrusted: options.entryTrusted ?? reviewCheckoutsEntryUntracked,
      ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.onNotice !== undefined ? { onNotice: options.onNotice } : {}),
    });

  const job: ServeReviewCheckouts = {
    tick(): Promise<ReviewCheckoutsReport[]> {
      // One pass at a time: a slow removal must not be started twice by the next interval.
      if (running !== undefined) return running;
      const current = pass()
        .then((reports) => {
          announceWaiting(reports);
          return reports;
        })
        .catch((): ReviewCheckoutsReport[] => [])
        .finally(() => {
          running = undefined;
        });
      running = current;
      return current;
    },
    start(): void {
      if (stopTimer !== undefined) return;
      const tick = (): void => {
        void job.tick();
      };
      stopTimer =
        options.arm?.(tick, everyMs) ??
        ((): (() => void) => {
          const timer = setInterval(tick, everyMs);
          timer.unref?.();
          return () => clearInterval(timer);
        })();
      tick();
    },
    async stop(): Promise<void> {
      stopTimer?.();
      stopTimer = undefined;
      stopping.abort();
      if (running !== undefined) await running.catch(() => undefined);
    },
  };
  return job;
}
