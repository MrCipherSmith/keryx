import { Button } from "../components/Button";
import { Badge } from "../components/Status";
import type { DesktopScheduleRun } from "../platform/schedules";
import { continuePrompt, costText, groupRuns, runLabel, taskKey } from "./runs";
import { momentText } from "./timing";

export type TaskRun = DesktopScheduleRun & { project: string; task: string };

/** Runs, newest first; neighbours that found nothing share one line. */
export function RunRows({ runs, taskLabel, onReport, onContinue }: {
  runs: readonly TaskRun[];
  /** Names the task of a run where runs of several are listed. */
  taskLabel?: (run: TaskRun) => string;
  onReport: (run: TaskRun) => void;
  onContinue: (project: string, text: string) => void;
}) {
  return (
    <ul className="schedules-runs">
      {groupRuns(runs, (run) => taskKey(run.project, run.task)).map(({ runs: [run, ...older] }) => {
        const label = runLabel(run);
        const report = run.reportPath;
        return (
          <li key={taskKey(run.project, `${run.task}\n${run.id}`)} className="schedules-run">
            <Badge tone={label.tone}>{label.text}</Badge>
            <div className="schedules-run-text">
              <span>
                {older.length ? `${momentText(older[older.length - 1]!.at)} – ${momentText(run.at)}` : momentText(run.at)}
                <span className="schedules-sub"> {[older.length ? `${older.length + 1} checks` : "", costText(run.usd), taskLabel?.(run)].filter(Boolean).join(" · ")}</span>
              </span>
              {older.length ? null : <span className="schedules-sub">{run.summary}</span>}
              {run.fallback && !label.problem ? <span className="schedules-sub">Done by the second model, {run.fallback.model}</span> : null}
              {run.checkFailed ? <span className="field-error">The check script does not work: {run.checkFailed}</span> : null}
            </div>
            {older.length ? null : <Button size="sm" onClick={() => onReport(run)}>{report ? "Report" : "Details"}</Button>}
            {report ? <Button size="sm" onClick={() => onContinue(run.project, continuePrompt(run.task, report))}>Continue in chat</Button> : null}
          </li>
        );
      })}
    </ul>
  );
}
