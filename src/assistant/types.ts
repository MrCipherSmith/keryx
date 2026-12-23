// Data contracts of the operator assistant (flow 540, task T5, specification sections 3.1 and 6).
//
// Types and constants only: nothing here reads or writes a file. The request classes are the
// specification's, and the floor is the subset an `answer` right can never open (R8). A class this
// module does not name cannot be placed, so the classifier (A1.2) must return `unknown`, which sits
// in the floor. That is the fail-closed default: a request nobody can classify is never answered by
// the assistant.

import type { CardChoice } from "../lib/operator-card";

/** The request classes of specification section 3.1, in table order. */
export const REQUEST_CLASSES = [
  "read-only-tool",
  "project-write",
  "project-shell",
  "question-clarify",
  "review-confirm",
  "agent-launch-unbounded",
  "publish",
  "destructive",
  "escalated-by-permission-layer",
  "self-request",
  "unknown",
] as const;

export type RequestClass = (typeof REQUEST_CLASSES)[number];

/** Classes that accept only `never` or `suggest-only` in a rights file. `unknown` is in the floor. */
export const FLOOR_CLASSES: readonly RequestClass[] = [
  "agent-launch-unbounded",
  "publish",
  "destructive",
  "escalated-by-permission-layer",
  "self-request",
  "unknown",
];

export function isRequestClass(value: unknown): value is RequestClass {
  return typeof value === "string" && (REQUEST_CLASSES as readonly string[]).includes(value);
}

export function isFloorClass(value: RequestClass): boolean {
  return FLOOR_CLASSES.includes(value);
}

/**
 * Who raised a request when it is not an ordinary opted-in session (flow 541, R22). `assistant-chat` is the
 * assistant's own chat session: its approvals are relayed to the operator verbatim and are never answered
 * by the assistant, because the asker is the assistant itself (the R8 floor class `self-request`).
 */
export const ASSISTANT_ASKERS = ["assistant-chat"] as const;
export type AssistantAsker = (typeof ASSISTANT_ASKERS)[number];
export const ASSISTANT_CHAT_ASKER: AssistantAsker = "assistant-chat";

export function isAssistantAsker(value: unknown): value is AssistantAsker {
  return typeof value === "string" && (ASSISTANT_ASKERS as readonly string[]).includes(value);
}

/** The row was raised by the assistant's own chat session. */
export function isAssistantChatRequest(request: Pick<AssistantRequest, "asker">): boolean {
  return request.asker === ASSISTANT_CHAT_ASKER;
}

/**
 * Why the session side closed a row it no longer waits for (the `reason` of a `dropped` resolution). An
 * answer given in the assistant chat is `answered-in-chat`; any other settlement is `settled-by-session`.
 * Neither carries an allow or a deny.
 */
export const ANSWERED_IN_CHAT_REASON = "answered-in-chat";
export const SETTLED_BY_SESSION_REASON = "settled-by-session";
/** The session closed the row after Keryx Desktop's own card ended with no answer (declined, timed out, turn ended). */
export const CLOSED_UNANSWERED_REASON = "closed-unanswered";

/**
 * The `reason` of an `answered` resolution written outside Telegram (src/assistant/request-answer.ts): the operator
 * answered from Keryx Desktop's Status panel (`decidedBy: "operator"`), or the assistant chat answered a request of a
 * project session it drove (`decidedBy: "assistant"`). Telegram's own answers carry `telegram`.
 */
export const ANSWERED_IN_DESKTOP_REASON = "desktop";
export const ANSWERED_BY_ASSISTANT_REASON = "assistant-chat";
/**
 * The `reason` of an operator answer the assistant chat relayed and the operator confirmed on the chat's approval card
 * (`project_request_answer` on a request the assistant may not answer itself): `decidedBy: "operator"`.
 */
export const ANSWERED_CONFIRMED_IN_CHAT_REASON = "assistant-chat-confirmed";
/** The most of a permission request's arguments a row carries; a row at this length was cut (src/acp/assistant-leg.ts). */
export const REQUEST_ARGS_MAX = 16_000;

/** The state of one request row. `pending` is derived (no resolution file), the rest are stored. */
export const REQUEST_STATUSES = ["pending", "answered", "escalated", "dropped", "undelivered"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type ResolvedStatus = Exclude<RequestStatus, "pending">;

// What an `apply_patch` call changes (diff-summary.ts). Kept here because Keryx Desktop compiles this file, and it may
// not pull that module in.

export type DiffAction = "create" | "modify" | "delete" | "rename" | "copy";

export interface DiffFile {
  readonly action: DiffAction;
  readonly path: string;
  /** The file a rename or copy started from. */
  readonly from?: string;
  readonly added: number;
  readonly removed: number;
  readonly binary?: true;
  /** The file mode the patch sets, when it is not that of an ordinary file. */
  readonly mode?: string;
}

export interface EditSummary {
  /** At most `FILES_MAX` (diff-summary.ts) of `total`. Empty when the patch names no file for certain. */
  readonly files: readonly DiffFile[];
  readonly total: number;
  readonly added: number;
  readonly removed: number;
  /** Lines of the whole patch. */
  readonly lines: number;
  /** The first hunk, cut to `HUNK_LINES_MAX` lines. Absent when the patch changes no text. */
  readonly hunk?: { readonly path: string; readonly text: string };
  /** The call's arguments besides the patch, one line each. */
  readonly other: string;
  /** Every file the patch touches is in `files` with its whole path, and `other` is whole. */
  readonly complete: boolean;
  /** The request holds hidden or direction-changing characters, also where it is not shown. */
  readonly hidden: boolean;
  /** A timestamp follows a file name in the patch, so git may create or delete that file: `complete` is false. */
  readonly timestamp?: true;
}

/**
 * One request an opted-in session hands to the assistant (specification section 6).
 * `id` is at most 40 bytes so `ast:<verb>:<id>` fits a 64 byte Telegram callback.
 */
export interface AssistantRequest {
  id: string;
  sessionId: string;
  project: string;
  class: RequestClass;
  kind: string;
  tool: string;
  args: unknown;
  reason: string;
  raisedAt: string;
  sessionStateRef: string;
  /** Session name for display only; never an input to a decision. */
  sessionName?: string;
  /** What the session's current turn was asked to do, redacted and clipped; for display only, never an input to a decision. */
  sessionTask?: string;
  /** Absent for an ordinary session. `assistant-chat` puts the row in the floor whatever its stored class. */
  asker?: AssistantAsker;
  /**
   * Set on a permission request of work that began with a message from outside (work-origin.ts), and on a request raised
   * again after the session refused the assistant chat's answer to it (assistant-leg.ts `relay`): only the
   * operator answers it, so its card and buttons stay live for them. Absent otherwise.
   */
  operatorOnly?: true;
  /**
   * The request belongs to work the owner asked the assistant for with their own Telegram message (work-origin.ts
   * `assistant`): what risks nothing the assistant answers itself, before the owner is shown a card (assistant-hold.ts).
   */
  ownerAsked?: true;
  /** What the call risks, as a verb phrase ("deletes files"): the reason only the operator answers it (owner-risk.ts). */
  ownerRisk?: string;
  /**
   * How long the asking session waits, in ms, stamped when it asks (review r2 F-020). The assistant posts and
   * answers the row under the shorter of this and the deadline config.json holds now, so a deadline raised between
   * the ask and the post never answers a row its session already gave up on. Absent on rows written before it.
   */
  deadlineMs?: number;
  /**
   * The process that waits for the answer, stamped when it asks. Once it is gone nobody can use an answer, and the
   * assistant closes the row. Absent on rows written before it.
   */
  askerPid?: number;
  /**
   * The request registry record (ADR-0001) this row is one projection of, stamped by a session that runs with
   * the request registry on (the default). The row stays the broker's to resolve; the record says where the owner's question was
   * settled, so the Telegram card and a late press read it (`registry-closure.ts`). Absent otherwise.
   */
  registryId?: string;
  /**
   * What an `apply_patch` call changes, read by its session from the whole patch and redacted, when `args` had to be
   * cut (diff-summary.ts). For display and for whether the card may offer Approve. Absent otherwise.
   */
  edit?: EditSummary;
  /**
   * The card's second yes (`ApprovalMeta.cardChoice`): what is allowed plus one more thing the card names. Its button
   * is offered only where Allow is. Absent on a card with one yes.
   */
  cardChoice?: CardChoice;
  /**
   * The call was made after content from outside entered the turn (`ApprovalMeta.untrustedOrigin`): the message warns
   * the operator, as the app's card does.
   */
  untrustedOrigin?: true;
}


/** The shape of a registry id a row may carry: a UUID, or any short id of letters, digits and dashes. */
export const REGISTRY_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** The deadline a row is judged by: the shorter of the one its session waits with (when stamped) and `liveMs`. */
export function rowDeadlineMs(request: Pick<AssistantRequest, "deadlineMs">, liveMs: number): number {
  return request.deadlineMs === undefined ? liveMs : Math.min(request.deadlineMs, liveMs);
}

/** `choice`: an allow given with the card's second button (`AssistantRequest.cardChoice`), never with a deny. */
export type AssistantAnswer = { decision: "allow" | "deny"; choice?: string } | { decision: "other"; text: string };

/**
 * What closes a row. Written once, `O_EXCL`. A row resolved as `escalated`, `dropped` or
 * `undelivered` is handed back to the human legs of the session: it carries no allow and no deny.
 */
export interface AssistantResolution {
  status: ResolvedStatus;
  answer?: AssistantAnswer;
  decidedBy?: "assistant" | "operator";
  reason?: string;
  /** ISO time; set by the broker when absent. */
  at?: string;
}

/** The audit record of specification section 6. Written by the journal (A1.6), declared here. */
export interface AssistantDecision {
  requestId: string;
  /** `undelivered`: the request never reached the operator (a send or record failure); a deadline is `dropped`. */
  outcome: "answered" | "escalated" | "dropped" | "undelivered";
  answer: AssistantAnswer | null;
  ruleMatched: string | null;
  rightsVersion: number | null;
  model: string | null;
  decidedBy: "assistant" | "operator";
  decidedAt: string;
}

export type AssistantTier = "light" | "standard";
export const ASSISTANT_TIERS: readonly AssistantTier[] = ["light", "standard"];

/** The parts of the assistant the operator turns on and off (switches.ts). */
export const ASSISTANT_SWITCHES = ["addressBook", "service", "capabilities", "doneCard", "approvalCard"] as const;
export type AssistantSwitch = (typeof ASSISTANT_SWITCHES)[number];
export type AssistantSwitches = Record<AssistantSwitch, boolean>;

/** `config.json`. Holds a tier name, never a model id (AC2). */
export interface AssistantConfig {
  /**
   * Whether desktop app sessions (`keryx acp --profile shell`) hand their permission requests and questions to the
   * assistant, which posts them to Telegram. Default true; nothing is sent unless the relay can reach the operator.
   */
  relayDesktopSessions: boolean;
  /** Read once per process: a change applies at the next start (switches.ts). */
  switches: AssistantSwitches;
  telegram: {
    /** Topic name; null means the default `<host> assistant`, derived at send time. */
    topicName: string | null;
    /** The supergroup (forum) the assistant's topic lives in. Absent: Telegram stays idle (T7). */
    chatId?: number;
    /** Telegram user ids whose button presses and replies count. Absent or empty: nobody is allowed. */
    allowedUserIds?: number[];
  };
  /** The daily digest (digest-clock.ts): whether it goes out, and when, as local `HH:MM`. */
  digest: { enabled: boolean; time: string };
  /** Seconds a session waits for the assistant before falling back to its human legs. */
  deadlineSeconds: number;
  breaker: {
    /** Consecutive failures that trip the breaker. */
    consecutive: number;
    /** Requests inside one window that count as a flood. */
    flood: number;
  };
  tiers: {
    /** Cheap first pass over a request. */
    triage: AssistantTier;
    /** Judgement pass on what triage could not settle. */
    judgement: AssistantTier;
  };
  /**
   * The provider and model of the assistant's own chat session (`keryx acp --profile assistant`), chosen in
   * Settings → Assistant (flow 541, review r1 F-064). Null: not chosen. Never used by the request decider, whose
   * model comes from `tiers` on every call (AC2 of flow 540).
   */
  chat: {
    provider: string | null;
    model: string | null;
  };
}
