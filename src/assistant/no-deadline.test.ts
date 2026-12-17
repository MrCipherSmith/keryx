// No deadline (the default): a relayed request stays answerable until it is answered or its session settles it, and
// a row whose session process is gone is closed instead of staying pending forever.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { FakeBotApi } from "../remote/fake-bot-api";
import { askViaAssistant } from "./answer-provider";
import { listPending, requestStatus, resolveRequest, submitRequest } from "./broker";
import { createCallbackHandler } from "./callbacks";
import { currentDeadlineMs } from "./config";
import { setAssistantConfigValue } from "./config-write";
import { escalatePending, readEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { makeDir, post, press, request, stubProvider, T0, TELEGRAM } from "./telegram.test-helpers";

const NONE = Number.POSITIVE_INFINITY;
const DAYS_LATER = T0 + 3 * 24 * 3_600_000;
/** Whether the asking process still runs; a test turns it false once the row is posted. */
let sessionAlive = true;
const alive = (): boolean => sessionAlive;

let dir: string;
let api: FakeBotApi;
beforeEach(() => {
  dir = makeDir("no-deadline");
  api = new FakeBotApi();
  sessionAlive = true;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const handler = () => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: NONE, isAlive: alive, now: () => DAYS_LATER });
const escalate = () =>
  escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: NONE, isAlive: alive, now: () => DAYS_LATER, rightsVersion: () => null });

describe("no deadline", () => {
  test("is the default, and a finite value can still be set and taken back", () => {
    expect(currentDeadlineMs(dir)).toBe(NONE);
    expect(setAssistantConfigValue("deadlineSeconds", "90", dir)).toMatchObject({ ok: true });
    expect(currentDeadlineMs(dir)).toBe(90_000);
    expect(setAssistantConfigValue("deadlineSeconds", "0", dir)).toMatchObject({ ok: true });
    expect(currentDeadlineMs(dir)).toBe(NONE);
  });

  test("an old row is posted with its suggestion, survives the sweep and takes a press days later", async () => {
    submitRequest(request("r1", { askerPid: process.pid }), dir);
    expect((await escalate()).sent).toEqual(["r1"]);
    expect(readEscalation("r1", dir)).toMatchObject({ reason: "suggest-only" });
    expect(readEscalation("r1", dir)?.deadlineMs).toBeUndefined();
    expect((await handler().sweep()).expired).toEqual([]);
    await handler().handle([press(api, "allow", "r1", { messageId: readEscalation("r1", dir)?.messageId ?? 0 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
  });

  test("the session keeps waiting until it is answered, and stamps its pid but no deadline", async () => {
    const waiting = askViaAssistant(request("r1"), { optedIn: true, dir, pollMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(listPending(dir)[0]?.askerPid).toBe(process.pid);
    expect(listPending(dir)[0]?.deadlineMs).toBeUndefined();
    resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    expect(await waiting).toMatchObject({ kind: "answered", answer: { decision: "allow" } });
  });
});

describe("a row whose session process is gone", () => {
  test("the sweep closes a posted one and takes the buttons away", async () => {
    const { messageId } = await post(api, dir, "r1", { askerPid: process.pid });
    sessionAlive = false;
    expect((await handler().sweep()).expired).toEqual(["r1"]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "session-gone" } });
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
    expect(listDecisions(dir).map((entry) => entry.outcome)).toContain("dropped");
  });

  test("a press on it records no answer", async () => {
    const { messageId } = await post(api, dir, "r1", { askerPid: process.pid });
    sessionAlive = false;
    await handler().handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "session-gone" } });
    expect(api.answeredCallbacks.map((entry) => entry.text)).toEqual(["The session that asked is gone."]);
  });

  test("an unposted one is closed and never posted", async () => {
    submitRequest(request("r1", { askerPid: process.pid }), dir);
    sessionAlive = false;
    const report = await escalate();
    expect(report).toMatchObject({ sent: [], expired: ["r1"] });
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped" });
  });
});
