// The wire contract of `keryx schedule desktop`: one JSON request on stdin, one JSON answer on
// stdout. Types and constants only, with no import: Keryx Desktop's web view compiles this file.

export const SCHEDULE_DESKTOP_VERSION = 1;
/** The most projects one `list` reads. */
export const SCHEDULE_DESKTOP_MAX_PROJECTS = 64;
/** The largest request accepted: a full prompt and a gate script, with room for JSON escapes. */
export const SCHEDULE_DESKTOP_MAX_INPUT_BYTES = 256 * 1024;

/**
 * What a task asks for: `ScheduleRequest` of `../trigger/schedules.ts` without a digest and a review, which this screen
 * does not create. Written out here so that the web view does not compile the scheduler; `./schedule-desktop.ts` checks
 * at compile time that the two agree.
 */
export interface DesktopTaskRequest {
  readonly name: string;
  /** Five cron fields, or for one run its local time, `2027-01-05T10:00`. */
  readonly cadence: string;
  readonly prompt: string;
  readonly provider: string;
  readonly model: string;
  /** Absent: the model's own default. */
  readonly effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  /** Does the task when the first model does not answer or its key is not accepted. */
  readonly fallback?: { readonly provider: string; readonly model: string };
  readonly rates?: { readonly inputUsdPerMTok: number; readonly outputUsdPerMTok: number };
  readonly ceilingUsd?: number;
  readonly maxSeconds?: number;
  readonly permissionMode?: "ask" | "trust" | "auto";
  readonly network?: "off" | "full" | "allowlist";
  readonly domains?: readonly string[];
  readonly ports?: readonly number[];
  readonly tools?: readonly string[];
  readonly repos?: readonly string[];
  readonly gate?: {
    readonly command?: readonly string[];
    readonly script?: { readonly text: string; readonly interpreter?: "sh" | "bash" | "python3" | "node" };
    readonly onlyNew?: boolean;
    readonly timeoutSeconds?: number;
    readonly fallbackIntervalMinutes?: number;
    readonly failOn?: readonly string[];
  };
  /**
   * Runs in a new session of the project, in auto mode, with the project's own settings and tools. `allow`: what it may
   * send to GitHub without asking. The sandbox's settings (`permissionMode`, `network`, `domains`, `ports`, `tools`,
   * `repos`) are left out then. Absent: the read-only sandbox.
   */
  readonly session?: { readonly allow?: readonly ("push-branches" | "post-comments")[] };
  /** A schedule that works on code. `allow`: what it may send to GitHub without asking. `prompt` is then optional notes. */
  readonly work?: {
    readonly sources: readonly ("prs" | "issues" | "reviews")[];
    readonly issueLabel?: string;
    readonly maxItems?: number;
    readonly allow?: readonly ("push-fixes" | "publish-reviews")[];
  };
}

/** One finished run, newest first in every list. Every text is one line with control characters removed. */
export interface DesktopScheduleRun {
  /** What `run-detail` takes. */
  readonly id: string;
  readonly at: string;
  readonly outcome: string;
  /** Why the run refused to start, as a code. */
  readonly refusal?: string;
  /** The run report's own summary when the agent gave one, else the record's detail. */
  readonly summary: string;
  /** Why the check script failed in a run that called the model all the same (the periodic full run of a broken check). */
  readonly checkFailed?: string;
  /** The second model, `provider/model`, when it did the run or tried to, and why the task's own model did not. */
  readonly fallback?: { readonly model: string; readonly reason: string };
  /** Absent when the cost is not known. */
  readonly usd?: number;
  /** The project session the run worked in. */
  readonly sessionId?: string;
  /** Project-relative path of the report file, when the run wrote one. */
  readonly reportPath?: string;
}

export interface DesktopSchedule {
  readonly name: string;
  /** Only a `task` can be edited; a digest and a review are managed from the CLI. */
  readonly kind: "task" | "digest" | "review";
  readonly cron: string;
  readonly enabled: boolean;
  /** The OS timer is present. False on an enabled schedule means it never fires. */
  readonly installed: boolean;
  /** A run is in progress now. */
  readonly running: boolean;
  readonly nextRun?: string;
  /** Where a one-time schedule stands. Once it is `done` or `missed` its timer is gone, and it needs a new time to run again. */
  readonly once?: "waiting" | "due" | "done" | "missed";
  /** What the editor opens with. */
  readonly request: DesktopTaskRequest;
  readonly runs: readonly DesktopScheduleRun[];
}

/** What a task that works on code prepared and did not send. It waits for the operator. */
export interface DesktopWaitingResult {
  readonly id: string;
  /** The task that prepared it. */
  readonly schedule: string;
  readonly kind: "pr-fix" | "issue-fix" | "review";
  /** Of the pull request or the issue. */
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** Why the task picked it. */
  readonly reason: string;
  /** What the agent says it did, in lines. */
  readonly summary: string;
  readonly at: string;
}

export interface DesktopScheduleProject {
  readonly path: string;
  /** Why this project's schedules could not be read. The other projects are still answered. */
  readonly error?: string;
  /** `owner/name` of the project's GitHub remotes, `origin` first. */
  readonly repos: readonly string[];
  readonly schedules: readonly DesktopSchedule[];
  /** Results that wait for the operator, newest first. Absent in an answer of an older keryx. */
  readonly results?: readonly DesktopWaitingResult[];
  /** Why some results are not listed. */
  readonly resultsError?: string;
}

export interface DesktopScheduleModel {
  readonly provider: string;
  readonly model: string;
  /** The provider's shown name: an account's own name, else the provider id. */
  readonly providerLabel: string;
  readonly free: boolean;
  /** Reasoning effort levels a task may name for the model, lowest first; empty when it has none or they are unknown. */
  readonly efforts: readonly NonNullable<DesktopTaskRequest["effort"]>[];
  readonly rates?: { readonly inputUsdPerMTok: number; readonly outputUsdPerMTok: number };
}

/** One waiting result in one project. */
interface ResultTarget {
  readonly project: string;
  readonly id: string;
}

/** A schedule in one project. */
interface Target {
  readonly project: string;
  readonly name: string;
}

export interface ScheduleDraftInput {
  readonly project: string;
  readonly request: DesktopTaskRequest;
  /** The schedule this request replaces (an edit). Absent: a new schedule. */
  readonly replaces?: string;
}

export type ScheduleDesktopRequest =
  | { readonly action: "list"; readonly projects: readonly string[] }
  | { readonly action: "models" }
  | ({ readonly action: "run-detail"; readonly runId: string } & Target)
  | ({ readonly action: "draft" } & ScheduleDraftInput)
  /** `digest` is the draft's: a draft that came out differently is refused, so only what was shown is stored. */
  | ({ readonly action: "confirm"; readonly digest: string; readonly trial?: boolean } & ScheduleDraftInput)
  /** Everything that publishing the result would send. */
  | ({ readonly action: "result-card" } & ResultTarget)
  /** `digest` is the card's: when GitHub or the result changed since, nothing is sent. */
  | ({ readonly action: "result-publish"; readonly digest: string } & ResultTarget)
  | ({ readonly action: "result-discard" } & ResultTarget)
  | ({ readonly action: "pause" | "resume" | "remove" | "run" } & Target);

export interface DesktopRunSection {
  readonly text: string;
  readonly truncated: boolean;
  readonly missing?: string;
}

export interface ScheduleDesktopAnswers {
  readonly list: { readonly projects: readonly DesktopScheduleProject[] };
  readonly models: { readonly models: readonly DesktopScheduleModel[]; readonly current: { readonly provider: string; readonly model: string } | null };
  readonly "run-detail": { readonly run: DesktopScheduleRun; readonly report: DesktopRunSection; readonly log: DesktopRunSection };
  readonly draft: { readonly card: readonly string[]; readonly digest: string };
  readonly confirm: { readonly name: string; readonly paused: boolean; readonly started: boolean; readonly note?: string };
  readonly "result-card": { readonly title: string; readonly card: readonly string[]; readonly digest: string };
  readonly "result-publish": { readonly url?: string };
  readonly "result-discard": { readonly id: string };
  readonly pause: { readonly name: string };
  readonly resume: { readonly name: string };
  readonly remove: { readonly name: string };
  readonly run: { readonly name: string };
}

export type ScheduleDesktopAction = ScheduleDesktopRequest["action"];

export type ScheduleDesktopAnswer<A extends ScheduleDesktopAction = ScheduleDesktopAction> =
  | ({ readonly version: typeof SCHEDULE_DESKTOP_VERSION; readonly ok: true } & ScheduleDesktopAnswers[A])
  | { readonly version: typeof SCHEDULE_DESKTOP_VERSION; readonly ok: false; readonly problems: readonly string[] };
