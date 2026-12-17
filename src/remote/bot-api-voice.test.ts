// Voice upload, file download, styled and copy-text buttons, voice/audio in updates.
// Stubbed fetch and the fake API only; nothing opens a socket.

import { describe, expect, test } from "bun:test";
import { createHttpBotApi } from "./bot-api-http";
import { FakeBotApi } from "./fake-bot-api";
import { BotApiError, copyTextButton, TELEGRAM_MAX_DOWNLOAD_BYTES } from "./types";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function stub(calls: Call[], respond: (url: string) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond(String(input));
  }) as unknown as typeof fetch;
}

const ok = (result: unknown): Response => new Response(JSON.stringify({ ok: true, result }), { status: 200 });

describe("inline buttons", () => {
  test("style and copy_text reach the wire; plain buttons are unchanged", async () => {
    const calls: Call[] = [];
    const api = createHttpBotApi({ token: "123:abcdefghij", fetchImpl: stub(calls, () => ok({ message_id: 1 })) });
    await api.sendMessage({
      chatId: -100,
      text: "hi",
      inlineKeyboard: [
        [
          { text: "Allow", callback_data: "ap:1", style: "success" },
          { text: "Deny", callback_data: "ap:2" },
        ],
        [copyTextButton("Copy", "abc", "primary")],
      ],
    });
    const body = JSON.parse(String(calls[0]?.init?.body)) as { reply_markup: { inline_keyboard: unknown } };
    expect(body.reply_markup.inline_keyboard).toEqual([
      [
        { text: "Allow", callback_data: "ap:1", style: "success" },
        { text: "Deny", callback_data: "ap:2" },
      ],
      [{ text: "Copy", copy_text: { text: "abc" }, style: "primary" }],
    ]);
  });
});

describe("sendVoice", () => {
  test("uploads multipart form data with the bytes and the options", async () => {
    const calls: Call[] = [];
    const api = createHttpBotApi({ token: "123:abcdefghij", fetchImpl: stub(calls, () => ok({ message_id: 9 })) });
    const result = await api.sendVoice({
      chatId: -100,
      messageThreadId: 5,
      voice: new Uint8Array([1, 2, 3, 4]),
      caption: "<b>x</b>",
      parseMode: "HTML",
      durationSeconds: 3,
    });
    expect(result).toEqual({ message_id: 9 });
    expect(calls[0]?.url.endsWith("/sendVoice")).toBe(true);
    const form = calls[0]?.init?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("chat_id")).toBe("-100");
    expect(form.get("message_thread_id")).toBe("5");
    expect(form.get("caption")).toBe("<b>x</b>");
    expect(form.get("parse_mode")).toBe("HTML");
    expect(form.get("duration")).toBe("3");
    const file = form.get("voice") as File;
    expect(file.name).toBe("voice.ogg");
    expect(file.size).toBe(4);
    expect(calls[0]?.init?.headers).toBeUndefined();
  });

  test("a Telegram refusal is a rejected BotApiError", async () => {
    const api = createHttpBotApi({
      token: "123:abcdefghij",
      fetchImpl: stub([], () => new Response(JSON.stringify({ ok: false, description: "Bad Request: nope" }), { status: 400 })),
    });
    const error = await api.sendVoice({ chatId: 1, voice: new Uint8Array([1]) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BotApiError);
    expect((error as BotApiError).kind).toBe("rejected");
  });
});

describe("getFile and downloadFile", () => {
  test("getFile posts the file id; downloadFile reads the file URL and returns the bytes", async () => {
    const calls: Call[] = [];
    const api = createHttpBotApi({
      token: "123:abcdefghij",
      baseUrl: "http://bot.invalid",
      fetchImpl: stub(calls, (url) =>
        url.includes("/file/bot") ? new Response(new Uint8Array([7, 8, 9])) : ok({ file_id: "f1", file_path: "voice/f1.oga", file_size: 3 }),
      ),
    });
    expect(await api.getFile({ fileId: "f1" })).toEqual({ file_id: "f1", file_path: "voice/f1.oga", file_size: 3 });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ file_id: "f1" });
    const bytes = await api.downloadFile({ filePath: "voice/f1.oga" });
    expect([...bytes]).toEqual([7, 8, 9]);
    expect(calls[1]?.url).toBe("http://bot.invalid/file/bot123:abcdefghij/voice/f1.oga");
  });

  test("a file over 20 MB is refused, by header and by size; errors never carry the token", async () => {
    const big = createHttpBotApi({
      token: "123:abcdefghij",
      fetchImpl: stub([], () => new Response("x", { headers: { "content-length": String(TELEGRAM_MAX_DOWNLOAD_BYTES + 1) } })),
    });
    expect(await big.downloadFile({ filePath: "a" }).catch((e: unknown) => (e as BotApiError).kind)).toBe("rejected");
    const bodyBig = createHttpBotApi({
      token: "123:abcdefghij",
      fetchImpl: stub([], () => new Response(new Uint8Array(TELEGRAM_MAX_DOWNLOAD_BYTES + 1))),
    });
    expect(await bodyBig.downloadFile({ filePath: "a" }).catch((e: unknown) => (e as BotApiError).kind)).toBe("rejected");
    const down = createHttpBotApi({
      token: "123:abcdefghij",
      fetchImpl: (async (input: string | URL | Request) => {
        throw new Error(`boom ${String(input)}`);
      }) as unknown as typeof fetch,
    });
    const error = (await down.downloadFile({ filePath: "a" }).catch((e: unknown) => e)) as BotApiError;
    expect(error.kind).toBe("network");
    expect(error.message).not.toContain("abcdefghij");
  });
});

describe("the fake", () => {
  test("records voice uploads and serves registered files", async () => {
    const bot = new FakeBotApi();
    const { message_thread_id } = await bot.createForumTopic({ chatId: bot.chatId, name: "t" });
    await bot.sendVoice({ chatId: bot.chatId, messageThreadId: message_thread_id, voice: new Uint8Array(10), durationSeconds: 2 });
    expect(bot.sentVoices[0]?.bytes).toBe(10);
    expect(bot.calls.map((c) => c.method)).toContain("sendVoice");
    bot.registerFile("f1", new Uint8Array([1, 2]));
    const info = await bot.getFile({ fileId: "f1" });
    expect(info.file_size).toBe(2);
    expect([...(await bot.downloadFile({ filePath: info.file_path as string }))]).toEqual([1, 2]);
    expect(await bot.getFile({ fileId: "nope" }).catch((e: unknown) => (e as BotApiError).kind)).toBe("rejected");
  });

  test("voice and audio messages reach getUpdates with ids intact; record_voice is a valid chat action", async () => {
    const bot = new FakeBotApi();
    const { message_thread_id } = await bot.createForumTopic({ chatId: bot.chatId, name: "t" });
    bot.pushVoice({ fromId: 1, fileId: "v1", duration: 4, threadId: message_thread_id, mimeType: "audio/ogg", fileSize: 99 });
    bot.pushVoice({ fromId: 1, fileId: "a1", duration: 8, kind: "audio" });
    const updates = await bot.getUpdates({});
    expect(updates[0]?.message?.voice).toEqual({ file_id: "v1", duration: 4, mime_type: "audio/ogg", file_size: 99 });
    expect(updates[0]?.message?.message_thread_id).toBe(message_thread_id);
    expect(typeof updates[0]?.message?.message_id).toBe("number");
    expect(updates[1]?.message?.audio?.file_id).toBe("a1");
    await bot.sendChatAction({ chatId: bot.chatId, action: "record_voice", messageThreadId: message_thread_id });
    await bot.sendChatAction({ chatId: bot.chatId, action: "upload_voice" });
    expect(bot.chatActions.map((a) => a.action)).toEqual(["record_voice", "upload_voice"]);
  });

  test("the HTTP client passes voice and audio through getUpdates untouched", async () => {
    const message = { message_id: 3, message_thread_id: 9, chat: { id: -1 }, date: 1, voice: { file_id: "v", duration: 2 }, audio: { file_id: "a", duration: 3 } };
    const api = createHttpBotApi({ token: "123:abcdefghij", fetchImpl: stub([], () => ok([{ update_id: 1, message }])) });
    const [update] = await api.getUpdates({});
    expect(update?.message?.voice?.file_id).toBe("v");
    expect(update?.message?.audio?.duration).toBe(3);
    expect(update?.message?.message_id).toBe(3);
  });
});
