// The cost of one skill's runs. A run starts at the turn that loads the skill and
// ends with the session; earlier turns are not charged to it. Subagent runs are
// those of the same session started from that turn on.

import { stepName } from "./signatures";
import { buildStepTable, turnCost, WEIGHTS, type PricedTurn, type StepRow } from "./step-table";
import type { ReadOptions, ReadResult, Trace, TraceTurn, TranscriptAdapter } from "./types";

/** Files read at once. */
const PARALLEL_READS = 8;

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
}

export interface SkillCost {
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
}

interface Run {
  readonly turns: readonly PricedTurn[];
  readonly carriedTokens: number;
  readonly carriedCost: number;
}

type Tally = { -readonly [Key in keyof Skipped]: number };

async function mapBounded<T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next;
      next += 1;
      out[at] = await task(items[at] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, items.length) }, worker));
  return out;
}

function contextOf(turn: TraceTurn | undefined): number {
  const usage = turn?.usage;
  return usage === undefined ? 0 : usage.input + usage.cacheWrite + usage.cacheRead;
}

/** The run made of `trace.turns` from `start` on, or why it is left out of the averages. */
function runFrom(trace: Trace, start: number, skipped: Tally): Run | undefined {
  const turns = trace.turns.slice(start);
  if (trace.damagedLines > 0) {
    skipped.runsWithDamagedLines += 1;
    return undefined;
  }
  if (turns.length === 0 || !turns.every((turn): turn is PricedTurn => turn.usage !== undefined)) {
    skipped.runsWithoutUsage += 1;
    return undefined;
  }
  const carriedTokens = Math.max(0, contextOf(turns[0]) - contextOf(trace.turns.find((turn) => turn.usage)));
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
    medianContext: median(turns.map(contextOf)),
    spend: {
      total: sum((turn) => turnCost(turn.usage)),
      rereadContext: sum((turn) => turn.usage.cacheRead * WEIGHTS.cacheRead),
      newContext: sum((turn) => turn.usage.cacheWrite * WEIGHTS.cacheWrite),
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
    skipped.unreadableFiles += 1;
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
  };

  // Each session is reduced to its run at once, so only the runs stay in memory.
  const found = await mapBounded(listing.sessions, async (session) => {
    const trace = tallyRead(await query.adapter.read(session.main, options), skipped);
    if (trace === undefined) return undefined;
    const start = trace.turns.findIndex((turn) => turn.calls.some((call) => call.skillLoad === query.skill));
    if (start === -1) return undefined;
    return { run: runFrom(trace, start, skipped), startedAt: trace.turns[start]?.at, subagents: session.subagents };
  });
  const sessions = found.filter((entry) => entry !== undefined);
  const mainRuns = sessions.map((entry) => entry.run).filter((run) => run !== undefined);

  const byRole = new Map<string, Run[]>();
  if (query.subagents) {
    const files = sessions.flatMap((entry) => entry.subagents.map((file) => ({ file, from: entry.startedAt })));
    const read = await mapBounded(files, async ({ file, from }) => {
      const trace = tallyRead(await query.adapter.read(file, options), skipped);
      const earlier = trace?.startedAt !== undefined && from !== undefined && trace.startedAt < from;
      if (trace === undefined || earlier) return undefined;
      const run = runFrom(trace, 0, skipped);
      return run === undefined ? undefined : { role: trace.role, run };
    });
    for (const entry of read) {
      if (entry === undefined) continue;
      const runs = byRole.get(entry.role) ?? [];
      runs.push(entry.run);
      byRole.set(entry.role, runs);
    }
  }

  return {
    main: mainRuns.length === 0 ? null : groupOf(mainRuns),
    subagents: [...byRole]
      .map(([role, runs]) => ({ role, ...groupOf(runs) }))
      .sort((a, b) => b.spend.total - a.spend.total || a.role.localeCompare(b.role)),
    skipped,
  };
}
