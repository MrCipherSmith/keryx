// The topics the assistant opened for each session it drove (2026-12-18 to 2026-12-24). None is created any more and
// nothing is posted to one: a session's topic belongs to the remote hub, and what the assistant says about a session
// goes to its general topic. The records stay for two readers: the pass that closes the topics still open
// (topic-migration.ts), and the inbound side, which names the session of a message written in one before it is closed.
//
// The store is the assistant's own file, written only by the assistant process, keyed by session id and chat, read
// from disk on every use.

import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";

export interface SessionTopicRecord {
  sessionId: string;
  /** The project's root folder. */
  project: string;
  chatId: number;
  threadId: number;
  name: string;
  /** The last message, which says where to write now, is in the topic. */
  movedNote?: true;
  /** The topic is closed: nothing is read from it. */
  closed?: true;
}

const storePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "session-topics.json");

function parse(value: unknown): SessionTopicRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const { sessionId, project, chatId, threadId, name, movedNote, closed } = raw;
  if (typeof sessionId !== "string" || typeof project !== "string" || typeof name !== "string") return undefined;
  if (!Number.isFinite(chatId) || !Number.isFinite(threadId)) return undefined;
  return { sessionId, project, name, chatId: chatId as number, threadId: threadId as number, ...(movedNote === true ? { movedNote: true as const } : {}), ...(closed === true ? { closed: true as const } : {}) };
}

/** The stored records, and what identifies the damage: `unusable` when the file gave none, `damage` when only some rows are bad. */
export function readSessionTopics(dir: string | undefined): { readonly records: SessionTopicRecord[]; readonly damage?: string; readonly unusable?: string } {
  const read = readConfigFile(storePath(dir));
  if (!read.ok) return isDefiniteAbsence(read.reason) ? { records: [] } : { records: [], unusable: read.reason };
  try {
    const stored = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    if (!Array.isArray(stored)) return { records: [], unusable: read.text };
    const records = stored.map(parse).filter((record) => record !== undefined);
    return { records, ...(records.length === stored.length ? {} : { damage: read.text }) };
  } catch {
    return { records: [], unusable: read.text };
  }
}

/** A missing or unreadable file is an empty set. */
export function listSessionTopics(dir: string | undefined): SessionTopicRecord[] {
  return readSessionTopics(dir).records;
}

function writeRecords(dir: string | undefined, records: SessionTopicRecord[]): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(storePath(dir), `${JSON.stringify({ version: 1, records }, null, 2)}\n`);
}

const same = (record: SessionTopicRecord, sessionId: string, chatId: number): boolean => record.sessionId === sessionId && record.chatId === chatId;

/** The session a topic of `chatId` belongs to (closed ones included); `undefined` for any other topic. */
export function sessionOfThread(dir: string | undefined, chatId: number, threadId: number): SessionTopicRecord | undefined {
  return listSessionTopics(dir).find((record) => record.chatId === chatId && record.threadId === threadId);
}

export function saveSessionTopic(dir: string | undefined, saved: SessionTopicRecord): void {
  writeRecords(dir, [...listSessionTopics(dir).filter((record) => !same(record, saved.sessionId, saved.chatId)), saved]);
}
