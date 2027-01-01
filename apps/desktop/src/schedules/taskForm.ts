// The editor's fields, to the request keryx drafts and back.
import type { DesktopSchedule, DesktopScheduleModel, DesktopScheduleProject, DesktopTaskRequest } from "../platform/schedules";
import { DEFAULT_TIMING, timingOf, timingPreview, timingToCadence, type Timing } from "./timing";

/** keryx's own limits (`../../../../src/trigger/config.ts`), said before a draft is refused for them. */
export const PROMPT_MAX = 20_000;
export const CHECK_MAX = 8000;

export const INTERPRETERS = ["sh", "bash", "python3", "node"] as const;

/** The GitHub tools a task may use, all of them read-only. */
export const GITHUB_ACCESS = [
  { id: "pulls", label: "Pull requests and their checks", tools: ["gh.pr.list", "gh.pr.view", "gh.pr.checks", "gh.pr.comments", "gh.pr.review-requested"] },
  { id: "issues", label: "Issues", tools: ["gh.issue.list", "gh.issue.view", "gh.issue.assigned"] },
  { id: "ci", label: "CI runs", tools: ["gh.run.list", "gh.run.failed"] },
] as const;

type Work = NonNullable<DesktopTaskRequest["work"]>;
export type WorkSource = Work["sources"][number];
export type WorkPermission = NonNullable<Work["allow"]>[number];

/** What a task that works on code may look for, and what it may send by itself for that kind of work. */
export const WORK_KINDS: readonly { source: WorkSource; label: string; permission?: { id: WorkPermission; label: string } }[] = [
  { source: "prs", label: "Repair my open pull requests: conflicts, failed CI, review comments", permission: { id: "push-fixes", label: "Push fixes to the branches of my own pull requests" } },
  { source: "issues", label: "Fix open issues assigned to me" },
  { source: "reviews", label: "Review pull requests that ask for my review", permission: { id: "publish-reviews", label: "Publish reviews as comments in my name" } },
];

export type SessionPermission = NonNullable<NonNullable<DesktopTaskRequest["session"]>["allow"]>[number];

/** What a task in a project session may send to GitHub by itself; nothing unless the user says so for this task. */
export const SESSION_PERMISSIONS: readonly { id: SessionPermission; label: string }[] = [
  { id: "push-branches", label: "Push to branches and open pull requests" },
  { id: "post-comments", label: "Post comments, and reviews as comments, in my name" },
];

/** A session and work on code take longer than a report from the sandbox. */
const LONG_MINUTES = "30";
const SANDBOX_MINUTES = "10";

export interface TaskForm {
  project: string;
  name: string;
  prompt: string;
  /** Works on the project's code and prepares fixes and reviews, instead of writing a report. */
  work: boolean;
  workSources: readonly WorkSource[];
  workLabel: string;
  workMax: string;
  /** What it may send to GitHub without asking. */
  workAllow: readonly WorkPermission[];
  /** Runs in a new session of the project, in auto mode, instead of the read-only sandbox. */
  session: boolean;
  sessionAllow: readonly SessionPermission[];
  timing: Timing;
  provider: string;
  model: string;
  /** Reasoning effort; undefined for the model's own default. */
  effort: DesktopTaskRequest["effort"];
  /** Does the task when the first model does not answer. */
  fallback: DesktopTaskRequest["fallback"];
  maxMinutes: string;
  commands: "ask" | "trust" | "auto";
  network: "off" | "full" | "allowlist";
  domains: string;
  tools: string[];
  repos: string;
  /** A script that says whether there is work before the model starts. */
  check: boolean;
  checkScript: string;
  checkInterpreter: (typeof INTERPRETERS)[number];
  checkOnlyNew: boolean;
}

export interface TaskTemplate {
  id: string;
  label: string;
  name: string;
  prompt: string;
  timing: Partial<Timing>;
  tools: readonly string[];
}

const access = (id: (typeof GITHUB_ACCESS)[number]["id"]): readonly string[] => GITHUB_ACCESS.find((group) => group.id === id)!.tools;

export const TEMPLATES: readonly TaskTemplate[] = [
  {
    id: "pulls", label: "Pull request overview", name: "pr-overview", tools: access("pulls"), timing: { mode: "days", time: "09:00" },
    prompt: "Look at the open pull requests of this project.\n\n1. For each one, say whether CI is green and who has to act next.\n2. List separately the ones that have waited for my review or reply for more than a day.\n3. Do not retell the changes unless there is a question about them.\n\nIf nothing waits for me, answer in one line: \"Nothing waits for you\".",
  },
  {
    id: "ci", label: "Failed CI", name: "failed-ci", tools: [...access("ci"), "gh.pr.checks", "gh.pr.view"], timing: { mode: "daily", repeat: true, every: 60, from: 9, to: 21 },
    prompt: "Look at the CI runs of this project that failed since the last report.\n\nFor each failure, name the job and the step that failed, quote the line that shows the reason, and say whether it looks like a problem in the change, a flaky test or the infrastructure. Suggest the next step.\n\nIf nothing failed, answer in one line: \"CI is green\".",
  },
  {
    id: "commits", label: "Commit summary", name: "commit-summary", tools: [], timing: { mode: "days", days: [5], time: "17:00" },
    prompt: "Summarise the commits made in this project during the last seven days.\n\nGroup them by what changed for the people who use the project, not by file. Name anything unfinished or risky separately. Keep it under 20 lines.",
  },
  {
    id: "docs", label: "Outdated docs", name: "outdated-docs", tools: [], timing: { mode: "days", days: [1], time: "10:00" },
    prompt: "Compare this project's documentation with its code.\n\nFind statements that are no longer true: commands, flags, file paths, defaults and described behaviour. For each one, give the document and line, what it says, what the code does now, and the corrected text.\n\nReport only what you checked in the code. If everything matches, answer in one line.",
  },
];

export function newForm(project: DesktopScheduleProject | undefined, model: { provider: string; model: string } | null): TaskForm {
  return {
    project: project?.path ?? "", name: "", prompt: "",
    work: false, workSources: [], workLabel: "", workMax: "3", workAllow: [], session: true, sessionAllow: [], timing: { ...DEFAULT_TIMING, mode: "days" },
    provider: model?.provider ?? "", model: model?.model ?? "", effort: undefined, fallback: undefined, maxMinutes: LONG_MINUTES, commands: "ask", network: "off", domains: "",
    tools: [], repos: (project?.repos ?? []).slice(0, 1).join(", "),
    check: false, checkScript: "", checkInterpreter: "sh", checkOnlyNew: true,
  };
}

export function formOf(project: DesktopScheduleProject, { request }: Pick<DesktopSchedule, "request">): TaskForm {
  const script = request.gate?.script;
  return {
    ...newForm(project, request),
    name: request.name,
    prompt: request.prompt,
    work: request.work !== undefined,
    workSources: request.work?.sources ?? [],
    workLabel: request.work?.issueLabel ?? "",
    workMax: String(request.work?.maxItems ?? 3),
    workAllow: request.work?.allow ?? [],
    session: request.session !== undefined,
    sessionAllow: request.session?.allow ?? [],
    timing: timingOf(request.cadence),
    effort: request.effort,
    fallback: request.fallback,
    // A request without a limit, such as one prepared in a chat, runs with the one `keryx schedule` gives its kind of task.
    maxMinutes: request.maxSeconds !== undefined ? String(request.maxSeconds / 60) : request.session || request.work ? LONG_MINUTES : SANDBOX_MINUTES,
    commands: request.permissionMode ?? "ask",
    network: request.network ?? "off",
    domains: (request.domains ?? []).join(", "),
    tools: [...(request.tools ?? [])],
    repos: (request.repos?.length ? request.repos : project.repos.slice(0, 1)).join(", "),
    check: request.gate !== undefined,
    checkScript: script?.text ?? "",
    checkInterpreter: script?.interpreter ?? "sh",
    checkOnlyNew: request.gate ? request.gate.onlyNew === true : true,
  };
}

/**
 * Changes what kind of task it is. Work on code needs commands and more time, takes its GitHub access from the kinds of
 * work, and has no second model, network or check script.
 */
export function withWork(form: TaskForm, work: boolean, project?: DesktopScheduleProject): TaskForm {
  if (work === form.work) return form;
  const own = (project?.repos ?? []).slice(0, 1).join(", ");
  return work
    ? { ...form, work, commands: form.commands === "ask" ? "trust" : form.commands, maxMinutes: form.maxMinutes === SANDBOX_MINUTES ? LONG_MINUTES : form.maxMinutes, tools: [], repos: own || form.repos }
    : { ...form, work, commands: "ask", maxMinutes: form.maxMinutes === LONG_MINUTES && !form.session ? SANDBOX_MINUTES : form.maxMinutes, tools: [] };
}

/** Moves a task between a project session and the read-only sandbox. What it may send goes with the session. */
export function withSession(form: TaskForm, session: boolean): Partial<TaskForm> {
  if (session === form.session) return {};
  const [from, to] = session ? [SANDBOX_MINUTES, LONG_MINUTES] : [LONG_MINUTES, SANDBOX_MINUTES];
  return { session, sessionAllow: [], maxMinutes: form.maxMinutes === from ? to : form.maxMinutes };
}

/** Turns one kind of work on or off. What it may send by itself goes with it, so turning it on again starts with nothing allowed. */
export function withSource(form: TaskForm, source: WorkSource, on: boolean): Pick<TaskForm, "workSources" | "workAllow"> {
  const permission = WORK_KINDS.find((kind) => kind.source === source)?.permission?.id;
  return {
    workSources: WORK_KINDS.map((kind) => kind.source).filter((other) => (other === source ? on : form.workSources.includes(other))),
    workAllow: form.workAllow.filter((allowed) => allowed !== permission || on),
  };
}

export function withTemplate(form: TaskForm, template: TaskTemplate): TaskForm {
  return { ...withWork(form, false), name: form.name || template.name, prompt: template.prompt, tools: [...template.tools], timing: { ...DEFAULT_TIMING, ...template.timing } };
}

const listOf = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);

export type FieldName = "project" | "name" | "prompt" | "when" | "model" | "fallback" | "maxMinutes" | "domains" | "repos" | "check" | "work" | "workMax";
export type FieldErrors = Partial<Record<FieldName, string>>;

/** What to fix before keryx is asked. keryx checks everything again and has the last word. */
export function formErrors(form: TaskForm, taken: readonly string[] = []): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.project) errors.project = "Choose a project.";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(form.name)) errors.name = "Use up to 64 letters, digits and dashes, starting with a letter or a digit.";
  else if (taken.includes(form.name)) errors.name = "This project already has a task with this name.";
  if (!form.prompt.trim() && !form.work) errors.prompt = "Say what to do.";
  else if (form.prompt.length > PROMPT_MAX) errors.prompt = `Shorten the text to ${PROMPT_MAX.toLocaleString("en-US")} characters.`;
  const when = timingToCadence(form.timing);
  if ("problem" in when) errors.when = when.problem;
  if (!form.provider || !form.model) errors.model = "Choose a model.";
  if (!form.work && form.fallback && form.fallback.provider === form.provider && form.fallback.model === form.model) errors.fallback = "Choose another model than the first one.";
  const minutes = Number(form.maxMinutes);
  if (!(Math.round(minutes * 60) > 0)) errors.maxMinutes = "Enter a number of minutes.";
  if (form.work) {
    if (form.workSources.length === 0) errors.work = "Choose at least one kind of work.";
    const items = Number(form.workMax);
    if (!(Number.isInteger(items) && items >= 1 && items <= 10)) errors.workMax = "Enter a number from 1 to 10.";
    return errors;
  }
  if (!form.session && form.network === "allowlist" && listOf(form.domains).length === 0) errors.domains = "Name at least one site.";
  if (!form.session && form.tools.length > 0) {
    const repos = listOf(form.repos);
    if (repos.length === 0) errors.repos = "Name the repository the task may read, as owner/name.";
    else if (repos.some((repo) => !/^[^/\s]+\/[^/\s]+$/.test(repo))) errors.repos = "Write each repository as owner/name.";
  }
  if (form.check && !form.checkScript.trim()) errors.check = "Write the check, or turn it off.";
  return errors;
}

/** `base` is the request being edited: what the form does not show (rates, ports, a check's limits) is carried over. */
export function requestOf(form: TaskForm, base?: DesktopTaskRequest): DesktopTaskRequest {
  const when = timingToCadence(form.timing);
  const { rates, effort: _effort, fallback: _fallback, domains: _domains, ports, tools: _tools, repos: _repos, gate, work: _work, session: _session, permissionMode: _mode, network: _network, ...rest } = base ?? ({} as Partial<DesktopTaskRequest>);
  const sameModel = base?.provider === form.provider && base.model === form.model;
  return {
    ...rest,
    name: form.name,
    cadence: "cadence" in when ? when.cadence : "",
    prompt: form.prompt,
    provider: form.provider,
    model: form.model,
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.fallback && !form.work ? { fallback: form.fallback } : {}),
    // Another model has another price; keryx fills in the one it knows.
    ...(sameModel && rates ? { rates } : {}),
    maxSeconds: Math.round(Number(form.maxMinutes) * 60),
    ...(form.work ? workOf(form) : {
      ...(form.session ? { session: { allow: form.sessionAllow } } : {
        permissionMode: form.commands,
        network: form.network,
        ...(form.network === "allowlist" ? { domains: listOf(form.domains), ...(ports ? { ports } : {}) } : {}),
        ...(form.tools.length > 0 ? { tools: form.tools, repos: listOf(form.repos) } : {}),
      }),
      ...(gate?.command
        ? { gate }
        : form.check
          ? { gate: { ...gate, script: { text: form.checkScript, interpreter: form.checkInterpreter }, onlyNew: form.checkOnlyNew } }
          : {}),
    }),
  };
}

function workOf(form: TaskForm): Partial<DesktopTaskRequest> {
  const repos = listOf(form.repos);
  const label = form.workLabel.trim();
  return {
    permissionMode: form.commands,
    network: "off",
    // keryx adds the tools the work needs and, without a name here, the project's own repository.
    ...(form.tools.length > 0 ? { tools: form.tools } : {}),
    ...(repos.length > 0 ? { repos } : {}),
    work: {
      sources: form.workSources,
      ...(label && form.workSources.includes("issues") ? { issueLabel: label } : {}),
      maxItems: Number(form.workMax),
      allow: form.workAllow,
    },
  };
}

/** A run that may still be going when the next one is due: that next one is skipped. */
export function overlapNote(form: TaskForm, now = new Date()): string | undefined {
  const when = timingToCadence(form.timing);
  // Work on code has the time for each item; the second model of a report starts the task again, with the same time.
  const limit = Number(form.maxMinutes) * (form.work ? Number(form.workMax) : form.fallback ? 2 : 1);
  if (!("cadence" in when) || !(limit > 0)) return undefined;
  const closest = timingPreview(when.cadence, now).closest;
  return closest !== undefined && limit >= closest
    ? `A run may take up to ${limit} min, and the next one starts after ${closest} min. A run that is due while another is going is skipped.` : undefined;
}

export function modelNote(models: readonly DesktopScheduleModel[] | undefined, form: Pick<TaskForm, "provider" | "model">): { found: boolean; text: string } | undefined {
  if (!models || !form.model) return undefined;
  const choice = models.find((m) => m.provider === form.provider && m.model === form.model);
  if (!choice) return { found: false, text: "This model is not among your connected providers." };
  const price = choice.free ? "free" : choice.rates ? `$${choice.rates.inputUsdPerMTok} in / $${choice.rates.outputUsdPerMTok} out per 1M tokens` : "price not known";
  return { found: true, text: `Connected · ${price}` };
}
