// The assistant's own decision journal (flow 540, task T7, AC13, plan decision 5).
//
// `<assistant dir>/journal/decisions.jsonl`, append-only, one JSON document per line, written through
// `appendOwnerOnlyLine`. The repository decision journal (src/decisions) has no `decided-by` and is
// built for a randomised-arm study, so the assistant keeps its own with the fields of
// `AssistantDecision` plus the session, project and class a reviewer needs to place the record.
// Mirroring into src/decisions is deferred and recorded as a gap.
//
// Who may write what:
//   - `journalEscalation`, `journalDropped` and `journalUndelivered` write `decidedBy: "assistant"`: the
//     assistant sent the request to the operator, gave up on it (or saw its session settle it), or could
//     not deliver it. None is an answer. A row closed `undelivered` is journaled `undelivered`, so the
//     journal and the row store agree on the status of the same request.
//   - `journalOperatorAnswer` is the ONLY writer of `decidedBy: "operator"`. It demands a verified
//     press: a Telegram press whose ids are real numbers (callbacks.ts), or an answer the operator gave in
//     Keryx Desktop's Status panel (request-answer.ts, through `keryx assistant answer`). A test scans the
//     sources for any other writer.
//   - `journalAssistantAnswer` records an answer the assistant chat gave to a request of a project session it
//     drove (`decidedBy: "assistant"`, never a floor class; request-answer.ts).
//   - There is no generic append in the exports, so no caller can pick `decidedBy` itself.
//
// Revocation: `revokeDecision` appends a revocation record that marks the ANSWER revoked in the
// journal and in `listDecisions`. It does NOT undo anything: the session has already received the
// operator's answer and acted on it, and nothing here reaches back into that session. A revocation is
// the record that the operator withdrew its trust in the answer, nothing more.
//
// The journal is append-only: a revoked answer keeps its original line, and the revocation is a
// second line that points at it by request id.

import { appendOwnerOnlyLine, isDefiniteAbsence, readTurnFile } from "../lib/config-dir";
import { redactSensitiveLines } from "../security/service";
import { assistantJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";
import { isRequestId } from "./store";
import { isRequestClass, type AssistantAnswer, type AssistantDecision, type AssistantRequest, type RequestClass } from "./types";

export type JournalOutcome = AssistantDecision["outcome"];
const OUTCOMES: readonly JournalOutcome[] = ["answered", "escalated", "dropped", "undelivered"];

/** One decision line. `AssistantDecision` plus the identity of the request it is about. */
export interface JournalDecision extends AssistantDecision {
  kind: "decision";
  sessionId: string;
  project: string;
  class: RequestClass;
  /** How the answer arrived: a Telegram press, Keryx Desktop's Status panel, or the assistant chat's own tool. */
  via?: "telegram" | "desktop" | "assistant-chat" | "assistant-chat-confirmed";
  /** Why a request was dropped, or other free text for the reader. Redacted. */
  note?: string;
}

export interface JournalRevocation {
  kind: "revocation";
  requestId: string;
  reason: string;
  revokedAt: string;
}

export type JournalEntry = JournalDecision | JournalRevocation;

export interface DecisionBase {
  request: Pick<AssistantRequest, "id" | "sessionId" | "project" | "class">;
  ruleMatched: string | null;
  rightsVersion: number | null;
  model: string | null;
  /** Test seam. */
  now?: () => Date;
}

/** Evidence that the operator pressed a button or replied: ids that Telegram supplied and the allow-check passed. */
export type OperatorPress =
  | { via: "telegram"; fromId: number; chatId: number }
  /** The operator answered in Keryx Desktop (`keryx assistant answer`, run by the local user's own app). */
  | { via: "desktop" }
  /** The operator confirmed, on the assistant chat's approval card, an answer the chat relayed (`project_request_answer`). */
  | { via: "assistant-chat-confirmed" };

const NOTE_MAX = 500;
const ANSWER_TEXT_MAX = 2_000;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clean(text: string, max: number): string {
  return clip(redactSensitiveLines(text), max);
}

function append(entry: JournalEntry, dir: string | undefined): void {
  ensureAssistantDir(dir, JOURNAL_DIRNAME);
  appendOwnerOnlyLine(assistantJournalPath(dir), JSON.stringify(entry));
}

function decisionOf(base: DecisionBase, outcome: JournalOutcome, answer: AssistantAnswer | null, decidedBy: "assistant" | "operator"): JournalDecision {
  return {
    kind: "decision",
    requestId: base.request.id,
    sessionId: base.request.sessionId,
    project: base.request.project,
    class: base.request.class,
    outcome,
    answer,
    ruleMatched: base.ruleMatched,
    rightsVersion: base.rightsVersion,
    model: base.model,
    decidedBy,
    decidedAt: (base.now ?? (() => new Date()))().toISOString(),
  };
}

/** The assistant sent the request to the operator with its suggestion. Not an answer. */
export function journalEscalation(base: DecisionBase, dir?: string): JournalDecision {
  const entry = decisionOf(base, "escalated", null, "assistant");
  append(entry, dir);
  return entry;
}

/** The assistant gave up on a request: its deadline passed, or the send failed. The human legs carry on. */
export function journalDropped(base: DecisionBase & { note: string }, dir?: string): JournalDecision {
  const entry: JournalDecision = { ...decisionOf(base, "dropped", null, "assistant"), note: clean(base.note, NOTE_MAX) };
  append(entry, dir);
  return entry;
}

/** The request never reached the operator: the send, or the record of the post, failed. The human legs carry on. */
export function journalUndelivered(base: DecisionBase & { note: string }, dir?: string): JournalDecision {
  const entry: JournalDecision = { ...decisionOf(base, "undelivered", null, "assistant"), note: clean(base.note, NOTE_MAX) };
  append(entry, dir);
  return entry;
}

/**
 * The operator answered. The only writer of `decidedBy: "operator"`: the callback path calls it after
 * the allow-check, the pending check and the exactly-once resolution have all passed.
 */
export function journalOperatorAnswer(base: DecisionBase & { answer: AssistantAnswer; press: OperatorPress }, dir?: string): JournalDecision {
  const { press } = base;
  if (press.via === "telegram" ? !Number.isSafeInteger(press.fromId) || !Number.isSafeInteger(press.chatId) : press.via !== "desktop" && press.via !== "assistant-chat-confirmed") {
    throw new Error("an operator answer needs a verified press");
  }
  const choice = base.answer.decision === "allow" ? base.answer.choice : undefined;
  const answer: AssistantAnswer =
    base.answer.decision === "other"
      ? { decision: "other", text: clean(base.answer.text, ANSWER_TEXT_MAX) }
      : { decision: base.answer.decision, ...(choice === undefined ? {} : { choice }) };
  const entry: JournalDecision = { ...decisionOf(base, "answered", answer, "operator"), via: press.via };
  append(entry, dir);
  return entry;
}

/**
 * The assistant chat answered a request of a project session it drove (`project_request_answer`, owner decision
 * 2026-12-18). Never a floor class: request-answer.ts refuses those before anything is written.
 */
export function journalAssistantAnswer(base: DecisionBase & { answer: AssistantAnswer }, dir?: string): JournalDecision {
  const answer: AssistantAnswer = base.answer.decision === "other" ? { decision: "other", text: clean(base.answer.text, ANSWER_TEXT_MAX) } : { decision: base.answer.decision };
  const entry: JournalDecision = { ...decisionOf(base, "answered", answer, "assistant"), via: "assistant-chat" };
  append(entry, dir);
  return entry;
}

export interface JournalRead {
  entries: JournalEntry[];
  /** Lines that were not valid entries. Reported, never repaired: the journal is append-only. */
  malformed: number;
  /** Set when the file exists and could not be read at all. */
  unreadable?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown): JournalEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "revocation") {
    if (typeof value.requestId === "string" && typeof value.reason === "string" && typeof value.revokedAt === "string") {
      return { kind: "revocation", requestId: value.requestId, reason: value.reason, revokedAt: value.revokedAt };
    }
    return undefined;
  }
  if (value.kind !== "decision") return undefined;
  if (typeof value.requestId !== "string" || typeof value.sessionId !== "string" || typeof value.project !== "string") return undefined;
  if (!isRequestClass(value.class) || !(OUTCOMES as readonly string[]).includes(value.outcome as string)) return undefined;
  if (value.decidedBy !== "assistant" && value.decidedBy !== "operator") return undefined;
  if (typeof value.decidedAt !== "string") return undefined;
  return value as unknown as JournalDecision;
}

export function readJournal(dir?: string): JournalRead {
  const read = readTurnFile(assistantJournalPath(dir));
  if (!read.ok) {
    return isDefiniteAbsence(read.reason) ? { entries: [], malformed: 0 } : { entries: [], malformed: 0, unreadable: read.reason };
  }
  const entries: JournalEntry[] = [];
  let malformed = 0;
  for (const line of read.text.split("\n")) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    const entry = parseEntry(parsed);
    if (entry === undefined) malformed += 1;
    else entries.push(entry);
  }
  return { entries, malformed };
}

/** A decision as `listDecisions` shows it: the line, and whether a later revocation marks it revoked. */
export type DecisionView = JournalDecision & { revoked: boolean; revokedAt?: string; revokeReason?: string };

export function listDecisions(dir?: string, filter: { outcome?: JournalOutcome } = {}): DecisionView[] {
  const { entries } = readJournal(dir);
  const revocations = new Map<string, JournalRevocation>();
  for (const entry of entries) {
    if (entry.kind === "revocation" && !revocations.has(entry.requestId)) revocations.set(entry.requestId, entry);
  }
  const views: DecisionView[] = [];
  for (const entry of entries) {
    if (entry.kind !== "decision") continue;
    if (filter.outcome !== undefined && entry.outcome !== filter.outcome) continue;
    // A revocation marks the answer, not an escalation or a drop that carries the same request id.
    const revocation = entry.outcome === "answered" ? revocations.get(entry.requestId) : undefined;
    views.push(
      revocation === undefined
        ? { ...entry, revoked: false }
        : { ...entry, revoked: true, revokedAt: revocation.revokedAt, revokeReason: revocation.reason },
    );
  }
  return views;
}

export type RevokeResult =
  | { ok: true; revokedAt: string }
  | { ok: false; reason: "invalid-id" | "not-found" | "not-answered" | "already-revoked" | "write-failed" };

/**
 * Mark the answer to `requestId` revoked. Appends one revocation record; it does not undo the
 * session's answer (see the file header). A request that was only escalated or dropped has no answer
 * to revoke.
 */
export function revokeDecision(requestId: string, reason: string, dir?: string, now: () => Date = () => new Date()): RevokeResult {
  if (!isRequestId(requestId)) return { ok: false, reason: "invalid-id" };
  const views = listDecisions(dir).filter((view) => view.requestId === requestId);
  if (views.length === 0) return { ok: false, reason: "not-found" };
  const answered = views.filter((view) => view.outcome === "answered");
  if (answered.length === 0) return { ok: false, reason: "not-answered" };
  if (answered.some((view) => view.revoked)) return { ok: false, reason: "already-revoked" };
  const revokedAt = now().toISOString();
  const text = reason.trim();
  try {
    append({ kind: "revocation", requestId, reason: clean(text.length === 0 ? "revoked by the operator" : text, NOTE_MAX), revokedAt }, dir);
  } catch {
    return { ok: false, reason: "write-failed" };
  }
  return { ok: true, revokedAt };
}
