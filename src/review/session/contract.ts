// Session review identifiers shared by ACP and the Desktop webview. Keep this contract portable.
import type { DeskRevision, DeskRunKey } from "../desk-run-types";
import type { ReviewAttemptSummary } from "../review-entity";

export type { ManagedReviewTarget } from "../review-state-id";
export type { DeskRevision, DeskRunKey } from "../desk-run-types";

export interface SessionReviewSummary {
  id: string;
  sessionId: string;
  prompt?: string;
  key: DeskRunKey;
  revision: DeskRevision;
  round?: number;
  createdAt?: string;
  /** A review.json round is already projected here. Desk-run actions only accept legacy attempt IDs. */
  savedRound?: ReviewAttemptSummary;
  /** A saved unfinished round without its matching live turn in this conversation. */
  interrupted?: true;
}
