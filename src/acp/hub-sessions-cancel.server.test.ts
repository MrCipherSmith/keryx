// `_keryx/hub_sessions` and `_keryx/hub_session_pull` through the agent server, against a Hub that never answers:
// a request the client cancels with `$/cancel_request` is answered as cancelled, and so is every request still
// running when the connection ends. In both cases the Hub is asked nothing further. What the handlers do with a
// real Hub is proven in hub-sessions.test.ts; this file proves the server reaches their `cancel` and `close`.

import { afterEach, expect, test } from "bun:test";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { ACP_CANCEL_REQUEST_METHOD } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { shellHarness, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
/** Far below the deadline of either request, so an answer within it was not produced by the deadline. */
const PROMPT_MS = 3_000;
const LIST = "_keryx/hub_sessions";
const PULL = "_keryx/hub_session_pull";
const TOKEN_ENV = "KERYX_FIXTURE_HUB_TOKEN";
const HUB_SESSION_ID = "00000000-0000-4000-8000-000000000000";

const open: ShellHarness[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
});

/** A Hub that takes every request and answers none: a request ends only when its signal does. */
function slowHub(): { fetch: HubSyncFetch; asked: { url: string; signal: AbortSignal | undefined }[] } {
  const asked: { url: string; signal: AbortSignal | undefined }[] = [];
  const fetch: HubSyncFetch = (input, init) => {
    const signal = init.signal ?? undefined;
    asked.push({ url: input, signal });
    return new Promise<Response>((_resolve, reject) => {
      if (signal === undefined) return;
      const stop = (): void => { reject(signal.reason instanceof Error ? signal.reason : new DOMException("The request was aborted.", "AbortError")); };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
  };
  return { fetch, asked };
}

function connected(hub: ReturnType<typeof slowHub>, extra: { shutdown?: AbortSignal } = {}): ShellHarness {
  const h = shellHarness({
    serverOptions: {
      ...extra,
      hubSessions: {
        fetch: hub.fetch,
        env: { [TOKEN_ENV]: "fixture-token-value" },
        resolveBinding: async () => ({ url: "https://hub.example.test", projectId: "project-1", tokenEnv: TOKEN_ENV, mode: "manual" }),
        collectGitState: async () => undefined,
      },
    },
  });
  open.push(h);
  return h;
}

function soon<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error(`timed out waiting for ${what}`)); }, PROMPT_MS);
  });
  return Promise.race([work, late]).finally(() => { clearTimeout(timer); });
}

const replyTo = (h: ShellHarness, id: number, what: string): Promise<Frame> => soon(h.waitFor((f) => f.id === id && f.method === undefined), what);

async function until(condition: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > PROMPT_MS) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Long enough for a request the server were about to send to have been sent. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

test("a list the client cancels is answered unavailable as cancelled, its Hub request is stopped and no other is sent", async () => {
  const hub = slowHub();
  const h = connected(hub);
  await h.initialize();
  const id = h.request(LIST, { cwd: h.projectDir });
  await until(() => hub.asked.length === 1, "the first page to be asked for");

  // A cancel that names another request stops nothing.
  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id + 1000 });
  await settle();
  expect(h.frames.some((f) => f.id === id)).toBe(false);

  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id });
  const reply = await replyTo(h, id, "the answer to the cancelled list");
  expect(reply.error).toBeUndefined();
  expect(reply.result).toEqual({ unavailable: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
  expect(hub.asked[0]?.signal?.aborted).toBe(true);
  await settle();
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
  await until(() => hub.asked.length === 1, "the restore to ask the Hub");

  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: id });
  const reply = await replyTo(h, id, "the answer to the cancelled restore");
  expect(reply.error).toBeUndefined();
  expect(reply.result).toEqual({ refused: { reason: "cancelled", message: expect.stringContaining("cancelled") } });
  expect(hub.asked[0]?.signal?.aborted).toBe(true);
  await settle();
  expect(hub.asked).toHaveLength(1);

  // The cancel stopped one request, not the connection's use of the Hub.
  const next = h.request(LIST, { cwd: h.projectDir });
  await until(() => hub.asked.length === 2, "the next list to ask the Hub");
  expect(hub.asked[1]?.signal?.aborted).toBe(false);
  h.notify(ACP_CANCEL_REQUEST_METHOD, { requestId: next });
  expect((await replyTo(h, next, "the answer to the second cancelled request")).result).toMatchObject({ unavailable: { reason: "cancelled" } });
}, TIMEOUT_MS);

test.each(["end of input", "shutdown"] as const)("%s: every Hub request still running is answered as cancelled and the Hub is asked nothing more", async (how) => {
  const hub = slowHub();
  const stop = new AbortController();
  const h = connected(hub, { shutdown: stop.signal });
  await h.initialize();
  const list = h.request(LIST, { cwd: h.projectDir });
  const pull = h.request(PULL, { cwd: h.projectDir, hubSessionId: HUB_SESSION_ID });
  await until(() => hub.asked.length === 2, "both requests to ask the Hub");

  if (how === "shutdown") stop.abort();
  // The server returns only after its requests have answered: neither waits for its deadline.
  await soon(how === "shutdown" ? h.done : h.end(), "the server to finish");

  expect(h.frames.find((f) => f.id === list)?.result).toMatchObject({ unavailable: { reason: "cancelled" } });
  expect(h.frames.find((f) => f.id === pull)?.result).toMatchObject({ refused: { reason: "cancelled" } });
  expect(hub.asked.every((request) => request.signal?.aborted === true)).toBe(true);
  await settle();
  expect(hub.asked).toHaveLength(2);
}, TIMEOUT_MS);
