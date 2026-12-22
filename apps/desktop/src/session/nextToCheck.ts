// "Not viewed" and "Next to check" in the UI (keryx-desktop-change-review R8). The host (src-tauri projects.rs) owns the
// marks and the ordering: it clears a mark when this view reports the session shown, and `attention_next` picks the
// session. Here: which rows carry the mark, what the shown session is, the ⌘J key, and what a chosen target means.

import { useEffect, useRef, useState } from "react";
import { overlayOpen } from "../components/ui";
import { attentionNext, notViewedList, sessionForgotten, sessionShown, type AttentionTarget, type NotViewedSession } from "../platform/commands";
import { onProjectsState } from "../platform/projects";
import { RpcError } from "../acp/client";

/** The notice when ⌘J / "Next to check" finds no waiting or not-viewed session. */
export const NOTHING_TO_CHECK = "Nothing to check";

/** Accessible name of the row mark. */
export const NOT_VIEWED_LABEL = "Not viewed";

const NONE: ReadonlySet<string> = new Set();

/** The sessions of `project` that carry the "Not viewed" mark in the host's list (which spans all windows).
 *  An answer that is not a list (a host without the command, a stub answering null) marks nothing. */
export function notViewedIds(list: readonly NotViewedSession[] | null | undefined, project: string): ReadonlySet<string> {
  if (!Array.isArray(list)) return NONE;
  const ids = list.filter(entry => entry.project === project).map(entry => entry.sessionId);
  return ids.length > 0 ? new Set(ids) : NONE;
}

/** A row shows the mark unless the session waits for an answer (waiting keeps precedence) or is the one shown. */
export function showsNotViewed(sessionId: string, notViewed: ReadonlySet<string>, waiting: boolean, shownId: string | null): boolean {
  return !waiting && sessionId !== shownId && notViewed.has(sessionId);
}

/** The session id this view reports to the host: the shown session while the Sessions view is in front, else "" (none). */
export function reportedSessionId(visible: boolean, sessionId: string | null | undefined): string {
  return visible && sessionId ? sessionId : "";
}

/** ⌘J, and only ⌘J: Meta+KeyJ with no Shift, Alt or Ctrl. */
export function isNextToCheckKey(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return e.code === "KeyJ" && e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** The terminal keeps its keys; ⌘J there is not ours. */
export function inTerminal(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(".xterm, .term-view") !== null;
}

/** What the UI does with `attentionNext`'s answer. */
export type NextToCheckAction =
  | { kind: "notice"; text: string }
  | { kind: "open"; sessionId: string }
  | { kind: "none" };

/**
 * `null`: nothing to check. `here: true`: this view shows the project, so it opens the session itself. `here: false`:
 * the host already brought the window holding it forward and told that view to open it; this view does nothing.
 */
export function nextToCheckAction(target: AttentionTarget | null): NextToCheckAction {
  if (!target) return { kind: "notice", text: NOTHING_TO_CHECK };
  if (target.here) return { kind: "open", sessionId: target.sessionId };
  return { kind: "none" };
}

interface Act {
  open: (sessionId: string) => void;
  notice: (text: string) => void;
  onError?: (error: unknown) => void;
}

/** Asks the host for the next session and acts on the answer; a failed ask goes to `onError`. */
export async function runNextToCheck(ask: () => Promise<AttentionTarget | null>, act: Act): Promise<void> {
  let action: NextToCheckAction;
  try {
    action = nextToCheckAction(await ask());
  } catch (error) {
    act.onError?.(error);
    return;
  }
  if (action.kind === "open") act.open(action.sessionId);
  else if (action.kind === "notice") act.notice(action.text);
}

/** keryx's "unknown ACP session" (resourceNotFound): the only answer of session/load that says the session is gone. */
const UNKNOWN_SESSION = -32002;

/** True when a session/load failure is keryx saying it has no such session; a lease refusal or a transient error is not. */
export function isUnknownSession(error: unknown): boolean {
  return error instanceof RpcError && error.code === UNKNOWN_SESSION;
}

interface OpenDeps {
  /** Bring the Sessions view forward. */
  reveal: (sessionId: string) => void;
  /** session/load; `onGone` runs only when keryx answers unknown session. */
  load: (sessionId: string, options: { onGone: () => void }) => Promise<boolean>;
  /** Drops the host's Not viewed mark; defaults to the host command. */
  forget?: (sessionId: string) => Promise<void>;
}

/**
 * ⌘J chose a session: reveal it and load it. The host drops its Not viewed mark only for a session keryx says is
 * gone, so the next ⌘J moves on instead of choosing it again. A failed load of any other kind (restart, lease,
 * transient error) keeps the mark: the session still exists and its finished turn was never looked at.
 */
export function openNextToCheck(sessionId: string, deps: OpenDeps): void {
  deps.reveal(sessionId);
  const forget = deps.forget ?? sessionForgotten;
  void deps.load(sessionId, { onGone: () => { void forget(sessionId).catch(() => {}); } });
}

/**
 * The host asked this window to open a session (chosen for another view, or from the native menu): show it when this
 * window holds it, else load it like the same-window path. "Not held" is not "gone".
 */
export function openNativeSession(sessionId: string, deps: OpenDeps & { showHeld: (sessionId: string) => boolean }): void {
  if (deps.showHeld(sessionId)) deps.reveal(sessionId);
  else openNextToCheck(sessionId, deps);
}

/** ⌘J and the palette's "Next to check" share this. */
export function checkNext(act: { open: (sessionId: string) => void; notice: (text: string) => void }): Promise<void> {
  return runNextToCheck(attentionNext, { ...act, onError: error => act.notice(error instanceof Error ? error.message : String(error)) });
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** The "Not viewed" sessions of `project`, re-read on every `projects://state` broadcast. */
export function useNotViewed(project: string): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    let live = true;
    let ticket = 0;
    const refresh = () => {
      const mine = ++ticket;
      notViewedList().then(
        list => {
          if (!live || mine !== ticket) return;
          const next = notViewedIds(list, project);
          setIds(prev => (sameSet(prev, next) ? prev : next));
        },
        () => { if (live && mine === ticket) setIds(NONE); },
      );
    };
    refresh();
    const off = onProjectsState(refresh).catch(() => () => {});
    return () => { live = false; void off.then(unlisten => unlisten()); };
  }, [project]);
  return ids;
}

/** Reports the shown session to the host on every change, and "" when none is shown or the view unmounts. */
export function useReportShownSession(visible: boolean, sessionId: string | null | undefined): void {
  const id = reportedSessionId(visible, sessionId);
  useEffect(() => {
    void sessionShown(id).catch(() => {});
  }, [id]);
  useEffect(() => () => { void sessionShown("").catch(() => {}); }, []);
}

/**
 * ⌘J in the window's capture phase, ahead of a focused field, the way the panel shortcuts are caught. It stands down
 * under any overlay and for a key aimed at the terminal.
 */
export function useNextToCheckShortcut(open: (sessionId: string) => void, notice: (text: string) => void): void {
  const latest = useRef({ open, notice });
  latest.current = { open, notice };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isNextToCheckKey(e) || overlayOpen() || inTerminal(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      void checkNext(latest.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
