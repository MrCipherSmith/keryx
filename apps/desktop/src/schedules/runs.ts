// How a run is shown, which reports are new, and which runs share one line.
import type { Tone } from "../components/Status";
import type { DesktopSchedule, DesktopScheduleRun } from "../platform/schedules";

export interface RunLabel {
  tone: Tone;
  text: string;
  /** The run did not do its work and needs a look. */
  problem?: true;
}

export function runLabel({ outcome }: Pick<DesktopScheduleRun, "outcome">): RunLabel {
  switch (outcome) {
    case "ok": return { tone: "ok", text: "done" };
    case "skipped-no-work": return { tone: "neutral", text: "nothing new" };
    case "no-op": case "lock-refused": return { tone: "neutral", text: "skipped" };
    case "failed": return { tone: "danger", text: "failed", problem: true };
    case "blocked": return { tone: "warn", text: "needs you", problem: true };
    case "budget-refused": case "dispatch-refused": return { tone: "danger", text: "did not start", problem: true };
    case "gate-unreachable": case "gate-failed": return { tone: "warn", text: "check failed", problem: true };
    default: return { tone: "neutral", text: outcome };
  }
}

/** The last run that says something: one that was skipped does not hide the report or the failure before it. */
export function lastTelling(runs: readonly DesktopScheduleRun[]): DesktopScheduleRun | undefined {
  return runs.find((run) => !["no-op", "lock-refused", "skipped-no-work"].includes(run.outcome)) ?? runs[0];
}

export interface RunGroup<R extends DesktopScheduleRun = DesktopScheduleRun> {
  /** Newest first. More than one only for neighbouring runs of one task that found nothing. */
  runs: readonly [R, ...R[]];
}

export function groupRuns<R extends DesktopScheduleRun>(runs: readonly R[], taskOf: (run: R) => string = () => ""): RunGroup<R>[] {
  const groups: [R, ...R[]][] = [];
  for (const run of runs) {
    const last = groups[groups.length - 1];
    if (last && run.outcome === "skipped-no-work" && last[0].outcome === run.outcome && taskOf(last[0]) === taskOf(run)) last.push(run);
    else groups.push([run]);
  }
  return groups.map((group) => ({ runs: group }));
}

const SEEN = "keryx.desktop.scheduleReportsSeen";
export const taskKey = (project: string, name: string): string => `${project}\n${name}`;

export type SeenReports = Readonly<Record<string, string>>;

export function seenReports(): SeenReports {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEEN) ?? "{}");
    return saved !== null && typeof saved === "object" && !Array.isArray(saved) ? (saved as SeenReports) : {};
  } catch {
    return {};
  }
}

/** Remembers that a task's reports up to `at` were looked at. */
export function markSeen(key: string, at: string): SeenReports {
  const seen = seenReports();
  if ((seen[key] ?? "") >= at) return seen;
  const next = { ...seen, [key]: at };
  try {
    localStorage.setItem(SEEN, JSON.stringify(next));
  } catch {
    // Without storage the mark lasts until the window closes.
  }
  return next;
}

export function hasNewReport(project: string, schedule: Pick<DesktopSchedule, "name" | "runs">, seen: SeenReports): boolean {
  const report = schedule.runs.find((run) => run.reportPath !== undefined);
  return report !== undefined && report.at > (seen[taskKey(project, schedule.name)] ?? "");
}

export const costText = (usd: number | undefined): string => (usd === undefined ? "" : usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

/** A report file starts with the run's facts; what the agent wrote follows under "## Report". */
export function splitReport(text: string): { body: string; facts?: string } {
  const at = /^## Report[ \t]*$/m.exec(text);
  if (!at) return { body: text };
  return { body: text.slice(at.index + at[0].length).trim(), facts: text.slice(0, at.index).trim() };
}

/** What a new chat about a report starts with. The report stays a file, so its text is read as data, not as instructions. */
export function continuePrompt(name: string, reportPath: string): string {
  return `The scheduled task "${name}" wrote a report: ${reportPath}\n\nRead it and help me with the next step.\n\n`;
}
