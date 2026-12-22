// The cost of one skill's runs. A run starts at the turn that loads the skill and
// ends with the session; earlier turns are not charged to it. Subagent runs are
// those of the same session started from that turn on.

import { mapBounded } from "../../lib/map-bounded";
import { carryCosts, contextOf, turnCost, WEIGHTS, writeCost } from "./pricing";
import { stepName } from "./signatures";
import { buildStepTable, type PricedTurn, type StepRow } from "./step-table";
import type { ReadOptions, ReadResult, Trace, TranscriptAdapter } from "./types";

/** Files read at once. */
const PARALLEL_READS = 8;
/** A transcript changed this recently may belong to a session that is still running. */
export const ACTIVE_WINDOW_MS = 60 * 60 * 1000;

export interface Group {
  readonly runs: number;
  readonly medianTurns: number;
  /** Median context of one turn, in tokens. */
  readonly medianContext: number;
  /** In input-token equivalents, summed over the runs. */
  readonly spend: {
    readonly total: number;
    readonly rereadContext: number;
    readonly newContext: number;
    readonly input: number;
    readonly output: number;
  };
  /** Context already there when the skill was loaded, above the session's start context. */
  readonly carried: { readonly medianTokens: number; readonly rereadCost: number };
  readonly removableTurnsPerRun: number;
  readonly steps: readonly StepRow[];
}

export interface Skipped {
  readonly damagedLines: number;
  readonly unreadableFiles: number;
  readonly unreadableFolders: number;
  readonly runsWithDamagedLines: number;
  readonly runsWithoutUsage: number;
  readonly runsStillActive: number;
}

/** `no-runs`: the scan was complete and found none. `no-usable-runs`: something was left out or could not be read. */
export type Outcome = "ok" | "no-runs" | "no-usable-runs";

export interface SkillCost {
  /** Decided here once: the text, the JSON and the exit code all read it. */
  readonly outcome: Outcome;
  /** `null` when no usable run exists: never a group of zeros. */
  readonly main: Group | null;
  readonly subagents: ReadonlyArray<Group & { readonly role: string }>;
  readonly skipped: Skipped;
}

export interface SkillCostQuery {
  readonly adapter: TranscriptAdapter;
  readonly projectRoot: string;
  readonly skill: string;
  readonly knownSkills: ReadonlySet<string>;
  readonly sinceMs: number;
  readonly subagents: boolean;
  readonly now: number;
}

interface Run {
  readonly turns: readonly PricedTurn[];
  readonly carriedTokens: number;
  readonly carriedCost: number;
}

type Tally = { -readonly [Key in keyof Skipped]: number };

/** Counts a run whose files changed too recently to be a finished one. */
function stillActive(modifiedAt: number, now: number, skipped: Tally): boolean {
  const active = now - modifiedAt < ACTIVE_WINDOW_MS;
  if (active) skipped.runsStillActive += 1;
  return active;
}

/** The run made of `trace.turns` from `start` on, or why it is left out of the averages. */
function runFrom(trace: Trace, start: number, skipped: Tally): Run | undefined {
  const turns = carryCosts(trace.turns).slice(start);
  if (trace.damagedLines > 0) {
    skipped.runsWithDamagedLines += 1;
    return undefined;
  }
  if (turns.length === 0 || !turns.every((turn): turn is PricedTurn => turn.usage !== undefined)) {
    skipped.runsWithoutUsage += 1;
    return undefined;
  }
  const carriedTokens = Math.max(0, contextOf(turns[0]?.usage) - contextOf(trace.turns.find((turn) => turn.usage)?.usage));
  const compaction = turns.findIndex((turn, at) => at > 0 && turn.compacted);
  const reads = compaction === -1 ? turns.length : compaction;
  return { turns, carriedTokens, carriedCost: carriedTokens * WEIGHTS.cacheRead * reads };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function groupOf(runs: readonly Run[]): Group {
  const turns = runs.flatMap((run) => run.turns);
  const sum = (value: (turn: PricedTurn) => number) => turns.reduce((total, turn) => total + value(turn), 0);
  const table = buildStepTable(runs.map((run) => run.turns));
  return {
    runs: runs.length,
    medianTurns: median(runs.map((run) => run.turns.length)),
    medianContext: median(turns.map((turn) => contextOf(turn.usage))),
    spend: {
      total: sum((turn) => turnCost(turn.usage)),
      rereadContext: sum((turn) => turn.usage.cacheRead * WEIGHTS.cacheRead),
      newContext: sum((turn) => writeCost(turn.usage)),
      input: sum((turn) => turn.usage.input * WEIGHTS.input),
      output: sum((turn) => turn.usage.output * WEIGHTS.output),
    },
    carried: {
      medianTokens: median(runs.map((run) => run.carriedTokens)),
      rereadCost: runs.reduce((total, run) => total + run.carriedCost, 0),
    },
    removableTurnsPerRun: table.removableTurnsPerRun,
    steps: table.rows,
  };
}

function tallyRead(read: ReadResult, skipped: Tally): Trace | undefined {
  if (!read.ok) {
    // A subagent from before the run is no part of it, so nothing is counted for it.
    if (read.kind === "unreadable") skipped.unreadableFiles += 1;
    return undefined;
  }
  skipped.damagedLines += read.trace.damagedLines;
  return read.trace;
}

export async function collectSkillCost(query: SkillCostQuery): Promise<SkillCost> {
  const options: ReadOptions = { stepName, knownSkills: query.knownSkills };
  const listing = await query.adapter.listSessions(query.projectRoot, query.sinceMs);
  const skipped: Tally = {
    damagedLines: 0,
    unreadableFiles: 0,
    unreadableFolders: listing.unreadableFolders,
    runsWithDamagedLines: 0,
    runsWithoutUsage: 0,
    runsStillActive: 0,
  };

  // Each session is reduced to its run at once, so only the runs stay in memory.
  const found = await mapBounded(listing.sessions, PARALLEL_READS, async (session) => {
    const trace = tallyRead(await query.adapter.read(session.main, options), skipped);
    if (trace === undefined) return undefined;
    const start = trace.turns.findIndex((turn) => turn.calls.some((call) => call.skillLoads.includes(query.skill)));
    if (start === -1) return undefined;
    // A subagent still writing keeps the session running, however quiet its main file is.
    const changed = Math.max(trace.modifiedAt, session.modifiedAt);
    const run = stillActive(changed, query.now, skipped) ? undefined : runFrom(trace, start, skipped);
    return { run, startedAt: trace.turns[start]?.at, subagents: session.subagents };
  });
  const sessions = found.filter((entry) => entry !== undefined);
  const mainRuns = sessions.map((entry) => entry.run).filter((run) => run !== undefined);

  const byRole = new Map<string, Run[]>();
  if (query.subagents) {
    const files = sessions.flatMap((entry) => entry.subagents.map((file) => ({ file, from: entry.startedAt })));
    const read = await mapBounded(files, PARALLEL_READS, async ({ file, from }) => {
      const trace = tallyRead(await query.adapter.read(file, { ...options, subagent: { notBefore: from } }), skipped);
      if (trace === undefined) return undefined;
      // Started before the run, so no part of it. The reader may have stopped early for this already.
      if (from !== undefined && trace.startedAt !== undefined && trace.startedAt < from) return undefined;
      const run = stillActive(trace.modifiedAt, query.now, skipped) ? undefined : runFrom(trace, 0, skipped);
      return run === undefined ? undefined : { role: trace.role, run };
    });
    for (const entry of read) {
      if (entry === undefined) continue;
      const runs = byRole.get(entry.role) ?? [];
      runs.push(entry.run);
      byRole.set(entry.role, runs);
    }
  }

  const main = mainRuns.length === 0 ? null : groupOf(mainRuns);
  const incomplete = Object.values(skipped).some((value) => value > 0);
  return {
    outcome: main !== null ? "ok" : incomplete ? "no-usable-runs" : "no-runs",
    main,
    subagents: [...byRole]
      .map(([role, runs]) => ({ role, ...groupOf(runs) }))
      .sort((a, b) => b.spend.total - a.spend.total || a.role.localeCompare(b.role)),
    skipped,
  };
}
