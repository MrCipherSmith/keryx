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
//   - never a row of the assistant's own chat (`self-request`);
//   - never a dangerous class: an unbounded agent launch, a publish (git push and the like), a destructive command
//     (rm, force operations, the permission layer's per-command `destructive`), and anything else the permission
//     layer escalated (credentials, a hook's ask, a foreign root, untrusted content, `alwaysAsk`);
//   - never `unknown` for a permission: keryx cannot show the call stays inside the project (an edit outside the
//     root, a shell command run elsewhere, a tool it cannot place). A question classed `unknown` only for its shape
//     (free-form, or an option count outside 2..6) may be answered, unless it was raised after the session read
//     untrusted content;
//   - never a class the operator's rights file marks `never`; a rights file that cannot be read refuses all.
// Allow is never given to a request holding hidden or direction-changing characters.
//
// The first answer wins, as everywhere: the resolution file is created once (broker.ts). Each answer is journaled.

import { effectiveClass } from "./answer-provider";
import { resolveRequest, requestStatus } from "./broker";
import { askArgsOf, fullRequestText, isAskRow, markHidden, matchAskText, requestHasHiddenChars, requestSummary } from "./escalation";
import { journalAssistantAnswer, journalOperatorAnswer } from "./journal";
import { effectiveRight, loadRights, type LoadRightsResult } from "./rights";
import { isOrphaned } from "./stale";
import { readRequest } from "./store";
import { processIsAlive } from "./telegram-runtime";
import { redactSensitiveText } from "../security/service";
import {
  ANSWERED_BY_ASSISTANT_REASON,
  ANSWERED_IN_DESKTOP_REASON,
  isAssistantChatRequest,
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

/** Command words that delete files or throw work away: the operator answers these, whatever keryx's classifier says. */
const DELETING_WORDS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "trash", "srm"]);

/**
 * Whether a shell command deletes files, discards work or forces something: `rm` and its kin, `find -delete`,
 * `git clean`, `git reset --hard`, `git checkout -- …`/`git restore`, `git branch -D`, any `--force`/`-f` to git, or a
 * pipe into `xargs rm`. Lexical and deliberately broad: a false positive only means the operator answers it.
 */
export function deletesOrForces(command: string): boolean {
  const words = command.split(/[\s;&|()`]+/).filter((word) => word.length > 0).map((word) => word.replace(/^.*\//, ""));
  if (words.some((word) => DELETING_WORDS.has(word) || word === "-delete")) return true;
  for (let index = 0; index < words.length; index += 1) {
    if (words[index] !== "git") continue;
    const rest = words.slice(index + 1, index + 8);
    if (rest.includes("clean") || rest.includes("restore")) return true;
    if (rest.includes("reset") && rest.includes("--hard")) return true;
    if (rest.includes("checkout") && rest.includes("--")) return true;
    if (rest.includes("branch") && (rest.includes("-D") || rest.includes("--delete"))) return true;
    if (rest.some((word) => word === "--force" || word.startsWith("--force-") || word === "-f")) return true;
  }
  return false;
}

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

export type MayAnswer = { ok: true } | { ok: false; reason: string };

/** The ask row's own `untrustedContent` flag (assistant-leg.ts writes it). */
function askedAfterUntrusted(request: AssistantRequest): boolean {
  const args = request.args;
  return typeof args === "object" && args !== null && (args as Record<string, unknown>)["untrustedContent"] === true;
}

/** Whether the assistant may answer `request` itself (see the file header); `rights` is read when absent. */
export function assistantMayAnswer(request: AssistantRequest, rights?: LoadRightsResult, dir?: string): MayAnswer {
  if (isAssistantChatRequest(request)) return { ok: false, reason: "it is the assistant chat's own request; only the operator answers it" };
  const cls = effectiveClass(request);
  if (ASSISTANT_NEVER_ANSWERS.includes(cls)) {
    return { ok: false, reason: `it is a ${cls} request; dangerous requests are answered by the operator only` };
  }
  const command = commandOfRequest(request);
  if (command !== undefined && deletesOrForces(command)) {
    return { ok: false, reason: "the command deletes files, discards work or forces something; the operator answers it" };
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
  return { ok: true };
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
  if (by === "assistant") {
    const may = assistantMayAnswer(request, (deps.rights ?? (() => loadRights(deps.dir)))(), deps.dir);
    if (!may.ok) return may;
  }
  const answered = answerOf(request, input);
  if (!answered.ok) return answered;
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
