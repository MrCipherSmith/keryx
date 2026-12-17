// The assistant chat mirrored into the machine topic, and messages from the topic handed to the chat.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createChatBridge } from "../acp/assistant-chat-bridge";
import { announceProjectOpened } from "../acp/assistant-leg";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID, STRANGER_ID } from "../remote/remote.test-helpers";
import { createCallbackHandler } from "./callbacks";
import {
  flushAccepted,
  flushMirror,
  flushProjectsOpened,
  flushVoice,
  listIncoming,
  listMirror,
  listVoice,
  MAILBOX_TTL_MS,
  queueIncoming,
  queueMirror,
  queueProjectOpened,
  queueVoice,
  removeChatListener,
  writeChatListener,
} from "./chat-mailbox";
import { assistantDirPath } from "./paths";
import { readProjectTopic } from "./project-topics";
import { ensureProjectTopic, sendToAssistantTopic } from "./telegram-topic";
import { type KeshaRunner, VoiceError } from "./voice";
import { DEADLINE_MS, makeDir, T0, TELEGRAM } from "./telegram.test-helpers";

const FAKE_SECRET = `ghp_${"a1B2".repeat(9)}`;

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("chat-mailbox");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const flush = (now = T0) => flushMirror({ bot: api, telegram: TELEGRAM, dir, now: () => now });
const sentTexts = (): string[] => api.sent.map((message) => message.text);

describe("mirroring the app chat", () => {
  test("posts both sides into the machine topic, in order, the reply formatted", async () => {
    queueMirror(dir, "you", "run <the> tests", T0);
    queueMirror(dir, "assistant", "**Done**, see `a.ts`", T0);
    expect(await flush()).toBe(2);

    expect(sentTexts()).toEqual(["👤 <b>You</b> · in the app\nrun &lt;the&gt; tests", "🤖 <b>Assistant</b>\n<b>Done</b>, see <code>a.ts</code>"]);
    expect(api.topics().map((topic) => topic.name)).toEqual([TELEGRAM.topicName]);
    expect(listMirror(dir)).toEqual([]);
  });

  test("a long reply is split into several messages and a very long one is cut with a note", async () => {
    queueMirror(dir, "assistant", "line of text\n\n".repeat(700), T0);
    await flush();
    expect(api.sent.length).toBeGreaterThan(1);
    expect(api.sent.every((message) => message.text.length <= 4096)).toBe(true);

    api = new FakeBotApi();
    queueMirror(dir, "assistant", "line of text\n\n".repeat(3000), T0);
    await flush();
    expect(sentTexts().at(-1)).toContain("the rest is in the app");
  });

  test("a secret is redacted before it reaches the disk", () => {
    queueMirror(dir, "you", `token ${FAKE_SECRET}`, T0);
    const box = path.join(assistantDirPath(dir), "chat-outbox");
    const stored = readdirSync(box).map((name) => readFileSync(path.join(box, name), "utf8")).join("");
    expect(stored).not.toContain(FAKE_SECRET);
    expect(stored).toContain("token");
  });

  test("a network failure keeps the entry for the next poll; a stale one is dropped unsent", async () => {
    queueMirror(dir, "you", "hello", T0);
    const failing = { ...TELEGRAM };
    const broken = new Proxy(api, { get: (target, key) => (key === "createForumTopic" ? async () => Promise.reject(new Error("offline")) : Reflect.get(target, key)) });
    expect(await flushMirror({ bot: broken, telegram: failing, dir, now: () => T0 })).toBe(0);
    expect(listMirror(dir)).toHaveLength(1);

    expect(await flush(T0 + MAILBOX_TTL_MS + 1)).toBe(0);
    expect(listMirror(dir)).toEqual([]);
    expect(api.sent).toEqual([]);
  });
});

describe("messages written in the topic", () => {
  const handler = () => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 });
  const machineTopic = async (): Promise<number> => (await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "hi" })).threadId;

  test("an allowed user's message in the machine topic waits for the open chat", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "list my projects", threadId })]);

    expect(listIncoming(dir, T0).map((entry) => entry.text)).toEqual(["list my projects"]);
  });

  test("a stranger, another topic and a command are not handed over", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    await handler().handle([
      api.pushMessage({ fromId: STRANGER_ID, text: "from a stranger", threadId }),
      api.pushMessage({ fromId: OWNER_ID, text: "elsewhere", threadId: threadId + 9 }),
      api.pushMessage({ fromId: OWNER_ID, text: "no topic" }),
      api.pushMessage({ fromId: OWNER_ID, text: "/mode auto", threadId }),
    ]);

    expect(listIncoming(dir, T0)).toEqual([]);
    expect(sentTexts().at(-1)).toContain("Commands are not run from Telegram");
  });

  test("with no chat open the operator is told, and nothing is queued for later", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    removeChatListener(dir, process.pid);
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "do it", threadId })]);

    expect(sentTexts().at(-1)).toContain("not open in Keryx Desktop");
    expect(listIncoming(dir, T0)).toEqual([]);
  });

  test("a message that waited too long is not delivered", () => {
    queueIncoming(dir, "old", T0);
    const expired: string[] = [];
    expect(listIncoming(dir, T0 + MAILBOX_TTL_MS + 1, (entry) => expired.push(entry.text))).toEqual([]);
    expect(expired).toEqual(["old"]);
  });
});

describe("the chat process's bridge", () => {
  const bridge = (available = true) => createChatBridge({ env: {}, dir, relayAvailable: () => available, pollMs: 5 });
  const lines = () => listMirror(dir).map((entry) => `${entry.kind}: ${entry.text}`);

  test("a typed turn is mirrored both ways; nothing while Telegram cannot be reached", () => {
    const turn = bridge().turnStarted("hello");
    turn.text("Looking.");
    turn.boundary();
    turn.text("Done.");
    turn.finish(false);
    expect(lines()).toEqual(["you: hello", "assistant: Looking.\n\nDone."]);

    rmSync(path.join(assistantDirPath(dir), "chat-outbox"), { recursive: true });
    bridge(false).turnStarted("hello").finish(false);
    expect(lines()).toEqual([]);
  });

  test("a topic message is handed to the app, kept until it is accepted, and not echoed back", async () => {
    queueIncoming(dir, "from the phone");
    const chat = bridge();
    const asked: string[] = [];
    chat.listen(async (message) => {
      asked.push(message.text);
      // The shape `clientRequests.request` resolves with: the app's answer is inside the outcome.
      return { kind: "result", result: { accepted: asked.length > 1 } };
    });
    while (listIncoming(dir).length > 0) await Bun.sleep(5);
    chat.close();
    expect(asked).toEqual(["from the phone", "from the phone"]);

    const turn = chat.turnStarted("from the phone");
    turn.text("ok");
    turn.finish(false);
    expect(lines()).toEqual(["assistant: ok"]);
  });

  test("an accepted topic message is delivered once, and a refused one is not sent again", async () => {
    for (const outcome of [
      { kind: "result", result: { accepted: true } },
      { kind: "error", error: { code: -32601, message: "Method not found" } },
    ] as const) {
      queueIncoming(dir, "once");
      const chat = bridge();
      let asked = 0;
      chat.listen(async () => {
        asked += 1;
        return outcome;
      });
      await Bun.sleep(60);
      chat.close();
      expect(asked).toBe(1);
      expect(listIncoming(dir)).toEqual([]);
    }
  });

  test("an opened project gets its topic once, before anything is asked from it", async () => {
    const bot = new FakeBotApi();
    queueProjectOpened(dir, "/work/shop", Date.now());
    queueProjectOpened(dir, "/work/shop", Date.now());
    await flushProjectsOpened({ bot, dir, telegram: TELEGRAM });
    expect(readProjectTopic(dir, "/work/shop", TELEGRAM.chatId)?.name).toBe("shop");
    await flushProjectsOpened({ bot, dir, telegram: TELEGRAM });
    expect(bot.calls.filter((call) => call.method === "createForumTopic")).toHaveLength(1);
  });

  test("opening a project asks for its topic, but not for a temporary folder or an opted-out process", () => {
    const options = { dir, env: {}, relayAvailable: () => true };
    announceProjectOpened(options, path.join(dir, "scratch"));
    announceProjectOpened({ ...options, env: { KERYX_ASSISTANT: "0" } }, "/work/shop");
    announceProjectOpened({ ...options, relayAvailable: () => false }, "/work/shop");
    expect(existsSync(path.join(assistantDirPath(dir), "project-opened"))).toBe(false);
    announceProjectOpened(options, "/work/shop");
    expect(readdirSync(path.join(assistantDirPath(dir), "project-opened"))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Voice, reactions and project topics (the operator's Telegram input).

const OGG = new Uint8Array([79, 103, 103, 83, 1, 2, 3]);
const sayRunner =
  (spoken: string[] = []): KeshaRunner =>
  async (args, options) => {
    spoken.push(`${args.join(" ")} | ${options.stdin ?? ""}`);
    writeFileSync(args[args.indexOf("--out") + 1] as string, OGG);
    return "";
  };
const transcriber =
  (text: string, seen: string[] = []): KeshaRunner =>
  async (args) => {
    seen.push(args.slice(1).join(" "));
    expect(readFileSync(args[0] as string).length).toBeGreaterThan(0);
    return `${text}\n`;
  };
const tempFilesLeft = (): string[] => {
  try {
    return readdirSync(path.join(assistantDirPath(dir), "voice-tmp"));
  } catch {
    return [];
  }
};

describe("voice, reactions and project tasks from Telegram", () => {
  const handler = (voice?: KeshaRunner) =>
    createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => Date.now(), ...(voice === undefined ? {} : { voice: { run: voice } }) });
  const machineTopic = async (): Promise<number> => (await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "hi" })).threadId;
  const projectTopic = (): Promise<number> => ensureProjectTopic(api, dir, TELEGRAM.chatId, "/work/shop");
  const SHOP = '[Telegram, project topic "shop" — /work/shop]';

  test("a text in the machine topic gets 👀, and 👍 once the app has accepted it", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    const update = api.pushMessage({ fromId: OWNER_ID, text: "list my projects", threadId });
    await handler().handle([update]);

    const messageId = update.message?.message_id as number;
    expect(api.reactions.map((reaction) => [reaction.messageId, reaction.emoji])).toEqual([[messageId, "👀"]]);
    expect(listIncoming(dir).map((entry) => [entry.text, entry.messageId, entry.voice])).toEqual([["list my projects", messageId, undefined]]);

    const chat = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5 });
    chat.listen(async () => ({ kind: "result", result: { accepted: true } }));
    while (listIncoming(dir).length > 0) await Bun.sleep(5);
    chat.close();
    expect(await flushAccepted({ bot: api, telegram: TELEGRAM, dir })).toBe(1);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀", "👍"]);
    expect(await flushAccepted({ bot: api, telegram: TELEGRAM, dir })).toBe(0);
  });

  test("a failing reaction does not stop the message", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    const broken = new Proxy(api, { get: (target, key) => (key === "setMessageReaction" ? async () => Promise.reject(new Error("no")) : Reflect.get(target, key)) });
    await createCallbackHandler({ bot: broken, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => Date.now() }).handle([api.pushMessage({ fromId: OWNER_ID, text: "go", threadId })]);
    expect(listIncoming(dir)).toHaveLength(1);
  });

  test("a text in a project topic is queued with the project named; General is not read", async () => {
    const threadId = await projectTopic();
    writeChatListener(dir, process.pid);
    await handler().handle([
      api.pushMessage({ fromId: OWNER_ID, text: "fix the cart bug in a new session", threadId }),
      api.pushMessage({ fromId: OWNER_ID, text: "general chatter" }),
      api.pushMessage({ fromId: STRANGER_ID, text: "from a stranger", threadId }),
    ]);
    const queued = listIncoming(dir);
    expect(queued.map((entry) => entry.text)).toEqual([`${SHOP} fix the cart bug in a new session`]);
    expect(queued[0]?.project).toBe("/work/shop");
  });

  test("a project topic gets the same refusals, in that topic", async () => {
    const threadId = await projectTopic();
    writeChatListener(dir, process.pid);
    removeChatListener(dir, process.pid);
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "do it", threadId })]);
    expect(api.sent.at(-1)?.text).toContain("not open in Keryx Desktop");
    expect(api.sent.at(-1)?.messageThreadId).toBe(threadId);
    writeChatListener(dir, process.pid);
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "/mode auto", threadId })]);
    expect(api.sent.at(-1)?.text).toContain("Commands are not run from Telegram");
    expect(listIncoming(dir)).toEqual([]);
  });

  test("a voice note is transcribed, echoed as 🎤, and queued as a voice message", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f1", new Uint8Array([1, 2, 3]));
    const seen: string[] = [];
    await handler(transcriber("what is <running> now", seen)).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f1", duration: 4, threadId })]);

    expect(seen).toEqual(["--format transcript -q"]);
    expect(api.sent.at(-1)?.text).toBe("🎤 <i>what is &lt;running&gt; now</i>");
    expect(api.chatActions.some((action) => action.action === "typing")).toBe(true);
    expect(listIncoming(dir).map((entry) => [entry.text, entry.voice])).toEqual([["what is <running> now", true]]);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀"]);
    expect(tempFilesLeft()).toEqual([]);
  });

  test("a voice note in a project topic is queued for that project", async () => {
    const threadId = await projectTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f2", new Uint8Array([1]));
    await handler(transcriber("start a new session")).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f2", duration: 2, threadId, kind: "audio" })]);
    expect(listIncoming(dir).map((entry) => [entry.text, entry.voice, entry.project])).toEqual([[`${SHOP} start a new session`, true, "/work/shop"]]);
  });

  test("a failed transcription is reported and nothing is queued", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f3", new Uint8Array([1]));
    const failing: KeshaRunner = async () => {
      throw new VoiceError("kesha is not installed");
    };
    await handler(failing).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f3", duration: 2, threadId })]);
    expect(api.sent.at(-1)?.text).toBe("⚠️ Voice could not be transcribed: kesha is not installed. Send it as text.");
    expect(listIncoming(dir)).toEqual([]);
    expect(tempFilesLeft()).toEqual([]);
  });

  test("a voice note from a stranger, with no chat open, or too large is not transcribed", async () => {
    const threadId = await machineTopic();
    api.registerFile("f4", new Uint8Array([1]));
    let ran = 0;
    const counting: KeshaRunner = async () => {
      ran += 1;
      return "x";
    };
    writeChatListener(dir, process.pid);
    await handler(counting).handle([api.pushVoice({ fromId: STRANGER_ID, fileId: "f4", duration: 2, threadId })]);
    removeChatListener(dir, process.pid);
    await handler(counting).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f4", duration: 2, threadId })]);
    expect(api.sent.at(-1)?.text).toContain("not open in Keryx Desktop");
    writeChatListener(dir, process.pid);
    await handler(counting).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f4", duration: 2, threadId, fileSize: 25 * 1024 * 1024 })]);
    expect(api.sent.at(-1)?.text).toContain("larger than 20 MB");
    expect(ran).toBe(0);
    expect(listIncoming(dir)).toEqual([]);
  });

  test("the reply to a voice message is retold, queued, then spoken with its quote", async () => {
    const threadId = await projectTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f5", new Uint8Array([1]));
    await handler(transcriber("status please")).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f5", duration: 2, threadId })]);

    const recaps: string[] = [];
    const chat = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5 }, process.pid, {
      recap: async (reply, sessionId) => {
        recaps.push(`${sessionId}:${reply}`);
        return "Two tests fail <b>in</b> shop.";
      },
    });
    const delivered: string[] = [];
    chat.listen(async (message) => {
      delivered.push(message.text);
      return { kind: "result", result: { accepted: true } };
    });
    while (listIncoming(dir).length > 0) await Bun.sleep(5);
    chat.close();

    const turn = chat.turnStarted(delivered[0] as string, "s9");
    turn.text("Two tests fail in shop. See `a.ts`.");
    turn.finish(false);
    while (listVoice(dir).length === 0) await Bun.sleep(5);
    expect(recaps).toEqual(["s9:Two tests fail in shop. See `a.ts`."]);
    expect(listVoice(dir).map((entry) => [entry.text, entry.project])).toEqual([["Two tests fail <b>in</b> shop.", "/work/shop"]]);

    const spoken: string[] = [];
    api.sent.length = 0;
    expect(await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => Date.now(), voice: { run: sayRunner(spoken) } })).toBe(1);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain("say --format ogg-opus --out ");
    expect(spoken[0]).not.toContain("--lang");
    expect(api.chatActions.some((action) => action.action === "record_voice" && action.messageThreadId === threadId)).toBe(true);
    expect(api.sentVoices.map((voice) => [voice.messageThreadId, voice.bytes])).toEqual([[threadId, OGG.length]]);
    expect(api.sent.at(-1)?.text).toBe("🔊 <b>Said aloud</b>\n<blockquote expandable>Two tests fail &lt;b&gt;in&lt;/b&gt; shop.</blockquote>");
    expect(listVoice(dir)).toEqual([]);
    expect(tempFilesLeft()).toEqual([]);
  });

  test("a typed turn is not spoken, and a voice turn without a model recap is retold from its first sentences", async () => {
    queueIncoming(dir, "typed");
    const chat = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5 });
    chat.listen(async () => ({ kind: "result", result: { accepted: true } }));
    while (listIncoming(dir).length > 0) await Bun.sleep(5);
    const typed = chat.turnStarted("typed");
    typed.text("Done.");
    typed.finish(false);
    await Bun.sleep(20);
    expect(listVoice(dir)).toEqual([]);

    queueIncoming(dir, "spoken", Date.now(), { voice: true });
    while (listIncoming(dir).length > 0) await Bun.sleep(5);
    chat.close();
    const voiced = chat.turnStarted("spoken");
    voiced.text("Первый итог готов. Второй тоже. Третий ждёт.\n\n```ts\nconst x = 1;\n```\nЧетвёртый.");
    voiced.finish(false);
    while (listVoice(dir).length === 0) await Bun.sleep(5);
    expect(listVoice(dir)[0]?.text).toBe("Первый итог готов. Второй тоже. Третий ждёт.");

    const spoken: string[] = [];
    await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => Date.now(), voice: { run: sayRunner(spoken) } });
    expect(spoken[0]).toContain("--lang ru");
    expect(spoken[0]).toContain("| Первый итог");
  });

  test("a recap that cannot be spoken gets one note, and a secret is not queued", async () => {
    queueVoice(dir, `The key is ${FAKE_SECRET} ok.`, undefined, Date.now());
    const box = path.join(assistantDirPath(dir), "chat-voice");
    expect(readdirSync(box).map((name) => readFileSync(path.join(box, name), "utf8")).join("")).not.toContain(FAKE_SECRET);

    const failing: KeshaRunner = async () => {
      throw new VoiceError("kesha is not installed");
    };
    expect(await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => Date.now(), voice: { run: failing } })).toBe(0);
    expect(api.sent.map((message) => message.text)).toEqual(["ℹ️ <i>The reply could not be spoken: kesha is not installed.</i>"]);
    expect(api.sentVoices).toEqual([]);
    expect(listVoice(dir)).toEqual([]);

    queueVoice(dir, "old", undefined, T0);
    await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + MAILBOX_TTL_MS + 1, voice: { run: sayRunner() } });
    expect(listVoice(dir)).toEqual([]);
    expect(api.sentVoices).toEqual([]);
  });
});
