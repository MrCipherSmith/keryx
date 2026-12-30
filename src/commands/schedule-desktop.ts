// `keryx schedule desktop`: the machine side of Keryx Desktop's Schedules screen. One JSON request on
// stdin, one JSON answer on stdout (`./schedule-desktop-contract.ts`).
//
// Why not the `/schedule` slash command the session panel uses: the screen covers every project, not the one
// whose session is open, and a prompt must arrive as it was typed, which a command line does not guarantee.
//
// Confirmation keeps the rule of `../trigger/schedules.ts`: nothing is written before the operator says yes to
// the card. This process does not live between the two halves, so `draft` answers the card with a digest of the
// exact entry, and `confirm` drafts again and stores only when the digest is the same. A gate script, a granted
// binary or a schedule that changed meanwhile gives another digest, and the operator is shown a new card.
//
// Who may call it: Desktop sets KERYX_DESKTOP_SCHEDULES=1, and a call from an agent's shell (KERYX_TOOL_CALL=1)
// is refused as in `./schedule.ts`. The approval floor treats `schedule desktop` like `schedule add`
// (`../lib/command-risk.ts`).

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { cardSafe } from "../lib/card-safe";
import { isLockHeld } from "../lib/fs";
import { loadShellConfig } from "../lib/shell-config";
import { reviewRepositories } from "../review/board-github";
import { loadModelProfiles, profileKey } from "../harness/routing/model-profile";
import type { AcpModelChoice } from "../acp/models";
import { isReasoningEffortLevel } from "../lib/reasoning-effort";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import {
  confirmSchedule,
  confirmScheduleEdit,
  draftSchedule,
  draftScheduleEdit,
  findSchedule,
  listSchedules,
  nestedAgentScheduleRefusal,
  pauseStoredSchedule,
  removeSchedule,
  resumeStoredSchedule,
  scheduleRequestOf,
  type DraftContext,
  type DraftResult,
  type ScheduleDraft,
  type ScheduleRequest,
  type ScheduleSummary,
  type StoredSchedule,
} from "../trigger/schedules";
import { readScheduleReport } from "../trigger/store";
import { createTriggerRunNow, type RunNowSpawn } from "../tui/trigger-run-now";
import { discardProposal, listProposals, previewProposal, publishProposal, type PublishDeps } from "./schedule-proposals";
import { readScheduleRun, runIdOf } from "./schedule-runs";
import { defaultCheckCredential, defaultCheckEffort, scheduleEffortLevels } from "./schedule-checks";
import { dispatchLockPath } from "./trigger-dispatch";
import {
  SCHEDULE_DESKTOP_MAX_INPUT_BYTES,
  SCHEDULE_DESKTOP_MAX_PROJECTS,
  SCHEDULE_DESKTOP_VERSION,
  type DesktopSchedule,
  type DesktopScheduleModel,
  type DesktopScheduleProject,
  type DesktopScheduleRun,
  type DesktopTaskRequest,
  type DesktopWaitingResult,
  type ScheduleDesktopAnswers,
  type ScheduleDesktopRequest,
  type ScheduleDraftInput,
} from "./schedule-desktop-contract";

const RUNS_PER_SCHEDULE = 20;
const SUMMARY_CHARS = 200;
const RESULT_CHARS = 4000;

/** Seams for tests. Production passes none. */
export interface ScheduleDesktopDeps extends Pick<DraftContext, "host" | "now" | "resolveProgram" | "accountOf" | "checkCredential" | "checkEffort"> {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly spawn?: RunNowSpawn;
  readonly modelChoices?: () => Promise<readonly AcpModelChoice[]>;
  readonly configDir?: string;
  readonly publish?: PublishDeps;
}

/** A refusal the operator reads, as opposed to a fault. */
class Refused extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join("; "));
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function text(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== "string" || value.trim().length === 0) throw new Refused([`${field}: required`]);
  return value;
}

/** A project's folder, as Desktop names it: absolute, and there. */
function projectRoot(value: unknown): string {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new Refused(["project: must be an absolute path"]);
  let isDirectory = false;
  try {
    isDirectory = statSync(value).isDirectory();
  } catch {
    // Reported below.
  }
  if (!isDirectory) throw new Refused([`project: ${value} is not a folder on this computer`]);
  return value;
}

/** Fields whose type `draftSchedule` relies on. What the values mean is checked there, by the rules every surface shares. */
type TaskRequest = Omit<ScheduleRequest, "digest" | "review">;
/** Fails to compile when the wire type and the scheduler's request drift apart. */
type SameRequest = [TaskRequest, DesktopTaskRequest] extends [DesktopTaskRequest, TaskRequest] ? true : false;
const REQUEST_FIELDS_TYPED: Readonly<Record<SameRequest extends true ? keyof TaskRequest : never, (value: unknown) => boolean>> = {
  name: (v) => typeof v === "string",
  cadence: (v) => typeof v === "string",
  prompt: (v) => typeof v === "string",
  provider: (v) => typeof v === "string",
  model: (v) => typeof v === "string",
  effort: (v) => typeof v === "string" && isReasoningEffortLevel(v),
  fallback: (v) => isRecord(v) && typeof v["provider"] === "string" && typeof v["model"] === "string",
  rates: (v) => isRecord(v) && typeof v["inputUsdPerMTok"] === "number" && typeof v["outputUsdPerMTok"] === "number",
  ceilingUsd: (v) => typeof v === "number",
  maxSeconds: (v) => typeof v === "number",
  permissionMode: (v) => v === "ask" || v === "trust" || v === "auto",
  network: (v) => v === "off" || v === "full" || v === "allowlist",
  domains: (v) => strings(v),
  ports: (v) => Array.isArray(v) && v.every((x) => Number.isInteger(x)),
  tools: (v) => strings(v),
  repos: (v) => strings(v),
  gate: (v) => isRecord(v),
  session: (v) => isRecord(v) && (v["allow"] === undefined || strings(v["allow"])),
  work: (v) => isRecord(v) && strings(v["sources"]) && (v["allow"] === undefined || strings(v["allow"])),
};
const REQUEST_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = REQUEST_FIELDS_TYPED;
const REQUIRED_FIELDS = ["name", "cadence", "prompt", "provider", "model"] as const;

const strings = (value: unknown): boolean => Array.isArray(value) && value.every((x) => typeof x === "string");

/** The request, or every reason it is not one. A field this version does not know is refused, never dropped: it may be a limit. */
function scheduleRequest(value: unknown): TaskRequest {
  if (!isRecord(value)) throw new Refused(["request: required"]);
  const problems: string[] = [];
  for (const field of REQUIRED_FIELDS) {
    if (field === "prompt" && value["prompt"] === "" && value["work"] !== undefined) continue;
    if (typeof value[field] !== "string" || (value[field] as string).trim().length === 0) problems.push(`${field}: required`);
  }
  for (const [field, given] of Object.entries(value)) {
    const valid = REQUEST_FIELDS[field];
    if (valid === undefined) problems.push(`${field}: not known to this version of keryx`);
    else if (given !== undefined && !valid(given)) problems.push(`${field}: invalid value`);
  }
  if (problems.length > 0) throw new Refused([...new Set(problems)]);
  return value as unknown as TaskRequest;
}

function draftInput(raw: Record<string, unknown>): ScheduleDraftInput {
  const replaces = raw["replaces"];
  if (replaces !== undefined && typeof replaces !== "string") throw new Refused(["replaces: invalid value"]);
  return { project: projectRoot(raw["project"]), request: scheduleRequest(raw["request"]), ...(replaces !== undefined ? { replaces } : {}) };
}

export function parseScheduleDesktopRequest(raw: unknown): ScheduleDesktopRequest {
  if (!isRecord(raw)) throw new Refused(["the request is not a JSON object"]);
  const action = raw["action"];
  switch (action) {
    case "list": {
      const projects = raw["projects"];
      if (!strings(projects)) throw new Refused(["projects: must be a list of paths"]);
      if ((projects as string[]).length > SCHEDULE_DESKTOP_MAX_PROJECTS) throw new Refused([`projects: at most ${SCHEDULE_DESKTOP_MAX_PROJECTS}`]);
      return { action, projects: projects as string[] };
    }
    case "models":
      return { action };
    case "run-detail":
      return { action, project: projectRoot(raw["project"]), name: text(raw, "name"), runId: text(raw, "runId") };
    case "draft":
      return { action, ...draftInput(raw) };
    case "confirm":
      return { action, ...draftInput(raw), digest: text(raw, "digest"), trial: raw["trial"] === true };
    case "result-card":
    case "result-discard":
      return { action, project: projectRoot(raw["project"]), id: text(raw, "id") };
    case "result-publish":
      return { action, project: projectRoot(raw["project"]), id: text(raw, "id"), digest: text(raw, "digest") };
    case "pause":
    case "resume":
    case "remove":
    case "run":
      return { action, project: projectRoot(raw["project"]), name: text(raw, "name") };
    default:
      throw new Refused([`action: ${JSON.stringify(action)} is not known to this version of keryx`]);
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function line(value: string): string {
  const one = cardSafe(value).replace(/\s*⏎\s*|\s+/g, " ").trim();
  return one.length > SUMMARY_CHARS ? `${one.slice(0, SUMMARY_CHARS - 1)}…` : one;
}

/** The first line of what the agent wrote: the summary of a run whose agent gave no structured one. */
async function reportOpening(root: string, record: TriggerRunRecord): Promise<string | undefined> {
  const reportPath = record.agentTask?.reportPath;
  if ((record.outcome !== "ok" && record.outcome !== "blocked") || reportPath === undefined) return undefined;
  const read = await readScheduleReport(root, record.trigger, reportPath);
  const body = read.ok ? read.text.split(/^## Report[ \t]*$/m, 2)[1] : undefined;
  return body?.split("\n").map((text) => text.replace(/^[\s#>*-]+|[*_`]+/g, "").trim()).find((text) => /[\p{L}\p{N}]/u.test(text));
}

async function runRow(root: string, record: TriggerRunRecord): Promise<DesktopScheduleRun> {
  const task = record.agentTask;
  const summary = task?.runReport?.blockReason ?? task?.runReport?.summary ?? (await reportOpening(root, record));
  // A record's detail ends with the report's path and the sandbox line, which the screen shows on their own.
  const detail = task?.reportPath !== undefined ? record.detail.split(` → ${task.reportPath}`, 1)[0]! : record.detail;
  return {
    id: runIdOf(record),
    at: record.at,
    outcome: record.outcome,
    ...(task?.refusal !== undefined ? { refusal: task.refusal } : {}),
    summary: line(summary !== undefined && summary.trim().length > 0 ? summary : detail),
    ...(task?.gate?.fallbackAt !== undefined ? { checkFailed: line(task.gate.reason ?? "the check failed") } : {}),
    ...(task?.fallback !== undefined ? { fallback: { model: line(`${task.fallback.provider}/${task.fallback.model}`), reason: line(task.fallback.reason) } } : {}),
    ...(record.cost.recorded ? { usd: record.cost.usd } : {}),
    ...(task?.sessionId !== undefined ? { sessionId: cardSafe(task.sessionId) } : {}),
    ...(task?.reportPath !== undefined ? { reportPath: cardSafe(task.reportPath) } : {}),
  };
}

/** What the editor opens with. A digest and a review are not edited here, so their own settings stay out. */
function requestOf(row: ScheduleSummary): TaskRequest {
  const { digest: _digest, review: _review, ...request } = scheduleRequestOf(row.entry as StoredSchedule);
  return request;
}

/** The results that wait for the operator. One that cannot be read is said to be there, never dropped. */
async function readResults(root: string): Promise<Pick<DesktopScheduleProject, "results" | "resultsError">> {
  const reads = await listProposals(root).catch((error: unknown) => [{ ok: false as const, id: "", reason: errorText(error) }]);
  const results = reads.flatMap((read): DesktopWaitingResult[] => {
    if (!read.ok || read.proposal.status !== "pending") return [];
    const { id, schedule, kind, number, title, url, reason, summary, createdAt } = read.proposal;
    return [{ id, schedule, kind, number, title: line(title), url, reason: line(reason), summary: summary.slice(0, RESULT_CHARS).split("\n").map(cardSafe).join("\n"), at: createdAt }];
  });
  const unread = reads.flatMap((read) => (read.ok ? [] : [line(read.reason)]));
  return { results, ...(unread.length > 0 ? { resultsError: unread.join("; ") } : {}) };
}

async function readProject(root: string, deps: ScheduleDesktopDeps): Promise<DesktopScheduleProject> {
  try {
    projectRoot(root);
    const read = await readTriggerRuns(root);
    // Schedules whose run record is damaged are still listed; saying "never ran" would be wrong.
    const unreadable = read.state === "unreadable" ? `the run history could not be read: ${read.reason}` : undefined;
    const records = read.state === "present" ? read.records.filter((r) => r.outcome !== "reserved" && r.outcome !== "reservation-resolved") : [];
    const [rows, repos, waiting] = await Promise.all([
      listSchedules(root, { records, ...(deps.host !== undefined ? { host: deps.host } : {}), ...(deps.now !== undefined ? { now: deps.now } : {}) }),
      reviewRepositories(root).catch(() => []),
      readResults(root),
    ]);
    const schedules = await Promise.all(rows.map(async (row): Promise<DesktopSchedule> => {
      const running = await isLockHeld(dispatchLockPath(root, `schedule-${row.name}`));
      const { digest, review } = row.entry.action;
      return {
        name: row.name,
        kind: digest !== undefined ? "digest" : review !== undefined ? "review" : "task",
        cron: row.cron,
        enabled: row.enabled,
        installed: row.installed,
        running,
        ...(row.nextRun !== undefined ? { nextRun: row.nextRun.toISOString() } : {}),
        ...(row.once !== undefined ? { once: row.once.state } : {}),
        request: requestOf(row),
        runs: await Promise.all(records.filter((r) => r.trigger === row.name).slice(-RUNS_PER_SCHEDULE).reverse().map((r) => runRow(root, r))),
      };
    }));
    return { path: root, repos, schedules, ...waiting, ...(unreadable !== undefined ? { error: unreadable } : {}) };
  } catch (error) {
    return { path: root, repos: [], schedules: [], error: errorText(error) };
  }
}

/** USD per million tokens when keryx knows the model's price. */
function knownRates(provider: string, model: string, configDir?: string): ScheduleRequest["rates"] {
  try {
    const profile = loadModelProfiles(configDir)[profileKey(provider, model)];
    const input = profile?.priceInputPerMillion.value;
    const output = profile?.priceOutputPerMillion.value;
    return typeof input === "number" && typeof output === "number" ? { inputUsdPerMTok: input, outputUsdPerMTok: output } : undefined;
  } catch {
    return undefined;
  }
}

async function readModels(deps: ScheduleDesktopDeps): Promise<ScheduleDesktopAnswers["models"]> {
  const saved = loadShellConfig(deps.configDir);
  const current = saved.provider !== undefined && saved.model !== undefined ? { provider: saved.provider, model: saved.model } : null;
  const list =
    deps.modelChoices ??
    (async () => {
      // The model picker's own source; loaded only here because it pulls in every provider.
      const { shellModelSource, savedEndpointFor } = await import("./acp");
      if (current === null) throw new Refused(["No model is set up yet. Connect a provider in keryx first."]);
      const baseUrl = savedEndpointFor(current.provider, deps.configDir);
      return shellModelSource(
        { providerId: current.provider, modelId: current.model, ...(baseUrl !== undefined ? { baseUrl } : {}) },
        deps.configDir !== undefined ? { configDir: deps.configDir } : {},
      ).choices();
    });
  const models = (await list()).map((choice): DesktopScheduleModel => {
    const rates = knownRates(choice.providerId, choice.modelId, deps.configDir);
    return {
      provider: choice.providerId,
      model: choice.modelId,
      providerLabel: choice.description ?? choice.providerId,
      free: choice.free === true,
      efforts: scheduleEffortLevels(choice.providerId, choice.modelId, deps.configDir),
      ...(rates !== undefined ? { rates } : {}),
    };
  });
  return { models, current };
}

// ---------------------------------------------------------------------------
// Draft and confirm
// ---------------------------------------------------------------------------

function draftContext(root: string, deps: ScheduleDesktopDeps): DraftContext {
  return {
    projectRoot: root,
    checkCredential: deps.checkCredential ?? defaultCheckCredential,
    checkEffort: deps.checkEffort ?? defaultCheckEffort,
    ...(deps.host !== undefined ? { host: deps.host } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
    ...(deps.resolveProgram !== undefined ? { resolveProgram: deps.resolveProgram } : {}),
    ...(deps.accountOf !== undefined ? { accountOf: deps.accountOf } : {}),
  };
}

async function draftOf(input: ScheduleDraftInput, deps: ScheduleDesktopDeps): Promise<ScheduleDraft> {
  const { project: root, replaces } = input;
  // The price only labels the report, so it is filled in rather than asked for. An edit that keeps the model keeps its price.
  const stored = replaces !== undefined ? scheduleRequestOf(findSchedule(root, replaces)) : undefined;
  const sameModel = stored?.provider === input.request.provider && stored.model === input.request.model;
  const rates = input.request.rates ?? (sameModel ? undefined : knownRates(input.request.provider, input.request.model, deps.configDir));
  const request: ScheduleRequest = { ...input.request, ...(rates !== undefined ? { rates } : {}) };
  const context = draftContext(root, deps);
  const drafted: DraftResult = await (replaces !== undefined ? draftScheduleEdit(replaces, request, context) : draftSchedule(request, context));
  if (!drafted.ok) throw new Refused(drafted.problems);
  return drafted.draft;
}

/** Covers what would be stored and installed, and the schedule it replaces. */
function digestOf(draft: ScheduleDraft): string {
  return createHash("sha256").update(JSON.stringify([draft.entry, draft.cron, draft.edit?.previousHash])).digest("hex");
}

const cardDigest = (title: string, lines: readonly string[]): string => createHash("sha256").update(JSON.stringify([title, lines])).digest("hex");

/** Send one waiting result, if what would go out is still what the operator saw. */
async function publishResult({ project, id, digest }: Extract<ScheduleDesktopRequest, { action: "result-publish" }>, deps: ScheduleDesktopDeps): Promise<ScheduleDesktopAnswers["result-publish"]> {
  const sent = await publishProposal(project, id, { by: "operator", confirm: async (title, lines) => cardDigest(title, lines) === digest }, deps.publish);
  if (sent === undefined) throw new Refused(["Something changed after this was shown. Nothing was sent. Open the result again."]);
  return sent.resultUrl !== undefined ? { url: sent.resultUrl } : {};
}

/** Start one run in the background; it outlives this process. */
async function startRun(root: string, name: string, deps: ScheduleDesktopDeps): Promise<void> {
  const runner = createTriggerRunNow({ root, ...(deps.spawn !== undefined ? { spawn: deps.spawn } : {}) });
  const run = runner.run(name, { schedule: true, evenIfPaused: true });
  // A refusal to start settles at once; a started run settles when it ends, long after this process.
  const early = await Promise.race([run, new Promise<undefined>((resolve) => setTimeout(resolve, 50))]);
  if (early?.refusal !== undefined) throw new Refused([early.refusal]);
  if (early !== undefined && early.exitCode === 127) throw new Refused([early.output.trim()]);
}

async function confirm(input: Extract<ScheduleDesktopRequest, { action: "confirm" }>, deps: ScheduleDesktopDeps): Promise<ScheduleDesktopAnswers["confirm"]> {
  const { project: root } = input;
  const draft = await draftOf(input, deps);
  if (digestOf(draft) !== input.digest) {
    throw new Refused(["Something this task depends on changed after the card was shown. Nothing was saved. Review the new card."]);
  }
  const host = deps.host ?? {};
  const now = deps.now?.();
  let stored: { readonly name: string; readonly paused: boolean };
  if (draft.edit !== undefined) {
    const { name, timer } = await confirmScheduleEdit(root, draft, host, now);
    stored = { name, paused: timer === "paused" };
  } else {
    stored = { name: (await confirmSchedule(root, draft, host, now)).name, paused: false };
  }
  if (input.trial !== true) return { ...stored, started: false };
  if (!stored.paused) await pauseStoredSchedule(root, stored.name, host);
  try {
    await startRun(root, stored.name, deps);
    return { name: stored.name, paused: true, started: true };
  } catch (error) {
    // The task is stored: failing the whole call would invite a second, refused save.
    return { name: stored.name, paused: true, started: false, note: errorText(error) };
  }
}

export async function runScheduleDesktop(request: ScheduleDesktopRequest, deps: ScheduleDesktopDeps = {}): Promise<ScheduleDesktopAnswers[ScheduleDesktopRequest["action"]]> {
  const host = deps.host ?? {};
  switch (request.action) {
    case "list":
      return { projects: await Promise.all([...new Set(request.projects)].map((root) => readProject(root, deps))) };
    case "models":
      return readModels(deps);
    case "run-detail": {
      const read = await readScheduleRun(request.project, request.name, request.runId);
      if (!read.ok) throw new Refused([read.reason]);
      const records = await readTriggerRuns(request.project);
      const record = records.state === "present" ? [...records.records].reverse().find((r) => r.trigger === request.name && r.outcome !== "reserved" && runIdOf(r) === request.runId) : undefined;
      if (record === undefined) throw new Refused(["This run is no longer in the history."]);
      return { run: await runRow(request.project, record), report: read.detail.report, log: read.detail.log };
    }
    case "draft": {
      const draft = await draftOf(request, deps);
      return { card: draft.card, digest: digestOf(draft) };
    }
    case "confirm":
      return confirm(request, deps);
    case "result-card": {
      const { title, lines } = await previewProposal(request.project, request.id, deps.publish);
      return { title, card: lines, digest: cardDigest(title, lines) };
    }
    case "result-publish":
      return publishResult(request, deps);
    case "result-discard":
      return { id: (await discardProposal(request.project, request.id, deps.now?.())).id };
    case "pause":
      await pauseStoredSchedule(request.project, request.name, host);
      return { name: request.name };
    case "resume":
      await resumeStoredSchedule(request.project, request.name, host, deps.now?.());
      return { name: request.name };
    case "remove":
      await removeSchedule(request.project, request.name, host);
      return { name: request.name };
    case "run":
      await startRun(request.project, request.name, deps);
      return { name: request.name };
  }
}

async function readInput(input: AsyncIterable<Uint8Array | string>): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const part = Buffer.from(chunk);
    bytes += part.length;
    if (bytes > SCHEDULE_DESKTOP_MAX_INPUT_BYTES) throw new Refused(["the request is too large"]);
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Refused(["the request is not valid JSON"]);
  }
}

/** `keryx schedule desktop`. A refusal is an answer (`ok: false`), so the exit code is 0 unless the caller may not use it. */
export async function scheduleDesktopCommand(
  deps: ScheduleDesktopDeps & { readonly input?: AsyncIterable<Uint8Array | string>; readonly print?: (line: string) => void } = {},
): Promise<void> {
  const env = deps.env ?? process.env;
  const nested = nestedAgentScheduleRefusal(env);
  if (nested !== undefined || env["KERYX_DESKTOP_SCHEDULES"] !== "1") {
    console.error(`keryx schedule desktop: ${nested ?? "this command is for Keryx Desktop. Use `keryx schedule add` in a terminal."}`);
    process.exitCode = 1;
    return;
  }
  const print = deps.print ?? ((out: string) => console.log(out));
  try {
    const answer = await runScheduleDesktop(parseScheduleDesktopRequest(await readInput(deps.input ?? process.stdin)), deps);
    print(JSON.stringify({ version: SCHEDULE_DESKTOP_VERSION, ok: true, ...answer }));
  } catch (error) {
    print(JSON.stringify({ version: SCHEDULE_DESKTOP_VERSION, ok: false, problems: error instanceof Refused ? error.problems : [errorText(error)] }));
  }
}
