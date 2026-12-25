// The real, fetch-based Bot API client (flow 376, block 1).
//
// This is the ONLY file in `src/remote` that may name the Telegram host or call
// `fetch`; `no-live-network.test.ts` holds that line. Everything else takes a
// `BotApi` and is tested against `fake-bot-api.ts`.
//
// The bot token lives only in this closure. It is in the request URL, so every
// error that crosses this file's boundary is rebuilt from scratch, never
// forwarded: a transport error message commonly carries the full URL, and with
// it the token. What leaves is `BotApiError` with a scrubbed, redacted message
// and no `cause`.

import { redactSensitiveText } from "../security/service";
import {
  type BotApi,
  BotApiError,
  type BotChatInfo,
  type BotChatMemberInfo,
  type BotIdentity,
  type BotUpdate,
  type BotFileInfo,
  type GetUpdatesParams,
  type InlineKeyboard,
  isBotApiError,
  type SendMessageParams,
  type SendVoiceParams,
  TELEGRAM_MAX_DOWNLOAD_BYTES,
} from "./types";

export const DEFAULT_BOT_API_BASE_URL = "https://api.telegram.org";

export interface HttpBotApiOptions {
  token: string;
  /** Injectable for tests and for pointing a smoke run at a local fake server. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Ceiling for any call other than a long poll. Default 30 s; a call in `REPEATABLE` waits at most `REPEATABLE_TIMEOUT_MS`. */
  requestTimeoutMs?: number;
}

interface TelegramEnvelope {
  ok?: boolean;
  result?: unknown;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

function scrubber(token: string): (text: string) => string {
  const secretHalf = token.includes(":") ? token.slice(token.indexOf(":") + 1) : "";
  const needles = [token, encodeURIComponent(token), secretHalf].filter((needle) => needle.length >= 8);
  return (text) => {
    let out = text;
    for (const needle of needles) {
      out = out.split(needle).join("[bot-token]");
    }
    return redactSensitiveText(out);
  };
}

function safeJson(text: string): TelegramEnvelope | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as TelegramEnvelope) : undefined;
  } catch {
    return undefined;
  }
}

/** Telegram's wire form of a keyboard: `copyText` becomes `copy_text: { text }`, a link and a style stay as they are. */
function wireKeyboard(keyboard: InlineKeyboard): Record<string, unknown>[][] {
  return keyboard.map((row) =>
    row.map((button) => {
      const wire: Record<string, unknown> = { text: button.text };
      if (button.copyText !== undefined) {
        wire.copy_text = { text: button.copyText };
      } else if (button.url !== undefined) {
        wire.url = button.url;
      } else {
        wire.callback_data = button.callback_data;
      }
      if (button.style !== undefined) {
        wire.style = button.style;
      }
      return wire;
    }),
  );
}

/** Seconds Telegram asked to wait: the `Retry-After` header (seconds), else `parameters.retry_after` of the body; undefined when neither is usable. */
async function readRetryAfter(response: Response): Promise<number | undefined> {
  const header = Number(response.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) {
    return header;
  }
  try {
    const envelope = safeJson(await response.text());
    const retryAfter = envelope?.parameters?.retry_after;
    return typeof retryAfter === "number" && retryAfter > 0 ? retryAfter : undefined;
  } catch {
    return undefined;
  }
}

/** The codes of a fetch that made no connection (Bun's own names, and the system's). Any other failure may come after the send. */
const NO_CONNECTION: ReadonlySet<string> = new Set(["ConnectionRefused", "FailedToOpenSocket", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "EHOSTUNREACH"]);

/** What a long poll may take on top of its own `timeout` before it counts as lost. */
export const LONG_POLL_GRACE_MS = 5_000;

/**
 * The calls that may be made twice without the chat showing it. On a connection that went silent (no answer and no
 * error) they are given up early, so the next call opens a new one. A call that posts something is not here: it may
 * have arrived, and a repeat would show twice, so it keeps the full ceiling.
 */
const REPEATABLE: ReadonlySet<string> = new Set([
  "answerCallbackQuery",
  "editMessageReplyMarkup",
  "editMessageText",
  "getChat",
  "getChatMember",
  "getFile",
  "getMe",
  "pinChatMessage",
  "sendChatAction",
  "setMessageReaction",
  "setMyCommands",
  "unpinChatMessage",
]);
export const REPEATABLE_TIMEOUT_MS = 10_000;

export function createHttpBotApi(options: HttpBotApiOptions): BotApi {
  const { token } = options;
  if (token.length === 0) {
    throw new Error("bot token is empty");
  }
  const baseUrl = (options.baseUrl ?? DEFAULT_BOT_API_BASE_URL).replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  const scrub = scrubber(token);

  async function call<T>(method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
    const ceilingMs = REPEATABLE.has(method) ? Math.min(REPEATABLE_TIMEOUT_MS, requestTimeoutMs) : requestTimeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs ?? ceilingMs);
    const effective = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}/bot${token}/${method}`, {
        method: "POST",
        // FormData sets its own multipart content-type (with the boundary).
        ...(body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        signal: effective,
      });
    } catch (error) {
      if (signal?.aborted === true) {
        // A caller-initiated abort is not a Bot API failure; keep the name so
        // callers can tell it apart without parsing text.
        const aborted = new Error("request aborted");
        aborted.name = "AbortError";
        throw aborted;
      }
      const reason = error instanceof Error ? error.name : "error";
      const code = (error as { code?: unknown } | undefined)?.code;
      throw new BotApiError("network", scrub(`${method}: request failed (${reason})`), { notSent: typeof code === "string" && NO_CONNECTION.has(code) });
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new BotApiError("network", `${method}: response body unreadable`, { status: response.status });
    }
    const envelope = safeJson(text);
    if (response.ok && envelope?.ok === true) {
      return envelope.result as T;
    }
    const status = response.status;
    const description = scrub(envelope?.description ?? `HTTP ${status}`);
    if (status === 409) {
      throw new BotApiError(
        "conflict",
        `${method}: 409 Conflict, another poller or webhook owns this bot token (${description})`,
        { status },
      );
    }
    if (status === 429) {
      const retryAfter = envelope?.parameters?.retry_after;
      throw new BotApiError("rate-limited", `${method}: 429 rate limited (${description})`, {
        status,
        retryAfterSec: typeof retryAfter === "number" && retryAfter > 0 ? retryAfter : 1,
      });
    }
    if (status >= 500) {
      throw new BotApiError("server", `${method}: ${status} ${description}`, { status });
    }
    throw new BotApiError("rejected", `${method}: ${status} ${description}`, { status });
  }

  return {
    async getUpdates(params: GetUpdatesParams): Promise<BotUpdate[]> {
      const timeoutSec = params.timeoutSec ?? 0;
      const body: Record<string, unknown> = {
        timeout: timeoutSec,
        allowed_updates: ["message", "callback_query", "my_chat_member"],
      };
      if (params.offset !== undefined) {
        body.offset = params.offset;
      }
      if (params.limit !== undefined) {
        body.limit = params.limit;
      }
      const updates = await call<BotUpdate[]>("getUpdates", body, params.signal, timeoutSec * 1000 + LONG_POLL_GRACE_MS);
      return Array.isArray(updates) ? updates : [];
    },
    async sendMessage(params: SendMessageParams) {
      const body: Record<string, unknown> = { chat_id: params.chatId, text: params.text };
      if (params.messageThreadId !== undefined) {
        body.message_thread_id = params.messageThreadId;
      }
      if (params.parseMode !== undefined) {
        body.parse_mode = params.parseMode;
      }
      if (params.replyToMessageId !== undefined) {
        body.reply_parameters = { message_id: params.replyToMessageId, allow_sending_without_reply: true };
      }
      if (params.inlineKeyboard !== undefined) {
        body.reply_markup = { inline_keyboard: wireKeyboard(params.inlineKeyboard) };
      } else if (params.forceReply !== undefined) {
        body.reply_markup = {
          force_reply: true,
          ...(params.forceReply.placeholder === undefined ? {} : { input_field_placeholder: params.forceReply.placeholder.slice(0, 64) }),
        };
      }
      return call<{ message_id: number }>("sendMessage", body);
    },
    async sendRichMessage(params) {
      const body: Record<string, unknown> = { chat_id: params.chatId, rich_message: params.richMessage };
      if (params.messageThreadId !== undefined) {
        body.message_thread_id = params.messageThreadId;
      }
      if (params.inlineKeyboard !== undefined) {
        body.reply_markup = { inline_keyboard: wireKeyboard(params.inlineKeyboard) };
      }
      return call<{ message_id: number }>("sendRichMessage", body);
    },
    async editRichMessage(params) {
      await call<unknown>("editMessageText", {
        chat_id: params.chatId,
        message_id: params.messageId,
        rich_message: params.richMessage,
        reply_markup: { inline_keyboard: wireKeyboard(params.inlineKeyboard ?? []) },
      });
    },
    async editMessageReplyMarkup(params) {
      await call<unknown>("editMessageReplyMarkup", {
        chat_id: params.chatId,
        message_id: params.messageId,
        reply_markup: { inline_keyboard: wireKeyboard(params.inlineKeyboard ?? []) },
      });
    },
    async editMessageText(params) {
      const body: Record<string, unknown> = {
        chat_id: params.chatId,
        message_id: params.messageId,
        text: params.text,
        reply_markup: { inline_keyboard: wireKeyboard(params.inlineKeyboard ?? []) },
      };
      if (params.parseMode !== undefined) {
        body.parse_mode = params.parseMode;
      }
      await call<unknown>("editMessageText", body);
    },
    async setMyCommands(params) {
      const body: Record<string, unknown> = { commands: params.commands };
      if (params.chatId !== undefined) {
        body.scope = { type: "chat", chat_id: params.chatId };
      }
      await call<boolean>("setMyCommands", body);
    },
    async setMessageReaction(params) {
      await call<boolean>("setMessageReaction", {
        chat_id: params.chatId,
        message_id: params.messageId,
        reaction: params.emoji === undefined ? [] : [{ type: "emoji", emoji: params.emoji }],
      });
    },
    async sendVoice(params: SendVoiceParams) {
      const form = new FormData();
      form.set("chat_id", String(params.chatId));
      if (params.messageThreadId !== undefined) {
        form.set("message_thread_id", String(params.messageThreadId));
      }
      if (params.replyToMessageId !== undefined) {
        form.set("reply_parameters", JSON.stringify({ message_id: params.replyToMessageId, allow_sending_without_reply: true }));
      }
      if (params.caption !== undefined) {
        form.set("caption", params.caption);
      }
      if (params.parseMode !== undefined) {
        form.set("parse_mode", params.parseMode);
      }
      if (params.durationSeconds !== undefined) {
        form.set("duration", String(Math.round(params.durationSeconds)));
      }
      form.set("voice", new Blob([params.voice as BlobPart], { type: "audio/ogg" }), params.filename ?? "voice.ogg");
      return call<{ message_id: number }>("sendVoice", form);
    },
    async getFile(params) {
      return call<BotFileInfo>("getFile", { file_id: params.fileId });
    },
    async downloadFile(params) {
      const url = `${baseUrl}/file/bot${token}/${params.filePath.replace(/^\/+/, "")}`;
      let response: Response;
      try {
        response = await doFetch(url, { method: "GET", signal: AbortSignal.timeout(requestTimeoutMs) });
      } catch (error) {
        const reason = error instanceof Error ? error.name : "error";
        throw new BotApiError("network", scrub(`downloadFile: request failed (${reason})`));
      }
      if (!response.ok) {
        const status = response.status;
        const kind = status === 429 ? "rate-limited" : status >= 500 ? "server" : "rejected";
        const retryAfterSec = kind === "rate-limited" ? await readRetryAfter(response) : undefined;
        throw new BotApiError(kind, `downloadFile: ${status} HTTP ${status}`, {
          status,
          ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
        });
      }
      const tooLarge = (): BotApiError => new BotApiError("rejected", "downloadFile: file is larger than 20 MB", { status: response.status });
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > TELEGRAM_MAX_DOWNLOAD_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        throw tooLarge();
      }
      if (response.body === null) {
        return new Uint8Array(0);
      }
      // Stream the body so a server that sends no Content-Length cannot make this buffer more than the cap.
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          total += value.byteLength;
          if (total > TELEGRAM_MAX_DOWNLOAD_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw tooLarge();
          }
          chunks.push(value);
        }
      } catch (error) {
        if (isBotApiError(error)) {
          throw error;
        }
        throw new BotApiError("network", "downloadFile: response body unreadable", { status: response.status });
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    },
    async pinChatMessage(params) {
      await call<boolean>("pinChatMessage", {
        chat_id: params.chatId,
        message_id: params.messageId,
        disable_notification: params.disableNotification ?? true,
      });
    },
    async unpinChatMessage(params) {
      await call<boolean>("unpinChatMessage", { chat_id: params.chatId, message_id: params.messageId });
    },
    async sendChatAction(params) {
      const body: Record<string, unknown> = { chat_id: params.chatId, action: params.action };
      if (params.messageThreadId !== undefined) {
        body.message_thread_id = params.messageThreadId;
      }
      await call<boolean>("sendChatAction", body);
    },
    async createForumTopic(params) {
      return call<{ message_thread_id: number }>("createForumTopic", { chat_id: params.chatId, name: params.name });
    },
    async deleteForumTopic(params) {
      await call<boolean>("deleteForumTopic", {
        chat_id: params.chatId,
        message_thread_id: params.messageThreadId,
      });
    },
    async closeForumTopic(params) {
      await call<boolean>("closeForumTopic", {
        chat_id: params.chatId,
        message_thread_id: params.messageThreadId,
      });
    },
    async editForumTopic(params) {
      await call<boolean>("editForumTopic", {
        chat_id: params.chatId,
        message_thread_id: params.messageThreadId,
        name: params.name,
      });
    },
    async answerCallbackQuery(params) {
      const body: Record<string, unknown> = { callback_query_id: params.callbackQueryId };
      if (params.text !== undefined) {
        body.text = params.text;
      }
      await call<boolean>("answerCallbackQuery", body);
    },
    async getMe() {
      const { id, username } = await call<BotIdentity>("getMe", {});
      // Telegram returns a full User. Channel records accept only the bot identity.
      return username === undefined ? { id } : { id, username };
    },
    async getChat(params) {
      return call<BotChatInfo>("getChat", { chat_id: params.chatId });
    },
    async getChatMember(params) {
      return call<BotChatMemberInfo>("getChatMember", { chat_id: params.chatId, user_id: params.userId });
    },
  };
}
