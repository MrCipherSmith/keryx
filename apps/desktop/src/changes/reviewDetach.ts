// The detached review window (keryx-desktop-change-review R9, AC17; spec §3): the review view's place (base, file and
// change position) goes to a window of its own as that window's arguments, and comes back to the project view on
// "Reattach". The host side is src-tauri/src/review_window.rs; a field changed here changes there too.
// While detached, the window stays linked to its owner: line comments go to the owner's composer, and a turn that ends
// in the owner re-reads the detached view.

import type { LineComment } from "../session/lineComments";
import type { BaseKind } from "./types";

/** Where the review stands. */
export interface ReviewPlace {
  cwd: string;
  baseKind: BaseKind | null;
  path: string | null;
  /** 1-based position of the current change in the open file (the cursor of R3). */
  hunkPosition: number;
}

/** Label of a detached review window: `review-<n>` (`window_label` in review_window.rs). */
const LABEL = /^review-\d+$/;
/** The global the host's initialization script sets in a detached review window (`PLACE_GLOBAL`). */
export const DETACHED_REVIEW_GLOBAL = "__KERYX_DETACHED_REVIEW__";
/** Sent to the owning project view on "Reattach", with the place (`REATTACH_EVENT`). */
export const REVIEW_REATTACH_EVENT = "projects://review-reattach";
/** Sent to the owning project view with a line comment made in its detached window (`COMMENT_EVENT`). */
export const REVIEW_COMMENT_EVENT = "projects://review-comment";
/** Sent to a detached window with the owner's answer to the last comment it forwarded (`COMMENT_RESULT_EVENT`). */
export const REVIEW_COMMENT_RESULT_EVENT = "projects://review-comment-result";
/** Sent to a detached window with whether its owner's session takes line comments now (`OWNER_STATE_EVENT`). */
export const REVIEW_OWNER_STATE_EVENT = "projects://review-owner-state";
/** Sent to a detached window when a turn ended in its owner (`TURN_ENDED_EVENT`). */
export const REVIEW_TURN_ENDED_EVENT = "projects://review-turn-ended";

/** A line comment made in a detached window, with the project its view shows (`ReviewComment` in review_window.rs). */
export interface ReviewComment {
  cwd: string;
  comment: LineComment;
  /** This request's id: the owner echoes it in its answer, and adds a comment of an id it already took only once. */
  id?: string;
}

/** The owner's answer to a forwarded comment (`CommentResult` in review_window.rs). */
export interface CommentResult {
  accepted: boolean;
  reason: string | null;
  /** The id of the request this answers; null from an owner that sends none. */
  id: string | null;
}

/** An answer read from the host; a payload that is not one counts as a refusal. */
export function decodeCommentResult(value: unknown): CommentResult {
  if (typeof value !== "object" || value === null) return { accepted: false, reason: null, id: null };
  const reason: unknown = Reflect.get(value, "reason");
  const id: unknown = Reflect.get(value, "id");
  return {
    accepted: Reflect.get(value, "accepted") === true,
    reason: typeof reason === "string" && reason !== "" ? reason : null,
    id: typeof id === "string" && id !== "" ? id : null,
  };
}

const KINDS: readonly BaseKind[] = ["local", "branch", "pr"];

export function isDetachedReviewLabel(label: string): boolean {
  return LABEL.test(label);
}

/** A change position the host accepts: a whole number of at least 1. */
export function hunkPositionOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/** A place read from the host (window arguments or the reattach event); null when it is not one. */
export function decodeReviewPlace(value: unknown): ReviewPlace | null {
  if (typeof value !== "object" || value === null) return null;
  const cwd: unknown = Reflect.get(value, "cwd");
  const kind: unknown = Reflect.get(value, "baseKind");
  const rawPath: unknown = Reflect.get(value, "path");
  const position: unknown = Reflect.get(value, "hunkPosition");
  if (typeof cwd !== "string" || cwd === "") return null;
  const baseKind = kind === null || kind === undefined ? null : KINDS.find((k) => k === kind);
  if (baseKind === undefined) return null;
  if (rawPath !== null && rawPath !== undefined && typeof rawPath !== "string") return null;
  const path = typeof rawPath === "string" && rawPath !== "" ? rawPath : null;
  const hunkPosition = typeof position === "number" ? hunkPositionOf(position) : 1;
  return { cwd, baseKind, path, hunkPosition };
}

/** The place the host handed this window, or null outside a detached review window. */
export function readDetachedPlace(scope: object = globalThis): ReviewPlace | null {
  return decodeReviewPlace(Reflect.get(scope, DETACHED_REVIEW_GLOBAL));
}

/** The project view's side of "Reattach": reopen the review of `cwd` at the place the event carries. A place of another
 *  project, or a payload that is not a place, is ignored. */
export function reattachHandler(cwd: string, open: (place: ReviewPlace) => void): (payload: unknown) => void {
  return (payload) => {
    const place = decodeReviewPlace(payload);
    if (place && place.cwd === cwd) open(place);
  };
}

const positiveLine = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/** A line comment read from the host (the comment event); null when it is not one. */
export function decodeLineComment(value: unknown): LineComment | null {
  if (typeof value !== "object" || value === null) return null;
  const path: unknown = Reflect.get(value, "path");
  const startLine: unknown = Reflect.get(value, "startLine");
  const endLine: unknown = Reflect.get(value, "endLine");
  const side: unknown = Reflect.get(value, "side");
  const text: unknown = Reflect.get(value, "text");
  const rev: unknown = Reflect.get(value, "rev");
  if (typeof path !== "string" || path === "" || typeof text !== "string" || text.trim() === "") return null;
  if (!positiveLine(startLine) || !positiveLine(endLine) || endLine < startLine) return null;
  const sideOf = side === "new" ? "new" : side === "old" ? "old" : null;
  if (sideOf === null) return null;
  if (rev !== undefined && rev !== null && typeof rev !== "string") return null;
  return { path, startLine, endLine, side: sideOf, text, ...(typeof rev === "string" && rev !== "" ? { rev } : {}) };
}

/** How many added request ids the owner remembers (the newest). */
const SEEN_IDS = 64;

/** The project view's side of a comment made in its detached window: add it to the composer. A comment on another
 *  project, or a payload that is not a comment, is ignored. A comment whose request id was already added is not added
 *  again: `duplicate` gets the id so the "added" answer can be told once more. A refused comment is not remembered, so
 *  a retry under the same id is tried afresh. */
export function commentHandler(
  cwd: string,
  add: (comment: LineComment, id: string | null) => boolean | void,
  duplicate?: (id: string) => void,
): (payload: unknown) => void {
  const added = new Set<string>();
  return (payload) => {
    if (typeof payload !== "object" || payload === null || Reflect.get(payload, "cwd") !== cwd) return;
    const comment = decodeLineComment(Reflect.get(payload, "comment"));
    if (!comment) return;
    const rawId: unknown = Reflect.get(payload, "id");
    const id = typeof rawId === "string" && rawId !== "" ? rawId : null;
    if (id !== null && added.has(id)) {
      duplicate?.(id);
      return;
    }
    if (add(comment, id) === false || id === null) return;
    added.add(id);
    if (added.size > SEEN_IDS) added.delete(added.values().next().value as string);
  };
}
