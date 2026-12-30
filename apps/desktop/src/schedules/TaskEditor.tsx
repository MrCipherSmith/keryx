import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ConfigOption } from "../acp/types";
import { SettingsField } from "../assistant/settings/SettingsField";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { useToast } from "../components/Toasts";
import { Dialog, Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import {
  ScheduleRefusal, type DesktopSchedule, type DesktopScheduleModel, type DesktopScheduleProject, type DesktopTaskRequest, type ScheduleDesktopAnswers,
} from "../platform/schedules";
import { ModelPicker } from "../session/ModelPicker";
import type { ChatTask } from "./discuss";
import { RunRows, type TaskRun } from "./RunRows";
import type { ScheduleRequester } from "./SchedulesView";
import {
  CHECK_MAX, GITHUB_ACCESS, INTERPRETERS, PROMPT_MAX, SESSION_PERMISSIONS, TEMPLATES, WORK_KINDS, formErrors, formOf, modelNote, newForm, overlapNote, requestOf, withSession, withSource, withTemplate, withWork, type FieldErrors, type TaskForm,
} from "./taskForm";
import { TimingFields } from "./TimingFields";
import { timingPhrase } from "./timing";

interface Props {
  projects: readonly DesktopScheduleProject[];
  nameOf: (path: string) => string;
  /** The task being edited, and its project; neither for a new task. */
  project?: DesktopScheduleProject | undefined;
  schedule?: DesktopSchedule | undefined;
  defaultProject?: string | undefined;
  /** The task was agreed in a chat: the form starts with it, as a change not saved yet. */
  chat?: ChatTask | undefined;
  /** Whether the user changed what the form started with. */
  onTouched: (touched: boolean) => void;
  models: ScheduleDesktopAnswers["models"] | null;
  modelsError: string | null;
  onRetryModels: () => void;
  request: ScheduleRequester;
  onBack: () => void;
  /** The task was stored: go to the list, or stay on the task that a test run just started for. */
  onSaved: (project: string, name: string, next: "list" | "stay") => void;
  /** The task was changed without its fields: paused, resumed or removed. */
  onChanged: () => void;
  onStarted: () => void;
  onReport: (run: TaskRun) => void;
  onContinue: (project: string, text: string) => void;
}

interface Pending {
  card: readonly string[];
  digest: string;
  trial: boolean;
  project: string;
  request: DesktopTaskRequest;
  replaces?: string;
}

const COMMANDS = [
  { value: "ask", label: "Read the project only", help: "Commands that would need your approval are refused." },
  { value: "trust", label: "Run commands in the sandbox", help: "Commands run in a sandbox that cannot change the project. Destructive ones are refused." },
  { value: "auto", label: "Run every command in the sandbox", help: "Only commands that touch credentials or another hard limit are refused." },
] as const;
const NETWORK = [
  { value: "off", label: "No network" },
  { value: "allowlist", label: "Only the sites I name" },
  { value: "full", label: "Full network" },
] as const;

const modelOption = (models: readonly DesktopScheduleModel[], form: { provider: string; model: string }): ConfigOption => ({
  id: "model", name: "Model", type: "select", currentValue: `${form.provider}/${form.model}`,
  options: models.map((m) => ({ value: `${m.provider}/${m.model}`, name: m.model, description: m.providerLabel, _meta: { keryx: { free: m.free } } })),
});

/** The model's own default, beside the levels it accepts. */
const DEFAULT_EFFORT = "default";
const effortOption = (efforts: readonly string[], effort: TaskForm["effort"]): ConfigOption => ({
  id: "effort", name: "Reasoning effort", type: "select", currentValue: effort ?? DEFAULT_EFFORT,
  options: [DEFAULT_EFFORT, ...efforts].map((value) => ({ value, name: value })),
});

const BACK_TO_CHAT = "Back to the discussion";

export function TaskEditor(props: Props) {
  const { projects, nameOf, project, schedule, models, request, chat, onTouched } = props;
  const toast = useToast();
  const editing = project && schedule ? { project, schedule } : undefined;
  const chatProject = chat && projects.find((entry) => entry.path === chat.draft.project);
  const [form, setForm] = useState<TaskForm>(() => chat && chatProject ? formOf(chatProject, chat.draft) : editing ? formOf(editing.project, editing.schedule)
    : newForm(projects.find((entry) => entry.path === props.defaultProject) ?? projects[0], models?.current ?? null));
  const [initial] = useState(() => JSON.stringify(form));
  const [saved, setSaved] = useState(chat ? "" : initial);
  const [shown, setShown] = useState<FieldErrors>({});
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState<"save" | "test" | "act" | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [ask, setAsk] = useState<"leave" | "remove" | null>(null);
  const now = JSON.stringify(form);
  const dirty = now !== saved;
  /** What the form does not show is kept from here. */
  const base = chat?.draft.request ?? editing?.schedule.request;
  const touched = dirty && now !== initial;
  useEffect(() => {
    onTouched(touched);
    return () => onTouched(false);
  }, [touched, onTouched]);

  // A new task starts with the model keryx uses now, once it is known.
  const suggested = models?.current;
  if (!editing && !form.model && suggested) {
    const next = { ...form, provider: suggested.provider, model: suggested.model };
    setForm(next);
    if (!dirty) setSaved(JSON.stringify(next));
  }

  const set = (change: Partial<TaskForm>) => {
    setForm((current) => ({ ...current, ...change }));
    setShown((errors) => {
      const left = { ...errors };
      for (const key of Object.keys(change)) delete left[({ timing: "when", model: "model", effort: "model", tools: "repos", network: "domains", checkScript: "check", workSources: "work" } as Record<string, keyof FieldErrors>)[key] ?? (key as keyof FieldErrors)];
      return left;
    });
  };

  const fail = (failure: unknown) => setProblems(failure instanceof ScheduleRefusal ? failure.problems : [errMessage(failure)]);

  const act = async (kind: "save" | "test" | "act", work: () => Promise<void>) => {
    setBusy(kind);
    setProblems([]);
    try {
      await work();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(null);
    }
  };

  const draft = (trial: boolean) => {
    const taken = projects.find((entry) => entry.path === form.project)?.schedules.map((entry) => entry.name) ?? [];
    const errors = formErrors(form, editing ? [] : taken);
    setShown(errors);
    if (Object.keys(errors).length > 0) return;
    void act(trial ? "test" : "save", async () => {
      const input = { project: form.project, request: requestOf(form, base), ...(editing ? { replaces: editing.schedule.name } : {}) };
      const answer = await request<"draft">({ action: "draft", ...input });
      setPending({ ...input, card: answer.card, digest: answer.digest, trial });
    });
  };

  const testRun = () => {
    if (!editing || dirty) return draft(true);
    void act("test", async () => {
      await request<"run">({ action: "run", project: editing.project.path, name: editing.schedule.name });
      toast({ level: "ok", title: "Run started" });
      props.onStarted();
    });
  };

  const confirm = (yes: boolean) => {
    const asked = pending;
    setPending(null);
    if (!yes || !asked) return;
    void act(asked.trial ? "test" : "save", async () => {
      const { card: _card, ...input } = asked;
      const answer = await request<"confirm">({ action: "confirm", ...input });
      setSaved(JSON.stringify(form));
      if (answer.note) toast({ level: "error", title: "Saved, but the run did not start", body: answer.note });
      else toast({ level: "ok", title: asked.trial ? "Saved paused. The test run started." : "Task saved", ...(chat && !asked.trial ? { action: { label: BACK_TO_CHAT, run: chat.onReturn } } : {}) });
      if (answer.started) props.onStarted();
      props.onSaved(asked.project, answer.name, asked.trial ? "stay" : "list");
    });
  };

  const change = (action: "pause" | "resume" | "remove") => {
    if (!editing) return;
    void act("act", async () => {
      await request<typeof action>({ action, project: editing.project.path, name: editing.schedule.name });
      toast({ level: "ok", title: action === "pause" ? "Task paused" : action === "resume" ? "Timer turned on" : "Task removed" });
      props.onChanged();
      if (action === "remove") props.onBack();
    });
  };

  const isTask = !editing || editing.schedule.kind === "task";
  // A one-time task that ran, or whose time passed, has no timer left to pause or turn on.
  const over = editing?.schedule.once === "done" || editing?.schedule.once === "missed";
  const paused = editing !== undefined && !editing.schedule.enabled;
  const runs: TaskRun[] = editing?.schedule.runs.map((run) => ({ ...run, project: editing.project.path, task: editing.schedule.name })) ?? [];
  // After a test run that finished well, turning the timer on is the next step.
  const tested = paused && !over && !dirty && runs[0]?.outcome === "ok";
  const problemCount = Object.keys(shown).length;

  return (
    <div className="schedules-view" data-schedules="editor">
      <header className="schedules-head">
        <IconButton label="Back to schedules" title="Back" onClick={() => (dirty && isTask ? setAsk("leave") : props.onBack())}><Icon name="arrowLeft" size={16} /></IconButton>
        <h1 className="truncate">{editing ? editing.schedule.name : "New task"}</h1>
        {editing ? <Badge tone={over ? "neutral" : paused ? "warn" : "ok"}>{over ? (editing.schedule.once === "done" ? "finished" : "missed") : paused ? "paused" : "on"}</Badge> : null}
        {editing?.schedule.running ? <Badge tone="info">running</Badge> : null}
        {editing ? <span className="schedules-head-note truncate">{nameOf(editing.project.path)}</span> : null}
        <span className="grow" />
        {busy ? <Spinner label="Working" /> : null}
        {chat ? <Button onClick={chat.onReturn}><Icon name="chat" size={14} /> {BACK_TO_CHAT}</Button> : null}
        {editing ? (
          <>
            <Button variant="ghost" disabled={busy !== null} onClick={() => setAsk("remove")}>Remove</Button>
            {over ? null : (
              <Button disabled={busy !== null || (paused && dirty)} title={paused && dirty ? "Save or test your changes first" : undefined} onClick={() => change(paused ? "resume" : "pause")}>
                {paused ? "Turn on" : "Pause"}
              </Button>
            )}
          </>
        ) : null}
        <Button disabled={busy !== null || editing?.schedule.running === true} onClick={testRun}>{editing && !dirty ? "Run now" : "Test run"}</Button>
        {isTask ? <Button variant="primary" disabled={busy !== null || (editing !== undefined && !dirty)} onClick={() => draft(false)}>Save</Button> : null}
      </header>
      <div className="schedules-body">
        {problems.length > 0 || problemCount > 0 ? (
          <div className="schedules-alerts">
            {problems.length > 0 ? (
              <Banner tone="danger" role="alert">
                {problems.length === 1 ? problems[0] : <ul className="schedules-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
              </Banner>
            ) : null}
            {problemCount > 0 ? <Banner tone="danger" role="alert">{problemCount === 1 ? "One field needs" : `${problemCount} fields need`} your attention: {Object.values(shown).join(" ")}</Banner> : null}
          </div>
        ) : null}
        {chat && dirty ? <Banner tone="info" role="status">Filled in from your discussion. Nothing is saved until you press Save.</Banner> : null}
        {tested ? (
          runs[0]?.checkFailed
            ? <Banner tone="warn" role="status">The test run is done, but the check script does not work: {runs[0].checkFailed}</Banner>
            : <Banner tone="info" role="status">The test run is done. Read its report, then turn the timer on.</Banner>
        ) : null}
        <div className="schedules-editor">
          <div className="schedules-main">
            {isTask ? (
              <section className="schedules-card" aria-label="What to do">
                <div className="segmented schedules-kind" role="group" aria-label="Kind of task">
                  {([[false, "Write a report"], [true, "Work on code"]] as const).map(([work, label]) => (
                    <button key={label} type="button" aria-pressed={form.work === work} onClick={() => set(withWork(form, work, projects.find((entry) => entry.path === form.project)))}>{label}</button>
                  ))}
                </div>
                {form.work ? <WorkFields form={form} errors={shown} set={set} /> : (
                <div className="schedules-templates" role="group" aria-label="Start from a template">
                  <span className="field-hint">Start from a template</span>
                  {TEMPLATES.map((template) => (
                    <Button key={template.id} size="sm" onClick={() => {
                      const before = form;
                      set(withTemplate(form, template));
                      if (before.prompt.trim()) toast({ level: "info", title: "Template applied", action: { label: "Undo", run: () => setForm(before) } });
                    }}>{template.label}</Button>
                  ))}
                </div>
                )}
                <SettingsField label={form.work ? "Notes for the agent (optional)" : "What to do"} error={shown.prompt}
                  hint={<span className="schedules-count"><span>Write as you would in a chat: paragraphs, lists and quotes are kept.</span>
                    <span data-over={form.prompt.length > PROMPT_MAX || undefined}>{form.prompt.length.toLocaleString("en-US")} / {PROMPT_MAX.toLocaleString("en-US")}</span></span>}>
                  {(control) => <textarea {...control} className="schedules-prompt" rows={form.work ? 5 : 14} value={form.prompt} spellCheck data-notes={form.work || undefined}
                    placeholder={form.work ? "Run the tests before you finish. Do not touch the generated files." : "Look at the open pull requests and tell me which ones wait for me."} onChange={(e) => set({ prompt: e.target.value })} />}
                </SettingsField>
                {editing ? null : (
                  <div className="schedules-pair">
                    <SettingsField label="Name" error={shown.name} hint="Letters, digits and dashes.">
                      {(control) => <input {...control} type="text" value={form.name} autoCapitalize="off" autoCorrect="off" spellCheck={false}
                        onChange={(e) => set({ name: e.target.value.replace(/\s+/g, "-") })} />}
                    </SettingsField>
                    <SettingsField label="Project" error={shown.project} hint="Projects over SSH are not listed.">
                      {(control) => (
                        <select {...control} value={form.project} onChange={(e) => {
                          const next = projects.find((entry) => entry.path === e.target.value);
                          const old = projects.find((entry) => entry.path === form.project);
                          // Follows the project until the field was edited.
                          const untouched = form.repos === (old?.repos ?? []).slice(0, 1).join(", ");
                          set({ project: e.target.value, ...(untouched ? { repos: (next?.repos ?? []).slice(0, 1).join(", ") } : {}) });
                        }}>
                          {projects.map((entry) => <option key={entry.path} value={entry.path}>{nameOf(entry.path)}</option>)}
                        </select>
                      )}
                    </SettingsField>
                  </div>
                )}
              </section>
            ) : (
              <Banner>
                {editing?.schedule.kind === "digest" ? "This is a GitHub digest" : "This is an automatic review of one pull request"}
                {" "}({timingPhrase(editing?.schedule.request.cadence ?? "")}). Its settings are changed with <code>keryx schedule</code> in a terminal; here you can run, pause and remove it.
              </Banner>
            )}
            {editing ? (
              <section className="schedules-card" aria-label="Recent runs">
                <h2>Recent runs</h2>
                {runs.length > 0 ? <RunRows runs={runs} onReport={props.onReport} onContinue={props.onContinue} />
                  : <p className="field-hint">{editing.schedule.running ? "The first run is in progress." : "This task has not run yet."}</p>}
              </section>
            ) : null}
          </div>
          {isTask ? (
            <div className="schedules-side">
              <section className="schedules-card" aria-label="When">
                <TimingFields timing={form.timing} error={shown.when} onChange={(timing) => set({ timing })} />
              </section>
              <section className="schedules-card" aria-label="Model">
                <ModelField label="Provider and model" value={form} empty="Choose a model" effort={form.effort} withEffort models={models?.models} error={shown.model}
                  loadError={props.modelsError} onRetry={props.onRetryModels}
                  // Levels belong to a model: another one starts with its own default.
                  onPick={(provider, model) => set({ provider, model, effort: undefined })} onEffort={(effort) => set({ effort })} />
                {form.work ? null : <ModelField label="If it does not answer" value={form.fallback ?? { provider: "", model: "" }} empty="No second model" models={models?.models} error={shown.fallback}
                  hint={form.fallback ? "Starts the task again, with the same time limit." : undefined}
                  onPick={(provider, model) => set({ fallback: { provider, model } })} onClear={() => set({ fallback: undefined })} />}
                <SettingsField label={form.work ? "Stop work on one item after, minutes" : "Stop a run after, minutes"} error={shown.maxMinutes} hint={overlapNote(form)}>
                  {(control) => <input {...control} type="number" min={1} step={1} className="schedules-short" value={form.maxMinutes} onChange={(e) => set({ maxMinutes: e.target.value })} />}
                </SettingsField>
              </section>
              <section className="schedules-card" aria-label="Access">
                <AccessFields form={form} errors={shown} set={set} />
              </section>
              {form.work ? null : <section className="schedules-card" aria-label="Check first">
                <CheckFields form={form} program={editing?.schedule.request.gate?.command} error={shown.check} set={set} />
              </section>}
            </div>
          ) : null}
        </div>
      </div>
      {pending ? (
        <Dialog title={pending.trial ? "Save paused and run once?" : pending.replaces ? "Save the changes?" : "Save this task?"} icon="clock" width={680} onClose={() => confirm(false)} bodyLabel="What will be saved"
          footer={
            <>
              <Button onClick={() => confirm(false)}>Cancel</Button>
              <Button variant="primary" data-autofocus onClick={() => confirm(true)}>{pending.trial ? "Save and run once" : "Save"}</Button>
            </>
          }>
          {pending.trial ? <p>{paused || !editing ? "The timer stays off." : "This also turns the timer off."} Turn it on when you like the report.</p> : null}
          <pre className="out-pre schedules-confirm">{pending.card.join("\n")}</pre>
        </Dialog>
      ) : null}
      {ask ? (
        <Dialog title={ask === "leave" ? "Leave without saving?" : `Remove ${editing?.schedule.name}?`} icon="alert" tone={ask === "remove" ? "danger" : "warn"} onClose={() => setAsk(null)}
          footer={
            <>
              <Button data-autofocus onClick={() => setAsk(null)}>{ask === "leave" ? "Keep editing" : "Cancel"}</Button>
              <Button variant="danger" onClick={() => { setAsk(null); if (ask === "leave") props.onBack(); else change("remove"); }}>{ask === "leave" ? "Discard changes" : "Remove"}</Button>
            </>
          }>
          <p>{ask === "leave" ? "Your changes to this task are not saved." : "Its timer is uninstalled and it stops running. The reports of its past runs stay in the project."}</p>
        </Dialog>
      ) : null}
    </div>
  );
}

interface ModelFieldProps {
  label: string;
  /** What is chosen now; an empty model is none. */
  value: { provider: string; model: string };
  empty: string;
  effort?: TaskForm["effort"];
  /** This choice has a reasoning effort. */
  withEffort?: boolean;
  hint?: string;
  models: readonly DesktopScheduleModel[] | undefined;
  error?: string | undefined;
  /** The choice is not the same model with another effort. */
  onPick: (provider: string, model: string) => void;
  onEffort?: (effort: TaskForm["effort"]) => void;
  onClear?: () => void;
  loadError?: string | null;
  onRetry?: () => void;
}

function ModelField({ label, value, empty, effort, withEffort, hint, models, error, onPick, onEffort, onClear, loadError, onRetry }: ModelFieldProps) {
  const [open, setOpen] = useState(false);
  const [freeOnly, setFreeOnly] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const note = modelNote(models, value);
  const efforts = models?.find((m) => m.provider === value.provider && m.model === value.model)?.efforts ?? [];
  return (
    <>
      <div className="field">
        <span className="field-label" id={`${id}-label`}>{label}</span>
        <button ref={button} type="button" className="schedules-model" aria-labelledby={`${id}-label ${id}-value`} aria-haspopup="dialog" aria-expanded={open}
          disabled={!models} onClick={() => setOpen((on) => !on)}>
          <span id={`${id}-value`} className="truncate">{value.model ? <><strong>{value.model}</strong> <span className="schedules-sub">{value.provider}{effort ? ` · effort ${effort}` : ""}</span></> : empty}</span>
          {models || loadError ? <Icon name="chevronDown" size={12} /> : <Spinner size={12} />}
        </button>
        {note ? <span className={note.found ? "field-hint" : "field-error"}>{note.text}</span> : null}
        {hint ? <span className="field-hint">{hint}</span> : null}
        {onClear && value.model ? <span><Button size="sm" onClick={onClear}>Use no second model</Button></span> : null}
        {error ? <span className="field-error" role="alert">{error}</span> : null}
        {loadError ? <span className="field-error" role="alert">{loadError} <Button size="sm" onClick={onRetry}>Try again</Button></span> : null}
      </div>
      {open && models ? (
        <ModelPicker anchor={button.current} model={modelOption(models, value)} thoughtLevel={!withEffort ? null : efforts.length > 0 ? effortOption(efforts, effort) : undefined}
          effortNote="For the runs of this task." freeOnly={freeOnly} onFreeOnly={setFreeOnly} placement="below"
          onPick={(option, picked) => {
            if (option === "effort") return onEffort?.(efforts.find((level) => level === picked));
            const slash = picked.indexOf("/");
            onPick(picked.slice(0, slash), picked.slice(slash + 1));
          }}
          onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function AccessFields({ form, errors, set }: { form: TaskForm; errors: FieldErrors; set: (change: Partial<TaskForm>) => void }) {
  const commands = COMMANDS.find((entry) => entry.value === form.commands)!;
  const place = form.work ? null : (
    <SettingsField label="Where it runs" hint={form.session
      ? "A new session of the project, in auto mode, with its settings, skills, connected tools, folios and GitHub account. It can change the project. You can open the session later."
      : "Only looks: it cannot change the project or its folios, and has only the access you give it here."}>
      {(control) => (
        <select {...control} value={form.session ? "session" : "sandbox"} onChange={(e) => set(withSession(form, e.target.value === "session"))}>
          <option value="session">In a project session</option>
          <option value="sandbox">In a read-only sandbox</option>
        </select>
      )}
    </SettingsField>
  );
  if (place && form.session) {
    return (
      <>
        {place}
        <fieldset className="field schedules-allow">
          <legend className="field-label">May do without asking me</legend>
          {SESSION_PERMISSIONS.map(({ id, label }) => (
            <label key={id} className="field-check">
              <input type="checkbox" checked={form.sessionAllow.includes(id)}
                onChange={(e) => set({ sessionAllow: SESSION_PERMISSIONS.map((entry) => entry.id).filter((other) => (other === id ? e.target.checked : form.sessionAllow.includes(other))) })} />
              {label}
            </label>
          ))}
          <span className="field-hint">Without these it sends nothing to GitHub. It never merges, pushes to the default branch, approves or releases. Keryx checks this by reading the commands, so a script or a connected tool that sends by itself is not seen.</span>
        </fieldset>
      </>
    );
  }
  return (
    <>
      {place}
      <SettingsField label="Commands" hint={commands.help}>
        {(control) => (
          <select {...control} value={form.commands} onChange={(e) => set({ commands: e.target.value as TaskForm["commands"] })}>
            {COMMANDS.filter((entry) => !form.work || entry.value !== "ask").map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        )}
      </SettingsField>
      {form.work ? 
        <SettingsField label="Repository" error={errors.repos} hint="Where the task looks for work, with your GitHub account. Its commands have no network.">
          {(control) => <input {...control} type="text" value={form.repos} placeholder="owner/name" spellCheck={false} onChange={(e) => set({ repos: e.target.value })} />}
        </SettingsField>
       : <>
      <SettingsField label="Network for commands">
        {(control) => (
          <select {...control} value={form.network} onChange={(e) => set({ network: e.target.value as TaskForm["network"] })}>
            {NETWORK.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        )}
      </SettingsField>
      {form.network === "allowlist" ? (
        <SettingsField label="Sites" error={errors.domains} hint="Separate with commas, for example api.example.com, *.example.org.">
          {(control) => <input {...control} type="text" value={form.domains} spellCheck={false} onChange={(e) => set({ domains: e.target.value })} />}
        </SettingsField>
      ) : null}
      <fieldset className="field">
        <legend className="field-label">Read from GitHub</legend>
        {GITHUB_ACCESS.map((group) => {
          const on = group.tools.filter((tool) => form.tools.includes(tool)).length;
          const part = on > 0 && on < group.tools.length ? ` (${on} of ${group.tools.length} tools)` : "";
          return (
            <label key={group.id} className="field-check">
              <input type="checkbox" checked={on > 0} onChange={(e) => {
                const others = form.tools.filter((tool) => !(group.tools as readonly string[]).includes(tool));
                set({ tools: e.target.checked ? [...others, ...group.tools] : others });
              }} />
              {group.label}{part}
            </label>
          );
        })}
      </fieldset>
      {form.tools.length > 0 ? (
        <SettingsField label="Repositories" error={errors.repos} hint="Separate with commas. The task reads them with your GitHub account.">
          {(control) => <input {...control} type="text" value={form.repos} placeholder="owner/name" spellCheck={false} onChange={(e) => set({ repos: e.target.value })} />}
        </SettingsField>
      ) : null}
      </>}
    </>
  );
}

/** What a task that works on code looks for, and what it may send by itself. */
function WorkFields({ form, errors, set }: { form: TaskForm; errors: FieldErrors; set: (change: Partial<TaskForm>) => void }) {
  return (
    <>
      <fieldset className="field">
        <legend className="field-label">What to work on</legend>
        {WORK_KINDS.map(({ source, label }) => (
          <label key={source} className="field-check">
            <input type="checkbox" checked={form.workSources.includes(source)} onChange={(e) => set(withSource(form, source, e.target.checked))} />
            {label}
          </label>
        ))}
        {errors.work ? <span className="field-error" role="alert">{errors.work}</span> : null}
      </fieldset>
      <div className="schedules-pair">
        <SettingsField label="Items in one run" error={errors.workMax} hint="When nothing is new, the model is not started.">
          {(control) => <input {...control} type="number" min={1} max={10} step={1} className="schedules-short" value={form.workMax} onChange={(e) => set({ workMax: e.target.value })} />}
        </SettingsField>
        {form.workSources.includes("issues") ? (
          <SettingsField label="Only issues with the label" hint="Empty for all issues assigned to you.">
            {(control) => <input {...control} type="text" value={form.workLabel} spellCheck={false} onChange={(e) => set({ workLabel: e.target.value })} />}
          </SettingsField>
        ) : null}
      </div>
      <fieldset className="field schedules-allow">
        <legend className="field-label">May do without asking me</legend>
        {WORK_KINDS.map(({ source, permission }) => permission ? (
          <label key={permission.id} className="field-check">
            <input type="checkbox" disabled={!form.workSources.includes(source)} checked={form.workAllow.includes(permission.id)}
              onChange={(e) => set({ workAllow: e.target.checked ? [...form.workAllow, permission.id] : form.workAllow.filter((id) => id !== permission.id) })} />
            {permission.label}
          </label>
        ) : null)}
        <span className="field-hint">Everything else waits for you on the Schedules screen. The task never merges, never pushes to the default branch, and never opens a pull request without you.</span>
      </fieldset>
    </>
  );
}

function CheckFields({ form, program, error, set }: { form: TaskForm; program?: readonly string[] | undefined; error?: string | undefined; set: (change: Partial<TaskForm>) => void }): ReactNode {
  if (program) {
    return <p className="field-hint">Before each run keryx starts <code>{program.join(" ")}</code> and calls the model only when it prints something. Change it with <code>keryx schedule</code>.</p>;
  }
  return (
    <>
      <label className="field-check">
        <input type="checkbox" checked={form.check} onChange={(e) => set({ check: e.target.checked })} />
        <strong>Check first if there is work</strong>
      </label>
      <p className="field-hint">A short script runs before the model. When it prints nothing, the model is not started and the run costs nothing.</p>
      {form.check ? (
        <>
          <SettingsField label="Script" error={error} hint="It starts in an empty folder, outside the sandbox, as you and with your network. It cannot read this project: ask GitHub or another service instead.">
            {(control) => <textarea {...control} className="schedules-script" rows={6} maxLength={CHECK_MAX} spellCheck={false} value={form.checkScript}
              placeholder={"gh pr list --repo owner/name --search \"review-requested:@me\" --json number,title --jq '.[] | \"#\\(.number) \\(.title)\"'"} onChange={(e) => set({ checkScript: e.target.value })} />}
          </SettingsField>
          <SettingsField label="Language">
            {(control) => (
              <select {...control} value={form.checkInterpreter} onChange={(e) => set({ checkInterpreter: e.target.value as TaskForm["checkInterpreter"] })}>
                {INTERPRETERS.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            )}
          </SettingsField>
          <label className="field-check">
            <input type="checkbox" checked={form.checkOnlyNew} onChange={(e) => set({ checkOnlyNew: e.target.checked })} />
            Start only for lines it has not printed before
          </label>
        </>
      ) : null}
    </>
  );
}
