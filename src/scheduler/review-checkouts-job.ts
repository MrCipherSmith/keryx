// The daily removal of the scratch checkouts review rounds left behind, run by `keryx serve`.
//
// The same shape as the daily research sync beside it: a job, not a stored schedule. It has no time of day, no agent
// and no spend. A project turns it on with `keryx review checkouts --schedule daily`, which writes ONE small entry
// file; a running `keryx serve` checks the entry, and when the UTC day has not had a pass yet it runs one, in this
// process. `--unschedule` removes the entry and the state.
//
// Exactly once per UTC day, across restarts and across two serve processes: the day is claimed by an exclusive file
// creation before the pass starts. A day whose pass failed is not retried until tomorrow; the reason is in
// `last.json` and in serve's notice line. Nothing here throws out of the tick.
//
// Two ways a pass ends without a result, and what follows:
// - serve is stopped while it runs (`signal`): the pass ends after the checkout it is on, the claim is given back,
//   and the next serve the same day runs the rest;
// - the process dies: the claim stays with no result. A later serve that finds the claimant's process gone runs
//   the day's pass again, once (a second exclusive file), so a pass that kills its process cannot loop. A process
//   id only means something on the machine that gave it, so the claim names its machine and only a serve on that
//   machine may conclude the claimant is gone: a project directory shared with another machine or a container is
//   never swept twice at once.
//
// The entry is only believed when git does not track it (`entryTrusted`, injected): a cloned repository can commit
// its own entry, and serve must not delete what the operator never asked it to. What a pass removes is the injected
// `sweep`; this file touches git in no way and starts no process.

import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { isNotFound, pathExists, writeFileAtomic } from "../lib/fs";

export function reviewCheckoutsDataDir(projectRoot: string): string {
  return path.join(projectRoot, ".metaproject", "data", "review-checkouts");
}

export const reviewCheckoutsEntryPath = (projectRoot: string): string => path.join(reviewCheckoutsDataDir(projectRoot), "schedule.json");
export const reviewCheckoutsLastPath = (projectRoot: string): string => path.join(reviewCheckoutsDataDir(projectRoot), "last.json");
const CLAIM_PREFIX = "claim-";
const claimPath = (projectRoot: string, day: string): string => path.join(reviewCheckoutsDataDir(projectRoot), `${CLAIM_PREFIX}${day}`);
/** Taken, exclusively, by the one process that runs a day's pass again after its claimant died. */
const retryPath = (projectRoot: string, day: string): string => `${claimPath(projectRoot, day)}.retry`;
/** Deleting a checkout with its installed dependencies takes minutes; no pass may hold serve's drain longer than this. */
export const REVIEW_CHECKOUTS_DEADLINE_MS = 15 * 60_000;

export interface ReviewCheckoutsEntry {
  readonly version: 1;
  readonly every: "daily";
  /** Also remove the checkout of a round that is not closed once its package was untouched for this many days. */
  readonly idleDays?: number;
  /** ISO time the entry was written. */
  readonly createdAt: string;
}

/** What one pass removed. */
export interface ReviewCheckoutsSweep {
  readonly removed: number;
  readonly kept: number;
  readonly failed: number;
}

export interface ReviewCheckoutsLast extends Partial<ReviewCheckoutsSweep> {
  readonly version: 1;
  /** The UTC day (YYYY-MM-DD) the pass ran for. */
  readonly day: string;
  /** True when the pass finished and nothing failed to be removed. */
  readonly ok: boolean;
  readonly reason?: string;
}

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);
const wholeDays = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

export async function readReviewCheckoutsEntry(projectRoot: string): Promise<ReviewCheckoutsEntry | undefined> {
  try {
    const raw = JSON.parse(await readFile(reviewCheckoutsEntryPath(projectRoot), "utf8")) as Record<string, unknown> | null;
    if (raw === null || raw["every"] !== "daily" || typeof raw["createdAt"] !== "string") return undefined;
    // An idle limit that does not parse is dropped, never guessed: the pass then keeps every round that is not closed.
    return { version: 1, every: "daily", createdAt: raw["createdAt"], ...(wholeDays(raw["idleDays"]) ? { idleDays: raw["idleDays"] } : {}) };
  } catch {
    return undefined;
  }
}

export async function readReviewCheckoutsLast(projectRoot: string): Promise<ReviewCheckoutsLast | undefined> {
  try {
    const raw = JSON.parse(await readFile(reviewCheckoutsLastPath(projectRoot), "utf8")) as Record<string, unknown> | null;
    if (raw === null || typeof raw["day"] !== "string" || typeof raw["ok"] !== "boolean") return undefined;
    const count = (key: string): Record<string, number> => (typeof raw[key] === "number" ? { [key]: raw[key] } : {});
    return { version: 1, day: raw["day"], ok: raw["ok"], ...count("removed"), ...count("kept"), ...count("failed"), ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {}) };
  } catch {
    return undefined;
  }
}

/** A day's pass that was started and has no result: it is still running, or the process that ran it died. */
export interface ReviewCheckoutsUnfinished {
  readonly day: string;
  readonly pid?: number;
  /** The machine the claimant ran on; absent in a claim written before claims named it. */
  readonly host?: string;
  readonly claimedAt?: string;
  /** True when the day was already run again once after its first claimant died; it is not run a third time. */
  readonly retried: boolean;
}

/** The current UTC day's claim when that day has no result yet; undefined when no pass started or it finished. */
export async function readReviewCheckoutsUnfinished(projectRoot: string, at: Date = new Date()): Promise<ReviewCheckoutsUnfinished | undefined> {
  const day = utcDay(at);
  let text: string;
  try {
    text = await readFile(claimPath(projectRoot, day), "utf8");
  } catch {
    return undefined;
  }
  if ((await readReviewCheckoutsLast(projectRoot))?.day === day) return undefined;
  const retried = await pathExists(retryPath(projectRoot, day));
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    return { day, retried, ...(typeof raw?.["pid"] === "number" ? { pid: raw["pid"] } : {}), ...(typeof raw?.["host"] === "string" ? { host: raw["host"] } : {}), ...(typeof raw?.["claimedAt"] === "string" ? { claimedAt: raw["claimedAt"] } : {}) };
  } catch {
    return { day, retried };
  }
}

/** Whether a process with this id exists on this machine. A process of another user counts as alive. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

/** Make the data directory ignore everything in it, so the entry stays untracked. Idempotent. */
async function ensureIgnored(projectRoot: string): Promise<void> {
  const dir = reviewCheckoutsDataDir(projectRoot);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, ".gitignore");
  try {
    await readFile(file, "utf8");
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await writeFile(file, "# Daily removal of review checkouts: the entry and the day it last ran. Never staged.\n*\n!.gitignore\n", "utf8");
  }
}

/** Write the daily entry. `created` is false when one was already there; its idle limit is replaced either way. */
export async function scheduleReviewCheckouts(projectRoot: string, options: { idleDays?: number | undefined } = {}, at: Date = new Date()): Promise<{ created: boolean }> {
  const existing = await readReviewCheckoutsEntry(projectRoot);
  await ensureIgnored(projectRoot);
  const entry: ReviewCheckoutsEntry = {
    version: 1, every: "daily", createdAt: existing?.createdAt ?? at.toISOString(),
    ...(options.idleDays !== undefined ? { idleDays: options.idleDays } : {}),
  };
  await writeFileAtomic(reviewCheckoutsEntryPath(projectRoot), `${JSON.stringify(entry, null, 2)}\n`);
  return { created: existing === undefined };
}

/** Remove the daily entry and the state of its last pass. `removed` is false when there was no entry. */
export async function unscheduleReviewCheckouts(projectRoot: string): Promise<{ removed: boolean }> {
  const had = await pathExists(reviewCheckoutsEntryPath(projectRoot));
  await rm(reviewCheckoutsEntryPath(projectRoot), { force: true });
  await rm(reviewCheckoutsLastPath(projectRoot), { force: true });
  for (const name of await claimFiles(projectRoot)) await rm(path.join(reviewCheckoutsDataDir(projectRoot), name), { force: true });
  return { removed: had };
}

async function claimFiles(projectRoot: string): Promise<string[]> {
  try {
    return (await readdir(reviewCheckoutsDataDir(projectRoot))).filter(name => name.startsWith(CLAIM_PREFIX));
  } catch {
    return [];
  }
}

/** What a claim holds: who took the day, on which machine, and when. */
const claimText = (at: Date): string => `${JSON.stringify({ pid: process.pid, host: hostname(), claimedAt: at.toISOString() })}\n`;

/** Claim the UTC day: the creation is exclusive, so of two processes exactly one gets `true`. Earlier days' claims go. */
async function claimDay(projectRoot: string, day: string, at: Date): Promise<boolean> {
  try {
    await writeFile(claimPath(projectRoot, day), claimText(at), { flag: "wx" });
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
  for (const name of await claimFiles(projectRoot)) {
    if (!name.startsWith(`${CLAIM_PREFIX}${day}`)) await rm(path.join(reviewCheckoutsDataDir(projectRoot), name), { force: true });
  }
  return true;
}

/**
 * Take over a day whose claimant died before writing a result. True for exactly one process, once per day: the
 * claimant must be gone, which only its own machine can tell (a claim with no readable process id, from another
 * machine, or naming no machine is never taken over), and the retry file is created exclusively. The claim is rewritten so that a third process sees this one as the claimant.
 */
async function retryDay(projectRoot: string, day: string, at: Date, alive: (pid: number) => boolean): Promise<boolean> {
  const unfinished = await readReviewCheckoutsUnfinished(projectRoot, at);
  if (unfinished?.pid === undefined || unfinished.host !== hostname() || unfinished.pid === process.pid || alive(unfinished.pid)) return false;
  const mine = claimText(at);
  try {
    await writeFile(retryPath(projectRoot, day), mine, { flag: "wx" });
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
  await writeFile(claimPath(projectRoot, day), mine, "utf8");
  return true;
}

export interface ReviewCheckoutsReport {
  readonly root: string;
  readonly action: "ran" | "failed" | "waiting" | "stopped";
  readonly day: string;
  readonly detail?: string;
}

export interface ReviewCheckoutsJobDeps {
  /** Project roots that may hold the entry (serve passes its working directory and the registered projects). */
  readonly roots: () => readonly string[];
  /** The removal itself, for one project, under that project's entry. It ends early once `signal` is aborted. */
  readonly sweep: (root: string, entry: ReviewCheckoutsEntry, signal?: AbortSignal) => Promise<ReviewCheckoutsSweep>;
  /** Aborted when serve is stopping: the pass under way ends early and gives its day back. */
  readonly signal?: AbortSignal;
  /** Whether a process id is alive on this machine; decides if an unfinished day may be run again. */
  readonly pidAlive?: (pid: number) => boolean;
  /** True only when the entry file is NOT tracked by git in that project. On any doubt the answer is false. */
  readonly entryTrusted: (root: string) => Promise<boolean>;
  /** Longest one pass may take before it is recorded as failed. Default {@link REVIEW_CHECKOUTS_DEADLINE_MS}. */
  readonly deadlineMs?: number;
  readonly now?: () => Date;
  readonly onNotice?: (message: string) => void;
}

/** The pass, or a rejection once `ms` have passed. The timer is cleared the moment the pass settles. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`removal did not finish within ${Math.max(1, Math.round(ms / 1000))} s`)), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([work, late]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function passOne(root: string, deps: ReviewCheckoutsJobDeps, now: () => Date): Promise<ReviewCheckoutsReport | undefined> {
  const entry = await readReviewCheckoutsEntry(root);
  if (entry === undefined) return undefined;
  if (!(await deps.entryTrusted(root).catch(() => false))) return undefined;
  const at = now();
  const day = utcDay(at);
  if (!(await claimDay(root, day, at))) {
    if (!(await retryDay(root, day, at, deps.pidAlive ?? pidAlive))) return { root, action: "waiting", day };
    deps.onNotice?.(`review checkouts of ${root}: today's earlier pass did not finish; running it again`);
  }
  let swept: ReviewCheckoutsSweep | undefined;
  let reason: string | undefined;
  try {
    swept = await withDeadline(deps.sweep(root, entry, deps.signal), deps.deadlineMs ?? REVIEW_CHECKOUTS_DEADLINE_MS);
    if (swept.failed > 0) reason = `${swept.failed} checkout${swept.failed === 1 ? "" : "s"} could not be removed`;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  if (deps.signal?.aborted === true) {
    // Serve is stopping and the pass was cut short: give the day back, so the next serve runs what is left.
    await rm(claimPath(root, day), { force: true }).catch(() => undefined);
    deps.onNotice?.(`review checkouts of ${root}: stopped after removing ${swept?.removed ?? 0}; the next keryx serve runs the rest`);
    return { root, action: "stopped", day };
  }
  const ok = reason === undefined;
  if (!ok) deps.onNotice?.(`review checkouts of ${root} not removed: ${reason}`);
  else if (swept !== undefined && swept.removed > 0) deps.onNotice?.(`review checkouts of ${root}: removed ${swept.removed}`);
  const last: ReviewCheckoutsLast = { version: 1, day, ok, ...swept, ...(reason !== undefined ? { reason } : {}) };
  // The claim is already on disk; the result file only tells `keryx review checkouts` what the last pass did.
  await writeFileAtomic(reviewCheckoutsLastPath(root), `${JSON.stringify(last, null, 2)}\n`).catch(() => undefined);
  return { root, action: ok ? "ran" : "failed", day, ...(reason !== undefined ? { detail: reason } : {}) };
}

/**
 * One pass over every project: for each one that has a trusted entry, remove its leftover checkouts unless the
 * current UTC day already had a pass. Never throws; a project whose pass went wrong is reported through `onNotice`.
 */
export async function runReviewCheckoutsPass(deps: ReviewCheckoutsJobDeps): Promise<ReviewCheckoutsReport[]> {
  const now = deps.now ?? (() => new Date());
  const reports: ReviewCheckoutsReport[] = [];
  const seen = new Set<string>();
  for (const rootRaw of deps.roots()) {
    const root = path.resolve(rootRaw);
    if (seen.has(root)) continue;
    seen.add(root);
    if (deps.signal?.aborted === true) break;
    try {
      const report = await passOne(root, deps, now);
      if (report !== undefined) reports.push(report);
    } catch (error) {
      deps.onNotice?.(`review checkouts of ${root} skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return reports;
}
