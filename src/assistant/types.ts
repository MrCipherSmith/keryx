// Data contracts of the operator assistant (flow 540, task T5, specification sections 3.1 and 6).
//
// Types and constants only: nothing here reads or writes a file. The request classes are the
// specification's, and the floor is the subset an `answer` right can never open (R8). A class this
// module does not name cannot be placed, so the classifier (A1.2) must return `unknown`, which sits
// in the floor. That is the fail-closed default: a request nobody can classify is never answered by
// the assistant.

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

/** The state of one request row. `pending` is derived (no resolution file), the rest are stored. */
export const REQUEST_STATUSES = ["pending", "answered", "escalated", "dropped", "undelivered"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type ResolvedStatus = Exclude<RequestStatus, "pending">;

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
}

export type AssistantAnswer = { decision: "allow" | "deny" } | { decision: "other"; text: string };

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

/** `config.json`. Holds a tier name, never a model id (AC2). */
export interface AssistantConfig {
  telegram: {
    /** Topic name; null means the default `<host> assistant`, derived at send time. */
    topicName: string | null;
    /** The supergroup (forum) the assistant's topic lives in. Absent: Telegram stays idle (T7). */
    chatId?: number;
    /** Telegram user ids whose button presses and replies count. Absent or empty: nobody is allowed. */
    allowedUserIds?: number[];
  };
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
}
