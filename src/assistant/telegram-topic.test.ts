// AC10: the assistant's topic is verified to exist before each send, and its id is read again from the
// store on every send. A topic Telegram no longer has is forgotten, created again, and the send retried
// once.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { ServiceTopics } from "../remote/service-topics";
import { BotApiError } from "../remote/types";
import { assistantTopicsPath } from "./paths";
import { defaultTopicName, telegramFromConfig } from "./telegram-config";
import {
  ensureAssistantTopic,
  ensureSessionTopic,
  ensureWriteHerePinned,
  forgetAssistantTopic,
  isTopicGone,
  readAssistantTopicId,
  sendToAssistantTopic,
  sendToTopics,
  WRITE_HERE_TEXT,
} from "./telegram-topic";
import { defaultAssistantConfig } from "./config";
import { makeDir, TELEGRAM } from "./telegram.test-helpers";

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("topic");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const context = () => ({ bot: api, dir, telegram: TELEGRAM });
const gone = (method: string): BotApiError => new BotApiError("rejected", `${method}: 400 Bad Request: message thread not found`, { status: 400 });

describe("ensureAssistantTopic", () => {
  test("creates the topic with the configured name on first use and stores its id", async () => {
    const id = await ensureAssistantTopic(api, dir, TELEGRAM);
    expect(api.topic(id)?.name).toBe("testhost assistant");
    expect(readAssistantTopicId(dir, TELEGRAM)).toBe(id);
    // It lives in the assistant's own store, under the topic's name; the hub's file is not touched.
    const store = new ServiceTopics({ file: assistantTopicsPath(dir) });
    store.load();
    expect(store.get("testhost assistant", TELEGRAM.chatId)?.threadId).toBe(id);
    expect(existsSync(path.join(dir, "remote", "service-topics.json"))).toBe(false);
  });

  describe("a topic stored in the hub's file by an older version", () => {
    const hubStore = (): ServiceTopics => {
      const hub = new ServiceTopics({ dir });
      hub.load();
      return hub;
    };

    test("is moved over once: the same thread, nothing created, the hub's other topics left", async () => {
      const older = await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "Testhost Assistant" });
      hubStore().put({ name: "Digest", chatId: TELEGRAM.chatId, threadId: 901 });
      hubStore().put({ name: "Testhost Assistant", chatId: TELEGRAM.chatId, threadId: older.message_thread_id });

      expect(await ensureAssistantTopic(api, dir, TELEGRAM)).toBe(older.message_thread_id);
      expect(api.callCount("createForumTopic")).toBe(1);
      expect(hubStore().records().map((record) => record.name)).toEqual(["Digest"]);
    });

    test("is found again when the machine's name changed with the network, and a custom name is not", async () => {
      hubStore().put({ name: "macbook.local assistant", chatId: TELEGRAM.chatId, threadId: 904 });
      hubStore().put({ name: "macbook.lan assistant", chatId: TELEGRAM.chatId, threadId: 905 });
      const as = (topicName: string) => ({ ...TELEGRAM, topicName });
      expect(await ensureAssistantTopic(api, dir, as("macbook.local assistant"))).toBe(904);
      expect(hubStore().records()).toEqual([]);
      expect(await ensureAssistantTopic(api, dir, as("macbook.home assistant"))).toBe(905);
      // Telegram no longer has it: the next one is used, and a topic is created only when none is left.
      forgetAssistantTopic(dir, as("macbook.home assistant"));
      expect(readAssistantTopicId(dir, as("macbook.home assistant"))).toBe(904);
      expect(api.callCount("createForumTopic")).toBe(0);
      expect(readAssistantTopicId(dir, as("Ops"))).toBeUndefined();
    });

    test("is not taken from another chat", async () => {
      hubStore().put({ name: TELEGRAM.topicName, chatId: TELEGRAM.chatId - 1, threadId: 902 });
      expect(readAssistantTopicId(dir, TELEGRAM)).toBeUndefined();
      expect(hubStore().records()).toHaveLength(1);
    });

    test("is not taken again when a running hub writes it back after the move", async () => {
      const stale = { name: TELEGRAM.topicName, chatId: TELEGRAM.chatId, threadId: 903 };
      hubStore().put(stale);
      expect(readAssistantTopicId(dir, TELEGRAM)).toBe(903);
      hubStore().put(stale);
      forgetAssistantTopic(dir, TELEGRAM);
      expect(readAssistantTopicId(dir, TELEGRAM)).toBeUndefined();
    });
  });

  test("uses the stored topic afterwards instead of creating another", async () => {
    const first = await ensureAssistantTopic(api, dir, TELEGRAM);
    const second = await ensureAssistantTopic(api, dir, TELEGRAM);
    expect(second).toBe(first);
    expect(api.callCount("createForumTopic")).toBe(1);
  });

  test("the default name is `<hostname> assistant`", () => {
    expect(defaultTopicName("alpha")).toBe("alpha assistant");
    const resolved = telegramFromConfig({ ...defaultAssistantConfig(), telegram: { topicName: null, chatId: TELEGRAM.chatId, allowedUserIds: [1] } }, "alpha");
    expect(resolved?.topicName).toBe("alpha assistant");
    const named = telegramFromConfig({ ...defaultAssistantConfig(), telegram: { topicName: "Ops", chatId: TELEGRAM.chatId, allowedUserIds: [1] } }, "alpha");
    expect(named?.topicName).toBe("Ops");
  });
});

describe("topic creation in flight (S-10)", () => {
  test("callers that find no topic at the same time share one creation", async () => {
    const ids = await Promise.all([ensureAssistantTopic(api, dir, TELEGRAM), ensureAssistantTopic(api, dir, TELEGRAM), sendToAssistantTopic({ bot: api, telegram: TELEGRAM, dir }, { text: "hi" })]);
    expect(api.callCount("createForumTopic")).toBe(1);
    expect(new Set([ids[0], ids[1], ids[2].threadId]).size).toBe(1);
  });

  test("a session topic is created once for concurrent callers", async () => {
    const session = { sessionId: "s1", project: "/work/app", title: "refactor" };
    const ids = await Promise.all([ensureSessionTopic(api, dir, TELEGRAM.chatId, session), ensureSessionTopic(api, dir, TELEGRAM.chatId, session)]);
    expect(api.callCount("createForumTopic")).toBe(1);
    expect(ids[0]).toBe(ids[1]);
  });

  test("a failed creation is not remembered: the next caller tries again", async () => {
    api.failNext("createForumTopic", new BotApiError("network", "createForumTopic: request failed"));
    await expect(ensureAssistantTopic(api, dir, TELEGRAM)).rejects.toThrow();
    expect(await ensureAssistantTopic(api, dir, TELEGRAM)).toBeGreaterThan(0);
  });
});

describe("sendToAssistantTopic", () => {
  test("probes the topic before it sends", async () => {
    const sent = await sendToAssistantTopic(context(), { text: "one" });
    expect(api.calls.map((call) => call.method).filter((method) => method !== "getUpdates")).toEqual(["createForumTopic", "sendChatAction", "sendMessage"]);
    expect(api.chatActions[0]).toMatchObject({ chatId: TELEGRAM.chatId, messageThreadId: sent.threadId });
    expect(api.sentTo(sent.threadId)).toHaveLength(1);
  });

  test("reads the topic id from the store again on every send", async () => {
    const first = await sendToAssistantTopic(context(), { text: "one" });
    // Another process points the name at a different topic between two sends.
    const other = await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "moved" });
    const store = new ServiceTopics({ file: assistantTopicsPath(dir) });
    store.load();
    store.put({ name: TELEGRAM.topicName, chatId: TELEGRAM.chatId, threadId: other.message_thread_id });

    const second = await sendToAssistantTopic(context(), { text: "two" });
    expect(second.threadId).toBe(other.message_thread_id);
    expect(second.threadId).not.toBe(first.threadId);
    expect(api.sentTo(first.threadId).map((entry) => entry.text)).toEqual(["one"]);
    expect(api.sentTo(second.threadId).map((entry) => entry.text)).toEqual(["two"]);
    // Nothing was created beyond the first topic and the one the test made.
    expect(api.callCount("createForumTopic")).toBe(2);
  });

  test("recreates the topic after it was deleted, and delivers there", async () => {
    const first = await sendToAssistantTopic(context(), { text: "one" });
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: first.threadId });

    const second = await sendToAssistantTopic(context(), { text: "two" });
    expect(second.threadId).not.toBe(first.threadId);
    expect(api.topic(second.threadId)?.name).toBe("testhost assistant");
    expect(api.sentTo(second.threadId).map((entry) => entry.text)).toEqual(["two"]);
    expect(api.callCount("createForumTopic")).toBe(2);
    expect(readAssistantTopicId(dir, TELEGRAM)).toBe(second.threadId);
  });

  test("a send that is refused for a missing topic recreates it and retries once", async () => {
    const first = await sendToAssistantTopic(context(), { text: "one" });
    api.failNext("sendMessage", gone("sendMessage"));
    const second = await sendToAssistantTopic(context(), { text: "two" });
    expect(second.threadId).not.toBe(first.threadId);
    expect(api.sentTo(second.threadId).map((entry) => entry.text)).toEqual(["two"]);
  });

  test("a second refusal is thrown, not retried again", async () => {
    await sendToAssistantTopic(context(), { text: "one" });
    api.failNext("sendChatAction", gone("sendChatAction"), 2);
    await expect(sendToAssistantTopic(context(), { text: "two" })).rejects.toBeInstanceOf(BotApiError);
    // One topic from the first send, one recreated; never a third.
    expect(api.callCount("createForumTopic")).toBe(2);
  });

  test("a network error does not recreate the topic", async () => {
    const first = await sendToAssistantTopic(context(), { text: "one" });
    api.failNext("sendChatAction", new BotApiError("network", "sendChatAction: request failed"));
    await expect(sendToAssistantTopic(context(), { text: "two" })).rejects.toBeInstanceOf(BotApiError);
    expect(api.callCount("createForumTopic")).toBe(1);
    expect(readAssistantTopicId(dir, TELEGRAM)).toBe(first.threadId);
  });

  test("forgetting the stored id makes the next send create the topic again", async () => {
    const first = await sendToAssistantTopic(context(), { text: "one" });
    forgetAssistantTopic(dir, TELEGRAM);
    expect(readAssistantTopicId(dir, TELEGRAM)).toBeUndefined();
    const second = await sendToAssistantTopic(context(), { text: "two" });
    expect(second.threadId).not.toBe(first.threadId);
  });

  test("only a refusal that names the topic counts as gone", () => {
    expect(isTopicGone(gone("sendMessage"))).toBe(true);
    expect(isTopicGone(new BotApiError("rejected", "sendMessage: 400 Bad Request: chat not found", { status: 400 }))).toBe(false);
    expect(isTopicGone(new BotApiError("network", "message thread not found"))).toBe(false);
    expect(isTopicGone(new Error("message thread not found"))).toBe(false);
  });
});

describe("ensureWriteHerePinned", () => {
  test("posts and pins the 'write here' message once per topic, and again in a topic created anew", async () => {
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(true);
    const first = await ensureAssistantTopic(api, dir, TELEGRAM);
    expect(api.sentTo(first).map((message) => message.text)).toEqual([WRITE_HERE_TEXT]);
    expect(api.pins.filter((pin) => pin.kind === "pin").map((pin) => pin.messageId)).toEqual([api.sentTo(first)[0]?.messageId as number]);
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(false);

    // Deleted in Telegram: the next send finds it gone and creates it again; that topic gets its own pinned message.
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: first });
    const second = (await sendToAssistantTopic(context(), { text: "news" })).threadId;
    expect(second).not.toBe(first);
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(true);
    expect(api.sentTo(second).map((message) => message.text)).toEqual(["news", WRITE_HERE_TEXT]);
  });

  test("a stored topic Telegram no longer has is forgotten, and the next call pins in a topic created anew", async () => {
    const first = await ensureAssistantTopic(api, dir, TELEGRAM);
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: first });
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(false);
    expect(readAssistantTopicId(dir, TELEGRAM)).toBeUndefined();
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(true);
    const second = readAssistantTopicId(dir, TELEGRAM);
    expect(second).not.toBe(first);
    expect(api.sentTo(second ?? 0).map((message) => message.text)).toEqual([WRITE_HERE_TEXT]);
  });

  test("a bot that may not pin still posts the message, once", async () => {
    api.failNext("pinChatMessage", new BotApiError("rejected", "pinChatMessage: 400 Bad Request: not enough rights", { status: 400 }));
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(true);
    expect(await ensureWriteHerePinned(api, dir, TELEGRAM)).toBe(false);
    expect(api.sent.filter((message) => message.text === WRITE_HERE_TEXT)).toHaveLength(1);
  });
});

describe("sendToTopics", () => {
  test("no session topic: the machine topic only; with one, a copy there, quoting only where asked", async () => {
    const only = await sendToTopics(context(), { text: "news", replyToMessageId: 5 }, "no-such-session");
    expect(only.copy).toBeUndefined();
    const session = await ensureSessionTopic(api, dir, TELEGRAM.chatId, { sessionId: "s1", project: "/work/app", title: "Fix" });
    const both = await sendToTopics(context(), { text: "news", replyToMessageId: 5 }, "s1", { replyIn: "session" });
    expect(both.copy?.threadId).toBe(session);
    const main = api.sent.find((message) => message.messageId === both.main.messageId);
    const copy = api.sent.find((message) => message.messageId === both.copy?.messageId);
    expect([main?.replyToMessageId, copy?.replyToMessageId]).toEqual([undefined, 5]);
  });

  test("a message sent to a thread Telegram no longer has goes to the machine topic", async () => {
    const machine = await ensureAssistantTopic(api, dir, TELEGRAM);
    const sent = await sendToAssistantTopic(context(), { text: "hint" }, { threadId: 999_999 });
    expect(sent.threadId).toBe(machine);
  });
});
