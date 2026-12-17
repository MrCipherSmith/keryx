// The assistant chat mirrored into the machine's Telegram topic, both ways (operator request, 2026-12-17).
//
// Two one-way mailboxes in the assistant directory, one file per message, owner-only, read in name (time) order:
//
//   chat-outbox/  what was said in the app's chat, redacted before it reaches the disk. The chat's ACP process
//                 writes it, the assistant process posts it.
//   chat-inbox/   what an allowed user wrote in the topic. The assistant process writes it, the chat's ACP
//                 process hands it to the app, which sends it like a typed message.
//
// `chat-listener.json` names the chat process that reads the inbox. Without a live one nothing is queued: a task
// written while nobody listens must not run whenever the chat happens to open.

import { repositoryRoot } from "./project-topics";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { formatReply } from "../remote/format";
import { checkTelegramHtml, escapeHtml, renderTelegramHtml } from "../remote/format-html";
import { type BotApi, isBotApiError } from "../remote/types";
import { redactSensitiveText } from "../security/service";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { processIsAlive } from "./telegram-runtime";
import { ensureProjectTopic, sendToAssistantTopic } from "./telegram-topic";
import type { AssistantTelegramConfig } from "./telegram-config";

/** `you`: typed in the app. `assistant`: the chat's reply. `note`: keryx's own line. */
export type MirrorKind = "you" | "assistant" | "note";

export interface MirrorEntry {
  kind: MirrorKind;
  text: string;
  at: string;
}

export interface IncomingEntry {
  id: string;
  text: string;
  at: string;
}

/** A message older than this is dropped unsent, in either direction. */
export const MAILBOX_TTL_MS = 10 * 60_000;
const TEXT_MAX = 16_000;
/** Above what the parts below hold, so a long reply ends with the note rather than a silent cut. */
const MIRROR_TEXT_MAX = 60_000;
/** Longer replies are cut with a note: the whole text is in the app. */
const PARTS_MAX = 5;

const outbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-outbox");
const inbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-inbox");
const opened = (dir: string | undefined): string => path.join(assistantDirPath(dir), "project-opened");
const listenerPath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-listener.json");

let sequence = 0;
function put(box: string, dir: string | undefined, value: (id: string) => unknown, now: number): void {
  ensureAssistantDir(dir);
  mkdirSync(box, { recursive: true, mode: 0o700 });
  sequence += 1;
  const id = `${String(now).padStart(15, "0")}-${String(sequence).padStart(6, "0")}-${randomBytes(4).toString("hex")}`;
  writeOwnerOnlyFileAtomic(path.join(box, `${id}.json`), `${JSON.stringify(value(id))}\n`);
}

function remove(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

/** Every entry of a box, oldest first. A file that cannot be read as one is removed. */
function entries(box: string): Array<{ file: string; value: Record<string, unknown> & { text: string; at: string } }> {
  let names: string[];
  try {
    names = readdirSync(box).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = path.join(box, name);
    const read = readConfigFile(file);
    if (!read.ok) return [];
    try {
      const value = JSON.parse(read.text) as Record<string, unknown> | null;
      if (typeof value?.["text"] === "string" && typeof value["at"] === "string") {
        return [{ file, value: value as Record<string, unknown> & { text: string; at: string } }];
      }
    } catch {
      // fall through to the removal
    }
    remove(file);
    return [];
  });
}

const stale = (at: string, now: number): boolean => !(now - Date.parse(at) <= MAILBOX_TTL_MS);

/** Queue one line of the chat for the topic. Redacted here, so a secret never reaches the outbox. */
export function queueMirror(dir: string | undefined, kind: MirrorKind, text: string, now: number = Date.now()): void {
  const safe = redactSensitiveText(text).trim();
  if (safe.length === 0) return;
  const clipped = safe.length > MIRROR_TEXT_MAX ? `${safe.slice(0, MIRROR_TEXT_MAX)}…` : safe;
  put(outbox(dir), dir, () => ({ kind, text: clipped, at: new Date(now).toISOString() }) satisfies MirrorEntry, now);
}

export function listMirror(dir: string | undefined): MirrorEntry[] {
  return entries(outbox(dir)).map(({ value }) => value as unknown as MirrorEntry);
}

const HEADER: Record<MirrorKind, string> = { you: "You, in the app", assistant: "Assistant", note: "" };

/** One entry as Telegram messages: a bold speaker line, the text formatted as a session's replies are. */
export function renderMirror(entry: MirrorEntry): Array<{ text: string; parseMode?: "HTML" }> {
  const all = formatReply(entry.text, 3500);
  const parts = all.length > PARTS_MAX ? [...all.slice(0, PARTS_MAX), "… the rest is in the app."] : all;
  return parts.map((part, index) => {
    const header = index === 0 && HEADER[entry.kind] !== "" ? HEADER[entry.kind] : "";
    // The operator's own words are shown as written; only the reply is read as markdown.
    const body = entry.kind === "assistant" ? renderTelegramHtml(part) : escapeHtml(part);
    const html = header === "" ? body : `<b>${header}</b>\n${body}`;
    return checkTelegramHtml(html).ok ? { text: html, parseMode: "HTML" } : { text: header === "" ? part : `${header}\n${part}` };
  });
}

export interface MirrorDeps {
  bot: BotApi;
  telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
  dir?: string;
  now?: () => number;
  onEvent?: (event: string, detail: string) => void;
}

/**
 * Post what is waiting, in order. A refusal by Telegram drops that entry; a network or server error keeps it and
 * stops, so the order holds and the next poll tries again (until it is stale).
 */
export async function flushMirror(deps: MirrorDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  let sent = 0;
  for (const { file, value } of entries(outbox(deps.dir))) {
    const entry = value as unknown as MirrorEntry;
    if (stale(entry.at, now())) {
      remove(file);
      continue;
    }
    try {
      for (const message of renderMirror(entry)) {
        await sendToAssistantTopic({ bot: deps.bot, telegram: deps.telegram, ...(deps.dir === undefined ? {} : { dir: deps.dir }) }, message);
      }
    } catch (error) {
      deps.onEvent?.("mirror-failed", path.basename(file));
      if (!isBotApiError(error) || error.kind !== "rejected") break;
    }
    remove(file);
    sent += 1;
  }
  return sent;
}

/** A session of `project` was opened in the app: the assistant process gives the project its topic. */
export function queueProjectOpened(dir: string | undefined, project: string, now: number = Date.now()): void {
  put(opened(dir), dir, () => ({ text: project, at: new Date(now).toISOString() }), now);
}

/** Create the topic of every opened project that has none. A network or server error is tried again next poll. */
export async function flushProjectsOpened(deps: MirrorDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const { file, value } of entries(opened(deps.dir))) {
    if (!stale(value.at, now())) {
      try {
        await ensureProjectTopic(deps.bot, deps.dir, deps.telegram.chatId, repositoryRoot(value.text));
      } catch (error) {
        deps.onEvent?.("project-topic-failed", path.basename(file));
        if (!isBotApiError(error) || error.kind !== "rejected") break;
      }
    }
    remove(file);
  }
}

export function queueIncoming(dir: string | undefined, text: string, now: number = Date.now()): void {
  const clipped = text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) : text;
  put(inbox(dir), dir, (id) => ({ id, text: clipped, at: new Date(now).toISOString() }) satisfies IncomingEntry, now);
}

/** What waits for the chat; a stale message is removed and reported by `expired`, never delivered. */
export function listIncoming(dir: string | undefined, now: number = Date.now(), expired: (entry: IncomingEntry) => void = () => undefined): IncomingEntry[] {
  return entries(inbox(dir)).flatMap(({ file, value }) => {
    const entry = value as unknown as IncomingEntry;
    if (!stale(entry.at, now)) return [entry];
    remove(file);
    expired(entry);
    return [];
  });
}

export function removeIncoming(dir: string | undefined, id: string): void {
  if (/^[\w-]+$/.test(id)) remove(path.join(inbox(dir), `${id}.json`));
}

export function writeChatListener(dir: string | undefined, pid: number): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(listenerPath(dir), `${JSON.stringify({ pid })}\n`);
}

function listenerPid(dir: string | undefined): number | undefined {
  const read = readConfigFile(listenerPath(dir));
  if (!read.ok) return undefined;
  try {
    const pid = (JSON.parse(read.text) as { pid?: unknown } | null)?.pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function removeChatListener(dir: string | undefined, pid: number): void {
  if (listenerPid(dir) === pid) remove(listenerPath(dir));
}

/** Whether an app chat is there to take a message now. */
export function chatListening(dir: string | undefined, isAlive: (pid: number) => boolean = processIsAlive): boolean {
  const pid = listenerPid(dir);
  return pid !== undefined && isAlive(pid);
}
