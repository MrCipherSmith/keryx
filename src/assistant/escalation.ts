// Posting an escalation to the operator's Telegram topic (flow 540, task T7, AC8, R13, R14).
//
// For every pending broker row that has not been posted yet, this step asks the AnswerProvider for its
// suggestion and sends ONE message into the machine's assistant topic:
//
//   1 the request in one line
//   2 project and session
//   3 why the operator is being asked
//   4 the suggested answer, with its reason
//   then three buttons: Allow, Deny, Other.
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
// A send that fails records the row `undelivered` and drops it from the assistant's hands: the session
// is told at once, falls back to its own human legs, and no allow and no deny exists for the request.
// A request already past its deadline is not posted at all (its session stopped waiting): it is
// recorded `dropped`.
//
// Everything shown to the operator is redacted with `redactSensitiveText` and then escaped for
// Telegram HTML; the request text is data and never markup.

import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { escapeHtml } from "../remote/format-html";
import { isBotApiError, type BotApi, type InlineKeyboard } from "../remote/types";
import { redactSensitiveText } from "../security/service";
import type { AnswerOutcome, AnswerProvider } from "./answer-provider";
import { listPending, requestStatus, resolveRequest } from "./broker";
import { journalDropped, journalEscalation, type DecisionBase } from "./journal";
import { assistantInboxDir, ensureAssistantDir, INBOX_DIRNAME } from "./paths";
import { loadRights } from "./rights";
import type { AssistantTelegramConfig } from "./telegram-config";
import { sendToAssistantTopic } from "./telegram-topic";
import type { AssistantRequest } from "./types";

/** `(kind, detail)`: a short fact the process may log. Never carries a token or a request body. */
export type TelegramEventSink = (kind: string, detail: string) => void;

export type CallbackVerb = "allow" | "deny" | "other";
export const CALLBACK_PREFIX = "ast";
/** Telegram's limit for `callback_data`. */
export const CALLBACK_DATA_MAX_BYTES = 64;

export function callbackData(verb: CallbackVerb, requestId: string): string {
  const data = `${CALLBACK_PREFIX}:${verb}:${requestId}`;
  if (Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) throw new Error("callback data is longer than 64 bytes");
  return data;
}

const CALLBACK_PATTERN = /^ast:(allow|deny|other):([A-Za-z0-9_-]{1,40})$/;

export function parseCallbackData(data: string | undefined): { verb: CallbackVerb; requestId: string } | undefined {
  if (data === undefined || Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) return undefined;
  const match = CALLBACK_PATTERN.exec(data);
  return match === null ? undefined : { verb: match[1] as CallbackVerb, requestId: match[2] as string };
}

// ---------------------------------------------------------------------------------------------
// The record kept beside the row.

export interface EscalationRecord {
  requestId: string;
  chatId: number;
  threadId: number;
  messageId: number;
  sentAt: string;
  /** The Telegram HTML as sent, so the final state can be the same text plus one line. */
  text: string;
  /** Why the request came to the operator (the provider's reason). */
  reason: string;
  model: string | null;
  rightsVersion: number | null;
  suggestion?: { verdict: string; reason: string };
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
    return value as unknown as EscalationRecord;
  } catch {
    return undefined;
  }
}

export function writeEscalation(record: EscalationRecord, dir?: string): void {
  ensureAssistantDir(dir, INBOX_DIRNAME);
  writeOwnerOnlyFileAtomic(escalationFile(record.requestId, dir), `${JSON.stringify(record, null, 2)}\n`);
}

// ---------------------------------------------------------------------------------------------
// The message.

const REQUEST_LINE_MAX = 300;
const FIELD_MAX = 150;
const REASON_MAX = 300;

function oneLine(text: string, max: number): string {
  const flat = redactSensitiveText(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function argsSummary(args: unknown): string {
  if (typeof args === "string") return args;
  if (isRecord(args)) {
    for (const key of ["command", "question", "path", "file_path", "url"]) {
      const value = args[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    try {
      return JSON.stringify(args);
    } catch {
      return "";
    }
  }
  return args === undefined || args === null ? "" : String(args);
}

/** The request in one line: the tool and the part of its arguments an operator reads. */
export function requestLine(request: AssistantRequest): string {
  const summary = argsSummary(request.args);
  return oneLine(summary.length === 0 ? request.tool : `${request.tool}: ${summary}`, REQUEST_LINE_MAX);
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
    default:
      return `The assistant could not suggest an answer (${oneLine(reason, REASON_MAX)}).`;
  }
}

export interface EscalationView {
  reason: string;
  suggestion?: { verdict: string; reason: string };
}

/** The message text (Telegram HTML) and the buttons. Pure. */
export function renderEscalation(request: AssistantRequest, view: EscalationView): { text: string; inlineKeyboard: InlineKeyboard } {
  const session = request.sessionName !== undefined && request.sessionName.trim().length > 0 ? request.sessionName : request.sessionId;
  const suggested =
    view.suggestion === undefined
      ? "none."
      : `${oneLine(view.suggestion.verdict, 20)}. ${oneLine(view.suggestion.reason, REASON_MAX)}`;
  const lines = [
    `<b>Request</b>: ${escapeHtml(requestLine(request))}`,
    `<b>Project</b>: ${escapeHtml(oneLine(request.project, FIELD_MAX))} | <b>Session</b>: ${escapeHtml(oneLine(session, FIELD_MAX))}`,
    `<b>Why you are asked</b>: ${escapeHtml(escalationReasonText(view.reason))}`,
    `<b>Suggested answer</b>: ${escapeHtml(suggested)}`,
  ];
  return {
    text: lines.join("\n"),
    inlineKeyboard: [
      [
        { text: "Allow", callback_data: callbackData("allow", request.id) },
        { text: "Deny", callback_data: callbackData("deny", request.id) },
      ],
      [{ text: "Other answer", callback_data: callbackData("other", request.id) }],
    ],
  };
}

/** The posted text with one closing line and no buttons. `closing` is plain text; it is escaped here. */
export function finalText(record: Pick<EscalationRecord, "text">, label: string, closing: string): string {
  return `${record.text}\n\n<b>${escapeHtml(label)}</b>: ${escapeHtml(oneLine(closing, REASON_MAX))}`;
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
  /** Test seam: the clock, in milliseconds. */
  now?: () => number;
  /** Test seam; production reads the rights file's version (null when it cannot be read). */
  rightsVersion?: () => number | null;
  /** The assistant was asked to stop. Checked between rows. */
  isStopped?: () => boolean;
  onEvent?: TelegramEventSink;
}

export interface EscalationReport {
  /** Request ids posted this call. */
  sent: string[];
  /** Request ids whose send failed and were recorded `undelivered`. */
  failed: string[];
  /** Request ids already past their deadline, recorded `dropped` without a post. */
  expired: string[];
  /** Rows that already had a post. */
  alreadyPosted: number;
}

function currentRightsVersion(dir: string | undefined): number | null {
  const loaded = loadRights(dir);
  return loaded.ok ? loaded.rightsVersion : null;
}

function describeError(error: unknown): string {
  return isBotApiError(error) ? `${error.kind}${error.status === undefined ? "" : ` ${error.status}`}` : "error";
}

/** Post every pending row that has not been posted. Sequential, oldest first; never throws for one row. */
export async function escalatePending(deps: EscalationDeps): Promise<EscalationReport> {
  const report: EscalationReport = { sent: [], failed: [], expired: [], alreadyPosted: 0 };
  const now = deps.now ?? Date.now;
  const rightsVersion = deps.rightsVersion ?? (() => currentRightsVersion(deps.dir));
  const event = deps.onEvent ?? (() => undefined);
  /** A journal that cannot be written is reported, never allowed to stop the loop. */
  const journal = (id: string, write: () => unknown): void => {
    try {
      write();
    } catch {
      event("journal-failed", id);
    }
  };

  for (const row of listPending(deps.dir)) {
    if (deps.isStopped?.() === true) break;
    if (readEscalation(row.id, deps.dir) !== undefined) {
      report.alreadyPosted += 1;
      continue;
    }

    const base: DecisionBase = { request: row, ruleMatched: null, rightsVersion: rightsVersion(), model: null };
    if (Date.parse(row.raisedAt) + deps.deadlineMs <= now()) {
      const closed = resolveRequest(row.id, { status: "dropped", reason: "deadline-passed-before-send" }, deps.dir);
      if (closed.ok) {
        journal(row.id, () => journalDropped({ ...base, note: "deadline passed before the request was posted" }, deps.dir));
        report.expired.push(row.id);
      }
      continue;
    }

    const outcome: AnswerOutcome = await deps.provider.consider(row).catch((): AnswerOutcome => ({ kind: "escalate", reason: "provider-error" }));
    if (deps.isStopped?.() === true) break;
    // The session may have settled the request elsewhere while the model was thinking.
    const status = requestStatus(row.id, deps.dir);
    if (!status.ok || status.status !== "pending") continue;

    // An `answer` outcome (A2) is not acted on here: this phase only ever suggests.
    const reason = outcome.kind === "escalate" ? outcome.reason : "suggest-only";
    const suggestion = outcome.kind === "escalate" ? outcome.suggestion : undefined;
    const model = outcome.kind === "escalate" ? (outcome.model ?? null) : null;
    const rendered = renderEscalation(row, { reason, ...(suggestion === undefined ? {} : { suggestion }) });

    let sent: { messageId: number; threadId: number };
    try {
      sent = await sendToAssistantTopic(
        { bot: deps.bot, ...(deps.dir === undefined ? {} : { dir: deps.dir }), telegram: deps.telegram },
        { text: rendered.text, parseMode: "HTML", inlineKeyboard: rendered.inlineKeyboard },
      );
    } catch (error) {
      const closed = resolveRequest(row.id, { status: "undelivered", reason: `send-failed: ${describeError(error)}` }, deps.dir);
      if (closed.ok) {
        journal(row.id, () => journalDropped({ ...base, ruleMatched: reason, model, note: `undelivered: send failed (${describeError(error)})` }, deps.dir));
        report.failed.push(row.id);
      }
      event("send-failed", `${row.id}: ${describeError(error)}`);
      continue;
    }

    try {
      writeEscalation(
        {
          requestId: row.id,
          chatId: deps.telegram.chatId,
          threadId: sent.threadId,
          messageId: sent.messageId,
          sentAt: new Date(now()).toISOString(),
          text: rendered.text,
          reason,
          model,
          rightsVersion: base.rightsVersion,
          ...(suggestion === undefined ? {} : { suggestion: { verdict: suggestion.verdict, reason: suggestion.reason } }),
        },
        deps.dir,
      );
    } catch {
      // The buttons exist but nothing could be tied to them: take them away and hand the request back.
      event("record-failed", row.id);
      resolveRequest(row.id, { status: "undelivered", reason: "escalation-record-failed" }, deps.dir);
      await deps.bot
        .editMessageText({ chatId: deps.telegram.chatId, messageId: sent.messageId, text: finalText({ text: rendered.text }, "Closed", "this request could not be recorded; answer it where the session asks"), parseMode: "HTML" })
        .catch(() => undefined);
      report.failed.push(row.id);
      continue;
    }

    journal(row.id, () => journalEscalation({ ...base, ruleMatched: reason, model }, deps.dir));
    report.sent.push(row.id);
  }
  return report;
}
