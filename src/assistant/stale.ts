// The stale-state re-check (flow 540, task T6, plan A1.7, R10, AC12).
//
// A request carries the `sessionStateRef` of the session when it was raised. If the session moved on
// (the turn ended, the user answered at the keyboard, the tool call was cancelled) before an answer is
// delivered, the answer is for a question that no longer exists. `dropIfStale` closes the row as
// `dropped`, carrying no answer, and asks the caller to raise the request again. The resolution file is
// created exactly once, so an operator press that arrives after the drop finds the row already resolved
// and changes nothing. A drop is journaled (`dropped`, decided by the assistant) like every other way the
// assistant gives up on a request; a journal that cannot be written never undoes the drop.

import { resolveRequest } from "./broker";
import { journalDropped } from "./journal";
import type { AssistantRequest } from "./types";

export function isStale(request: AssistantRequest, currentStateRef: string | undefined): boolean {
  return currentStateRef === undefined || request.sessionStateRef !== currentStateRef;
}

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

export interface DropDeps {
  dir?: string;
  /** Raise the request again. A throw is contained: the drop stands. */
  reask?: (request: AssistantRequest) => void;
}

export type DropResult =
  | { stale: false }
  | { stale: true; dropped: boolean; reasked: boolean };

export const STALE_REASON = "session-state-changed";

export function dropIfStale(request: AssistantRequest, currentStateRef: string | undefined, deps: DropDeps = {}): DropResult {
  if (!isStale(request, currentStateRef)) return { stale: false };
  const resolved = resolveRequest(request.id, { status: "dropped", reason: STALE_REASON, decidedBy: "assistant" }, deps.dir);
  if (!resolved.ok) return { stale: true, dropped: false, reasked: false };
  try {
    journalDropped({ request, ruleMatched: null, rightsVersion: null, model: null, note: "session state changed before an answer" }, deps.dir);
  } catch {
    // The row is closed; a missing journal line is the lesser failure.
  }
  let reasked = false;
  if (deps.reask !== undefined) {
    try {
      deps.reask(request);
      reasked = true;
    } catch {
      reasked = false;
    }
  }
  return { stale: true, dropped: true, reasked };
}
