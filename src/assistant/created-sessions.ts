// The project sessions the assistant chat created: the ones it opened with a send, not every session it wrote to
// (those are driven-sessions.ts). Keryx Desktop's Assistant screen lists them.
//
// Written by the chat process itself when Desktop answers the send, so the list does not depend on the background
// process or on Telegram, which driven-sessions.json does. The state of a session is never stored here: it is read from
// the session's own files each time the list is built.
//
// The assistant's text never names a project's session (`source: "assistant"`, session/store.ts), so a session it
// created stays "New session" until a person writes in it. `task` keeps the start of the text that opened it: the list
// needs a name. It is redacted before it is written.

import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { sessionTurnOpen } from "../lib/session-turn-mark";
import { redactSensitiveText } from "../security/service";
import { readSessionFlags } from "../session/organize";
import { sessionDir } from "../session/paths";
import { isInjectedUserMessage, listSessions, loadArchive, type SessionSummary, titleFromPrompt } from "../session/store";
import { pendingCountsBySession } from "./broker";
import { readDrivenSessions } from "./driven-sessions";
import { assistantDirPath, ensureAssistantDir } from "./paths";

/** The newest records kept. */
export const CREATED_SESSIONS_MAX = 200;
/** The rows the list shows: Desktop reads the status through a bounded pipe. */
export const CREATED_SESSIONS_SHOWN_MAX = 30;
/** How many of the sessions driven before this file existed are looked at once. */
const CARRY_OVER_MAX = 30;

export interface CreatedSessionRecord {
  readonly sessionId: string;
  /** The project's root folder. */
  readonly project: string;
  /** The start of the text that opened the session, redacted. */
  readonly task: string;
  readonly createdAt: string;
}

/** `waiting`: a request of the session waits for the owner. `working`: its turn runs. `idle`: neither. */
export type CreatedSessionState = "waiting" | "working" | "idle";

export interface CreatedSessionRow {
  readonly sessionId: string;
  readonly project: string;
  readonly name: string;
  readonly state: CreatedSessionState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const storePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "created-sessions.json");

function isRecord(value: unknown): value is CreatedSessionRecord {
  if (typeof value !== "object" || value === null) return false;
  const { sessionId, project, task, createdAt } = value as Record<string, unknown>;
  // The id becomes a folder name below.
  return typeof sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId) && typeof project === "string" && path.isAbsolute(project)
    && typeof task === "string" && typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt));
}

/** The records, oldest first. A missing or unreadable file, or a bad row, gives none. */
export function readCreatedSessions(dir: string | undefined): readonly CreatedSessionRecord[] {
  const read = readConfigFile(storePath(dir));
  if (!read.ok) return [];
  try {
    const stored = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    return Array.isArray(stored) ? stored.filter(isRecord) : [];
  } catch {
    return [];
  }
}

function add(dir: string | undefined, added: readonly CreatedSessionRecord[]): void {
  const valid = added.filter(isRecord);
  if (valid.length === 0) return;
  ensureAssistantDir(dir);
  const file = storePath(dir);
  const done = withFileLock(`${file}.lock`, () => {
    const known = readCreatedSessions(dir);
    const ids = new Set(known.map((record) => record.sessionId));
    const records = [...known, ...valid.filter((record) => !ids.has(record.sessionId))].slice(-CREATED_SESSIONS_MAX);
    writeOwnerOnlyFileAtomic(file, `${JSON.stringify({ version: 1, records }, null, 2)}\n`);
    return true;
  });
  if (done === null) throw new Error("another process is writing the created sessions");
}

const taskOf = (text: string): string => titleFromPrompt(redactSensitiveText(text));

export interface OpenedSend {
  readonly sessionId: string;
  readonly project: string;
  /** What was sent. */
  readonly text: string;
  readonly sentAt: Date;
  /** The send asked for a new session. Without it the session counts only when it began after the send. */
  readonly newSession: boolean;
}

/** Remember the session a send went to, when the send created it. A session already known keeps its first record. */
export function rememberCreatedSession(dir: string | undefined, send: OpenedSend, dataDir?: string): void {
  if (!send.newSession) {
    const began = listSessions(send.project, dataDir).find((summary) => summary.id === send.sessionId)?.createdAt;
    if (began === undefined || !(Date.parse(began) >= send.sentAt.getTime())) return;
  }
  add(dir, [{ sessionId: send.sessionId, project: send.project, task: taskOf(send.text), createdAt: send.sentAt.toISOString() }]);
}

/**
 * Sessions created before this file existed: of the newest driven ones, those whose first message is the assistant's.
 * Once the file is there it does nothing.
 */
export function carryOverCreatedSessions(dir: string | undefined, dataDir?: string): void {
  const read = readConfigFile(storePath(dir));
  if (read.ok || !isDefiniteAbsence(read.reason)) return;
  const found: CreatedSessionRecord[] = [];
  for (const { sessionId, project } of readDrivenSessions(dir).records.slice(-CARRY_OVER_MAX)) {
    try {
      const first = loadArchive(project, sessionId, dataDir).find((message) => message.role === "user" && !isInjectedUserMessage(message));
      if (first?.source !== "assistant" || first.ts === undefined) continue;
      found.push({ sessionId, project, task: taskOf(first.content), createdAt: first.ts });
    } catch {
      // A session that cannot be read is not listed.
    }
  }
  add(dir, found);
}

const UNNAMED = new Set(["New session", "Untitled session", "Untitled"]);

/** The sessions the assistant created that still exist and are not archived, the last active first. */
export function listCreatedSessions(dir: string | undefined, dataDir?: string): readonly CreatedSessionRow[] {
  const byProject = new Map<string, CreatedSessionRecord[]>();
  for (const record of readCreatedSessions(dir)) byProject.set(record.project, [...(byProject.get(record.project) ?? []), record]);
  if (byProject.size === 0) return [];
  const pending = pendingCountsBySession(dir);
  const rows: CreatedSessionRow[] = [];
  for (const [project, records] of byProject) {
    let stored: Map<string, SessionSummary>;
    try {
      stored = new Map(listSessions(project, dataDir).map((summary) => [summary.id, summary]));
    } catch {
      continue;
    }
    for (const { sessionId, task, createdAt } of records) {
      const summary = stored.get(sessionId);
      // Moved to the trash, or its project folder is gone.
      if (summary === undefined) continue;
      const folder = sessionDir(project, sessionId, dataDir);
      if (readSessionFlags(folder).archivedAt !== undefined) continue;
      rows.push({
        sessionId,
        project,
        name: UNNAMED.has(summary.title) ? task : summary.title,
        state: (pending.get(sessionId) ?? 0) > 0 ? "waiting" : sessionTurnOpen(folder) ? "working" : "idle",
        createdAt,
        updatedAt: summary.updatedAt,
      });
    }
  }
  return rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, CREATED_SESSIONS_SHOWN_MAX);
}
