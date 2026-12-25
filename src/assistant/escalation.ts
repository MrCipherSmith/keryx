// Posting an escalation to the operator's Telegram topic (flow 540, task T7, AC8, R13, R14).
//
// For every pending broker row that has not been posted yet, this step asks the AnswerProvider for its
// suggestion and sends ONE message into the machine's assistant topic:
//
//   1 the project (folder name) and the session title
//   2 what is wanted, and the full request, redacted: the command or path as it is, any other argument
//     in a second block (for a question: the question and every option, the recommended one marked,
//     and which option Allow selects)
//   3 why the operator is being asked, and the suggested answer when there is one
//   4 the technical line last: the effective class and the full project path
//   then only the buttons the request kind can use (`answerVerbs`).
//
// Once a row is closed the message is cut to one line: project, request and outcome.
//
// The operator can never allow what they cannot see. The full request is shown up to `DETAIL_MAX`
// characters; when anything is still cut, no Allow button is offered and the message says to answer at
// the session. The same holds for a question the session leg had to cut before it wrote the row (the row
// carries `truncated: true`), and for a request holding bidi, zero-width, format or control characters:
// those are shown as `⟦U+XXXX⟧` everywhere in the message, and a line break inside an option is shown as
// `⏎`, so option text cannot fake an option line. A permission offers Allow and Deny (an own text means nothing to a permission). A
// question lists every option whole (id, label, recommended mark, a short description; only the question text itself
// may be cut) and offers one button per option (`opt`, at most six, ★ on the recommended one) for every class, floor
// classes included: pressing a named option is the operator's explicit choice (owner decision 2026-12-18). The option
// buttons are withheld when an option was cut by the session leg, holds hidden characters or has an id too long to
// show; then Other takes an option id or label. Besides the options a question offers "Cancel question" (Deny, the
// session's cancel) and Other only when it takes an own answer. Allow (the single recommended option) stays only for a
// question without option buttons. The offered verbs and option ids are kept with the record, and callbacks.ts refuses
// any other verb, and an option whose id changed, before anything is written.
//
// With the `approvalCard` switch on, a permission card reads Approve / Reject and has an Ask button, and a card for an
// edit shows what it changes: files, counts and the diff (diff-summary.ts). Such a card may keep Approve although the
// diff was cut, when the summary names every file the patch touches and the card says what was cut (owner decision,
// p5-plan Q5). Which buttons appear follows from those facts and never from the text of the diff.
//
// The whole phase is suggest-only. Nothing here writes an allow or a deny: the provider's outcome is
// read for its suggestion and its reason, and an `answer` arm (A2) is ignored. What reaches the session
// is decided by a verified button press in callbacks.ts, and by nothing else.
//
// The message id is kept next to the row, in `inbox/<id>.escalation.json`. That is a second file, not
// a field of the request or the resolution: the request is written once by the session and the
// resolution is created exactly once, so neither can carry a value that appears later, and an extra
// file name is ignored by every existing reader (it is not a request id).
//
// A send Telegram refuses (`rejected`, a 4xx) records the row `undelivered` and drops it from the assistant's
// hands: the session is told at once, falls back to its own human legs, and no allow and no deny exists for the
// request. A send that fails on the network, a 5xx or a 429 says nothing about the request: the row stays
// `pending` and is tried again on a later tick, after Telegram's `retry_after` or a doubling backoff, at most
// `MAX_SEND_ATTEMPTS` times and within `SEND_RETRY_WINDOW_MS` of the first failure; only then is it `undelivered`.
// A row that ends `undelivered` queues one note for the topic (chat-mailbox.ts, which tries again): the chat says nothing
// of a request whose card the owner was to get, so without the note they would hear nothing.
// The count, the next try and the suggestion already made are kept in `inbox/<id>.send.json`, so a restart
// neither resets the cap nor asks the model again.
// A request already past its deadline is not posted at all (its session stopped waiting): it is
// recorded `dropped`. The model is given only the row's remaining time (less a margin for the send),
// and the deadline is checked again after it answers, so a slow model never posts a dead request.
//
// Status choice (spec section 5 says "a send failure or a timeout sets the row undelivered"): an expired
// deadline stays `dropped` (nobody waits any more; nothing failed to arrive), while a failed delivery is
// `undelivered` in the row AND in the journal (`journalUndelivered`), so the two always agree.
//
// Everything shown to the operator is redacted with `redactSensitiveLines` and then escaped for
// Telegram HTML; the request text is data and never markup.
//
// A row the assistant's own chat raised (asker `assistant-chat`, flow 541 R22) skips the provider: no
// rights file is read for it and no model is asked. It is posted as it is, with the reason
// `assistant-chat` and no suggested answer, and it sits in the floor (`self-request`), so it is never
// answered by the assistant.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { type CredentialVerdict, judgeCredential } from "../acp/credential-question";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { CARD_CHOICE_LABEL_MAX } from "../lib/operator-card";
import { escapeHtml } from "../remote/format-html";
import { copyTextButton, isBotApiError, type BotApi, type InlineButtonStyle, type InlineKeyboard } from "../remote/types";
import { redactSensitiveLines } from "../security/service";
import { decidedBeforeModel, effectiveClass, type AnswerOutcome, type AnswerProvider } from "./answer-provider";
import { listPending, requestStatus, resolveRequest } from "./broker";
import { queueMirror } from "./chat-mailbox";
import { type EditBody, patchArgs, renderEditBody, renderPathsBody, summarizeEdit } from "./diff-summary";
import { shortenFolders } from "./digest";
import { dropOrphaned, isOrphaned } from "./stale";
import { processIsAlive } from "./telegram-runtime";
import { journalDropped, journalEscalation, journalUndelivered, type DecisionBase } from "./journal";
import { assistantInboxDir, ensureAssistantDir, INBOX_DIRNAME } from "./paths";
import type { LimitChoice } from "./limit-card";
import { loadRights } from "./rights";
import type { AssistantTelegramConfig } from "./telegram-config";
import { hubTopicRow, sendToAssistantTopic } from "./telegram-topic";
import { projectName, readableArgs, type ReadableArgs } from "./naming";
import { requestMask, wouldBeMasked } from "./request-text";
import { isRequestId } from "./store";
import { CLOSED_UNANSWERED_REASON, ANSWERED_BY_ASSISTANT_REASON, ANSWERED_CONFIRMED_IN_CHAT_REASON, ANSWERED_IN_CHAT_REASON, ANSWERED_IN_DESKTOP_REASON, isAssistantChatRequest, isFloorClass, rowDeadlineMs, SETTLED_BY_SESSION_REASON, type AssistantRequest, type AssistantResolution, type ResolvedStatus } from "./types";

/** `(kind, detail)`: a short fact the process may log. Never carries a token or a request body. */
export type TelegramEventSink = (kind: string, detail: string) => void;

/**
 * `opt` is one option of a question, pressed by name: its callback carries the option's index
 * (`ast:opt:<index>:<requestId>`), and the record keeps the option ids the buttons offered, so a press answers the
 * option the button showed or nothing. `alt` is a card's second yes (`AssistantRequest.cardChoice`).
 */
export type CallbackVerb = "allow" | "deny" | "ask" | "other" | "opt" | "alt";
/** The buttons of a card that is a registry request of its own (done-card.ts, errand-publisher.ts, limit-card.ts): their id is the record's, not an inbox row's. */
export type CardVerb = "continue" | "dismiss" | LimitChoice;
export const CALLBACK_PREFIX = "ast";
/** Telegram's limit for `callback_data`. */
export const CALLBACK_DATA_MAX_BYTES = 64;
/** The most option buttons a question card offers; a question with more gets none (Other answer takes an id). */
export const OPTION_BUTTONS_MAX = 6;

export function callbackData(verb: CallbackVerb | CardVerb, requestId: string, index?: number): string {
  if ((verb === "opt") !== (index !== undefined)) throw new Error("an option button needs its index, and only an option button has one");
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index >= OPTION_BUTTONS_MAX)) throw new Error("option index out of range");
  const data = index === undefined ? `${CALLBACK_PREFIX}:${verb}:${requestId}` : `${CALLBACK_PREFIX}:opt:${index}:${requestId}`;
  if (Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) throw new Error("callback data is longer than 64 bytes");
  return data;
}

const CALLBACK_VERBS: readonly CallbackVerb[] = ["allow", "deny", "ask", "other", "opt", "alt"];
const CALLBACK_PATTERN = /^ast:(?:(allow|deny|ask|other|alt|continue|dismiss|finish|cancel|once|raise|stop|resume)|opt:([0-5])):([A-Za-z0-9_-]{1,40})$/;

// ---------------------------------------------------------------------------------------------
// What each request kind can use. Shared by the message (escalation.ts), the press (callbacks.ts) and
// the session leg (src/acp/assistant-leg.ts), so the buttons offered, the answers recorded and the
// answers the session acts on are the same set.

export interface AskRowOption {
  id: string;
  label: string;
  description: string;
  recommended: boolean;
}

/** The arguments of an `_keryx/ask_user` row, as the session leg writes them. */
export interface AskRowArgs {
  question: string;
  options: AskRowOption[];
  allowFreeform: boolean;
  /**
   * The session leg cut the question, a label or a description before the row was written. The row then
   * cannot show what the operator would allow, so Allow is never offered for it (logic F-001, SEC-R2-001).
   */
  truncated: boolean;
}

export const ASK_TOOL = "_keryx/ask_user";

export function isAskRow(request: Pick<AssistantRequest, "kind" | "tool">): boolean {
  return request.kind === "ask" && request.tool === ASK_TOOL;
}

/** The question and options of an ask row, or undefined when the row is not one or its args are not usable. */
export function askArgsOf(request: Pick<AssistantRequest, "kind" | "tool" | "args">): AskRowArgs | undefined {
  if (!isAskRow(request) || !isRecord(request.args)) return undefined;
  const { question, options, allowFreeform } = request.args;
  if (typeof question !== "string" || !Array.isArray(options)) return undefined;
  const parsed: AskRowOption[] = [];
  for (const option of options) {
    if (!isRecord(option) || typeof option.id !== "string" || typeof option.label !== "string") return undefined;
    parsed.push({
      id: option.id,
      label: option.label,
      description: typeof option.description === "string" ? option.description : "",
      recommended: option.recommended === true,
    });
  }
  return { question, options: parsed, allowFreeform: allowFreeform === true, truncated: request.args.truncated === true };
}

/** What `judgeCredential` says of an ask row's question and options. */
export function credentialVerdictOf(args: AskRowArgs): CredentialVerdict {
  return judgeCredential(args.question, args.options.map((option) => `${option.label}\n${option.description}`).join("\n"));
}

/**
 * The ask row as Telegram may answer it: a typed answer only where it cannot be a secret. Keryx Desktop reads the row
 * with `askArgsOf`, and takes what the question takes.
 */
export function telegramAskArgsOf(request: Pick<AssistantRequest, "kind" | "tool" | "args">): AskRowArgs | undefined {
  const args = askArgsOf(request);
  return args === undefined ? undefined : { ...args, allowFreeform: args.allowFreeform && credentialVerdictOf(args) === "ordinary" };
}

/** A question that clearly asks for a credential gets no Telegram card: it waits in Keryx Desktop. */
function waitsInDesktop(request: AssistantRequest): boolean {
  const args = askArgsOf(request);
  return args !== undefined && credentialVerdictOf(args) === "credential";
}

/**
 * Tell the topic, once for each row, that a credential question waits: the project, never the question. The mark is
 * written first, so a restart does not send it again. A transient failure takes it back and is tried again as a card's
 * post is (`SendRetryState`); a refusal, or the cap, keeps it and leaves the line to the mirror's queue, which waits
 * for Telegram and drops it once the question is closed.
 */
async function tellCredentialQuestionWaits(row: AssistantRequest, deps: EscalationDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  const text = `A question in ${projectTitle(row)} is about credentials, answer it in Keryx Desktop.`;
  const mark = path.join(assistantInboxDir(deps.dir), `${row.id}.notice.json`);
  if (existsSync(mark)) return;
  const retry = readSendRetry(row.id, deps.dir);
  if (retry !== undefined && retry.nextAt > now()) return;
  try {
    ensureAssistantDir(deps.dir, INBOX_DIRNAME);
    writeOwnerOnlyFileAtomic(mark, "{}\n");
    await sendToAssistantTopic({ bot: deps.bot, ...(deps.dir === undefined ? {} : { dir: deps.dir }), telegram: deps.telegram }, { text });
    clearSendRetry(row.id, deps.dir);
  } catch (error) {
    deps.onEvent?.("send-failed", `${row.id}: ${describeError(error)}`);
    const attempts = (retry?.attempts ?? 0) + 1;
    const firstFailedAt = retry?.firstFailedAt ?? now();
    const transient = !(isBotApiError(error) && error.kind === "rejected");
    if (transient && attempts < MAX_SEND_ATTEMPTS && now() - firstFailedAt < SEND_RETRY_WINDOW_MS) {
      try {
        writeSendRetry(row.id, { attempts, firstFailedAt, nextAt: sendRetryAt(error, attempts, now()), reason: "credential-notice", model: null }, deps.dir);
        unlinkSync(mark);
        return;
      } catch {
        // Without a kept count the cap could not hold: it is not tried again.
      }
    }
    clearSendRetry(row.id, deps.dir);
    // With no mark on disk the next poll comes here again, and would queue the line each time.
    const status = requestStatus(row.id, deps.dir);
    if (existsSync(mark) && status.ok && status.status === "pending") queueRequestNote(row, text, deps, now());
  }
}

/** Leave `text`, a line about `row`, to the mirror's queue: posted when Telegram takes it, dropped when the request is closed first. */
function queueRequestNote(row: AssistantRequest, text: string, deps: EscalationDeps, now: number): void {
  try {
    queueMirror(deps.dir, "note", text, now, row.registryId === undefined ? {} : { requestId: row.registryId });
  } catch {
    deps.onEvent?.("note-failed", row.id);
  }
}

// ---------------------------------------------------------------------------------------------
// Characters that change what the operator reads without being seen (SEC-R2-002): bidi embeddings,
// overrides and isolates (Trojan Source), zero-width and other format characters, line and paragraph
// separators, and control characters. Tab, line feed and carriage return are ordinary whitespace.
// Everything shown makes them visible as `⟦U+XXXX⟧`, and a request that holds one is never allowed with
// one press: what the operator reads may differ in order or structure from what Allow approves.

// Also what draws as nothing or as a blank: every code point Unicode lets a renderer ignore (the Hangul fillers, the
// variation selectors, the grapheme joiner), the blank Braille pattern, the empty musical note, and every space but the
// ordinary one, which a shell does not split words at. The app marks the same set (`apps/desktop/src/session/toolInput.ts`).
// U+FE0E and U+FE0F right after an emoji only pick how it is drawn.
const HIDDEN = String.raw`(?![\t\n\r ]|\uFE0E|\uFE0F)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]|(?<!\p{Extended_Pictographic})(?:\uFE0E|\uFE0F)`;
const HIDDEN_CHAR = new RegExp(HIDDEN, "u");
const HIDDEN_CHARS = new RegExp(HIDDEN, "gu");

/** True when `text` holds a character `markHidden` would make visible. */
export function hasHiddenChars(text: string): boolean {
  return HIDDEN_CHAR.test(text);
}

/** `text` with every bidi, format and control character (but tab, LF, CR) replaced by `⟦U+XXXX⟧`. */
export function markHidden(text: string): string {
  return text.replace(HIDDEN_CHARS, (char) => `⟦U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟧`);
}

/** A label or description on one line: an embedded line break is shown as a visible `⏎`, never as a new line. */
function flattenLines(text: string): string {
  return text.replace(/\r\n|[\r\n\u2028\u2029]/g, " ⏎ ");
}

/** The request holds a character that changes what the operator reads (see `markHidden`). */
export function requestHasHiddenChars(request: AssistantRequest): boolean {
  const text = fullRequestText(request);
  return request.edit?.hidden === true || hasHiddenChars(isAskRow(request) ? plainSpaces(text) : text);
}

/** For prose (a question, a title, an answer), where a no-break or thin space is typography: read as an ordinary space. */
export function plainSpaces(text: string): string {
  return text.replace(/\p{Zs}/gu, " ");
}

export type AllowTarget = { ok: true; option: AskRowOption } | { ok: false; reason: string };

/**
 * The option Allow selects on a question: the single recommended one, shown in the message. Refused for a
 * floor class (an irreversible question is `destructive`), for a question the session leg had to cut, for
 * one holding hidden characters, and when not exactly one option is recommended.
 */
export function askAllowTarget(request: AssistantRequest): AllowTarget {
  const args = askArgsOf(request);
  if (args === undefined) return { ok: false, reason: "the question cannot be read" };
  if (isFloorClass(effectiveClass(request))) return { ok: false, reason: "this kind of question is never answered with one press" };
  if (args.truncated) return { ok: false, reason: "the question was cut before it reached the assistant, so it is not shown in full" };
  if (requestHasHiddenChars(request)) return { ok: false, reason: "the question holds hidden or direction-changing characters" };
  const recommended = args.options.filter((option) => option.recommended);
  if (recommended.length !== 1 || recommended[0] === undefined) return { ok: false, reason: "no single option is recommended" };
  return { ok: true, option: recommended[0] };
}

/** The verbs a request kind can use at all, before anything about the message is known. */
export function kindVerbs(request: AssistantRequest): CallbackVerb[] {
  if (!isAskRow(request)) {
    // Ask goes to the assistant chat, so a request of that chat itself has none.
    const ask: CallbackVerb[] = isAssistantChatRequest(request) ? [] : ["ask"];
    const alt: CallbackVerb[] = request.cardChoice === undefined ? [] : ["alt"];
    return requestHasHiddenChars(request) ? ["deny", ...ask] : ["allow", "deny", ...ask, ...alt];
  }
  // A named option is the operator's explicit choice: offered for every class, floor classes included (owner decision
  // 2026-12-18), whenever the options can be shown whole.
  const opt: CallbackVerb[] = optionButtonsWithheld(request) === undefined ? ["opt"] : [];
  return askAllowTarget(request).ok ? ["allow", "deny", "other", ...opt] : ["deny", "other", ...opt];
}

export type AskTextMatch = { kind: "option"; id: string } | { kind: "own"; text: string } | { kind: "refused" };

/** What an Other text means for a question: an option (by id, then label), an own answer, or nothing usable. */
export function matchAskText(args: AskRowArgs, raw: string): AskTextMatch {
  const text = raw.trim();
  const byId = args.options.find((option) => option.id === text);
  if (byId !== undefined) return { kind: "option", id: byId.id };
  const byLabel = args.options.find((option) => option.label === text);
  if (byLabel !== undefined) return { kind: "option", id: byLabel.id };
  if (args.allowFreeform && text.length > 0) return { kind: "own", text };
  return { kind: "refused" };
}

export interface ParsedCallback {
  verb: CallbackVerb | CardVerb;
  requestId: string;
  /** The option's index (0-based), for `opt` only. */
  index?: number;
}

export function parseCallbackData(data: string | undefined): ParsedCallback | undefined {
  if (data === undefined || Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) return undefined;
  const match = CALLBACK_PATTERN.exec(data);
  if (match === null) return undefined;
  const requestId = match[3] as string;
  if (match[2] !== undefined) return { verb: "opt", requestId, index: Number(match[2]) };
  return { verb: match[1] as CallbackVerb | CardVerb, requestId };
}

/** Why a question's options cannot be offered as buttons, or undefined when they can. */
export function optionButtonsWithheld(request: AssistantRequest): string | undefined {
  const args = askArgsOf(request);
  if (args === undefined) return "the question cannot be read";
  if (args.options.length === 0) return "the question has no options";
  if (args.options.length > OPTION_BUTTONS_MAX) return `the question has more than ${OPTION_BUTTONS_MAX} options`;
  if (requestHasHiddenChars(request)) return "the question holds hidden or direction-changing characters";
  if (args.options.some((option) => option.id.length > OPTION_ID_SHOWN_MAX)) return "an option id is too long to show";
  // The session leg cuts a label at 200 and a description at 500 characters (assistant-leg.ts): such a cut hides part
  // of an option. A cut of the question alone leaves every option whole.
  if (args.truncated && args.options.some((option) => option.label.length >= LEG_LABEL_MAX || option.description.length >= LEG_DESCRIPTION_MAX)) {
    return "an option was cut before it reached the assistant";
  }
  return undefined;
}

/** What the session leg cuts an option's label and description to (src/acp/assistant-leg.ts `askLeg`). */
const LEG_LABEL_MAX = 200;
const LEG_DESCRIPTION_MAX = 500;
/** The longest option id a card shows whole; a longer one withholds the option buttons. */
const OPTION_ID_SHOWN_MAX = 80;

// ---------------------------------------------------------------------------------------------
// The record kept beside the row.

export interface EscalationRecord {
  requestId: string;
  chatId: number;
  threadId: number;
  messageId: number;
  sentAt: string;
  /** The Telegram HTML as sent. */
  text: string;
  /** The one line (HTML) the message is cut to once closed. Absent on older records, which keep `text`. */
  headline?: string;
  /** Why the request came to the operator (the provider's reason). */
  reason: string;
  model: string | null;
  rightsVersion: number | null;
  suggestion?: { verdict: string; reason: string };
  /** The buttons the message offered. A press of any other verb is refused. Absent: the kind's verbs without Allow. */
  verbs?: CallbackVerb[];
  /**
   * The option ids the option buttons offered, by button index. A press of `opt:<i>` answers `options[i]` only when the
   * row's option `i` still has that id. Absent: no option button was offered.
   */
  options?: string[];
  /** The card's buttons read Approve and Reject, and so does its outcome. Absent: Allow and Deny. */
  words?: "approve";
  /** The request as the card showed it (`requestDigest`). An Allow for a row that reads otherwise is refused. */
  digest?: string;
  /** When Ask was pressed: one question per card. */
  askedAt?: string;
  /**
   * The row's deadline in ms when the message was posted: the one its session stamped when it asked, or the one
   * config.json held at the post when shorter or when the row carries none (review r2 F-020). A press is judged by
   * the shorter of this, the row's own and the deadline config.json holds now, so a deadline raised later never
   * answers a row whose session already stopped waiting (review r1 F-015). Absent on records written before it.
   */
  deadlineMs?: number;
  /**
   * Set once the closing edit after the session closed the row is settled, however it ended (`closeOutcome`); the
   * message is not edited again, by this process or after a restart.
   */
  closedAt?: string;
  /**
   * How that closing edit ended: `edited`; `unchanged` (Telegram said "message is not modified": it already read
   * so); `refused` (any other 4xx: the message, the topic or the bot's access is gone); `gave-up` (transient
   * failures until the attempt cap, so the message may still show its buttons; a press on it changes nothing).
   */
  closeOutcome?: CloseOutcome;
  /** Failed transient attempts of the closing edit so far, kept so a restart does not reset the cap. */
  closeAttempts?: number;
  /**
   * The copy of the message an earlier version posted in the assistant's own topic of the asking session
   * (session-topics.ts). None is made any more; a card that has one still closes both.
   */
  copies?: EscalationCopy[];
  /**
   * The closing edit some copies still owe: their edit failed on the network or a server error while the card was
   * closed. The sweep tries them again with backoff, up to the close-attempt cap; a copy edited, refused or already
   * reading so leaves the list, and the field goes once the list is empty.
   */
  copyEdit?: CopyEdit;
}

/** One more message showing the same card. */
export interface EscalationCopy {
  chatId: number;
  threadId: number;
  messageId: number;
}

/** A closing edit not yet made to some copies of a card. */
export interface CopyEdit {
  text: string;
  parseMode?: "HTML";
  copies: EscalationCopy[];
  /** Failed retries so far (the first, failed edit not counted). */
  attempts: number;
}

export const CLOSE_OUTCOMES = ["edited", "unchanged", "refused", "gave-up"] as const;
export type CloseOutcome = (typeof CLOSE_OUTCOMES)[number];

/** The verbs a posted message offers: what was recorded, never more than the kind can use. Fails closed on Allow. */
export function offeredVerbs(request: AssistantRequest, record: Pick<EscalationRecord, "verbs" | "options">): CallbackVerb[] {
  const kind = kindVerbs(request);
  const recorded = record.verbs ?? kind.filter((verb) => verb !== "allow" && verb !== "opt" && verb !== "ask" && verb !== "alt");
  return kind.filter((verb) => recorded.includes(verb) && (verb !== "opt" || (record.options !== undefined && record.options.length > 0)));
}

/**
 * The option a press of `opt:<index>` answers: the row's option at `index`, when the posted buttons offered exactly that
 * id there. Undefined otherwise (the row's options changed, or no such button was offered).
 */
export function pressedOption(request: AssistantRequest, record: Pick<EscalationRecord, "options">, index: number): AskRowOption | undefined {
  const offered = record.options?.[index];
  const option = askArgsOf(request)?.options[index];
  return offered !== undefined && option !== undefined && option.id === offered ? option : undefined;
}

/**
 * What a yes approves, as one value: the call, where it runs, the summary the card was made from, what the second yes
 * adds, and whether the card warned about outside text.
 */
export function requestDigest(request: AssistantRequest): string {
  const { tool, args, project, sessionId, edit, cardChoice, untrustedOrigin } = request;
  return createHash("sha256").update(JSON.stringify([tool, args, project, sessionId, edit ?? null, cardChoice ?? null, untrustedOrigin ?? null])).digest("hex");
}

function escalationFile(requestId: string, dir?: string): string {
  return path.join(assistantInboxDir(dir), `${requestId}.escalation.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The escalation of `requestId`, or undefined when none was posted or the file cannot be used. */
export function readEscalation(requestId: string, dir?: string): EscalationRecord | undefined {
  const read = readConfigFile(escalationFile(requestId, dir));
  if (!read.ok) return undefined;
  try {
    const value: unknown = JSON.parse(read.text);
    if (!isRecord(value) || value.requestId !== requestId) return undefined;
    if (typeof value.chatId !== "number" || typeof value.threadId !== "number" || typeof value.messageId !== "number") return undefined;
    if (typeof value.sentAt !== "string" || typeof value.text !== "string" || typeof value.reason !== "string") return undefined;
    if (value.headline !== undefined && typeof value.headline !== "string") return undefined;
    if (value.verbs !== undefined && (!Array.isArray(value.verbs) || !value.verbs.every((verb) => (CALLBACK_VERBS as readonly unknown[]).includes(verb)))) return undefined;
    if (value.options !== undefined && (!Array.isArray(value.options) || value.options.length > OPTION_BUTTONS_MAX || !value.options.every((id) => typeof id === "string"))) return undefined;
    if (value.words !== undefined && value.words !== "approve") return undefined;
    if (value.digest !== undefined && typeof value.digest !== "string") return undefined;
    if (value.askedAt !== undefined && typeof value.askedAt !== "string") return undefined;
    if (value.closedAt !== undefined && typeof value.closedAt !== "string") return undefined;
    if (value.deadlineMs !== undefined && (typeof value.deadlineMs !== "number" || !Number.isSafeInteger(value.deadlineMs) || value.deadlineMs <= 0)) return undefined;
    if (value.closeOutcome !== undefined && !(CLOSE_OUTCOMES as readonly unknown[]).includes(value.closeOutcome)) return undefined;
    if (value.closeAttempts !== undefined && (typeof value.closeAttempts !== "number" || !Number.isSafeInteger(value.closeAttempts) || value.closeAttempts < 0)) return undefined;
    if (value.copies !== undefined && (!Array.isArray(value.copies) || !value.copies.every(isCopy))) return undefined;
    if (value.copyEdit !== undefined && !isCopyEdit(value.copyEdit)) return undefined;
    return value as unknown as EscalationRecord;
  } catch {
    return undefined;
  }
}

function isCopy(value: unknown): value is EscalationCopy {
  return isRecord(value) && typeof value.chatId === "number" && typeof value.threadId === "number" && typeof value.messageId === "number";
}

function isCopyEdit(value: unknown): value is CopyEdit {
  return isRecord(value) && typeof value.text === "string" && (value.parseMode === undefined || value.parseMode === "HTML")
    && Array.isArray(value.copies) && value.copies.every(isCopy)
    && typeof value.attempts === "number" && Number.isSafeInteger(value.attempts) && value.attempts >= 0;
}

/**
 * Edit every message of a card (the one in the machine topic, then its copies) the same way. The machine topic's
 * message decides the outcome; a copy that cannot be edited is only reported through `onCopyFailed`, with the copy.
 */
export async function editCardMessages(
  bot: BotApi,
  record: Pick<EscalationRecord, "chatId" | "messageId" | "copies">,
  edit: { text: string; parseMode?: "HTML" },
  onCopyFailed?: (error: unknown, copy: EscalationCopy) => void,
): Promise<void> {
  try {
    await bot.editMessageText({ chatId: record.chatId, messageId: record.messageId, ...edit });
  } finally {
    for (const copy of record.copies ?? []) {
      try {
        await bot.editMessageText({ chatId: copy.chatId, messageId: copy.messageId, ...edit });
      } catch (error) {
        onCopyFailed?.(error, copy);
      }
    }
  }
}

export function writeEscalation(record: EscalationRecord, dir?: string): void {
  ensureAssistantDir(dir, INBOX_DIRNAME);
  writeOwnerOnlyFileAtomic(escalationFile(record.requestId, dir), `${JSON.stringify(record, null, 2)}\n`);
}

const ESCALATION_SUFFIX = ".escalation.json";

/** Ids of the rows an escalation was posted for, by file name only. */
export function listEscalatedIds(dir?: string): string[] {
  const inbox = assistantInboxDir(dir);
  if (!existsSync(inbox)) return [];
  return readdirSync(inbox)
    .filter((name) => name.endsWith(ESCALATION_SUFFIX))
    .map((name) => name.slice(0, -ESCALATION_SUFFIX.length))
    .filter(isRequestId);
}

/** A `dropped` reason the session side writes when it stops waiting (src/acp/assistant-leg.ts). */
function closedBySession(reason: string | undefined): boolean {
  return reason === ANSWERED_IN_CHAT_REASON || reason === SETTLED_BY_SESSION_REASON || reason === CLOSED_UNANSWERED_REASON;
}

/**
 * A row closed somewhere other than the Telegram topic whose message still shows its buttons: dropped by its session,
 * or answered in Keryx Desktop or by the assistant chat (src/assistant/request-answer.ts).
 */
export function closedElsewhere(status: string, reason: string | undefined): boolean {
  if (status === "dropped") return closedBySession(reason);
  return status === "answered" && (reason === ANSWERED_IN_DESKTOP_REASON || reason === ANSWERED_BY_ASSISTANT_REASON || reason === ANSWERED_CONFIRMED_IN_CHAT_REASON);
}

// ---------------------------------------------------------------------------------------------
// Send retries: a transient failure of the post keeps the row pending (see the header).

/** Transient send failures, in all and across restarts, before the row is recorded `undelivered`. */
export const MAX_SEND_ATTEMPTS = 5;
/** The longest a row is retried after its first failed send, whatever the count. */
export const SEND_RETRY_WINDOW_MS = 10 * 60_000;
/** Wait after the first transient failure; it doubles with each further failure. */
export const SEND_RETRY_BASE_MS = 5_000;

/** A post that failed transiently: when it may be tried again, and what was already decided for it. */
export interface SendRetryState {
  attempts: number;
  firstFailedAt: number;
  nextAt: number;
  reason: string;
  model: string | null;
  suggestion?: { verdict: "allow" | "deny" | "unsure"; reason: string };
}

function sendStateFile(requestId: string, dir?: string): string {
  return path.join(assistantInboxDir(dir), `${requestId}.send.json`);
}

/** The retry state of `requestId`'s post, or undefined when no send failed (or the file cannot be used). */
export function readSendRetry(requestId: string, dir?: string): SendRetryState | undefined {
  const read = readConfigFile(sendStateFile(requestId, dir));
  if (!read.ok) return undefined;
  try {
    const value: unknown = JSON.parse(read.text);
    if (!isRecord(value)) return undefined;
    const { attempts, firstFailedAt, nextAt, reason, model, suggestion } = value;
    if (typeof attempts !== "number" || !Number.isSafeInteger(attempts) || attempts < 1) return undefined;
    if (typeof firstFailedAt !== "number" || typeof nextAt !== "number" || typeof reason !== "string") return undefined;
    if (model !== null && typeof model !== "string") return undefined;
    const kept =
      isRecord(suggestion) && (suggestion.verdict === "allow" || suggestion.verdict === "deny" || suggestion.verdict === "unsure") && typeof suggestion.reason === "string"
        ? { suggestion: { verdict: suggestion.verdict as "allow" | "deny" | "unsure", reason: suggestion.reason } }
        : {};
    return { attempts, firstFailedAt, nextAt, reason, model, ...kept };
  } catch {
    return undefined;
  }
}

function writeSendRetry(requestId: string, state: SendRetryState, dir?: string): void {
  ensureAssistantDir(dir, INBOX_DIRNAME);
  writeOwnerOnlyFileAtomic(sendStateFile(requestId, dir), `${JSON.stringify(state)}\n`);
}

function clearSendRetry(requestId: string, dir?: string): void {
  try {
    unlinkSync(sendStateFile(requestId, dir));
  } catch {
    // None was kept.
  }
}

/** When a send that failed transiently for the `attempts`-th time may be tried again. */
function sendRetryAt(error: unknown, attempts: number, now: number): number {
  const backoff = SEND_RETRY_BASE_MS * 2 ** (attempts - 1);
  const asked = isBotApiError(error) && error.kind === "rate-limited" ? Math.max(1, error.retryAfterSec ?? 1) * 1000 : 0;
  return now + Math.min(Math.max(backoff, asked), SEND_RETRY_WINDOW_MS);
}

/** How a posted message reads once the session closed its row, and what a later press is told. */
export interface SessionClosure {
  label: string;
  closing: string;
  notice: string;
}

/** An answer written elsewhere, in the words of a closed message. */
function answerWords(resolution: AssistantResolution): string {
  const answer = resolution.answer;
  if (answer === undefined) return "answered";
  if (answer.decision !== "other") return answer.decision === "allow" ? "allowed" : "denied";
  return `answered "${oneLine(answer.text, 120)}"`;
}

/** The final state of a message whose row was closed some way other than an answer given here. */
export function sessionClosure(status: ResolvedStatus, resolution: AssistantResolution | undefined): SessionClosure {
  if (status === "dropped" && resolution?.reason === ANSWERED_IN_CHAT_REASON) {
    return { label: "Answered", closing: "answered in the assistant chat", notice: "Already answered in the chat." };
  }
  if (status === "answered" && resolution?.reason === ANSWERED_IN_DESKTOP_REASON) {
    return { label: "Answered", closing: `${answerWords(resolution)} by you in Keryx Desktop`, notice: "Already answered in Keryx Desktop." };
  }
  if (status === "answered" && resolution?.reason === ANSWERED_CONFIRMED_IN_CHAT_REASON) {
    return { label: "Answered", closing: `${answerWords(resolution)} by you, confirmed in the assistant chat`, notice: "Already answered in the assistant chat." };
  }
  if (status === "answered" && resolution?.reason === ANSWERED_BY_ASSISTANT_REASON) {
    return { label: "Answered", closing: `${answerWords(resolution)} by the assistant`, notice: "Already answered by the assistant." };
  }
  if (resolution?.reason === CLOSED_UNANSWERED_REASON) {
    return { label: "Closed without an answer", closing: "closed in Keryx Desktop without an answer", notice: "Already closed without an answer." };
  }
  const closing = resolution?.reason === SETTLED_BY_SESSION_REASON ? "settled in the session (answered there or cancelled)" : (resolution?.reason ?? status);
  return { label: "Closed", closing, notice: `Already ${status}.` };
}

// ---------------------------------------------------------------------------------------------
// The message.

const SUMMARY_MAX = 120;
const FIELD_MAX = 150;
const REASON_MAX = 300;
/**
 * Characters of the full request shown. Telegram's limit is 4096 characters of text AFTER entity parsing
 * (escaping does not count); every other line of the message is bounded too, so the whole message stays
 * well under it. Longer requests are cut and lose their Allow button.
 */
export const DETAIL_MAX = 1_500;

function oneLine(text: string, max: number): string {
  // Hidden characters are made visible before whitespace is folded (`\s` also matches U+FEFF and U+2028).
  const flat = markHidden(redactSensitiveLines(plainSpaces(text))).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${clipSafe(flat, max - 1)}…` : flat;
}

/** The request in one line: the command, path or question, else the tool. */
export function requestSummary(request: Pick<AssistantRequest, "tool" | "args">, max: number = SUMMARY_MAX): string {
  const { main } = readableArgs(request.args);
  return oneLine(main.length > 0 ? main : request.tool, max);
}

/** `<b>project</b> · what`: the line a closed message is cut to. */
export function headlineOf(request: AssistantRequest, home?: string): string {
  const { main } = readableArgs(request.args);
  // Only a path is shortened: a command must read as it runs.
  const path = home !== undefined && request.kind === "edit" && main !== "" ? oneLine(shortPath(main, request.project, home), SUMMARY_MAX) : undefined;
  return `<b>${escapeHtml(projectTitle(request))}</b> · ${escapeHtml(path ?? requestSummary(request))}`;
}

/** The project's folder name; the assistant's own chat is named as itself. */
function projectTitle(request: AssistantRequest): string {
  return isAssistantChatRequest(request) ? "Assistant chat" : oneLine(projectName(request.project), FIELD_MAX);
}

/** What the request wants, in words. */
export function wantText(request: AssistantRequest): string {
  if (isAskRow(request)) return "Asks you a question";
  if (request.tool === "shell_exec") return "Wants to run a command";
  return `Wants to use ${oneLine(request.tool, FIELD_MAX)}`;
}

/** The reason line, in words. An unknown reason is shown as it is, redacted and clipped. */
export function escalationReasonText(reason: string): string {
  switch (reason) {
    case "suggest-only":
      return "The assistant only suggests answers; you decide.";
    case "floor-class":
      return "This kind of request is never answered by the assistant.";
    case "rights-never":
      return "Your rights file says the assistant never answers this kind of request.";
    case "deadline-near":
      return "Too little time was left to ask the model for a suggestion; you decide.";
    case ASSISTANT_CHAT_REASON:
      return "Asked by the assistant's own chat; the assistant never answers its own requests, you decide.";
    default:
      return `The assistant could not suggest an answer (${oneLine(reason, REASON_MAX)}).`;
  }
}

export interface EscalationView {
  reason: string;
  suggestion?: { verdict: string; reason: string };
  /** The `approvalCard` switch is on: Approve / Reject / Ask, and what an edit changes. `home` is shown as `~`. */
  approvalCard?: { readonly home: string };
}

/** Cut `text` at `max` UTF-16 units without splitting a surrogate pair. */
function clipSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/**
 * The full request as the operator reads it before allowing: every argument, whitespace kept. `main` is the
 * command, path or question; `rest` is every other argument, shown in its own block so the text of `main`
 * cannot draw a false argument line. Each question option stays on its own line: a line break inside an id,
 * label or description is shown as `⏎`, so option text cannot draw an extra option line or a false
 * "(recommended)" mark (SEC-R2-002). Not yet redacted or marked.
 */
function fullRequest(request: AssistantRequest): ReadableArgs {
  const ask = askArgsOf(request);
  if (ask !== undefined) {
    const options = ask.options.map((option) => {
      const description = option.description.trim().length === 0 ? "" : ` - ${flattenLines(option.description)}`;
      return `${flattenLines(option.id)}: ${flattenLines(option.label)}${option.recommended ? " (recommended)" : ""}${description}`;
    });
    return { main: [ask.question, "", "Options:", ...options, "", `Own answer allowed: ${ask.allowFreeform ? "yes" : "no"}`].join("\n"), rest: "" };
  }
  return readableArgs(request.args);
}

/** Every argument of the request as the operator reads it before answering; not yet redacted or marked. */
export function fullRequestText(request: AssistantRequest): string {
  const { main, rest } = fullRequest(request);
  return [main, rest].filter((part) => part.length > 0).join("\n");
}

/** What a card may show of a request that is no question, and whether that is all of it. */
export interface ShownRequest {
  readonly main: string;
  readonly rest: string;
  /** The start of it all, cut to what a card holds. */
  readonly excerpt: string;
  /** It fits a card; else no Allow. */
  readonly whole: boolean;
  /** It holds hidden characters, shown as `⟦U+XXXX⟧`; then no Allow. */
  readonly hidden: boolean;
  /** Something that reads as a secret was taken out of what is shown. */
  readonly redacted: boolean;
}

/** The rules of a request's own text on a card, for a surface that draws the card itself (`acp/topic-approval.ts`). */
export function shownRequest(request: AssistantRequest): ShownRequest {
  const { main, rest } = fullRequest(request);
  const mask = requestMask(request.project);
  const shown = (text: string): string => markHidden(mask(text));
  const raw = fullRequestText(request);
  const full = shown(raw);
  const whole = full.length <= DETAIL_MAX;
  return {
    main: shown(main), rest: shown(rest),
    excerpt: whole ? full : `${clipSafe(full, DETAIL_MAX)}…`,
    whole, hidden: requestHasHiddenChars(request), redacted: mask(raw) !== raw || wouldBeMasked(request),
  };
}

export interface RenderedEscalation {
  text: string;
  inlineKeyboard: InlineKeyboard;
  /** The verbs the buttons offer; kept with the record so a press of any other verb is refused. */
  verbs: CallbackVerb[];
  /** The option ids the option buttons offer, by button index; empty when none is offered. Kept with the record. */
  options: string[];
  /** False when the full request was cut, here or by the session leg before the row was written: then no Allow button is offered. */
  fullyShown: boolean;
  /** True when the request held hidden characters (shown as `⟦U+XXXX⟧`): then no Allow button is offered. */
  hiddenChars: boolean;
}

const BUTTON_TEXT: Record<Exclude<CallbackVerb, "opt" | "alt">, string> = { allow: "✅ Allow", deny: "❌ Deny", ask: "💬 Ask", other: "✏️ Other answer" };
/** The words of a permission card with the `approvalCard` switch on (owner decision, p5-plan Q3). The second yes keeps its own label. */
const APPROVE_TEXT: Partial<Record<CallbackVerb, string>> = { allow: "✅ Approve", deny: "❌ Reject" };
const CANCEL_QUESTION_TEXT = "❌ Cancel question";
const BUTTON_STYLE: Partial<Record<CallbackVerb, InlineButtonStyle>> = { allow: "success", deny: "danger" };
/** Telegram's copy_text limit, in characters. */
const COPY_MAX = 256;
/** Longest "Working on" text the card shows, in characters. */
const TASK_MAX = 300;
/** Longest text of a card's second yes on its button, in characters. */
const CHOICE_BUTTON_LABEL_MAX = CARD_CHOICE_LABEL_MAX;
/** The app's card says the same (`Approvals.tsx`). */
const UNTRUSTED_ORIGIN_WARNING = "this call follows content from an untrusted source (a web page or tool output). Check what it does with care.";
/** Longest option label on a button, in characters. */
const OPTION_BUTTON_LABEL_MAX = 40;
/** Longest option description in a question card's option list; a longer one is cut (the label and id never are). */
const OPTION_DESCRIPTION_SHOWN_MAX = 100;
/** Past this many characters the option list drops its descriptions, so ids and labels always fit whole. */
const OPTION_LIST_MAX = 1_800;
/** The question body and its option list together; the body is cut to what the list leaves, never below QUESTION_MIN. */
const ASK_BODY_MAX = 2_400;
const QUESTION_MIN = 200;

interface AskBody {
  blocks: string[];
  /** The question text was cut here (only the question: the option list is always whole). */
  questionCut: boolean;
  /** Some option description was cut or left out of the list. */
  descriptionsCut: boolean;
}

/** A question card's body: the question (cut to what the option list leaves) and the full option list. Pure. */
function renderAskBody(args: AskRowArgs, shownText: (text: string) => string): AskBody {
  const listOf = (descriptionMax: number): { text: string; cut: boolean } => {
    let cut = false;
    const lines = args.options.map((option, index) => {
      const description = flattenLines(option.description.trim());
      let shownDescription = "";
      if (description.length > 0) {
        if (descriptionMax <= 0) cut = true;
        else if (description.length > descriptionMax) {
          cut = true;
          shownDescription = ` - ${clipSafe(description, descriptionMax - 1)}…`;
        } else shownDescription = ` - ${description}`;
      }
      return `${index + 1}. ${flattenLines(option.id)}: ${flattenLines(option.label)}${option.recommended ? " ★ recommended" : ""}${shownDescription}`;
    });
    return { text: shownText([...lines, "", `Own answer allowed: ${args.allowFreeform ? "yes" : "no"}`].join("\n")), cut };
  };
  let list = listOf(OPTION_DESCRIPTION_SHOWN_MAX);
  if (list.text.length > OPTION_LIST_MAX) list = listOf(0);
  const question = shownText(args.question);
  const questionMax = Math.max(QUESTION_MIN, ASK_BODY_MAX - list.text.length);
  const questionCut = question.length > questionMax;
  const shownQuestion = questionCut ? `${clipSafe(question, questionMax - 1)}…` : question;
  const blocks = [
    `<pre>${escapeHtml(shownQuestion.length === 0 ? "(no question text)" : shownQuestion)}</pre>`,
    "Options:",
    `<pre>${escapeHtml(list.text)}</pre>`,
  ];
  return { blocks, questionCut, descriptionsCut: list.cut };
}

/** A file's path from the project folder, or from `~`. Only the start of the path is replaced, so it still names one file. */
function shortPath(path: string, project: string, home: string): string {
  if (project.length > 1 && path.startsWith(`${project}/`) && !path.startsWith(`${project}//`)) return path.slice(project.length + 1);
  return home.length > 1 && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** What an edit changes, for its approval card. Undefined for any other request, and for one that cannot be summarised. */
function editBody(request: AssistantRequest, home: string): EditBody | undefined {
  if (request.kind !== "edit" || isAskRow(request)) return undefined;
  const mask = requestMask(request.project);
  const shown = (text: string): string => markHidden(mask(text));
  // A patch is shown as it is, its paths and its text: a path in it counts from the project folder, so there is nothing to
  // shorten, and a changed line must read as it is written.
  const show = { text: shown, path: (path: string): string => shown(flattenLines(path)) };
  const summary = request.edit ?? summarizeEdit(request.tool, request.args, hasHiddenChars);
  if (summary === undefined) return renderPathsBody(request.args, { ...show, path: (path) => show.path(shortPath(path, request.project, home)) }, DETAIL_MAX);
  return renderEditBody(summary, request.edit === undefined ? patchArgs(request.args) : undefined, show, DETAIL_MAX);
}

/** The summary of a patch too long for its row was masked before the row was written. */
const summaryIsMasked = (edit: AssistantRequest["edit"]): boolean => edit !== undefined && /\[REDACTED:\w+\]/.test(`${edit.hunk?.text ?? ""}\n${edit.other}`);

/** The message text (Telegram HTML), the buttons and the verbs they offer. Pure. */
export function renderEscalation(request: AssistantRequest, view: EscalationView): RenderedEscalation {
  const session = request.sessionName?.trim() ?? "";
  const approval = isAskRow(request) ? undefined : view.approvalCard;
  const allowWord = approval === undefined ? "Allow" : "Approve";
  /** Prose about the request, with this machine's folders shortened. */
  const short = (text: string): string => (approval === undefined ? text : shortenFolders(text, { projects: [request.project], home: approval.home }));
  const task = oneLine(short(request.sessionTask ?? ""), TASK_MAX);
  const raw = fullRequestText(request);
  const hiddenChars = requestHasHiddenChars(request);
  const mask = requestMask(request.project);
  const shownText = (text: string): string => markHidden(mask(isAskRow(request) ? plainSpaces(text) : text));
  const full = shownText(raw);
  const askArgs = telegramAskArgsOf(request);
  // A row the session leg cut is not shown in full however short it is now (logic F-001, SEC-R2-001).
  const cutBySession = askArgs?.truncated === true;
  const askBody = askArgs === undefined ? undefined : renderAskBody(askArgs, shownText);
  // A question always shows its whole option list; only its own text may be cut. Anything else is cut as one block.
  const edit = approval === undefined ? undefined : editBody(request, approval.home);
  const fitsHere = edit !== undefined ? edit.whole : askBody === undefined ? full.length <= DETAIL_MAX : !askBody.questionCut && !askBody.descriptionsCut;
  // The door refuses a request that would be shown masked (`holdsSecret`). A row that is here all the same gets no Allow:
  // the operator would approve what the card does not show.
  const masked = mask(raw) !== raw || wouldBeMasked(request) || summaryIsMasked(request.edit);
  const fullyShown = fitsHere && !cutBySession && !masked;
  const ask = isAskRow(request);
  // Option buttons: one per option, for any class, when every option is shown whole (`optionButtonsWithheld`).
  const optionIds = kindVerbs(request).includes("opt") && askArgs !== undefined ? askArgs.options.map((option) => option.id) : [];
  // kindVerbs already drops Allow for a cut question and for hidden characters; the length is checked here. With option
  // buttons a question needs no Allow: the recommended option has its own (★) button.
  const verbs = kindVerbs(request).filter((verb) => {
    if (verb === "allow" || verb === "alt") return (fullyShown || edit?.enough === true) && !masked && !hiddenChars && optionIds.length === 0;
    if (verb === "ask") return approval !== undefined;
    if (verb === "opt") return optionIds.length > 0;
    // A question's Other answer is an own answer; without option buttons it also takes an option id or label.
    if (verb === "other" && ask) return askArgs?.allowFreeform === true || optionIds.length === 0;
    return true;
  });
  const block = (text: string, language?: string): string =>
    language === undefined ? `<pre>${escapeHtml(text)}</pre>` : `<pre><code class="language-${language}">${escapeHtml(text)}</code></pre>`;
  const { main, rest } = fullRequest(request);
  const isShell = request.tool === "shell_exec" && !ask;
  const blocks: string[] = [];
  if (askBody !== undefined) blocks.push(...askBody.blocks);
  else if (edit !== undefined) blocks.push(...edit.blocks);
  else if (!fitsHere) blocks.push(block(`${clipSafe(full, DETAIL_MAX)}…`));
  else if (full.length === 0) blocks.push(block(request.tool));
  else {
    if (main.length > 0) blocks.push(block(shownText(main), isShell ? "bash" : undefined));
    if (rest.length > 0) blocks.push("Other arguments:", block(shownText(rest)));
  }
  // What the operator may copy: a short shell command exactly as it is shown (redacted), never one with hidden characters.
  const shownCommand = shownText(main);
  const copyable = isShell && fitsHere && !hiddenChars && shownCommand.length >= 1 && Array.from(shownCommand).length <= COPY_MAX;
  const lines = [
    `${ask ? "❓ <b>Question</b>" : `🔐 <b>${allowWord}?</b>`} · <b>${escapeHtml(projectTitle(request))}</b>${session.length === 0 ? "" : ` · ${escapeHtml(oneLine(session, FIELD_MAX))}`}`,
    escapeHtml(wantText(request)),
    ...blocks,
    ...(request.ownerRisk === undefined ? [] : [`⚠️ <b>It ${escapeHtml(oneLine(shownText(request.ownerRisk), REASON_MAX))}</b>, so only you answer it.`]),
    // The context, the reason and the suggestion are secondary: one fold, plain text only (entities cannot nest in a quote).
    `<blockquote expandable>${[
      ...(task.length === 0 ? [] : [`<b>Working on</b>: ${escapeHtml(task)}`]),
      `<b>Why you are asked</b>: ${escapeHtml(escalationReasonText(view.reason))}`,
      ...(view.suggestion === undefined
        ? []
        : [`<b>Suggested answer</b>: ${escapeHtml(`${oneLine(view.suggestion.verdict, 20)}. ${oneLine(short(view.suggestion.reason), REASON_MAX)}`)}`]),
    ].join("\n")}</blockquote>`,
  ];
  if (askBody !== undefined) {
    if (askBody.questionCut) lines.push(`<b>Not shown in full</b>: ${escapeHtml("the question text is longer than this message can show; every option is listed whole.")}`);
    else if (askBody.descriptionsCut) lines.push(`<b>Not shown in full</b>: ${escapeHtml("option descriptions are shortened here; every option id and label is listed whole.")}`);
    if (cutBySession) lines.push(`<b>Cut by the session</b>: ${escapeHtml("the session cut the question before it reached the assistant.")}`);
  } else if (edit?.cut !== undefined) {
    lines.push(`<b>Not shown in full</b>: ${escapeHtml(`${edit.cut}${edit.enough ? "" : ` ${allowWord} is not offered here.`}`)}`);
  } else if (!fitsHere) {
    lines.push(`<b>Not shown in full</b>: ${escapeHtml(`the request is longer than this message can show, so ${allowWord} is not offered here: read it whole and answer in Keryx Desktop (the Assistant's Status panel or the session's own card).`)}`);
  } else if (cutBySession) {
    lines.push(`<b>Not shown in full</b>: ${escapeHtml("the session cut the request before it reached the assistant, so Allow is not offered here: read it whole and answer in Keryx Desktop (the Assistant's Status panel or the session's own card).")}`);
  }
  if (request.untrustedOrigin === true) lines.push(`⚠️ <b>After outside text</b>: ${escapeHtml(UNTRUSTED_ORIGIN_WARNING)}`);
  if (hiddenChars) {
    lines.push(`<b>Hidden characters</b>: ${escapeHtml(`the request holds invisible or direction-changing characters, shown as ⟦U+…⟧, so ${ask ? "no option button is" : `${allowWord} is not`} offered here.`)}`);
  }
  if (ask) {
    if (optionIds.length > 0) {
      // A floor-class question answered by a button whose text was shortened: say so right above the buttons.
      if ((askBody?.questionCut === true || cutBySession) && isFloorClass(effectiveClass(request))) {
        lines.push(`<b>Question shortened</b>: ${escapeHtml("open in Keryx for the full text.")}`);
      }
      lines.push(`<b>Answer</b>: ${escapeHtml("press an option (★ is the recommended one).")} <b>Cancel question</b>: ${escapeHtml("dismisses it.")}`);
    } else {
      const withheld = optionButtonsWithheld(request);
      const target = askAllowTarget(request);
      if (target.ok && verbs.includes("allow")) {
        lines.push(`<b>Allow selects</b>: ${escapeHtml(oneLine(`${target.option.id}: ${target.option.label}`, FIELD_MAX))}`);
      }
      lines.push(`<b>Option buttons</b>: ${escapeHtml(`not offered, ${withheld ?? "the options cannot be shown"}.`)} <b>Cancel question</b>: ${escapeHtml("dismisses it.")}`);
    }
    if (verbs.includes("other")) {
      lines.push(`<b>Other answer</b>: ${escapeHtml(optionIds.length > 0 ? "reply with your own answer." : "reply with an option id or label, or your own answer if the question takes one.")}`);
    }
  }
  if (verbs.includes("ask")) lines.push(`<b>Ask</b>: ${escapeHtml("the assistant chat finds out what this does; the request stays open.")}`);
  const folder = approval === undefined ? request.project : shortenFolders(request.project, { projects: [], home: approval.home });
  lines.push(`<i>${escapeHtml(`${effectiveClass(request)} · ${oneLine(folder, FIELD_MAX)}`)}</i>`);
  const button = (verb: Exclude<CallbackVerb, "opt">) => ({
    text: verb === "alt" ? `✅ ${oneLine(request.cardChoice?.label ?? "", CHOICE_BUTTON_LABEL_MAX)}`
      : verb === "deny" && ask ? CANCEL_QUESTION_TEXT : ((approval === undefined ? undefined : APPROVE_TEXT[verb]) ?? BUTTON_TEXT[verb]),
    callback_data: callbackData(verb, request.id),
    ...(BUTTON_STYLE[verb] === undefined ? {} : { style: BUTTON_STYLE[verb] }),
  });
  const optionRows = (askArgs?.options ?? [])
    .filter((_, index) => index < optionIds.length)
    // `oneLine` redacts (redactSensitiveLines) and marks hidden characters: a label is the session's text.
    .map((option, index) => [{ text: `${option.recommended ? "★ " : ""}${oneLine(option.label, OPTION_BUTTON_LABEL_MAX)}`, callback_data: callbackData("opt", request.id, index) }]);
  const plain = verbs.filter((verb): verb is Exclude<CallbackVerb, "opt"> => verb !== "opt");
  const firstRow = plain.filter((verb) => verb !== "other" && verb !== "alt").map(button);
  const inlineKeyboard: InlineKeyboard = ask
    ? [...optionRows, ...(plain.length === 0 ? [] : [plain.map(button)])]
    : [
        ...(firstRow.length === 0 ? [] : [firstRow]),
        ...(verbs.includes("alt") ? [[button("alt")]] : []),
        ...(verbs.includes("other") ? [[button("other")]] : []),
        ...(copyable ? [[copyTextButton("📋 Copy", shownCommand)]] : []),
      ];
  return { text: lines.join("\n"), inlineKeyboard, verbs, options: optionIds, fullyShown, hiddenChars };
}

/**
 * The icon and word a closed request shows, from the closure's label and its plain-text reason. Every label that
 * reaches here is mapped on purpose: "Expired" (no answer in time), "Answered" (an operator press, or the assistant
 * chat answered it), "Closed" (the session settled it itself, or it was closed with no answer: the session is gone,
 * the request could not be recorded, it was cancelled). Only an answer given elsewhere reads "Answered in the app";
 * a card closed without any answer never claims one.
 */
function outcomeOf(label: string, closing: string, words?: "approve"): { icon: string; word: string } {
  if (label === "Expired") return { icon: "⏰", word: "Expired" };
  // The words a registry record gives (registry-closure.ts): the place is in the label itself.
  if (label.startsWith("Answered in ")) return { icon: "↩️", word: label };
  // A permission record names its decision (slice 5): "Allowed in Keryx Desktop", "Denied in Telegram".
  if (label.startsWith("Allowed in ")) return { icon: "✅", word: label };
  if (label.startsWith("Denied in ")) return { icon: "❌", word: label };
  if (label === "Closed without an answer") return { icon: "⏹️", word: label };
  if (label === "Answered") {
    if (/^allowed by you/.test(closing)) return { icon: "✅", word: words === undefined ? "Allowed" : "Approved" };
    if (/^(denied|dismissed) by you/.test(closing)) return { icon: "❌", word: words === undefined ? "Denied" : "Rejected" };
    if (/^answered by you/.test(closing)) return { icon: "✅", word: "Answered" };
    return { icon: "↩️", word: "Answered in the app" };
  }
  // The session settled the request itself (answered there or cancelled): the same words sessionClosure writes.
  if (label === "Closed" && /^settled in the session/.test(closing)) return { icon: "↩️", word: "Answered in the app" };
  return { icon: "⏹️", word: "Closed" };
}

/** The closed message: the outcome, the headline and the reason, no buttons. `closing` is plain text. */
export function finalText(record: Pick<EscalationRecord, "text" | "headline" | "words">, label: string, closing: string): string {
  const { icon, word } = outcomeOf(label, closing, record.words);
  const detail = oneLine(closing, REASON_MAX);
  const reason = /^(allowed|denied|dismissed) by you$/.test(detail) ? "" : `\n<i>${escapeHtml(detail)}</i>`;
  if (record.headline !== undefined) return `${icon} <b>${word}</b> · ${record.headline}${reason}`;
  // No headline kept: the posted card's own header line takes the outcome.
  const swapped = record.text.replace(/^(🔐 <b>(?:Allow|Approve)\?<\/b>|❓ <b>Question<\/b>)/, `${icon} <b>${word}</b>`);
  return swapped === record.text ? `${swapped}\n\n${icon} <b>${word}</b>${reason}` : `${swapped}${reason}`;
}

// ---------------------------------------------------------------------------------------------
// The step.

export interface EscalationDeps {
  bot: BotApi;
  telegram: AssistantTelegramConfig;
  provider: AnswerProvider;
  dir?: string;
  /** How long a session waits; a request older than this is not posted. */
  deadlineMs: number;
  /** Test seam: whether the process waiting for a row still runs. */
  isAlive?: (pid: number) => boolean;
  /** Test seam: the clock, in milliseconds. */
  now?: () => number;
  /** Test seam; production reads the rights file's version (null when it cannot be read). */
  rightsVersion?: () => number | null;
  /** The assistant was asked to stop. Checked between rows. */
  isStopped?: () => boolean;
  onEvent?: TelegramEventSink;
  /** The `approvalCard` switch (switches.ts): Approve / Reject / Ask, and what an edit changes. */
  approvalCard?: boolean;
  /** Whether the assistant answers `row` first, so its card waits (assistant-hold.ts). `deadlineMs`: how long its session waits. */
  heldForAssistant?: (row: AssistantRequest, deadlineMs: number, now: number) => boolean;
  /** Test seam: the home folder a card shows as `~`. */
  home?: string;
}

export interface EscalationReport {
  /** Request ids posted this call. */
  sent: string[];
  /** Request ids whose send failed and were recorded `undelivered`. */
  failed: string[];
  /** Request ids whose send failed transiently: still pending, tried again on a later call. */
  retrying: string[];
  /** Request ids past their deadline before the post (also after the model answered), recorded `dropped` without a post. */
  expired: string[];
  /** Rows that already had a post. */
  alreadyPosted: number;
}

function currentRightsVersion(dir: string | undefined): number | null {
  const loaded = loadRights(dir);
  return loaded.ok ? loaded.rightsVersion : null;
}

/** The reason a row of the assistant's own chat is posted with: relayed as it is, never sent to the provider. */
export const ASSISTANT_CHAT_REASON = "assistant-chat";

/** Time kept back from the model for the send itself, so a post still lands before the deadline. */
export const SEND_MARGIN_MS = 2_000;

/**
 * The provider's outcome, or a plain escalation when it cannot answer inside `budgetMs`. A floor-class or
 * rights-never row never asks the model, so with no time left it keeps its own reason, not `deadline-near`
 * (logic F-003).
 */
async function considerWithin(provider: AnswerProvider, row: AssistantRequest, budgetMs: number, dir: string | undefined): Promise<AnswerOutcome> {
  // No deadline: the provider's own timeout bounds the call, and a timer of Infinity would fire at once.
  if (budgetMs === Number.POSITIVE_INFINITY) {
    return await provider.consider(row).catch((): AnswerOutcome => ({ kind: "escalate", reason: "provider-error" }));
  }
  if (budgetMs <= 0) {
    let early: string | undefined;
    try {
      early = decidedBeforeModel(row, loadRights(dir));
    } catch {
      early = undefined;
    }
    return { kind: "escalate", reason: early ?? "deadline-near" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<AnswerOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "escalate", reason: "deadline-near" }), budgetMs);
  });
  try {
    // The provider's own call is not cancelled here; it ends at the provider's timeout. Its late result is ignored.
    return await Promise.race([provider.consider(row).catch((): AnswerOutcome => ({ kind: "escalate", reason: "provider-error" })), late]);
  } finally {
    clearTimeout(timer);
  }
}

function describeError(error: unknown): string {
  return isBotApiError(error) ? `${error.kind}${error.status === undefined ? "" : ` ${error.status}`}` : "error";
}

/** What the topic is told of a request whose card did not get there: where it waits, and nothing of what it asks. */
function undeliveredNote(request: AssistantRequest): string {
  const whose = isAssistantChatRequest(request) ? "of the assistant chat" : `in ${projectTitle(request)}`;
  return `A request ${whose} waits in Keryx Desktop. Its card could not be delivered here.`;
}

/** Post every pending row that has not been posted. Sequential, oldest first; never throws for one row. */
export async function escalatePending(deps: EscalationDeps): Promise<EscalationReport> {
  const report: EscalationReport = { sent: [], failed: [], expired: [], retrying: [], alreadyPosted: 0 };
  const now = deps.now ?? Date.now;
  const rightsVersion = deps.rightsVersion ?? (() => currentRightsVersion(deps.dir));
  const event = deps.onEvent ?? (() => undefined);
  const home = deps.approvalCard === true ? (deps.home ?? homedir()) : undefined;
  /** A journal that cannot be written is reported, never allowed to stop the loop. */
  const journal = (id: string, write: () => unknown): void => {
    try {
      write();
    } catch {
      event("journal-failed", id);
    }
  };

  /** `row` was closed `undelivered` by this call, so this runs once for it, also over a restart. */
  const tellUndelivered = (row: AssistantRequest): void => queueRequestNote(row, undeliveredNote(row), deps, now());

  for (const row of listPending(deps.dir)) {
    if (deps.isStopped?.() === true) break;
    if (readEscalation(row.id, deps.dir) !== undefined) {
      report.alreadyPosted += 1;
      continue;
    }

    if (isOrphaned(row, deps.isAlive ?? processIsAlive)) {
      if (dropOrphaned(row, deps.dir)) report.expired.push(row.id);
      continue;
    }

    const base: DecisionBase = { request: row, ruleMatched: null, rightsVersion: rightsVersion(), model: null };
    // The deadline the row's session waits with (stamped when it asked), never longer than the one config.json
    // holds now: a raise between the ask and this post must not outlast the session (review r2 F-020).
    const deadlineMs = rowDeadlineMs(row, deps.deadlineMs);
    const endsAt = Date.parse(row.raisedAt) + deadlineMs;
    /** A deadline that passed before the post closes the row `dropped` (see the header for the status choice). */
    const expire = (note: string): void => {
      clearSendRetry(row.id, deps.dir);
      const closed = resolveRequest(row.id, { status: "dropped", reason: "deadline-passed-before-send" }, deps.dir);
      if (closed.ok) {
        journal(row.id, () => journalDropped({ ...base, note }, deps.dir));
        report.expired.push(row.id);
      }
    };
    if (endsAt <= now()) {
      expire("deadline passed before the request was posted");
      continue;
    }
    // Not posted as a card and not closed: the session's own card in Keryx Desktop answers it.
    if (waitsInDesktop(row)) {
      await tellCredentialQuestionWaits(row, deps);
      continue;
    }

    // A post that failed transiently waits for its next try, and keeps the suggestion it was made with.
    const retry = readSendRetry(row.id, deps.dir);
    if (retry === undefined && deps.heldForAssistant?.(row, deadlineMs, now()) === true) continue;
    if (retry !== undefined && retry.nextAt > now()) {
      report.retrying.push(row.id);
      continue;
    }

    // The model gets only the time the session still waits, less the send margin. A row of the assistant's
    // own chat is relayed without the provider: no model call, no suggestion (R22).
    const outcome: AnswerOutcome =
      retry !== undefined
        ? { kind: "escalate", reason: retry.reason, ...(retry.model === null ? {} : { model: retry.model }), ...(retry.suggestion === undefined ? {} : { suggestion: retry.suggestion }) }
        : isAssistantChatRequest(row)
          ? { kind: "escalate", reason: ASSISTANT_CHAT_REASON }
          : await considerWithin(deps.provider, row, endsAt - now() - SEND_MARGIN_MS, deps.dir);
    if (deps.isStopped?.() === true) break;
    // The session may have settled the request elsewhere while the model was thinking.
    const status = requestStatus(row.id, deps.dir);
    if (!status.ok || status.status !== "pending") continue;
    if (endsAt <= now()) {
      expire("deadline passed while the suggestion was prepared; not posted");
      continue;
    }

    // An `answer` outcome (A2) is not acted on here: this phase only ever suggests.
    const reason = outcome.kind === "escalate" ? outcome.reason : "suggest-only";
    const suggestion = outcome.kind === "escalate" ? outcome.suggestion : undefined;
    const model = outcome.kind === "escalate" ? (outcome.model ?? null) : null;
    const rendered = renderEscalation(row, { reason, ...(suggestion === undefined ? {} : { suggestion }), ...(home === undefined ? {} : { approvalCard: { home } }) });
    const headline = headlineOf(row, home);
    const words = home === undefined || isAskRow(row) ? {} : { words: "approve" as const };

    let sent: { messageId: number; threadId: number };
    try {
      sent = await sendToAssistantTopic(
        { bot: deps.bot, ...(deps.dir === undefined ? {} : { dir: deps.dir }), telegram: deps.telegram },
        { text: rendered.text, parseMode: "HTML", inlineKeyboard: [...rendered.inlineKeyboard, ...hubTopicRow(deps.dir, isAssistantChatRequest(row) ? undefined : row.sessionId)] },
      );
    } catch (error) {
      event("send-failed", `${row.id}: ${describeError(error)}`);
      // A refusal is final; a network, server or rate-limit failure is tried again, up to the cap.
      const attempts = (retry?.attempts ?? 0) + 1;
      const firstFailedAt = retry?.firstFailedAt ?? now();
      const transient = !(isBotApiError(error) && error.kind === "rejected");
      if (transient && attempts < MAX_SEND_ATTEMPTS && now() - firstFailedAt < SEND_RETRY_WINDOW_MS) {
        try {
          writeSendRetry(
            row.id,
            { attempts, firstFailedAt, nextAt: sendRetryAt(error, attempts, now()), reason, model, ...(suggestion === undefined ? {} : { suggestion: { verdict: suggestion.verdict, reason: suggestion.reason } }) },
            deps.dir,
          );
          report.retrying.push(row.id);
          continue;
        } catch {
          // Without a kept count the cap could not hold: the row is handed back now.
          event("record-failed", row.id);
        }
      }
      clearSendRetry(row.id, deps.dir);
      const closed = resolveRequest(row.id, { status: "undelivered", reason: `send-failed: ${describeError(error)}` }, deps.dir);
      if (closed.ok) {
        journal(row.id, () => journalUndelivered({ ...base, ruleMatched: reason, model, note: `send failed (${describeError(error)}${attempts > 1 ? `, after ${attempts} attempts` : ""})` }, deps.dir));
        report.failed.push(row.id);
        tellUndelivered(row);
      }
      continue;
    }
    clearSendRetry(row.id, deps.dir);

    try {
      writeEscalation(
        {
          requestId: row.id,
          chatId: deps.telegram.chatId,
          threadId: sent.threadId,
          messageId: sent.messageId,
          sentAt: new Date(now()).toISOString(),
          text: rendered.text,
          headline,
          ...words,
          digest: requestDigest(row),
          reason,
          model,
          rightsVersion: base.rightsVersion,
          ...(suggestion === undefined ? {} : { suggestion: { verdict: suggestion.verdict, reason: suggestion.reason } }),
          verbs: rendered.verbs,
          ...(rendered.options.length > 0 ? { options: rendered.options } : {}),
          ...(Number.isSafeInteger(deadlineMs) && deadlineMs > 0 ? { deadlineMs } : {}),
        },
        deps.dir,
      );
    } catch {
      // The buttons exist but nothing could be tied to them: take them away and hand the request back.
      event("record-failed", row.id);
      const closed = resolveRequest(row.id, { status: "undelivered", reason: "escalation-record-failed" }, deps.dir);
      if (closed.ok) {
        journal(row.id, () => journalUndelivered({ ...base, ruleMatched: reason, model, note: "the escalation record could not be written" }, deps.dir));
        report.failed.push(row.id);
        tellUndelivered(row);
      } else {
        // Somebody else closed the row first (the session settled it, or a press landed): theirs stands.
        event("record-failed-already-closed", `${row.id}: ${closed.reason}`);
      }
      await editCardMessages(deps.bot, { chatId: deps.telegram.chatId, messageId: sent.messageId }, {
        text: finalText({ text: rendered.text, headline }, "Closed", "this request could not be recorded; answer it where the session asks"),
        parseMode: "HTML",
      }).catch(() => undefined);
      continue;
    }

    journal(row.id, () => journalEscalation({ ...base, ruleMatched: reason, model }, deps.dir));
    report.sent.push(row.id);

    // The session may have settled the request while the message was on its way (dropped by it, or answered in
    // Keryx Desktop or the assistant chat): this message is closed here. A row closed after this check is the sweep's,
    // which the caller tells about every id posted (`CallbackHandler.watch`).
    const after = requestStatus(row.id, deps.dir);
    const posted = readEscalation(row.id, deps.dir);
    if (posted !== undefined && after.ok && after.status !== "pending" && (after.status === "dropped" || closedElsewhere(after.status, after.resolution?.reason))) {
      const closure = sessionClosure(after.status, after.resolution);
      try {
        await editCardMessages(deps.bot, posted, { text: finalText(posted, closure.label, closure.closing), parseMode: "HTML" });
        writeEscalation({ ...posted, closedAt: new Date(now()).toISOString(), closeOutcome: "edited" }, deps.dir);
      } catch {
        event("edit-failed", row.id);
      }
    }
  }
  return report;
}
