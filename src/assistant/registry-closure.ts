// The Telegram card's closing words, from the request registry (assistant v2 P2 slice 3; ADR-0001).
//
// A broker row a session posts with the request registry on (the default) carries `registryId`: the registry record of the owner's
// question the row is one projection of. The session's process settles that record (the broker still judges which
// answer wins for its rows); the record says where it was settled. With a linked record, the assistant process reads
// it here instead of guessing from the row's own resolution, so the card can never disagree with Desktop or the chat:
//
//   answered in Telegram / Keryx Desktop / the assistant chat / the Hub, closed without an answer, expired;
//   a permission says what the answer decided: allowed / denied in Keryx Desktop (slice 5).
//
// A late press on a record settled elsewhere is refused with a notice that names the state and the place (AV-2.4).
// The journal is read, never written, from here: the record is the session's, not the assistant's. The done cards'
// records (done-card.ts) are the assistant process's own, and close with the word of the answer: "Continued in Telegram".

import { fileRequestStore, RequestRegistry, type RequestDecision, type RequestRecord, type RequestStore } from "./request-registry";
import type { SessionClosure } from "./escalation";
import type { AssistantRequest, AssistantResolution } from "./types";

/**
 * How long after its row closed a record may still read `open`: the session writes the row's close and the record's
 * transition one after the other, and this process may read between the two. Past it the card falls back to the row.
 */
export const REGISTRY_SETTLE_GRACE_MS = 10_000;

/**
 * The record `request` is linked to, read from the journal now; undefined for an unlinked row or one not found. With
 * `registry` (one following the journal), its memory is refreshed from the journal's new lines and read; without, the
 * journal is loaded whole.
 */
export function linkedRecord(request: Pick<AssistantRequest, "registryId">, dir?: string, store?: RequestStore, registry?: RequestRegistry): RequestRecord | undefined {
  if (request.registryId === undefined) return undefined;
  try {
    if (registry !== undefined) {
      registry.refresh();
      return registry.get(request.registryId);
    }
    return RequestRegistry.load(store ?? fileRequestStore(dir)).registry.get(request.registryId);
  } catch {
    return undefined;
  }
}

/** A registry `where` as the card says it. */
export function placeName(where: string): string {
  switch (where) {
    case "telegram":
      return "Telegram";
    case "desktop":
      return "Keryx Desktop";
    case "assistant":
    case "assistant-chat":
      return "the assistant chat";
    case "hub":
      return "the Hub";
    case "deadline":
      return "its deadline";
    case "restart":
      return "a restart";
    case "session":
    case "project-session":
      return "the session";
    default:
      return "Keryx";
  }
}

/** ` (HH:MM UTC)` of an ISO time, or nothing when it does not read as one. */
function clock(at: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at) ? ` (${at.slice(11, 16)} UTC)` : "";
}

/** Where a record was settled, as a phrase after its state: "in Keryx Desktop", "at its deadline". */
export function placePhrase(where: string): string {
  if (where === "deadline") return "at its deadline";
  if (where === "restart") return "on a restart";
  return `in ${placeName(where)}`;
}

/** The assistant chat's own question is shown on its chat card in Desktop: settled there is "in the assistant chat". */
function shownWhere(record: RequestRecord, where: string): string {
  return record.source.kind === "assistant-chat" && where === "desktop" ? "assistant-chat" : where;
}

/** The verb of an answered record: what a permission decided, else "answered" (a question, or no decision recorded). */
function answeredVerb(decision: RequestDecision | undefined): "allowed" | "denied" | "answered" {
  return decision === "allow" ? "allowed" : decision === "deny" ? "denied" : "answered";
}

/** `answeredVerb` of a settled record. The records the assistant process opens itself (done-card.ts, limit-card.ts) name their answer: "continued", "stopped for today". */
function recordVerb(record: RequestRecord): string {
  const settled = record.history.at(-1);
  if ((record.source.kind === "telegram-escalation" || record.source.kind === "spend-limit") && settled?.reason !== undefined) return settled.reason;
  return answeredVerb(record.kind === "permission" ? settled?.decision : undefined);
}

function answeredLabel(where: string, verb: string): string {
  const word = `${verb[0]?.toUpperCase() ?? ""}${verb.slice(1)}`;
  return where === "telegram" || where === "desktop" || where === "assistant" || where === "assistant-chat" || where === "hub"
    ? `${word} in ${placeName(where)}`
    : `${word} in the app`;
}

/**
 * The card's final state for a settled record. `legacy` is what the row alone would have said: kept as the detail
 * where it names the same place, so the words owners already know stay. Undefined for an open record.
 */
export function registryClosure(record: RequestRecord, legacy?: SessionClosure): SessionClosure | undefined {
  const last = record.history.at(-1);
  if (record.state === "open" || last === undefined) return undefined;
  const settled = { ...last, where: shownWhere(record, last.where) };
  const place = placeName(settled.where);
  if (record.state === "answered") {
    const byChat = settled.where === "assistant" || settled.where === "assistant-chat";
    const verb = recordVerb(record);
    // The row's own words name the decision too ("allowed by you in Keryx Desktop"); they stand only where they agree
    // with the record, so a row answered one way never labels a record decided the other.
    const legacyAgrees = verb === "answered" || legacy?.closing.startsWith(verb) === true;
    const legacyFits =
      legacy?.label === "Answered" &&
      legacyAgrees &&
      ((settled.where === "desktop" && legacy.closing.endsWith("in Keryx Desktop")) || (byChat && /assistant/.test(legacy.closing)));
    const who = settled.by === "assistant" ? "the assistant" : settled.by === "owner" ? "you" : settled.by;
    return {
      label: answeredLabel(settled.where, verb),
      closing: legacyFits ? legacy.closing : `${verb} by ${who} in ${place}`,
      notice: `Already ${verb} in ${place}.`,
    };
  }
  if (record.state === "expired") {
    return { label: "Expired", closing: settled.reason ?? "no answer before the deadline", notice: "This request has expired." };
  }
  const closing = last.where === "desktop" ? "closed in Keryx Desktop without an answer" : settled.reason ?? `closed in ${place} without an answer`;
  return { label: "Closed without an answer", closing, notice: "Already closed without an answer." };
}

/** What a press on a record settled elsewhere is told: the state, the place and the time; nothing was delivered. */
export function lateAnswerNotice(record: RequestRecord): string {
  const settled = record.history.at(-1);
  if (settled === undefined || record.state === "open") return "This request is still open.";
  const state = record.state === "answered" ? recordVerb(record) : record.state;
  return `Already ${state} ${placePhrase(shownWhere(record, settled.where))}${clock(settled.at)}. Your answer was not delivered.`;
}

export type LinkedClosure =
  | { readonly kind: "settled"; readonly record: RequestRecord; readonly closure: SessionClosure }
  /** The row closed but its record still reads open, within the grace: ask again on the next pass. */
  | { readonly kind: "wait" };

/**
 * The closing of a row whose broker status is no longer pending, from its linked record. Undefined when the row is
 * not linked, its record cannot be read, or the record is still open past the grace: the row's own words then stand.
 */
export function linkedClosure(
  request: Pick<AssistantRequest, "registryId">,
  resolution: AssistantResolution | undefined,
  legacy: SessionClosure,
  input: { readonly dir?: string; readonly now: number; readonly store?: RequestStore; readonly registry?: RequestRegistry },
): LinkedClosure | undefined {
  const record = linkedRecord(request, input.dir, input.store, input.registry);
  if (record === undefined) return undefined;
  const closure = registryClosure(record, legacy);
  if (closure !== undefined) return { kind: "settled", record, closure };
  const closedAt = resolution?.at === undefined ? Number.NaN : Date.parse(resolution.at);
  return Number.isFinite(closedAt) && input.now - closedAt < REGISTRY_SETTLE_GRACE_MS ? { kind: "wait" } : undefined;
}
