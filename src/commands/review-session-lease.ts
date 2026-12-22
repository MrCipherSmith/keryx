import { isSessionId } from "../remote/protocol";
import { sessionLeaseState } from "../session/lease";

export function interruptedReviewSession(projectRoot: string, sessionId: string | null | undefined, warnings?: string[]): boolean {
  if (!isSessionId(sessionId)) return false;
  try { return sessionLeaseState(projectRoot, sessionId).state === "free"; }
  catch {
    // Unreadable ownership is not evidence that a round can safely be resumed.
    const warning = "Some review sessions could not be checked for an active owner.";
    if (warnings && !warnings.includes(warning)) warnings.push(warning);
    return false;
  }
}
