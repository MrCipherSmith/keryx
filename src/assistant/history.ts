// What the assistant relayed and how each request ended, for `keryx assistant history` and the Desktop.
//
// One entry per request, built from the decision journal (journal/decisions.jsonl). The journal holds no
// command text, so the request is read from its inbox row; a row that is gone leaves the entry without it.
// Read-only, and the same redaction as the other views: no secret, no Telegram user id.

import { redactSensitiveLines } from "../security/service";
import { markHidden, plainSpaces } from "./escalation";
import { listDecisions, type DecisionView } from "./journal";
import { projectName, readableArgs } from "./naming";
import { readRequest, readResolution } from "./store";
import { ANSWERED_IN_CHAT_REASON, CLOSED_UNANSWERED_REASON, isAssistantChatRequest, SETTLED_BY_SESSION_REASON, type AssistantRequest, type AssistantResolution } from "./types";

export const HISTORY_LIMIT = 40;
/** The Desktop reads at most 64 KiB of the verb's output; older entries are left out past this. */
const HISTORY_BYTES_MAX = 60_000;
const TEXT_MAX = 200;

export type HistoryOutcome = "waiting" | "allowed" | "denied" | "dismissed" | "answered" | "settled" | "expired" | "undelivered" | "closed";

export interface HistoryEntry {
  id: string;
  /** When the request reached its state: the latest journal line's time. */
  at: string;
  /** The project's folder name; "Assistant chat" for the assistant's own chat. */
  project: string;
  projectPath: string;
  /** The session title, or null when the session had none. */
  session: string | null;
  /** The command, question or path asked about; the tool name when there is nothing else. */
  what: string;
  tool: string;
  outcome: HistoryOutcome;
  /** "you" when the operator answered through the assistant, "assistant" when the assistant chat answered it; null otherwise. */
  answeredBy: "you" | "assistant" | null;
  /** Where it was answered; null when nobody answered. */
  via: "Telegram" | "Keryx Desktop" | "assistant chat" | "session" | null;
  /** The operator's own words, for an Other answer. */
  answerText: string | null;
  revoked: boolean;
}

export interface HistoryView {
  /** Newest first. */
  entries: HistoryEntry[];
}

function clean(text: string): string {
  const flat = markHidden(redactSensitiveLines(plainSpaces(text))).replace(/\s+/g, " ").trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1)}…` : flat;
}

type Ending = Pick<HistoryEntry, "outcome" | "answeredBy" | "via" | "answerText">;

const UNANSWERED = { answeredBy: null, via: null, answerText: null };

/** How the request stands: the operator's journalled answer, else what closed its row, else the journal's line. */
function endingOf(decision: DecisionView, request: AssistantRequest | undefined, resolution: AssistantResolution | undefined): Ending {
  if (decision.outcome === "answered" && decision.answer !== null) {
    const answer = decision.answer;
    const outcome: HistoryOutcome = answer.decision === "allow" ? "allowed" : answer.decision === "other" ? "answered" : request?.kind === "ask" ? "dismissed" : "denied";
    const answerText = answer.decision === "other" ? clean(answer.text) : null;
    if (decision.decidedBy === "assistant") return { outcome, answeredBy: "assistant", via: "assistant chat", answerText };
    const via = decision.via === "desktop" ? "Keryx Desktop" : decision.via === "assistant-chat-confirmed" ? "assistant chat" : "Telegram";
    return { outcome, answeredBy: "you", via, answerText };
  }
  if (decision.outcome === "undelivered") return { outcome: "undelivered", ...UNANSWERED };
  const reason = resolution?.reason;
  if (reason === ANSWERED_IN_CHAT_REASON) return { outcome: "settled", answeredBy: null, via: "assistant chat", answerText: null };
  if (reason === CLOSED_UNANSWERED_REASON) return { outcome: "closed", ...UNANSWERED };
  if (reason === SETTLED_BY_SESSION_REASON) return { outcome: "settled", answeredBy: null, via: "session", answerText: null };
  if (reason?.startsWith("deadline") === true) return { outcome: "expired", ...UNANSWERED };
  if (resolution === undefined && decision.outcome === "escalated" && request !== undefined) return { outcome: "waiting", ...UNANSWERED };
  return { outcome: "closed", ...UNANSWERED };
}

export function buildHistoryView(dir?: string, limit: number = HISTORY_LIMIT): HistoryView {
  // The journal is in write order, so the last line of a request is its latest state; an operator answer wins.
  const latest = new Map<string, DecisionView>();
  for (const decision of listDecisions(dir)) {
    if (latest.get(decision.requestId)?.outcome === "answered") continue;
    latest.delete(decision.requestId);
    latest.set(decision.requestId, decision);
  }
  const newest = [...latest.values()].reverse().slice(0, limit);
  let bytes = 0;
  const entries = newest.map((decision): HistoryEntry => {
      const read = readRequest(decision.requestId, dir);
      const request = read.ok ? read.request : undefined;
      const state = readResolution(decision.requestId, dir);
      const resolution = state.state === "resolved" ? state.resolution : undefined;
      const what = request === undefined ? "(the request is no longer stored)" : readableArgs(request.args).main || request.tool;
      const session = request?.sessionName?.trim() ?? "";
      return {
        id: decision.requestId,
        at: decision.decidedAt,
        project: request !== undefined && isAssistantChatRequest(request) ? "Assistant chat" : clean(projectName(decision.project)),
        projectPath: clean(decision.project),
        session: session.length === 0 ? null : clean(session),
        what: clean(what),
        tool: clean(request?.tool ?? "unknown"),
        ...endingOf(decision, request, resolution),
      revoked: decision.revoked,
    };
  });
  return { entries: entries.filter((entry) => (bytes += Buffer.byteLength(JSON.stringify(entry), "utf8") + 1) <= HISTORY_BYTES_MAX) };
}

/** Plain text of the history, one request per line, newest first. */
export function renderHistoryText(view: HistoryView): string {
  if (view.entries.length === 0) return "No relayed requests yet.\n";
  return `${view.entries
    .map((entry) => {
      const by = entry.via === null ? "" : entry.answeredBy === null ? ` (${entry.via})` : ` by ${entry.answeredBy} in ${entry.via}`;
      return `${entry.at}  ${entry.project}  ${entry.what}  ${entry.outcome}${by}${entry.revoked ? "  revoked" : ""}`;
    })
    .join("\n")}\n`;
}
