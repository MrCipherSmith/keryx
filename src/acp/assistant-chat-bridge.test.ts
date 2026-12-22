// The chat bridge's hand-off of Telegram messages to the app (`listen`), bounded in time (A-F03): one hand-off the app
// does not answer never stalls the messages behind it, the message it held stays in the inbox for a later try, and a
// late "accepted" from the app takes it out instead of handing it over twice.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listIncoming, queueIncoming } from "../assistant/chat-mailbox";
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
