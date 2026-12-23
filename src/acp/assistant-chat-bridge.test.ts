// The chat bridge's hand-off of Telegram messages to the app (`listen`), bounded in time (A-F03): one hand-off the app
// does not answer never stalls the messages behind it, the message it held stays in the inbox for a later try, and a
// late "accepted" from the app takes it out instead of handing it over twice.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listIncoming, queueIncoming, removeIncoming } from "../assistant/chat-mailbox";
import { createChatBridge, type ChatBridge, type DeliveryAttempt } from "./assistant-chat-bridge";
import type { AcpClientRequestOutcome } from "./client-requests";

let dir: string;
let bridge: ChatBridge | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-chat-bridge-"));
});
afterEach(() => {
  bridge?.close();
  bridge = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function until(check: () => boolean, what: string, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

const texts = (): string[] => listIncoming(dir, Date.now()).map((entry) => entry.text);
const ACCEPTED: AcpClientRequestOutcome = { kind: "result", result: { accepted: true } };

describe("the hand-off of a topic message is bounded", () => {
  test("a hand-off the app never answers is withdrawn; the next message goes through; the held one stays for a later try", async () => {
    queueIncoming(dir, "first", Date.now());
    queueIncoming(dir, "second", Date.now() + 1);
    const handed: string[] = [];
    const attempts: DeliveryAttempt[] = [];
    bridge = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5, incomingDeliverTimeoutMs: 60 });
    bridge.listen((message, attempt) => {
      handed.push(message.text);
      attempts.push(attempt);
      // The app hangs on the first message; it takes the second.
      return message.text === "first" ? new Promise<AcpClientRequestOutcome>(() => undefined) : Promise.resolve(ACCEPTED);
    });
    await until(() => handed.includes("second"), "the second message");
    expect(attempts[0]?.signal.aborted).toBe(true);
    await until(() => !texts().includes("second"), "the second message taken out of the inbox");
    // The first is not lost: it waits in the inbox and is handed over again after its back-off.
    expect(texts()).toEqual(["first"]);
    await until(() => handed.filter((text) => text === "first").length >= 2, "the first message tried again", 3_000);
  });

  test("the app's late acceptance takes the message out of the inbox, so it is not handed over twice", async () => {
    queueIncoming(dir, "only", Date.now());
    const handed: string[] = [];
    let late: DeliveryAttempt["late"] | undefined;
    bridge = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5, incomingDeliverTimeoutMs: 40 });
    bridge.listen((message, attempt) => {
      handed.push(message.text);
      late = attempt.late;
      // The withdrawal settles the request locally as closed, as `AcpClientRequests.withdraw` does.
      return new Promise<AcpClientRequestOutcome>((resolve) => attempt.signal.addEventListener("abort", () => resolve({ kind: "closed", reason: "withdrawn" }), { once: true }));
    });
    await until(() => late !== undefined, "the hand-off");
    await Bun.sleep(60);
    late?.(ACCEPTED);
    expect(texts()).toEqual([]);
    await Bun.sleep(100);
    expect(handed).toEqual(["only"]);
  });

  test("an answer in time is unchanged: accepted is taken out of the inbox at once", async () => {
    queueIncoming(dir, "quick", Date.now());
    bridge = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5, incomingDeliverTimeoutMs: 5_000 });
    let signal: AbortSignal | undefined;
    bridge.listen(async (_message, attempt) => {
      signal = attempt.signal;
      return ACCEPTED;
    });
    await until(() => texts().length === 0, "the message taken");
    expect(signal?.aborted).toBe(false);
  });
});

describe("which turn a message of the topic started", () => {
  async function handOver(text: string, answer: () => Promise<AcpClientRequestOutcome>, timeoutMs = 5_000): Promise<string> {
    queueIncoming(dir, text, Date.now());
    let id: string | undefined;
    bridge = createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5, incomingDeliverTimeoutMs: timeoutMs });
    bridge.listen((message) => {
      id ??= message.id;
      return answer();
    });
    await until(() => id !== undefined, "the hand-off");
    return id!;
  }

  test("by its id or its text, once; the same text typed later is typed", async () => {
    await handOver("run the tests", async () => ACCEPTED);
    expect(bridge!.startedByTopic("something else")).toBe(false);
    expect(bridge!.startedByTopic(" run the tests ")).toBe(true);
    expect(bridge!.startedByTopic("run the tests")).toBe(false);
  });

  test("an id keryx does not know, after a restart, is still a message of the topic, and it uses up the text", async () => {
    const id = await handOver("run the tests", async () => ACCEPTED);
    expect(bridge!.startedByTopic("run the tests", "from-before")).toBe(true);
    expect(bridge!.startedByTopic("run the tests")).toBe(false);
    expect(bridge!.startedByTopic("run the tests", id)).toBe(true);
  });

  test("a message whose hand-off timed out is the topic's all the same; one the app did not take is nobody's", async () => {
    await handOver("slow", () => new Promise(() => undefined), 20);
    await Bun.sleep(60);
    expect(bridge!.startedByTopic("slow")).toBe(true);
    bridge!.close();
    for (const waiting of listIncoming(dir, Date.now())) removeIncoming(dir, waiting.id);

    await handOver("refused", async () => ({ kind: "error", error: { code: -1, message: "no" } }) as AcpClientRequestOutcome);
    await until(() => texts().length === 0, "the refusal");
    expect(bridge!.startedByTopic("refused")).toBe(false);
  });

  test("a message the app gave back is not waited for", async () => {
    const id = await handOver("later", async () => ACCEPTED);
    await until(() => texts().length === 0, "the message taken");
    bridge!.undelivered(id);
    expect(bridge!.startedByTopic("later")).toBe(false);
  });
});
