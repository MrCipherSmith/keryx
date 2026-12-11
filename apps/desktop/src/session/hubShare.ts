// The opt-in live share of one session to the Team Hub, as the window sees it: keryx's state updates and
// the turns the Hub starts. Mirrors `KERYX_HUB_SHARE_UPDATE` / `KERYX_HUB_SHARE_TURN_UPDATE` in
// src/acp/protocol.ts (the wire is the contract, so these are copies, not imports; hubContract.test.ts holds the
// copies to keryx's own names).

import { COMMAND_METHOD } from "../acp/commands";
import type { SessionUpdate } from "../acp/types";

/** The state update, and the extension keryx lists in `initialize._meta.keryx.extensions` when it can share. */
export const HUB_SHARE = "_keryx/hub_share";
export const HUB_SHARE_TURN = "_keryx/hub_share/turn";

export const HUB_SHARE_STATES = ["off", "connecting", "shared", "lost"] as const;
const STATES = HUB_SHARE_STATES;
export type HubShareState = (typeof STATES)[number];

/** Which way a `hub on` / `hub off` command turns the share. */
export type HubShareDirection = "on" | "off";

/**
 * What the window shows for one session's share. `pending` is the window's one command for the session that is not
 * over (in flight, or held after a lost answer); it always carries the command's direction.
 */
export type HubShareView = {
  /** As keryx last said it; never the window's guess. */
  state: HubShareState;
  /** The last command's answer when it did not do what was asked (the folder is not enrolled, a refusal, a failure). */
  note: string | null;
} & ({ pending: false } | { pending: true; command: HubShareDirection });

export const HUB_SHARE_IDLE: HubShareView = { state: "off", pending: false, note: null };

export const HUB_SHARE_LABEL: Readonly<Record<HubShareState, string>> = {
  off: "Off",
  connecting: "Connecting…",
  shared: "Shared",
  lost: "Connection lost",
};

/**
 * What the label says while a `hub on` / `hub off` command has no answer yet. keryx sends its state update before it
 * answers, so the word comes from the command's direction, never from the state: a turn-on shows "Connecting…" until
 * keryx reports something else (then that state), a turn-off shows "Stopping…" whatever it has reported.
 */
const PENDING_LABEL = { on: "Connecting…", off: "Stopping…" } as const;

/** The label for one session's share: its state, or the command in flight. */
export function hubShareLabel(share: HubShareView): string {
  if (!share.pending) return HUB_SHARE_LABEL[share.state];
  if (share.command === "off") return PENDING_LABEL.off;
  return share.state === "off" ? PENDING_LABEL.on : HUB_SHARE_LABEL[share.state];
}

/**
 * How long the switch waits for keryx's answer to a command before it says the answer did not come, and how long
 * after that the session takes no second command while keryx may still be applying the first. Read at each use,
 * so a test can shorten them.
 */
export const hubShareTimeouts = { commandMs: 15_000, holdMs: 60_000 };

/** The switch goes through `_keryx/command`, so this keryx must serve both. */
export function supportsHubShare(extensions: readonly string[]): boolean {
  return extensions.includes(HUB_SHARE) && extensions.includes(COMMAND_METHOD);
}

/** The state a `_keryx/hub_share` update carries; null for any other update or an unknown state. */
export function readHubShareState(update: SessionUpdate): HubShareState | null {
  if (update.sessionUpdate !== HUB_SHARE) return null;
  const share = (update as { hubShare?: unknown }).hubShare;
  if (!share || typeof share !== "object") return null;
  const value = (share as { state?: unknown }).state;
  return STATES.find((state) => state === value) ?? null;
}

/** The arguments of `/remote-control` that turn the share on or off. */
export function hubShareArgs(on: boolean): string {
  return on ? "hub on" : "hub off";
}

/** keryx's one-line answer without its leading mark, for a notice. */
export function hubShareAnswer(text: unknown): string {
  return typeof text === "string" ? text.replace(/^\s*◇\s*/, "").trim() : "";
}

/**
 * Whether a state keryx reports is the outcome of a command of this direction: `off` for a turn-off, `connecting` or
 * `shared` for a turn-on. `lost` is keryx's own reconnect and answers neither; a state equal to the one keryx reported
 * last (`last`, undefined when it reported none) is a re-send, not news.
 */
export function hubShareOutcome(command: HubShareDirection, state: HubShareState, last: HubShareState | undefined): boolean {
  if (state === last) return false;
  return command === "off" ? state === "off" : state === "connecting" || state === "shared";
}

/**
 * One session's command. The object is the command's generation: a later command of the session, and the session
 * loaded again after a release, have another one (`HubShareCommands.owns`).
 */
export interface HubShareCommand {
  readonly command: HubShareDirection;
  /** `flight`: the request has no answer yet. `held`: the answer was lost and keryx may still apply the command. */
  phase: "flight" | "held";
  /** keryx reported the command's outcome while it was in flight, so a lost answer leaves nothing to wait for. */
  settled: boolean;
  /** Calls the held phase's backstop off. */
  stop?: () => void;
}

/** Runs `run` after `ms`; the function it returns calls that off. */
export type Later = (run: () => void, ms: number) => () => void;

const onTheClock: Later = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * The window's `hub on` / `hub off` commands: at most one per session, from the click until the command is over.
 * Everything a command owns (that it is in flight, its hold, the hold's timer) is in its one record, so ending the
 * record ends all of it: by the answer, by a state that is its outcome, by the backstop, or by `drop` when the
 * session is released or the connection is replaced. A session takes a command exactly when it has no record.
 */
export class HubShareCommands {
  private readonly bySession = new Map<string, HubShareCommand>();

  /** `later` is the hold's clock: the real one unless a test gives its own, as `HubSessions` takes it. */
  constructor(private readonly later: Later = onTheClock) {}

  /** A command starts. Null when the session's earlier one is not over: one at a time. */
  begin(sessionId: string, command: HubShareDirection): HubShareCommand | null {
    if (this.bySession.has(sessionId)) return null;
    const record: HubShareCommand = { command, phase: "flight", settled: false };
    this.bySession.set(sessionId, record);
    return record;
  }

  /**
   * Whether `record` is still the session's command. False once it ended or was dropped, also when the session has a
   * newer command since: a request's continuation asks this after its await and does nothing when it is false.
   */
  owns(sessionId: string, record: HubShareCommand): boolean {
    return this.bySession.get(sessionId) === record;
  }

  /**
   * keryx reported `state` for the session, having reported `last` before. A state that is the command's outcome
   * (`hubShareOutcome`) settles a command in flight (its answer decides the rest) and ends a held one. Returns true
   * when it ended a held command, so the caller frees the switch.
   */
  report(sessionId: string, state: HubShareState, last: HubShareState | undefined): boolean {
    const record = this.bySession.get(sessionId);
    if (!record || !hubShareOutcome(record.command, state, last)) return false;
    if (record.phase === "flight") {
      record.settled = true;
      return false;
    }
    return this.end(sessionId, record);
  }

  /** The answer was lost with no outcome reported: the command is held until `report`, `drop` or `ms` pass (`onBackstop`). */
  hold(sessionId: string, record: HubShareCommand, ms: number, onBackstop: () => void): boolean {
    if (!this.owns(sessionId, record) || record.phase !== "flight") return false;
    record.phase = "held";
    record.stop = this.later(() => {
      if (this.end(sessionId, record)) onBackstop();
    }, ms);
    return true;
  }

  /** The command is over. False when it already was. */
  end(sessionId: string, record: HubShareCommand): boolean {
    if (!this.owns(sessionId, record)) return false;
    record.stop?.();
    this.bySession.delete(sessionId);
    return true;
  }

  /** A session was released, or (no argument) the connection was replaced or the window closed: its commands end now. */
  drop(sessionId?: string): void {
    for (const [id, record] of this.bySession) {
      if (sessionId !== undefined && id !== sessionId) continue;
      record.stop?.();
      this.bySession.delete(id);
    }
  }
}
