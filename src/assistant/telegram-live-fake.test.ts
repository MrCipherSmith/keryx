// AC15: a live run against a fake Telegram Bot API posts one escalation, handles a duplicate press,
// and returns the operator's answer to the session, through the broker resolution consumed exactly as
// the ACP session leg (src/acp/assistant-leg.ts) consumes it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createChatBridge } from "../acp/assistant-chat-bridge";
import { createAssistantSeam } from "../acp/assistant-leg";
import { FakeBotApi } from "../remote/fake-bot-api";
import { BotApiError } from "../remote/types";
import { OWNER_ID, until } from "../remote/remote.test-helpers";
import { askViaAssistant } from "./answer-provider";
import { listPending, requestStatus, submitRequest } from "./broker";
import { createCallbackHandler, VOICE_TASK_TAG } from "./callbacks";
import { setAssistantConfigValue } from "./config-write";
import { listIncoming } from "./chat-mailbox";
import { callbackData, escalatePending, readEscalation, writeEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { assistantLockPath, assistantPidPath, assistantTelegramLockPath } from "./paths";
import { assistantStatus, runAssistant, type AssistantTick } from "./process";
import { readRequest } from "./store";
import { sendToAssistantTopic, WRITE_HERE_TEXT } from "./telegram-topic";
import { acquireTelegramLock } from "./telegram-lock";
import { saveAssistantTelegramConfig } from "./config-write";
import { DEADLINE_MS, makeDir, post, press, request, stubProvider, T0, TELEGRAM, cardsSent } from "./telegram.test-helpers";

let dir: string;
let api: FakeBotApi;
let controller: AbortController;
let sessionAbort: AbortController;

beforeEach(() => {
  dir = makeDir("live");
  api = new FakeBotApi();
  controller = new AbortController();
  sessionAbort = new AbortController();
});
afterEach(() => {
  controller.abort();
  sessionAbort.abort();
  rmSync(dir, { recursive: true, force: true });
});

const emptyFeed = { projects: () => [], remote: () => [], presence: () => [], leases: () => [] };

function start(ticks: AssistantTick[]) {
  return runAssistant({
    dir,
    bot: api,
    provider: stubProvider(),
    pid: 4242,
    isAlive: () => true,
    pollMs: 10,
    telegramTimeoutSec: 1,
    signal: controller.signal,
    onTick: (tick) => ticks.push(tick),
  });
}

describe("a 409 from Telegram (S-06)", () => {
  test("stops polling, then the loop polls again after the conflict wait", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "live assistant" }, dir)).toEqual({ ok: true });
    api.failNext("getUpdates", new BotApiError("conflict", "getUpdates: 409 Conflict", { status: 409 }));
    const ticks: AssistantTick[] = [];
    const events: string[] = [];
    const running = runAssistant({
      dir,
      bot: api,
      provider: stubProvider(),
      pid: 4242,
      isAlive: () => true,
      pollMs: 10,
      telegramTimeoutSec: 1,
      conflictRetryMs: 50,
      signal: controller.signal,
      onTick: (tick) => ticks.push(tick),
      onTelegramEvent: (kind) => events.push(kind),
    });
    await until(() => ticks.some((tick) => tick.telegram?.state === "conflict"), "the conflict to show");
    await until(() => events.includes("conflict-retry"), "the loop to try again");
    await until(() => api.callCount("getUpdates") >= 2 && ticks.at(-1)?.telegram?.state === "active", "polling to resume");
    controller.abort();
    expect(await running).toMatchObject({ ok: true });
  });
});

describe("a live run against the fake Bot API", () => {
  test("posts one escalation, handles a duplicate press, and returns the operator's answer to the session", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "live assistant" }, dir)).toEqual({ ok: true });
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    await until(() => ticks.length >= 1, "the first poll");
    expect(ticks[0]?.telegram?.state).toBe("active");

    // The session side: an opted-in ACP session raises a permission and waits for the assistant leg.
    const seam = createAssistantSeam({ env: { KERYX_ASSISTANT: "1" }, dir, deadlineMs: 15_000, pollMs: 10 });
    if (seam === undefined) throw new Error("the seam must exist for an opted-in session");
    const claims: { decision: "allow" | "deny" }[] = [];
    seam.approvalLeg({ sessionId: "s1", project: "/work/app", sessionName: "refactor", tool: "read_file", input: "src/a.ts", reason: "read a source file", stateRef: "s1:turn-1" })(
      sessionAbort.signal,
      (answer) => {
        claims.push(answer);
        return true;
      },
    );

    // One escalation, in the assistant's topic (the session is not one the assistant chat drives), nothing answered yet.
    await until(() => cardsSent(api).length === 1, "the escalation message");
    const message = cardsSent(api)[0];
    const topic = api.topics()[0];
    expect(topic?.name).toBe("live assistant");
    expect(message?.messageThreadId).toBe(topic?.messageThreadId);
    // A permission offers its yes, its no and Ask: an own text means nothing to a permission.
    expect((message?.inlineKeyboard ?? []).flat().map((button) => button.text)).toEqual(["✅ Approve", "❌ Reject", "💬 Ask"]);
    const id = listPending(dir)[0]?.id ?? "";
    expect(id.length).toBeGreaterThan(0);
    expect(claims).toEqual([]);

    // The same button pressed twice (Telegram delivers a callback more than once).
    const press = { fromId: OWNER_ID, data: callbackData("allow", id), messageId: message?.messageId ?? 0, ...(topic === undefined ? {} : { threadId: topic.messageThreadId }) };
    api.pushCallback(press);
    api.pushCallback(press);
    await until(() => claims.length >= 1 && api.answeredCallbacks.length >= 2, "both presses handled");

    // The answer returned to the session exactly once, as the operator's.
    expect(claims).toEqual([{ decision: "allow" }]);
    expect(requestStatus(id, dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" }, decidedBy: "operator" } });
    expect(api.answeredCallbacks.map((entry) => entry.text)).toEqual(["Approved.", "Already answered."]);
    expect(cardsSent(api)).toHaveLength(1);
    expect(api.message(message?.messageId ?? 0)?.inlineKeyboard).toBeUndefined();
    expect(listDecisions(dir).map((entry) => `${entry.outcome}:${entry.decidedBy}`)).toEqual(["escalated:assistant", "answered:operator"]);

    controller.abort();
    expect(await running).toMatchObject({ ok: true });
    // Clean exit: the process files and the assistant's own poller lock are gone.
    expect(existsSync(assistantPidPath(dir))).toBe(false);
    expect(existsSync(assistantLockPath(dir))).toBe(false);
    expect(existsSync(assistantTelegramLockPath(dir))).toBe(false);
    // The serve-side hub's token and lock were never touched.
    expect(existsSync(path.join(dir, "remote", "bot-token"))).toBe(false);
    expect(existsSync(path.join(dir, "remote", "poller.lock"))).toBe(false);
  });

  test("a pinned message that never goes out holds back neither the card nor the next ticks", async () => {
    saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir);
    const realSend = api.sendMessage.bind(api);
    api.sendMessage = (params) => (params.text === WRITE_HERE_TEXT ? new Promise(() => undefined) : realSend(params));
    const ticks: AssistantTick[] = [];
    const running = runAssistant({ dir, bot: api, provider: stubProvider(), pid: 4242, isAlive: () => true, pollMs: 10, telegramTimeoutSec: 1, signal: controller.signal, onTick: (tick) => ticks.push(tick), pinWaitMs: 50 });
    submitRequest(request("r1", { raisedAt: new Date().toISOString() }), dir);
    await until(() => cardsSent(api).length === 1, "the escalation message");
    await until(() => ticks.length >= 3, "later ticks");
    controller.abort();
    await running;
  });

  test("a press from a stranger during a live run changes nothing", async () => {
    saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir);
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    submitRequest(request("r1", { raisedAt: new Date().toISOString() }), dir);
    await until(() => cardsSent(api).length === 1, "the escalation message");

    api.pushCallback({ fromId: 999_001, data: callbackData("allow", "r1"), messageId: cardsSent(api)[0]?.messageId ?? 0 });
    await until(() => api.answeredCallbacks.length === 1, "the press handled");
    expect(api.answeredCallbacks[0]?.text).toBe("Not allowed.");
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    controller.abort();
    await running;
  });

  test("a user removed from the allowlist while the poller runs is refused, without a restart", async () => {
    const removed = 999_002;
    saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID, removed] }, dir);
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    submitRequest(request("r1", { raisedAt: new Date().toISOString() }), dir);
    await until(() => cardsSent(api).length === 1, "the escalation message");

    // `keryx assistant telegram set-chat` while the assistant runs: the next press reads the new list.
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    api.pushCallback({ fromId: removed, data: callbackData("allow", "r1"), messageId: cardsSent(api)[0]?.messageId ?? 0 });
    await until(() => api.answeredCallbacks.length === 1, "the press handled");
    expect(api.answeredCallbacks[0]?.text).toBe("Not allowed.");
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);

    controller.abort();
    await running;
  });
});

// Review r1 F-015: the running assistant reads `deadlineSeconds` the way a session does, on every use, so
// `keryx assistant config set deadlineSeconds` (or the Desktop Settings tab) holds both ways without a restart.
describe("F-015: the deadline is read live", () => {
  test("lowered while the assistant runs: a press past the new deadline is not recorded as an answer", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    expect(setAssistantConfigValue("deadlineSeconds", "600", dir)).toMatchObject({ ok: true });
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    await until(() => ticks.length >= 1, "the first poll");
    expect(submitRequest(request("late1", { raisedAt: new Date(Date.now() - 300_000).toISOString() }), dir)).toEqual({ ok: true });
    await until(() => cardsSent(api).length === 1, "the escalation message");

    // A session asking now waits 60 s; the 300 s old row is past that.
    expect(setAssistantConfigValue("deadlineSeconds", "60", dir)).toMatchObject({ ok: true });
    api.pushCallback({ fromId: OWNER_ID, data: callbackData("deny", "late1"), messageId: cardsSent(api)[0]?.messageId ?? 0 });
    await until(() => api.answeredCallbacks.length >= 1, "the press handled");
    controller.abort();
    await running;

    expect(requestStatus("late1", dir)).toMatchObject({ ok: true, status: "dropped", resolution: { reason: "deadline-passed" } });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);
  });

  test("raised while the assistant runs: a request older than the old deadline is still posted and answerable", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    expect(setAssistantConfigValue("deadlineSeconds", "60", dir)).toMatchObject({ ok: true });
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    await until(() => ticks.length >= 1, "the first poll");

    // A session asking now waits 600 s; a row raised 120 s ago is well inside that.
    expect(setAssistantConfigValue("deadlineSeconds", "600", dir)).toMatchObject({ ok: true });
    expect(submitRequest(request("long1", { raisedAt: new Date(Date.now() - 120_000).toISOString() }), dir)).toEqual({ ok: true });
    await until(() => cardsSent(api).length === 1, "the escalation message");
    api.pushCallback({ fromId: OWNER_ID, data: callbackData("allow", "long1"), messageId: cardsSent(api)[0]?.messageId ?? 0 });
    await until(() => api.answeredCallbacks.length >= 1, "the press handled");
    controller.abort();
    await running;

    expect(api.answeredCallbacks[0]?.text).toBe("Approved.");
    expect(requestStatus("long1", dir)).toMatchObject({ ok: true, status: "answered", resolution: { decidedBy: "operator" } });
  });

  test("a row posted before a raise keeps the deadline it was posted with: the session that asked stops waiting then", async () => {
    // The session read 120 s when it asked; the escalation records the same deadline.
    const posted = await post(api, dir, "r1");
    expect(readEscalation("r1", dir)?.deadlineMs).toBe(DEADLINE_MS);
    // config.json now says 600 s, but this row's session gave up at 120 s.
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: () => 600_000, now: () => T0 + 200_000 });
    await handler.handle([press(api, "allow", "r1", { messageId: posted.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("This request has expired.");
    expect(requestStatus("r1", dir)).toMatchObject({ ok: true, status: "dropped", resolution: { reason: "deadline-passed" } });
  });
});

// Review r2 F-020: the row carries the deadline its session waits with, stamped when it asks, so a raise between
// the ask and the post cannot let the assistant post or answer a row its session already gave up on.
describe("F-020: the deadline is the one the session asked with", () => {
  test("a session that gave up is not posted after a raise: the row closes dropped, nothing reaches Telegram", async () => {
    const asked = await askViaAssistant(request("gaveup1", { raisedAt: new Date().toISOString() }), { optedIn: true, dir, deadlineMs: 30, pollMs: 5 });
    expect(asked).toEqual({ kind: "fall-back-to-human", reason: "deadline" });
    expect(readRequest("gaveup1", dir)).toMatchObject({ ok: true, request: { deadlineMs: 30 } });

    // config.json says 600 s by the time the assistant gets to the row.
    const report = await escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: 600_000, rightsVersion: () => 3 });
    expect(report.sent).toEqual([]);
    expect(report.expired).toEqual(["gaveup1"]);
    expect(cardsSent(api)).toHaveLength(0);
    expect(requestStatus("gaveup1", dir)).toMatchObject({ ok: true, status: "dropped", resolution: { reason: "deadline-passed-before-send" } });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);
  });

  test("a row asked under 120 s and posted after a raise to 600 s records 120 s; a press at 200 s is not an answer", async () => {
    expect(submitRequest(request("r1", { deadlineMs: DEADLINE_MS }), dir)).toEqual({ ok: true });
    const report = await escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: 600_000, now: () => T0 + 30_000, rightsVersion: () => 3 });
    expect(report.sent).toEqual(["r1"]);
    const record = readEscalation("r1", dir);
    expect(record?.deadlineMs).toBe(DEADLINE_MS);

    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: () => 600_000, now: () => T0 + 200_000 });
    await handler.handle([press(api, "allow", "r1", { messageId: record?.messageId ?? 0 })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("This request has expired.");
    expect(requestStatus("r1", dir)).toMatchObject({ ok: true, status: "dropped", resolution: { reason: "deadline-passed" } });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);
  });

  test("a row's own deadline is judged on a press even when its record carries none (a record written before the field)", async () => {
    const posted = await post(api, dir, "r1", { deadlineMs: 60_000 });
    const record = readEscalation("r1", dir);
    if (record === undefined) throw new Error("test setup: no record");
    const { deadlineMs: _dropped, ...older } = record;
    writeEscalation(older, dir);
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: () => 600_000, now: () => T0 + 90_000 });
    await handler.handle([press(api, "allow", "r1", { messageId: posted.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("This request has expired.");
    expect(requestStatus("r1", dir)).toMatchObject({ ok: true, status: "dropped" });
  });

  test("lowered after the ask: the shorter live deadline still wins (the accepted min rule)", async () => {
    expect(submitRequest(request("r1", { deadlineMs: 600_000 }), dir)).toEqual({ ok: true });
    const report = await escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: 60_000, now: () => T0 + 90_000, rightsVersion: () => 3 });
    expect(report.expired).toEqual(["r1"]);
    expect(cardsSent(api)).toHaveLength(0);
  });

  test("a request whose deadline is not a positive whole number is refused at the door", () => {
    expect(submitRequest(request("bad1", { deadlineMs: 0 }), dir)).toEqual({ ok: false, reason: "invalid-request" });
    expect(submitRequest(request("bad2", { deadlineMs: 1.5 }), dir)).toEqual({ ok: false, reason: "invalid-request" });
  });
});

describe("when Telegram is not set up", () => {
  test("the assistant stays idle on Telegram, calls the bot never, and says so in status", async () => {
    submitRequest(request("r1"), dir);
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    await until(() => ticks.length >= 2, "two polls");

    expect(ticks[0]?.telegram).toMatchObject({ state: "not-configured" });
    expect(ticks[0]?.pending.map((row) => row.id)).toEqual(["r1"]);
    expect(api.calls).toHaveLength(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    const status = await assistantStatus({ dir, feed: emptyFeed, isAlive: () => true });
    expect(status.telegram.state).toBe("not-configured");

    controller.abort();
    expect(await running).toMatchObject({ ok: true });
  });

  test("a second assistant on the same bot does not post", async () => {
    saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir);
    expect(acquireTelegramLock({ dir, pid: 999, isAlive: () => true }).ok).toBe(true);
    submitRequest(request("r1"), dir);
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    await until(() => ticks.length >= 2, "two polls");

    expect(ticks[0]?.telegram).toMatchObject({ state: "lock-held" });
    expect(cardsSent(api)).toHaveLength(0);
    expect(api.callCount("getUpdates")).toBe(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    controller.abort();
    await running;
    // The holder's lock is not ours to remove.
    expect(existsSync(assistantTelegramLockPath(dir))).toBe(true);
  });
});

describe("a voice note through a live run", () => {
  test("is transcribed, reacted to, answered in the app chat, and the recap comes back as a voice note", async () => {
    const config = { chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "live assistant" };
    expect(saveAssistantTelegramConfig(config, dir)).toEqual({ ok: true });
    const threadId = (await sendToAssistantTopic({ bot: api, telegram: config, dir }, { text: "hi" })).threadId;
    api.registerFile("v1", new Uint8Array([1, 2]));
    const ticks: AssistantTick[] = [];
    const running = runAssistant({
      dir,
      bot: api,
      provider: stubProvider(),
      pid: 4242,
      isAlive: () => true,
      pollMs: 10,
      telegramTimeoutSec: 1,
      signal: controller.signal,
      onTick: (tick) => ticks.push(tick),
      voice: {
        run: async (args) => {
          if (args[0] === "say") {
            writeFileSync(args[args.indexOf("--out") + 1] as string, new Uint8Array([7, 7, 7]));
            return "";
          }
          return "how many tests fail";
        },
      },
    });
    await until(() => ticks.length >= 1, "the first poll");

    // The app's chat: it takes what arrives and answers it.
    const chat = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 10 }, process.pid);
    const taken: string[] = [];
    chat.listen(async (message) => {
      taken.push(message.text);
      return { kind: "result", result: { accepted: true } };
    });
    const update = api.pushVoice({ fromId: OWNER_ID, fileId: "v1", duration: 3, threadId });
    const spokenId = update.message?.message_id;
    expect(typeof spokenId).toBe("number");
    await until(() => taken.length === 1, "the chat took the transcript");
    expect(taken).toEqual([`${VOICE_TASK_TAG} how many tests fail`]);
    await until(() => api.reactions.length === 2, "the 👍");
    const turn = chat.turnStarted(`${VOICE_TASK_TAG} how many tests fail`);
    turn.text("Two tests fail in the cart module.");
    turn.finish(false);
    await until(() => api.sentVoices.length === 1, "the voice note");
    await until(() => api.sent.some((message) => message.text.startsWith("Two tests fail")), "the reply");

    // One voice turn: the echo, the answer and the voice note, each an answer to the spoken message.
    const echo = api.sent.find((message) => message.text.startsWith("🎤"));
    expect(echo?.text).toBe("🎤 <blockquote expandable>how many tests fail</blockquote>");
    expect(echo?.replyToMessageId).toBe(spokenId);
    expect(api.sent.find((message) => message.text.startsWith("Two tests fail"))?.replyToMessageId).toBe(spokenId);
    expect(api.sentVoices[0]?.replyToMessageId).toBe(spokenId);
    expect(api.reactions.map((reaction) => reaction.emoji)).toEqual(["👀", "👍"]);
    expect(api.sentVoices[0]?.messageThreadId).toBe(threadId);
    // The recap here is the reply itself: quoting it again would print the same words twice.
    expect(api.sent.some((message) => message.text.startsWith("🔊"))).toBe(false);
    expect(listIncoming(dir)).toEqual([]);

    chat.close();
    controller.abort();
    expect(await running).toMatchObject({ ok: true });
  });
});
