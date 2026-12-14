// The deterministic decide step (flow 540, task T6, plan A1.3 and the A1 part of A2.1, R7).
//
// `decide(request, rights, proposal)` returns an action, and in this phase the action is ALWAYS
// `escalate`. The model's proposal is untrusted input to this function:
//
//   - it can fill `suggestion` (a verdict word and a short reason, both display text for the operator),
//   - it can never change `action`, never change `reason`, and never decide whether the model is asked.
//
// The order is fixed in code and holds for every proposal value, including a hostile one (a test walks
// a set of them): a floor class escalates with `floor-class`; a `never` right escalates with
// `rights-never`; everything else escalates with `suggest-only` and carries the suggestion. Neither of
// the first two carries a suggestion, so the model is not even asked for them (answer-provider.ts).
//
// The `answer` arm of the action union does not exist here. A2 adds it, and adds it in this function, so
// the only place that can decide to answer stays this one.

import { effectiveRight, type Rights } from "./rights";
import { isFloorClass, type AssistantRequest } from "./types";

/** What the model is asked to produce. Untrusted: parsed and clamped before use. */
export interface ModelProposal {
  answer?: "allow" | "deny" | "unsure";
  reason?: string;
  confidence?: number;
}

export interface AssistantSuggestion {
  /** A word for the operator to read. It is not an answer and nothing acts on it. */
  verdict: "allow" | "deny" | "unsure";
  reason: string;
}

export type EscalateReason = "floor-class" | "rights-never" | "suggest-only";

export interface PolicyDecision {
  action: "escalate";
  reason: EscalateReason;
  suggestion?: AssistantSuggestion;
}

/** Longest suggestion reason shown to the operator. */
export const SUGGESTION_MAX_CHARS = 400;
const MAX_PROPOSAL_TEXT = 20_000;

/** Drop escape sequences and control characters (the operator's chat must not render a model's terminal codes). */
function stripControl(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x1b) {
      // ESC [ params intermediates final: skip the whole sequence.
      i += 1;
      if (value[i] === "[") {
        i += 1;
        while (i < value.length && value.charCodeAt(i) >= 0x20 && value.charCodeAt(i) <= 0x3f) i += 1;
      }
      continue;
    }
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) continue;
    out += value[i];
  }
  return out;
}

function cleanReason(value: string): string {
  const cleaned = stripControl(value).replace(/\s+/g, " ").trim();
  return cleaned.length > SUGGESTION_MAX_CHARS ? `${cleaned.slice(0, SUGGESTION_MAX_CHARS - 1)}\u2026` : cleaned;
}

function suggestionOf(proposal: ModelProposal | undefined): AssistantSuggestion | undefined {
  if (proposal === undefined || typeof proposal !== "object" || proposal === null) return undefined;
  const verdict = proposal.answer;
  if (verdict !== "allow" && verdict !== "deny" && verdict !== "unsure") return undefined;
  if (typeof proposal.reason !== "string") return undefined;
  const reason = cleanReason(proposal.reason);
  return reason.length === 0 ? undefined : { verdict, reason };
}

/**
 * The decision for one request. Pure. See the file header: no proposal value changes the action.
 * The request's own `class` is what is judged; callers that do not trust the session's class pass a
 * request whose `class` is already the stricter one (answer-provider.ts does).
 */
export function decide(request: AssistantRequest, rights: Rights, proposal?: ModelProposal): PolicyDecision {
  if (isFloorClass(request.class)) return { action: "escalate", reason: "floor-class" };
  if (effectiveRight(rights, request.class, request.project) === "never") return { action: "escalate", reason: "rights-never" };
  const suggestion = suggestionOf(proposal);
  return suggestion === undefined ? { action: "escalate", reason: "suggest-only" } : { action: "escalate", reason: "suggest-only", suggestion };
}

/** Pull a proposal out of the model's text: a JSON object, bare, in a code fence, or inside prose. Never throws. */
export function parseProposal(text: string): ModelProposal | undefined {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_PROPOSAL_TEXT) return undefined;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const proposal: ModelProposal = {};
  if (record.answer === "allow" || record.answer === "deny" || record.answer === "unsure") proposal.answer = record.answer;
  if (typeof record.reason === "string") proposal.reason = record.reason;
  if (typeof record.confidence === "number" && Number.isFinite(record.confidence)) proposal.confidence = record.confidence;
  return proposal;
}
