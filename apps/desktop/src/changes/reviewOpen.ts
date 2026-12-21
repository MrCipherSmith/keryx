// Whether the review view is open, and the file it opens on: a tiny window-level store, so the palette, the
// shortcut and the Changes panel button can open the view that SessionView draws in place of the transcript.

import { useEffect, useSyncExternalStore } from "react";
import { overlayOpen } from "../components/ui";
import { setReviewKeysActive } from "../panels/chromeInput";
import type { ReviewPlace } from "./reviewDetach";
import type { BaseKind } from "./types";

export interface ReviewOpen {
  open: boolean;
  /** The project the view was opened for. */
  cwd: string | null;
  /** The file to select first (the one chosen in the Changes panel), if any. */
  path: string | null;
  /** The base to compare first (a reattached view, R9); null for the suggested one. */
  baseKind: BaseKind | null;
  /** The change of `path` to show first (a reattached view); null for its first change. */
  hunkPosition: number | null;
  /** Bumped by every open at a place, so a view that is already open remounts there. */
  seq: number;
  /** Counts each request to open: a second request for the same file is still a request (it selects the file again). */
  req: number;
}

const CLOSED: ReviewOpen = { open: false, cwd: null, path: null, baseKind: null, hunkPosition: null, seq: 0, req: 0 };
let requests = 0;
let current: ReviewOpen = CLOSED;
const listeners = new Set<() => void>();

function set(next: ReviewOpen): void {
  current = next;
  setReviewKeysActive(next.open);
  for (const l of listeners) l();
}

export function openReview(cwd: string, path?: string | null): void {
  set({ ...CLOSED, open: true, cwd, path: path ?? null, seq: current.seq, req: ++requests });
}

/** Open the view of `place.cwd` at the base, file and change of `place` ("Reattach", R9). */
export function openReviewAt(place: ReviewPlace): void {
  set({ open: true, cwd: place.cwd, path: place.path, baseKind: place.baseKind, hunkPosition: place.hunkPosition, seq: current.seq + 1, req: ++requests });
}

export function closeReview(): void {
  if (current.open) set({ ...CLOSED, seq: current.seq });
}

/** Close the view if it is open for `cwd` (a session switch in that project's view). */
export function closeReviewFor(cwd: string): void {
  if (current.open && current.cwd === cwd) closeReview();
}

export function toggleReview(cwd: string): void {
  if (current.open && current.cwd === cwd) closeReview();
  else openReview(cwd);
}

export function reviewOpenState(): ReviewOpen {
  return current;
}

/** The open state for `cwd`: closed for every other project. */
export function useReviewOpen(cwd: string): ReviewOpen {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => current,
  );
  return s.cwd === cwd ? s : CLOSED;
}

type KeyEvent = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">;

/** A target a terminal draws: its keys are the terminal's, never the app's. */
export function inTerminal(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(".xterm, .term-view") !== null;
}

const FIELD = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/**
 * A field that keeps its own Esc. Inside the review view: any field or form (a comment form, a search box). Outside it:
 * every text field (a side-panel search) except the composer, which gives Esc up to the view (it closes it and does
 * not stop the turn) unless its slash/mention menu is open: the composer marks that with aria-expanded="true" on its
 * textarea, and the menu's own Esc handler closes the menu while the view stays.
 */
export function inTextField(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  if (target.closest(".review-mode") !== null) return target.closest(FIELD) !== null || target.closest("form") !== null;
  const field = target.closest(FIELD);
  if (field === null) return false;
  if (field.tagName === "TEXTAREA" && field.closest(".composer") !== null) return field.getAttribute("aria-expanded") === "true";
  return true;
}

/** A comment or Ask form is open in the view: Esc is for that form, wherever focus is. */
function formOpen(): boolean {
  return typeof document !== "undefined" && document.querySelector(".review-mode .changes-comment") !== null;
}

/** An approval card docked under the view: Esc in it rejects the request, it does not close the view. */
function inPermissionCard(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest("[data-permission-card]") !== null;
}

/** What a key press does to the view: ⌘⇧D toggles it, Esc closes it (not out of a text field or an approval card). */
export function reviewKeyAction(e: KeyEvent, target: EventTarget | null, open: boolean): "toggle" | "close" | null {
  if (inTerminal(target)) return null;
  if (e.code === "KeyD" && e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey) return "toggle";
  if (open && e.code === "Escape" && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented && !inTextField(target) && !inPermissionCard(target) && !formOpen()) return "close";
  return null;
}

/** The window's capture-phase listener for the view's keys, active while the session view is shown. */
export function useReviewShortcuts(cwd: string, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (overlayOpen()) return;
      const open = current.open && current.cwd === cwd;
      const action = reviewKeyAction(e, e.target, open);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      if (action === "toggle") toggleReview(cwd);
      else closeReview();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cwd, active]);
}
