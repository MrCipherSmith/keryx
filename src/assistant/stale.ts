// Closing a row whose session is gone. The row is resolved as `dropped`, carrying no answer. The
// resolution file is created exactly once, so an operator press that arrives after the drop finds the row
// already resolved and changes nothing. A drop is journaled; a journal that cannot be written never undoes
// the drop.

import { resolveRequest } from "./broker";
import { journalDropped } from "./journal";
import type { AssistantRequest } from "./types";

/** The resolution and journal words for a row whose waiting process no longer exists. */
export const SESSION_GONE_REASON = "session-gone";

/** Whether the process that waits for this row's answer is gone. A row without a pid is never judged gone. */
export function isOrphaned(request: Pick<AssistantRequest, "askerPid">, isAlive: (pid: number) => boolean): boolean {
  return request.askerPid !== undefined && !isAlive(request.askerPid);
}

/** Close an orphaned row that has no posted message. True when this call closed it. */
export function dropOrphaned(request: AssistantRequest, dir?: string): boolean {
  if (!resolveRequest(request.id, { status: "dropped", reason: SESSION_GONE_REASON }, dir).ok) return false;
  try {
    journalDropped({ request, ruleMatched: null, rightsVersion: null, model: null, note: "the session that asked is gone" }, dir);
  } catch {
    // The row is closed; a missing journal line is the lesser failure.
  }
  return true;
}
