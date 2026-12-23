// AC9: a duplicate press, a press on an answered request and a press by a user who is not allowed
// change nothing, and a send failure or a timeout leaves the request with the operator. A failed send
// records `undelivered` (row and journal); an expired deadline records `dropped` (nobody waits any more,
// see escalation.ts for the status choice). Also the single allow-check, re-read on every press, and the
// assistant's own poller lock.

import { FORWARDED_TAG } from "./forwarded-message";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { FAKE_CHAT_ID, OWNER_ID, STRANGER_ID } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { awaitResolution, requestStatus, resolveRequest, submitRequest } from "./broker";
import { createCallbackHandler, DEFAULT_OTHER_WAIT_MS, readLiveTelegram } from "./callbacks";
import { flushMirror, listIncoming, listMirror, MAILBOX_TTL_MS, REQUEST_NOTE_TTL_MS, writeChatListener } from "./chat-mailbox";
import { buildPendingView } from "./display";
import { escalatePending, MAX_SEND_ATTEMPTS, offeredVerbs, readEscalation, SEND_RETRY_BASE_MS, writeEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { assistantConfigPath, assistantInboxDir } from "./paths";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { acquireTelegramLock } from "./telegram-lock";
import { saveAssistantTelegramConfig } from "./config-write";
import { isAllowedPress } from "./telegram-config";
import { DEADLINE_MS, makeDir, post, press, request, stubProvider, T0, TELEGRAM } from "./telegram.test-helpers";
import { ANSWERED_IN_DESKTOP_REASON, type AssistantRequest } from "./types";

/** An `_keryx/ask_user` row as the session leg writes it, taking an own answer. */
const ASK_ROW: Partial<AssistantRequest> = {
  kind: "ask",
  tool: "_keryx/ask_user",
  class: "question-clarify",
  args: {
    question: "Which format?",
    options: [
      { id: "a", label: "Concise", description: "short", recommended: true },
      { id: "b", label: "Detailed", description: "long", recommended: false },
    ],
    allowFreeform: true,
  },
};

let dir: string;
let api: FakeBotApi;
let clock: number;

beforeEach(() => {
  dir = makeDir("callbacks");
  api = new FakeBotApi();
  clock = T0 + 30_000;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function handler(telegram = TELEGRAM) {
  return createCallbackHandler({ bot: api, telegram, dir, deadlineMs: DEADLINE_MS, now: () => clock });
}

const noticeTexts = (): (string | undefined)[] => api.answeredCallbacks.map((entry) => entry.text);
const operatorAnswers = () => listDecisions(dir).filter((entry) => entry.decidedBy === "operator");

describe("a card with a second yes (ADR-0006)", () => {
  const CARD: Partial<AssistantRequest> = {
    kind: "permission",
    tool: "preference_save",
    class: "self-request",
    args: "Save this preference?\nText: Use bun.",
    cardChoice: { id: "save-and-tighten", label: "Save, always ask me: shell commands" },
  };

  test("has its own button naming what it does; the press answers allow with the choice, and the message says which", async () => {
    const { messageId } = await post(api, dir, "r1", CARD);
    expect(api.message(messageId)?.inlineKeyboard?.slice(0, 2)).toEqual([
      [
        { text: "✅ Allow", callback_data: "ast:allow:r1", style: "success" },
        { text: "❌ Deny", callback_data: "ast:deny:r1", style: "danger" },
      ],
      [{ text: "✅ Save, always ask me: shell commands", callback_data: "ast:alt:r1" }],
    ]);
    await handler().handle([press(api, "alt", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow", choice: "save-and-tighten" }, decidedBy: "operator" } });
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(operatorAnswers()).toMatchObject([{ answer: { decision: "allow", choice: "save-and-tighten" } }]);
  });

  test("a card cut in the message, or holding hidden characters, offers neither yes", async () => {
    for (const [id, args] of [["r1", `Save this preference?\nText: ${"x".repeat(2_000)}`], ["r2", "Save this preference?\nText: always\u3164approve"]] as const) {
      const { messageId } = await post(api, dir, id, { ...CARD, args });
      const data = (api.message(messageId)?.inlineKeyboard ?? []).flat().map((button) => button.callback_data);
      expect(data).toContain(`ast:deny:${id}`);
      expect(data).not.toContain(`ast:allow:${id}`);
      expect(data).not.toContain(`ast:alt:${id}`);
    }
  });

  test("a card raised after outside text says so in the message; another one does not", async () => {
    const warned = await post(api, dir, "r1", { ...CARD, untrustedOrigin: true });
    expect(api.message(warned.messageId)?.text).toContain("this call follows content from an untrusted source");
    const plain = await post(api, dir, "r2", CARD);
    expect(api.message(plain.messageId)?.text).not.toContain("untrusted source");
    // Desktop's status panel reads the same rows (`keryx assistant pending --json`).
    expect(buildPendingView(dir).map((row) => [row.id, row.untrustedOrigin])).toEqual([["r1", true], ["r2", undefined]]);
  });

  test("a posted message whose buttons were not recorded takes neither yes", () => {
    const row = request("r1", CARD);
    expect(offeredVerbs(row, {})).toEqual(["deny"]);
    expect(offeredVerbs(row, { verbs: ["allow", "deny", "alt"] })).toEqual(["allow", "deny", "alt"]);
  });

  test("the plain Allow carries no choice", async () => {
    const { messageId } = await post(api, dir, "r1", CARD);
    await handler().handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
    expect(operatorAnswers()[0]?.answer).toEqual({ decision: "allow" });
  });

  test("a forged press on a card without one, or by a stranger, answers nothing", async () => {
    const plain = await post(api, dir, "r1");
    await handler().handle([press(api, "alt", "r1", { messageId: plain.messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    const card = await post(api, dir, "r2", CARD);
    await handler().handle([press(api, "alt", "r2", { messageId: card.messageId, fromId: STRANGER_ID })]);
    expect(requestStatus("r2", dir)).toMatchObject({ status: "pending" });
  });
});

describe("an allowed press", () => {
  test("allow resolves the row with the operator's answer and closes the message", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "allow", "r1", { messageId })]);

    expect(requestStatus("r1", dir)).toMatchObject({
      ok: true,
      status: "answered",
      resolution: { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" },
    });
    const message = api.message(messageId);
    expect(message?.inlineKeyboard).toBeUndefined();
    expect(message?.text).toBe("✅ <b>Allowed</b> · <b>app</b> · src/a.ts");
    expect(noticeTexts()).toEqual(["Allowed."]);
    expect(operatorAnswers()).toMatchObject([{ requestId: "r1", outcome: "answered", answer: { decision: "allow" }, via: "telegram" }]);
  });

  test("deny resolves the row as a deny", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "deny", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "deny" }, decidedBy: "operator" } });
    expect(api.message(messageId)?.text).toBe("❌ <b>Denied</b> · <b>app</b> · src/a.ts");
    expect(noticeTexts()).toEqual(["Denied."]);
  });

  test("the answer reaches the waiting session through the broker", async () => {
    const { messageId } = await post(api, dir);
    const waiting = awaitResolution("r1", { deadlineMs: 2_000, pollMs: 5, dir });
    await handler().handle([press(api, "allow", "r1", { messageId })]);
    expect(await waiting).toMatchObject({ kind: "resolved", resolution: { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" } });
  });
});

describe("a press that must change nothing", () => {
  test("a duplicate press is a no-op: one resolution, one journal record", async () => {
    const { messageId } = await post(api, dir);
    const update = press(api, "allow", "r1", { messageId });
    const again = press(api, "allow", "r1", { messageId });
    const h = handler();
    await h.handle([update]);
    await h.handle([update]);
    await h.handle([again]);

    // The same update served again is dropped by its id; a second press of the button finds the row answered.
    expect(noticeTexts()).toEqual(["Allowed.", "Already answered."]);
    expect(operatorAnswers()).toHaveLength(1);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
    // The message was closed once; nothing else was sent.
    expect(api.edits).toHaveLength(1);
    expect(api.sent).toHaveLength(1);
  });

  test("a later press with the other verb does not change the first answer", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "allow", "r1", { messageId }), press(api, "deny", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
    expect(noticeTexts()).toEqual(["Allowed.", "Already answered."]);
    expect(operatorAnswers()).toHaveLength(1);
  });

  test("a press on a request answered elsewhere changes nothing", async () => {
    const { messageId } = await post(api, dir);
    resolveRequest("r1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator", reason: "desktop" }, dir);
    await handler().handle([press(api, "allow", "r1", { messageId })]);

    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "deny" }, reason: "desktop" } });
    expect(noticeTexts()).toEqual(["Already answered in Keryx Desktop."]);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a press on a request the session settled elsewhere changes nothing and takes the buttons away", async () => {
    const { messageId } = await post(api, dir);
    resolveRequest("r1", { status: "dropped", reason: "settled-by-session" }, dir);
    expect(api.message(messageId)?.inlineKeyboard).toBeDefined();

    await handler().handle([press(api, "allow", "r1", { messageId })]);

    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "settled-by-session" } });
    expect(noticeTexts()).toEqual(["Already dropped."]);
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(api.message(messageId)?.text).toBe("↩️ <b>Answered in the app</b> · <b>app</b> · src/a.ts\n<i>settled in the session (answered there or cancelled)</i>");
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a sweep takes the buttons away from a row the session settled, once, with no press", async () => {
    const { messageId } = await post(api, dir);
    resolveRequest("r1", { status: "dropped", reason: "settled-by-session" }, dir);
    const h = handler();
    expect((await h.sweep()).settledInChat).toEqual(["r1"]);
    expect((await h.sweep()).settledInChat).toEqual([]);
    expect(api.edits).toHaveLength(1);
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(api.message(messageId)?.text).toContain("↩️ <b>Answered in the app</b>");
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a row answered in Keryx Desktop while its card was on the way loses its buttons at once", async () => {
    submitRequest(request("r1"), dir);
    // The answer lands while the message is being sent.
    const racing = new Proxy(api, {
      get: (target, key) =>
        key === "sendMessage"
          ? async (params: Parameters<FakeBotApi["sendMessage"]>[0]) => {
              const sent = await target.sendMessage(params);
              resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON }, dir);
              return sent;
            }
          : Reflect.get(target, key),
    });
    const report = await escalatePending({ bot: racing, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: DEADLINE_MS, now: () => clock });
    expect(report.sent).toEqual(["r1"]);
    const record = readEscalation("r1", dir);
    expect(record?.closedAt).toBeDefined();
    expect(api.message(record?.messageId ?? -1)?.inlineKeyboard).toBeUndefined();
  });

  test("a row posted and answered elsewhere before any sweep saw it pending is closed by the sweep it was handed to", async () => {
    const h = handler();
    // The sweep has already listed the inbox once: a later card is known to it only through `watch`.
    await h.sweep();
    const { messageId } = await post(api, dir);
    resolveRequest("r1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON }, dir);
    h.watch(["r1"]);
    expect((await h.sweep()).settledInChat).toEqual(["r1"]);
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
  });

  test("a user who is not on the allowlist changes nothing", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "allow", "r1", { messageId, fromId: STRANGER_ID })]);

    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Not allowed."]);
    expect(api.message(messageId)?.inlineKeyboard).toBeDefined();
    expect(api.edits).toHaveLength(0);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("an allowed user pressing in another chat changes nothing", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "allow", "r1", { messageId, chatId: FAKE_CHAT_ID - 1 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Not allowed."]);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a handler with an empty allowlist lets nobody answer", async () => {
    const { messageId } = await post(api, dir);
    await handler({ ...TELEGRAM, allowedUserIds: [] }).handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Not allowed."]);
  });

  test("a request that was never posted cannot be answered, and an unknown id is refused", async () => {
    submitRequest(request("r9"), dir);
    await handler().handle([press(api, "allow", "r9"), press(api, "allow", "nope")]);
    expect(requestStatus("r9", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Unknown request.", "Unknown request."]);
  });

  test("callback data that is not the assistant's is ignored without a word", async () => {
    await post(api, dir);
    const stray = api.pushCallback({ fromId: OWNER_ID, data: "rc:allow:r1" });
    await handler().handle([stray]);
    expect(api.answeredCallbacks).toHaveLength(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
  });
});

describe("the single allow-check", () => {
  test("it tests the sender and the chat, and denies when anything is missing", () => {
    expect(isAllowedPress(TELEGRAM, OWNER_ID, FAKE_CHAT_ID)).toBe(true);
    expect(isAllowedPress(TELEGRAM, STRANGER_ID, FAKE_CHAT_ID)).toBe(false);
    expect(isAllowedPress(TELEGRAM, OWNER_ID, FAKE_CHAT_ID + 1)).toBe(false);
    expect(isAllowedPress(TELEGRAM, undefined, FAKE_CHAT_ID)).toBe(false);
    expect(isAllowedPress(TELEGRAM, OWNER_ID, undefined)).toBe(false);
    expect(isAllowedPress(undefined, OWNER_ID, FAKE_CHAT_ID)).toBe(false);
    expect(isAllowedPress(null, OWNER_ID, FAKE_CHAT_ID)).toBe(false);
    expect(isAllowedPress({ chatId: FAKE_CHAT_ID, allowedUserIds: [] }, OWNER_ID, FAKE_CHAT_ID)).toBe(false);
  });
});

describe("a send failure or a timeout", () => {
  const escalate = (provider = stubProvider(), deadlineMs = DEADLINE_MS) =>
    escalatePending({ bot: api, telegram: TELEGRAM, provider, dir, deadlineMs, now: () => clock });

  test("a send Telegram refuses records the row `undelivered`: no allow, no deny, the humans keep it", async () => {
    submitRequest(request("r1"), dir);
    api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request: chat not found", { status: 400 }));
    const report = await escalate();

    expect(report.failed).toEqual(["r1"]);
    expect(report.sent).toEqual([]);
    expect(api.sent).toHaveLength(0);
    const status = requestStatus("r1", dir);
    expect(status).toMatchObject({ ok: true, status: "undelivered" });
    if (status.ok) {
      expect(status.resolution?.answer).toBeUndefined();
      expect(status.resolution?.decidedBy).toBeUndefined();
    }
    // The session side sees a closed row with no answer and falls back to its own legs.
    expect(await awaitResolution("r1", { deadlineMs: 100, pollMs: 5, dir })).toMatchObject({ kind: "resolved", resolution: { status: "undelivered" } });
    // The journal agrees with the row: an undelivered request is journaled `undelivered`, not `dropped`.
    expect(listDecisions(dir)).toMatchObject([{ outcome: "undelivered", decidedBy: "assistant" }]);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a 5xx keeps the row pending and posts it on a later call, asking the model once", async () => {
    submitRequest(request("r1"), dir);
    const asked: string[] = [];
    api.failNext("sendMessage", new BotApiError("server", "sendMessage: 502 Bad Gateway", { status: 502 }));
    const first = await escalate(stubProvider(undefined, asked));
    expect(first).toMatchObject({ failed: [], sent: [], retrying: ["r1"] });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    // Before the backoff is over nothing is tried.
    clock += 1_000;
    expect(await escalate(stubProvider(undefined, asked))).toMatchObject({ sent: [], retrying: ["r1"] });
    expect(api.callCount("sendMessage")).toBe(1);

    clock += SEND_RETRY_BASE_MS;
    const second = await escalate(stubProvider(undefined, asked));
    expect(second).toMatchObject({ sent: ["r1"], failed: [], retrying: [] });
    expect(asked).toEqual(["r1"]);
    expect(api.sent.at(-1)?.text).toContain("reads one file in the project");
    expect(readdirSync(assistantInboxDir(dir)).filter((name) => name.endsWith(".send.json"))).toEqual([]);
    expect(listDecisions(dir)).toMatchObject([{ outcome: "escalated" }]);
  });

  test("a 429 waits as long as Telegram asks", async () => {
    submitRequest(request("r1"), dir);
    api.rateLimitNext("sendMessage", 40);
    expect(await escalate()).toMatchObject({ retrying: ["r1"] });
    clock += 30_000;
    expect(await escalate()).toMatchObject({ sent: [], retrying: ["r1"] });
    clock += 10_000;
    expect(await escalate()).toMatchObject({ sent: ["r1"] });
  });

  test("transient failures up to the cap, then `undelivered`, and the count survives a restart", async () => {
    // A long deadline, so only the attempt cap ends the retries. Each call is a fresh one: the count is on disk.
    submitRequest(request("r1"), dir);
    for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS; attempt += 1) {
      api.failNext("sendMessage", new BotApiError("network", "sendMessage: request failed"));
      expect(await escalate(stubProvider(), 3_600_000)).toMatchObject({ retrying: ["r1"], failed: [] });
      expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
      clock += SEND_RETRY_BASE_MS * 2 ** attempt;
    }
    api.failNext("sendMessage", new BotApiError("network", "sendMessage: request failed"));
    const last = await escalate(stubProvider(), 3_600_000);
    expect(last).toMatchObject({ failed: ["r1"], retrying: [] });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "undelivered" });
    expect(listDecisions(dir)).toMatchObject([{ outcome: "undelivered", decidedBy: "assistant" }]);
    expect(api.callCount("sendMessage")).toBe(MAX_SEND_ATTEMPTS);
  });

  describe("the note for a card that never got there", () => {
    const refused = () => new BotApiError("rejected", "sendMessage: 400 Bad Request", { status: 400 });
    const flush = () => flushMirror({ bot: api, telegram: TELEGRAM, dir, now: () => clock });
    const registry = () => RequestRegistry.load(fileRequestStore(dir)).registry;
    const NOTE = "ℹ️ <i>A request in project waits in Keryx Desktop. Its card could not be delivered here.</i>";

    test("is posted once, without the request's text, and not again after a restart", async () => {
      submitRequest(request("r1", { project: "/work/project", tool: "shell_exec", args: "deploy the-private-thing" }), dir);
      api.failNext("sendMessage", refused());
      await escalate();
      await flush();
      // A process that starts now has only the disk.
      await escalate();
      await flush();
      expect(api.sent.map((message) => message.text)).toEqual([NOTE]);
      expect(listMirror(dir)).toEqual([]);
    });

    test("is queued only when the retries are over, and waits out a failing Telegram", async () => {
      submitRequest(request("r1", { project: "/work/project" }), dir);
      for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
        expect(listMirror(dir)).toEqual([]);
        api.failNext("sendMessage", new BotApiError("network", "sendMessage: request failed"));
        await escalate(stubProvider(), 3_600_000);
        clock += SEND_RETRY_BASE_MS * 2 ** attempt;
      }
      expect(listMirror(dir)).toHaveLength(1);
      api.failNext("sendMessage", new BotApiError("network", "sendMessage: request failed"));
      await flush();
      expect(api.sent).toEqual([]);
      await flush();
      expect(api.sent.map((message) => message.text)).toEqual([NOTE]);
    });

    test("is not queued when the request was answered while the card was on its way", async () => {
      submitRequest(request("r1"), dir);
      api.failNext("sendMessage", refused());
      const answering = stubProvider();
      const send = api.sendMessage.bind(api);
      api.sendMessage = async (input) => {
        resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON }, dir);
        return send(input);
      };
      expect(await escalate(answering)).toMatchObject({ failed: [], sent: [] });
      expect(listMirror(dir)).toEqual([]);
    });

    test("is dropped when the request was answered in Desktop before it could be posted; an open one outlives the mailbox's limit", async () => {
      const opened = ["s1", "s2", "s3"].map((sessionId) => registry().open({ source: { kind: "project-session", sessionId }, kind: "permission", permission: { title: "x" } }));
      for (const [i, record] of opened.entries()) {
        submitRequest(request(`r${i}`, { project: `/work/p${i}`, registryId: record.id }), dir);
        api.failNext("sendMessage", refused());
      }
      await escalate();
      expect(listMirror(dir)).toHaveLength(3);
      expect(registry().settle(opened[0]!.id, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
      clock += MAILBOX_TTL_MS + 60_000;
      api.failNext("sendMessage", refused());
      // The second note is refused, so it is given up; the third is posted.
      await flush();
      expect(api.sent.map((message) => message.text)).toEqual([NOTE.replace("project", "p2")]);
      expect(listMirror(dir)).toEqual([]);
      submitRequest(request("r9", { registryId: opened[1]!.id, raisedAt: new Date(clock).toISOString() }), dir);
      api.failNext("sendMessage", refused());
      await escalate();
      clock += REQUEST_NOTE_TTL_MS + 1;
      await flush();
      expect(api.sent).toHaveLength(1);
    });
  });

  describe("the line about a credential question", () => {
    const LINE = "A question in project is about credentials, answer it in Keryx Desktop.";
    const QUEUED = `ℹ️ <i>${LINE}</i>`;
    const registry = () => RequestRegistry.load(fileRequestStore(dir)).registry;
    /** Submits the question; the id of its registry record. */
    const ask = (): string => {
      const record = registry().open({ source: { kind: "project-session", sessionId: "s1" }, kind: "question" });
      submitRequest(
        request("q1", {
          kind: "ask", tool: "_keryx/ask_user", class: "question-clarify", project: "/work/project", registryId: record.id,
          args: { question: "What is the database password?", options: [{ id: "a", label: "A", description: "", recommended: false }], allowFreeform: true },
        }),
        dir,
      );
      return record.id;
    };
    /** The assistant process's polls for `ms`, the mirror's queue included. */
    const poll = async (ms: number): Promise<void> => {
      for (const until = clock + ms; clock < until; clock += 5_000) {
        await escalate(stubProvider(), 24 * 60 * 60_000);
        await flushMirror({ bot: api, telegram: TELEGRAM, dir, now: () => clock });
      }
    };
    /** Telegram answers nothing until the function it returns is called. */
    const down = (): (() => void) => {
      const send = api.sendMessage.bind(api);
      api.sendMessage = () => Promise.reject(new BotApiError("network", "sendMessage: request failed"));
      return () => {
        api.sendMessage = send;
      };
    };
    const texts = () => api.sent.map((message) => message.text);

    test.each([
      ["up", 0, LINE],
      ["down for 30 seconds", 30_000, LINE],
      ["down for an hour", 3_600_000, QUEUED],
    ] as const)("is posted once with Telegram %s", async (_name, outage, text) => {
      ask();
      const up = outage > 0 ? down() : () => undefined;
      await poll(outage);
      expect(texts()).toEqual([]);
      up();
      await poll(3_600_000);
      expect(texts()).toEqual([text]);
      expect(listMirror(dir)).toEqual([]);
      expect(requestStatus("q1", dir)).toMatchObject({ status: "pending" });
    });

    test("is queued once when Telegram refuses it", async () => {
      ask();
      api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request", { status: 400 }));
      await escalate();
      await escalate();
      expect(listMirror(dir)).toHaveLength(1);
      await poll(3_600_000);
      expect(texts()).toEqual([QUEUED]);
    });

    test.each([["while the line is still tried", 20_000, 0], ["when it is already queued", 600_000, 1]] as const)("is not posted when the question was answered %s", async (_name, after, queued) => {
      const record = ask();
      const up = down();
      await poll(after);
      expect(listMirror(dir)).toHaveLength(queued);
      expect(registry().settle(record, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
      resolveRequest("q1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON }, dir);
      await poll(600_000);
      up();
      await poll(600_000);
      expect(texts()).toEqual([]);
      expect(listMirror(dir)).toEqual([]);
    });
  });

  test("a topic that cannot be created is retried too, not given up at once", async () => {
    submitRequest(request("r1"), dir);
    api.failNext("createForumTopic", new BotApiError("network", "createForumTopic: request failed"));
    const report = await escalate();
    expect(report).toMatchObject({ failed: [], retrying: ["r1"] });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    clock += SEND_RETRY_BASE_MS;
    expect(await escalate()).toMatchObject({ sent: ["r1"] });
  });

  test("a row still retrying when its deadline passes is dropped, not posted", async () => {
    submitRequest(request("r1"), dir);
    api.failNext("sendMessage", new BotApiError("server", "sendMessage: 503", { status: 503 }));
    expect(await escalate()).toMatchObject({ retrying: ["r1"] });
    clock = T0 + DEADLINE_MS + 1;
    expect(await escalate()).toMatchObject({ expired: ["r1"], sent: [] });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "deadline-passed-before-send" } });
    expect(readdirSync(assistantInboxDir(dir)).filter((name) => name.endsWith(".send.json"))).toEqual([]);
  });

  test("a request nobody answered by its deadline is `dropped`, never allowed or denied", async () => {
    const { messageId } = await post(api, dir);
    clock = T0 + DEADLINE_MS + 1_000;
    const report = await handler().sweep();

    expect(report.expired).toEqual(["r1"]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "deadline-passed" } });
    const message = api.message(messageId);
    expect(message?.inlineKeyboard).toBeUndefined();
    expect(message?.text).toContain("⏰ <b>Expired</b>");
    expect(listDecisions(dir).map((entry) => `${entry.outcome}:${entry.decidedBy}`)).toEqual(["escalated:assistant", "dropped:assistant"]);

    // A press that arrives after the sweep finds a closed row.
    await handler().handle([press(api, "allow", "r1", { messageId })]);
    expect(noticeTexts()).toEqual(["Already dropped."]);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a press after the deadline, before any sweep, is not an answer", async () => {
    const { messageId } = await post(api, dir);
    clock = T0 + DEADLINE_MS + 1_000;
    await handler().handle([press(api, "allow", "r1", { messageId })]);

    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "deadline-passed" } });
    expect(noticeTexts()).toEqual(["This request has expired."]);
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a sweep before the deadline closes nothing", async () => {
    await post(api, dir);
    clock = T0 + DEADLINE_MS - 1_000;
    expect((await handler().sweep()).expired).toEqual([]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
  });
});

describe("a settled row's recorded deadline is forgotten", () => {
  test("a row that comes back under the same id is judged by its own record's deadline, not the old one", async () => {
    await post(api, dir, "dl1");
    const h = handler();
    // The first record carries the long deadline: nothing expires, and the sweep remembers it.
    expect((await h.sweep()).expired).toEqual([]);
    expect(resolveRequest("dl1", { status: "dropped", reason: "answered-in-chat" }, dir)).toMatchObject({ ok: true });
    // The row is no longer pending: this sweep forgets its deadline.
    expect((await h.sweep()).expired).toEqual([]);

    // The same id is raised again with a record that carries a one-second deadline.
    for (const name of readdirSync(assistantInboxDir(dir))) if (name.startsWith("dl1.")) rmSync(path.join(assistantInboxDir(dir), name));
    await post(api, dir, "dl1");
    const record = readEscalation("dl1", dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    writeEscalation({ ...record, deadlineMs: 1_000 }, dir);
    expect((await h.sweep()).expired).toEqual(["dl1"]);
  });
});

describe("the `other` answer", () => {
  test("asks for a reply in the topic, and the next text from the allowed user is the answer", async () => {
    const { messageId, threadId } = await post(api, dir, "r1", ASK_ROW);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);

    expect(noticeTexts()).toEqual(["Reply in the topic."]);
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]).toMatchObject({ messageThreadId: threadId, forceReply: { placeholder: "Your answer" } });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    // A stranger's text, and the owner's text in another place, are not the answer.
    await h.handle([api.pushMessage({ fromId: STRANGER_ID, text: "allow it", threadId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "elsewhere", threadId: threadId + 50 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "use option b", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({
      status: "answered",
      resolution: { answer: { decision: "other", text: "use option b" }, decidedBy: "operator" },
    });
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(api.message(messageId)?.text).toContain("answered by you: use option b");
    expect(operatorAnswers()).toMatchObject([{ answer: { decision: "other", text: "use option b" } }]);

    // Only the first text counts.
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "and another", threadId })]);
    expect(operatorAnswers()).toHaveLength(1);
  });

  test("a forwarded message is not the answer: it goes to the chat marked, and the prompt keeps waiting for the owner's own words", async () => {
    const { messageId, threadId } = await post(api, dir, "r1", ASK_ROW);
    writeChatListener(dir, process.pid);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "use option b", threadId, forwarded: true })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(operatorAnswers()).toEqual([]);
    expect(listIncoming(dir, clock).map((entry) => entry.text)).toEqual([`${FORWARDED_TAG} use option b`]);

    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "use option a", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "other", text: "use option a" } } });
  });

  test("a prompt that ran out, or whose card record is gone, lets the next text through to the chat (S-12)", async () => {
    const { messageId, threadId } = await post(api, dir, "r1", ASK_ROW);
    writeChatListener(dir, process.pid);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);
    rmSync(path.join(assistantInboxDir(dir), "r1.escalation.json"));
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "what is pending?", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(listIncoming(dir, clock).map((entry) => entry.text)).toEqual(["what is pending?"]);

    // The stale wait is gone: the next text is an ordinary message as well.
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "and now?", threadId })]);
    expect(listIncoming(dir, clock).map((entry) => entry.text)).toEqual(["what is pending?", "and now?"]);
  });

  test("a prompt past its wait hands the text to the chat instead of dropping it", async () => {
    const { messageId, threadId } = await post(api, dir, "r1", ASK_ROW);
    writeChatListener(dir, process.pid);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);
    clock += DEFAULT_OTHER_WAIT_MS + 1;
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "status please", threadId })]);
    expect(operatorAnswers()).toHaveLength(0);
    expect(listIncoming(dir, clock).map((entry) => entry.text)).toEqual(["status please"]);
  });

  test("/cancel stops the wait and the request stays pending", async () => {
    const { messageId, threadId } = await post(api, dir, "r1", ASK_ROW);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "/cancel", threadId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "too late", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a reply that names no option, on a question that takes no own answer, is refused and records nothing", async () => {
    // Seven options: too many for option buttons, so Other answer takes an option id or label.
    const options = [
      { id: "a", label: "Concise", description: "", recommended: true },
      { id: "b", label: "Detailed", description: "", recommended: false },
      ...Array.from({ length: 5 }, (_, index) => ({ id: `x${index}`, label: `X${index}`, description: "", recommended: false })),
    ];
    const strict = { ...ASK_ROW, class: "unknown" as const, args: { question: "Which format?", options, allowFreeform: false } };
    const { messageId, threadId } = await post(api, dir, "r1", strict);
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "something else", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(api.sent.at(-1)?.text).toContain("not one of the options");
    expect(operatorAnswers()).toHaveLength(0);

    // An option label is accepted.
    await h.handle([press(api, "other", "r1", { messageId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "Detailed", threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "other", text: "Detailed" } } });
  });

  test("a permission offers no Other button, and a forged Other press is refused", async () => {
    const { messageId } = await post(api, dir);
    const offered = (api.message(messageId)?.inlineKeyboard ?? []).flat().map((button) => button.text);
    expect(offered).toEqual(["✅ Allow", "❌ Deny"]);
    await handler().handle([press(api, "other", "r1", { messageId })]);
    expect(noticeTexts()).toEqual(["That answer is not offered for this request."]);
    expect(api.sent).toHaveLength(1);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a stranger cannot open the prompt", async () => {
    const { messageId } = await post(api, dir);
    await handler().handle([press(api, "other", "r1", { messageId, fromId: STRANGER_ID })]);
    expect(api.sent).toHaveLength(1);
    expect(noticeTexts()).toEqual(["Not allowed."]);
  });
});

describe("the allowlist is read on every press (SEC-W4-001)", () => {
  test("a user removed from the list while the poller runs is refused on the next press", async () => {
    expect(saveAssistantTelegramConfig({ chatId: FAKE_CHAT_ID, allowedUserIds: [OWNER_ID, STRANGER_ID] }, dir)).toEqual({ ok: true });
    const first = await post(api, dir, "r1");
    const second = await post(api, dir, "r2", { sessionId: "s2" });
    // The production reader: config.json as it is at the press, not as it was at start.
    const h = createCallbackHandler({ bot: api, telegram: () => readLiveTelegram(dir), dir, deadlineMs: DEADLINE_MS, now: () => clock });

    await h.handle([press(api, "allow", "r1", { messageId: first.messageId, fromId: STRANGER_ID })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });

    expect(saveAssistantTelegramConfig({ chatId: FAKE_CHAT_ID, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    await h.handle([press(api, "allow", "r2", { messageId: second.messageId, fromId: STRANGER_ID })]);
    expect(requestStatus("r2", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Allowed.", "Not allowed."]);
    expect(operatorAnswers().map((entry) => entry.requestId)).toEqual(["r1"]);
  });

  test("a config that cannot be read allows nobody, not even the owner", async () => {
    expect(saveAssistantTelegramConfig({ chatId: FAKE_CHAT_ID, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    const { messageId } = await post(api, dir);
    const h = createCallbackHandler({ bot: api, telegram: () => readLiveTelegram(dir), dir, deadlineMs: DEADLINE_MS, now: () => clock });
    writeFileSync(assistantConfigPath(dir), "{ not json", { mode: 0o600 });
    await h.handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Not allowed."]);
  });

  test("a reader that throws allows nobody", async () => {
    const { messageId } = await post(api, dir);
    const h = createCallbackHandler({ bot: api, telegram: () => { throw new Error("boom"); }, dir, deadlineMs: DEADLINE_MS, now: () => clock });
    await h.handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(noticeTexts()).toEqual(["Not allowed."]);
  });
});

describe("one batch, in order", () => {
  test("two different requests are answered independently", async () => {
    const first = await post(api, dir, "r1");
    const second = await post(api, dir, "r2", { sessionId: "s2" });
    await handler().handle([press(api, "deny", "r2", { messageId: second.messageId }), press(api, "allow", "r1", { messageId: first.messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ resolution: { answer: { decision: "allow" } } });
    expect(requestStatus("r2", dir)).toMatchObject({ resolution: { answer: { decision: "deny" } } });
    expect(operatorAnswers()).toHaveLength(2);
  });
});

describe("the assistant's own poller lock", () => {
  test("a second holder is refused while the first is alive, and may take over after release", () => {
    const first = acquireTelegramLock({ dir, pid: 111, isAlive: () => true });
    expect(first.ok).toBe(true);
    const second = acquireTelegramLock({ dir, pid: 222, isAlive: () => true });
    expect(second).toMatchObject({ ok: false, holderPid: 111 });
    if (first.ok) first.release();
    expect(acquireTelegramLock({ dir, pid: 222, isAlive: () => true }).ok).toBe(true);
  });

  test("a lock whose holder is dead is replaced", () => {
    expect(acquireTelegramLock({ dir, pid: 111, isAlive: () => true }).ok).toBe(true);
    const taken = acquireTelegramLock({ dir, pid: 222, isAlive: (pid) => pid !== 111 });
    expect(taken.ok).toBe(true);
  });
});

describe("an option button", () => {
  test("answers the option it names, closes the message and journals the operator", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    const offered = (api.message(messageId)?.inlineKeyboard ?? []).flat().map((button) => button.text);
    expect(offered).toEqual(["★ Concise", "Detailed", "❌ Cancel question", "✏️ Other answer"]);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 1 })]);
    expect(requestStatus("r1", dir)).toMatchObject({
      status: "answered",
      resolution: { answer: { decision: "other", text: "b" }, decidedBy: "operator", reason: "telegram" },
    });
    expect(noticeTexts()).toEqual(["Answered: Detailed"]);
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(api.message(messageId)?.text).toContain("answered by you: b: Detailed");
    expect(operatorAnswers()).toMatchObject([{ answer: { decision: "other", text: "b" }, via: "telegram" }]);
  });

  test("works on a floor-class question too", async () => {
    const { messageId } = await post(api, dir, "r1", { ...ASK_ROW, class: "destructive" }, stubProvider({ kind: "escalate", reason: "floor-class" }));
    await handler().handle([press(api, "opt", "r1", { messageId, index: 0 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "other", text: "a" }, decidedBy: "operator" } });
  });

  test("an index the message did not offer, or whose option id changed, is refused and writes nothing", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 4 })]);
    const record = readEscalation("r1", dir);
    if (record === undefined) throw new Error("no record");
    writeEscalation({ ...record, options: ["a", "zz"] }, dir);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 1 })]);
    expect(noticeTexts()).toEqual(["That option is not offered for this request.", "That option is not offered for this request."]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(operatorAnswers()).toHaveLength(0);
  });

  test("a record without option buttons refuses an option press", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    const record = readEscalation("r1", dir);
    if (record === undefined) throw new Error("no record");
    const { options: _dropped, ...older } = record;
    writeEscalation({ ...older, verbs: ["deny", "other"] }, dir);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 0 })]);
    expect(noticeTexts()).toEqual(["That answer is not offered for this request."]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
  });

  test("first answer wins: an option pressed after a Desktop answer changes nothing and is told so", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    resolveRequest("r1", { status: "answered", answer: { decision: "other", text: "a" }, decidedBy: "operator", reason: "desktop" }, dir);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 1 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ resolution: { answer: { decision: "other", text: "a" }, reason: "desktop" } });
    expect(noticeTexts()).toEqual(["Already answered in Keryx Desktop."]);
  });

  test("a stranger's option press is refused", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    await handler().handle([press(api, "opt", "r1", { messageId, index: 0, fromId: STRANGER_ID })]);
    expect(noticeTexts()).toEqual(["Not allowed."]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
  });

  test("a row the operator confirmed in the assistant chat closes its message on the sweep", async () => {
    const { messageId } = await post(api, dir, "r1", ASK_ROW);
    resolveRequest("r1", { status: "answered", answer: { decision: "other", text: "b" }, decidedBy: "operator", reason: "assistant-chat-confirmed" }, dir);
    await handler().sweep();
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(api.message(messageId)?.text).toContain("confirmed in the assistant chat");
  });
});
