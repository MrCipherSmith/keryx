// `_keryx/hub_sessions` and `_keryx/hub_session_pull` through the agent server, against a Hub that never answers:
// a request the client cancels with `$/cancel_request` is answered as cancelled, and so is every request still
// running when the connection ends. In both cases the Hub is asked nothing further. What the handlers do with a
// real Hub is proven in hub-sessions.test.ts; this file proves the server reaches their `cancel` and `close`.
//
// No test here reads a clock. The deadline of a request and the timeout of each Hub request are signals that
// never end, so an answer cannot have come from either; and a test waits for the event that proves its point
// (a request reaching the Hub, a signal ending, an answer), never for a length of time.

import { afterEach, expect, test } from "bun:test";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { ACP_CANCEL_REQUEST_METHOD } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { shellHarness, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const LIST = "_keryx/hub_sessions";
const PULL = "_keryx/hub_session_pull";
const TOKEN_ENV = "KERYX_FIXTURE_HUB_TOKEN";
const HUB_SESSION_ID = "00000000-0000-4000-8000-000000000000";

const open: ShellHarness[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
});

interface AskedRequest { url: string; signal: AbortSignal | undefined }

/** The requests a stand-in Hub was asked, and a wait for the moment it has been asked `count` of them. */
function askedLog(): { asked: AskedRequest[]; note(request: AskedRequest): void; reached(count: number): Promise<void> } {
  const asked: AskedRequest[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  return {
    asked,
    note: (request) => {
      asked.push(request);
      for (const waiter of waiting.splice(0)) {
        if (asked.length >= waiter.count) waiter.resolve();
        else waiting.push(waiter);
      }
    },
    reached: (count) => new Promise((resolve) => {
      if (asked.length >= count) resolve();
      else waiting.push({ count, resolve });
    }),
  };
}

type StandInHub = ReturnType<typeof askedLog> & { fetch: HubSyncFetch };

/** A Hub that takes every request and answers none: a request ends only when its signal does. */
function slowHub(): StandInHub {
  const log = askedLog();
  const fetch: HubSyncFetch = (input, init) => {
    const signal = init.signal ?? undefined;
    log.note({ url: input, signal });
    return new Promise<Response>((_resolve, reject) => {
      if (signal === undefined) return;
      const stop = (): void => { reject(signal.reason instanceof Error ? signal.reason : new DOMException("The request was aborted.", "AbortError")); };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
  };
  return { ...log, fetch };
}

/**
 * A transport that ignores its signal: the first request is answered only when the test answers it, whatever
 * became of its signal. Any further request fails at once, so a test that waits for an answer gets one.
 */
function deafHub(): StandInHub & { answerFirst(body: unknown): void } {
  const log = askedLog();
  let answerFirst = (_body: unknown): void => {};
  const first = new Promise<Response>((resolve) => {
    answerFirst = (body) => { resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })); };
  });
  const fetch: HubSyncFetch = (input, init) => {
    log.note({ url: input, signal: init.signal ?? undefined });
    return log.asked.length === 1 ? first : Promise.reject(new TypeError("the stand-in Hub answers one request only"));
  };
  return { ...log, fetch, answerFirst: (body) => { answerFirst(body); } };
}

/** Resolves when `signal` has ended; at once when it already has. */
function endOf(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal === undefined) reject(new Error("the request carried no signal"));
    else if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => { resolve(); }, { once: true });
  });
}

/** A bound that never ends. */
const never = (): AbortSignal => new AbortController().signal;

function connected(hub: StandInHub, extra: { shutdown?: AbortSignal } = {}): ShellHarness {
  const h = shellHarness({
    serverOptions: {
      ...extra,
      hubSessions: {
        fetch: hub.fetch,
        env: { [TOKEN_ENV]: "fixture-token-value" },
        resolveBinding: async () => ({ url: "https://hub.example.test", projectId: "project-1", tokenEnv: TOKEN_ENV, mode: "manual" }),
        collectGitState: async () => undefined,
        deadlineSignal: never,
        timeoutSignal: never,
      },
    },
  });
  open.push(h);
  return h;
}

const replyTo = (h: ShellHarness, id: number): Promise<Frame> => h.waitFor((f) => f.id === id && f.method === undefined);

/**
 * Sends a request the server refuses for its parameters, without asking the Hub, and waits for the refusal.
 * The server takes its input in order, so everything the client sent before this has been taken by then.
 */
async function serverHasReadEverythingSent(h: ShellHarness): Promise<void> {
  const probe = h.request(LIST, { cwd: "not-an-absolute-path" });
  expect((await replyTo(h, probe)).error).toBeDefined();
}

test("a list the client cancels is answered unavailable as cancelled, its Hub request is stopped and no other is sent", async () => {
  const hub = slowHub();
  const h = connected(hub);
  await h.initialize();
  const id = h.request(LIST, { cwd: h.projectDir });
  await hub.reached(1);

  // A cancel that names another request stops nothing.
  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id + 1000 });
  await serverHasReadEverythingSent(h);
  expect(h.frames.some((f) => f.id === id)).toBe(false);
  expect(hub.asked[0]?.signal?.aborted).toBe(false);

  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id });
  const reply = await replyTo(h, id);
  expect(reply.error).toBeUndefined();
  expect(reply.result).toEqual({ unavailable: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
  expect(hub.asked[0]?.signal?.aborted).toBe(true);
  // The stopped request failed when its signal ended, before the list answered; a request answered after that finds the Hub asked nothing more.
  await serverHasReadEverythingSent(h);
  expect(hub.asked).toHaveLength(1);
  // A notification is never answered, and the token is in nothing the server wrote.
  expect(h.frames.filter((f) => f.id === id)).toHaveLength(1);
  expect(JSON.stringify(h.frames)).not.toContain("fixture-token-value");
}, TIMEOUT_MS);

test("a restore the client cancels is refused as cancelled; a request sent afterwards under a new id is its own", async () => {
  const hub = slowHub();
  const h = connected(hub);
  await h.initialize();
  const id = h.request(PULL, { cwd: h.projectDir, hubSessionId: HUB_SESSION_ID });
  await hub.reached(1);

  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id });
  const reply = await replyTo(h, id);
  expect(reply.error).toBeUndefined();
  expect(reply.result).toEqual({ refused: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
  expect(hub.asked[0]?.signal?.aborted).toBe(true);
  // A restore answers only when it has run to its end: by now it asks nothing more.
  expect(hub.asked).toHaveLength(1);

  // The cancel stopped one request, not the connection's use of the Hub.
  const next = h.request(LIST, { cwd: h.projectDir });
  await hub.reached(2);
  expect(hub.asked[1]?.signal?.aborted).toBe(false);
  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: next });
  expect((await replyTo(h, next)).result).toMatchObject({ unavailable: { reason: "cancelled" } });
}, TIMEOUT_MS);

test("a restore cancelled over a transport that ignores its signal sends nothing more once the transport answers", async () => {
  const hub = deafHub();
  const h = connected(hub);
  await h.initialize();
  const id = h.request(PULL, { cwd: h.projectDir, hubSessionId: HUB_SESSION_ID });
  await hub.reached(1);

  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id });
  await endOf(hub.asked[0]?.signal);
  // The transport answers the request it was told to drop, with a session whose context and archive are still to be read.
  hub.answerFirst({
    session: {
      id: HUB_SESSION_ID, generation: 1, nextSeq: 2, prefixDigest: "0".repeat(64), contextDigest: "0".repeat(64), uploadComplete: true,
      title: "stored session", provider: "fixture-provider", model: "fixture-model",
      origin: { machineLabel: "origin-machine", projectPath: "/work/repo" },
      git: { remote: "", branch: "", head: "", dirty: false },
    },
  });

  const reply = await replyTo(h, id);
  expect(reply.result).toEqual({ refused: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
  expect(hub.asked).toHaveLength(1);
}, TIMEOUT_MS);

test.each(["end of input", "shutdown"] as const)("%s: every Hub request still running is answered as cancelled and the Hub is asked nothing more", async (how) => {
  const hub = slowHub();
  const stop = new AbortController();
  const h = connected(hub, { shutdown: stop.signal });
  await h.initialize();
  const list = h.request(LIST, { cwd: h.projectDir });
  const pull = h.request(PULL, { cwd: h.projectDir, hubSessionId: HUB_SESSION_ID });
  await hub.reached(2);

  if (how === "shutdown") stop.abort();
  // The server returns only after its requests have answered, and no deadline ends in this test.
  await (how === "shutdown" ? h.done : h.end());

  expect(h.frames.find((f) => f.id === list)?.result).toMatchObject({ unavailable: { reason: "cancelled" } });
  expect(h.frames.find((f) => f.id === pull)?.result).toMatchObject({ refused: { reason: "cancelled" } });
  expect(hub.asked.every((request) => request.signal?.aborted === true)).toBe(true);
  // The restore ran to its end before it answered. The list's stopped request failed when its signal ended;
  // one turn of the event loop lets whatever that failure set off run before the count is read.
  await new Promise<void>((resolve) => { setImmediate(resolve); });
  expect(hub.asked).toHaveLength(2);
}, TIMEOUT_MS);
