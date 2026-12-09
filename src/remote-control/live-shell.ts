/** The live shell remains the owner. The Hub holds a bounded, temporary projection. */
export const liveShellLimits = {
  sessions: 32,
  operations: 1024,
  messages: 100,
  messageBytes: 32 * 1024,
  historyBytes: 256 * 1024,
  updateBytes: 512 * 1024,
  titleBytes: 200,
  descriptionBytes: 256,
  commandCount: 40,
  candidateCount: 40,
  approvalSummaryBytes: 4096,
  outputBytes: 4096,
  outputCount: 24,
  heartbeatMs: 15_000,
  controlMs: 30_000,
  deliveryMs: 15_000,
} as const;

/** A successful machine poll advertises support before the shell sends context. */
export const liveShellContextHeader = "Keryx-Live-Shell-Context";
export const liveShellStreamHeader = "Keryx-Live-Shell-Stream";
/** A Hub that sends this header on a poll reply accepts `syncedSessionId` on later updates. */
export const liveShellSyncedHeader = "Keryx-Live-Shell-Synced";
/** A Hub that sends this header on a poll reply accepts `turnOrigin` on later updates. The Hub declares the same name. */
export const liveShellTurnOriginHeader = "Keryx-Live-Shell-Turn-Origin";
/**
 * What started a turn, as the terminal says it: a person at the terminal (`operator`), or something else with
 * nobody there (`automatic`) — a message sent through the Hub, a finished background task, a messenger line.
 */
export type LiveShellTurnOrigin = "operator" | "automatic";
/**
 * An update that may name what started its turn: `turnOrigin` goes only with a `turnId`, and only to a Hub that
 * announced support. Kept apart from `LiveShellUpdate`, which older Hubs and their tests take as the closed shape.
 */
export type LiveShellOriginUpdate = LiveShellUpdate & { turnOrigin?: LiveShellTurnOrigin };

/** Invisible direction/formatting characters and CR can disguise a command in a preview. */
export function canShowExactApproval(preview: string): boolean {
  return !!preview.trim() && !/[\p{Cf}\r]/u.test(preview);
}

export type LiveShellMessage = { role: "user" | "assistant"; text: string };
export type LiveShellDecision = "allow" | "deny";
export type LiveShellUsage = {
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheWrite: number;
  activeMs: number;
};
export type LiveShellContext = {
  model?: { currentId: string; candidates: Array<{ id: string; label: string }> };
  commands?: Array<{ name: string; description: string }>;
  usage?: { turn: LiveShellUsage; session: LiveShellUsage };
  approval?: {
    id: string;
    tool: string;
    summary: string;
    reason: string;
    canAnswer: boolean;
  };
  phase?: "thinking" | "working" | "waiting-input";
};
export type LiveShellCommand =
  | { id: string; kind: "message"; text: string }
  | { id: string; kind: "stop"; turnId: string }
  | { id: string; kind: "invoke"; name: string }
  | { id: string; kind: "select-model"; candidateId: string }
  | { id: string; kind: "answer-approval"; approvalId: string; decision: LiveShellDecision };
export type LiveShellUpdate = {
  projectId: string;
  checkoutId: string;
  title: string;
  busy: boolean;
  turnId?: string;
  /** Replacement snapshot for the current turn. Omission clears it. */
  preview?: string;
  messages?: LiveShellMessage[];
  context?: LiveShellContext;
  ack?: { id: string; status: "applied" | "rejected"; output?: string };
  /** The Hub session identifier of this shell's stored copy; sent only after the Hub announced support. */
  syncedSessionId?: string;
};
export type LiveShellReply = { command: LiveShellCommand | null };
export type LiveShellSummary = {
  id: string;
  machineName: string;
  checkoutId: string;
  title: string;
  busy: boolean;
  stopTurnId: string | null;
  /**
   * The stored copy of this shell's session. The Hub returns it only to a reader who is allowed to see
   * that stored session; every other reader gets the summary without it.
   */
  syncedSessionId?: string;
};
export type LiveShellDelivery = {
  id: string;
  kind: LiveShellCommand["kind"];
  status: "pending" | "applied" | "rejected" | "unconfirmed";
  output?: string;
};
/** Why a reader may not control a live shell from the Hub. */
export type LiveShellControlRefusalCode = "session-author-required" | "machine-pairing-required" | "session-author-unknown" | "session-author-mismatch";
export type LiveShellControl = { allowed: true } | { allowed: false; reason: LiveShellControlRefusalCode };
export type LiveShellDetail = {
  shell: LiveShellSummary;
  messages: LiveShellMessage[];
  controllerHeld: boolean;
  /**
   * May the reader control this shell from the Hub, and if not, why: the code the Hub would answer a claim with.
   * Filled by the Hub on every read; absent from a Hub older than this field.
   */
  control?: LiveShellControl;
  delivery: LiveShellDelivery | null;
  context?: LiveShellContext;
  preview?: string;
};
