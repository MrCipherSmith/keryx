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
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { escapeHtml } from "../remote/format-html";
import { type BotApi, isBotApiError } from "../remote/types";
import { redactSensitiveText } from "../security/service";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { processIsAlive } from "./telegram-runtime";
import { ensureAssistantTopic, ensureProjectTopic, sendToAssistantTopic } from "./telegram-topic";
import type { AssistantTelegramConfig } from "./telegram-config";
import { synthesizeSpeech, type VoiceDeps, VoiceError } from "./voice";
import { type MirrorEntry, type MirrorKind, renderMirror } from "./mirror-render";

export { type MirrorEntry, type MirrorKind, renderMirror };

export interface IncomingEntry {
  id: string;
  text: string;
  at: string;
  /** The text is the transcript of a voice note: the reply is spoken back. */
  voice?: boolean;
  /** Where the message came from, to react to it and to speak the reply into the same topic. */
  chatId?: number;
  messageId?: number;
  threadId?: number;
  /** The repository root of the project topic it was written in; absent for the machine topic. */
  project?: string;
}

export type IncomingMeta = Omit<IncomingEntry, "id" | "text" | "at">;

/** A message older than this is dropped unsent, in either direction. */
export const MAILBOX_TTL_MS = 10 * 60_000;
const TEXT_MAX = 16_000;
/** Above what the parts below hold, so a long reply ends with the note rather than a silent cut. */
const MIRROR_TEXT_MAX = 60_000;

const outbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-outbox");
const inbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-inbox");
const opened = (dir: string | undefined): string => path.join(assistantDirPath(dir), "project-opened");
const accepted = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-accepted");
const voiceBox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-voice");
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

/**
 * Queue one line of the chat for the topic. Redacted here, so a secret never reaches the outbox. `project` is the
 * project topic the turn came from (the machine topic when absent), so the text lands where the user wrote.
 */
export function queueMirror(dir: string | undefined, kind: MirrorKind, text: string, now: number = Date.now(), project?: string): void {
  const safe = redactSensitiveText(text).trim();
  if (safe.length === 0) return;
  const clipped = safe.length > MIRROR_TEXT_MAX ? `${safe.slice(0, MIRROR_TEXT_MAX)}…` : safe;
  put(outbox(dir), dir, () => ({ kind, text: clipped, at: new Date(now).toISOString(), ...(project === undefined ? {} : { project }) }) satisfies MirrorEntry & { project?: string }, now);
}

export function listMirror(dir: string | undefined): MirrorEntry[] {
  return entries(outbox(dir)).map(({ value }) => value as unknown as MirrorEntry);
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
    const project = typeof value["project"] === "string" ? value["project"] : undefined;
    if (stale(entry.at, now())) {
      remove(file);
      continue;
    }
    try {
      for (const message of renderMirror(entry)) {
        await sendToAssistantTopic({ bot: deps.bot, telegram: deps.telegram, ...(deps.dir === undefined ? {} : { dir: deps.dir }) }, message, project);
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

export function queueIncoming(dir: string | undefined, text: string, now: number = Date.now(), meta: IncomingMeta = {}): void {
  const clipped = text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) : text;
  put(inbox(dir), dir, (id) => ({ ...meta, id, text: clipped, at: new Date(now).toISOString() }) satisfies IncomingEntry, now);
}

/** The app took a message of the topic into the chat: the assistant process marks it with a reaction. */
export function queueAccepted(dir: string | undefined, target: { chatId: number; messageId: number }, now: number = Date.now()): void {
  put(accepted(dir), dir, () => ({ text: "accepted", at: new Date(now).toISOString(), chatId: target.chatId, messageId: target.messageId }), now);
}

/** Put 👍 on every message of the topic the app has taken. A reaction that fails is dropped: it is only a sign. */
export async function flushAccepted(deps: MirrorDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  let done = 0;
  for (const { file, value } of entries(accepted(deps.dir))) {
    const { chatId, messageId } = value as { chatId?: unknown; messageId?: unknown };
    if (!stale(value.at, now()) && typeof chatId === "number" && typeof messageId === "number") {
      try {
        await deps.bot.setMessageReaction({ chatId, messageId, emoji: "👍" });
        done += 1;
      } catch (error) {
        deps.onEvent?.("reaction-failed", path.basename(file));
        if (isBotApiError(error) && error.kind !== "rejected") break;
      }
    }
    remove(file);
  }
  return done;
}

export interface VoiceEntry {
  /** The recap to speak. Redacted before it reaches the disk. */
  text: string;
  at: string;
  /** The project topic to speak into; absent for the machine topic. */
  project?: string;
}

/** Queue a spoken recap for the topic. Redacted here, so a secret never reaches the disk or the speech engine. */
export function queueVoice(dir: string | undefined, recap: string, project: string | undefined, now: number = Date.now()): void {
  const safe = redactSensitiveText(recap).trim();
  if (safe.length === 0) return;
  put(voiceBox(dir), dir, () => ({ text: safe, at: new Date(now).toISOString(), ...(project === undefined ? {} : { project }) }), now);
}

export function listVoice(dir: string | undefined): VoiceEntry[] {
  return entries(voiceBox(dir)).map(({ value }) => value as unknown as VoiceEntry);
}

const SAID_ALOUD_MAX = 3_000;

export interface VoiceFlushDeps extends MirrorDeps {
  voice?: VoiceDeps;
}

/** Retry waits after a network or server error: doubling from the first, never above the last. */
const VOICE_BACKOFF_MS = [5_000, 15_000, 60_000];
/** Longest a 429 can hold an item back, whatever Telegram asks. */
const VOICE_RETRY_AFTER_MAX_MS = 10 * 60_000;

/** Per item file: when it may be tried again and how often it failed in a row. Kept in memory: a restart tries at once. */
const voiceHolds = new Map<string, { notBefore: number; failures: number }>();
/** Mailboxes with a flush running: a second call finds it busy and does nothing. */
const voiceFlushing = new Set<string>();

const audioOf = (file: string): string => file.replace(/\.json$/, ".ogg");
const sentMarkOf = (file: string): string => file.replace(/\.json$/, ".sent");

function removeVoiceItem(file: string): void {
  remove(file);
  remove(audioOf(file));
  remove(sentMarkOf(file));
  voiceHolds.delete(file);
}

function holdVoiceItem(file: string, error: unknown, now: number): void {
  const failures = (voiceHolds.get(file)?.failures ?? 0) + 1;
  const wait =
    isBotApiError(error) && error.kind === "rate-limited"
      ? Math.min(Math.max(1, error.retryAfterSec ?? 1) * 1000, VOICE_RETRY_AFTER_MAX_MS)
      : (VOICE_BACKOFF_MS[Math.min(failures, VOICE_BACKOFF_MS.length) - 1] ?? 60_000);
  voiceHolds.set(file, { notBefore: now + wait, failures });
}

/** The audio of an item: the copy kept from an earlier try, else synthesized once and kept for the next. */
async function voiceAudio(deps: VoiceFlushDeps, file: string, text: string): Promise<Uint8Array> {
  try {
    const kept = readFileSync(audioOf(file));
    if (kept.length > 0) return new Uint8Array(kept);
  } catch {
    // Not synthesized yet.
  }
  const audio = await synthesizeSpeech(deps.dir, text, deps.voice);
  try {
    writeFileSync(audioOf(file), audio, { mode: 0o600 });
  } catch {
    // Kept only to spare a retry; the note is sent either way.
  }
  return audio;
}

/**
 * Speak what waits: a voice note, then the same words as a quote. A refusal by Telegram or a failure of the speech
 * engine drops the entry after ONE note. A network or server error, or a 429, keeps it and stops, as the mirror does,
 * and the entry waits (`retryAfterSec`, or a growing backoff) before it is tried again; its audio is kept, so a retry
 * does not synthesize again, and a note already sent is not sent twice.
 *
 * Only one flush runs per mailbox: while one is running, a call returns 0 at once. A caller in the daemon tick starts
 * it without awaiting, so a slow synthesis never holds up the sweep or the poll.
 */
export async function flushVoice(deps: VoiceFlushDeps): Promise<number> {
  const key = voiceBox(deps.dir);
  if (voiceFlushing.has(key)) return 0;
  voiceFlushing.add(key);
  try {
    return await flushVoiceItems(deps);
  } finally {
    voiceFlushing.delete(key);
  }
}

async function flushVoiceItems(deps: VoiceFlushDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  const context = { bot: deps.bot, telegram: deps.telegram, ...(deps.dir === undefined ? {} : { dir: deps.dir }) };
  let sent = 0;
  for (const { file, value } of entries(voiceBox(deps.dir))) {
    const entry = value as unknown as VoiceEntry;
    if (stale(entry.at, now())) {
      removeVoiceItem(file);
      continue;
    }
    const hold = voiceHolds.get(file);
    if (hold !== undefined && hold.notBefore > now()) break;
    let voiceSent = existsSync(sentMarkOf(file));
    try {
      const threadId =
        entry.project === undefined
          ? await ensureAssistantTopic(deps.bot, deps.dir, deps.telegram)
          : await ensureProjectTopic(deps.bot, deps.dir, deps.telegram.chatId, entry.project);
      if (!voiceSent && deps.bot.sendVoice !== undefined) {
        await deps.bot.sendChatAction({ chatId: deps.telegram.chatId, action: "record_voice", messageThreadId: threadId });
        const audio = await voiceAudio(deps, file, entry.text);
        await deps.bot.sendVoice({ chatId: deps.telegram.chatId, messageThreadId: threadId, voice: audio, filename: "recap.ogg" });
        voiceSent = true;
        try {
          writeFileSync(sentMarkOf(file), "", { mode: 0o600 });
        } catch {
          // Only spares a duplicate on a retry.
        }
      }
      const quoted = entry.text.length > SAID_ALOUD_MAX ? `${entry.text.slice(0, SAID_ALOUD_MAX - 1)}…` : entry.text;
      await sendToAssistantTopic(context, { text: `🔊 <b>Said aloud</b>\n<blockquote expandable>${escapeHtml(quoted)}</blockquote>`, parseMode: "HTML" }, entry.project);
      sent += 1;
    } catch (error) {
      deps.onEvent?.("voice-failed", path.basename(file));
      if (isBotApiError(error) && error.kind !== "rejected") {
        holdVoiceItem(file, error, now());
        break;
      }
      if (!voiceSent) {
        const reason = error instanceof VoiceError ? error.message : isBotApiError(error) ? "Telegram refused the voice note" : "the speech step failed";
        try {
          await sendToAssistantTopic(context, { text: `ℹ️ <i>${escapeHtml(`The reply could not be spoken: ${reason}.`)}</i>`, parseMode: "HTML" }, entry.project);
        } catch {
          // One note, and only when it can be sent.
        }
      }
    }
    removeVoiceItem(file);
  }
  return sent;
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
