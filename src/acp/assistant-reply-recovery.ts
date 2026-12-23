// A project session's reply that Keryx Desktop can no longer bring (assistant profile).
//
// Desktop reports the end of a turn only to the chat process that sent its text. After a restart of that process, or when
// the app or the project's window that watched the turn left, the reply is read from what the session's own keryx left on
// disk: the mark of a running turn (`session-turn-mark.ts`), the lease of the process that holds the session, and the
// history, which holds a text the assistant sent (`source: "assistant"`) once its turn is over.
//
// What is found becomes the same `ProjectReply` Desktop would have sent, and takes the same way from there: bounded,
// outside text for the model, settled once.

import { statSync } from "node:fs";
import path from "node:path";
import type { AwaitedReply } from "../assistant/awaited-replies";
import type { NormalizedMessage } from "../harness/provider/types";
import { sessionTurnWatch } from "../lib/session-turn-mark";
import { isInjectedUserMessage, loadArchive, resolveProjectRoot } from "../session";
import { resolveSessionLeaseTiming, sessionLeaseState } from "../session/lease";
import { sessionDir } from "../session/paths";
import { parseProjectReply, type ProjectReply } from "./assistant-project-replies";

/** How often a reply that is looked for is looked for. */
export const REPLY_RECOVERY_POLL_MS = 1_000;
/** A text whose session lives and never shows it (taken out of its queue unseen) is given up after this. */
export const REPLY_RECOVERY_MAX_MS = 24 * 60 * 60_000;

export const REPLY_SESSION_GONE = "the session was closed before the message was answered; what it had done by then is in the project";
const REPLY_NOT_FOUND = "the session never showed the message within a day; it may have been taken out of the session's queue";
const REPLY_UNREADABLE = "the session's history could not be read; if it answered, the answer is only in the session";
const REPLY_NO_WORDS = "its turn ended without a final message: it was stopped or it failed";

const squeezed = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What the turn that `task` started said last, or undefined while the history has no such turn. `after`: older messages are not it. */
export function replyInHistory(history: readonly NormalizedMessage[], task: string, after: number, taken: ReadonlySet<string>): { readonly at: string; readonly text: string } | undefined {
  const head = task.endsWith("…") ? task.slice(0, -1).trimEnd() : task;
  const start = history.findIndex(
    (message) => message.role === "user" && message.source === "assistant" && message.ts !== undefined && Date.parse(message.ts) >= after && !taken.has(message.ts) && squeezed(message.content).includes(head),
  );
  const at = history[start]?.ts;
  if (at === undefined) return undefined;
  const rest = history.slice(start + 1);
  const next = rest.findIndex((message) => message.role === "user" && !isInjectedUserMessage(message));
  const turn = next < 0 ? rest : rest.slice(0, next);
  const lastTool = turn.reduce((last, message, index) => (message.role === "tool" || (message.toolCalls?.length ?? 0) > 0 ? index : last), -1);
  const text = turn.slice(lastTool + 1).filter((message) => message.role === "assistant").map((message) => message.content.trim()).filter((said) => said.length > 0).join("\n\n");
  return { at, text };
}

/** Which process holds the session at `project` now, for the record of a send it just took. */
export function sessionHolder(project: string, sessionId: string, dataDir?: string): string | undefined {
  try {
    return sessionLeaseState(project, sessionId, dataDir).holder?.instanceId;
  } catch {
    return undefined;
  }
}

interface Watched {
  readonly wait: AwaitedReply;
  /** What Desktop said when it stopped watching: the reply when nothing better is found. */
  readonly closed?: ProjectReply;
  /** Since when the text looked lost. */
  lostSince?: number;
  /** The history file as it was read last: one that did not change is not read again. */
  stamp?: string;
  /** The history as it is now cannot be read. */
  unreadable?: boolean;
}

export interface ReplyRecoveryOptions {
  readonly dataDir?: string | undefined;
  readonly found: (reply: ProjectReply) => void;
  readonly logError: (message: string) => void;
  readonly now?: () => number;
  /** How long a session must look gone when it is not known which process had it. */
  readonly doubtMs?: number;
}

/** The awaited replies looked for on disk. `look` is one pass over them; the caller has the clock. */
export class ReplyRecovery {
  private readonly watched = new Map<string, Watched>();
  /** The turns already answered, by session: the same text sent twice is two turns. */
  private readonly taken = new Map<string, Set<string>>();
  private readonly now: () => number;

  constructor(private readonly options: ReplyRecoveryOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Look for the reply to `wait`. `closed`: Desktop said that none will come. */
  watch(wait: AwaitedReply, closed?: ProjectReply): void {
    this.watched.set(wait.requestId, { wait, ...(closed === undefined ? {} : { closed }) });
  }

  /** Its reply came another way, or nobody waits on it any more. */
  forget(requestId: string): void {
    this.watched.delete(requestId);
  }

  watching(): boolean {
    return this.watched.size > 0;
  }

  look(): void {
    for (const entry of [...this.watched.values()].sort((a, b) => Date.parse(a.wait.at) - Date.parse(b.wait.at))) {
      let reply: ProjectReply | undefined;
      try {
        reply = this.replyTo(entry);
      } catch (error) {
        // A file read while it is written, or a damaged one: looked at again until the wait is too old.
        this.logFailure(entry, error);
        reply = this.tooOld(entry);
      }
      if (reply === undefined) continue;
      this.watched.delete(entry.wait.requestId);
      this.options.found(reply);
    }
  }

  private reply({ wait }: Watched, fields: { status: ProjectReply["status"]; text?: string; reason?: string }): ProjectReply {
    const checked = parseProjectReply({ requestId: wait.requestId, projectSessionId: wait.projectSessionId, ...fields });
    return "invalid" in checked ? { requestId: wait.requestId, status: "closed", text: "" } : checked;
  }

  private logFailure({ wait }: Watched, error: unknown): void {
    this.options.logError(`the reply of session ${wait.projectSessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }

  private tooOld(entry: Watched): ProjectReply | undefined {
    return this.now() - Date.parse(entry.wait.at) > REPLY_RECOVERY_MAX_MS ? (entry.closed ?? this.reply(entry, { status: "closed", reason: REPLY_NOT_FOUND })) : undefined;
  }

  private replyTo(entry: Watched): ProjectReply | undefined {
    const { wait } = entry;
    const { dataDir } = this.options;
    const dir = sessionDir(resolveProjectRoot(wait.project), wait.projectSessionId, dataDir);
    // The lease first: a process that ends writes the history before it gives the lease back.
    const { state, holder } = sessionLeaseState(wait.project, wait.projectSessionId, dataDir);
    const files = sessionTurnWatch(dir);
    if (files.disturbed()) {
      // A turn runs, this text's or the one it waits behind.
      delete entry.lostSince;
      return undefined;
    }
    const stamp = stampOf(dir);
    if (stamp !== undefined && stamp !== entry.stamp && wait.task !== undefined) {
      const taken = this.taken.get(wait.projectSessionId) ?? new Set<string>();
      let history: NormalizedMessage[] | undefined;
      let failure: unknown;
      try {
        history = loadArchive(wait.project, wait.projectSessionId, dataDir);
      } catch (error) {
        failure = error;
      }
      // A turn that began or was written meanwhile: the next look reads it settled.
      if (files.disturbed()) return undefined;
      entry.stamp = stamp;
      entry.unreadable = history === undefined;
      if (history === undefined) this.logFailure(entry, failure);
      const said = history === undefined ? undefined : replyInHistory(history, wait.task, Date.parse(wait.at), taken);
      if (said !== undefined) {
        this.taken.set(wait.projectSessionId, taken.add(said.at));
        return this.reply(entry, said.text.length > 0 ? { status: "answered", text: said.text } : { status: "cancelled", reason: REPLY_NO_WORDS });
      }
    }
    const live = state === "live" || state === "mine";
    if (live && entry.unreadable !== true && entry.closed === undefined && (wait.holder === undefined || holder?.instanceId === wait.holder)) {
      // The process that took the text has the session still: the text waits in its queue.
      delete entry.lostSince;
      return this.tooOld(entry);
    }
    // Looked at twice, so the moment between two turns of the queue is not taken for the end. Longer when a process that
    // slept, or one that is not known, may still have the session.
    entry.lostSince ??= this.now();
    const sure = entry.unreadable !== true && (entry.closed !== undefined || (wait.holder !== undefined && state !== "stale"));
    if (this.now() - entry.lostSince < (sure ? REPLY_RECOVERY_POLL_MS / 2 : (this.options.doubtMs ?? resolveSessionLeaseTiming().staleMs))) return undefined;
    if (entry.unreadable === true) return this.reply(entry, { status: "closed", reason: REPLY_UNREADABLE });
    return entry.closed ?? this.reply(entry, { status: "closed", reason: REPLY_SESSION_GONE });
  }
}

function stampOf(dir: string): string | undefined {
  for (const name of ["archive.jsonl", "context.jsonl", "transcript.jsonl"]) {
    try {
      const { mtimeMs, size, ino } = statSync(path.join(dir, name));
      return `${name}:${mtimeMs}:${size}:${ino}`;
    } catch {
      // The next one.
    }
  }
  return undefined;
}
