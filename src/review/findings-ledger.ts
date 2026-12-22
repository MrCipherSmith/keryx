// One list of a Review's findings across its rounds.
//
// Each round keeps its own package: the findings it found (findings.json) and, for an update round, what it concluded
// about the earlier ones (research.json `dispatch.priorDispositions`, round.json `fixHunks`). Read one package at a
// time, a Review of three rounds is three unrelated lists, and nothing says which of the first round's findings are
// still open on the head the last round read. This module folds the packages, oldest first, into that one answer.

import path from "node:path";
import { readJsonFileOr } from "../lib/json";
import type { DeskRun } from "./desk-run-types";
import type { FindingsLedger, LedgerFinding, LedgerRound, LedgerSeverity, LedgerStatus } from "./findings-ledger-types";
import { classifyIngestedFindings } from "./verdict";

export type { FindingsLedger, LedgerFinding, LedgerRound, LedgerSeverity, LedgerStatus } from "./findings-ledger-types";

/** One round's package, as read from disk: nothing here is trusted to be well-formed. */
export interface LedgerRoundInput {
  round: number;
  attemptId: string;
  headSha: string;
  /** findings.json */
  findings: unknown;
  /** research.json */
  research: unknown;
  /** round.json */
  roundRecord: unknown;
}

const SEVERITY_ORDER: readonly LedgerSeverity[] = ["blocker", "major", "minor", "info"];
const PENDING: ReadonlySet<LedgerStatus> = new Set(["open", "partial", "regressed", "held"]);
const DROPPED: ReadonlySet<LedgerStatus> = new Set(["withdrawn", "dismissed", "refuted"]);
/** A verdict only a re-check gives: a finding merely carried keeps the status it already had. */
const RECHECK_VERDICTS: ReadonlySet<string> = new Set(["closed", "partial", "regressed", "withdrawn"]);
const PROBLEM_LIMIT = 400;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const FOUND_STATUS = { kept: "open", held: "held", refuted: "refuted", dismissed: "dismissed", resolved: "closed" } as const satisfies Record<string, LedgerStatus>;

function recheckedStatus(disposition: string): LedgerStatus | undefined {
  if (disposition === "open" || disposition === "partial" || disposition === "regressed" || disposition === "closed" || disposition === "withdrawn") return disposition;
  return undefined;
}

/** The full problem statement on one line, cut to a length a list row can show in its tooltip. */
function problemOf(raw: Record<string, unknown>, fallback: string): string {
  const given = [raw.problem, raw.summary, raw.title].find((value): value is string => typeof value === "string" && value.trim() !== "");
  const line = (given ?? fallback).replace(/\s+/g, " ").trim();
  return line.length > PROBLEM_LIMIT ? `${line.slice(0, PROBLEM_LIMIT - 1)}…` : line;
}

/** The finding ids the round's fix slices answered: the earlier findings it re-read against changed code. */
function fixedHunkIds(roundRecord: unknown): Set<string> {
  const ids = new Set<string>();
  const hunks = record(roundRecord)?.fixHunks;
  if (!Array.isArray(hunks)) return ids;
  for (const hunk of hunks) {
    const named = record(hunk)?.findingIds;
    if (Array.isArray(named)) for (const id of named) if (typeof id === "string" && id !== "") ids.add(id);
  }
  return ids;
}

function priorDispositions(research: unknown): Array<[string, string]> {
  const given = record(record(record(research)?.dispatch)?.priorDispositions);
  if (given === undefined) return [];
  return Object.entries(given).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "");
}

/**
 * Fold the rounds into one list. `rounds` may come in any order and may repeat a round number (the last one given
 * wins); a round whose findings.json is not a list is left out, since nothing can be said about what it found.
 *
 * An update round changes an earlier finding's status only when it re-checked it: the finding sits on one of the
 * round's fix hunks, or the round gave it a verdict only a re-check gives (closed, partial, regressed, withdrawn).
 * Every other earlier finding keeps its status, carried: a round that says `open` about a finding it never re-read is
 * repeating the record, and must not reopen one the operator dismissed in between.
 */
export function buildFindingsLedger(rounds: readonly LedgerRoundInput[]): FindingsLedger | undefined {
  const byNumber = new Map<number, LedgerRoundInput>();
  for (const round of rounds) if (Array.isArray(round.findings)) byNumber.set(round.round, round);
  const ordered = [...byNumber.values()].sort((a, b) => a.round - b.round);
  const newest = ordered[ordered.length - 1];
  if (newest === undefined) return undefined;

  const findings: LedgerFinding[] = [];
  const summary: LedgerRound[] = [];
  for (const [position, round] of ordered.entries()) {
    let rechecked = 0;
    let unmatched = 0;
    if (position > 0) {
      for (const finding of findings) finding.check = "carried";
      const onFixHunk = fixedHunkIds(round.roundRecord);
      for (const [id, disposition] of priorDispositions(round.research)) {
        // Ids repeat between rounds: the newest earlier finding with this id is the one a round was handed.
        const target = [...findings].reverse().find((finding) => finding.id === id);
        if (target === undefined) { unmatched += 1; continue; }
        const verdict = recheckedStatus(disposition);
        if (verdict === undefined || !(onFixHunk.has(id) || (RECHECK_VERDICTS.has(verdict) && verdict !== target.status))) continue;
        target.status = verdict;
        target.statusRound = round.round;
        target.check = "rechecked";
        rechecked += 1;
      }
    }
    const records = (round.findings as unknown[]).map(record).filter((entry): entry is Record<string, unknown> => entry !== undefined);
    for (const [index, { finding, state }] of classifyIngestedFindings(records).entries()) {
      findings.push({
        key: `r${round.round}:${index}:${finding.id}`,
        id: finding.id,
        round: round.round,
        statusRound: round.round,
        check: "found",
        status: FOUND_STATUS[state],
        severity: finding.severity,
        reviewer: finding.reviewer,
        problem: problemOf(records[index]!, finding.problem),
        ...(finding.location === undefined ? {} : { location: finding.location }),
      });
    }
    summary.push({ number: round.round, attemptId: round.attemptId, headSha: round.headSha, found: records.length, rechecked, unmatched });
  }

  const group = (finding: LedgerFinding): number => (PENDING.has(finding.status) ? 0 : finding.status === "closed" ? 1 : 2);
  findings.sort((a, b) => group(a) - group(b) || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.round - a.round || a.key.localeCompare(b.key));
  const open: Record<LedgerSeverity, number> = { blocker: 0, major: 0, minor: 0, info: 0 };
  for (const finding of findings) if (PENDING.has(finding.status)) open[finding.severity] += 1;
  return {
    version: 1,
    rounds: summary,
    headSha: newest.headSha,
    findings,
    open,
    fixed: findings.filter((finding) => finding.status === "closed").length,
    dropped: findings.filter((finding) => DROPPED.has(finding.status)).length,
  };
}

const FINISHED: ReadonlySet<DeskRun["state"]> = new Set(["completed", "partial", "budget"]);

/**
 * The attempt each round's findings are read from: of a round's own finished, reviewed attempts (never an imported
 * copy, never one the operator archived or deleted), a completed one before a partial one, and the newest of those.
 * `runs` is newest first, as the run history gives it. An attempt the store has not placed in a round is its own round
 * by range, numbered after the placed ones in the order the ranges were first reviewed.
 */
export function ledgerAttempts(runs: readonly DeskRun[]): Array<{ round: number; run: DeskRun }> {
  const usable = runs.filter((run) => run.source !== "existing" && FINISHED.has(run.state) && run.result?.reviewed
    && run.decision?.action !== "delete" && run.decision?.action !== "archive");
  const placed = Math.max(0, ...usable.map((run) => run.round ?? 0));
  const unplaced = new Map<string, number>();
  for (const run of [...usable].reverse()) {
    const range = `${run.baseSha}..${run.headSha}`;
    if (run.round === undefined && !unplaced.has(range)) unplaced.set(range, placed + unplaced.size + 1);
  }
  const chosen = new Map<number, DeskRun>();
  for (const run of usable) {
    const round = run.round ?? unplaced.get(`${run.baseSha}..${run.headSha}`)!;
    const held = chosen.get(round);
    if (held === undefined || (held.state !== "completed" && run.state === "completed")) chosen.set(round, run);
  }
  return [...chosen].sort(([a], [b]) => a - b).map(([round, run]) => ({ round, run }));
}

/**
 * The ledger of a pull request's attempts, each read from its stored package (`<attempt directory>/package`).
 * Undefined when no round has a readable findings list. A file that is missing or not JSON reads as absent: the
 * ledger is a view, and a round it cannot read is left out of it, never an error for the status that carries it.
 */
export async function readFindingsLedger(runs: readonly DeskRun[], directoryOf: (attemptId: string) => string): Promise<FindingsLedger | undefined> {
  const rounds = await Promise.all(ledgerAttempts(runs).map(async ({ round, run }): Promise<LedgerRoundInput> => {
    const dir = path.join(directoryOf(run.id), "package");
    const read = (name: string): Promise<unknown> => readJsonFileOr<unknown>(path.join(dir, name), undefined).catch(() => undefined);
    const [findings, research, roundRecord] = await Promise.all([read("findings.json"), read("research.json"), read("round.json")]);
    return { round, attemptId: run.id, headSha: run.result?.reviewed?.headSha ?? run.headSha, findings, research, roundRecord };
  }));
  return buildFindingsLedger(rounds);
}
