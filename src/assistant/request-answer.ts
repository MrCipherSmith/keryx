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
//     must pass `assistantMayAnswer`: the dangerous ones stay with the operator.
//
// The rule for the assistant (`assistantMayAnswer`), written down once and read by both sides (this writer and
// the session leg that receives the answer, answer-provider.ts `askViaAssistant`):
//   - never a row of the assistant's own chat (`self-request`), nor one raised again after the session refused the
//     assistant's answer (`operatorOnly`);
//   - never a dangerous class: an unbounded agent launch, a publish (git push and the like), a destructive command
//     (rm, force operations, the permission layer's per-command `destructive`), and anything else the permission
//     layer escalated (credentials, a hook's ask, a foreign root, untrusted content, `alwaysAsk`);
//   - never `unknown` for a permission: keryx cannot show the call stays inside the project (an edit outside the
//     root, a shell command run elsewhere, a tool it cannot place). A question classed `unknown` only for its shape
//     (free-form, or an option count outside 2..6) may be answered, unless it was raised after the session read
//     untrusted content;
//   - never a class the operator's rights file marks `never`; a rights file that cannot be read refuses all;
//   - a shell command only when `shellAnswerable` (shell-answerable.ts) reads it as ordinary project work: fail-closed,
//     anything it cannot read plainly, anything deleting, forcing, publishing, redirecting or reaching outside the
//     project goes to the operator;
//   - a read only of paths inside the project;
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
import { askArgsOf, fullRequestText, isAskRow, markHidden, matchAskText, requestHasHiddenChars, requestSummary } from "./escalation";
import { journalAssistantAnswer, journalOperatorAnswer } from "./journal";
import { effectiveRight, loadRights, type LoadRightsResult } from "./rights";
import { isOrphaned } from "./stale";
import { readRequest } from "./store";
import { editTargets, sensitiveEditPath } from "./edit-paths";
import { shellAnswerable, type ShellContext } from "./shell-answerable";
import { processIsAlive } from "./telegram-runtime";
import { redactSensitiveText } from "../security/service";
import {
  ANSWERED_BY_ASSISTANT_REASON,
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

/** Argument names that hold a path a read or search reaches. */
const PATH_KEYS = ["path", "file_path", "filePath", "file", "files", "paths", "dir", "directory", "cwd", "root", "glob", "pattern_path"];

/** The paths a read or search request names, as far as its arguments show them; undefined when they cannot be read. */
function readPaths(request: AssistantRequest): string[] | undefined {
  let args: unknown = request.args;
  if (typeof args === "string") {
    const text = args.trim();
    if (!text.startsWith("{")) return text.length === 0 ? [] : [text];
    try {
      args = JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  const record = args as Record<string, unknown>;
  const found: string[] = [];
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string") found.push(value);
    else if (Array.isArray(value)) for (const entry of value) if (typeof entry === "string") found.push(entry);
  }
  return found;
}

/** `candidate` (relative to the project, or absolute) stays inside `project`. */
function insideProject(project: string, candidate: string): boolean {
  if (candidate.startsWith("~")) return false;
  const resolved = path.resolve(project, candidate);
  const relative = path.relative(path.resolve(project), resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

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
  };
}

/** Why `request` reached the assistant cut, or undefined when it is whole. */
export function requestCut(request: AssistantRequest): string | undefined {
  if (typeof request.args === "string" && request.args.length >= REQUEST_ARGS_MAX) return "its arguments were cut before they reached the assistant";
  if (askArgsOf(request)?.truncated === true) return "the question was cut before it reached the assistant";
  if (markHidden(redactSensitiveText(fullRequestText(request))).length > DETAIL_VIEW_MAX) return "it is longer than the assistant is shown";
  return undefined;
}

/** The ask row's own `untrustedContent` flag (assistant-leg.ts writes it). */
function askedAfterUntrusted(request: AssistantRequest): boolean {
  const args = request.args;
  return typeof args === "object" && args !== null && (args as Record<string, unknown>)["untrustedContent"] === true;
}

/** Whether the assistant may answer `request` itself (see the file header); `rights` is read when absent. */
export function assistantMayAnswer(request: AssistantRequest, rights?: LoadRightsResult, dir?: string, shell?: ShellContext): MayAnswer {
  if (isAssistantChatRequest(request)) return { ok: false, reason: "it is the assistant chat's own request; only the operator answers it" };
  if (request.operatorOnly === true) return { ok: false, reason: "the session refused the assistant's answer to it once; only the operator answers it now" };
  const cls = effectiveClass(request);
  if (ASSISTANT_NEVER_ANSWERS.includes(cls)) {
    return { ok: false, reason: `it is a ${cls} request; dangerous requests are answered by the operator only` };
  }
  if (request.tool === "shell_exec" || cls === "project-shell") {
    const command = commandOfRequest(request);
    if (command === undefined) return { ok: false, reason: "the command cannot be read; the operator answers it" };
    const verdict = shellAnswerable(command, shell ?? projectShellContext(request.project));
    if (!verdict.ok) return { ok: false, reason: `${verdict.reason}; the operator answers it` };
  }
  if (cls === "read-only-tool") {
    const paths = readPaths(request);
    if (paths === undefined) return { ok: false, reason: "keryx cannot read what this call reaches; the operator answers it" };
    const outside = paths.find((candidate) => !insideProject(request.project, candidate));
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
  const cut = requestCut(request);
  return cut === undefined ? { ok: true } : { ok: true, denyOnly: cut };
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
  /** The option id, label or own text; `answer` only. */
  readonly text?: string;
}

/** The verbs a surface may offer for `request`: a permission allows (unless it holds hidden characters) or denies; a question is answered or dismissed. */
export function answerVerbsFor(request: AssistantRequest): AnswerVerb[] {
  if (isAskRow(request)) return askArgsOf(request) === undefined ? ["deny"] : ["answer", "deny"];
  return requestHasHiddenChars(request) ? ["deny"] : ["allow", "deny"];
}

/** `input` as the answer the session leg reads, or why it is not one for `request`. */
export function answerOf(request: AssistantRequest, input: AnswerInput): { ok: true; answer: AssistantAnswer } | { ok: false; reason: string } {
  if (!answerVerbsFor(request).includes(input.verb)) {
    return { ok: false, reason: `${input.verb} is not offered for this ${isAskRow(request) ? "question" : "permission request"}` };
  }
  if (input.verb === "allow") return { ok: true, answer: { decision: "allow" } };
  if (input.verb === "deny") return { ok: true, answer: { decision: "deny" } };
  const args = askArgsOf(request);
  const text = input.text?.trim() ?? "";
  if (args === undefined || text.length === 0) return { ok: false, reason: "the answer is empty" };
  const match = matchAskText(args, text);
  if (match.kind === "refused") return { ok: false, reason: "the answer names no option and the question takes no own answer" };
  return { ok: true, answer: { decision: "other", text: match.kind === "option" ? match.id : match.text } };
}

export type AnswerBy = "operator" | "assistant";

export interface AnswerDeps {
  readonly dir?: string;
  readonly now?: () => number;
  readonly isAlive?: (pid: number) => boolean;
  readonly rights?: () => LoadRightsResult;
}

export type AnswerResult = { ok: true; answer: AssistantAnswer } | { ok: false; reason: string };

/**
 * Answer pending request `id` as `by`. Refused, with nothing written, when the row is not pending, its session no
 * longer waits for it, the verb or text does not fit it, or (`by: "assistant"`) `assistantMayAnswer` refuses.
 */
export function answerRequest(id: string, input: AnswerInput, by: AnswerBy, deps: AnswerDeps = {}): AnswerResult {
  const checked = checkAnswer(id, input, by, deps);
  if (!checked.ok) return checked;
  const { request, answer } = checked;
  const resolved =
    by === "operator"
      ? resolveRequest(id, { status: "answered", answer, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON }, deps.dir)
      : resolveRequest(id, { status: "answered", answer, decidedBy: "assistant", reason: ANSWERED_BY_ASSISTANT_REASON }, deps.dir);
  if (!resolved.ok) return { ok: false, reason: resolved.reason === "already-resolved" ? "already answered or closed" : `the answer could not be written (${resolved.reason})` };
  try {
    const base = { request, ruleMatched: null, rightsVersion: null, model: null, answer };
    if (by === "operator") journalOperatorAnswer({ ...base, press: { via: "desktop" } }, deps.dir);
    else journalAssistantAnswer(base, deps.dir);
  } catch {
    // The answer stands; a missing journal line is the lesser failure.
  }
  return { ok: true, answer };
}

/** Every check `answerRequest` makes, writing nothing: the request and the answer it would record, or why not. */
export function checkAnswer(
  id: string,
  input: AnswerInput,
  by: AnswerBy,
  deps: AnswerDeps = {},
): { ok: true; request: AssistantRequest; answer: AssistantAnswer } | { ok: false; reason: string } {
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
  const answered = answerOf(request, input);
  if (!answered.ok) return answered;
  if (may !== undefined) {
    const fits = assistantAnswerFits(may, answered.answer);
    if (!fits.ok) return fits;
  }
  return { ok: true, request, answer: answered.answer };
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

function shown(text: string, max: number): string {
  const clean = markHidden(redactSensitiveText(text));
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** What a surface shows of `request` and how it may be answered: redacted, hidden characters marked, bounded. */
export function requestDetailView(request: AssistantRequest): RequestDetailView {
  const ask = askArgsOf(request);
  const base = {
    summary: requestSummary(request, SUMMARY_VIEW_MAX),
    detail: shown(fullRequestText(request), DETAIL_VIEW_MAX),
    verbs: answerVerbsFor(request),
  };
  if (ask === undefined) return { requestKind: isAskRow(request) ? "question" : "permission", ...base };
  return {
    requestKind: "question",
    ...base,
    options: ask.options.map((option) => ({
      id: shown(option.id, 200),
      label: shown(option.label, 200),
      description: shown(option.description, 500),
      recommended: option.recommended,
    })),
    allowFreeform: ask.allowFreeform,
  };
}
