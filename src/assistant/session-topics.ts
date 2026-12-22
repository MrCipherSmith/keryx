// One forum topic per DRIVEN session (owner decision, 2026-12-18): a project session the assistant chat sent a text to
// gets a topic of its own, named "<project> · <session>". Everything about that session (its question and approval
// cards, the assistant's relay of its replies) is posted in the machine topic AND copied into the session's topic, and
// what the operator writes in the session's topic goes to the assistant chat with the project and the session named.
//
// The store is the assistant's own file, written only by the assistant process (it holds the bot). The chat process
// tells it which sessions it drives through the `session-driven` mailbox (chat-mailbox.ts). Keyed by session id and
// chat, read from disk on every use, never cached, like the machine topic id.
//
// The topics of the earlier design (one per project, project-topics.ts) are kept as they are: a message written in one
// still reaches the assistant with its project named, and nothing new is posted there.
//
// Cleanup, stated honestly: a topic whose project folder is gone is renamed "(gone)" and closed
// (`closeGoneTopics`). What happens to the topic of a session that was archived or deleted is not decided yet (owner,
// 2026-12-18); `sessionTopicRetired` is where that rule goes.

import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";

/** Telegram caps a forum topic name at 128 characters. */
export const TOPIC_NAME_MAX = 128;
/** What a closed topic's name ends with. */
export const GONE_SUFFIX = " (gone)";

export interface SessionTopicRecord {
  sessionId: string;
  /** The project's root folder. */
  project: string;
  chatId: number;
  threadId: number;
  name: string;
  /** The topic was renamed "(gone)" and closed: nothing is posted there any more. */
  closed?: true;
}

/** A project session the assistant chat drives, as the chat process names it. */
export interface DrivenSession {
  sessionId: string;
  project: string;
  /** The session's title, when the chat process knows one. */
  title?: string;
  /** The topic's name, when it had one before (a topic Telegram lost is created again under it). */
  name?: string;
}

const storePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "session-topics.json");

function parse(value: unknown): SessionTopicRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const { sessionId, project, chatId, threadId, name, closed } = raw;
  if (typeof sessionId !== "string" || typeof project !== "string" || typeof name !== "string") return undefined;
  if (!Number.isFinite(chatId) || !Number.isFinite(threadId)) return undefined;
  return { sessionId, project, name, chatId: chatId as number, threadId: threadId as number, ...(closed === true ? { closed: true as const } : {}) };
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

/** A missing or unreadable file is an empty set: the topics are simply created again. */
export function listSessionTopics(dir: string | undefined): SessionTopicRecord[] {
  return readSessionTopics(dir).records;
}

function writeRecords(dir: string | undefined, records: SessionTopicRecord[]): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(storePath(dir), `${JSON.stringify({ version: 1, records }, null, 2)}\n`);
}

const same = (record: SessionTopicRecord, sessionId: string, chatId: number): boolean => record.sessionId === sessionId && record.chatId === chatId;

/** The open topic of `sessionId` in `chatId`, read from disk now. */
export function readSessionTopic(dir: string | undefined, sessionId: string, chatId: number): SessionTopicRecord | undefined {
  const record = listSessionTopics(dir).find((candidate) => same(candidate, sessionId, chatId));
  return record?.closed === true ? undefined : record;
}

/** The session a topic of `chatId` belongs to (closed ones included); `undefined` for any other topic. */
export function sessionOfThread(dir: string | undefined, chatId: number, threadId: number): SessionTopicRecord | undefined {
  return listSessionTopics(dir).find((record) => record.chatId === chatId && record.threadId === threadId);
}

export function saveSessionTopic(dir: string | undefined, saved: SessionTopicRecord): void {
  writeRecords(dir, [...listSessionTopics(dir).filter((record) => !same(record, saved.sessionId, saved.chatId)), saved]);
}

export function forgetSessionTopic(dir: string | undefined, sessionId: string, chatId: number): void {
  writeRecords(dir, listSessionTopics(dir).filter((record) => !same(record, sessionId, chatId)));
}

function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
}

/** "<project folder> · <session title, or the session id's first 8 characters>", within Telegram's limit. */
export function sessionTopicName(session: DrivenSession): string {
  const folder = clean(path.basename(session.project)) || "project";
  const title = clean(session.title ?? "");
  const label = title !== "" ? title : session.sessionId.slice(0, 8);
  const name = `${folder} · ${label}`;
  return name.length > TOPIC_NAME_MAX ? `${name.slice(0, TOPIC_NAME_MAX - 1)}…` : name;
}

/** A name with the "(gone)" mark, within Telegram's limit. */
export function goneName(name: string): string {
  if (name.endsWith(GONE_SUFFIX)) return name;
  const room = TOPIC_NAME_MAX - GONE_SUFFIX.length;
  return `${name.length > room ? `${name.slice(0, room - 1)}…` : name}${GONE_SUFFIX}`;
}

/**
 * Whether the topic of a session should be retired because the session itself was archived or deleted. Not decided
 * yet (owner, 2026-12-18): nothing is retired for that reason today. When the rule is settled, `closeGoneTopics`
 * already closes every record this returns true for.
 */
export function sessionTopicRetired(_record: SessionTopicRecord): boolean {
  return false;
}
