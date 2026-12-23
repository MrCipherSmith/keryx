// A permission request of a Desktop session, or of a child agent of it, as a question in the session's hub topic.
//
// The rules are the assistant's card rules, read from the same code: the request is classified as its row would be
// (`approvalRow`, `effectiveClass`), a request its inbox would refuse for a secret never leaves, what is shown is what its
// card shows (`shownRequest`), and Allow is offered only for a request shown whole and without hidden characters. On top
// of that the topic never decides what only the Desktop operator may: those requests stay in Desktop, and the topic says
// that one waits and why, never what it holds. What a call does is read by the owner's risk judgement
// (`assistant/owner-risk.ts`), which knows common forms of a command; what it cannot read stays in Desktop too.
//
// The answer is one Allow or one Deny. Nothing here offers "Always".

import { effectiveClass } from "../assistant/answer-provider";
import { holdsSecret } from "../assistant/broker";
import { shownRequest, wantText } from "../assistant/escalation";
import { callStaysInDesktop, type DesktopOnlyKind } from "../assistant/owner-risk";
import type { RequestClass } from "../assistant/types";
import { MAX_APPROVAL_PROMPT_CHARS } from "../remote/protocol";
import { redactSensitiveLines } from "../security/service";
import { approvalRow, type ApprovalLegContext } from "./assistant-leg";
import type { AcpPermissionOption } from "./protocol";

export interface TopicCard {
  readonly prompt: string;
  /** The request could not be shown whole: only Deny is offered. */
  readonly denyOnly: boolean;
}

/** `desktop`: the request is answered only there; the sentence says why. */
export type TopicApproval = ({ readonly kind: "card" } & TopicCard) | { readonly kind: "desktop"; readonly why: string };

export interface TopicApprovalInput {
  readonly context: ApprovalLegContext;
  readonly options: readonly AcpPermissionOption[];
  /** The child agent that asks, by name. */
  readonly child?: string | undefined;
}

/** The classes only the Desktop operator decides. A command after outside text is not one: its card carries a warning. */
const DESKTOP_ONLY: Partial<Record<RequestClass, string>> = {
  destructive: "It can delete or overwrite data.",
  publish: "It publishes outside this machine.",
  "agent-launch-unbounded": "It starts another agent.",
  "escalated-by-permission-layer": "It needs a confirmation that only Desktop has.",
  "self-request": "It is the assistant's own request.",
};

const DESKTOP_ONLY_CALL: Readonly<Record<DesktopOnlyKind, string>> = {
  credentials: "It touches credentials.",
  destroys: "It can delete or overwrite data.",
  publish: "It publishes outside this machine.",
  agent: "It starts another agent.",
  decision: "It changes Keryx's own settings or takes a decision that is yours.",
  unreadable: "Keryx cannot tell what it runs.",
};

function commandIn(input: string): string | undefined {
  try {
    const command = (JSON.parse(input) as { command?: unknown } | null)?.command;
    return typeof command === "string" ? command : undefined;
  } catch {
    return undefined;
  }
}

const desktop = (why: string): TopicApproval => ({ kind: "desktop", why });

export function topicApproval({ context, options, child }: TopicApprovalInput): TopicApproval {
  const { untrustedOrigin, ...meta } = context.meta ?? { fingerprint: "", destructive: false };
  if (meta.credentials === true || meta.risk === "credential") return desktop("It touches credentials.");
  // Outside text before a call is a warning on the card, not a reason to keep it in Desktop: a child's every request has it.
  const row = approvalRow({ ...context, meta });
  // The row holds the call's JSON; a command is judged by its own text, whatever the gate said of it.
  const command = context.tool === "shell_exec" ? commandIn(context.input) : undefined;
  const why = DESKTOP_ONLY[effectiveClass(command === undefined ? row : { ...row, args: command })];
  if (why !== undefined) return desktop(why);
  const kept = callStaysInDesktop({ tool: context.tool, kind: row.kind, input: context.input }, { root: context.project });
  if (kept !== undefined) return desktop(DESKTOP_ONLY_CALL[kept]);
  if (!(["allow_once", "reject_once"] as const).every((kind) => options.some((option) => option.kind === kind))) {
    return desktop("It has no one-time answer.");
  }
  const shown = shownRequest(row);
  if (holdsSecret(row) || shown.redacted) return desktop("It may hold a secret.");

  const who = child !== undefined ? `${child}, a child agent,` : meta.subagent === true ? "A subagent" : "The session";
  const want = wantText(row);
  const head = [
    `${who} ${want.charAt(0).toLowerCase()}${want.slice(1)}.`,
    ...(untrustedOrigin === true ? ["It follows text from outside (a page, a tool or a child agent). Check it with care."] : []),
  ];
  const whole = [
    ...head,
    // The request's own text comes last and its other arguments are marked line by line, so neither can draw a line of keryx's.
    ...(shown.rest === "" ? [] : ["Other arguments:", ...shown.rest.split("\n").map((line) => `| ${line}`)]),
    "",
    shown.main === "" ? row.tool : shown.main,
  ].join("\n");
  if (shown.whole && !shown.hidden && whole.length <= MAX_APPROVAL_PROMPT_CHARS) return card(whole, false);
  return card([
    ...head,
    shown.hidden
      ? "It holds hidden characters, shown as ⟦U+…⟧, so only Deny is offered here. To allow it, read it in Keryx Desktop."
      : "It is too long to show whole, so only Deny is offered here. To allow it, read it in Keryx Desktop.",
    "",
    shown.excerpt,
  ].join("\n"), true);
}

/** Serve redacts what it posts. A text that would change there is not the text this side judged, so it stays in Desktop. */
function card(prompt: string, denyOnly: boolean): TopicApproval {
  return redactSensitiveLines(prompt) === prompt ? { kind: "card", prompt, denyOnly } : desktop("It may hold a secret.");
}
