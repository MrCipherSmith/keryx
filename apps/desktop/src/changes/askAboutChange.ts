// Ask about a change (spec §5.3, §5.4; PRD R6): builds the change-context block and decides how a question is sent.
// Pure, no React. Wiring into the view is separate; `routeAsk` calls injected senders only.
import { MAX_SIDE_QUESTION_LENGTH } from "../../../../src/acp/side-question-contract";
import { WORKTREE, type BaseKind } from "./types";

export type ChangeSide = "old" | "new";

export interface ChangeContextBase {
  kind: BaseKind;
  fromRev: string;
  toRev: string;
  /** Pull request number, shown for `pr` when known. */
  prNumber?: number;
}

export interface ChangeContextInput {
  path: string;
  startLine: number;
  endLine: number;
  side: ChangeSide;
  base: ChangeContextBase;
}

export const CHANGE_CONTEXT_MARKER = "Change context:";
export const EXCERPT_LABEL = "excerpt from diff";
export const ASK_NEW_TURN_LABEL = "Ask (new turn)";
export const TRUNCATION_MARK = "\n… (excerpt truncated)";

const shortRev = (rev: string): string => (rev.length > 7 ? rev.slice(0, 7) : rev);
const revLabel = (rev: string): string => (rev === WORKTREE ? "working tree" : shortRev(rev));

/** `local (HEAD → working tree)`, `branch (merge-base 1a2b3c4 → working tree)`, `pr #12 (merge-base … → head 9f8e7d6)`. */
export function formatBase(base: ChangeContextBase): string {
  const to = base.kind === "pr" && base.toRev !== WORKTREE ? `head ${shortRev(base.toRev)}` : revLabel(base.toRev);
  if (base.kind === "local") return `local (${revLabel(base.fromRev)} → ${to})`;
  const name = base.kind === "pr" && base.prNumber !== undefined ? `pr #${base.prNumber}` : base.kind;
  return `${name} (merge-base ${shortRev(base.fromRev)} → ${to})`;
}

export function buildChangeContext(input: ChangeContextInput): string {
  const { path, startLine, endLine, side, base } = input;
  const lo = Math.min(startLine, endLine);
  const hi = Math.max(startLine, endLine);
  const range = lo === hi ? `${lo}` : `${lo}-${hi}`;
  return [
    CHANGE_CONTEXT_MARKER,
    `- path: ${path}`,
    `- lines: ${range} (${side} side)`,
    `- base: ${formatBase(base)}`,
  ].join("\n");
}

export type AskPlan =
  | { kind: "side"; text: string }
  | { kind: "prompt"; text: string; label: typeof ASK_NEW_TURN_LABEL }
  | { kind: "disabled"; reason: string };

export interface PlanAskInput {
  question: string;
  context: string;
  excerpt?: string;
  turnRunning: boolean;
  maxLength?: number;
}

function fenceFor(excerpt: string): string {
  let fence = "```";
  while (excerpt.includes(fence)) fence += "`";
  return fence;
}

export function planAsk(input: PlanAskInput): AskPlan {
  const { question, context, excerpt, turnRunning, maxLength = MAX_SIDE_QUESTION_LENGTH } = input;
  const head = `${question}\n\n${context}`;
  if (!turnRunning) return { kind: "prompt", text: head, label: ASK_NEW_TURN_LABEL };
  if (head.length > maxLength) {
    return {
      kind: "disabled",
      reason: `The question with its change context is ${head.length} characters; a side question is limited to ${maxLength}. Shorten the question or select fewer lines.`,
    };
  }
  const body = excerpt?.replace(/\n+$/, "") ?? "";
  if (!body.trim()) return { kind: "side", text: head };

  const wrap = (code: string): string => {
    const fence = fenceFor(code);
    return `${head}\n\n${fence}${EXCERPT_LABEL}\n${code}\n${fence}`;
  };
  let text = wrap(body);
  if (text.length <= maxLength) return { kind: "side", text };

  // The excerpt is shortened first; the question and context stay whole.
  let room = maxLength - wrap("").length - TRUNCATION_MARK.length;
  while (room > 0) {
    text = wrap(body.slice(0, room) + TRUNCATION_MARK);
    if (text.length <= maxLength) return { kind: "side", text };
    room -= text.length - maxLength; // a longer fence for backtick-heavy code can add a few characters
  }
  return { kind: "side", text: head };
}

export interface AskDeps {
  /** Sends `_keryx/side_question`; returns whether it was accepted. */
  sendSideQuestion: (text: string) => boolean | Promise<boolean>;
  /** Sends a plain `session/prompt` (a new turn); returns whether it was accepted. */
  sendPrompt: (text: string) => boolean | Promise<boolean>;
}

/** Sends a planned ask through the matching injected sender. A disabled plan sends nothing and returns false. */
export async function routeAsk(plan: AskPlan, deps: AskDeps): Promise<boolean> {
  if (plan.kind === "side") return deps.sendSideQuestion(plan.text);
  if (plan.kind === "prompt") return deps.sendPrompt(plan.text);
  return false;
}
