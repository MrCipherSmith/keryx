// A schedule that breaks is told about once, not on every run, until it works again.
//
// A failure EPISODE starts with the first run that did not do its job and ends with the first one
// that did. This file decides, from the episode so far and the run that just ended, whether the
// operator is told; sending is the adapter's (`../commands/schedule-failure-notice.ts`).
//
//   - Each KIND of failure is told once per episode. A schedule that fails the same way for a week is
//     one message; one whose key is fixed and that then hits another problem is a second one.
//   - A schedule doing its work on the fallback model is told once too, and that note does not
//     repeat until the schedule's own model has worked again.
//   - `gate-unreachable` is told on the second run in a row: a check every ten minutes on a laptop
//     loses the network all the time, and one missed check needs nobody.
//   - A kind counts as told only once the message was handed over, so a failed hand-over is tried
//     again by the next failing run.
//   - The episode belongs to the confirmed content (`owner`, the entry's signature): an edited or
//     recreated schedule starts a new one, so an edit that did not help is told.
//
// The episode is its own small file beside the schedule's lock, not part of `./schedule-state.ts`:
// it is written after the run let go of the per-schedule lock, when another run may own that state.
// A file that cannot be read counts as no episode: a second message is better than silence here.

import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../lib/fs";
import { keryxLocksDir } from "../lib/maintenance-lock";
import type { DispatchRefusalCode, TriggerRunOutcomeKind } from "./record";

/** What can go wrong with a run, coarse on purpose: the texts carry request ids and times that differ every time. */
export type ScheduleProblemKind =
  | DispatchRefusalCode
  | "credential"
  | "provider"
  | "timeout"
  | "crash"
  | "cut-short"
  | "fallback-used"
  | "gate-failed"
  | "gate-unreachable"
  | "failed";

export interface ScheduleProblem {
  readonly kind: ScheduleProblemKind;
  /** One human-readable reason. May hold provider text; the sender redacts it. */
  readonly text: string;
}

export interface FailureEpisode {
  readonly version: 1;
  readonly owner: string;
  /** When the first run of the episode ended (ISO-8601). */
  readonly since: string;
  /** Failed runs in the episode. A run the fallback model completed is not one. */
  readonly runs: number;
  /** The newest problem's kind. */
  readonly kind: string;
  /** Kinds already told. */
  readonly told: readonly string[];
}

/** Only a run that reached the model proves these are gone; a gate that found no work does not. */
const PROVEN_BY_MODEL: ReadonlySet<string> = new Set(["credential", "provider", "timeout", "crash", "cut-short", "fallback-used", "failed"]);

export interface FailureDecision {
  /** The episode to store, or `undefined` when there is none any more. */
  readonly episode: FailureEpisode | undefined;
  /** Tell the operator about this run's problem. */
  readonly tell: boolean;
}

/**
 * Decide what one finished run means for the episode. `problem` is what went wrong, or `undefined`.
 * `once`: a one-time run has no next run, so every failure of it is told at once.
 */
export function decideFailureNotice(
  previous: FailureEpisode | undefined,
  run: { readonly outcome: TriggerRunOutcomeKind; readonly problem: ScheduleProblem | undefined; readonly once: boolean },
  owner: string,
  at: Date,
): FailureDecision {
  const current = previous?.owner === owner ? previous : undefined;
  const { problem } = run;
  if (problem === undefined) {
    // A blocked run is told by its own report; its model, key and time limit all worked.
    if (run.outcome === "ok" || run.outcome === "blocked") return { episode: undefined, tell: false };
    if (run.outcome === "skipped-no-work" && current !== undefined) {
      const told = current.told.filter((k) => PROVEN_BY_MODEL.has(k));
      const kind = PROVEN_BY_MODEL.has(current.kind) ? current.kind : told.at(-1);
      return { episode: kind === undefined ? undefined : { ...current, kind, told }, tell: false };
    }
    // `no-op` (paused), a second run that found the first still working: nothing was learned.
    return { episode: current, tell: false };
  }
  const completed = run.outcome === "ok";
  const base = { version: 1 as const, owner, since: current?.since ?? at.toISOString(), kind: problem.kind };
  const told = completed ? (current?.told ?? []).filter((k) => k === "fallback-used") : (current?.told ?? []);
  const episode: FailureEpisode = { ...base, runs: completed ? 0 : (current?.runs ?? 0) + 1, told };
  const patient = problem.kind === "gate-unreachable" && !run.once && current?.kind !== "gate-unreachable";
  return { episode, tell: !patient && (run.once || !told.includes(problem.kind)) };
}

export function withTold(episode: FailureEpisode, kind: string): FailureEpisode {
  return episode.told.includes(kind) ? episode : { ...episode, told: [...episode.told, kind] };
}

export function failureEpisodePath(projectRoot: string, name: string): string {
  return path.join(keryxLocksDir(projectRoot), `dispatch-schedule-${name.replace(/[^A-Za-z0-9._-]/g, "_")}.failures.json`);
}

/** The stored episode; absent, unreadable and malformed files all read as none. */
export async function readFailureEpisode(projectRoot: string, name: string): Promise<FailureEpisode | undefined> {
  try {
    const raw = JSON.parse(await readFile(failureEpisodePath(projectRoot, name), "utf8")) as Record<string, unknown> | null;
    if (raw === null || typeof raw !== "object" || raw["version"] !== 1) return undefined;
    const { owner, since, runs, kind, told } = raw;
    if (typeof owner !== "string" || typeof since !== "string" || Number.isNaN(Date.parse(since))) return undefined;
    if (!Number.isSafeInteger(runs) || (runs as number) < 0 || typeof kind !== "string") return undefined;
    if (!Array.isArray(told) || !told.every((k) => typeof k === "string")) return undefined;
    return { version: 1, owner, since, runs: runs as number, kind, told: told as string[] };
  } catch {
    return undefined;
  }
}

export async function writeFailureEpisode(projectRoot: string, name: string, episode: FailureEpisode | undefined): Promise<void> {
  const file = failureEpisodePath(projectRoot, name);
  if (episode === undefined) await rm(file, { force: true });
  else await writeFileAtomic(file, `${JSON.stringify(episode)}\n`);
}
