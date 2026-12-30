import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { Markdown } from "../components/Markdown";
import { Badge, Banner } from "../components/Status";
import { Dialog, Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import type { DesktopScheduleRun, ScheduleDesktopAnswers } from "../platform/schedules";
import { continuePrompt, costText, runLabel, splitReport } from "./runs";
import type { ScheduleRequester } from "./SchedulesView";
import { momentText } from "./timing";

export interface OpenRun {
  project: string;
  name: string;
  run: DesktopScheduleRun;
}

/** One run: its report and, folded, the end of its log. */
export function RunReport({ open, request, onClose, onContinue }: { open: OpenRun; request: ScheduleRequester; onClose: () => void; onContinue: (text: string) => void }) {
  const { project, name, run } = open;
  const [detail, setDetail] = useState<ScheduleDesktopAnswers["run-detail"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    request<"run-detail">({ action: "run-detail", project, name, runId: run.id }).then(
      (answer) => { if (alive) setDetail(answer); },
      (failure) => { if (alive) setError(errMessage(failure)); },
    );
    return () => { alive = false; };
  }, [request, project, name, run.id]);
  const label = runLabel(run);
  const path = run.reportPath;
  const report = detail && path && !detail.report.missing ? splitReport(detail.report.text) : undefined;
  return (
    <Dialog title={`${name}, ${momentText(run.at)}`} icon="file" size="wide" onClose={onClose} bodyLabel="Run report"
      footer={
        <>
          {path ? <Button onClick={() => onContinue(continuePrompt(name, path))}>Continue in chat</Button> : null}
          <Button variant="primary" data-autofocus onClick={onClose}>Close</Button>
        </>
      }>
      <p className="schedules-badges"><Badge tone={label.tone}>{label.text}</Badge><span className="schedules-sub">{costText(run.usd)}</span></p>
      {!path || label.problem ? <p>{run.summary}</p> : null}
      {run.checkFailed ? <Banner tone="warn">The check script does not work, so the model was started without it: {run.checkFailed}</Banner> : null}
      {run.fallback ? <Banner tone="warn">{label.problem ? "The second model" : "Done by the second model"}, {run.fallback.model}{label.problem ? ", was tried too" : ""}. The task's own model did not do the run: {run.fallback.reason}</Banner> : null}
      {error ? <Banner tone="danger" role="alert">{error}</Banner> : null}
      {!detail && !error ? <Spinner label="Reading the report" /> : null}
      {detail && path && detail.report.missing ? <p className="field-hint">{detail.report.missing}</p> : null}
      {report ? <Markdown text={report.body} /> : null}
      {detail?.report.truncated ? <p className="field-hint">The report is longer. The whole file is {path}.</p> : null}
      {report?.facts ? <details className="schedules-log"><summary>About this run</summary><Markdown text={report.facts} /></details> : null}
      {detail && !detail.log.missing && detail.log.text.trim() ? (
        <details className="schedules-log"><summary>{detail.log.truncated ? "End of the log" : "Log"}</summary><pre className="out-pre">{detail.log.text}</pre></details>
      ) : null}
    </Dialog>
  );
}
