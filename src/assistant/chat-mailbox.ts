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

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { escapeHtml } from "../remote/format-html";
import { type BotApi, isBotApiError } from "../remote/types";
import { redactSensitiveLines, redactSensitiveText } from "../security/service";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { linkedRecord } from "./registry-closure";
import { processIsAlive } from "./telegram-runtime";
import { ensureAssistantTopic, ensureSessionTopic, sendToAssistantTopic, sendToTopics, type TopicTarget } from "./telegram-topic";
import { type DrivenSession, readSessionTopic } from "./session-topics";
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
  /** The repository root of the (earlier design's) project topic it was written in; absent for any other topic. */
  project?: string;
  /** The driven session whose topic it was written in; absent for the machine topic. */
  session?: string;
}

export type IncomingMeta = Omit<IncomingEntry, "id" | "text" | "at">;

/** A message older than this is dropped unsent, in either direction. */
export const MAILBOX_TTL_MS = 10 * 60_000;
/** A note about a request is kept this long instead, while that request is open. */
export const REQUEST_NOTE_TTL_MS = 24 * 60 * 60_000;
const TEXT_MAX = 16_000;
/** Above what the parts below hold, so a long reply ends with the note rather than a silent cut. */
const MIRROR_TEXT_MAX = 60_000;

const outbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-outbox");
const inbox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-inbox");
const driven = (dir: string | undefined): string => path.join(assistantDirPath(dir), "session-driven");
const accepted = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-accepted");
const voiceBox = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-voice");
const youSentPath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-you-sent.json");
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

const stale = (at: string, now: number, ttlMs: number = MAILBOX_TTL_MS): boolean => !(now - Date.parse(at) <= ttlMs);

// Which Telegram message each reply answers (operator request, 2026-12-17). The chat process knows it when the turn
// starts and carries it through the turn (assistant-chat-bridge.ts), so the status, the reply, the voice note and its
// quote of one turn all answer the same message: a message of the topic that the app took, or the "You · in the app"
// mirror of a message typed in the app, whose Telegram id the assistant process records when it posts it.

const YOU_SENT_KEEP = 30;

/** The message one turn of the chat answers. */
export interface TurnReplyTarget {
  /** A message of the topic, in `chatId`. */
  chatId?: number;
  messageId?: number;
  /** A message typed in the app: the key of its mirror entry. */
  key?: string;
}

/** The turn a line of the chat belongs to. */
export interface MirrorTurnRef {
  /** The message the turn answers. */
  reply?: TurnReplyTarget;
  /** The message the turn answers was written in the session's topic (`session` of `queueMirror`), not the machine topic. */
  fromSessionTopic?: boolean;
  /** The turn's id: its reply waits until the turn's status message is in the topic (turn-status.ts). */
  turnId?: string;
  /** The registry record of the request a note is about: the note is not posted once that request is closed. */
  requestId?: string;
}

/** The fields of an outbox, voice or status entry that name the message it answers. */
export function replyFields(reply: TurnReplyTarget | undefined): { replyTo?: number; replyChat?: number; replyToKey?: string } {
  if (reply?.messageId !== undefined) return { replyTo: reply.messageId, ...(reply.chatId === undefined ? {} : { replyChat: reply.chatId }) };
  if (reply?.key !== undefined) return { replyToKey: reply.key };
  return {};
}

function readJson<T>(file: string): T | undefined {
  const read = readConfigFile(file);
  if (!read.ok) return undefined;
  try {
    return JSON.parse(read.text) as T;
  } catch {
    return undefined;
  }
}

/** Letters and digits only, lower case: what is left of a text once markdown marks, spacing and punctuation are gone. */
function normalizedForCompare(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Queue one line of the chat for the topic. Redacted here, so a secret never reaches the outbox. It goes to the machine
 * topic, and when `session` is a driven session with a topic of its own, a copy goes there too (owner decision
 * 2026-12-18). `turn`: the turn it ends, the message that turn answers and the topic that message is in. Returns the key
 * of a "you" line, which the turn it starts answers.
 */
export function queueMirror(
  dir: string | undefined,
  kind: MirrorKind,
  text: string,
  now: number = Date.now(),
  session?: string,
  turn: MirrorTurnRef = {},
): string | undefined {
  const safe = redactSensitiveLines(text).trim();
  if (safe.length === 0) return undefined;
  const clipped = safe.length > MIRROR_TEXT_MAX ? `${safe.slice(0, MIRROR_TEXT_MAX)}…` : safe;
  const key = kind === "you" ? randomBytes(6).toString("hex") : undefined;
  put(
    outbox(dir),
    dir,
    () =>
      ({
        kind,
        text: clipped,
        at: new Date(now).toISOString(),
        ...(session === undefined ? {} : { session }),
        ...(key === undefined ? {} : { key }),
        ...(kind === "assistant" ? replyFields(turn.reply) : {}),
        ...(kind === "assistant" && turn.fromSessionTopic === true ? { replyIn: "session" } : {}),
        ...(turn.turnId === undefined ? {} : { turnId: turn.turnId }),
        ...(turn.requestId === undefined ? {} : { requestId: turn.requestId }),
      }) satisfies MirrorEntry & Record<string, unknown>,
    now,
  );
  return key;
}

/** The Telegram ids of the "You · in the app" messages posted, by entry key; the newest few. */
function recordYouSent(dir: string | undefined, key: string, messageId: number): void {
  const map = readJson<Record<string, number>>(youSentPath(dir)) ?? {};
  map[key] = messageId;
  const keys = Object.keys(map);
  for (const old of keys.slice(0, Math.max(0, keys.length - YOU_SENT_KEEP))) delete map[old];
  writeOwnerOnlyFileAtomic(youSentPath(dir), `${JSON.stringify(map)}\n`);
}

/** The message a mirror, voice or status entry answers, when it names one that can be used here. */
export function replyTarget(dir: string | undefined, value: Record<string, unknown>, chatId: number): number | undefined {
  if (typeof value["replyTo"] === "number") return value["replyChat"] === undefined || value["replyChat"] === chatId ? value["replyTo"] : undefined;
  if (typeof value["replyToKey"] === "string") {
    const id = readJson<Record<string, unknown>>(youSentPath(dir))?.[value["replyToKey"]];
    return typeof id === "number" ? id : undefined;
  }
  return undefined;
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
  /** True while the status message of turn `turnId` is not in the topic yet: its lines wait, so the status comes first. */
  holdTurn?: (turnId: string) => boolean;
}

/** The parts of a mirror entry already in the topic: `<entry>.parts` holds their count. */
const partsMarkOf = (file: string): string => file.replace(/\.json$/, ".parts");

function partsSent(file: string): number {
  const read = readConfigFile(partsMarkOf(file));
  if (!read.ok) return 0;
  const count = Number.parseInt(read.text.trim(), 10);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function removeMirrorItem(file: string): void {
  remove(file);
  remove(partsMarkOf(file));
}

/** Per mailbox: the time a 429 from Telegram asked the mirror to wait until. Kept in memory: a restart tries at once. */
const mirrorHolds = new Map<string, number>();

/**
 * Post what is waiting, in order. A refusal by Telegram drops that entry; a network or server error keeps it and
 * stops, so the order holds and the next poll tries again (until it is stale), and a 429 holds the whole mailbox for
 * the time Telegram asks. A long entry goes out in parts: the count already sent is kept beside it, so a retry goes
 * on from the first part not sent rather than posting the earlier ones again.
 */
export async function flushMirror(deps: MirrorDeps): Promise<number> {
  const now = deps.now ?? Date.now;
  const box = outbox(deps.dir);
  if ((mirrorHolds.get(box) ?? 0) > now()) return 0;
  mirrorHolds.delete(box);
  let sent = 0;
  for (const { file, value } of entries(box)) {
    const entry = value as unknown as MirrorEntry;
    // An entry queued before the session topics (`project`) goes to the machine topic.
    const session = typeof value["session"] === "string" ? value["session"] : undefined;
    const replyIn = value["replyIn"] === "session" && session !== undefined ? "session" : "main";
    const about = typeof value["requestId"] === "string" ? linkedRecord({ registryId: value["requestId"] }, deps.dir) : undefined;
    if (stale(entry.at, now(), about === undefined ? MAILBOX_TTL_MS : REQUEST_NOTE_TTL_MS) || (about !== undefined && about.state !== "open")) {
      removeMirrorItem(file);
      continue;
    }
    if (typeof value["turnId"] === "string" && deps.holdTurn?.(value["turnId"]) === true) break;
    try {
      // Only the first part answers the message: a long reply is not quoted at every part.
      const replyToMessageId = entry.kind === "assistant" ? replyTarget(deps.dir, value, deps.telegram.chatId) : undefined;
      const key = entry.kind === "you" && typeof value["key"] === "string" ? value["key"] : undefined;
      const done = partsSent(file);
      const parts = renderMirror(entry);
      let first = done === 0;
      for (const [index, message] of parts.entries()) {
        if (index < done) continue;
        const sent = await sendToTopics(
          { bot: deps.bot, telegram: deps.telegram, ...(deps.dir === undefined ? {} : { dir: deps.dir }) },
          { ...message, ...(first && replyToMessageId !== undefined ? { replyToMessageId } : {}) },
          session,
          { replyIn, onCopyFailed: () => deps.onEvent?.("mirror-copy-failed", path.basename(file)) },
        );
        if (first && key !== undefined) {
          try {
            recordYouSent(deps.dir, key, sent.main.messageId);
          } catch {
            // Only spares the quote of the reply.
          }
        }
        first = false;
        if (index < parts.length - 1) {
          try {
            writeOwnerOnlyFileAtomic(partsMarkOf(file), `${index + 1}\n`);
          } catch {
            // Only spares a repeat of the parts sent so far on a retry.
          }
        }
      }
    } catch (error) {
      deps.onEvent?.("mirror-failed", path.basename(file));
      if (isBotApiError(error) && error.kind === "rate-limited") {
        mirrorHolds.set(box, now() + Math.min(Math.max(1, error.retryAfterSec ?? 1) * 1000, MIRROR_RETRY_AFTER_MAX_MS));
      }
      if (!isBotApiError(error) || error.kind !== "rejected") break;
    }
    removeMirrorItem(file);
    sent += 1;
  }
  return sent;
}

/** Longest a 429 can hold the mirror back, whatever Telegram asks. */
const MIRROR_RETRY_AFTER_MAX_MS = 10 * 60_000;

/** The assistant chat drives `session` now (it sent it a text): the assistant process gives the session its topic. */
export function queueDrivenSession(dir: string | undefined, session: DrivenSession, now: number = Date.now()): void {
  put(
    driven(dir),
    dir,
    () => ({ text: session.sessionId, at: new Date(now).toISOString(), project: session.project, ...(session.title === undefined ? {} : { title: session.title }) }),
    now,
  );
}

/** Create the topic of every driven session that has none. A network or server error is tried again next poll. */
export async function flushDrivenSessions(deps: MirrorDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const { file, value } of entries(driven(deps.dir))) {
    const project = value["project"];
    const title = typeof value["title"] === "string" ? value["title"] : undefined;
    if (!stale(value.at, now()) && typeof project === "string" && value.text !== "") {
      try {
        await ensureSessionTopic(deps.bot, deps.dir, deps.telegram.chatId, { sessionId: value.text, project, ...(title === undefined ? {} : { title }) });
      } catch (error) {
        deps.onEvent?.("session-topic-failed", path.basename(file));
        if (!isBotApiError(error) || error.kind !== "rejected") break;
      }
    }
    remove(file);
  }
}

/**
 * Queue a message of the topic for the app's chat. A message already waiting (same chat and message id: Telegram served
 * its update again) is not queued twice; returns false then.
 */
export function queueIncoming(dir: string | undefined, text: string, now: number = Date.now(), meta: IncomingMeta = {}): boolean {
  if (meta.chatId !== undefined && meta.messageId !== undefined) {
    const waiting = entries(inbox(dir)).some(({ value }) => value["chatId"] === meta.chatId && value["messageId"] === meta.messageId);
    if (waiting) return false;
  }
  const clipped = text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) : text;
  put(inbox(dir), dir, (id) => ({ ...meta, id, text: clipped, at: new Date(now).toISOString() }) satisfies IncomingEntry, now);
  return true;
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
  /** The driven session whose topic the note goes to (the message it answers was written there); absent: the machine topic. */
  session?: string;
  /** The message of the topic the note and its quote answer. Absent in entries queued before this field. */
  replyTo?: number;
  replyChat?: number;
  /** The "You · in the app" mirror the note and its quote answer, by its entry key. */
  replyToKey?: string;
  /** False: the recap only repeats the reply above it, so the quote is left out and the note goes alone. */
  quote?: boolean;
}

/** What a recap answers: the turn's message, and the reply it retells (to leave out a quote that only repeats it). */
export interface VoiceTurn {
  reply?: TurnReplyTarget;
  replyText?: string;
}

/** Queue a spoken recap for the topic. Redacted here, so a secret never reaches the disk or the speech engine. */
export function queueVoice(dir: string | undefined, recap: string, session: string | undefined, now: number = Date.now(), turn: VoiceTurn = {}): void {
  const safe = redactSensitiveLines(recap).trim();
  if (safe.length === 0) return;
  const spoken = normalizedForCompare(safe);
  // A recap taken from the reply's own first sentences says nothing new: quoting it would print the reply twice.
  const repeats = spoken.length > 0 && turn.replyText !== undefined && normalizedForCompare(redactSensitiveText(turn.replyText)).includes(spoken);
  put(
    voiceBox(dir),
    dir,
    () => ({
      text: safe,
      at: new Date(now).toISOString(),
      ...(session === undefined ? {} : { session }),
      ...replyFields(turn.reply),
      ...(repeats ? { quote: false } : {}),
    }),
    now,
  );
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
    const replyToMessageId = replyTarget(deps.dir, entry as unknown as Record<string, unknown>, deps.telegram.chatId);
    const reply = replyToMessageId === undefined ? {} : { replyToMessageId };
    let voiceSent = existsSync(sentMarkOf(file));
    const target: TopicTarget = entry.session === undefined ? undefined : { session: entry.session };
    try {
      const session = entry.session === undefined ? undefined : readSessionTopic(deps.dir, entry.session, deps.telegram.chatId);
      const threadId = session === undefined ? await ensureAssistantTopic(deps.bot, deps.dir, deps.telegram) : session.threadId;
      if (!voiceSent && deps.bot.sendVoice !== undefined) {
        await deps.bot.sendChatAction({ chatId: deps.telegram.chatId, action: "record_voice", messageThreadId: threadId });
        const audio = await voiceAudio(deps, file, entry.text);
        await deps.bot.sendVoice({ chatId: deps.telegram.chatId, messageThreadId: threadId, voice: audio, filename: "recap.ogg", ...reply });
        voiceSent = true;
        try {
          writeFileSync(sentMarkOf(file), "", { mode: 0o600 });
        } catch {
          // Only spares a duplicate on a retry.
        }
      }
      const quoted = entry.text.length > SAID_ALOUD_MAX ? `${entry.text.slice(0, SAID_ALOUD_MAX - 1)}…` : entry.text;
      if (entry.quote !== false) {
        await sendToAssistantTopic(context, { text: `🔊 <b>Said aloud</b>\n<blockquote expandable>${escapeHtml(quoted)}</blockquote>`, parseMode: "HTML", ...reply }, target);
      }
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
          await sendToAssistantTopic(context, { text: `ℹ️ <i>${escapeHtml(`The reply could not be spoken: ${reason}.`)}</i>`, parseMode: "HTML" }, target);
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
