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
// The entry is only believed when git does not track it (`entryTrusted`, injected): a cloned repository can commit
// its own entry, and serve must not delete what the operator never asked it to. What a pass removes is the injected
// `sweep`; this file touches git in no way and starts no process.

import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isNotFound, pathExists, writeFileAtomic } from "../lib/fs";

export function reviewCheckoutsDataDir(projectRoot: string): string {
  return path.join(projectRoot, ".metaproject", "data", "review-checkouts");
}

export const reviewCheckoutsEntryPath = (projectRoot: string): string => path.join(reviewCheckoutsDataDir(projectRoot), "schedule.json");
export const reviewCheckoutsLastPath = (projectRoot: string): string => path.join(reviewCheckoutsDataDir(projectRoot), "last.json");
const CLAIM_PREFIX = "claim-";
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

/** Claim the UTC day: the creation is exclusive, so of two processes exactly one gets `true`. Earlier days' claims go. */
async function claimDay(projectRoot: string, day: string, at: Date): Promise<boolean> {
  try {
    await writeFile(path.join(reviewCheckoutsDataDir(projectRoot), `${CLAIM_PREFIX}${day}`), `${JSON.stringify({ pid: process.pid, claimedAt: at.toISOString() })}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
  for (const name of await claimFiles(projectRoot)) {
    if (name !== `${CLAIM_PREFIX}${day}`) await rm(path.join(reviewCheckoutsDataDir(projectRoot), name), { force: true });
  }
  return true;
}

export interface ReviewCheckoutsReport {
  readonly root: string;
  readonly action: "ran" | "failed" | "waiting";
  readonly day: string;
  readonly detail?: string;
}

export interface ReviewCheckoutsJobDeps {
  /** Project roots that may hold the entry (serve passes its working directory and the registered projects). */
  readonly roots: () => readonly string[];
  /** The removal itself, for one project, under that project's entry. */
  readonly sweep: (root: string, entry: ReviewCheckoutsEntry) => Promise<ReviewCheckoutsSweep>;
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
  if (!(await claimDay(root, day, at))) return { root, action: "waiting", day };
  let swept: ReviewCheckoutsSweep | undefined;
  let reason: string | undefined;
  try {
    swept = await withDeadline(deps.sweep(root, entry), deps.deadlineMs ?? REVIEW_CHECKOUTS_DEADLINE_MS);
    if (swept.failed > 0) reason = `${swept.failed} checkout${swept.failed === 1 ? "" : "s"} could not be removed`;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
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
    try {
      const report = await passOne(root, deps, now);
      if (report !== undefined) reports.push(report);
    } catch (error) {
      deps.onNotice?.(`review checkouts of ${root} skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return reports;
}
