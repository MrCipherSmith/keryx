// Answering a relayed request outside Telegram (owner decisions 2026-12-18).
//
// Two writers besides a Telegram press (callbacks.ts) close a pending row with an answer:
//
//   - the operator in Keryx Desktop's Status panel, through `keryx assistant answer <id> ...`
//     (`decidedBy: "operator"`, reason `desktop`). The Desktop runs the CLI as the local user, who can write the
//     inbox anyway; the answer is checked exactly as a press is (pending, still waited for, a verb the request
//     kind can use, a question's text naming an option or an own answer the question accepts);
//   - the assistant chat, with its `project_request_answer` tool, for a request raised by a project session it
//     sent work to (`decidedBy: "assistant"`, reason `assistant-chat`). On top of the checks above the request
//     must pass `assistantMayAnswer`: the dangerous ones stay with the operator;
//   - the operator through the assistant chat (`operator-via-chat`): an answer the operator told the chat for a
//     request the chat may not answer itself, written only after the operator confirmed the chat's approval card
//     (`decidedBy: "operator"`, reason `assistant-chat-confirmed`). Checked as the operator's own answer.
//
// A question's option is named with `option` (strictly: id, exact label, or 1-based number; `resolveOption`).
// `text` with `textIsOwn` is own words only, refused when the question takes none; plain `text` (the CLI's stdin,
// a Telegram reply) may still name an option (`matchAskText`).
//
// The rule for the assistant (`assistantMayAnswer`), written down once and read by both sides (this writer and
// the session leg that receives the answer, answer-provider.ts `askViaAssistant`):
//   - never a row of the assistant's own chat (`self-request`), nor one raised again after the session refused the
//     assistant's answer, nor a permission of work that began with a message from outside (`operatorOnly`);
//   - never a dangerous class: an unbounded agent launch, a publish (git push and the like), a destructive command
//     (rm, force operations, the permission layer's per-command `destructive`), and anything else the permission
//     layer escalated (credentials, a hook's ask, a foreign root, untrusted content, `alwaysAsk`);
//   - never `unknown` for a permission: keryx cannot show the call stays inside the project (an edit outside the
//     root, a shell command run elsewhere, a tool it cannot place). A question classed `unknown` only for its shape
//     (free-form, or an option count outside 2..6) may be answered, unless it was raised after the session read
//     untrusted content;
//   - never a class the operator's rights file marks `never`; a rights file that cannot be read refuses all;
//   - a shell command only when `callOwnerRisk` (owner-risk.ts) finds no harm in it and `shellAnswerable`
//     (shell-answerable.ts, with `widerList`: owner decision 2026-12-28) reads it as ordinary project work: fail-closed,
//     anything it cannot read plainly, anything deleting, forcing, publishing, redirecting or reaching outside the
//     project goes to the operator;
//   - with `KERYX_ASSISTANT_CAPABILITIES=1` (assistant v2 P4, AV-4.2, ADR-0004; off by default) the request's
//     capability decides instead of the command's text (capabilities.ts `requestCapability`): `never` and
//     `change-with-card` go to the operator (a shell command and an edit are `change-with-card`; the chat relays the
//     operator's answer on its card), `read` goes on to the checks below. `shellAnswerable` is not consulted;
//   - a read only of paths inside the project, links followed (a link committed in the project that points out of it
//     is outside; project-path.ts), and a shell command's words likewise;
//   - an edit only of ordinary project files: never one of the files that decide what the next allowed command runs
//     (`.git/`, hook folders, package.json, build.rs, `.cargo/config*`, `.npmrc`, `bunfig.toml` and the like;
//     edit-paths.ts), since the assistant may also allow that session's tests and builds;
//   - a request cut before it reached the assistant (its arguments, or the view the model is shown) may only be denied.
// Allow is never given to a request holding hidden or direction-changing characters.
//
// The first answer wins, as everywhere: the resolution file is created once (broker.ts). Each answer is journaled.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { effectiveClass } from "./answer-provider";
import { resolveRequest, requestStatus } from "./broker";
import { askArgsOf, credentialVerdictOf, fullRequestText, isAskRow, markHidden, plainSpaces, matchAskText, requestHasHiddenChars, requestSummary, type AskRowArgs, type AskRowOption } from "./escalation";
import { journalAssistantAnswer, journalOperatorAnswer } from "./journal";
import { effectiveRight, loadRights, namedSuggestOnly, type LoadRightsResult } from "./rights";
import { isOrphaned } from "./stale";
import { readRequest } from "./store";
import { editTargets, readPaths, sensitiveEditPath } from "./edit-paths";
import { staysInProject } from "./project-path";
import { callOwnerRisk, writesFiles, type JudgedCall, type OwnerRiskContext } from "./owner-risk";
import { shellAnswerable, type ShellContext } from "./shell-answerable";
import { capabilityApprovalEnabled, requestCapability } from "./capabilities";
import { processIsAlive } from "./telegram-runtime";
import { redactSensitiveLines } from "../security/service";
import {
  ANSWERED_BY_ASSISTANT_REASON,
  ANSWERED_CONFIRMED_IN_CHAT_REASON,
  ANSWERED_IN_DESKTOP_REASON,
  isAssistantChatRequest,
  REQUEST_ARGS_MAX,
  type AssistantAnswer,
  type AssistantRequest,
  type RequestClass,
} from "./types";

/** Classes the assistant never answers, whatever the rights file says. */
export const ASSISTANT_NEVER_ANSWERS: readonly RequestClass[] = [
  "agent-launch-unbounded",
  "publish",
  "destructive",
  "escalated-by-permission-layer",
  "self-request",
];

/** The shell command of a request, when it is one. */
function commandOfRequest(request: AssistantRequest): string | undefined {
  if (request.tool !== "shell_exec") return undefined;
  if (typeof request.args === "string") {
    try {
      const parsed: unknown = JSON.parse(request.args);
      if (typeof parsed === "object" && parsed !== null && typeof (parsed as Record<string, unknown>)["command"] === "string") {
        return (parsed as Record<string, string>)["command"];
      }
    } catch {
      // The plain command line.
    }
    return request.args;
  }
  const args = request.args;
  return typeof args === "object" && args !== null && typeof (args as Record<string, unknown>)["command"] === "string" ? (args as Record<string, string>)["command"] : undefined;
}

/**
 * Whether the assistant may answer, and why not. `denyOnly`: it may only deny, never allow or answer, and why (the
 * request was cut before the assistant saw all of it).
 */
export type MayAnswer = { ok: true; denyOnly?: string } | { ok: false; reason: string };

/** The package scripts of `project`'s package.json; none when it cannot be read. */
function packageScripts(project: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(project, "package.json"), "utf8"));
    const scripts = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["scripts"] : undefined;
    if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return {};
    const found: Record<string, string> = {};
    for (const [name, body] of Object.entries(scripts as Record<string, unknown>)) if (typeof body === "string") found[name] = body;
    return found;
  } catch {
    return {};
  }
}

/** The remotes `git remote` lists in `project`; none when git cannot say. */
function gitRemotes(project: string): string[] {
  const result = spawnSync("git", ["remote"], { cwd: project, encoding: "utf8", timeout: 5_000 });
  if (result.status !== 0 || typeof result.stdout !== "string") return [];
  return result.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

/** What the shell rule reads of `project` (shell-answerable.ts `ShellContext`), read from disk. */
export function projectShellContext(project: string): ShellContext {
  return {
    scripts: packageScripts(project),
    remotes: gitRemotes(project),
    folderInside: (relative) => {
      try {
        const root = realpathSync(project);
        const target = realpathSync(path.resolve(root, relative));
        const rel = path.relative(root, target);
        return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
      } catch {
        return false;
      }
    },
    pathInside: (relative) => staysInProject(project, relative),
  };
}

/** Why `request` reached the assistant cut, or undefined when it is whole. */
export function requestCut(request: AssistantRequest): string | undefined {
  if (typeof request.args === "string" && request.args.length >= REQUEST_ARGS_MAX) return "its arguments were cut before they reached the assistant";
  if (askArgsOf(request)?.truncated === true) return "the question was cut before it reached the assistant";
  if (markHidden(redactSensitiveLines(fullRequestText(request))).length > DETAIL_VIEW_MAX) return "it is longer than the assistant is shown";
  return undefined;
}

/** The ask row's own `untrustedContent` flag (assistant-leg.ts writes it). */
function askedAfterUntrusted(request: AssistantRequest): boolean {
  const args = request.args;
  return typeof args === "object" && args !== null && (args as Record<string, unknown>)["untrustedContent"] === true;
}

/** The project folder exists and resolves on disk: the paths a call names can be placed in it (project-path.ts). */
function projectResolves(project: string): boolean {
  try {
    realpathSync(project);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the assistant may answer `request` itself (see the file header); `rights` is read when absent. `byCapability`
 * picks the rule: the request's capability (ADR-0004) or the command's text (`shellAnswerable`); absent, the
 * `KERYX_ASSISTANT_CAPABILITIES` flag picks it.
 */
export function assistantMayAnswer(
  request: AssistantRequest,
  rights?: LoadRightsResult,
  dir?: string,
  shell?: ShellContext,
  byCapability: boolean = capabilityApprovalEnabled(),
): MayAnswer {
  const asked = askArgsOf(request);
  if (asked !== undefined && credentialVerdictOf(asked) === "credential") return { ok: false, reason: "it asks for a credential; the operator answers it in Keryx Desktop" };
  if (isAssistantChatRequest(request)) return { ok: false, reason: "it is the assistant chat's own request; only the operator answers it" };
  if (request.ownerRisk !== undefined) return { ok: false, reason: `it ${request.ownerRisk}; only the operator answers it` };
  if (request.operatorOnly === true) return { ok: false, reason: "only the operator answers it: the work began with a message from Telegram or a Team Hub, or the session refused the assistant's answer to it once" };
  const cls = effectiveClass(request);
  if (ASSISTANT_NEVER_ANSWERS.includes(cls)) {
    return { ok: false, reason: `it is a ${cls} request; dangerous requests are answered by the operator only` };
  }
  const placesPaths = request.tool === "shell_exec" || cls === "project-shell" || cls === "read-only-tool" || cls === "project-write";
  if (placesPaths && !projectResolves(request.project)) {
    return { ok: false, reason: "keryx cannot resolve the project folder to place what this call reaches; the operator answers it" };
  }
  // The one judgement of what risks something, whatever rule decides the rest (owner-risk.ts).
  const scripts = shell?.scripts;
  const risk = isAskRow(request) ? undefined : callOwnerRisk({ tool: request.tool, kind: request.kind, input: request.args }, { root: request.project, ...(scripts === undefined ? {} : { scripts: () => scripts }) });
  if (risk !== undefined) return { ok: false, reason: `it ${risk}; only the operator answers it` };
  if (byCapability) {
    const capability = requestCapability(request);
    if (capability === "never") return { ok: false, reason: `it is a ${cls} request, which the assistant never answers; the operator answers it` };
    if (capability === "change-with-card") {
      return { ok: false, reason: `it changes the project (${cls}: change-with-card); the operator confirms it on a card` };
    }
  } else if (request.tool === "shell_exec" || cls === "project-shell") {
    const command = commandOfRequest(request);
    if (command === undefined) return { ok: false, reason: "the command cannot be read; the operator answers it" };
    // Work the owner asked for: the judgement above is the rule, as it is in a session in Trust. For the rest, only commands
    // keryx knows to be ordinary work, by the wider list.
    const verdict = request.ownerAsked === true ? ({ ok: true } as const) : shellAnswerable(command, { ...(shell ?? projectShellContext(request.project)), widerList: true });
    if (!verdict.ok) return { ok: false, reason: `${verdict.reason}; the operator answers it` };
  }
  if (cls === "read-only-tool") {
    const paths = readPaths(request.args);
    if (paths === undefined) return { ok: false, reason: "keryx cannot read what this call reaches; the operator answers it" };
    const outside = paths.find((candidate) => !staysInProject(request.project, candidate));
    if (outside !== undefined) return { ok: false, reason: "it reads outside the project; the operator answers it" };
  }
  if (cls === "project-write") {
    const targets = typeof request.args === "string" ? editTargets(request.args) : [];
    if (targets.length === 0) return { ok: false, reason: "keryx cannot read which files this edit touches; the operator answers it" };
    for (const target of targets) {
      const why = sensitiveEditPath(request.project, target);
      if (why !== undefined) return { ok: false, reason: `${why}; the operator answers it` };
    }
  }
  if (cls === "unknown") {
    if (!isAskRow(request)) return { ok: false, reason: "keryx cannot show this call stays inside the project; the operator answers it" };
    if (askedAfterUntrusted(request)) return { ok: false, reason: "the session asked after reading untrusted content; the operator answers it" };
  }
  const loaded = rights ?? loadRights(dir);
  if (!loaded.ok) return { ok: false, reason: `the rights file cannot be used (${loaded.reason}); the operator answers it` };
  if (effectiveRight(loaded.rights, cls, request.project) === "never") {
    return { ok: false, reason: `the rights file says the assistant never answers ${cls} requests` };
  }
  if (request.ownerAsked === true && !isAskRow(request) && namedSuggestOnly(loaded.rights, cls, request.project)) {
    return { ok: false, reason: `the rights file keeps ${cls} requests for the operator (suggest-only)` };
  }
  const cut = requestCut(request);
  return cut === undefined ? { ok: true } : { ok: true, denyOnly: cut };
}

/**
 * Why a call of work the owner asked the assistant for from Telegram asks them in every mode, as a verb phrase, or
 * undefined: what it risks ({@link callOwnerRisk}), or a setting that keeps every change for the owner, which is stricter
 * than the session's mode and wins.
 */
export function ownerMustAnswer(call: JudgedCall, context: OwnerRiskContext, settings: { readonly project: string; readonly dir?: string; readonly env?: NodeJS.ProcessEnv }): string | undefined {
  const risk = callOwnerRisk(call, context);
  if (risk !== undefined) return risk;
  const cls: RequestClass | undefined = call.tool === "shell_exec" ? "project-shell" : writesFiles(call) ? "project-write" : undefined;
  if (cls === undefined) return undefined;
  if (capabilityApprovalEnabled(settings.env)) return "can change the project, and your settings keep every change for you";
  const loaded = loadRights(settings.dir);
  if (!loaded.ok) return "can change the project, and your rights file cannot be read";
  return effectiveRight(loaded.rights, cls, settings.project) === "never" ? "can change the project, and your rights file keeps such requests for you" : undefined;
}

/** Whether the assistant's `answer` fits what `may` lets it do: a deny always does; anything else only on a whole request. */
export function assistantAnswerFits(may: MayAnswer, answer: AssistantAnswer): MayAnswer {
  if (!may.ok) return may;
  if (may.denyOnly !== undefined && answer.decision !== "deny") return { ok: false, reason: `${may.denyOnly}, so the assistant may only deny it` };
  return may;
}

/** What an answering surface sends: allow or deny a permission, or answer (an option id or own text) / dismiss a question. */
export type AnswerVerb = "allow" | "deny" | "answer";
export const ANSWER_VERBS: readonly AnswerVerb[] = ["allow", "deny", "answer"];

export interface AnswerInput {
  readonly verb: AnswerVerb;
  /**
   * `answer` only. Without `option`: an option id or label, or an own answer (Keryx Desktop's dialog, Telegram's Other).
   * With `textIsOwn`: an own answer only, refused when the question takes none.
   */
  readonly text?: string;
  /** `answer` only: the option, named strictly by its id, its exact label, or its 1-based number (`resolveOption`). */
  readonly option?: string;
  /** `text` is an own answer, never read as an option (the assistant's `project_request_answer`). */
  readonly textIsOwn?: boolean;
}

/** The verbs a surface may offer for `request`: a permission allows (unless it holds hidden characters) or denies; a question is answered or dismissed. */
export function answerVerbsFor(request: AssistantRequest): AnswerVerb[] {
  if (isAskRow(request)) return askArgsOf(request) === undefined ? ["deny"] : ["answer", "deny"];
  return requestHasHiddenChars(request) ? ["deny"] : ["allow", "deny"];
}

export type OptionMatch = { ok: true; option: AskRowOption } | { ok: false; reason: string };

/**
 * The one option `raw` names, strictly: its exact id first, then its exact label (when only one option has it), then a
 * 1-based number. Nothing else (no case folding, no partial match): a name that fits none, or two, is refused with the
 * options listed.
 */
export function resolveOption(args: AskRowArgs, raw: string): OptionMatch {
  const wanted = raw.trim();
  const list = args.options.map((option, index) => `${index + 1}. ${option.id} (${option.label})`).join(", ");
  const refused = (why: string): OptionMatch => ({ ok: false, reason: `${why}; the options are ${list.length === 0 ? "none" : list}` });
  if (wanted.length === 0) return refused("no option was named");
  const byId = args.options.find((option) => option.id === wanted);
  if (byId !== undefined) return { ok: true, option: byId };
  const byLabel = args.options.filter((option) => option.label === wanted);
  if (byLabel.length === 1 && byLabel[0] !== undefined) return { ok: true, option: byLabel[0] };
  if (byLabel.length > 1) return refused(`"${wanted}" is the label of ${byLabel.length} options; name one by its id`);
  if (/^[1-9][0-9]*$/.test(wanted)) {
    const option = args.options[Number(wanted) - 1];
    if (option !== undefined) return { ok: true, option };
    return refused(`there is no option ${wanted}`);
  }
  return refused(`"${wanted}" is not an option id, label or number`);
}

/** Whether the chat may send `request`'s question words of its own: only where they cannot be a secret. */
export function chatTakesText(request: AssistantRequest): boolean {
  const args = askArgsOf(request);
  return args !== undefined && args.allowFreeform && credentialVerdictOf(args) === "ordinary";
}

/**
 * Why `input` may not come through the assistant chat, on its own or relayed: what is typed there goes through Telegram
 * and the model. Never quotes what was given.
 */
function chatRefusal(request: AssistantRequest, input: AnswerInput): string | undefined {
  const args = askArgsOf(request);
  if (args === undefined || input.verb === "deny") return undefined;
  const verdict = credentialVerdictOf(args);
  if (verdict === "ordinary") return undefined;
  if (verdict === "credential") return "it is about credentials, so only the operator answers it, in Keryx Desktop; here it can only be denied";
  if (input.verb !== "answer") return undefined;
  const named =
    input.option !== undefined
      ? input.text === undefined && resolveOption(args, input.option).ok
      : input.textIsOwn !== true && matchAskText({ ...args, allowFreeform: false }, input.text ?? "").kind === "option";
  return named ? undefined : "this question takes no typed answer from the chat: name one of its options with `option`, or the operator types the answer in Keryx Desktop";
}

/** `input` as the answer the session leg reads, or why it is not one for `request`; `option` names the option chosen. */
export function answerOf(
  request: AssistantRequest,
  input: AnswerInput,
): { ok: true; answer: AssistantAnswer; option?: AskRowOption } | { ok: false; reason: string } {
  if (!answerVerbsFor(request).includes(input.verb)) {
    return { ok: false, reason: `${input.verb} is not offered for this ${isAskRow(request) ? "question" : "permission request"}` };
  }
  if (input.verb !== "answer" && input.option !== undefined) return { ok: false, reason: `an option goes with verb answer, not ${input.verb}` };
  if (input.verb === "allow") return { ok: true, answer: { decision: "allow" } };
  if (input.verb === "deny") return { ok: true, answer: { decision: "deny" } };
  const args = askArgsOf(request);
  if (args === undefined) return { ok: false, reason: "the question cannot be read" };
  if (input.option !== undefined && input.text !== undefined) return { ok: false, reason: "name an option or give your own text, not both" };
  if (input.option !== undefined) {
    const chosen = resolveOption(args, input.option);
    if (!chosen.ok) return chosen;
    return { ok: true, answer: { decision: "other", text: chosen.option.id }, option: chosen.option };
  }
  const text = input.text?.trim() ?? "";
  if (text.length === 0) return { ok: false, reason: "the answer is empty" };
  if (input.textIsOwn === true) {
    if (!args.allowFreeform) return { ok: false, reason: "this question takes no own answer; choose one of its options with `option`" };
    return { ok: true, answer: { decision: "other", text } };
  }
  const match = matchAskText(args, text);
  if (match.kind === "refused") return { ok: false, reason: "the answer names no option and the question takes no own answer" };
  const option = match.kind === "option" ? args.options.find((candidate) => candidate.id === match.id) : undefined;
  return { ok: true, answer: { decision: "other", text: match.kind === "option" ? match.id : match.text }, ...(option === undefined ? {} : { option }) };
}

/**
 * Who answers: the operator in Keryx Desktop (`operator`), the assistant chat on its own (`assistant`), or the operator
 * through the assistant chat, having confirmed the chat's approval card (`operator-via-chat`, owner decision 2026-12-18:
 * a request the assistant may not answer is relayed only through that card).
 */
export type AnswerBy = "operator" | "assistant" | "operator-via-chat";

export interface AnswerDeps {
  readonly dir?: string;
  readonly now?: () => number;
  readonly isAlive?: (pid: number) => boolean;
  readonly rights?: () => LoadRightsResult;
}

export type AnswerResult = { ok: true; answer: AssistantAnswer; option?: { id: string; label: string } } | { ok: false; reason: string };

const RESOLUTION_REASON: Record<AnswerBy, string> = {
  operator: ANSWERED_IN_DESKTOP_REASON,
  assistant: ANSWERED_BY_ASSISTANT_REASON,
  "operator-via-chat": ANSWERED_CONFIRMED_IN_CHAT_REASON,
};

/**
 * Answer pending request `id` as `by`. Refused, with nothing written, when the row is not pending, its session no
 * longer waits for it, the verb or text does not fit it, or (`by: "assistant"`) `assistantMayAnswer` refuses.
 */
export function answerRequest(id: string, input: AnswerInput, by: AnswerBy, deps: AnswerDeps = {}): AnswerResult {
  const checked = checkAnswer(id, input, by, deps);
  if (!checked.ok) return checked;
  const { request, answer, option } = checked;
  const resolved =
    by === "assistant"
      ? resolveRequest(id, { status: "answered", answer, decidedBy: "assistant", reason: RESOLUTION_REASON[by] }, deps.dir)
      : resolveRequest(id, { status: "answered", answer, decidedBy: "operator", reason: RESOLUTION_REASON[by] }, deps.dir);
  if (!resolved.ok) return { ok: false, reason: resolved.reason === "already-resolved" ? "already answered or closed" : `the answer could not be written (${resolved.reason})` };
  try {
    const base = { request, ruleMatched: null, rightsVersion: null, model: null, answer };
    if (by === "assistant") journalAssistantAnswer(base, deps.dir);
    else journalOperatorAnswer({ ...base, press: { via: by === "operator" ? "desktop" : "assistant-chat-confirmed" } }, deps.dir);
  } catch {
    // The answer stands; a missing journal line is the lesser failure.
  }
  return { ok: true, answer, ...(option === undefined ? {} : { option: { id: option.id, label: option.label } }) };
}

/** Every check `answerRequest` makes, writing nothing: the request and the answer it would record, or why not. */
export function checkAnswer(
  id: string,
  input: AnswerInput,
  by: AnswerBy,
  deps: AnswerDeps = {},
): { ok: true; request: AssistantRequest; answer: AssistantAnswer; option?: AskRowOption } | { ok: false; reason: string } {
  const read = readRequest(id, deps.dir);
  if (!read.ok) return { ok: false, reason: read.reason === "malformed" ? "the request cannot be read" : "no such request" };
  const request = read.request;
  const status = requestStatus(id, deps.dir);
  if (!status.ok || status.status !== "pending") return { ok: false, reason: "already answered or closed" };
  const now = (deps.now ?? Date.now)();
  if (request.deadlineMs !== undefined && Date.parse(request.raisedAt) + request.deadlineMs <= now) {
    return { ok: false, reason: "no longer waiting: the session's deadline passed" };
  }
  if (isOrphaned(request, deps.isAlive ?? processIsAlive)) return { ok: false, reason: "no longer waiting: the session that asked is gone" };
  const may = by === "assistant" ? assistantMayAnswer(request, (deps.rights ?? (() => loadRights(deps.dir)))(), deps.dir) : undefined;
  if (may !== undefined && !may.ok) return may;
  const refusal = by === "operator" ? undefined : chatRefusal(request, input);
  if (refusal !== undefined) return { ok: false, reason: refusal };
  const answered = answerOf(request, input);
  if (!answered.ok) return answered;
  if (may !== undefined) {
    const fits = assistantAnswerFits(may, answered.answer);
    if (!fits.ok) return fits;
  }
  return { ok: true, request, answer: answered.answer, ...(answered.option === undefined ? {} : { option: answered.option }) };
}

/** Longest full request text a view carries. */
export const DETAIL_VIEW_MAX = 4_000;
const SUMMARY_VIEW_MAX = 200;

export interface RequestDetailView {
  requestKind: "permission" | "question";
  summary: string;
  detail: string;
  verbs: AnswerVerb[];
  options?: { id: string; label: string; description: string; recommended: boolean }[];
  allowFreeform?: boolean;
}

function shown(text: string, max: number, prose = false): string {
  const clean = markHidden(redactSensitiveLines(prose ? plainSpaces(text) : text));
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** What a surface shows of `request` and how it may be answered: redacted, hidden characters marked, bounded. */
export function requestDetailView(request: AssistantRequest): RequestDetailView {
  const ask = askArgsOf(request);
  const base = {
    summary: requestSummary(request, SUMMARY_VIEW_MAX),
    detail: shown(fullRequestText(request), DETAIL_VIEW_MAX, isAskRow(request)),
    verbs: answerVerbsFor(request),
  };
  if (ask === undefined) return { requestKind: isAskRow(request) ? "question" : "permission", ...base };
  return {
    requestKind: "question",
    ...base,
    options: ask.options.map((option) => ({
      id: shown(option.id, 200),
      label: shown(option.label, 200, true),
      description: shown(option.description, 500, true),
      recommended: option.recommended,
    })),
    allowFreeform: ask.allowFreeform,
  };
}
