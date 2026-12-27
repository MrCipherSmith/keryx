// AC11, serve/client part: a run started from Telegram cannot hold a shell
// forever, and a shell that dies cannot take serve (or another session) with it.
//
//   - a killed shell (gone without deregistering) leaves serve answering, the
//     other sessions working, and its own queued line waiting for it.

import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_RUN_TIMEOUT_MS } from "./config";
import { call, makeRig, type Rig } from "./remote.http.test-helpers";
import { OWNER_ID, settle, until } from "./remote.test-helpers";

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.cleanup();
  rig = undefined;
});

describe("a run started from Telegram, over the real channel", () => {
  test("the client learns the limit at registration", async () => {
    rig = makeRig();
    await rig.startServe();
    const client = rig.makeClient({ sessionId: "sess-rl-0001", project: "/work/app", name: "release", onLine: () => undefined });
    const started = await client.start();
    expect(started.ok && started.runTimeoutMs).toBe(DEFAULT_RUN_TIMEOUT_MS);
    expect(client.runTimeoutMs).toBe(DEFAULT_RUN_TIMEOUT_MS);
  });
});

describe("a killed shell", () => {
  test("serve keeps answering and the other sessions keep working", async () => {
    rig = makeRig();
    const serve = await rig.startServe();
    const seenB: string[] = [];
    const a = rig.makeClient({ sessionId: "sess-rl-a", project: "/work/a", name: "alpha", onLine: () => undefined });
    const b = rig.makeClient({ sessionId: "sess-rl-b", project: "/work/b", name: "beta", onLine: (text) => void seenB.push(text) });
    const [ra, rb] = await Promise.all([a.start(), b.start()]);
    if (!ra.ok || !rb.ok) {
      throw new Error("both sessions should register");
    }

    // Killed: no deregister, the stream just stops.
    await a.drop();

    const status = await call(serve.origin, serve.serveToken, "GET", "/v1/status");
    expect(status.status).toBe(200);

    rig.api.pushMessage({ fromId: OWNER_ID, text: "still there?", threadId: rb.threadId });
    await until(() => seenB.length === 1, "beta's line");
    expect(seenB).toEqual(["still there?"]);
    expect(await b.reply("yes")).toBe(true);
    await until(() => rig?.api.sentTo(rb.threadId).some((message) => message.text === "yes") === true, "beta's reply");

    // Alpha is not forgotten at once: the lease decides, not the dropped socket.
    expect(serve.service.hub()?.list().map((session) => session.name).sort()).toEqual(["alpha", "beta"]);
  });

  test("a line sent while the shell was gone is delivered when it comes back, once", async () => {
    rig = makeRig();
    await rig.startServe();
    const first = rig.makeClient({ sessionId: "sess-rl-c", project: "/work/c", name: "gamma", onLine: () => undefined });
    const started = await first.start();
    if (!started.ok) {
      throw new Error("register failed");
    }
    await first.drop();

    rig.api.pushMessage({ fromId: OWNER_ID, text: "while you were out", threadId: started.threadId });
    await settle();
    await settle();

    const received: string[] = [];
    const second = rig.makeClient({ sessionId: "sess-rl-c", project: "/work/c", name: "gamma", onLine: (text) => void received.push(text) });
    expect((await second.start()).ok).toBe(true);
    await until(() => received.length === 1, "the waiting line");
    await settle();
    await settle();
    expect(received).toEqual(["while you were out"]);
  });

  test("a shell that vanishes with a request in flight does not wedge serve", async () => {
    rig = makeRig();
    const serve = await rig.startServe();
    const client = rig.makeClient({ sessionId: "sess-rl-d", project: "/work/d", name: "delta", onLine: async () => new Promise<void>(() => undefined) });
    const started = await client.start();
    if (!started.ok) {
      throw new Error("register failed");
    }
    rig.api.pushMessage({ fromId: OWNER_ID, text: "never finishes", threadId: started.threadId });
    await settle();
    await settle();
    await client.drop();
    const status = await call(serve.origin, serve.serveToken, "GET", "/v1/status");
    expect(status.status).toBe(200);
    // And serve can still be stopped promptly.
    const stopping = serve.stop();
    await expect(Promise.race([stopping.then(() => "stopped"), new Promise((resolve) => setTimeout(() => resolve("hung"), 5_000))])).resolves.toBe("stopped");
  });
});
