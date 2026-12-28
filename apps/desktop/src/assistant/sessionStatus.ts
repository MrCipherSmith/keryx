// The sessions the assistant created in projects, as the Assistant screen lists them. keryx's status names them and
// says their state every 15 seconds; the windows of this app and the pending list know it at once, and win.

import { useEffect, useMemo, useState } from "react";
import type { CreatedSessionView, PendingView } from "../platform/assistant";
import { notViewedList } from "../platform/commands";
import { liveSessions, onLiveSessions, type LiveSession } from "../platform/liveSessions";

export type CreatedSessionStatus = "question" | "permission" | "waiting" | "working" | "background" | "notViewed" | "idle";
export type CreatedSessionGroupId = "needsYou" | "working" | "recent";

export interface CreatedSessionItem extends CreatedSessionView {
  status: CreatedSessionStatus;
}
export interface CreatedSessionGroup {
  id: CreatedSessionGroupId;
  label: string;
  items: CreatedSessionItem[];
}

export const CREATED_STATUS_LABEL: Record<CreatedSessionStatus, string> = {
  question: "Asks a question",
  permission: "Asks for permission",
  waiting: "Waits for you",
  working: "Working",
  background: "Background tasks run",
  notViewed: "Finished, not viewed",
  idle: "Idle",
};

const GROUP_LABEL: Record<CreatedSessionGroupId, string> = { needsYou: "Needs you", working: "Working", recent: "Recent" };

export function groupOf(status: CreatedSessionStatus): CreatedSessionGroupId {
  if (status === "question" || status === "permission" || status === "waiting") return "needsYou";
  return status === "working" || status === "background" ? "working" : "recent";
}

/** What the windows of this app know: the live work, and which finished sessions nobody has looked at. */
export interface SessionSignals {
  live: ReadonlyMap<string, LiveSession["status"]>;
  notViewed: ReadonlySet<string>;
}
export const NO_SIGNALS: SessionSignals = { live: new Map(), notViewed: new Set() };

export function statusOf(session: CreatedSessionView, pending: readonly PendingView[], signals: SessionSignals): CreatedSessionStatus {
  const live = signals.live.get(session.sessionId);
  if (live === "question" || live === "questionAndPermission") return "question";
  if (live === "permission" || live === "waiting") return live;
  const request = pending.find((p) => p.sessionId === session.sessionId);
  if (request) return request.requestKind === "question" ? "question" : request.requestKind === "permission" ? "permission" : "waiting";
  if (live) return live;
  // `waiting` in the status, but no request in the newer pending list: it was answered, and the turn goes on.
  if (session.state !== "idle") return "working";
  return signals.notViewed.has(session.sessionId) ? "notViewed" : "idle";
}

/** The sessions in their groups, each in the order keryx gave (the last active first); a group with none is left out. */
export function groupCreatedSessions(sessions: readonly CreatedSessionView[], pending: readonly PendingView[], signals: SessionSignals): CreatedSessionGroup[] {
  const items = sessions.map((session) => ({ ...session, status: statusOf(session, pending, signals) }));
  return (["needsYou", "working", "recent"] as const)
    .map((id) => ({ id, label: GROUP_LABEL[id], items: items.filter((item) => groupOf(item.status) === id) }))
    .filter((group) => group.items.length > 0);
}

/** The host calls the signals are read through; a test hands in its own. */
export interface SignalChannel {
  live: () => Promise<LiveSession[]>;
  notViewed: () => Promise<{ sessionId: string }[]>;
  listen: (handler: () => void) => Promise<() => void>;
}
const hostChannel: SignalChannel = { live: liveSessions, notViewed: notViewedList, listen: onLiveSessions };

/** The signals of every window of this app, read again when the host says that they may have changed. */
export function useSessionSignals(channel: SignalChannel = hostChannel): SessionSignals {
  const [text, setText] = useState("");
  useEffect(() => {
    let alive = true;
    let latest = 0;
    const read = async () => {
      const mine = ++latest;
      // A host without one of the commands gives none: the state keryx reports stands.
      const [live, seen] = await Promise.all([channel.live().catch(() => []), channel.notViewed().catch(() => [])]);
      if (!alive || mine !== latest) return;
      const next = {
        live: Array.isArray(live) ? live.map((s) => [s.sessionId, s.status]) : [],
        notViewed: Array.isArray(seen) ? seen.map((s) => s.sessionId) : [],
      };
      setText(next.live.length + next.notViewed.length === 0 ? "" : JSON.stringify(next));
    };
    const off = channel.listen(() => void read()).catch(() => () => {});
    void off.then(read);
    return () => { alive = false; void off.then((unlisten) => unlisten()); };
  }, [channel]);
  // The text stays the same while nothing changed, and so do the maps.
  return useMemo(() => {
    if (text === "") return NO_SIGNALS;
    const { live, notViewed } = JSON.parse(text) as { live: [string, LiveSession["status"]][]; notViewed: string[] };
    return { live: new Map([...live].reverse()), notViewed: new Set(notViewed) };
  }, [text]);
}
