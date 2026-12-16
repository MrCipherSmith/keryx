// The detached review window (keryx-desktop-change-review R9, AC17; spec §3): the review view's place (base, file and
// change position) goes to a window of its own as that window's arguments, and comes back to the project view on
// "Reattach". The host side is src-tauri/src/review_window.rs; a field changed here changes there too.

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
