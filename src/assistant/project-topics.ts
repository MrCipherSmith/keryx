// The project topics of the earlier design (operator choice 2026-12-17, replaced 2026-12-18 by one topic per driven
// session, session-topics.ts). Nothing new is posted to them and none is created any more. What is kept: a message an
// allowed user writes in one still reaches the assistant chat with its project named (callbacks.ts), until the pass that
// closes these topics has reached it (topic-migration.ts).
//
// The store is the assistant's own file, keyed by project PATH. Like the machine topic id, a record is read from disk
// on every use, never cached.

import { readFileSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantProjectTopicsPath, ensureAssistantDir } from "./paths";
const AGENT_WORKTREE = /^(.*?)[/\\]\.(?:claude|keryx)[/\\]worktrees[/\\][^/\\]+/;
const GIT_WORKTREE_DIR = /^(.*)[/\\]\.git[/\\]worktrees[/\\][^/\\]+[/\\]?$/;

/**
 * The repository a path belongs to: a worktree gives its main checkout, so both share one topic. An agent
 * worktree is read from the path (it may be gone already); any other from the `gitdir:` line of its `.git` file.
 * Anything else is the path itself.
 */
export function repositoryRoot(project: string): string {
  const agent = AGENT_WORKTREE.exec(project)?.[1];
  if (agent !== undefined && agent !== "") return agent;
  const root = path.resolve(project);
  try {
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(path.join(root, ".git"), "utf8"))?.[1];
    const main = gitdir === undefined ? undefined : GIT_WORKTREE_DIR.exec(path.resolve(root, gitdir))?.[1];
    if (main !== undefined && main !== "") return main;
  } catch {
    // `.git` is a directory, or there is none: not a worktree.
  }
  return root;
}

export interface ProjectTopicRecord {
  project: string;
  chatId: number;
  threadId: number;
  name: string;
  /** The last message, which says where to write now, is in the topic. */
  movedNote?: true;
  /** The topic is closed: nothing is read from it. */
  closed?: true;
}

function parse(value: unknown): ProjectTopicRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const { project, chatId, threadId, name, movedNote, closed } = raw;
  if (typeof project !== "string" || typeof name !== "string" || !Number.isFinite(chatId) || !Number.isFinite(threadId)) return undefined;
  return { project, name, chatId: chatId as number, threadId: threadId as number, ...(movedNote === true ? { movedNote: true as const } : {}), ...(closed === true ? { closed: true as const } : {}) };
}

/** A missing or unreadable file is an empty set: the topics are simply created again. */
export function listProjectTopics(dir: string | undefined): ProjectTopicRecord[] {
  return readRecords(dir);
}

function readRecords(dir: string | undefined): ProjectTopicRecord[] {
  const read = readConfigFile(assistantProjectTopicsPath(dir));
  if (!read.ok) return [];
  try {
    const records = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    return Array.isArray(records) ? records.map(parse).filter((record) => record !== undefined) : [];
  } catch {
    return [];
  }
}

function writeRecords(dir: string | undefined, records: ProjectTopicRecord[]): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(assistantProjectTopicsPath(dir), `${JSON.stringify({ version: 1, records }, null, 2)}\n`);
}

const same = (record: ProjectTopicRecord, project: string, chatId: number): boolean => record.project === project && record.chatId === chatId;

export function readProjectTopic(dir: string | undefined, project: string, chatId: number): ProjectTopicRecord | undefined {
  return readRecords(dir).find((record) => same(record, project, chatId));
}

/** The project a topic of `chatId` belongs to, read from disk now; `undefined` for any other topic. */
export function projectOfThread(dir: string | undefined, chatId: number, threadId: number): ProjectTopicRecord | undefined {
  return readRecords(dir).find((record) => record.chatId === chatId && record.threadId === threadId);
}

export function saveProjectTopic(dir: string | undefined, saved: ProjectTopicRecord): void {
  writeRecords(dir, [...readRecords(dir).filter((record) => !same(record, saved.project, saved.chatId)), saved]);
}

export function forgetProjectTopic(dir: string | undefined, project: string, chatId: number): void {
  writeRecords(dir, readRecords(dir).filter((record) => !same(record, project, chatId)));
}
