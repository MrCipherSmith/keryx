// Button presses and replies from the operator's Telegram topic (flow 540, task T7, AC9, R14).
//
// This is the ONLY place that turns Telegram input into an answer for a session, and the only place
// that writes `decidedBy: "operator"`. A press or a reply is acted on when ALL of these hold:
//
//   1 the callback data is one of the assistant's (`ast:<allow|deny|other>:<requestId>`, or `ast:opt:<index>:<requestId>`
//     for one option of a question, which answers that option only while the row's option at that index still has the
//     id the posted button offered). `ast:<continue|dismiss>:<cardId>` belongs to a done card: after check 2 it goes to
//     done-card.ts, which settles the card's registry request, and none of the row rules below apply;
//   2 `isAllowedPress` passes: the sender is on the allowlist AND the chat is the configured one. The
//     allowlist and the chat are read from config.json on EVERY press and reply (`readLiveTelegram`),
//     so `keryx assistant telegram set-chat` takes effect at once in a running assistant; a config that
//     cannot be read allows nobody (fail closed);
//   3 the row is `pending`, and an escalation was posted for it;
//   4 the row is not past its deadline (a session that stopped waiting is not answered late);
//   5 the verb is one the posted message offered and the request kind can use (`offeredVerbs`): no
//     Other on a permission, no Allow on a question without a single shown recommended option, and no
//     Allow on a request that was not shown in full. A question's Other text must name an option or be
//     an own answer the question accepts; anything else is refused before an answer is written.
//
// Otherwise the press gets a short notice and NOTHING changes: no resolution, no journal line. That
// makes every press idempotent. Telegram delivers a callback at least once, so a duplicate finds the
// row `answered` and is a no-op, and the exactly-once resolution file (broker.ts) is the backstop if
// two presses ever raced.
//
// `allow` and `deny` resolve the row with the operator's answer, journal it, edit the posted message
// into its final state without buttons, and answer the callback. `other` asks for a reply in the topic
// (a force-reply prompt); the next text the same allowed user writes in that topic becomes the answer
// text (a forwarded message does not: it goes to the chat, and the prompt keeps waiting). That wait lives
// in memory only: a restart forgets it, the row stays `pending`, and the operator presses `other` again.
//
// A row the asking session closed itself (answered on its desktop or chat card, or cancelled) is not waited
// on for a press: `sweep` edits its message into the final state on the next poll, so the buttons go away,
// and marks the record `closedAt` so a restart does not edit it again. A later press finds the row closed,
// is told so, and changes nothing. That closing edit is settled once (review r1 F-001, F-002): Telegram's
// "message is not modified" means it already reads so; any other 4xx means it never will (message, topic or
// access gone); a transient failure is retried with a doubling backoff, at most `MAX_CLOSE_ATTEMPTS` times in
// all, the count kept on the record so a restart does not reset it. A press that closes such a message marks
// it too.
//
// The deadline is read live (review r1 F-015): `deadlineMs` may be a reader, called on every press and sweep,
// and a posted row is never judged by a longer deadline than the one recorded when it was posted.
//
// Nothing here throws for one bad update: a throw would make the poller serve the same update again
// forever. Failures are reported through `onEvent` and the update is dropped.
//
// Limit, stated honestly: a press is verified by sender id and chat id, which is what Telegram's own
// delivery gives us. It is not a cryptographic proof that a person pressed it.

import path from "node:path";
import { escapeHtml, isNotModified } from "../remote/format-html";
import { isBotApiError, TELEGRAM_MAX_DOWNLOAD_BYTES, type BotApi, type BotCallbackQuery, type BotMessage, type BotUpdate } from "../remote/types";
import { UpdatePoller, type PollerStatus } from "../remote/poller";
import { listPending, requestStatus, resolveRequest } from "./broker";
import { dropOrphaned, isOrphaned } from "./stale";
import { processIsAlive } from "./telegram-runtime";
import { loadAssistantConfig } from "./config";
import {
  askAllowTarget,
  closedElsewhere,
  editCardMessages,
  finalText,
  isAskRow,
  listEscalatedIds,
  matchAskText,
  telegramAskArgsOf,
  offeredVerbs,
  parseCallbackData,
  pressedOption,
  readEscalation,
  requestDigest,
  requestSummary,
  sessionClosure,
  writeEscalation,
  type CloseOutcome,
  type CopyEdit,
  type EscalationCopy,
  type EscalationRecord,
  type TelegramEventSink,
} from "./escalation";
import { answerDoneCard } from "./done-card";
import { answerErrandCard } from "./errand-publisher";
import { errandsEnabled } from "./errands";
import { type ErrandDeps, errandOfCard } from "./errands";
import { answerLimitCard, isLimitChoice } from "./limit-card";
import { projectName } from "./naming";
import { journalDropped, journalOperatorAnswer, type DecisionBase } from "./journal";
import { acquireTelegramLock } from "./telegram-lock";
import { openHandledUpdates } from "./handled-updates";
import { isAllowedPress, telegramFromConfig, type AssistantTelegramConfig } from "./telegram-config";
import { chatListening, type IncomingMeta, queueIncoming } from "./chat-mailbox";
import { FORWARDED_TAG, isForwarded } from "./forwarded-message";
import { projectOfThread } from "./project-topics";
import { sessionOfThread } from "./session-topics";
import { hubOwnsTopic } from "../remote/hub-topics";
import { attachmentTag, type TaggedAttachment } from "./attachment-tag";
import { AttachmentError, attachmentOf, saveAttachment } from "./attachments";
import { assistantWorkspaceDir } from "../lib/keryx-home";
import { transcribeAudio, type VoiceDeps, VoiceError } from "./voice";
import { readAssistantTopicId, sendToAssistantTopic } from "./telegram-topic";
import { readRequest } from "./store";
import { lateAnswerNotice, linkedClosure, linkedRecord, REGISTRY_SETTLE_GRACE_MS, registryClosure } from "./registry-closure";
import { fileRequestStore, type RequestRecord, RequestRegistry } from "./request-registry";
import { rowDeadlineMs, type AssistantAnswer, type AssistantRequest } from "./types";

export const DEFAULT_OTHER_WAIT_MS = 10 * 60_000;
const ANSWER_TEXT_MAX = 2_000;
/** Transient failures of the edit that closes a settled chat row, in all and across restarts, before it is given up. */
export const MAX_CLOSE_ATTEMPTS = 5;
/** Wait after the first transient failure of that edit; it doubles with each further failure. */
export const CLOSE_RETRY_BASE_MS = 5_000;

/** A copy edit worth trying again: a network, server or rate-limit failure. "Not modified" and other refusals are final. */
function copyEditRetryable(error: unknown): boolean {
  return !isNotModified(error) && !(isBotApiError(error) && error.kind === "rejected");
}

/**
 * The Telegram settings as config.json holds them NOW, or undefined when they are missing or the file
 * cannot be read. Read on every press, so a user removed from the allowlist is refused at once.
 */
export function readLiveTelegram(dir?: string, hostname?: () => string): AssistantTelegramConfig | undefined {
  try {
    const config = loadAssistantConfig(dir);
    if (!config.ok) return undefined;
    return hostname === undefined ? telegramFromConfig(config.config) : telegramFromConfig(config.config, hostname());
  } catch {
    return undefined;
  }
}

/** A fixed config, or a reader called on every press (production: `readLiveTelegram`). A reader that throws allows nobody. */
export type TelegramConfigSource = AssistantTelegramConfig | (() => AssistantTelegramConfig | undefined);

export interface CallbackDeps {
  bot: BotApi;
  telegram: TelegramConfigSource;
  dir?: string;
  /**
   * How long a session waits for the assistant; a press after `raisedAt + deadlineMs` is not an answer. A reader is
   * called on every press and sweep (production: config.json read live, as the sessions read it).
   */
  deadlineMs: number | (() => number);
  /** Test seam: whether the process waiting for a row still runs. */
  isAlive?: (pid: number) => boolean;
  /** Test seam: the clock, in milliseconds. */
  now?: () => number;
  /** How long an `other` prompt waits for the operator's text. */
  otherWaitMs?: number;
  onEvent?: TelegramEventSink;
  /** Test seam: the process that turns a voice note into text (`kesha`). */
  voice?: VoiceDeps;
  /** Test seam: the chat's workspace, where files sent in Telegram are kept. Default: `assistantWorkspaceDir()`. */
  workspace?: string;
  /** Test seam: how long the files of one album are waited for after the last one came. */
  albumWaitMs?: number;
  /**
   * The assistant service owns the chat (ADR-0002): a message is queued for it even while its chat process restarts,
   * instead of being refused as "not open in Keryx Desktop". Absent: only an open app chat takes messages.
   */
  chatService?: boolean;
  /**
   * The request registry, following the shared journal (src/assistant/request-registry.ts `follow`): a row's linked
   * record is read from it, refreshed from the journal first, on each press and each closing pass. Absent: the journal
   * is loaded whole for each read, as before.
   */
  requests?: RequestRegistry;
  /** Seams of the errands an idle card's press ends (errands.ts): the clock, the ledger's folder, the environment. */
  errands?: ErrandDeps;
}

export interface SweepReport {
  /** Request ids dropped because their deadline passed with no press. */
  expired: string[];
  /** Rows their session closed (chat or desktop card, cancel), whose message was edited into its final state now. */
  settledInChat: string[];
}

export interface CallbackHandler {
  /** Handle one batch of updates. Never throws. */
  handle(updates: BotUpdate[]): Promise<void>;
  /** Close the rows whose deadline passed with no answer, or whose session is gone. Never throws. */
  sweep(): Promise<SweepReport>;
  /**
   * Rows just posted (`EscalationReport.sent`): the sweep watches them from now on, so a row closed elsewhere before
   * the sweep ever saw it pending still has its buttons taken away.
   */
  watch(requestIds: readonly string[]): void;
}

const OTHER_PROMPT = "Reply here with your answer to:";
/** What an allowed user writing where the assistant does not read is told; the machine topic's name follows. */
export const WRONG_PLACE_HINT = "The assistant does not read this topic. Write to it in";
/** The hint is given at most once per thread in this time. */
const HINT_EVERY_MS = 10 * 60_000;
const COMMANDS_REFUSED = "Commands are not run from Telegram. Write the request in words.";
/** What Ask puts into the assistant chat. A name that is not a plain one-line name is left out. */
function askMessage(request: AssistantRequest): string {
  const plain = (name: string, allowed: RegExp): string => (allowed.test(name) ? name : "(name not shown)");
  return [
    `[Telegram, Ask button on an approval card: request ${request.id}, tool ${plain(request.tool, /^[\w.:-]{1,80}$/)}, project ${plain(request.project, /^[\p{L}\p{N} ._~@+()/\\:-]{1,300}$/u)}, session ${plain(request.sessionId, /^[\w.:-]{1,200}$/)}]`,
    "What does this request do, and why does the session need it? Ask that session with project_session_ask (project_requests_list also shows the request when you sent that session work) and tell me in a few sentences; say so if another session answered. Do not answer the request: I decide on the card.",
  ].join(" ");
}

const NOT_OPEN = "The assistant chat is not open in Keryx Desktop. Open Assistant there and send this again. Nothing was queued.";
/** The echoed transcript has to fit a message with its icon. */
const TRANSCRIPT_SHOWN_MAX = 3_500;
const VOICE_UNSUPPORTED = "Voice notes are not supported by this bot connection. Send it as text.";
/** Put before a transcribed voice task: the reply's spoken recap is sent by the chat bridge, not by the model. */
export const VOICE_TASK_TAG =
  "[Voice note from Telegram, transcribed. A short spoken recap of your reply is sent back as a voice note automatically: answer in text as usual and do not say you cannot reply by voice.]";
/** Voice notes transcribed at the same time; more wait in line. */
const MAX_TRANSCRIPTIONS = 2;
/** Messages with files downloaded at the same time; each file is held in memory while it is. */
const MAX_DOWNLOADS = 2;
/** Telegram sends an album as separate messages, usually in one batch: this long after the last one it is complete. */
const ALBUM_WAIT_MS = 1_500;
const ANSWER_IS_TEXT = "An answer to a question has to be text, without a file. Nothing was passed on.";
const KIND_UNSUPPORTED = "The assistant does not take this kind of message (a contact, a location, a poll or a story). Send it as text or as a file.";

interface AwaitingOther {
  requestId: string;
  expiresAt: number;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function createCallbackHandler(deps: CallbackDeps): CallbackHandler {
  const now = deps.now ?? Date.now;
  const isAlive = deps.isAlive ?? processIsAlive;
  const otherWaitMs = deps.otherWaitMs ?? DEFAULT_OTHER_WAIT_MS;
  const event: TelegramEventSink = deps.onEvent ?? (() => undefined);
  const dirOption = deps.dir === undefined ? {} : { dir: deps.dir };
  const requestsOption = deps.requests === undefined ? {} : { registry: deps.requests };
  /** One outstanding `other` prompt per allowed user and topic, so a prompt in one project leaves another's waiting. */
  const awaiting = new Map<string, AwaitingOther>();
  const awaitingKey = (userId: number, threadId: number | undefined): string => `${userId}:${threadId ?? ""}`;
  /** The allowlist and chat as they are now. Undefined (nobody allowed) when they cannot be read. */
  const currentTelegram = (): AssistantTelegramConfig | undefined => {
    if (typeof deps.telegram !== "function") return deps.telegram;
    try {
      return deps.telegram();
    } catch {
      event("config-unreadable", "");
      return undefined;
    }
  };

  const notice = async (callbackQueryId: string, text: string): Promise<void> => {
    try {
      await deps.bot.answerCallbackQuery({ callbackQueryId, text: clip(text, 190) });
    } catch {
      event("answer-callback-failed", callbackQueryId);
    }
  };

  /** The deadline config.json holds now (or the fixed one a test passes). */
  const liveDeadlineMs = (): number => (typeof deps.deadlineMs === "function" ? deps.deadlineMs() : deps.deadlineMs);

  /**
   * Past its deadline: the shortest of the deadline now, the one recorded when the row was posted and the one its
   * session stamped when it asked (review r2 F-020). Lowered, the new value holds at once; raised, a row whose
   * session asked under the old value is not answered after that session stopped waiting.
   */
  const isExpired = (request: AssistantRequest, record: Pick<EscalationRecord, "deadlineMs">, deadlineNow: number = liveDeadlineMs()): boolean => {
    const posted = record.deadlineMs === undefined ? deadlineNow : Math.min(record.deadlineMs, deadlineNow);
    return Date.parse(request.raisedAt) + rowDeadlineMs(request, posted) <= now();
  };

  /**
   * Edit the posted message into its final state. `unchanged`: Telegram said it already reads so ("message is not
   * modified", the case src/remote handles the same way); `refused`: any other 4xx, which no retry fixes;
   * `failed`: network, server or rate limit, which a later attempt may get through. The resolution is what matters.
   */
  const editClosed = async (record: EscalationRecord, label: string, closing: string): Promise<"edited" | "unchanged" | "refused" | "failed"> => {
    const edit = { text: finalText(record, label, closing), parseMode: "HTML" as const };
    const owed: EscalationCopy[] = [];
    try {
      // The card in the machine topic and its copy in the session's topic end the same way.
      await editCardMessages(deps.bot, record, edit, (error, copy) => {
        event("copy-edit-failed", record.requestId);
        if (copyEditRetryable(error)) owed.push(copy);
      });
      return "edited";
    } catch (error) {
      if (isNotModified(error)) return "unchanged";
      event("edit-failed", record.requestId);
      return isBotApiError(error) && error.kind === "rejected" ? "refused" : "failed";
    } finally {
      // A copy whose edit failed transiently keeps its buttons: the sweep edits it again.
      if (owed.length > 0) owesCopyEdit(record.requestId, { ...edit, copies: owed, attempts: 0 });
    }
  };

  /**
   * Copies of closed cards whose closing edit failed transiently, by request id: the sweep retries them. Persisted on
   * the record (`copyEdit`) too, so a restart picks them up; this map is what this process goes by.
   */
  const copyEdits = new Map<string, CopyEdit>();
  /** When a copy edit that failed again may be tried next. In memory: a restart retries at once. */
  const copyRetryAt = new Map<string, number>();

  /** Write `record` with the copy edit it owes now (this process's view), never a stale one it was read with. */
  const writeWithCopyEdit = (record: EscalationRecord): void => {
    const owed = copyEdits.get(record.requestId);
    const { copyEdit: _stale, ...rest } = record;
    writeEscalation(owed === undefined ? rest : { ...rest, copyEdit: owed }, deps.dir);
  };

  /** Remember (and persist) the copies `requestId`'s card still owes its closing edit. Empty: forget it. */
  const owesCopyEdit = (requestId: string, owed: CopyEdit | undefined): void => {
    if (owed === undefined || owed.copies.length === 0) copyEdits.delete(requestId);
    else copyEdits.set(requestId, owed);
    const current = readEscalation(requestId, deps.dir);
    if (current === undefined) return;
    try {
      writeWithCopyEdit(current);
    } catch {
      // The map still holds it for this process; a restart may not retry it.
      event("record-failed", requestId);
    }
  };

  /** A record read from disk may carry a copy edit an earlier process left owed: this process takes it over. */
  const adoptCopyEdit = (record: EscalationRecord | undefined): void => {
    if (record?.copyEdit !== undefined && !copyEdits.has(record.requestId)) copyEdits.set(record.requestId, record.copyEdit);
  };

  /** Try once more every copy edit that is due; give up on a copy after `MAX_CLOSE_ATTEMPTS` failed retries. */
  const retryCopyEdits = async (): Promise<void> => {
    for (const [id, owed] of [...copyEdits]) {
      if ((copyRetryAt.get(id) ?? 0) > now()) continue;
      const still: EscalationCopy[] = [];
      for (const copy of owed.copies) {
        try {
          await deps.bot.editMessageText({ chatId: copy.chatId, messageId: copy.messageId, text: owed.text, ...(owed.parseMode === undefined ? {} : { parseMode: owed.parseMode }) });
        } catch (error) {
          if (copyEditRetryable(error)) still.push(copy);
        }
      }
      const attempts = owed.attempts + 1;
      if (still.length > 0 && attempts >= MAX_CLOSE_ATTEMPTS) event("copy-edit-gave-up", id);
      if (still.length === 0 || attempts >= MAX_CLOSE_ATTEMPTS) {
        copyRetryAt.delete(id);
        owesCopyEdit(id, undefined);
        continue;
      }
      copyRetryAt.set(id, now() + CLOSE_RETRY_BASE_MS * 2 ** (attempts - 1));
      owesCopyEdit(id, { ...owed, copies: still, attempts });
    }
  };

  /** Mark the closing edit of `record` settled, so neither this process nor a restarted one edits it again. */
  const markClosed = (record: EscalationRecord, outcome: CloseOutcome): void => {
    try {
      writeWithCopyEdit({ ...record, closedAt: new Date(now()).toISOString(), closeOutcome: outcome });
    } catch {
      // Unmarked, the next sweep edits once more: the same state ("not modified" settles it) or the same refusal.
      event("record-failed", record.requestId);
    }
  };

  /** Rows already judged by `closeSettledBySession`: closed another way, or their closing edit settled. In memory only. */
  const settledChecked = new Set<string>();
  /** Rows whose record is known to be unmarked, so it is not read again every tick to decide that. */
  const openRows = new Set<string>();
  /**
   * The escalated ids not yet judged. The inbox is listed once (what an earlier process posted); after that a row
   * joins when the sweep meets it pending with a record, so no tick lists the inbox a second time (review r2 F-080).
   */
  let unsettled: Set<string> | undefined;
  /**
   * Failed closing edits counted so far by this process. The record carries the count across a restart, but a
   * record write that fails must not reset it: the larger of the two counts (review r2 F-030).
   */
  const closeAttempts = new Map<string, number>();
  /** The `deadlineMs` each pending row's record carries, read once: the record never changes it (review r2 F-034). */
  const recordedDeadlines = new Map<string, number | undefined>();
  /** When a row whose closing edit failed transiently may be tried again. In memory: a restart retries at once. */
  const retryAt = new Map<string, number>();

  /**
   * Edit the message of every row its session closed into its final state, once. The mark on the
   * record (`closedAt`, `closeOutcome`) survives a restart. Returns the rows whose message reads its final state now.
   */
  const closeSettledBySession = async (stillPending: ReadonlySet<string>): Promise<string[]> => {
    const closed: string[] = [];
    if (unsettled === undefined) unsettled = new Set(listEscalatedIds(deps.dir).filter((id) => !settledChecked.has(id)));
    // Name order, as the listing gave it before: the order the edits are made and the ids are reported in.
    for (const id of [...unsettled].sort()) {
      // A row the sweep just listed as pending is not closed yet: nothing of it is read for this pass.
      if (stillPending.has(id) || (retryAt.get(id) ?? 0) > now()) continue;
      if (!openRows.has(id)) {
        // First sight of this id in this process: a record already marked closed needs nothing.
        const first = readEscalation(id, deps.dir);
        adoptCopyEdit(first);
        if (first === undefined || first.closedAt !== undefined) {
          settledChecked.add(id);
          unsettled.delete(id);
          continue;
        }
        openRows.add(id);
      }
      const status = requestStatus(id, deps.dir);
      if (!status.ok) {
        settledChecked.add(id);
        unsettled.delete(id);
        openRows.delete(id);
        continue;
      }
      if (status.status === "pending") continue;
      const record = readEscalation(id, deps.dir);
      adoptCopyEdit(record);
      // An operator answer, an expiry and a failed record each edited the message when they closed the row.
      if (record === undefined || record.closedAt !== undefined || !closedElsewhere(status.status, status.resolution?.reason)) {
        settledChecked.add(id);
        unsettled.delete(id);
        openRows.delete(id);
        continue;
      }
      const legacy = sessionClosure(status.status, status.resolution);
      // A row linked to a registry record closes in the record's words (registry-closure.ts); a record not written yet
      // is waited for on the next pass, within a short grace.
      const row = readRequest(id, deps.dir);
      const linked = row.ok ? linkedClosure(row.request, status.resolution, legacy, { ...dirOption, ...requestsOption, now: now() }) : undefined;
      if (linked?.kind === "wait") continue;
      const closure = linked?.closure ?? legacy;
      const outcome = await editClosed(record, closure.label, closure.closing);
      if (outcome === "failed") {
        const attempts = Math.max(closeAttempts.get(id) ?? 0, record.closeAttempts ?? 0) + 1;
        closeAttempts.set(id, attempts);
        if (attempts < MAX_CLOSE_ATTEMPTS) {
          retryAt.set(id, now() + CLOSE_RETRY_BASE_MS * 2 ** (attempts - 1));
          try {
            writeWithCopyEdit({ ...record, closeAttempts: attempts });
          } catch {
            // The count stays in `closeAttempts` through the backoff; a restart may then try once more than the cap.
            event("record-failed", id);
          }
          continue;
        }
        event("edit-gave-up", id);
        settledChecked.add(id);
        unsettled.delete(id);
        openRows.delete(id);
        closeAttempts.delete(id);
        retryAt.delete(id);
        markClosed({ ...record, closeAttempts: attempts }, "gave-up");
        continue;
      }
      settledChecked.add(id);
        unsettled.delete(id);
      openRows.delete(id);
      closeAttempts.delete(id);
      retryAt.delete(id);
      markClosed(record, outcome);
      if (outcome !== "refused") closed.push(id);
    }
    return closed;
  };

  /** Close a row whose deadline passed. Returns true when this call closed it. */
  const closeExpired = async (request: AssistantRequest, record: EscalationRecord): Promise<boolean> => {
    const closed = resolveRequest(request.id, { status: "dropped", reason: "deadline-passed" }, deps.dir);
    if (!closed.ok) return false;
    const base: DecisionBase = { request, ruleMatched: record.reason, rightsVersion: record.rightsVersion, model: record.model };
    try {
      journalDropped({ ...base, note: "deadline passed with no answer; the session went on with its other ways" }, deps.dir);
    } catch {
      event("journal-failed", request.id);
    }
    // A linked record already settled elsewhere names how it really ended (registry-closure.ts).
    const settled = linkedRecord(request, deps.dir, undefined, deps.requests);
    const closure = settled === undefined ? undefined : registryClosure(settled);
    await editClosed(record, closure?.label ?? "Expired", closure?.closing ?? "no answer before the session's deadline; it carries on without the assistant");
    return true;
  };

  /** Close a posted row whose session process is gone, and take the buttons away. */
  const closeOrphaned = async (request: AssistantRequest, record: EscalationRecord): Promise<boolean> => {
    if (!dropOrphaned(request, deps.dir)) return false;
    await editClosed(record, "Closed", "the session that asked is gone; nothing waits for this answer");
    return true;
  };

  /**
   * A row still pending whose linked registry record was settled elsewhere (its session settled it and has not closed
   * the row yet): the answer is refused, nothing is written, and the card takes the record's words. The session's own
   * close of the row follows; the sweep then finds the card already in that state.
   */
  const refusedAsSettled = async (request: AssistantRequest, record: EscalationRecord): Promise<RequestRecord | undefined> => {
    const settled = linkedRecord(request, deps.dir, undefined, deps.requests);
    const closure = settled === undefined ? undefined : registryClosure(settled);
    if (settled === undefined || closure === undefined) return undefined;
    event("press-refused-settled", request.id);
    await editClosed(record, closure.label, closure.closing);
    return settled;
  };

  /**
   * Presses that won the broker for a linked row whose registry record was still open (slice 5): the session may yet
   * settle the record another way (a Desktop deny it heard first, a cancel) and leave this press unused. Each sweep
   * reads the record until it settles or the row's deadline passes. In memory: a restart stops watching them.
   */
  const pressesToCheck = new Map<string, { request: AssistantRequest; record: EscalationRecord; decision: AssistantAnswer["decision"]; until: number }>();

  /** Whether a settled record took this press: answered in Telegram, with the same decision when it names one. */
  const recordTookPress = (settled: RequestRecord, decision: AssistantAnswer["decision"]): boolean => {
    const last = settled.history.at(-1);
    if (settled.state !== "answered" || last?.where !== "telegram") return false;
    if (last.decision === undefined || (decision !== "allow" && decision !== "deny")) return true;
    return last.decision === decision;
  };

  /**
   * The linked record of a row this press answered, judged now: `superseded` (settled some other way; the card took the
   * record's words), `open` (not settled yet), or `fine` (it took the press, or nothing links or can be read).
   */
  const judgePress = async (
    request: AssistantRequest,
    record: EscalationRecord,
    decision: AssistantAnswer["decision"],
  ): Promise<{ kind: "superseded"; record: RequestRecord } | { kind: "open" } | { kind: "fine" }> => {
    if (request.registryId === undefined) return { kind: "fine" };
    const settled = linkedRecord(request, deps.dir, undefined, deps.requests);
    if (settled === undefined) return { kind: "fine" };
    if (settled.state === "open") return { kind: "open" };
    if (recordTookPress(settled, decision)) return { kind: "fine" };
    const closure = registryClosure(settled);
    if (closure === undefined) return { kind: "fine" };
    event("press-superseded", request.id);
    await editClosed(record, closure.label, closure.closing);
    return { kind: "superseded", record: settled };
  };

  /** One sweep pass over `pressesToCheck`: a record settled some other way puts its words on the card. */
  const checkPresses = async (): Promise<void> => {
    for (const [id, press] of [...pressesToCheck]) {
      const judged = await judgePress(press.request, press.record, press.decision);
      if (judged.kind === "open" && now() < press.until) continue;
      pressesToCheck.delete(id);
    }
  };

  /** The one place an operator answer is recorded. Every caller has already passed the checks above. */
  const commitAnswer = async (
    request: AssistantRequest,
    record: EscalationRecord,
    answer: AssistantAnswer,
    press: { fromId: number; chatId: number },
    option?: { id: string; label: string },
  ): Promise<"recorded" | "already" | "failed" | { superseded: RequestRecord }> => {
    const resolved = resolveRequest(request.id, { status: "answered", answer, decidedBy: "operator", reason: "telegram" }, deps.dir);
    if (!resolved.ok) {
      if (resolved.reason === "already-resolved") return "already";
      event("resolve-failed", `${request.id}: ${resolved.reason}`);
      return "failed";
    }
    try {
      journalOperatorAnswer(
        {
          request,
          ruleMatched: record.reason,
          rightsVersion: record.rightsVersion,
          model: record.model,
          answer,
          press: { via: "telegram", fromId: press.fromId, chatId: press.chatId },
        },
        deps.dir,
      );
    } catch {
      event("journal-failed", request.id);
    }
    const target = answer.decision === "allow" && isAskRow(request) ? askAllowTarget(request) : undefined;
    const closing =
      answer.decision === "other"
        ? `answered by you: ${clip(option === undefined ? answer.text : `${option.id}: ${option.label}`, 300)}`
        : answer.decision === "allow"
          ? target?.ok === true ? `allowed by you: ${target.option.id}: ${target.option.label}` : answer.choice === undefined ? "allowed by you" : `allowed by you: ${request.cardChoice?.label ?? answer.choice}`
          : isAskRow(request) ? "dismissed by you" : "denied by you";
    // The press won the row, but the row is one projection of the session's record: a record the session settled some
    // other way in the meantime (it heard a Desktop answer first) is what the tool got, and the card says that instead.
    const judged = await judgePress(request, record, answer.decision);
    if (judged.kind === "superseded") return { superseded: judged.record };
    await editClosed(record, "Answered", closing);
    if (judged.kind === "open") {
      const until = Date.parse(request.raisedAt) + rowDeadlineMs(request, liveDeadlineMs()) + REGISTRY_SETTLE_GRACE_MS;
      pressesToCheck.set(request.id, { request, record, decision: answer.decision, until: Number.isFinite(until) ? until : now() + REGISTRY_SETTLE_GRACE_MS });
    }
    return "recorded";
  };

  /** What a press is told about its answer once recorded, refused or superseded. */
  const pressNotice = (outcome: Awaited<ReturnType<typeof commitAnswer>>, done: string): string =>
    typeof outcome === "object" ? lateAnswerNotice(outcome.superseded) : outcome === "recorded" ? done : outcome === "already" ? "Already answered." : "Could not record the answer.";

  /** A chat takes a message: the service's (queued while its process restarts), else an app chat that is open now. */
  const chatTakesMessages = (): boolean => deps.chatService === true || chatListening(deps.dir);

  /**
   * Ask: one fixed message to the assistant chat about a request that stays open (p5-plan Q4). It names the project,
   * session and request in keryx's own words and carries nothing of the request itself (a command, a path or a diff is
   * the project's text, and the chat would read it as the owner's). The chat looks the request up, where it is marked.
   */
  const askTheChat = (request: AssistantRequest, record: EscalationRecord, query: BotCallbackQuery, telegram: AssistantTelegramConfig): string => {
    if (record.askedAt !== undefined) return "Already asked in the assistant chat.";
    const pressed = query.message;
    if (pressed === undefined || !chatTakesMessages()) return "The assistant chat is not open in Keryx Desktop, so nothing was asked. Open Assistant there and press Ask again.";
    const threadId = pressed.message_thread_id;
    const driven = threadId === undefined ? undefined : sessionOfThread(deps.dir, telegram.chatId, threadId);
    try {
      queueIncoming(deps.dir, askMessage(request), now(), {
        chatId: pressed.chat.id,
        messageId: pressed.message_id,
        ...(threadId === undefined ? {} : { threadId }),
        ...(driven === undefined || driven.closed === true ? {} : { session: driven.sessionId }),
      });
    } catch {
      event("ask-failed", request.id);
      return "Could not ask the assistant chat. Read the request in Keryx Desktop.";
    }
    try {
      writeWithCopyEdit({ ...record, askedAt: new Date(now()).toISOString() });
    } catch {
      event("record-failed", request.id);
    }
    return "Asked in the assistant chat. The request stays open.";
  };

  const handleCallback = async (query: BotCallbackQuery): Promise<void> => {
    const parsed = parseCallbackData(query.data);
    if (parsed === undefined) return;
    const chatId = query.message?.chat.id;
    const telegram = currentTelegram();
    if (telegram === undefined || !isAllowedPress(telegram, query.from.id, chatId)) {
      event("press-refused", parsed.requestId);
      await notice(query.id, "Not allowed.");
      return;
    }
    // Finish and Cancel are on an errand's idle card and on the card of its limit: the id says which.
    if (errandOfCard(parsed.requestId) !== undefined && (parsed.verb === "continue" || parsed.verb === "finish" || parsed.verb === "cancel")) {
      const registry = deps.requests ?? RequestRegistry.load(fileRequestStore(deps.dir)).registry;
      const errands = { dir: deps.dir, now: () => new Date(now()), ...deps.errands };
      await notice(query.id, (await answerErrandCard({ errands, registry, cardId: parsed.requestId, choice: parsed.verb, chatTakesMessages })).message);
      return;
    }
    if (parsed.verb === "continue" || parsed.verb === "dismiss") {
      const registry = deps.requests ?? RequestRegistry.load(fileRequestStore(deps.dir)).registry;
      await notice(query.id, answerDoneCard({ ...dirOption, registry, id: parsed.requestId, choice: parsed.verb, where: "telegram", chatTakesMessages, now }).message);
      return;
    }
    if (isLimitChoice(parsed.verb)) {
      const registry = deps.requests ?? RequestRegistry.load(fileRequestStore(deps.dir)).registry;
      await notice(query.id, answerLimitCard({ registry, id: parsed.requestId, choice: parsed.verb, where: "telegram", chatTakesMessages, errandsOn: errandsEnabled(deps.errands?.env ?? process.env) }).message);
      return;
    }
    const status = requestStatus(parsed.requestId, deps.dir);
    if (!status.ok) {
      await notice(query.id, "Unknown request.");
      return;
    }
    const record = readEscalation(parsed.requestId, deps.dir);
    if (status.status !== "pending") {
      const legacy = sessionClosure(status.status, status.resolution);
      const row = readRequest(parsed.requestId, deps.dir);
      const linked = row.ok ? linkedClosure(row.request, status.resolution, legacy, { ...dirOption, ...requestsOption, now: now() }) : undefined;
      const closure = linked?.kind === "settled" ? linked.closure : legacy;
      // A record settled elsewhere refuses the press naming the state and the place (AV-2.4).
      await notice(query.id, linked?.kind === "settled" ? lateAnswerNotice(linked.record) : closure.notice);
      // A row closed some other way (the session settled elsewhere) leaves live buttons behind; take them away,
      // unless the message was already put in its final state. Settled, the record is marked, so the sweep does
      // not send the same edit again (review r1 F-001); a transient failure is left to the sweep's bounded retry.
      if (record !== undefined && record.closedAt === undefined && status.status !== "answered") {
        const outcome = await editClosed(record, closure.label, closure.closing);
        if (outcome !== "failed") markClosed(record, outcome);
      }
      return;
    }
    const read = readRequest(parsed.requestId, deps.dir);
    if (record === undefined || !read.ok) {
      await notice(query.id, "Unknown request.");
      return;
    }
    if (isOrphaned(read.request, isAlive)) {
      await closeOrphaned(read.request, record);
      await notice(query.id, "The session that asked is gone.");
      return;
    }
    if (isExpired(read.request, record)) {
      await closeExpired(read.request, record);
      await notice(query.id, "This request has expired.");
      return;
    }
    const settledElsewhere = await refusedAsSettled(read.request, record);
    if (settledElsewhere !== undefined) {
      await notice(query.id, lateAnswerNotice(settledElsewhere));
      return;
    }
    // A verb the message did not offer, or the kind cannot use, is refused before anything is written.
    if (!offeredVerbs(read.request, record).includes(parsed.verb)) {
      event("verb-refused", `${parsed.requestId}: ${parsed.verb}`);
      await notice(query.id, "That answer is not offered for this request.");
      return;
    }

    if (parsed.verb === "opt") {
      // The button names one option: it answers that option only while the row still has that id at that place.
      const option = parsed.index === undefined ? undefined : pressedOption(read.request, record, parsed.index);
      if (option === undefined) {
        event("option-refused", `${parsed.requestId}: ${parsed.index ?? "?"}`);
        await notice(query.id, "That option is not offered for this request.");
        return;
      }
      const outcome = await commitAnswer(read.request, record, { decision: "other", text: option.id }, { fromId: query.from.id, chatId: chatId as number }, option);
      await notice(query.id, pressNotice(outcome, `Answered: ${clip(option.label, 120)}`));
      return;
    }

    if (parsed.verb === "other") {
      const pressedIn = query.message?.message_thread_id;
      let promptThreadId: number;
      try {
        const prompt = await sendToAssistantTopic(
          { bot: deps.bot, ...dirOption, telegram },
          {
            text: `${OTHER_PROMPT} ${projectName(read.request.project)} · ${requestSummary(read.request)}\nSend /cancel to stop.`,
            forceReply: { placeholder: "Your answer" },
          },
          // The prompt goes where the button was pressed: the machine topic or the session's topic.
          pressedIn === undefined ? undefined : { threadId: pressedIn },
        );
        promptThreadId = prompt.threadId;
      } catch {
        event("prompt-failed", parsed.requestId);
        await notice(query.id, "Could not ask for a reply. Try again.");
        return;
      }
      awaiting.set(awaitingKey(query.from.id, promptThreadId), { requestId: parsed.requestId, expiresAt: now() + otherWaitMs });
      await notice(query.id, "Reply in the topic.");
      return;
    }

    if (parsed.verb === "ask") {
      await notice(query.id, askTheChat(read.request, record, query, telegram));
      return;
    }

    // What a yes settles is what the card showed: a row that reads otherwise now is not the one that was approved.
    if (parsed.verb !== "deny" && record.digest !== undefined && record.digest !== requestDigest(read.request)) {
      event("request-changed", parsed.requestId);
      await notice(query.id, "The request changed after this card was posted. Answer it in Keryx Desktop.");
      return;
    }
    // The card's second yes: an allow that also names what else the card said the button does.
    const choice = parsed.verb === "alt" ? read.request.cardChoice : undefined;
    const answer: AssistantAnswer = choice === undefined ? { decision: parsed.verb === "allow" ? "allow" : "deny" } : { decision: "allow", choice: choice.id };
    const outcome = await commitAnswer(read.request, record, answer, { fromId: query.from.id, chatId: chatId as number });
    const [yes, no] = record.words === "approve" ? ["Approved.", "Rejected."] : ["Allowed.", "Denied."];
    const done = answer.decision === "allow" ? yes : isAskRow(read.request) ? "Dismissed." : no;
    await notice(query.id, pressNotice(outcome, done));
  };

  /** 👀 on a message of the topic that was taken. A reaction that fails is harmless. */
  const react = async (message: BotMessage, emoji: string): Promise<void> => {
    try {
      await deps.bot.setMessageReaction({ chatId: message.chat.id, messageId: message.message_id, emoji });
    } catch {
      event("reaction-failed", String(message.message_id));
    }
  };

  /** When a thread (`""`: General) was last given the "write in the assistant's topic" hint. In memory only. */
  const hinted = new Map<string, number>();

  /**
   * An allowed user wrote somewhere the assistant does not read (General, a topic it does not know, a closed one):
   * a short hint says where to write, at most once per thread every `HINT_EVERY_MS`. Topics of the serve-side hub
   * (its sessions' and its service topics) are that hub's, and are left alone.
   */
  const hintWhereToWrite = async (message: BotMessage, telegram: AssistantTelegramConfig, threadId: number | undefined): Promise<void> => {
    if (threadId !== undefined && hubOwnsTopic(deps.dir, telegram.chatId, threadId)) return;
    const key = String(threadId ?? "");
    const last = hinted.get(key);
    if (last !== undefined && now() - last < HINT_EVERY_MS) return;
    hinted.set(key, now());
    try {
      await deps.bot.sendMessage({
        chatId: message.chat.id,
        text: `${WRONG_PLACE_HINT} “${telegram.topicName}”.`,
        replyToMessageId: message.message_id,
        ...(threadId === undefined ? {} : { messageThreadId: threadId }),
      });
    } catch {
      event("hint-failed", String(message.message_id));
    }
  };

  /**
   * A message an allowed user wrote in the machine topic, in the topic of a driven session, or in a project topic of
   * the earlier design, with no "Other answer" waiting for it, goes to the app's assistant chat (chat-mailbox.ts). A
   * session topic's message carries its project and session, so the assistant knows which one is meant; it is never
   * handed to the session itself. Anywhere else (General included) the writer is told where to write.
   * `album`: the messages of one album, `message` among them; their files go to the chat as one message.
   */
  const handleChatMessage = async (message: BotMessage, fromId: number, text: string | undefined, album: readonly BotMessage[] = [message]): Promise<void> => {
    const telegram = currentTelegram();
    if (telegram === undefined || !isAllowedPress(telegram, fromId, message.chat.id)) return;
    const threadId = message.message_thread_id;
    let project: { root: string; name: string } | undefined;
    let session: { id: string; root: string; name: string } | undefined;
    if (threadId === undefined || threadId !== readAssistantTopicId(deps.dir, telegram)) {
      const driven = threadId === undefined ? undefined : sessionOfThread(deps.dir, telegram.chatId, threadId);
      const legacy = threadId === undefined || driven !== undefined ? undefined : projectOfThread(deps.dir, telegram.chatId, threadId);
      if (driven !== undefined && driven.closed !== true) session = { id: driven.sessionId, root: driven.project, name: driven.name };
      else if (legacy !== undefined && legacy.closed !== true) project = { root: legacy.project, name: legacy.name };
      else {
        await hintWhereToWrite(message, telegram, threadId);
        return;
      }
    }
    const files = text === undefined ? album.flatMap((part) => attachmentOf(part) ?? []) : [];
    // A late reply to an "Other answer" prompt is an answer nobody waits for, not a task.
    const answersPrompt = message.reply_to_message?.text?.startsWith(OTHER_PROMPT) === true;
    if (answersPrompt && files.length === 0) return;
    const topic = { bot: deps.bot, ...dirOption, telegram };
    const say = async (note: string, replyToMessageId?: number): Promise<void> => {
      // Said in the topic the message was written in.
      await sendToAssistantTopic(
        topic,
        { text: note, parseMode: "HTML", ...(replyToMessageId === undefined ? {} : { replyToMessageId }) },
        session === undefined && project === undefined ? undefined : { threadId: threadId as number },
      );
    };
    const voice = text === undefined ? (message.voice ?? message.audio) : undefined;
    const metaOf = (): IncomingMeta => ({
      chatId: message.chat.id,
      messageId: message.message_id,
      ...(threadId === undefined ? {} : { threadId }),
      ...(voice === undefined ? {} : { voice: true }),
      ...(project === undefined ? {} : { project: project.root }),
      ...(session === undefined ? {} : { session: session.id }),
    });
    /** Check the task, prefix it with its project, and hand it to the chat. 👀 goes on before the queue, so it never lands after 👍. */
    const submit = async (task: string, saved: readonly TaggedAttachment[] = []): Promise<void> => {
      const refusal = task.startsWith("/") ? COMMANDS_REFUSED : !chatTakesMessages() ? NOT_OPEN : undefined;
      if (refusal !== undefined) {
        await say(escapeHtml(refusal));
        return;
      }
      const quoted = (name: string): string => name.replace(/["\n\r]/g, " ");
      const projectTag =
        session !== undefined
          ? `[Telegram, topic of a project session you drive: project "${quoted(path.basename(session.root) || session.root)}" (${session.root}), session ${session.id} \u2014 the operator means this session. Do not send this text to the session unless the operator asks you to.] `
          : project === undefined
            ? ""
            : `[Telegram, project topic "${quoted(project.name)}" \u2014 ${project.root}] `;
      // The model only sees text: without this it tells a speaker it cannot answer by voice, while the bridge does.
      const voiceTag = voice === undefined ? "" : `${VOICE_TASK_TAG} `;
      // Last, right before the text: everything after it is somebody else's (forwarded-message.ts).
      const forwarded = isForwarded(message);
      const forwardedTag = forwarded ? `${FORWARDED_TAG} ` : "";
      // The names of forwarded files are somebody else's words too, so they stand after that tag.
      const names = forwarded ? saved.flatMap((file) => file.name ?? []) : [];
      const filesTag = saved.length === 0 ? "" : `${attachmentTag(forwarded ? saved.map(({ name: _name, ...file }) => file) : saved)} `;
      const namesLine = names.length === 0 ? "" : `(file names: ${names.join(", ")}) `;
      const prefixed = `${projectTag}${voiceTag}${filesTag}${forwardedTag}${namesLine}${task}`.trim();
      if (voice === undefined && saved.length === 0) await react(message, "\u{1F440}");
      queueIncoming(deps.dir, prefixed, now(), metaOf());
    };
    try {
      if (text !== undefined) {
        await submit(text);
        return;
      }
      const caption = message.caption?.trim() ?? "";
      if (voice === undefined) {
        const refusal = files.length === 0 ? KIND_UNSUPPORTED : answersPrompt ? ANSWER_IS_TEXT : caption.startsWith("/") ? COMMANDS_REFUSED : !chatTakesMessages() ? NOT_OPEN : undefined;
        if (refusal !== undefined) {
          await say(escapeHtml(refusal), message.message_id);
          return;
        }
        for (const part of album) await react(part, "\u{1F440}");
        runDownload(message, async () => {
          const saved: TaggedAttachment[] = [];
          const failures: string[] = [];
          for (const file of files) {
            try {
              saved.push(await saveAttachment(deps.bot, deps.workspace ?? assistantWorkspaceDir(), file, now()));
            } catch (error) {
              event("attachment-failed", String(message.message_id));
              failures.push(error instanceof AttachmentError ? error.message : "the file could not be saved");
            }
          }
          if (failures.length > 0) {
            const count = files.length === 1 ? "The file was not taken" : `${failures.length} of ${files.length} files were not taken`;
            const rest = saved.length === 0 ? "Nothing was passed on, the caption included." : "The rest was passed on.";
            await say(`\u26A0\uFE0F ${escapeHtml(`${count}: ${[...new Set(failures)].join("; ")}. ${rest}`)}`, message.message_id);
          }
          if (saved.length > 0) await submit(caption, saved);
        });
        return;
      }
      // Nothing is downloaded for a chat that is not there to take it.
      if (!chatTakesMessages()) {
        await say(escapeHtml(NOT_OPEN));
        return;
      }
      if (deps.bot.getFile === undefined || deps.bot.downloadFile === undefined) {
        event("voice-unsupported", String(message.message_id));
        await say(escapeHtml(VOICE_UNSUPPORTED));
        return;
      }
      await react(message, "\u{1F440}");
      // Transcription takes seconds to minutes: it runs apart from the update loop, so a button press is not held up.
      runTranscription(message, async () => {
        const task = await transcribe(message, voice, say);
        if (task !== undefined) await submit(caption === "" ? task : `${caption}\n\n${task}`);
      });
    } catch {
      event("chat-message-failed", String(message.message_id));
    }
  };

  /** Runs jobs at most `max` at a time; the rest wait their turn. Every error ends in an event. */
  const jobRunner = (max: number): ((message: BotMessage, work: () => Promise<void>) => void) => {
    const queue: Array<() => Promise<void>> = [];
    let running = 0;
    const pump = (): void => {
      while (running < max) {
        const job = queue.shift();
        if (job === undefined) return;
        running += 1;
        void job().finally(() => {
          running -= 1;
          pump();
        });
      }
    };
    return (message, work) => {
      queue.push(async () => {
        try {
          await work();
        } catch {
          event("chat-message-failed", String(message.message_id));
        }
      });
      pump();
    };
  };
  const runTranscription = jobRunner(MAX_TRANSCRIPTIONS);
  // Apart from the voice notes: a photo does not wait for a long transcription.
  const runDownload = jobRunner(MAX_DOWNLOADS);

  /** Albums whose messages are still coming in. */
  const albums = new Map<string, { parts: BotMessage[]; timer: ReturnType<typeof setTimeout> }>();
  /** Keep one message of an album until no more of them come, then hand them over together. */
  const collectAlbum = (message: BotMessage, fromId: number, groupId: string): void => {
    const key = `${message.chat.id}:${message.message_thread_id ?? ""}:${fromId}:${groupId}`;
    const open = albums.get(key);
    if (open !== undefined) clearTimeout(open.timer);
    const parts = [...(open?.parts ?? []), message];
    const timer = setTimeout(() => {
      albums.delete(key);
      // Telegram puts the caption on one of them, usually the first.
      const lead = parts.find((part) => part.caption !== undefined) ?? message;
      handleChatMessage(lead, fromId, undefined, parts).catch(() => event("chat-message-failed", String(lead.message_id)));
    }, deps.albumWaitMs ?? ALBUM_WAIT_MS);
    albums.set(key, { parts, timer });
  };

  /** The text of a voice note, or undefined after the operator was told why there is none. */
  const transcribe = async (message: BotMessage, voice: NonNullable<BotMessage["voice"]>, say: (note: string, replyToMessageId?: number) => Promise<void>): Promise<string | undefined> => {
    const failed = async (reason: string): Promise<undefined> => {
      event("voice-failed", String(message.message_id));
      await say(`\u26A0\uFE0F Voice could not be transcribed: ${escapeHtml(reason)}. Send it as text.`);
      return undefined;
    };
    if (voice.file_size !== undefined && voice.file_size > TELEGRAM_MAX_DOWNLOAD_BYTES) return failed("the file is larger than 20 MB");
    try {
      await deps.bot.sendChatAction({ chatId: message.chat.id, action: "typing", ...(message.message_thread_id === undefined ? {} : { messageThreadId: message.message_thread_id }) });
    } catch {
      // Only a sign that something is happening.
    }
    let transcript: string;
    try {
      if (deps.bot.getFile === undefined || deps.bot.downloadFile === undefined) return failed("this bot connection cannot download files");
      const file = await deps.bot.getFile({ fileId: voice.file_id });
      if (file.file_path === undefined) return failed("Telegram gave no file to download");
      const bytes = await deps.bot.downloadFile({ filePath: file.file_path });
      transcript = await transcribeAudio(deps.dir, bytes, deps.voice, voice.mime_type?.includes("mpeg") === true ? "mp3" : "ogg");
    } catch (error) {
      return failed(error instanceof VoiceError ? error.message : isBotApiError(error) ? "the file could not be downloaded" : "the speech step failed");
    }
    const shown = transcript.length > TRANSCRIPT_SHOWN_MAX ? `${transcript.slice(0, TRANSCRIPT_SHOWN_MAX - 1)}\u2026` : transcript;
    // The echo is a courtesy: if it cannot be sent, the spoken task is still queued.
    try {
      // Folded: the speaker knows what they said; the transcript is there to check, not to read again.
      // A reply to the voice note: Telegram quotes what was said, not the topic's first message.
      await say(`\u{1F3A4} <blockquote expandable>${escapeHtml(shown)}</blockquote>`, message.message_id);
    } catch {
      event("voice-echo-failed", String(message.message_id));
    }
    return transcript;
  };

  const handleMessage = async (message: BotMessage): Promise<void> => {
    const fromId = message.from?.id;
    const text = message.text?.trim();
    const hasAudio = (message.voice ?? message.audio) !== undefined;
    const hasFile = attachmentOf(message) !== undefined;
    const hasOther = (message.contact ?? message.location ?? message.poll ?? message.story) !== undefined;
    // Anything else without text is a service message (a pin, a new topic).
    if (fromId === undefined || ((text === undefined || text.length === 0) && !hasAudio && !hasFile && !hasOther)) return;
    if (hasFile && message.media_group_id !== undefined) {
      collectAlbum(message, fromId, message.media_group_id);
      return;
    }
    // Only a message in the topic the prompt went to counts as the reply.
    const key = awaitingKey(fromId, message.message_thread_id);
    const waiting = awaiting.get(key);
    const toChat = (): Promise<void> => handleChatMessage(message, fromId, text === undefined || text.length === 0 ? undefined : text);
    // A forwarded message is somebody else's text: never the operator's answer. The prompt keeps waiting for theirs.
    if (waiting === undefined || isForwarded(message)) {
      await toChat();
      return;
    }
    // A voice note or a file is not an answer to an "Other answer" prompt: it goes to the chat like any other, and the prompt
    // keeps waiting for text.
    if (text === undefined || text.length === 0) {
      await toChat();
      return;
    }
    const telegram = currentTelegram();
    if (telegram === undefined || !isAllowedPress(telegram, fromId, message.chat.id)) return;
    // A prompt that ran out, or whose card record is gone, waits for nothing: the text is an ordinary message.
    const record = waiting.expiresAt <= now() ? undefined : readEscalation(waiting.requestId, deps.dir);
    if (record === undefined) {
      awaiting.delete(key);
      await toChat();
      return;
    }
    awaiting.delete(key);
    if (text === "/cancel") return;

    const status = requestStatus(waiting.requestId, deps.dir);
    const read = readRequest(waiting.requestId, deps.dir);
    if (!status.ok || status.status !== "pending" || !read.ok) return;
    if (isOrphaned(read.request, isAlive)) {
      await closeOrphaned(read.request, record);
      return;
    }
    if (isExpired(read.request, record)) {
      await closeExpired(read.request, record);
      return;
    }
    const settledElsewhere = await refusedAsSettled(read.request, record);
    if (settledElsewhere !== undefined) {
      try {
        await sendToAssistantTopic(
          { bot: deps.bot, ...dirOption, telegram },
          { text: lateAnswerNotice(settledElsewhere) },
          message.message_thread_id === undefined ? undefined : { threadId: message.message_thread_id },
        );
      } catch {
        event("prompt-failed", waiting.requestId);
      }
      return;
    }
    if (!offeredVerbs(read.request, record).includes("other")) return;
    const answerText = clip(text, ANSWER_TEXT_MAX);
    if (isAskRow(read.request)) {
      // The session can use only an option or, when the question takes one, an own answer. Anything else
      // is refused here, so nothing is recorded as answered that the session would ignore.
      const args = telegramAskArgsOf(read.request);
      if (args === undefined || matchAskText(args, answerText).kind === "refused") {
        event("other-refused", waiting.requestId);
        try {
          await sendToAssistantTopic(
            { bot: deps.bot, ...dirOption, telegram },
            { text: "That is not one of the options, and this question takes no own answer. Press Other answer again and reply with an option id or label." },
            message.message_thread_id === undefined ? undefined : { threadId: message.message_thread_id },
          );
        } catch {
          event("prompt-failed", waiting.requestId);
        }
        return;
      }
    }
    const outcome = await commitAnswer(read.request, record, { decision: "other", text: answerText }, { fromId, chatId: message.chat.id });
    if (typeof outcome === "object") {
      // The reply won the row after the session settled the record another way: say so where the reply was written.
      try {
        await sendToAssistantTopic(
          { bot: deps.bot, ...dirOption, telegram },
          { text: lateAnswerNotice(outcome.superseded) },
          message.message_thread_id === undefined ? undefined : { threadId: message.message_thread_id },
        );
      } catch {
        event("prompt-failed", waiting.requestId);
      }
    }
  };

  /** Updates already handled, across restarts: Telegram serves a batch again until the next call confirms it. */
  const handled = openHandledUpdates(deps.dir, now);

  return {
    async handle(updates) {
      for (const update of updates) {
        try {
          if (handled.has(update.update_id)) {
            event("update-repeat", String(update.update_id));
            continue;
          }
        } catch {
          // An unreadable record: the update is handled; a press is idempotent and a message is checked again below.
        }
        try {
          if (update.callback_query !== undefined) await handleCallback(update.callback_query);
          else if (update.message !== undefined) await handleMessage(update.message);
        } catch {
          event("update-failed", String(update.update_id));
        }
        try {
          handled.add(update.update_id);
        } catch {
          event("handled-update-write-failed", String(update.update_id));
        }
      }
    },

    watch(requestIds) {
      for (const id of requestIds) if (!settledChecked.has(id)) unsettled?.add(id);
    },

    async sweep() {
      const report: SweepReport = { expired: [], settledInChat: [] };
      try {
        for (const [key, wait] of awaiting) {
          if (wait.expiresAt <= now()) awaiting.delete(key);
        }
        const deadlineNow = liveDeadlineMs();
        const pending = listPending(deps.dir);
        for (const request of pending) {
          // The record is read once per row: for the deadline it carries and for what kind of row it is. It is read
          // again, whole, only to close the row.
          if (!recordedDeadlines.has(request.id)) {
            const first = readEscalation(request.id, deps.dir);
            // A row that was never posted is the escalation step's to close, not this one's.
            if (first === undefined) continue;
            recordedDeadlines.set(request.id, first.deadlineMs);
            if (!settledChecked.has(request.id)) {
              if (first.closedAt === undefined) {
                openRows.add(request.id);
                unsettled?.add(request.id);
              } else {
                settledChecked.add(request.id);
              }
            }
          }
          if (isOrphaned(request, isAlive)) {
            const gone = readEscalation(request.id, deps.dir);
            if (gone !== undefined && (await closeOrphaned(request, gone))) report.expired.push(request.id);
            continue;
          }
          const recorded = recordedDeadlines.get(request.id);
          if (!isExpired(request, recorded === undefined ? {} : { deadlineMs: recorded }, deadlineNow)) continue;
          const record = readEscalation(request.id, deps.dir);
          if (record === undefined) continue;
          if (await closeExpired(request, record)) report.expired.push(request.id);
        }
        // A row that is no longer pending needs no entry.
        const stillPending = new Set(pending.map((request) => request.id));
        for (const id of recordedDeadlines.keys()) {
          if (!stillPending.has(id)) recordedDeadlines.delete(id);
        }
        report.settledInChat = await closeSettledBySession(stillPending);
        // Presses whose record had not settled yet: a record settled some other way corrects the card.
        await checkPresses();
        // Copies whose closing edit failed: their buttons are taken away on a later pass.
        await retryCopyEdits();
      } catch {
        event("sweep-failed", "");
      }
      return report;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The poller: the assistant's own getUpdates loop, under its own lock.

export interface TelegramPollerOptions extends CallbackDeps {
  /** Long-poll seconds per call. Default 25. */
  timeoutSec?: number;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** Whether the pid holding the poller lock is a live assistant process. Default: `isAlive` when given, else that check. */
  lockIsAlive?: (pid: number) => boolean;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  backoffMs?: number[];
  onStatus?: (status: PollerStatus) => void;
}

export type StartedTelegramPoller =
  | { ok: true; handler: CallbackHandler; poller: UpdatePoller; stop(): Promise<void> }
  | { ok: false; reason: string };

/**
 * Take the assistant's poller lock and start polling. The lock is the assistant's own
 * (`telegram-poller.lock`); the serve-side hub's token and config are never read, and its lock only to see
 * whether a hub runs (`hubSessionTopicUrl`). A 409 from
 * Telegram ends the loop (another consumer owns the token) and shows as `conflict` in the status.
 */
export function startTelegramPoller(options: TelegramPollerOptions): StartedTelegramPoller {
  const lockIsAlive = options.lockIsAlive ?? options.isAlive;
  const lock = acquireTelegramLock({
    ...(options.dir === undefined ? {} : { dir: options.dir }),
    ...(options.pid === undefined ? {} : { pid: options.pid }),
    ...(lockIsAlive === undefined ? {} : { isAlive: lockIsAlive }),
  });
  if (!lock.ok) return { ok: false, reason: lock.reason };
  const handler = createCallbackHandler(options);
  const poller = new UpdatePoller({
    api: options.bot,
    sink: { accept: (updates) => handler.handle(updates) },
    ...(options.timeoutSec === undefined ? {} : { timeoutSec: options.timeoutSec }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs }),
    ...(options.onStatus === undefined ? {} : { onStatus: options.onStatus }),
  });
  poller.start();
  return {
    ok: true,
    handler,
    poller,
    async stop() {
      try {
        await poller.stop();
      } finally {
        lock.release();
      }
    },
  };
}
