// Process-local notification that an interactive surface finished a turn, or is
// about to let go of a session.
//
// `persistHistory` is not a turn boundary: the shells call it on every history
// change, streamed assistant text included. A client that copies a session
// elsewhere needs the moment a turn has settled, so the surfaces state it here.
//
// Dispatch is synchronous on purpose. A subscriber that records the session in
// an outbox must have run before a shell process exits; a dispatch deferred to
// a later tick could be lost at exit.
//
// Subscriber contract: return quickly. Record what has to survive, and do any
// I/O that can wait in the background. What a subscriber returns is never
// awaited, and what it throws or rejects with is dropped: an emit never fails
// and never delays the turn that made it.
//
// This module does no I/O.

import { isExternalRunSession, type SessionHandle, type SessionSummary } from "../store";

export type SessionSyncSurface = "shell-readline" | "shell-tui" | "desktop";

export type SessionRunKind = "interactive" | "unattended" | "external-agent";

export type SessionSyncSignalType = "turn-completed" | "session-finalized";

export interface SessionSyncSignal {
  type: SessionSyncSignalType;
  sessionId: string;
  sessionDir: string;
  projectPath: string;
  surface: SessionSyncSurface;
  runKind: SessionRunKind;
  /** ISO timestamp of the emit. */
  at: string;
}

export type SessionSyncListener = (signal: SessionSyncSignal) => unknown;

export interface EmitSessionSyncInput {
  type: SessionSyncSignalType;
  handle: SessionHandle;
  surface: SessionSyncSurface;
  /** True only when the surface states a person drives this session. */
  interactive: boolean;
  now?: () => string;
}

const listeners: SessionSyncListener[] = [];

/**
 * Fail-closed: a session is `interactive` only when the surface said so and
 * its summary is neither an external agent's run record nor marked unattended.
 */
export function resolveSessionRunKind(
  summary: Pick<SessionSummary, "provider" | "runMode">,
  surfaceInteractive: boolean,
): SessionRunKind {
  if (isExternalRunSession(summary)) return "external-agent";
  if (summary.runMode === "unattended" || surfaceInteractive !== true) return "unattended";
  return "interactive";
}

/**
 * Whether the readline shell is driven by a person: its input is a terminal
 * and the run was not given a one-shot prompt. A `--print` run and piped
 * input are not a person at the keyboard.
 */
export function isInteractiveReplRun(run: { stdinIsTty: boolean | undefined; oneShotPrompt: string | undefined }): boolean {
  return run.stdinIsTty === true && run.oneShotPrompt === undefined;
}

/** Register a listener; the returned function removes it. */
export function subscribeSessionSync(listener: SessionSyncListener): () => void {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index !== -1) listeners.splice(index, 1);
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

/** Never throws, never awaits. See the subscriber contract at the top of this file. */
export function emitSessionSyncSignal(input: EmitSessionSyncInput): void {
  try {
    if (listeners.length === 0) return;
    const summary = input.handle.summary;
    const signal: SessionSyncSignal = {
      type: input.type,
      sessionId: summary.id,
      sessionDir: input.handle.dir,
      projectPath: summary.projectPath,
      surface: input.surface,
      runKind: resolveSessionRunKind(summary, input.interactive),
      at: (input.now ?? (() => new Date().toISOString()))(),
    };
    // A snapshot: a listener may unsubscribe itself or another during dispatch.
    for (const listener of [...listeners]) {
      try {
        // Each listener gets its own copy, so one cannot alter what the next sees.
        const returned = listener({ ...signal });
        // Not awaited. The handler only keeps a rejection from reaching the process.
        if (isThenable(returned)) returned.then(undefined, () => {});
      } catch {
        // A listener's failure is its own: the turn and the other listeners go on.
      }
    }
  } catch {
    // A handle that cannot be read yields no signal; the caller's turn is unaffected.
  }
}
