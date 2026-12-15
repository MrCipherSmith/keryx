// AC15: a live run against a fake Telegram Bot API posts one escalation, handles a duplicate press,
// and returns the operator's answer to the session, through the broker resolution consumed exactly as
// the ACP session leg (src/acp/assistant-leg.ts) consumes it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { createAssistantSeam } from "../acp/assistant-leg";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID, until } from "../remote/remote.test-helpers";
import { listPending, requestStatus, submitRequest } from "./broker";
import { callbackData } from "./escalation";
import { listDecisions } from "./journal";
import { assistantLockPath, assistantPidPath, assistantTelegramLockPath } from "./paths";
import { assistantStatus, runAssistant, type AssistantTick } from "./process";
import { acquireTelegramLock } from "./telegram-lock";
import { saveAssistantTelegramConfig } from "./telegram-config";
import { makeDir, request, stubProvider } from "./telegram.test-helpers";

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

    // One escalation, in the machine's topic, and nothing answered yet.
    await until(() => api.sent.length === 1, "the escalation message");
    const message = api.sent[0];
    const topic = api.topics()[0];
    expect(topic?.name).toBe("live assistant");
    expect(message?.messageThreadId).toBe(topic?.messageThreadId);
    // A permission offers Allow and Deny only: an own text means nothing to a permission.
    expect((message?.inlineKeyboard ?? []).flat().map((button) => button.text)).toEqual(["Allow", "Deny"]);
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
    expect(api.answeredCallbacks.map((entry) => entry.text)).toEqual(["Allowed.", "Already answered."]);
    expect(api.sent).toHaveLength(1);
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

  test("a press from a stranger during a live run changes nothing", async () => {
    saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir);
    const ticks: AssistantTick[] = [];
    const running = start(ticks);
    submitRequest(request("r1", { raisedAt: new Date().toISOString() }), dir);
    await until(() => api.sent.length === 1, "the escalation message");

    api.pushCallback({ fromId: 999_001, data: callbackData("allow", "r1"), messageId: api.sent[0]?.messageId ?? 0 });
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
    await until(() => api.sent.length === 1, "the escalation message");

    // `keryx assistant telegram set-chat` while the assistant runs: the next press reads the new list.
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    api.pushCallback({ fromId: removed, data: callbackData("allow", "r1"), messageId: api.sent[0]?.messageId ?? 0 });
    await until(() => api.answeredCallbacks.length === 1, "the press handled");
    expect(api.answeredCallbacks[0]?.text).toBe("Not allowed.");
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);

    controller.abort();
    await running;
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
    expect(api.sent).toHaveLength(0);
    expect(api.callCount("getUpdates")).toBe(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });

    controller.abort();
    await running;
    // The holder's lock is not ours to remove.
    expect(existsSync(assistantTelegramLockPath(dir))).toBe(true);
  });
});
