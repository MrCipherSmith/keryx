// keryx's requests to the window (session/request_permission, _keryx/ask_user): which become a dialog.
// No React; the hook supplies the registry and the queue.

import { parseReviewDraft, PREPARE_REVIEW_METHOD, type ReviewDraftHints } from "../../../../src/acp/review-draft";
import { parseScheduleDraft, PREPARE_SCHEDULE_METHOD } from "../../../../src/acp/schedule-draft";
import type { ScheduleDraftInput } from "../platform/schedules";
import { RpcError } from "../acp/client";
import type { AskUserRequest, AskUserResult, PermissionOutcome, PermissionRequest } from "../acp/types";
import type { DialogQueue } from "./dialogQueue";
import type { SessionRegistry } from "./sessionRegistry";

const CANCELLED: PermissionOutcome = { outcome: "cancelled" };

/**
 * Answers one request keryx sends to the client. A dialog is raised only for a session the registry
 * admits (a turn running, or a command in flight); everything else is answered "cancelled".
 */
export async function answerAgentRequest(
  method: string,
  params: unknown,
  reg: Pick<SessionRegistry, "admit">,
  dialogs: Pick<DialogQueue, "permission" | "ask">,
  prepareReview?: (sessionId: string, hints: ReviewDraftHints) => void,
  requestId?: string | number,
  prepareSchedule?: (sessionId: string, draft: ScheduleDraftInput) => void,
): Promise<unknown> {
  if (method === PREPARE_SCHEDULE_METHOD && prepareSchedule) {
    const sid = reg.admit(params);
    if (!sid) return { prepared: false };
    const draft = parseScheduleDraft(params);
    if (!draft) throw new RpcError(-32602, "that is not a scheduled task");
    prepareSchedule(sid, draft);
    return { prepared: true };
  }
  if (method === PREPARE_REVIEW_METHOD && prepareReview) {
    const sid = reg.admit(params);
    if (!sid) return { prepared: false };
    const { sessionId: _owner, ...fields } = params as Record<string, unknown>;
    const parsed = parseReviewDraft(fields);
    if (!parsed.ok) throw new RpcError(-32602, parsed.message);
    prepareReview(sid, parsed.hints);
    return { prepared: true };
  }
  if (method === "session/request_permission") {
    const sid = reg.admit(params);
    if (!sid) return { outcome: CANCELLED };
    return { outcome: await dialogs.permission(sid, params as PermissionRequest, requestId) };
  }
  if (method === "_keryx/ask_user") {
    const sid = reg.admit(params);
    if (!sid) return { outcome: "cancelled" } satisfies AskUserResult;
    return dialogs.ask(sid, params as AskUserRequest, requestId);
  }
  throw new RpcError(-32601, `Method not found: ${method}`);
}
