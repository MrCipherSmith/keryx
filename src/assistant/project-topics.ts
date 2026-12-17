// One forum topic per project (operator choice, 2026-12-17): a relayed request is posted to the topic of its
// project; the assistant's own chat and anything without a project stay in the machine topic (telegram-topic.ts).
//
// The store is the assistant's own file, not the hub's `service-topics.json`: only the assistant process writes it,
// and it is keyed by project PATH, so two folders with one name keep two topics. Like the machine topic id, a
// record is read from disk on every use, never cached.

import { readFileSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantProjectTopicsPath, ensureAssistantDir } from "./paths";
import { isAssistantChatRequest, type AssistantRequest } from "./types";

/** Telegram caps a forum topic name at 128 characters. */
const TOPIC_NAME_MAX = 128;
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

/** The project whose topic a request goes to; `undefined`: the machine topic. */
export function topicProject(request: AssistantRequest): string | undefined {
  if (isAssistantChatRequest(request) || !path.isAbsolute(request.project)) return undefined;
  return repositoryRoot(request.project);
}

export interface ProjectTopicRecord {
  project: string;
  chatId: number;
  threadId: number;
  name: string;
}

function parse(value: unknown): ProjectTopicRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const { project, chatId, threadId, name } = raw;
  if (typeof project !== "string" || typeof name !== "string" || !Number.isFinite(chatId) || !Number.isFinite(threadId)) return undefined;
  return { project, name, chatId: chatId as number, threadId: threadId as number };
}

/** A missing or unreadable file is an empty set: the topics are simply created again. */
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

/** The folder name; with the parent folder added when another project's topic already has it. */
export function projectTopicName(dir: string | undefined, project: string, chatId: number): string {
  const clean = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const folder = clean(path.basename(project)) || "project";
  const taken = readRecords(dir).some((record) => record.chatId === chatId && record.project !== project && record.name.toLowerCase() === folder.toLowerCase());
  const parent = clean(path.basename(path.dirname(project)));
  return (taken && parent !== "" ? `${folder} (${parent})` : folder).slice(0, TOPIC_NAME_MAX);
}
