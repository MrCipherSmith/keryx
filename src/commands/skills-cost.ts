// `keryx skills cost <skill>`: what a skill's runs spend, by step. Read-only.
// Everything printed is a number or a name from a checked-in list; no path and no
// text from a transcript, the user's flags and the catalogue apart.

import { homedir } from "node:os";
import path from "node:path";
import { BUNDLED_GDSKILLS } from "../gdskills/catalog";
import { optionValue, rejectUnknownFlags } from "../lib/args";
import { resolveMainCheckoutRoot } from "../lib/git-worktrees";
import { createClaudeAdapter } from "../metrics/skill-runs/claude-transcript";
import { WEIGHTS } from "../metrics/skill-runs/pricing";
import { ACTIVE_WINDOW_MS, collectSkillCost, type Group, type SkillCost } from "../metrics/skill-runs/report";

const FLAGS = ["--days", "--subagents", "--json", "--help"] as const;
const DEFAULT_DAYS = 21;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ACTIVE_MINUTES = ACTIVE_WINDOW_MS / 60_000;
/** Bump on a removed or renamed field. */
export const SKILLS_COST_SCHEMA_VERSION = 1;

export const SKILLS_COST_CAVEATS = [
  `Figures are weights, not money: input ${WEIGHTS.input}, cache write ${WEIGHTS.cacheWrite} (5-minute) or ` +
    `${WEIGHTS.cacheWrite1h} (1-hour; ${WEIGHTS.cacheWrite} when the lifetime is not recorded), ` +
    `cache read ${WEIGHTS.cacheRead}, output ${WEIGHTS.output}.`,
  "A run includes other work done in the session after the skill was loaded.",
  `A transcript changed in the last ${ACTIVE_MINUTES} minutes is left out as still running; a longer quiet does not prove the session ended.`,
  "Reading an installed SKILL.md only to inspect it also counts as loading the skill.",
  "Removable turns are an estimate: turns after the first in a row whose calls are all `code` or all `batch`. `ai` turns and mixed turns are not counted, and a later call may need an earlier result.",
] as const;

export interface SkillsCostDeps {
  readonly cwd?: string;
  readonly configDir?: string;
  readonly now?: number;
}

export function printSkillsCostHelp(): void {
  console.log(`keryx skills cost

What the runs of a bundled skill spend, by step, read from this project's Claude Code
transcripts (the main checkout and its .claude/worktrees). Writes nothing.

Usage:
  keryx skills cost <skill> [--days N] [--subagents] [--json]

  --days N      Sessions with any file changed in the last N days (default ${DEFAULT_DAYS}).
  --subagents   Also print one table per subagent role.
  --json        Versioned JSON instead of text.

Exit codes: 0 the report, or "no runs" with nothing left out; 1 the arguments are refused;
2 no usable run while something was left out or could not be read, or the scan failed.

Examples:
  keryx skills cost review-orchestrator
  keryx skills cost flow-orchestrator --days 7 --subagents --json
`);
}

interface Arguments {
  readonly skill: string;
  readonly days: number;
  readonly subagents: boolean;
  readonly json: boolean;
}

function parseArguments(args: string[], known: ReadonlySet<string>): Arguments {
  rejectUnknownFlags(args, FLAGS, "skills cost", { valueFlags: ["--days"], shortFlags: true });
  const raw = optionValue(args, "--days");
  if (raw === undefined && args.includes("--days")) throw new Error("`keryx skills cost`: --days requires a value.");
  if (raw !== undefined && !/^[1-9]\d{0,4}$/.test(raw)) {
    throw new Error("`keryx skills cost`: --days takes a whole number from 1 to 99999.");
  }
  const positionals = args.filter((arg, at) => !arg.startsWith("-") && args[at - 1] !== "--days");
  const [skill, ...extra] = positionals;
  if (skill === undefined || extra.length > 0) {
    throw new Error("Usage: keryx skills cost <skill> [--days N] [--subagents] [--json]");
  }
  if (!known.has(skill)) {
    throw new Error("`keryx skills cost`: not a bundled skill. See: keryx skills catalog --profile full");
  }
  return {
    skill,
    days: raw === undefined ? DEFAULT_DAYS : Number(raw),
    subagents: args.includes("--subagents"),
    json: args.includes("--json"),
  };
}

export async function skillsCostCommand(args: string[], deps: SkillsCostDeps = {}): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printSkillsCostHelp();
    return;
  }
  const known = new Set(BUNDLED_GDSKILLS.map((entry) => entry.name));
  let options: Arguments;
  try {
    options = parseArguments(args, known);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  let cost: SkillCost;
  try {
    const cwd = deps.cwd ?? process.cwd();
    const configDir = deps.configDir ?? (process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"));
    cost = await collectSkillCost({
      adapter: createClaudeAdapter(configDir),
      projectRoot: (await resolveMainCheckoutRoot(cwd)) ?? cwd,
      skill: options.skill,
      knownSkills: known,
      sinceMs: (deps.now ?? Date.now()) - options.days * MS_PER_DAY,
      subagents: options.subagents,
      now: deps.now ?? Date.now(),
    });
  } catch (error) {
    // A system error's message names a file; only its kind is printed.
    const kind = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "unexpected error";
    console.error(`keryx skills cost: the transcripts could not be scanned (${kind}).`);
    process.exitCode = 2;
    return;
  }

  console.log(options.json ? renderJson(options, cost) : renderText(options, cost));
  if (cost.outcome === "no-usable-runs") process.exitCode = 2;
}

function noRunsLine(cost: SkillCost): string {
  if (cost.outcome === "no-runs") return "No runs of this skill were found. Its cost is unknown.";
  const { runsWithDamagedLines, runsWithoutUsage, runsStillActive } = cost.skipped;
  const left = runsWithDamagedLines + runsWithoutUsage + runsStillActive;
  return left > 0
    ? `No usable main-session runs: ${left} left out (see skipped). Their cost is unknown.`
    : "No usable main-session runs, and some transcripts could not be read (see skipped). The cost is unknown.";
}

function renderJson(options: Arguments, cost: SkillCost): string {
  return JSON.stringify(
    {
      schemaVersion: SKILLS_COST_SCHEMA_VERSION,
      outcome: cost.outcome,
      skill: options.skill,
      days: options.days,
      main: cost.main,
      ...(options.subagents && { subagents: cost.subagents }),
      skipped: cost.skipped,
      caveats: SKILLS_COST_CAVEATS,
    },
    null,
    2,
  );
}

const percent = (part: number, whole: number) => `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`;

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : value.toFixed(0);
}

function groupLines(group: Group): string[] {
  const { spend, carried } = group;
  const width = Math.max(4, ...group.steps.map((row) => row.step.length));
  return [
    `runs: ${group.runs}`,
    `median turns per run: ${group.medianTurns}`,
    `median context per turn: ${tokens(group.medianContext)} tokens`,
    `spend: ${tokens(spend.total)} input-token equivalents: re-reading context ${percent(spend.rereadContext, spend.total)}, ` +
      `new context ${percent(spend.newContext, spend.total)}, input ${percent(spend.input, spend.total)}, ` +
      `output ${percent(spend.output, spend.total)}`,
    `carried context: median ${tokens(carried.medianTokens)} tokens at the skill load; re-reading it ` +
      `${tokens(carried.rereadCost)} (${percent(carried.rereadCost, spend.total)} of spend)`,
    `removable turns per run: ${group.removableTurnsPerRun.toFixed(1)}`,
    "",
    `${"step".padEnd(width)}  turns/run   share  verdict  removable/run`,
    ...group.steps.map(
      (row) =>
        `${row.step.padEnd(width)}  ${row.turnsPerRun.toFixed(1).padStart(9)}  ${percent(row.share, 1).padStart(6)}  ` +
        `${row.verdict.padEnd(7)}  ${row.removableTurnsPerRun.toFixed(1).padStart(13)}`,
    ),
  ];
}

function renderText(options: Arguments, cost: SkillCost): string {
  const lines = [`skill: ${options.skill}`, `period: sessions with a file changed in the last ${options.days} days`];
  if (cost.main === null) {
    lines.push(noRunsLine(cost));
  } else {
    lines.push("", "Main session", ...groupLines(cost.main));
  }
  for (const group of cost.subagents) {
    lines.push("", `Subagent role: ${group.role}`, ...groupLines(group));
  }
  if (options.subagents && cost.subagents.length === 0) lines.push("", "No subagent runs.");
  const { skipped } = cost;
  lines.push(
    "",
    `skipped: damaged lines ${skipped.damagedLines}, unreadable files ${skipped.unreadableFiles}, ` +
      `unreadable folders ${skipped.unreadableFolders}; runs left out: with damaged lines ${skipped.runsWithDamagedLines}, ` +
      `without usage ${skipped.runsWithoutUsage}, still running ${skipped.runsStillActive}`,
    "",
    ...SKILLS_COST_CAVEATS,
  );
  return lines.join("\n");
}
