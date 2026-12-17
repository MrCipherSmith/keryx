// The assistant chat mirrored into the machine topic, and messages from the topic handed to the chat.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { createChatBridge } from "../acp/assistant-chat-bridge";
import { announceProjectOpened } from "../acp/assistant-leg";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID, STRANGER_ID } from "../remote/remote.test-helpers";
import { createCallbackHandler } from "./callbacks";
import { flushMirror, flushProjectsOpened, queueProjectOpened, listIncoming, listMirror, MAILBOX_TTL_MS, queueIncoming, queueMirror, removeChatListener, writeChatListener } from "./chat-mailbox";
import { assistantDirPath } from "./paths";
import { readProjectTopic } from "./project-topics";
import { sendToAssistantTopic } from "./telegram-topic";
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

    expect(sentTexts()).toEqual(["<b>You, in the app</b>\nrun &lt;the&gt; tests", "<b>Assistant</b>\n<b>Done</b>, see <code>a.ts</code>"]);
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
