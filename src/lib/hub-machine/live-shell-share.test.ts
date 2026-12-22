import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { NormalizedMessage } from "../../harness/provider/types";
import { liveShellContextHeader, liveShellLimits, liveShellStreamHeader, liveShellSyncedHeader, type LiveShellCommand, type LiveShellContext, type LiveShellUpdate } from "../../remote-control/live-shell";
import { liveShellTurnOriginHeader } from "../../remote-control/live-shell-origin";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { liveShellTurnOriginHeader as hubTurnOriginHeader } from "../../hub/remote-v2/live-shells";
import { allowCheckout, saveEnrollment } from "./config";
import { liveShellHistory, LiveShellShare, type LiveShellHost, type LiveShellShareState } from "./live-shell-share";

const previous: NormalizedMessage[] = [
  { role: "user", content: "Original terminal question" },
  { role: "assistant", content: "I'll inspect it", toolCalls: [{ id: "1", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "private tool output", toolCallId: "1" },
  { role: "assistant", content: "Original terminal answer" },
];
const operationId = (): string => randomBytes(32).toString("hex");

test("shares only human-facing history, redacts secrets, and excludes an unfinished assistant message", () => {
  const secret = "-----BEGIN PRIVATE KEY-----";
  const messages = liveShellHistory([
    ...previous,
    { role: "user", content: `Copied: ${secret}` },
    { role: "assistant", content: "Unfinished" },
  ], true);
  expect(messages.slice(0, 2)).toEqual([
    { role: "user", text: "Original terminal question" },
    { role: "assistant", text: "Original terminal answer" },
  ]);
  expect(messages).toHaveLength(3);
  expect(messages[2]?.text).not.toContain(secret);
  expect(JSON.stringify(messages)).not.toContain("private tool output");
});

test("negotiates preview support and withholds an unfinished token before redaction", async () => {
  const turnId = randomUUID();
  const token = "ghp_" + "a1B".repeat(12);
  const updates: LiveShellUpdate[] = [];
  const done = Promise.withResolvers<void>();
  let preview = "First words " + token.slice(0, 13);
  let busy = true;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      const index = updates.push(await request.json() as LiveShellUpdate) - 1;
      if (index === 1) preview = "First words " + token + " trailing";
      if (index === 2) busy = false;
      if (index === 3) done.resolve();
      return Response.json({ command: null }, { headers: { [liveShellStreamHeader]: "1" } });
    },
  });
  const share = new LiveShellShare({
    sessionId: () => "session",
    history: () => previous,
    preview: () => preview,
    isBusy: () => busy,
    turnId: () => busy ? turnId : undefined,
    submit: () => false,
    stop: () => false,
    notice: () => {},
  }, { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" });
  try {
    share.start();
    await done.promise;
    expect(updates[0]?.preview).toBeUndefined();
    expect(updates[1]?.preview).toBe("First words");
    expect(updates[2]?.preview).toMatch(/hidden|скрыто|REDACTED/);
    expect(updates[2]?.preview).not.toContain(token);
    expect(updates[3]?.preview).toBeUndefined();
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 8_000);

test("shares native history, rejects a busy race, deduplicates delivery, pins Stop, and detaches on a session switch", async () => {
  let nativeSession = "first-session";
  let busy = false;
  const shellId = randomUUID();
  const turnId = randomUUID();
  const busyMessage: LiveShellCommand = { id: operationId(), kind: "message", text: "preserve me in the browser" };
  const message: LiveShellCommand = { id: operationId(), kind: "message", text: "/exit is literal input" };
  const staleStop: LiveShellCommand = { id: operationId(), kind: "stop", turnId: randomUUID() };
  const stop: LiveShellCommand = { id: operationId(), kind: "stop", turnId };
  const lateMessage: LiveShellCommand = { id: operationId(), kind: "message", text: "do not enter the next shell" };
  const commands = [busyMessage, message, message, staleStop, stop, lateMessage];
  const updates: LiveShellUpdate[] = [];
  const submitted: string[] = [];
  const stopped: string[] = [];
  const detached = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") {
        detached.resolve();
        return new Response(null, { status: 204 });
      }
      const index = updates.length;
      updates.push(await request.json() as LiveShellUpdate);
      if (index === 0) busy = true; // The local operator started a turn after the idle heartbeat.
      if (index === 1) busy = false;
      if (index === 2) busy = true;
      if (index === 5) nativeSession = "second-session";
      return Response.json({ command: commands[index] ?? null });
    },
  });
  const share = new LiveShellShare({
    sessionId: () => nativeSession,
    history: () => previous,
    preview: () => "This Hub does not advertise previews",
    isBusy: () => busy,
    turnId: () => busy ? turnId : undefined,
    submit: (text) => { submitted.push(text); return true; },
    stop: (id) => { stopped.push(id); return true; },
    notice: () => {},
  }, { url: new URL(`/hub/v2/machines/demo/live-shells/${shellId}`, server.url).href, headers: {}, projectId: "project", checkoutId: "checkout" });
  try {
    share.start();
    await detached.promise;
    expect(updates[0]).toMatchObject({ projectId: "project", checkoutId: "checkout", busy: false });
    expect(updates[1]).toMatchObject({ busy: true, turnId });
    expect(updates.every(update => update.preview === undefined)).toBe(true);
    expect(updates[0]?.messages?.[0]).toEqual({ role: "user", text: "Original terminal question" });
    expect(updates.slice(1).map((update) => update.ack)).toEqual([
      { id: busyMessage.id, status: "rejected" },
      { id: message.id, status: "applied" },
      { id: message.id, status: "applied" },
      { id: staleStop.id, status: "rejected" },
      { id: stop.id, status: "applied" },
    ]);
    expect(submitted).toEqual([message.text]);
    expect(stopped).toEqual([turnId]);
    expect(share.active).toBe(false);
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 15_000);

test("negotiates context, rechecks the local approval and deduplicates an applied decision", async () => {
  const originalApproval = { id: randomUUID(), tool: "shell_exec", summary: "echo one", reason: "Approval required", canAnswer: true };
  const nextApproval = { ...originalApproval, id: randomUUID(), summary: "echo two" };
  let approval: LiveShellContext["approval"] = originalApproval;
  const stale: LiveShellCommand = { id: operationId(), kind: "answer-approval", approvalId: originalApproval.id, decision: "allow" };
  const current: LiveShellCommand = { id: operationId(), kind: "answer-approval", approvalId: nextApproval.id, decision: "deny" };
  const invoke: LiveShellCommand = { id: operationId(), kind: "invoke", name: "status" };
  const commands = [null, stale, current, current, invoke, null];
  const updates: LiveShellUpdate[] = [];
  const decisions: unknown[] = [];
  const checked = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      const update = await request.json() as LiveShellUpdate;
      const index = updates.push(update) - 1;
      if (index === 1) approval = nextApproval; // The local dock changed after the heartbeat.
      if (index === 5) return new Response(null, { status: 503 });
      if (index === 7) checked.resolve();
      const headers = new Headers();
      if (index < 6) headers.set(liveShellContextHeader, "1");
      return Response.json({ command: commands[index] ?? null }, { headers });
    },
  });
  const share = new LiveShellShare({
    sessionId: () => "shared-session",
    history: () => previous,
    isBusy: () => approval !== undefined,
    turnId: () => undefined,
    submit: () => false,
    stop: () => false,
    notice: () => {},
    inspect: () => ({
      ...(approval ? { approval } : {}),
      commands: [{ name: "status", description: "Show status" }],
    }),
    answerApproval: (id, decision) => {
      decisions.push({ id, decision });
      approval = undefined;
      return true;
    },
    invoke: () => ({ output: "-----BEGIN PRIVATE KEY-----" }),
  }, { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" });
  try {
    share.start();
    await checked.promise;
    expect(updates[0]?.context).toBeUndefined();
    expect(updates[1]?.context?.approval?.id).toBe(originalApproval.id);
    expect(updates[2]?.ack).toEqual({ id: stale.id, status: "rejected" });
    expect(updates[3]?.ack).toEqual({ id: current.id, status: "applied" });
    expect(updates[4]?.ack).toEqual({ id: current.id, status: "applied" });
    expect(updates[5]?.ack).toEqual({ id: invoke.id, status: "applied", output: "[REDACTED:secret]" });
    expect(updates[6]?.ack).toEqual(updates[5]?.ack);
    expect(updates[7]?.context).toBeUndefined();
    expect(decisions).toEqual([{ id: nextApproval.id, decision: "deny" }]);
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 15_000);

const baseHost = (overrides: Partial<LiveShellHost> = {}): LiveShellHost => ({
  sessionId: () => "0123456789abcdef",
  history: () => previous,
  isBusy: () => false,
  turnId: () => undefined,
  submit: () => false,
  stop: () => false,
  notice: () => {},
  ...overrides,
});

test("a poll that fails after the host stopped owning the session closes the share: off is reported and the Hub is told", async () => {
  const states: LiveShellShareState[] = [];
  const ended = Promise.withResolvers<void>();
  const detached = Promise.withResolvers<void>();
  let session = "0123456789abcdef";
  let polls = 0;
  let deletes = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") {
        deletes += 1;
        detached.resolve();
        return new Response(null, { status: 204 });
      }
      await request.json();
      if (polls++ === 0) return Response.json({ command: null });
      // The session moves to another owner while this request is in flight, and the request fails.
      session = "";
      return new Response(null, { status: 503 });
    },
  });
  const share = new LiveShellShare(baseHost({
    sessionId: () => session,
    onState: (state) => { states.push(state); if (state === "off") ended.resolve(); },
  }), { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" }, { pollMs: 20 });
  try {
    share.start();
    await ended.promise;
    await detached.promise;
    expect(states).toEqual(["shared", "off"]);
    expect(share.state).toBe("off");
    expect(deletes).toBe(1);
    expect(polls).toBe(2);
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 8_000);

test("reports connecting, shared, lost, shared and off once per change; a throwing observer does not stop polling", async () => {
  const states: LiveShellShareState[] = [];
  const statuses = [200, 503, 200, 200];
  let polls = 0;
  const lostSeen = Promise.withResolvers<void>();
  const sharedAgain = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      await request.json();
      const status = statuses[Math.min(polls++, statuses.length - 1)]!;
      return status === 200 ? Response.json({ command: null }) : new Response(null, { status });
    },
  });
  const share = new LiveShellShare(baseHost({
    onState: (state) => {
      states.push(state);
      if (state === "lost") lostSeen.resolve();
      if (states.length === 3) sharedAgain.resolve();
      throw new Error("observer failure");
    },
  }), { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" }, { pollMs: 20 });
  try {
    expect(share.state).toBe("connecting");
    share.start();
    await lostSeen.promise;
    expect(share.state).toBe("lost");
    await sharedAgain.promise;
    expect(share.state).toBe("shared");
    await share.close();
    expect(share.state).toBe("off");
    expect(states).toEqual(["shared", "lost", "shared", "off"]);
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 8_000);

test("ends in off when the Hub revokes the share", async () => {
  const states: LiveShellShareState[] = [];
  const ended = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(null, { status: 410 });
    },
  });
  const share = new LiveShellShare(baseHost({
    onState: (state) => { states.push(state); if (state === "off") ended.resolve(); },
  }), { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" });
  try {
    share.start();
    await ended.promise;
    expect(states).toEqual(["off"]);
  } finally {
    await share.close();
    await server.stop(true);
  }
}, 8_000);

test("uses a host title, bounded like other shared text, and defaults to the session id prefix", async () => {
  const titles: Array<string | undefined> = [];
  const seen = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      titles.push(((await request.json()) as LiveShellUpdate).title);
      if (titles.length === 2) seen.resolve();
      return Response.json({ command: null });
    },
  });
  const registration = { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" };
  const custom = new LiveShellShare(baseHost({ title: () => "Desktop · " + "t".repeat(liveShellLimits.titleBytes * 2) }), registration);
  const plain = new LiveShellShare(baseHost(), registration);
  try {
    custom.start();
    plain.start();
    await seen.promise;
    const bounded = titles.find(title => title?.startsWith("Desktop"));
    expect(bounded).toBeDefined();
    expect(Buffer.byteLength(bounded!)).toBeLessThanOrEqual(liveShellLimits.titleBytes);
    expect(titles).toContain("Keryx shell · 01234567");
  } finally {
    await custom.close();
    await plain.close();
    await server.stop(true);
  }
}, 8_000);

test("open reads enrollment from the given config directory", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "live-share-config-"));
  const configDir = path.join(root, "config");
  const checkout = path.join(root, "checkout");
  mkdirSync(configDir, { mode: 0o700 });
  mkdirSync(checkout);
  expect(Bun.spawnSync(["git", "-C", checkout, "init", "-q"]).exitCode).toBe(0);
  const requests: Array<{ path: string; authorization: string | null }> = [];
  const seen = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      requests.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization") });
      seen.resolve();
      return Response.json({ command: null });
    },
  });
  const secret = "s".repeat(43);
  try {
    expect(() => LiveShellShare.open(checkout, baseHost(), { configDir })).toThrow();
    saveEnrollment(configDir, { hubUrl: server.url.origin, machineId: "machine-1", secret });
    allowCheckout(configDir, { projectId: "project-1", checkoutId: "checkout-1", cwd: checkout, profileId: "profile-1" });
    const share = LiveShellShare.open(checkout, baseHost(), { configDir });
    try {
      share.start();
      await seen.promise;
      expect(requests[0]?.path).toMatch(/^\/hub\/v2\/machines\/machine-1\/live-shells\//);
      expect(requests[0]?.authorization).toBe(`Bearer ${secret}`);
    } finally {
      await share.close();
    }
  } finally {
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 8_000);

type SyncedHubOptions = {
  announce?: boolean;
  rejectField?: boolean | ((id: unknown) => boolean);
  /** Answer 400 to any update this predicate accepts, whatever field is at fault; also announces the context capability. */
  rejectUpdate?: (body: Record<string, unknown>) => boolean;
};

/** A Hub stub that records every poll body, optionally announces the stored-copy capability, optionally rejects the field. */
function syncedHub(options: SyncedHubOptions = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      const body = await request.json() as Record<string, unknown>;
      bodies.push(body);
      const refuses = options.rejectField;
      if ("syncedSessionId" in body && (typeof refuses === "function" ? refuses(body.syncedSessionId) : refuses === true)) {
        return new Response(null, { status: 400 });
      }
      if (options.rejectUpdate?.(body) === true) return new Response(null, { status: 400 });
      const headers = new Headers();
      if (options.announce !== false) headers.set(liveShellSyncedHeader, "1");
      if (options.rejectUpdate !== undefined) headers.set(liveShellContextHeader, "1");
      return Response.json({ command: null }, { headers });
    },
  });
  const registration = (overrides: { hubUrl?: string; projectId?: string } = {}) => ({
    url: new URL("/hub/v2/machines/demo/live-shells/" + randomUUID(), server.url).href,
    headers: {},
    hubUrl: overrides.hubUrl ?? server.url.origin,
    projectId: overrides.projectId ?? "project",
    checkoutId: "checkout",
  });
  const waitFor = async (done: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!done() && Date.now() < deadline) await Bun.sleep(5);
    expect(done()).toBe(true);
  };
  return { bodies, server, registration, waitFor };
}

/** The Hub mints stored session ids as UUIDs and refuses any other shape. */
const STORED = "6f1c2f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f";
const STORED_AGAIN = "0b7d9a51-3c2e-4f6a-8b1c-9d8e7f6a5b4c";
const copyOf = (hubUrl: string, hubProjectId = "project", hubSessionId = STORED) => ({ hubUrl, hubProjectId, hubSessionId });

test("a Hub that announced the capability is told the stored copy on a later poll, not on the first", async () => {
  const hub = syncedHub();
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(hub.server.url.origin) }),
    hub.registration(),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 3);
    expect("syncedSessionId" in hub.bodies[0]!).toBe(false);
    expect(hub.bodies[1]?.syncedSessionId).toBe(STORED);
    expect(hub.bodies[2]?.syncedSessionId).toBe(STORED);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a Hub that did not announce the capability never receives the field", async () => {
  const hub = syncedHub({ announce: false });
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(hub.server.url.origin) }),
    hub.registration(),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 5);
    expect(hub.bodies.some((body) => "syncedSessionId" in body)).toBe(false);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a copy on another Hub address or in another project is never reported", async () => {
  const hub = syncedHub();
  let copy = copyOf("https://other-hub.example.test");
  const share = new LiveShellShare(baseHost({ storedCopy: () => copy }), hub.registration(), { pollMs: 20 });
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 3);
    copy = copyOf(hub.server.url.origin, "another-project");
    const seen = hub.bodies.length;
    await hub.waitFor(() => hub.bodies.length >= seen + 3);
    expect(hub.bodies.some((body) => "syncedSessionId" in body)).toBe(false);

    // The same share reports the copy once it names this Hub and project: the report path was live all along.
    copy = copyOf(hub.server.url.origin);
    await hub.waitFor(() => hub.bodies.some((body) => body.syncedSessionId === STORED));
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("trailing slashes on either Hub address do not stop a matching copy from being reported", async () => {
  const hub = syncedHub();
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(`${hub.server.url.origin}//`) }),
    hub.registration({ hubUrl: `${hub.server.url.origin}/` }),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 3);
    expect(hub.bodies[2]?.syncedSessionId).toBe(STORED);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a stored copy that appears after the share opened is reported on a later poll", async () => {
  const hub = syncedHub();
  let copy: ReturnType<typeof copyOf> | undefined;
  const share = new LiveShellShare(baseHost({ storedCopy: () => copy }), hub.registration(), { pollMs: 20 });
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 3);
    expect(hub.bodies.some((body) => "syncedSessionId" in body)).toBe(false);
    copy = copyOf(hub.server.url.origin);
    await hub.waitFor(() => hub.bodies.some((body) => body.syncedSessionId === STORED));
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a host that throws while reading the stored copy does not stop the polls", async () => {
  const hub = syncedHub();
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => { throw new Error("unreadable"); } }),
    hub.registration(),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 4);
    expect(hub.bodies.some((body) => "syncedSessionId" in body)).toBe(false);
    expect(share.connected).toBe(true);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a Hub that rejects the field with a 400 stops receiving it and the share recovers", async () => {
  const hub = syncedHub({ rejectField: true });
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(hub.server.url.origin) }),
    hub.registration(),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 6);
    expect(hub.bodies.filter((body) => "syncedSessionId" in body)).toHaveLength(1);
    expect(share.connected).toBe(true);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a refused identifier is not sent again, while a different identifier later is tried", async () => {
  const hub = syncedHub({ rejectField: (id) => id === STORED });
  let copy = copyOf(hub.server.url.origin);
  const share = new LiveShellShare(baseHost({ storedCopy: () => copy }), hub.registration(), { pollMs: 20 });
  const sent = (id: string): number => hub.bodies.filter((body) => body.syncedSessionId === id).length;
  const morePolls = async (count: number): Promise<void> => {
    const seen = hub.bodies.length;
    await hub.waitFor(() => hub.bodies.length >= seen + count);
  };
  try {
    share.start();
    await hub.waitFor(() => sent(STORED) === 1);
    await morePolls(4);
    expect(sent(STORED)).toBe(1);

    // The session was uploaded again, or the binding changed: the new identifier is a new question.
    copy = copyOf(hub.server.url.origin, "project", STORED_AGAIN);
    await hub.waitFor(() => sent(STORED_AGAIN) >= 3);
    expect(share.connected).toBe(true);

    // The refused value stays refused for the rest of the share.
    copy = copyOf(hub.server.url.origin);
    await morePolls(4);
    expect(sent(STORED)).toBe(1);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a 400 caused by another optional field does not refuse the stored-copy identifier", async () => {
  // The Hub refuses every update that carries a context; the identifier is innocent.
  const hub = syncedHub({ rejectUpdate: (body) => "context" in body });
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(hub.server.url.origin), inspect: () => ({ commands: [{ name: "status", description: "Show status" }] }) }),
    hub.registration(),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.filter((body) => body.syncedSessionId === STORED && !("context" in body)).length >= 2);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("past 64 refused identifiers the share reports no stored copy at all", async () => {
  const refused = new Set<unknown>();
  const hub = syncedHub({ rejectField: (id) => { refused.add(id); return true; } });
  let n = 0;
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(hub.server.url.origin, "project", `00000000-0000-4000-8000-${String(n++).padStart(12, "0")}`) }),
    hub.registration(),
    { pollMs: 5 },
  );
  try {
    share.start();
    await hub.waitFor(() => refused.size === 64);
    const seen = hub.bodies.length;
    await hub.waitFor(() => hub.bodies.length >= seen + 5);
    expect(refused.size).toBe(64);
    expect(hub.bodies.slice(seen).some((body) => "syncedSessionId" in body)).toBe(false);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 15_000);

/** Whether a share enrolled at `enrolled` reports a copy whose sync state names the Hub as `bound`. */
async function reportsCopy(enrolled: string, bound: string): Promise<boolean> {
  const hub = syncedHub();
  const share = new LiveShellShare(
    baseHost({ storedCopy: () => copyOf(bound) }),
    hub.registration({ hubUrl: enrolled }),
    { pollMs: 20 },
  );
  try {
    share.start();
    await hub.waitFor(() => hub.bodies.length >= 4);
    return hub.bodies.some((body) => body.syncedSessionId === STORED);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}

test("a binding typed with an upper-case host names the same Hub", async () => {
  expect(await reportsCopy("https://hub.example.test", "https://Hub.Example.TEST")).toBe(true);
  expect(await reportsCopy("https://hub.example.test/team", "HTTPS://HUB.example.test/team")).toBe(true);
}, 8_000);

test("a binding typed with the explicit default port names the same Hub", async () => {
  expect(await reportsCopy("https://hub.example.test", "https://hub.example.test:443")).toBe(true);
  expect(await reportsCopy("http://hub.example.test", "http://hub.example.test:80/")).toBe(true);
}, 8_000);

test("a trailing slash on the origin or on a path does not make it another Hub", async () => {
  expect(await reportsCopy("https://hub.example.test", "https://hub.example.test/")).toBe(true);
  expect(await reportsCopy("https://hub.example.test/team/", "https://hub.example.test/team")).toBe(true);
}, 8_000);

test("another host, port, scheme or path is another Hub", async () => {
  expect(await reportsCopy("https://hub.example.test", "https://other.example.test")).toBe(false);
  expect(await reportsCopy("https://hub.example.test", "https://hub.example.test:8443")).toBe(false);
  expect(await reportsCopy("https://hub.example.test", "http://hub.example.test")).toBe(false);
  expect(await reportsCopy("https://hub.example.test/team", "https://hub.example.test/other")).toBe(false);
}, 8_000);

test("an address that does not parse matches nothing, not even the same text", async () => {
  expect(await reportsCopy("https://hub.example.test", "hub.example.test")).toBe(false);
  expect(await reportsCopy("not an address", "not an address")).toBe(false);
  expect(await reportsCopy("https://hub.example.test", "")).toBe(false);
}, 8_000);
// --- The terminal says what started a turn, to a Hub that asked ---

type OriginHubOptions = {
  /** Whether the reply to the poll at this index announces the turn origin. Default: every reply does. */
  announce?: (index: number) => boolean;
  /** Answer 400 to every update that carries `turnOrigin`. */
  refuse?: boolean;
};

/** A Hub stub that records every poll body, announces the turn origin as told, and delivers queued commands. */
function originHub(options: OriginHubOptions = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  const queue: LiveShellCommand[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      const index = bodies.push(await request.json() as Record<string, unknown>) - 1;
      if (options.refuse === true && "turnOrigin" in bodies[index]!) return new Response(null, { status: 400 });
      const headers = new Headers();
      if (options.announce?.(index) ?? true) headers.set(liveShellTurnOriginHeader, "1");
      return Response.json({ command: queue.shift() ?? null }, { headers });
    },
  });
  const registration = { url: new URL("/hub/v2/machines/demo/live-shells/" + randomUUID(), server.url).href, headers: {}, projectId: "project", checkoutId: "checkout" };
  const waitFor = async (done: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!done() && Date.now() < deadline) await Bun.sleep(5);
    expect(done()).toBe(true);
  };
  const naming = (turnId: string) => bodies.filter((body) => body.turnId === turnId);
  return { bodies, server, registration, waitFor, naming, send: (command: LiveShellCommand) => { queue.push(command); } };
}

/** A host whose turn the test drives: a local turn with what the host says started it, or the turn a Hub message starts. */
function drivenHost() {
  const state: { turnId: string | undefined; origin: "operator" | "automatic" | undefined } = { turnId: undefined, origin: undefined };
  const hubTurn = randomUUID();
  const host = baseHost({
    isBusy: () => state.turnId !== undefined,
    turnId: () => state.turnId,
    turnOrigin: () => state.origin,
    submit: () => {
      // The host does not say what started this turn: the share knows it came from the Hub.
      state.turnId = hubTurn;
      state.origin = undefined;
      return true;
    },
  });
  const local = (origin: "operator" | "automatic" | undefined): string => {
    state.turnId = randomUUID();
    state.origin = origin;
    return state.turnId;
  };
  const idle = (): void => { state.turnId = undefined; state.origin = undefined; };
  return { host, hubTurn, local, idle };
}

test("the client names the turn-origin header as the Hub does", () => {
  expect(liveShellTurnOriginHeader).toBe(hubTurnOriginHeader);
});

test("a Hub that asked for the turn origin is told operator for a turn typed at the terminal and automatic for a Hub message's turn", async () => {
  const hub = originHub();
  const shell = drivenHost();
  // A turn typed at the terminal is already running when the share opens.
  const typed = shell.local("operator");
  const share = new LiveShellShare(shell.host, hub.registration, { pollMs: 20 });
  try {
    share.start();
    await hub.waitFor(() => hub.naming(typed).length >= 3);
    // The first poll goes before the Hub said it takes the field.
    expect("turnOrigin" in hub.bodies[0]!).toBe(false);
    expect(hub.naming(typed).slice(1).map((body) => body.turnOrigin)).toEqual(["operator", "operator"]);

    shell.idle();
    await hub.waitFor(() => hub.bodies.at(-1)?.busy === false);
    hub.send({ id: operationId(), kind: "message", text: "from the phone" });
    await hub.waitFor(() => hub.naming(shell.hubTurn).length >= 2);
    expect(hub.naming(shell.hubTurn).map((body) => body.turnOrigin)).toEqual(["automatic", "automatic"]);

    // A later turn the host says nothing about is not taken for the Hub's: the Hub infers it, as before.
    const unnamed = shell.local(undefined);
    await hub.waitFor(() => hub.naming(unnamed).length >= 2);
    expect(hub.naming(unnamed).some((body) => "turnOrigin" in body)).toBe(false);
    // An idle update never carries the field: the Hub refuses it without a turn.
    expect(hub.bodies.filter((body) => body.turnId === undefined).some((body) => "turnOrigin" in body)).toBe(false);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a Hub that did not ask for the turn origin never receives it, for a typed turn or a Hub message's turn", async () => {
  const hub = originHub({ announce: () => false });
  const shell = drivenHost();
  const typed = shell.local("operator");
  const share = new LiveShellShare(shell.host, hub.registration, { pollMs: 20 });
  try {
    share.start();
    await hub.waitFor(() => hub.naming(typed).length >= 3);
    shell.idle();
    await hub.waitFor(() => hub.bodies.at(-1)?.busy === false);
    hub.send({ id: operationId(), kind: "message", text: "from the phone" });
    await hub.waitFor(() => hub.naming(shell.hubTurn).length >= 2);
    expect(hub.bodies.some((body) => "turnOrigin" in body)).toBe(false);
    expect(share.connected).toBe(true);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);

test("a Hub that stops taking the turn origin is not sent it again until it asks again, and the share recovers", async () => {
  // A Hub downgraded behind the same address: it asked once, then refuses the field and no longer asks.
  const hub = originHub({ announce: (index) => index === 0, refuse: true });
  const shell = drivenHost();
  const typed = shell.local("operator");
  const share = new LiveShellShare(shell.host, hub.registration, { pollMs: 20 });
  try {
    share.start();
    await hub.waitFor(() => hub.naming(typed).length >= 6);
    expect(hub.bodies.filter((body) => "turnOrigin" in body)).toHaveLength(1);
    await hub.waitFor(() => share.connected);
  } finally {
    await share.close();
    await hub.server.stop(true);
  }
}, 8_000);
