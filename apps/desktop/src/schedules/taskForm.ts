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

export interface TaskForm {
  project: string;
  name: string;
  prompt: string;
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
    project: project?.path ?? "", name: "", prompt: "", timing: { ...DEFAULT_TIMING, mode: "days" },
    provider: model?.provider ?? "", model: model?.model ?? "", effort: undefined, fallback: undefined, maxMinutes: "10", commands: "ask", network: "off", domains: "",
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
    timing: timingOf(request.cadence),
    effort: request.effort,
    fallback: request.fallback,
    maxMinutes: String((request.maxSeconds ?? 600) / 60),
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

export function withTemplate(form: TaskForm, template: TaskTemplate): TaskForm {
  return { ...form, name: form.name || template.name, prompt: template.prompt, tools: [...template.tools], timing: { ...DEFAULT_TIMING, ...template.timing } };
}

const listOf = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);

export type FieldName = "project" | "name" | "prompt" | "when" | "model" | "fallback" | "maxMinutes" | "domains" | "repos" | "check";
export type FieldErrors = Partial<Record<FieldName, string>>;

/** What to fix before keryx is asked. keryx checks everything again and has the last word. `base`: the request being edited. */
export function formErrors(form: TaskForm, taken: readonly string[] = [], base?: DesktopTaskRequest): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.project) errors.project = "Choose a project.";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(form.name)) errors.name = "Use up to 64 letters, digits and dashes, starting with a letter or a digit.";
  else if (taken.includes(form.name)) errors.name = "This project already has a task with this name.";
  if (!form.prompt.trim() && base?.work === undefined) errors.prompt = "Say what to do.";
  else if (form.prompt.length > PROMPT_MAX) errors.prompt = `Shorten the text to ${PROMPT_MAX.toLocaleString("en-US")} characters.`;
  const when = timingToCadence(form.timing);
  if ("problem" in when) errors.when = when.problem;
  if (!form.provider || !form.model) errors.model = "Choose a model.";
  if (form.fallback && form.fallback.provider === form.provider && form.fallback.model === form.model) errors.fallback = "Choose another model than the first one.";
  const minutes = Number(form.maxMinutes);
  if (!(Math.round(minutes * 60) > 0)) errors.maxMinutes = "Enter a number of minutes.";
  if (form.network === "allowlist" && listOf(form.domains).length === 0) errors.domains = "Name at least one site.";
  if (form.tools.length > 0) {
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
  const { rates, effort: _effort, fallback: _fallback, domains: _domains, ports, tools: _tools, repos: _repos, gate, ...rest } = base ?? ({} as Partial<DesktopTaskRequest>);
  const sameModel = base?.provider === form.provider && base.model === form.model;
  return {
    ...rest,
    name: form.name,
    cadence: "cadence" in when ? when.cadence : "",
    prompt: form.prompt,
    provider: form.provider,
    model: form.model,
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.fallback ? { fallback: form.fallback } : {}),
    // Another model has another price; keryx fills in the one it knows.
    ...(sameModel && rates ? { rates } : {}),
    maxSeconds: Math.round(Number(form.maxMinutes) * 60),
    permissionMode: form.commands,
    network: form.network,
    ...(form.network === "allowlist" ? { domains: listOf(form.domains), ...(ports ? { ports } : {}) } : {}),
    ...(form.tools.length > 0 ? { tools: form.tools, repos: listOf(form.repos) } : {}),
    ...(gate?.command
      ? { gate }
      : form.check
        ? { gate: { ...gate, script: { text: form.checkScript, interpreter: form.checkInterpreter }, onlyNew: form.checkOnlyNew } }
        : {}),
  };
}

/** A run that may still be going when the next one is due: that next one is skipped. */
export function overlapNote(form: TaskForm, now = new Date()): string | undefined {
  const when = timingToCadence(form.timing);
  // The second model starts the task again, with the same time.
  const limit = Number(form.maxMinutes) * (form.fallback ? 2 : 1);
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
