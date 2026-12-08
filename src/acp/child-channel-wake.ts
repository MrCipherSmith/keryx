// The idle wake of the external child channel (keryx-external-child-channel
// specification §6.3, decision D-10; phase P5, lane 3C).
//
// When an escalated envelope enters the child inbox of a session that has no
// running turn, keryx starts a turn of origin `child-message` itself, inside the
// server, the way a Telegram line already starts one. That turn's drain at turn
// start delivers the inbox (§6.1); an empty drain ends it with no model call.
// The client is only told: `_keryx/child_wake { sessionId, pending, started }`.
//
// A per-session counter caps consecutive automatic wakes with the terminal
// shell's rule (`consecutiveAutoWakes`, `resolveMaxAutoWake()`: default 5,
// `KERYX_SHELL_MAX_AUTO_WAKE`, `0` disables). At the cap no turn starts, the
// client is told `started: false`, and the envelopes wait in the inbox for the
// next turn. An operator prompt resets the counter.
//
// This module holds the decision and the state; the server supplies the I/O
// through `ChildWakeHost`.

/** `_keryx/child_wake` (§7.3). `finished` is this module's addition: the end of a started wake turn (see below). */
export interface ChildWakeNotice {
  readonly sessionId: string;
  /** Envelopes waiting in the session's child inbox. */
  readonly pending: number;
  /** keryx started a wake turn (true) or did not because of the cap (false). */
  readonly started: boolean;
  /**
   * Sent once when a wake turn keryx started has ended, whichever way. Not in §7.3: the server starts the turn,
   * so no `session/prompt` reply ever tells the client it ended, and the Desktop client (lane 2B) reads this
   * field to clear the busy state the `started: true` notice set.
   */
  readonly finished?: true;
}

/** What the server gives the wake. */
export interface ChildWakeHost {
  /** No running turn, not opening, not shutting down, still held by this instance: a turn may start now. */
  readonly canStart: (sessionId: string) => boolean;
  /** The size of the session's child inbox now. */
  readonly pending: (sessionId: string) => number;
  /** The cap on consecutive automatic wakes (`resolveMaxAutoWake()`). Read at each decision. */
  readonly maxAutoWake: () => number;
  /**
   * Starts a turn of origin `child-message` through the server's prompt path. The returned promise settles when
   * the turn has ended, or rejects when the server refused to start it.
   */
  readonly startTurn: (sessionId: string) => Promise<unknown>;
  /** Sends `_keryx/child_wake` to a client that declared `managedChildren`; a no-op for any other. */
  readonly notify: (notice: ChildWakeNotice) => void;
  readonly logError?: (message: string) => void;
}

/** What one inbox message led to (for tests and logs). */
export type ChildWakeOutcome =
  /** Nothing waits: a `child_wait` or a running turn's drain took it already. */
  | "empty"
  /** A wake turn is starting or running for this session; it (or its end) delivers the message. */
  | "wake-pending"
  /** A turn runs or the session cannot take one; that turn's drains deliver the message. */
  | "busy"
  /** At the cap: no turn, `started: false`, the message waits for the next turn. */
  | "capped"
  /** A wake turn was started, `started: true`. */
  | "started";

export class ChildWakeController {
  /** Consecutive automatic wakes per session since the last operator prompt. */
  private readonly counts = new Map<string, number>();
  /** The wake turn of a session that is starting or running; set before the turn takes its slot. */
  private readonly waking = new Map<string, symbol>();

  constructor(private readonly host: ChildWakeHost) {}

  /** Consecutive automatic wakes of a session since its last operator prompt. */
  count(sessionId: string): number {
    return this.counts.get(sessionId) ?? 0;
  }

  /** Whether a wake turn of the session is starting or running. */
  isWaking(sessionId: string): boolean {
    return this.waking.has(sessionId);
  }

  /** §6.3 step 1: an escalated envelope entered the inbox; `pending` is the inbox size after it. */
  inboxMessage(sessionId: string, pending: number): ChildWakeOutcome {
    if (pending <= 0) return "empty";
    // A second envelope while the first one's wake turn is still taking its slot: that turn drains both.
    if (this.waking.has(sessionId)) return "wake-pending";
    if (!this.host.canStart(sessionId)) return "busy";
    const done = this.count(sessionId);
    if (done >= this.host.maxAutoWake()) {
      this.host.notify({ sessionId, pending, started: false });
      return "capped";
    }
    this.counts.set(sessionId, done + 1);
    const token = Symbol(sessionId);
    this.waking.set(sessionId, token);
    this.host.notify({ sessionId, pending, started: true });
    let task: Promise<unknown>;
    try {
      task = this.host.startTurn(sessionId);
    } catch (error) {
      task = Promise.reject(error);
    }
    // The normal end is `turnEnded`, called by the turn itself. This catches a turn the server refused before it
    // took its slot, so the client is never left showing a busy session nothing runs in.
    task.then(
      () => this.settle(sessionId, token),
      (error: unknown) => {
        this.host.logError?.(`child wake: the wake turn of session ${sessionId} did not run: ${error instanceof Error ? error.message : String(error)}`);
        this.settle(sessionId, token);
      },
    );
    return "started";
  }

  /**
   * A turn of the session ended and freed its slot. A wake turn is announced finished. Unless the operator
   * cancelled it, the inbox is looked at again: an envelope that arrived after the turn's last drain would
   * otherwise wait with nobody to start a turn for it.
   */
  turnEnded(sessionId: string, turn: { readonly wake: boolean; readonly cancelled: boolean }): ChildWakeOutcome | undefined {
    if (turn.wake) {
      const token = this.waking.get(sessionId);
      if (token !== undefined) this.settle(sessionId, token);
    }
    if (turn.cancelled) return undefined;
    return this.inboxMessage(sessionId, this.host.pending(sessionId));
  }

  /** §6.3: an operator prompt resets the counter. */
  operatorPrompt(sessionId: string): void {
    this.counts.delete(sessionId);
  }

  /** The session was released: its counter goes with it. */
  forget(sessionId: string): void {
    this.counts.delete(sessionId);
    this.waking.delete(sessionId);
  }

  private settle(sessionId: string, token: symbol): void {
    if (this.waking.get(sessionId) !== token) return;
    this.waking.delete(sessionId);
    this.host.notify({ sessionId, pending: this.host.pending(sessionId), started: true, finished: true });
  }
}
