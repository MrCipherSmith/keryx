import type { Principal } from "../contracts";
import type { SessionVisibility } from "./contract";

/**
 * Who may do what to a synced session (plan.md section 7). A pure function:
 * it reads no state, so the route layer decides inside its transaction with
 * the session it just read.
 *
 * A session the caller may not see is reported as 404 `not-found` for every
 * action, so its existence does not leak. A tombstone is visible to its owner
 * only.
 */

export type SessionAction = "create" | "read" | "append" | "replace" | "context" | "visibility" | "delete";

export type SessionTarget =
  | { kind: "none" }
  | { kind: "session"; ownerId: string; visibility: SessionVisibility; installationId: string }
  | { kind: "tombstone"; ownerId: string };

/** What the store found for a session id, as far as the table needs it. */
export type SessionLookupFacts =
  | { kind: "session"; session: { ownerId: string; visibility: SessionVisibility; origin: { installationId: string } } }
  | { kind: "tombstone"; tombstone: { ownerId: string } };

/** The table's target for a store lookup. One mapping for every caller that decides from a lookup. */
export function sessionTarget(found: SessionLookupFacts | undefined): SessionTarget {
  if (!found) return { kind: "none" };
  if (found.kind === "tombstone") return { kind: "tombstone", ownerId: found.tombstone.ownerId };
  return { kind: "session", ownerId: found.session.ownerId, visibility: found.session.visibility, installationId: found.session.origin.installationId };
}

/** Every code the table refuses with. The route layer answers them through a variable, so a list is what a guard can check. */
export const REFUSAL_CODES = ["project-scope-denied", "personal-identity-required", "not-found", "session-deleted", "not-owner", "not-origin-installation"] as const;

export type Refusal = {
  status: 403 | 404 | 410;
  code: (typeof REFUSAL_CODES)[number];
};

export type Decision = { allow: true } | ({ allow: false } & Refusal);

export type AccessRequest = {
  principal: Principal;
  projectId: string;
  action: SessionAction;
  target: SessionTarget;
  /** The installation the request came from; required by append, replace and context. */
  installationId?: string;
};

const ALLOW: Decision = { allow: true };
const refuse = (status: Refusal["status"], code: Refusal["code"]): Decision => ({ allow: false, status, code });

/** A per-person principal that may own sessions: a human with an issuer and subject, not read-only. The role governs Hub review flows, not a person's own session storage. */
export function isPersonalWriter(principal: Principal): boolean {
  return principal.kind === "human" && Boolean(principal.issuer) && Boolean(principal.subject) && principal.readOnly !== true;
}

export function hasProjectAccess(principal: Principal, projectId: string): boolean {
  return principal.projectIds === undefined || principal.projectIds.includes(projectId);
}

/** Whether a principal sees a live session in lists and reads: its owner, or anyone with project access when it is shared. */
export function canSeeSession(principal: Principal, session: { ownerId: string; visibility: SessionVisibility }): boolean {
  return session.ownerId === principal.id || session.visibility === "project";
}

const FROM_ORIGIN: ReadonlySet<SessionAction> = new Set<SessionAction>(["append", "replace", "context"]);

export function decideSessionAccess(request: AccessRequest): Decision {
  const { principal, projectId, action, target } = request;
  if (!hasProjectAccess(principal, projectId)) return refuse(403, "project-scope-denied");
  if (action === "create") return isPersonalWriter(principal) ? ALLOW : refuse(403, "personal-identity-required");
  if (target.kind === "none") return refuse(404, "not-found");
  const owner = target.ownerId === principal.id;
  if (target.kind === "tombstone") {
    if (!owner) return refuse(404, "not-found");
    return action === "delete" ? ALLOW : refuse(410, "session-deleted");
  }
  if (!canSeeSession(principal, target)) return refuse(404, "not-found");
  if (action === "read") return ALLOW;
  if (!owner) return refuse(403, "not-owner");
  if (FROM_ORIGIN.has(action) && request.installationId !== target.installationId) return refuse(403, "not-origin-installation");
  return ALLOW;
}
