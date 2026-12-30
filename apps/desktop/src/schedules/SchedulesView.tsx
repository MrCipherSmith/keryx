import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { Dialog, EmptyState, Spinner } from "../components/ui";
import { basename, errMessage } from "../lib/format";
import { scheduleRequest, type DesktopSchedule, type DesktopScheduleProject, type DesktopScheduleRun, type ScheduleDesktopAnswers } from "../platform/schedules";
import type { ChatTask } from "./discuss";
import { RunReport, type OpenRun } from "./RunReport";
import { RunRows, type TaskRun } from "./RunRows";
import { costText, hasNewReport, lastTelling, markSeen, runLabel, seenReports, taskKey, type SeenReports } from "./runs";
import { ResultDialog, WaitingResults, type Waiting } from "./WaitingResults";
import { TaskEditor } from "./TaskEditor";
import { momentText, timingPhrase } from "./timing";

export type ScheduleRequester = typeof scheduleRequest;

interface Props {
  visible: boolean;
  /** The local projects Desktop knows, or why there is no list. */
  projects: readonly string[] | "loading" | "failed";
  projectNames: ReadonlyMap<string, string>;
  /** The project this window shows; a new task starts there. */
  current?: string | undefined;
  /** Puts a text about a report into a new chat of the project; never sends it. */
  onContinue: (project: string, text: string) => void;
  /** Starts a chat about a new task. Absent where the window's project keeps its schedules elsewhere. */
  onDiscuss?: (() => void) | undefined;
  /** A task agreed in a chat: opens the editor with it. */
  chatTask?: ChatTask | null;
  request?: ScheduleRequester;
}

type Screen = { kind: "list" } | { kind: "history" } | { kind: "editor"; project?: string | undefined; name?: string | undefined; chat?: ChatTask | undefined };
const editorOf = (chat: ChatTask): Screen => ({ kind: "editor", project: chat.draft.project, name: chat.draft.replaces, chat });

const IDLE_MS = 30_000;
const RUNNING_MS = 4_000;
/** A run started here is looked for this often until its record appears. */
const STARTED_MS = 60_000;

/** Every scheduled task of every local project: the list, the run history and the editor. */
export function SchedulesView({ visible, projects, projectNames, current, onContinue, onDiscuss, chatTask, request = scheduleRequest }: Props) {
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [data, setData] = useState<readonly DesktopScheduleProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [models, setModels] = useState<ScheduleDesktopAnswers["models"] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [seen, setSeen] = useState<SeenReports>(seenReports);
  const [openRun, setOpenRun] = useState<OpenRun | null>(null);
  const [openResult, setOpenResult] = useState<Waiting | null>(null);
  const [startedAt, setStartedAt] = useState(0);

  // The chat may name a project that Desktop has not opened yet.
  const chatProject = screen.kind === "editor" ? screen.chat?.draft.project : undefined;
  const paths = useMemo(() => (typeof projects === "string" ? [] : [...new Set([...(chatProject ? [chatProject] : []), ...projects])].slice(0, 64)), [projects, chatProject]);
  const pathsKey = paths.join("\n");
  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    setLoading(true);
    try {
      const answer = await request<"list">({ action: "list", projects: pathsKey ? pathsKey.split("\n") : [] });
      if (turn !== latest.current) return;
      setData(answer.projects);
      setError(null);
    } catch (failure) {
      if (turn === latest.current) setError(errMessage(failure));
    } finally {
      if (turn === latest.current) setLoading(false);
    }
  }, [request, pathsKey]);

  const ready = visible && typeof projects !== "string";
  const running = data?.some((project) => project.schedules.some((schedule) => schedule.running)) === true;
  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);
  useEffect(() => {
    if (!ready) return;
    const wait = running || Date.now() - startedAt < STARTED_MS ? RUNNING_MS : IDLE_MS;
    const timer = window.setTimeout(() => void load(), wait);
    return () => window.clearTimeout(timer);
    // `data` starts the next wait after each answer.
  }, [ready, running, startedAt, data, error, load]);

  const loadModels = useCallback(async () => {
    setModelsError(null);
    try {
      setModels(await request<"models">({ action: "models" }));
    } catch (failure) {
      setModelsError(errMessage(failure));
    }
  }, [request]);

  const open = useCallback((next: Screen) => {
    setScreen(next);
    // Read on every visit: a provider may have been connected since.
    if (next.kind === "editor") void loadModels();
  }, [loadModels]);

  /** The editor holds changes made by hand. */
  const touched = useRef(false);
  const onTouched = useCallback((value: boolean) => { touched.current = value; }, []);
  const [waiting, setWaiting] = useState<ChatTask | null>(null);
  const taken = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!chatTask || taken.current === chatTask.nonce) return;
    taken.current = chatTask.nonce;
    if (touched.current) setWaiting(chatTask);
    else open(editorOf(chatTask));
  }, [chatTask, open]);
  const nameOf = useCallback((path: string) => projectNames.get(path) || basename(path), [projectNames]);
  const see = useCallback((project: string, name: string, at: string) => setSeen(markSeen(taskKey(project, name), at)), []);
  const showReport = useCallback((run: TaskRun) => {
    setOpenRun({ project: run.project, name: run.task, run });
    see(run.project, run.task, run.at);
  }, [see]);
  const report = openRun && (
    <RunReport key={openRun.run.id} open={openRun} request={request} onClose={() => setOpenRun(null)}
      onContinue={(text) => { setOpenRun(null); onContinue(openRun.project, text); }} />
  );

  if (screen.kind === "editor") {
    const { chat } = screen;
    const project = data?.find((entry) => entry.path === screen.project);
    if (chat && !project) {
      return (
        <div className="schedules-view" data-schedules="opening">
          <header className="schedules-head">
            <IconButton label="Back to schedules" title="Back" onClick={() => setScreen({ kind: "list" })}><Icon name="arrowLeft" size={16} /></IconButton>
            <h1 className="truncate">{chat.draft.request.name}</h1>
          </header>
          <div className="schedules-body">
            {error ? <Banner tone="danger" role="alert">{error}</Banner>
              : projects === "failed" ? <Banner tone="danger" role="alert">Desktop could not read its list of projects. Restart the app and try again.</Banner>
                : <div className="schedules-loading"><Spinner size={18} label="Opening the task" /></div>}
          </div>
        </div>
      );
    }
    return (
      <>
        <TaskEditor key={chat?.nonce ?? "own"} chat={chat} onTouched={onTouched}
          projects={data ?? []} nameOf={nameOf} project={project} schedule={project?.schedules.find((entry) => entry.name === screen.name)}
          defaultProject={current} models={models} modelsError={modelsError} onRetryModels={() => void loadModels()} request={request}
          onBack={() => setScreen({ kind: "list" })}
          onSaved={(path, name, next) => {
            if (next === "stay") setScreen({ kind: "editor", project: path, name, chat });
            else setScreen({ kind: "list" });
            void load();
          }}
          onChanged={() => void load()} onStarted={() => { setStartedAt(Date.now()); void load(); }}
          onReport={showReport} onContinue={onContinue}
        />
        {waiting ? (
          <Dialog title="Replace your changes?" icon="alert" tone="warn" onClose={() => setWaiting(null)}
            footer={
              <>
                <Button data-autofocus onClick={() => setWaiting(null)}>Keep mine</Button>
                <Button variant="danger" onClick={() => { setWaiting(null); open(editorOf(waiting)); }}>Open the new version</Button>
              </>
            }>
            <p>The chat sent “{waiting.draft.request.name}”. Opening it discards what you changed in this form and did not save.</p>
          </Dialog>
        ) : null}
        {report}
      </>
    );
  }

  const rows = (data ?? []).flatMap((project) => project.schedules.map((schedule) => ({ project, schedule })));
  const waitingResults: Waiting[] = (data ?? []).flatMap((project) => (project.results ?? []).map((result) => ({ ...result, project: project.path })))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const unread = (data ?? []).filter((project) => project.error !== undefined);
  const history = screen.kind === "history";
  const runs: TaskRun[] = rows.flatMap(({ project, schedule }) => schedule.runs.map((run) => ({ ...run, project: project.path, task: schedule.name })))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const first = data === null && !error;

  return (
    <div className="schedules-view" data-schedules={screen.kind}>
      <header className="schedules-head">
        {history ? <IconButton label="Back to schedules" title="Back" onClick={() => setScreen({ kind: "list" })}><Icon name="arrowLeft" size={16} /></IconButton> : null}
        <h1>{history ? "Run history" : "Schedules"}</h1>
        <span className="schedules-head-note">All projects on this computer</span>
        <IconButton size="sm" label="Refresh" title="Refresh" disabled={loading} onClick={() => void load()}>
          {loading ? <Spinner size={13} /> : <Icon name="refresh" size={13} />}
        </IconButton>
        <span className="grow" />
        {history ? null : (
          <>
            <Button onClick={() => setScreen({ kind: "history" })} disabled={rows.length === 0}>Run history</Button>
            {onDiscuss ? <Button onClick={onDiscuss} title="Describe the task to the agent; it suggests the wording and settings">Discuss in chat</Button> : null}
            <Button variant="primary" onClick={() => open({ kind: "editor" })} disabled={!data || data.length === 0}>New task</Button>
          </>
        )}
      </header>
      <div className="schedules-body">
        {projects === "failed" ? <Banner tone="danger" role="alert">Desktop could not read its list of projects. Restart the app and try again.</Banner> : null}
        {error ? <Banner tone="danger" role="alert">{error}</Banner> : null}
        {unread.map((project) => <Banner key={project.path} tone="warn">{nameOf(project.path)}: {project.error}</Banner>)}
        {data?.map((project) => project.resultsError ? <Banner key={project.path} tone="warn">{nameOf(project.path)}, results of tasks: {project.resultsError}</Banner> : null)}
        {history ? null : <WaitingResults results={waitingResults} nameOf={nameOf} onOpen={setOpenResult} />}
        {first && projects !== "failed" ? <div className="schedules-loading"><Spinner size={18} label="Reading schedules" /></div> : null}
        {data && rows.length === 0 && !error ? (
          <EmptyState icon="clock" title={data.length === 0 ? "No projects yet" : "No tasks yet"}
            actions={data.length === 0 ? undefined : <Button onClick={() => open({ kind: "editor" })}>Create a task</Button>}>
            <p>{data.length === 0
              ? "Open a project on this computer first. Projects over SSH keep their schedules on their own host."
              : "A task gives a model your instructions at the times you choose and leaves you a report."}</p>
          </EmptyState>
        ) : null}
        {rows.length === 0 ? null : history ? (
          runs.length === 0 ? <EmptyState icon="history" title="No runs yet"><p>The first report appears here after a task runs.</p></EmptyState>
            : <RunRows runs={runs} taskLabel={(run) => `${run.task} · ${nameOf(run.project)}`} onReport={showReport} onContinue={onContinue} />
        ) : (
          <ul className="schedules-list" aria-label="Scheduled tasks">
            {rows.map(({ project, schedule }) => (
              <TaskRow key={taskKey(project.path, schedule.name)} schedule={schedule} projectName={nameOf(project.path)}
                isNew={hasNewReport(project.path, schedule, seen)}
                onReport={(run) => showReport({ ...run, project: project.path, task: schedule.name })}
                onOpen={() => open({ kind: "editor", project: project.path, name: schedule.name })} />
            ))}
          </ul>
        )}
        {rows.length > 0 && history ? <p className="field-hint">The latest 20 runs of each task.</p> : null}
      </div>
      {report}
      {openResult ? (
        <ResultDialog key={openResult.id} result={openResult} request={request} onClose={() => setOpenResult(null)}
          onDecided={() => { setOpenResult(null); void load(); }} />
      ) : null}
    </div>
  );
}

function TaskRow({ schedule, projectName, isNew, onOpen, onReport }: {
  schedule: DesktopSchedule; projectName: string; isNew: boolean; onOpen: () => void; onReport: (run: DesktopScheduleRun) => void;
}) {
  const { request } = schedule;
  const run = lastTelling(schedule.runs);
  const label = run ? runLabel(run) : undefined;
  // Its timer is gone on purpose.
  const over = schedule.once === "done" || schedule.once === "missed";
  const nothingSince = run && schedule.runs[0] !== run ? schedule.runs.indexOf(run) : 0;
  return (
    <li className="schedules-row" data-task={schedule.name}>
      <div className="schedules-cell">
        <button type="button" className="schedules-name" onClick={onOpen}>{schedule.name}</button>
        <span className="schedules-sub">{projectName}</span>
      </div>
      <div className="schedules-cell">
        <span>{timingPhrase(schedule.request.cadence)}</span>
        <span className="schedules-sub">
          {schedule.once === "done" ? "finished" : schedule.once === "missed" ? "missed" : !schedule.enabled ? "paused" : schedule.once === "due" ? "due now" : schedule.nextRun ? `next: ${momentText(schedule.nextRun)}` : "no next run"}
        </span>
      </div>
      <div className="schedules-cell">
        <span className="truncate" title={request.model}>{request.model}</span>
        <span className="schedules-sub">{request.provider}{request.effort ? ` · effort ${request.effort}` : ""}</span>
      </div>
      <div className="schedules-cell">
        <span className="schedules-badges">
          {schedule.running ? <Badge tone="info">running</Badge> : null}
          {over ? null : !schedule.enabled ? <Badge tone="warn">paused</Badge> : !schedule.installed && schedule.kind !== "digest" ? <Badge tone="danger">timer missing</Badge> : null}
          {run && label ? (
            <>
              {isNew && run.reportPath && !label.problem ? <Badge tone="info">new report</Badge> : <Badge tone={label.tone}>{label.text}</Badge>}
              <span className="schedules-sub">{[momentText(run.at), costText(run.usd)].filter(Boolean).join(" · ")}</span>
            </>
          ) : schedule.running ? null : <Badge tone="neutral">not run yet</Badge>}
        </span>
        {run ? (
          run.reportPath
            ? <button type="button" className="schedules-summary" title="Open the report" onClick={() => onReport(run)}>{run.summary}</button>
            : <span className="schedules-summary">{run.summary}</span>
        ) : null}
        {run?.fallback && !label?.problem ? <span className="schedules-sub">Done by the second model, {run.fallback.model}</span> : null}
        {run?.checkFailed ? <span className="field-error">The check script does not work</span> : null}
        {nothingSince > 0 ? <span className="schedules-sub">{nothingSince === 1 ? "1 check" : `${nothingSince} checks`} since found nothing new</span> : null}
      </div>
      <Button onClick={onOpen}>{label?.problem ? "Fix" : "Open"}</Button>
    </li>
  );
}
