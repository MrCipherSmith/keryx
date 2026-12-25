// A connection to Telegram that goes silent: no answer, no error, nothing until our own ceiling ends the call.
// How long that ceiling is decides how late a message comes, so the ceilings are pinned here.

import { afterEach, describe, expect, test } from "bun:test";
import { createHttpBotApi, LONG_POLL_GRACE_MS } from "./bot-api-http";
import { DEFAULT_LONG_POLL_SEC, UpdatePoller } from "./poller";
import type { BotUpdate } from "./types";

const originalTimeout = AbortSignal.timeout;
afterEach(() => {
  AbortSignal.timeout = originalTimeout;
});

/** Records the ceiling each call asks for, and runs it `factor` times faster. */
function recordCeilings(factor = 1): number[] {
  const seen: number[] = [];
  AbortSignal.timeout = (ms: number) => {
    seen.push(ms);
    return originalTimeout.call(AbortSignal, Math.max(1, Math.round(ms / factor)));
  };
  return seen;
}

const answering = (async () => Response.json({ ok: true, result: {} })) as unknown as typeof fetch;

describe("a connection that goes silent", () => {
  test("a repeatable call gives up early; a call that posts something keeps the full ceiling", async () => {
    const seen = recordCeilings();
    const api = createHttpBotApi({ token: "1:not-a-real-token", fetchImpl: answering });
    await api.sendChatAction({ chatId: 1, action: "typing" });
    await api.setMessageReaction?.({ chatId: 1, messageId: 1, emoji: "👍" });
    await api.editMessageText({ chatId: 1, messageId: 1, text: "x" });
    await api.pinChatMessage?.({ chatId: 1, messageId: 1 });
    expect(seen).toEqual([10_000, 10_000, 10_000, 10_000]);
    seen.length = 0;
    await api.sendMessage({ chatId: 1, text: "x" });
    await api.createForumTopic({ chatId: 1, name: "x" });
    expect(seen).toEqual([30_000, 30_000]);
  });

  test("a caller's shorter ceiling still holds", async () => {
    const seen = recordCeilings();
    await createHttpBotApi({ token: "1:not-a-real-token", fetchImpl: answering, requestTimeoutMs: 1_500 }).getMe();
    expect(seen).toEqual([1_500]);
  });

  test("an update lost with its connection comes with the next poll", async () => {
    // The first call gets no answer until its own ceiling ends it. The next one serves the update.
    let calls = 0;
    const fetchImpl = ((_url: string, init: RequestInit) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(Response.json({ ok: true, result: [{ update_id: 7 }] }));
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as unknown as typeof fetch;

    const ceilings = recordCeilings(100);
    const pauses: number[] = [];
    let got: (updates: BotUpdate[]) => void = () => undefined;
    const received = new Promise<BotUpdate[]>((resolve) => {
      got = resolve;
    });
    const poller = new UpdatePoller({
      api: createHttpBotApi({ token: "1:not-a-real-token", fetchImpl }),
      sink: {
        accept: async (updates) => {
          got(updates);
          void poller.stop();
        },
      },
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });
    poller.start();

    expect((await received).map((update) => update.update_id)).toEqual([7]);
    await poller.stop();
    expect(ceilings[0]).toBe(DEFAULT_LONG_POLL_SEC * 1000 + LONG_POLL_GRACE_MS);
    expect((ceilings[0] ?? 0) + (pauses[0] ?? 0)).toBeLessThanOrEqual(16_000);
  });
});
