// The project sessions the assistant chat drives: the ones it sent a text to, by session id, with the project and the
// title it knew. Written only by the assistant process (`flushDrivenSessions`, chat-mailbox.ts); read by the digest and
// by the cards that name a session. The assistant opens no Telegram topic for them: a session's topic, when it is
// shared, is the remote hub's (`hubSessionTopicUrl`, ../remote/hub-topics.ts).
//
// Until this file exists, the open records of `session-topics.json` stand in for it: before the topics moved to the
// hub, a driven session was one that had a topic there. The first write carries them over.

import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { readSessionTopics } from "./session-topics";

/** The newest sessions kept: the digest asks about a day, a card about a session that is open now. */
export const DRIVEN_SESSIONS_MAX = 500;
const NAME_MAX = 128;

/** A project session the assistant chat drives, as the chat process names it. */
export interface DrivenSession {
  sessionId: string;
  /** The project's root folder. */
  project: string;
  /** The session's title, when the chat process knows one. */
  title?: string;
}

export interface DrivenSessionRecord {
  sessionId: string;
  project: string;
  /** What a card calls it: "<project folder> · <title>". */
  name: string;
}

export interface DrivenSessionsRead {
  readonly records: DrivenSessionRecord[];
  /** The file as it reads, when only some of its rows are bad. */
  readonly damage?: string;
  /** What identifies the damage, when the file gave no rows at all. */
  readonly unusable?: string;
}

const storePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "driven-sessions.json");

function parse(value: unknown): DrivenSessionRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { sessionId, project, name } = value as Record<string, unknown>;
  return typeof sessionId === "string" && typeof project === "string" && typeof name === "string" ? { sessionId, project, name } : undefined;
}

function earlierDesign(dir: string | undefined): DrivenSessionsRead {
  const { records, ...damage } = readSessionTopics(dir);
  return { records: records.filter((record) => record.closed !== true).map(({ sessionId, project, name }) => ({ sessionId, project, name })), ...damage };
}

export function readDrivenSessions(dir: string | undefined): DrivenSessionsRead {
  const read = readConfigFile(storePath(dir));
  if (!read.ok) return isDefiniteAbsence(read.reason) ? earlierDesign(dir) : { records: [], unusable: read.reason };
  try {
    const stored = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    if (!Array.isArray(stored)) return { records: [], unusable: read.text };
    const records = stored.map(parse).filter((record) => record !== undefined);
    return { records, ...(records.length === stored.length ? {} : { damage: read.text }) };
  } catch {
    return { records: [], unusable: read.text };
  }
}

/** What a card calls `sessionId`, when the chat drives it. */
export function drivenSessionName(dir: string | undefined, sessionId: string): string | undefined {
  return readDrivenSessions(dir).records.find((record) => record.sessionId === sessionId)?.name;
}

function write(dir: string | undefined, records: DrivenSessionRecord[]): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(storePath(dir), `${JSON.stringify({ version: 1, records: records.slice(-DRIVEN_SESSIONS_MAX) }, null, 2)}\n`);
}

/** Remember that the chat drives `session`, as the newest one. */
export function rememberDrivenSession(dir: string | undefined, session: DrivenSession): void {
  const others = readDrivenSessions(dir).records.filter((record) => record.sessionId !== session.sessionId);
  write(dir, [...others, { sessionId: session.sessionId, project: session.project, name: nameOf(session) }]);
}

/** Give the sessions of the earlier design's topics a file of their own, before those topics are closed. */
export function carryOverDrivenSessions(dir: string | undefined): void {
  const read = readConfigFile(storePath(dir));
  if (!read.ok && isDefiniteAbsence(read.reason)) write(dir, earlierDesign(dir).records);
}

function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
}

/** "<project folder> · <session title, or the session id's first 8 characters>". */
function nameOf(session: DrivenSession): string {
  const folder = clean(path.basename(session.project)) || "project";
  const title = clean(session.title ?? "");
  const name = `${folder} · ${title !== "" ? title : session.sessionId.slice(0, 8)}`;
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}
