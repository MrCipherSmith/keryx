import { invoke } from "./backend";

/** The shapes `keryx assistant status --json` and `keryx assistant pending --json` print. Field names match the CLI. */
export interface PendingView {
  id: string;
  sessionId: string;
  project: string;
  class: string;
  kind: string;
  tool: string;
  raisedAt: string;
  status: string;
}
export interface AssistantSessionView {
  sessionId: string;
  name: string;
  project: string;
  source: string;
  pendingCount: number;
}
export type AssistantTelegramView = "not-configured" | "configured" | { lastError?: { kind: string; host: string } };
export interface AssistantStatusView {
  running: boolean;
  pid: number | null;
  telegram: AssistantTelegramView;
  sourcesCovered: string[];
  sessions: AssistantSessionView[];
  pending: PendingView[];
}

export const assistantStatus = () => invoke<AssistantStatusView>("assistant_status");
export const assistantPending = () => invoke<PendingView[]>("assistant_pending");
