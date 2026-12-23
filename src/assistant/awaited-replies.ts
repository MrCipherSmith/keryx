// The replies the assistant chat waits on, kept over a restart of its process.
//
// A send to a project's session promises the owner the session's reply. The process that sent it waits in memory, and
// what Keryx Desktop reports goes to that process only. So each send whose reply is awaited has a record here, from the
// moment the session took the text until the chat's turn about the reply is over. A process that opens the chat later
// finds the reply in the project session's own files (`src/acp/assistant-reply-recovery.ts`).
//
// One file in the assistant folder, which every agent call that touches it asks the owner for (lib/owner-files.ts). The
// task is redacted and clipped by the sender; the reply is never kept here.

import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { assistantDirPath, ensureAssistantDir } from "./paths";

/** The records kept at once; past this the oldest goes. */
export const AWAITED_REPLIES_MAX = 64;
/** The turns kept as not a send's own; past this the oldest goes. */
export const AWAITED_NOT_TURNS_MAX = 64;
/** The turns a reply may start: one that ends the process each time must not do so for ever. */
export const AWAITED_REPLY_TRIES_MAX = 3;

export interface AwaitedReply {
  /** The id of the `send_to_project` request, new for every send. */
  readonly requestId: string;
  readonly chatSession: string;
  readonly projectSessionId: string;
  readonly project: string;
  /** When it was sent. */
  readonly at: string;
  /** What was sent, redacted and clipped (`sessionTaskField`). */
  readonly task?: string;
  /** Whether `task` was cut, so only its head is known. Absent on a record written before it. */
  readonly clipped?: boolean;
  /** The turns this send did not start: when each turn began that answered another send of the same text to the session. */
  readonly notTurns?: readonly string[];
  /** Where the work began (`work-origin.ts`); a word that is not known asks. */
  readonly origin?: string;
  readonly errand?: string;
  /** The process that held the session when it took the text: once it is gone, so is a turn it had not finished. */
  readonly holder?: string;
  /** The turns the reply has started, none of which is known to be over. */
  readonly tries?: number;
  /** The done card that told Telegram of the end already. */
  readonly card?: string;
}

const fileOf = (dir: string | undefined): string => path.join(assistantDirPath(dir), "awaited-replies.json");

function isAwaited(value: unknown): value is AwaitedReply {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  const text = (key: string, needed = false): boolean => (entry[key] === undefined ? !needed : typeof entry[key] === "string");
  return (
    ["requestId", "chatSession", "projectSessionId", "project", "at"].every((key) => text(key, true)) &&
    Number.isFinite(Date.parse(String(entry["at"]))) &&
    ["task", "origin", "errand", "holder", "card"].every((key) => text(key)) &&
    (entry["clipped"] === undefined || typeof entry["clipped"] === "boolean") &&
    (entry["notTurns"] === undefined || (Array.isArray(entry["notTurns"]) && entry["notTurns"].every((at) => typeof at === "string"))) &&
    (entry["tries"] === undefined || Number.isInteger(entry["tries"]))
  );
}

/**
 * Every record, oldest send first. A file that cannot be read has none: a reply lost to it is not worth a stopped chat.
 * `damaged` hears that the file, or a record in it, was there and could not be read: the next write drops it.
 */
export function readAwaitedReplies(dir: string | undefined, damaged?: () => void): readonly AwaitedReply[] {
  const read = readConfigFile(fileOf(dir));
  if (!read.ok) {
    if (read.reason !== "absent") damaged?.();
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    // Said below: not a list.
  }
  const all = Array.isArray(parsed) ? parsed.filter(isAwaited) : [];
  if (!Array.isArray(parsed) || all.length < parsed.length) damaged?.();
  return all;
}

function change(dir: string | undefined, next: (all: readonly AwaitedReply[]) => readonly AwaitedReply[], damaged?: () => void): readonly AwaitedReply[] {
  ensureAssistantDir(dir);
  const file = fileOf(dir);
  const changed = withFileLock(`${file}.lock`, () => {
    const all = readAwaitedReplies(dir, damaged);
    const kept = next(all);
    if (kept !== all) writeOwnerOnlyFileAtomic(file, `${JSON.stringify(kept, null, 2)}\n`);
    return kept;
  });
  if (changed === null) throw new Error("another process is writing the awaited replies");
  return changed;
}

export function keepAwaitedReply(dir: string | undefined, reply: AwaitedReply, damaged?: () => void): void {
  change(dir, (all) => [...all.filter((entry) => entry.requestId !== reply.requestId), reply].slice(-AWAITED_REPLIES_MAX), damaged);
}

/** The turn that began at `turn` answered send `requestId` to `projectSessionId`: the others `sameText` accepts did not start it. */
export function excludeAnsweredTurn(dir: string | undefined, answered: Pick<AwaitedReply, "requestId" | "projectSessionId">, turn: string, sameText: (other: AwaitedReply) => boolean): void {
  const other = (entry: AwaitedReply): boolean =>
    entry.requestId !== answered.requestId && entry.projectSessionId === answered.projectSessionId && entry.notTurns?.includes(turn) !== true && sameText(entry);
  if (!readAwaitedReplies(dir).some(other)) return;
  change(dir, (all) => all.map((entry) => (other(entry) ? { ...entry, notTurns: [...(entry.notTurns ?? []), turn].slice(-AWAITED_NOT_TURNS_MAX) } : entry)));
}

export function updateAwaitedReply(dir: string | undefined, requestId: string, patch: Partial<Pick<AwaitedReply, "tries" | "card">>): void {
  change(dir, (all) => (all.some((entry) => entry.requestId === requestId) ? all.map((entry) => (entry.requestId === requestId ? { ...entry, ...patch } : entry)) : all));
}

export function dropAwaitedReply(dir: string | undefined, requestId: string): void {
  // Before the lock: most ends are of sends this file never had.
  if (!readAwaitedReplies(dir).some((entry) => entry.requestId === requestId)) return;
  change(dir, (all) => all.filter((entry) => entry.requestId !== requestId));
}

/**
 * The replies chat `chatSession` waits on, with those of a chat nobody holds any more, which it takes over. Asked again
 * under the lock, so of two chats that both saw the old one gone, one gets them.
 */
export function takeAwaitedReplies(dir: string | undefined, chatSession: string, held: (chatSession: string) => boolean, damaged?: () => void): readonly AwaitedReply[] {
  const free = (entry: AwaitedReply): boolean => entry.chatSession !== chatSession && !held(entry.chatSession);
  const all = readAwaitedReplies(dir, damaged);
  const now = all.some(free) ? change(dir, (entries) => entries.map((entry) => (free(entry) ? { ...entry, chatSession } : entry))) : all;
  return now.filter((entry) => entry.chatSession === chatSession);
}
