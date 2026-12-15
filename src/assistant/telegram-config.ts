// The assistant's own Telegram identity: its bot token, its chat, its allowlist (flow 540, task T7).
//
// The assistant runs its OWN bot. A second bot cannot reuse `RemoteHub`: that has one token, one
// config and one poller lock, and the assistant must not touch any of them. So the token lives in
// `<assistant dir>/bot-token` (owner-only, refused when group or others can read it), the chat and the
// allowlist live in the `telegram` block of `<assistant dir>/config.json`, and the poller lock is the
// assistant's own (telegram-lock.ts).
//
// `isAllowedPress` is the one allow-check. It tests BOTH the sender id and the chat id, and it denies
// when its config is missing or empty: an assistant that was never told who may answer lets nobody
// answer (fail closed). Every inbound update goes through it, and nothing else decides.
//
// The token is read here, handed to `createHttpBotApi` and never returned from a function that also
// returns text for display, never put in a reason string and never written anywhere else. Every
// failure reason is built from fixed words and a file PATH, never from file content.

import { statSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { createHttpBotApi, type HttpBotApiOptions } from "../remote/bot-api-http";
import { createAssistantFetch, createLastErrorRecorder, readTelegramLastError, type TelegramLastError } from "./telegram-proxy";
import { isBotTokenShape } from "../remote/config";
import type { BotApi } from "../remote/types";
import { loadAssistantConfig, parseAssistantConfig } from "./config";
import { assistantBotTokenPath, assistantConfigPath, ensureAssistantDir } from "./paths";
import type { AssistantConfig } from "./types";

/** Telegram caps a forum topic name at 128 characters. */
export const TOPIC_NAME_MAX = 128;

/** What the Telegram side of the assistant needs, resolved from `config.json`. */
export interface AssistantTelegramConfig {
  chatId: number;
  allowedUserIds: readonly number[];
  /** The resolved topic name: the configured one, or `<hostname> assistant`. */
  topicName: string;
}

export function defaultTopicName(host: string): string {
  const name = `${host.trim().length === 0 ? "machine" : host.trim()} assistant`;
  return name.length > TOPIC_NAME_MAX ? name.slice(0, TOPIC_NAME_MAX) : name;
}

/**
 * The single allow-check. A press or a reply counts only when the sender is on the list AND the chat
 * is the configured one. A missing config, an empty list, a missing sender or a missing chat is a no.
 */
export function isAllowedPress(
  config: Pick<AssistantTelegramConfig, "chatId" | "allowedUserIds"> | null | undefined,
  fromId: number | undefined,
  chatId: number | undefined,
): boolean {
  if (config === null || config === undefined) return false;
  if (!Number.isSafeInteger(config.chatId) || !Array.isArray(config.allowedUserIds) || config.allowedUserIds.length === 0) return false;
  if (fromId === undefined || chatId === undefined) return false;
  return config.chatId === chatId && config.allowedUserIds.includes(fromId);
}

/** The Telegram settings of a loaded config, or undefined when the chat or the allowlist is missing. */
export function telegramFromConfig(config: AssistantConfig, host: string = osHostname()): AssistantTelegramConfig | undefined {
  const { chatId, allowedUserIds, topicName } = config.telegram;
  if (chatId === undefined || allowedUserIds === undefined || allowedUserIds.length === 0) return undefined;
  return { chatId, allowedUserIds: [...allowedUserIds], topicName: topicName ?? defaultTopicName(host) };
}

export type LoadTokenResult = { ok: true; value: string } | { ok: false; reason: "absent" | "invalid"; detail: string };

/** Read the assistant's bot token. Refuses a file others can read; refuses content that is not token-shaped, without echoing it. */
export function loadAssistantBotToken(dir?: string): LoadTokenResult {
  const file = assistantBotTokenPath(dir);
  let mode: number;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) return { ok: false, reason: "invalid", detail: `bot token path ${file} is not a regular file` };
    mode = stats.mode & 0o777;
  } catch {
    return { ok: false, reason: "absent", detail: `no bot token file at ${file}` };
  }
  if (process.platform !== "win32" && (mode & 0o077) !== 0) {
    return { ok: false, reason: "invalid", detail: `bot token file ${file} is accessible to other users (mode ${mode.toString(8)}); run: chmod 600 ${file}` };
  }
  const read = readConfigFile(file);
  if (!read.ok) {
    return isDefiniteAbsence(read.reason)
      ? { ok: false, reason: "absent", detail: `no bot token file at ${file}` }
      : { ok: false, reason: "invalid", detail: `bot token file ${file} cannot be read (${read.reason})` };
  }
  const token = read.text.trim();
  if (!isBotTokenShape(token)) {
    return { ok: false, reason: "invalid", detail: `bot token file ${file} does not hold a bot token (expected <digits>:<secret> on a single line)` };
  }
  return { ok: true, value: token };
}

export type LoadAssistantBotResult =
  | { ok: true; bot: BotApi; telegram: AssistantTelegramConfig }
  | { ok: false; reason: "not-configured" | "invalid"; detail: string };

export interface LoadAssistantBotDeps {
  /** Replaces the real HTTP client; tests pass the in-process fake. The token file is then not read. */
  api?: BotApi;
  hostname?: () => string;
  fetchImpl?: HttpBotApiOptions["fetchImpl"];
  /** Environment read for proxy and certificate settings; default `process.env`. */
  env?: Record<string, string | undefined>;
  baseUrl?: string;
}

/**
 * The bot and the Telegram settings of this machine's assistant. `not-configured` (no chat, no
 * allowlist or no token file) means the assistant stays idle on Telegram and says so in `status`; it
 * is not an error. `invalid` means a file exists and cannot be used, which the operator must hear about.
 */
export function loadAssistantBot(dir?: string, deps: LoadAssistantBotDeps = {}): LoadAssistantBotResult {
  const config = loadAssistantConfig(dir);
  if (!config.ok) return { ok: false, reason: "invalid", detail: config.reason };
  const telegram = telegramFromConfig(config.config, (deps.hostname ?? osHostname)());
  if (telegram === undefined) {
    return { ok: false, reason: "not-configured", detail: "telegram.chatId and telegram.allowedUserIds are not set in config.json" };
  }
  if (deps.api !== undefined) return { ok: true, bot: deps.api, telegram };
  const token = loadAssistantBotToken(dir);
  if (!token.ok) {
    return { ok: false, reason: token.reason === "absent" ? "not-configured" : "invalid", detail: token.detail };
  }
  // Without an injected fetch the real one honours the machine's proxy and extra root certificate
  // settings and records a classified failure for `status` (R19).
  const fetchImpl = deps.fetchImpl ?? createAssistantFetch(deps.env ?? process.env, createLastErrorRecorder(dir));
  const bot = createHttpBotApi({
    token: token.value,
    fetchImpl,
    ...(deps.baseUrl === undefined ? {} : { baseUrl: deps.baseUrl }),
  });
  return { ok: true, bot, telegram };
}

/** What `status` shows about Telegram. No token and no user id: only whether it is set up. */
export interface TelegramStatus {
  state: "not-configured" | "configured" | "invalid";
  detail?: string;
  chatId?: number;
  topicName?: string;
  allowedUsers?: number;
  /** The last classified connection failure (kind, host, one-sentence remedy); absent while the connection works. No secrets. */
  lastError?: TelegramLastError;
}

export function telegramStatus(dir?: string, hostname: () => string = osHostname): TelegramStatus {
  const config = loadAssistantConfig(dir);
  if (!config.ok) return { state: "invalid", detail: config.reason };
  const telegram = telegramFromConfig(config.config, hostname());
  if (telegram === undefined) return { state: "not-configured", detail: "telegram.chatId and telegram.allowedUserIds are not set in config.json" };
  const token = loadAssistantBotToken(dir);
  if (!token.ok) return { state: token.reason === "absent" ? "not-configured" : "invalid", detail: token.detail };
  const lastError = readTelegramLastError(dir);
  return {
    state: "configured",
    chatId: telegram.chatId,
    topicName: telegram.topicName,
    allowedUsers: telegram.allowedUserIds.length,
    ...(lastError === undefined ? {} : { lastError }),
  };
}

export type SaveResult = { ok: true } | { ok: false; reason: string };

/** Store the assistant's bot token owner-only. The reason never contains the token. */
export function saveAssistantBotToken(token: string, dir?: string): SaveResult {
  const trimmed = token.trim();
  if (!isBotTokenShape(trimmed)) return { ok: false, reason: "that is not a bot token (expected <digits>:<secret>)" };
  try {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantBotTokenPath(dir), `${trimmed}\n`);
    return { ok: true };
  } catch {
    return { ok: false, reason: `the bot token file ${assistantBotTokenPath(dir)} could not be written` };
  }
}

export interface AssistantTelegramInput {
  chatId: number;
  allowedUserIds: number[];
  /** Null or absent keeps the default `<hostname> assistant`. */
  topicName?: string | null;
}

/**
 * Write the `telegram` block of `config.json`. The file is edited as it is: the other keys keep their
 * place, and the result goes through the same closed schema as a load, so a bad value is refused and
 * the file is not touched.
 */
export function saveAssistantTelegramConfig(input: AssistantTelegramInput, dir?: string): SaveResult {
  const file = assistantConfigPath(dir);
  let doc: Record<string, unknown> = {};
  const read = readConfigFile(file);
  if (read.ok) {
    try {
      const parsed: unknown = JSON.parse(read.text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, reason: "config.json must be a JSON object" };
      doc = { ...(parsed as Record<string, unknown>) };
    } catch {
      return { ok: false, reason: "config.json is not valid JSON" };
    }
  } else if (!isDefiniteAbsence(read.reason)) {
    return { ok: false, reason: `config.json cannot be read (${read.reason})` };
  }
  const previous = typeof doc.telegram === "object" && doc.telegram !== null && !Array.isArray(doc.telegram) ? (doc.telegram as Record<string, unknown>) : {};
  const telegram: Record<string, unknown> = { ...previous, chatId: input.chatId, allowedUserIds: input.allowedUserIds };
  if (input.topicName !== undefined) telegram.topicName = input.topicName;
  doc.telegram = telegram;
  const checked = parseAssistantConfig(doc);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  try {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
    return { ok: true };
  } catch {
    return { ok: false, reason: `${file} could not be written` };
  }
}
