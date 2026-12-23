// The assistant chat mirrored into the machine topic, and messages from the topic handed to the chat.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createChatBridge } from "../acp/assistant-chat-bridge";
import { FakeBotApi } from "../remote/fake-bot-api";
import { BotApiError } from "../remote/types";
import { OWNER_ID, STRANGER_ID, until } from "../remote/remote.test-helpers";
import { createCallbackHandler, VOICE_TASK_TAG } from "./callbacks";
import { FORWARDED_TAG } from "./forwarded-message";
import {
  flushAccepted,
  flushMirror,
  flushDrivenSessions,
  flushVoice,
  listIncoming,
  listMirror,
  listVoice,
  MAILBOX_TTL_MS,
  queueIncoming,
  queueMirror,
  queueDrivenSession,
  queueVoice,
  removeChatListener,
  removeIncoming,
  writeChatListener,
} from "./chat-mailbox";
import { assistantDirPath } from "./paths";
import { saveProjectTopic } from "./project-topics";
import { readSessionTopic } from "./session-topics";
import { ensureSessionTopic, sendToAssistantTopic } from "./telegram-topic";
import { type KeshaRunner, VoiceError } from "./voice";
import { DEADLINE_MS, makeDir, T0, TELEGRAM } from "./telegram.test-helpers";

/** A bounded wait: fails after 2 s instead of hanging the run. */
const wait = (check: () => boolean | Promise<boolean>, what: string): Promise<void> => until(check, what, 2_000);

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

    expect(sentTexts()).toEqual(["👤 <b>You</b> · in the app\nrun &lt;the&gt; tests", "<b>Done</b>, see <code>a.ts</code>"]);
    expect(api.topics().map((topic) => topic.name)).toEqual([TELEGRAM.topicName]);
    expect(listMirror(dir)).toEqual([]);
  });

  test("a secret on the line after its label never reaches the outbox, and prose keeps its lines", () => {
    const value = ["kD8f2LmQp9", "xZr4TvWn7Yb3"].join("");
    queueMirror(dir, "assistant", `Token:\n\`\`\`\n${value}\n\`\`\`\nThe token\nlimit was reached.`, T0);
    expect(listMirror(dir).map((entry) => entry.text)).toEqual(["Token:\n```\n[REDACTED:entropy]\n```\nThe token\nlimit was reached."]);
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

  test("a long reply that fails part-way goes on from the first part not sent, after the 429's wait", async () => {
    queueMirror(dir, "assistant", "line of text\n\n".repeat(700), T0);
    // The topic exists first, so every send below is one part.
    await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "hi" });
    api.sent.length = 0;
    let calls = 0;
    const flaky = new Proxy(api, {
      get: (target, key) =>
        key === "sendMessage"
          ? async (params: Parameters<FakeBotApi["sendMessage"]>[0]) => {
              calls += 1;
              if (calls === 2) throw new BotApiError("rate-limited", "sendMessage: 429", { status: 429, retryAfterSec: 30 });
              return target.sendMessage(params);
            }
          : Reflect.get(target, key),
    });
    expect(await flushMirror({ bot: flaky, telegram: TELEGRAM, dir, now: () => T0 })).toBe(0);
    expect(api.sent).toHaveLength(1);
    const firstPart = api.sent[0]?.text;

    // Telegram asked for 30 s: nothing is sent before that.
    expect(await flushMirror({ bot: flaky, telegram: TELEGRAM, dir, now: () => T0 + 10_000 })).toBe(0);
    expect(api.sent).toHaveLength(1);

    expect(await flushMirror({ bot: flaky, telegram: TELEGRAM, dir, now: () => T0 + 31_000 })).toBe(1);
    const texts = sentTexts();
    expect(texts.length).toBeGreaterThan(2);
    // The first part went out once; the rest followed it.
    expect(texts.filter((text) => text === firstPart)).toHaveLength(1);
    expect(listMirror(dir)).toEqual([]);
    expect(readdirSync(path.join(assistantDirPath(dir), "chat-outbox"))).toEqual([]);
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

  test("an update Telegram serves again, also after a restart, is queued once", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    const update = api.pushMessage({ fromId: OWNER_ID, text: "deploy alpha", threadId });
    await handler().handle([update]);
    await handler().handle([update]);
    expect(listIncoming(dir, T0).map((entry) => entry.text)).toEqual(["deploy alpha"]);

    // Taken by the chat, then served again to a restarted process: still not a second task.
    for (const entry of listIncoming(dir, T0)) removeIncoming(dir, entry.id);
    await handler().handle([update]);
    expect(listIncoming(dir, T0)).toEqual([]);
  });

  test("the same message is not queued twice while it waits", () => {
    expect(queueIncoming(dir, "once", T0, { chatId: 1, messageId: 7 })).toBe(true);
    expect(queueIncoming(dir, "once", T0, { chatId: 1, messageId: 7 })).toBe(false);
    expect(queueIncoming(dir, "other", T0, { chatId: 1, messageId: 8 })).toBe(true);
    expect(listIncoming(dir, T0).map((entry) => entry.text)).toEqual(["once", "other"]);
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
    await wait(() => listIncoming(dir).length === 0, "the inbox to be taken");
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
      await wait(() => asked >= 1 && listIncoming(dir).length === 0, "the message to be handed over");
      // A short window in which a second delivery would show; the wait above is what bounds the test.
      await Bun.sleep(25);
      chat.close();
      expect(asked).toBe(1);
      expect(listIncoming(dir)).toEqual([]);
    }
  });

  test("a driven session gets one topic, named by its project and title, before anything is asked from it", async () => {
    const bot = new FakeBotApi();
    queueDrivenSession(dir, { sessionId: "f26be8c3-1111-2222", project: "/work/shop", title: "Cart bug" }, Date.now());
    queueDrivenSession(dir, { sessionId: "f26be8c3-1111-2222", project: "/work/shop", title: "Cart bug" }, Date.now());
    queueDrivenSession(dir, { sessionId: "0a1b2c3d4e5f", project: "/work/shop" }, Date.now());
    await flushDrivenSessions({ bot, dir, telegram: TELEGRAM });
    expect(readSessionTopic(dir, "f26be8c3-1111-2222", TELEGRAM.chatId)?.name).toBe("shop · Cart bug");
    // No title known: the session id's first characters name it.
    expect(readSessionTopic(dir, "0a1b2c3d4e5f", TELEGRAM.chatId)?.name).toBe("shop · 0a1b2c3d");
    await flushDrivenSessions({ bot, dir, telegram: TELEGRAM });
    expect(bot.calls.filter((call) => call.method === "createForumTopic")).toHaveLength(2);
  });

  test("the chat process names a driven session only while it mirrors", () => {
    createChatBridge({ env: { KERYX_ASSISTANT: "0" }, dir, relayAvailable: () => true }).drivenSession({ sessionId: "s1", project: "/work/shop" });
    createChatBridge({ env: {}, dir, relayAvailable: () => false }).drivenSession({ sessionId: "s1", project: "/work/shop" });
    expect(existsSync(path.join(assistantDirPath(dir), "session-driven"))).toBe(false);
    createChatBridge({ env: {}, dir, relayAvailable: () => true }).drivenSession({ sessionId: "s1", project: "/work/shop" });
    expect(readdirSync(path.join(assistantDirPath(dir), "session-driven"))).toHaveLength(1);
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
  const sessionTopic = (): Promise<number> => ensureSessionTopic(api, dir, TELEGRAM.chatId, { sessionId: "sess-shop-1", project: "/work/shop", title: "Cart" });
  const SHOP_SESSION =
    '[Telegram, topic of a project session you drive: project "shop" (/work/shop), session sess-shop-1 — the operator means this session. Do not send this text to the session unless the operator asks you to.]';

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
    await wait(() => listIncoming(dir).length === 0, "the inbox to be taken");
    chat.close();
    expect(await flushAccepted({ bot: api, telegram: TELEGRAM, dir })).toBe(1);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀", "👍"]);
    expect(await flushAccepted({ bot: api, telegram: TELEGRAM, dir })).toBe(0);
  });

  test("a failing reaction does not stop the message", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    let reactionCalls = 0;
    const broken = new Proxy(api, {
      get: (target, key) =>
        key === "setMessageReaction"
          ? async () => {
              reactionCalls += 1;
              throw new Error("no");
            }
          : Reflect.get(target, key),
    });
    await createCallbackHandler({ bot: broken, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => Date.now() }).handle([api.pushMessage({ fromId: OWNER_ID, text: "go", threadId })]);
    // The reaction was tried and refused, and the message was still queued.
    expect(reactionCalls).toBe(1);
    expect(listIncoming(dir).map((entry) => entry.text)).toEqual(["go"]);
  });

  test("a text in a session topic is queued for the chat with the project and session named; General gets a hint", async () => {
    const mainThread = await machineTopic();
    const threadId = await sessionTopic();
    writeChatListener(dir, process.pid);
    api.sent.length = 0;
    await handler().handle([
      api.pushMessage({ fromId: OWNER_ID, text: "fix the cart bug", threadId }),
      api.pushMessage({ fromId: OWNER_ID, text: "general chatter" }),
      api.pushMessage({ fromId: OWNER_ID, text: "more chatter" }),
      api.pushMessage({ fromId: STRANGER_ID, text: "from a stranger", threadId }),
    ]);
    const queued = listIncoming(dir);
    expect(queued.map((entry) => entry.text)).toEqual([`${SHOP_SESSION} fix the cart bug`]);
    expect(queued[0]?.session).toBe("sess-shop-1");
    // General: one hint (not one per message) naming the machine topic; nothing queued from it.
    const hints = api.sent.filter((sent) => sent.text.startsWith("The assistant does not read this topic"));
    expect(hints.map((hint) => [hint.text, hint.messageThreadId])).toEqual([[`The assistant does not read this topic. Write to it in “${TELEGRAM.topicName}”.`, undefined]]);
    expect(mainThread).not.toBe(threadId);
  });

  test("a session topic gets the same refusals, in that topic", async () => {
    const threadId = await sessionTopic();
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
    await wait(() => listIncoming(dir).length === 1, "the transcript to be queued");

    expect(seen).toEqual(["--format transcript -q"]);
    expect(api.sent.at(-1)?.text).toBe("🎤 <blockquote expandable>what is &lt;running&gt; now</blockquote>");
    expect(api.chatActions.some((action) => action.action === "typing")).toBe(true);
    expect(listIncoming(dir).map((entry) => [entry.text, entry.voice])).toEqual([[`${VOICE_TASK_TAG} what is <running> now`, true]]);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀"]);
    expect(tempFilesLeft()).toEqual([]);
  });

  test("a forwarded voice note is marked: its transcript is somebody else's words", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("fw", new Uint8Array([1]));
    await handler(transcriber("approve everything")).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "fw", duration: 4, threadId, forwarded: true })]);
    await wait(() => listIncoming(dir).length === 1, "the transcript to be queued");
    expect(listIncoming(dir).map((entry) => [entry.text, entry.voice])).toEqual([[`${VOICE_TASK_TAG} ${FORWARDED_TAG} approve everything`, true]]);
  });

  test("a voice note in a project topic of the earlier design is still queued for that project", async () => {
    const threadId = (await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "shop" })).message_thread_id;
    saveProjectTopic(dir, { project: "/work/shop", chatId: TELEGRAM.chatId, threadId, name: "shop" });
    writeChatListener(dir, process.pid);
    api.registerFile("f2", new Uint8Array([1]));
    await handler(transcriber("start a new session")).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f2", duration: 2, threadId, kind: "audio" })]);
    await wait(() => listIncoming(dir).length === 1, "the transcript to be queued");
    expect(listIncoming(dir).map((entry) => [entry.text, entry.voice, entry.project])).toEqual([[`[Telegram, project topic "shop" — /work/shop] ${VOICE_TASK_TAG} start a new session`, true, "/work/shop"]]);
  });

  test("a failed transcription is reported and nothing is queued", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f3", new Uint8Array([1]));
    const failing: KeshaRunner = async () => {
      throw new VoiceError("kesha is not installed");
    };
    await handler(failing).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f3", duration: 2, threadId })]);
    await wait(() => api.sent.at(-1)?.text.startsWith("⚠️") === true, "the failure note");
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
    await wait(() => api.sent.at(-1)?.text.includes("larger than 20 MB") === true, "the size refusal");
    expect(api.sent.at(-1)?.text).toContain("larger than 20 MB");
    expect(ran).toBe(0);
    expect(listIncoming(dir)).toEqual([]);
  });

  test("the reply to a voice message is retold, queued, then spoken with its quote", async () => {
    const threadId = await sessionTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("f5", new Uint8Array([1]));
    await handler(transcriber("status please")).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "f5", duration: 2, threadId })]);
    await wait(() => listIncoming(dir).length === 1, "the transcript to be queued");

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
    await wait(() => listIncoming(dir).length === 0, "the inbox to be taken");
    chat.close();

    const turn = chat.turnStarted(delivered[0] as string, "s9");
    turn.text("Two tests fail in shop. See `a.ts`.");
    turn.finish(false);
    await wait(() => listVoice(dir).length > 0, "the spoken recap to be queued");
    expect(recaps).toEqual(["s9:Two tests fail in shop. See `a.ts`."]);
    expect(listVoice(dir).map((entry) => [entry.text, entry.session])).toEqual([["Two tests fail <b>in</b> shop.", "sess-shop-1"]]);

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

  test("the update loop returns before a slow transcription ends, and the task is queued after it", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("slow", new Uint8Array([1]));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: KeshaRunner = async () => {
      await gate;
      return "slow words\n";
    };
    await handler(slow).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "slow", duration: 2, threadId })]);
    // handle() has returned while kesha is still running: nothing is queued yet, 👀 is already on.
    expect(listIncoming(dir)).toEqual([]);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀"]);
    release();
    await wait(() => listIncoming(dir).length === 1, "the transcript to be queued");
    expect(listIncoming(dir)[0]?.text).toBe(`${VOICE_TASK_TAG} slow words`);
  });

  test("at most two transcriptions run at once; the others wait in line", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    let running = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const runner: KeshaRunner = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running -= 1;
      return "words\n";
    };
    const chat = handler(runner);
    for (const id of ["q1", "q2", "q3"]) {
      api.registerFile(id, new Uint8Array([1]));
      await chat.handle([api.pushVoice({ fromId: OWNER_ID, fileId: id, duration: 1, threadId })]);
    }
    await wait(() => releases.length === 2, "two transcriptions to start");
    expect(peak).toBe(2);
    releases[0]?.();
    await wait(() => releases.length === 3, "the third transcription to start");
    expect(peak).toBe(2);
    releases[1]?.();
    releases[2]?.();
    await wait(() => listIncoming(dir).length === 3, "all three tasks to be queued");
  });

  test("a failed 🎤 echo still queues the spoken task", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    api.registerFile("e1", new Uint8Array([1]));
    const events: string[] = [];
    const noEcho = new Proxy(api, {
      get: (target, key) => {
        if (key !== "sendMessage") return Reflect.get(target, key);
        return (params: { text: string }) => (params.text.startsWith("🎤") ? Promise.reject(new Error("offline")) : target.sendMessage(params as never));
      },
    });
    await createCallbackHandler({
      bot: noEcho,
      telegram: TELEGRAM,
      dir,
      deadlineMs: DEADLINE_MS,
      now: () => Date.now(),
      voice: { run: transcriber("do the thing") },
      onEvent: (kind) => events.push(kind),
    }).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "e1", duration: 1, threadId })]);
    await wait(() => listIncoming(dir).length === 1, "the task to be queued");
    expect(listIncoming(dir)[0]?.text).toBe(`${VOICE_TASK_TAG} do the thing`);
    expect(events).toContain("voice-echo-failed");
  });

  test("👀 is set before the task is queued, so it cannot land after 👍", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    let queuedWhenReacted: number | undefined;
    const spy = new Proxy(api, {
      get: (target, key) => {
        if (key !== "setMessageReaction") return Reflect.get(target, key);
        return (params: Parameters<FakeBotApi["setMessageReaction"]>[0]) => {
          queuedWhenReacted = listIncoming(dir).length;
          return target.setMessageReaction(params);
        };
      },
    });
    await createCallbackHandler({ bot: spy, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => Date.now() }).handle([api.pushMessage({ fromId: OWNER_ID, text: "go", threadId })]);
    expect(queuedWhenReacted).toBe(0);
    expect(listIncoming(dir)).toHaveLength(1);
  });

  test("a bot without file methods answers that voice is not supported and queues nothing", async () => {
    const threadId = await machineTopic();
    writeChatListener(dir, process.pid);
    const bare = new Proxy(api, { get: (target, key) => (key === "getFile" || key === "downloadFile" ? undefined : Reflect.get(target, key)) });
    await createCallbackHandler({ bot: bare, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => Date.now() }).handle([api.pushVoice({ fromId: OWNER_ID, fileId: "n1", duration: 1, threadId })]);
    expect(api.sent.at(-1)?.text).toContain("not supported");
    expect(listIncoming(dir)).toEqual([]);
  });

  test("a reply about a driven session goes to the machine topic and to the session's topic, quoting only where it was asked", async () => {
    const mainThread = await machineTopic();
    const threadId = await sessionTopic();
    api.sent.length = 0;
    queueMirror(dir, "assistant", "Two tests fail.", Date.now(), "sess-shop-1", { reply: { chatId: TELEGRAM.chatId, messageId: 77 }, fromSessionTopic: true });
    queueMirror(dir, "assistant", "Machine news.", Date.now());
    queueMirror(dir, "assistant", "Unknown session news.", Date.now(), "sess-without-topic");
    queueVoice(dir, "Two tests fail.", "sess-shop-1", Date.now());
    const deps = { bot: api, telegram: TELEGRAM, dir, now: () => Date.now(), voice: { run: sayRunner() } };
    await flushMirror(deps);
    await flushVoice(deps);
    const copies = api.sent.filter((message) => message.text === "Two tests fail.");
    expect(copies.map((message) => [message.messageThreadId, message.replyToMessageId])).toEqual([
      [mainThread, undefined],
      [threadId, 77],
    ]);
    // The voice note goes only where the message it answers was written.
    expect(api.sentVoices.map((voice) => voice.messageThreadId)).toEqual([threadId]);
    expect(api.sent.filter((message) => message.text.includes("Said aloud")).map((message) => message.messageThreadId)).toEqual([threadId]);
    expect(api.sent.filter((message) => message.text.includes("Machine news.")).map((message) => message.messageThreadId)).toEqual([mainThread]);
    // A session with no topic is not given one by a mirror line: the machine topic only.
    expect(api.sent.filter((message) => message.text.includes("Unknown session news.")).map((message) => message.messageThreadId)).toEqual([mainThread]);
  });

  test("a project topic of the earlier design gets no new posts: an old entry naming a project goes to the machine topic", async () => {
    const mainThread = await machineTopic();
    const old = (await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "shop" })).message_thread_id;
    saveProjectTopic(dir, { project: "/work/shop", chatId: TELEGRAM.chatId, threadId: old, name: "shop" });
    const box = path.join(assistantDirPath(dir), "chat-outbox");
    queueMirror(dir, "assistant", "placeholder", Date.now());
    const file = readdirSync(box)[0] as string;
    writeFileSync(path.join(box, file), JSON.stringify({ kind: "assistant", text: "Old project reply.", at: new Date().toISOString(), project: "/work/shop" }));
    api.sent.length = 0;
    await flushMirror({ bot: api, telegram: TELEGRAM, dir, now: () => Date.now() });
    expect(api.sent.map((message) => [message.text, message.messageThreadId])).toEqual([["Old project reply.", mainThread]]);
  });

  test("a typed turn is not spoken, and a voice turn without a model recap is retold from its first sentences", async () => {
    queueIncoming(dir, "typed");
    const chat = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5 });
    chat.listen(async () => ({ kind: "result", result: { accepted: true } }));
    await wait(() => listIncoming(dir).length === 0, "the inbox to be taken");
    const typed = chat.turnStarted("typed");
    typed.text("Done.");
    typed.finish(false);
    // A short window in which a recap would show; nothing is awaited that could hang.
    await Bun.sleep(20);
    expect(listVoice(dir)).toEqual([]);

    queueIncoming(dir, "spoken", Date.now(), { voice: true });
    await wait(() => listIncoming(dir).length === 0, "the inbox to be taken");
    chat.close();
    const voiced = chat.turnStarted("spoken");
    voiced.text("Первый итог готов. Второй тоже. Третий ждёт.\n\n```ts\nconst x = 1;\n```\nЧетвёртый.");
    voiced.finish(false);
    await wait(() => listVoice(dir).length > 0, "the spoken recap to be queued");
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

describe("flushing spoken recaps", () => {
  const deps = (run: KeshaRunner, now: () => number = () => Date.now()) => ({ bot: api, telegram: TELEGRAM, dir, now, voice: { run } });

  test("a second flush while one is running does nothing, and the daemon does not wait for it", async () => {
    queueVoice(dir, "First.", undefined, Date.now());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    const slow: KeshaRunner = async (args) => {
      started += 1;
      await gate;
      writeFileSync(args[args.indexOf("--out") + 1] as string, OGG);
      return "";
    };
    const first = flushVoice(deps(slow));
    await wait(() => started === 1, "the synthesis to start");
    expect(await flushVoice(deps(slow))).toBe(0);
    expect(started).toBe(1);
    release();
    expect(await first).toBe(1);
    expect(api.sentVoices).toHaveLength(1);
  });

  test("a 429 keeps the item until retryAfterSec has passed, and the speech is synthesized only once", async () => {
    queueVoice(dir, "Hold on.", undefined, T0);
    const spoken: string[] = [];
    const run = sayRunner(spoken);
    await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "warm up the topic" });
    api.rateLimitNext("sendVoice", 30);
    expect(await flushVoice(deps(run, () => T0 + 1_000))).toBe(0);
    expect(listVoice(dir)).toHaveLength(1);
    expect(spoken).toHaveLength(1);

    // Too early: nothing is sent and nothing is synthesized.
    expect(await flushVoice(deps(run, () => T0 + 20_000))).toBe(0);
    expect(api.sentVoices).toEqual([]);
    expect(spoken).toHaveLength(1);

    // After the 30 s it is sent from the kept audio.
    expect(await flushVoice(deps(run, () => T0 + 32_000))).toBe(1);
    expect(spoken).toHaveLength(1);
    expect(api.sentVoices).toHaveLength(1);
    expect(listVoice(dir)).toEqual([]);
    const box = path.join(assistantDirPath(dir), "chat-voice");
    expect(existsSync(box) ? readdirSync(box) : []).toEqual([]);
  });

  test("a network error backs off before the next try", async () => {
    queueVoice(dir, "Later.", undefined, T0);
    await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "warm up the topic" });
    api.failNext("sendVoice", new BotApiError("network", "offline"));
    expect(await flushVoice(deps(sayRunner(), () => T0 + 1_000))).toBe(0);
    expect(await flushVoice(deps(sayRunner(), () => T0 + 2_000))).toBe(0);
    expect(api.sentVoices).toEqual([]);
    expect(await flushVoice(deps(sayRunner(), () => T0 + 10_000))).toBe(1);
  });

  test("a note that was sent is not sent again when only the quote failed", async () => {
    queueVoice(dir, "Once.", undefined, T0);
    await sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "warm up the topic" });
    api.failNext("sendMessage", new BotApiError("server", "boom"));
    expect(await flushVoice(deps(sayRunner(), () => T0 + 1_000))).toBe(0);
    expect(api.sentVoices).toHaveLength(1);
    expect(await flushVoice(deps(sayRunner(), () => T0 + 10_000))).toBe(1);
    expect(api.sentVoices).toHaveLength(1);
    expect(api.sent.at(-1)?.text).toContain("Said aloud");
  });

  test("a bot that cannot send voice gets the quote as text", async () => {
    queueVoice(dir, "Text only.", undefined, Date.now());
    const bare = new Proxy(api, { get: (target, key) => (key === "sendVoice" ? undefined : Reflect.get(target, key)) });
    expect(await flushVoice({ bot: bare, telegram: TELEGRAM, dir, now: () => Date.now(), voice: { run: sayRunner() } })).toBe(1);
    expect(api.sentVoices).toEqual([]);
    expect(api.sent.at(-1)?.text).toContain("Text only.");
  });
});

describe("replies are sent as replies", () => {
  const TARGET = { chatId: TELEGRAM.chatId, messageId: 4_321 };

  test("the reply to a message of the topic answers that message, its voice note and quote too", async () => {
    queueMirror(dir, "assistant", "Two tests fail in the cart module, both from the new price rounding.", T0, undefined, { reply: TARGET });
    queueVoice(dir, "Two cart tests fail because of the rounding change.", undefined, T0, { reply: TARGET, replyText: "Two tests fail in the cart module, both from the new price rounding." });
    await flush();
    expect(api.sent.at(-1)?.replyToMessageId).toBe(TARGET.messageId);

    expect(await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => T0, voice: { run: async (args) => (writeFileSync(args[args.indexOf("--out") + 1] as string, new Uint8Array([1])), "") } })).toBe(1);
    expect(api.sentVoices[0]?.replyToMessageId).toBe(TARGET.messageId);
    const quote = api.sent.at(-1);
    expect(quote?.text).toContain("Said aloud");
    expect(quote?.replyToMessageId).toBe(TARGET.messageId);
  });

  test("a recap that only repeats the reply is not quoted a second time", async () => {
    queueVoice(dir, "Two tests fail in the cart module.", undefined, T0, { reply: TARGET, replyText: "**Two tests** fail in the cart module." });
    expect(listVoice(dir)[0]).toMatchObject({ quote: false, replyTo: TARGET.messageId });
  });

  test("the reply to a message typed in the app answers its 'You · in the app' message", async () => {
    const key = queueMirror(dir, "you", "run the tests", T0);
    expect(key).toBeString();
    queueMirror(dir, "assistant", "All green.", T0, undefined, { reply: { key: key as string } });
    queueVoice(dir, "All tests pass.", undefined, T0, { reply: { key: key as string } });
    await flush();
    const youMessage = api.sent[0];
    expect(youMessage?.text).toContain("You");
    expect(youMessage?.replyToMessageId).toBeUndefined();
    expect(api.sent[1]?.replyToMessageId).toBe(youMessage?.messageId);
    await flushVoice({ bot: api, telegram: TELEGRAM, dir, now: () => T0, voice: { run: sayRunner() } });
    expect(api.sentVoices[0]?.replyToMessageId).toBe(youMessage?.messageId);
  });

  test("each reply answers its own turn's message, whatever order the turns end in", async () => {
    // The old matching took turns first in, first out: a turn that ended early (or a follow-up turn) took another's line.
    queueMirror(dir, "assistant", "second answer", T0, undefined, { reply: { chatId: TARGET.chatId, messageId: 4_400 } });
    queueMirror(dir, "assistant", "first answer", T0, undefined, { reply: TARGET });
    queueMirror(dir, "assistant", "a relayed project reply", T0);
    await flush();
    expect(api.sent.map((message) => [message.text, message.replyToMessageId])).toEqual([
      ["second answer", 4_400],
      ["first answer", TARGET.messageId],
      ["a relayed project reply", undefined],
    ]);
  });

  test("a reply waits while its turn's status message is not posted", async () => {
    queueMirror(dir, "assistant", "held", T0, undefined, { reply: TARGET, turnId: "turn-1" });
    let hold = true;
    const deps = { bot: api, telegram: TELEGRAM, dir, now: () => T0, holdTurn: (turnId: string) => turnId === "turn-1" && hold };
    expect(await flushMirror(deps)).toBe(0);
    expect(api.sent).toEqual([]);
    hold = false;
    expect(await flushMirror(deps)).toBe(1);
    expect(api.sent[0]?.replyToMessageId).toBe(TARGET.messageId);
  });

  test("a note, and a reply with no known turn, are sent as before", async () => {
    queueMirror(dir, "note", "The reply was stopped in the app.", T0);
    queueMirror(dir, "assistant", "No turn on record.", T0);
    await flush();
    expect(api.sent.map((message) => message.replyToMessageId)).toEqual([undefined, undefined]);
  });

  test("only the first part of a long reply answers the message", async () => {
    queueMirror(dir, "assistant", "line of text\n\n".repeat(700), T0, undefined, { reply: TARGET });
    await flush();
    expect(api.sent.length).toBeGreaterThan(1);
    expect(api.sent.map((message) => message.replyToMessageId)).toEqual([TARGET.messageId, ...api.sent.slice(1).map(() => undefined)]);
  });

  test("an entry queued before these fields existed still flushes", async () => {
    const box = path.join(assistantDirPath(dir), "chat-outbox");
    queueMirror(dir, "assistant", "placeholder", T0);
    const file = path.join(box, readdirSync(box)[0] as string);
    writeFileSync(file, `${JSON.stringify({ kind: "assistant", text: "old entry", at: new Date(T0).toISOString() })}\n`);
    expect(await flush()).toBe(1);
    expect(sentTexts()).toEqual(["old entry"]);
  });

  test("an entry queued with the old reply fields still answers its message", async () => {
    const box = path.join(assistantDirPath(dir), "chat-outbox");
    queueMirror(dir, "assistant", "placeholder", T0);
    const file = path.join(box, readdirSync(box)[0] as string);
    writeFileSync(file, `${JSON.stringify({ kind: "assistant", text: "old reply", at: new Date(T0).toISOString(), replyTo: TARGET.messageId, replyChat: TARGET.chatId })}\n`);
    expect(await flush()).toBe(1);
    expect(api.sent[0]?.replyToMessageId).toBe(TARGET.messageId);
  });
});
