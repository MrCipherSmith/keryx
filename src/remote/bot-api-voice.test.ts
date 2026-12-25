// Voice upload, file download, styled and copy-text buttons, voice/audio in updates.
// Stubbed fetch and the fake API only; nothing opens a socket.

import { describe, expect, test } from "bun:test";
import { createHttpBotApi, type HttpBotApiOptions } from "./bot-api-http";
import { FakeBotApi, TELEGRAM_MAX_CAPTION } from "./fake-bot-api";
import { BotApiError, copyTextButton, TELEGRAM_MAX_DOWNLOAD_BYTES, type BotApi } from "./types";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

const TOKEN = "123:abcdefghij";

function stub(calls: Call[], respond: (url: string) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond(String(input));
  }) as unknown as typeof fetch;
}

const ok = (result: unknown): Response => new Response(JSON.stringify({ ok: true, result }), { status: 200 });

/** The HTTP client always has the voice and file methods; `BotApi` only makes them optional for other clients. */
function http(options: Partial<HttpBotApiOptions> & { fetchImpl: typeof fetch }): BotApi & Required<Pick<BotApi, "sendVoice" | "getFile" | "downloadFile">> {
  const api = createHttpBotApi({ token: TOKEN, ...options });
  if (api.sendVoice === undefined || api.getFile === undefined || api.downloadFile === undefined) throw new Error("the HTTP client lacks a voice or file method");
  return api as BotApi & Required<Pick<BotApi, "sendVoice" | "getFile" | "downloadFile">>;
}

/** Run `run` and return what it threw as a BotApiError; fails the test when it did not throw one. */
async function failureOf(run: () => Promise<unknown>): Promise<BotApiError> {
  const error = await run().then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof BotApiError)) throw new Error(`expected a BotApiError, got ${String(error)}`);
  return error;
}

describe("inline buttons", () => {
  test("style, copy_text and url reach the wire; plain buttons are unchanged", async () => {
    const calls: Call[] = [];
    const api = http({ fetchImpl: stub(calls, () => ok({ message_id: 1 })) });
    await api.sendMessage({
      chatId: -100,
      text: "hi",
      inlineKeyboard: [
        [
          { text: "Allow", callback_data: "ap:1", style: "success" },
          { text: "Deny", callback_data: "ap:2" },
        ],
        [copyTextButton("Copy", "abc", "primary")],
        [{ text: "Open", url: "https://t.me/c/1/2" }],
      ],
    });
    const body = JSON.parse(String(calls[0]?.init?.body)) as { reply_markup: { inline_keyboard: unknown } };
    expect(body.reply_markup.inline_keyboard).toEqual([
      [
        { text: "Allow", callback_data: "ap:1", style: "success" },
        { text: "Deny", callback_data: "ap:2" },
      ],
      [{ text: "Copy", copy_text: { text: "abc" }, style: "primary" }],
      [{ text: "Open", url: "https://t.me/c/1/2" }],
    ]);
  });

  test("editMessageText and editMessageReplyMarkup carry style and copy_text too", async () => {
    const calls: Call[] = [];
    const api = http({ fetchImpl: stub(calls, () => ok(true)) });
    const keyboard = [[{ text: "Go", callback_data: "x:1", style: "danger" as const }], [copyTextButton("Copy", "abc")]];
    await api.editMessageText({ chatId: -100, messageId: 4, text: "t", inlineKeyboard: keyboard });
    await api.editMessageReplyMarkup({ chatId: -100, messageId: 4, inlineKeyboard: keyboard });
    const expected = [[{ text: "Go", callback_data: "x:1", style: "danger" }], [{ text: "Copy", copy_text: { text: "abc" } }]];
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const body = JSON.parse(String(call.init?.body)) as { reply_markup: { inline_keyboard: unknown } };
      expect(body.reply_markup.inline_keyboard).toEqual(expected);
    }
    // A copy button never carries callback_data on the wire.
    expect(String(calls[0]?.init?.body)).not.toContain('"callback_data":""');
  });

  test("a copy button is exactly one of copyText and callback_data", () => {
    const button = copyTextButton("Copy", "abc");
    expect(button).toEqual({ text: "Copy", copyText: "abc" });
    expect("callback_data" in button).toBe(false);
  });
});

describe("sendVoice", () => {
  test("uploads multipart form data with the bytes and the options", async () => {
    const calls: Call[] = [];
    const api = http({ fetchImpl: stub(calls, () => ok({ message_id: 9 })) });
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
    const api = http({
      fetchImpl: stub([], () => new Response(JSON.stringify({ ok: false, description: "Bad Request: nope" }), { status: 400 })),
    });
    const error = await failureOf(() => api.sendVoice({ chatId: 1, voice: new Uint8Array([1]) }));
    expect(error.kind).toBe("rejected");
    expect(error.status).toBe(400);
  });
});

describe("getFile and downloadFile", () => {
  test("getFile posts the file id; downloadFile reads the file URL and returns the bytes", async () => {
    const calls: Call[] = [];
    const api = http({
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

  test("a file over 20 MB is refused by its Content-Length and the body is abandoned", async () => {
    let abandoned = false;
    const api = http({
      fetchImpl: stub([], () => {
        const response = new Response(
          new ReadableStream({
            cancel() {
              abandoned = true;
            },
          }),
          { headers: { "content-length": String(TELEGRAM_MAX_DOWNLOAD_BYTES + 1) } },
        );
        return response;
      }),
    });
    const error = await failureOf(() => api.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rejected");
    expect(error.message).toContain("20 MB");
    expect(abandoned).toBe(true);
  });

  test("with no Content-Length the body is streamed and the read stops once it passes 20 MB", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let pulled = 0;
    let cancelled = false;
    const api = http({
      fetchImpl: stub([], () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              // An endless body: only the size cap can end this download.
              pulled += 1;
              controller.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
      ),
    });
    const error = await failureOf(() => api.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rejected");
    expect(error.message).toContain("20 MB");
    expect(cancelled).toBe(true);
    // 20 chunks fit; the 21st trips the cap. A few more may have been prefetched, never the endless body.
    expect(pulled).toBeGreaterThanOrEqual(21);
    expect(pulled).toBeLessThan(30);
  });

  test("a file of exactly 20 MB streams through", async () => {
    const api = http({ fetchImpl: stub([], () => new Response(new Uint8Array(TELEGRAM_MAX_DOWNLOAD_BYTES))) });
    expect((await api.downloadFile({ filePath: "a" })).byteLength).toBe(TELEGRAM_MAX_DOWNLOAD_BYTES);
  });

  test("429 reports the Retry-After header", async () => {
    const api = http({ fetchImpl: stub([], () => new Response("", { status: 429, headers: { "retry-after": "7" } })) });
    const error = await failureOf(() => api.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rate-limited");
    expect(error.status).toBe(429);
    expect(error.retryAfterSec).toBe(7);
  });

  test("429 reports Telegram's parameters.retry_after when there is no header", async () => {
    const api = http({
      fetchImpl: stub([], () => new Response(JSON.stringify({ ok: false, description: "Too Many Requests", parameters: { retry_after: 12 } }), { status: 429 })),
    });
    const error = await failureOf(() => api.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rate-limited");
    expect(error.retryAfterSec).toBe(12);
  });

  test("429 with no wait given does not invent one", async () => {
    const api = http({ fetchImpl: stub([], () => new Response("", { status: 429 })) });
    const error = await failureOf(() => api.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rate-limited");
    expect(error.retryAfterSec).toBeUndefined();
  });

  test("a 5xx is a server error and another 4xx is rejected", async () => {
    const server = http({ fetchImpl: stub([], () => new Response("", { status: 502 })) });
    expect((await failureOf(() => server.downloadFile({ filePath: "a" }))).kind).toBe("server");
    const missing = http({ fetchImpl: stub([], () => new Response("", { status: 404 })) });
    const error = await failureOf(() => missing.downloadFile({ filePath: "a" }));
    expect(error.kind).toBe("rejected");
    expect(error.status).toBe(404);
  });

  test("a request that fails is a network error, and a body that breaks mid-stream is one too", async () => {
    const down = http({
      fetchImpl: (async () => {
        throw new Error("boom");
      }) as unknown as typeof fetch,
    });
    expect((await failureOf(() => down.downloadFile({ filePath: "a" }))).kind).toBe("network");
    const broken = http({
      fetchImpl: stub([], () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error("reset"));
            },
          }),
        ),
      ),
    });
    expect((await failureOf(() => broken.downloadFile({ filePath: "a" }))).kind).toBe("network");
  });

  test("the bot token never reaches an error, even when the transport puts it in the error itself", async () => {
    const leaking = http({
      fetchImpl: (async (input: string | URL | Request) => {
        // The URL holds the token; a transport error may carry it in its name.
        throw Object.assign(new Error(String(input)), { name: `FetchError:${String(input)}` });
      }) as unknown as typeof fetch,
    });
    for (const run of [() => leaking.downloadFile({ filePath: "a" }), () => leaking.getFile({ fileId: "f" }), () => leaking.sendVoice({ chatId: 1, voice: new Uint8Array([1]) })]) {
      const error = await failureOf(run);
      expect(error.kind).toBe("network");
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.message).not.toContain(TOKEN);
      expect(error.message).not.toContain("abcdefghij");
      expect(JSON.stringify(error)).not.toContain("abcdefghij");
    }
    const described = http({
      fetchImpl: stub([], () => new Response(JSON.stringify({ ok: false, description: `Bad Request: ${TOKEN} is wrong` }), { status: 400 })),
    });
    const refused = await failureOf(() => described.getFile({ fileId: "f" }));
    expect(refused.message).toContain("Bad Request");
    expect(refused.message).not.toContain("abcdefghij");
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
    expect((await failureOf(() => bot.getFile({ fileId: "nope" }))).kind).toBe("rejected");
  });

  test("sendVoice refuses a chat that is not the configured one", async () => {
    const bot = new FakeBotApi();
    for (const chatId of [bot.chatId + 1, 12345, -999]) {
      const error = await failureOf(() => bot.sendVoice({ chatId, voice: new Uint8Array(1) }));
      expect(error.kind).toBe("rejected");
      expect(error.message).toContain("chat not found");
    }
    expect(bot.sentVoices).toHaveLength(0);
  });

  test("sendVoice checks the caption like Telegram: HTML parse and 1024 characters", async () => {
    const bot = new FakeBotApi();
    const send = (caption: string, parseMode?: "HTML") => bot.sendVoice({ chatId: bot.chatId, voice: new Uint8Array(1), caption, ...(parseMode === undefined ? {} : { parseMode }) });
    await send("a".repeat(TELEGRAM_MAX_CAPTION));
    expect((await failureOf(() => send("a".repeat(TELEGRAM_MAX_CAPTION + 1)))).message).toContain("caption is too long");
    // Entities do not count: the shown text is what the limit measures.
    await send(`<b>${"a".repeat(TELEGRAM_MAX_CAPTION)}</b>`, "HTML");
    expect((await failureOf(() => send("<b>unclosed", "HTML"))).kind).toBe("rejected");
    expect((await failureOf(() => send(`<b>${"a".repeat(TELEGRAM_MAX_CAPTION + 1)}</b>`, "HTML"))).message).toContain("caption is too long");
    expect(bot.sentVoices).toHaveLength(2);
  });

  test("getFile refuses a file over 20 MB, as Telegram does, and the download never starts", async () => {
    const bot = new FakeBotApi();
    bot.registerFile("big", new Uint8Array(TELEGRAM_MAX_DOWNLOAD_BYTES + 1));
    bot.registerFile("edge", new Uint8Array(TELEGRAM_MAX_DOWNLOAD_BYTES));
    const error = await failureOf(() => bot.getFile({ fileId: "big" }));
    expect(error.kind).toBe("rejected");
    expect(error.message).toContain("too big");
    expect((await bot.getFile({ fileId: "edge" })).file_size).toBe(TELEGRAM_MAX_DOWNLOAD_BYTES);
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
    const api = http({ fetchImpl: stub([], () => ok([{ update_id: 1, message }])) });
    const [update] = await api.getUpdates({});
    expect(update?.message?.voice?.file_id).toBe("v");
    expect(update?.message?.audio?.duration).toBe(3);
    expect(update?.message?.message_id).toBe(3);
  });
});
