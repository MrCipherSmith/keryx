import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { NormalizedMessage } from "../../harness/provider/types";
import { liveShellContextHeader, liveShellLimits, liveShellStreamHeader, type LiveShellCommand, type LiveShellContext, type LiveShellUpdate } from "../../remote-control/live-shell";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { allowCheckout, saveEnrollment } from "./config";
import { hubApprovalAnswerable, hubApprovalKindEligible, liveShellHistory, LiveShellShare, type LiveShellHost, type LiveShellShareState } from "./live-shell-share";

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

test("approval eligibility accepts one exact plain summary and refuses every other shape", () => {
  expect(hubApprovalAnswerable("echo one\nsecond line\tTabbed")).toBe(true);
  expect(hubApprovalAnswerable("echo one", { alwaysAsk: false, untrustedOrigin: false })).toBe(true);
  expect(hubApprovalAnswerable("")).toBe(false);
  expect(hubApprovalAnswerable("  \n ")).toBe(false);
  expect(hubApprovalAnswerable("x".repeat(liveShellLimits.approvalSummaryBytes + 1))).toBe(false);
  expect(hubApprovalAnswerable("x".repeat(liveShellLimits.approvalSummaryBytes))).toBe(true);
  expect(hubApprovalAnswerable("echo \u0007bell")).toBe(false);
  expect(hubApprovalAnswerable("echo \u202eflipped")).toBe(false);
  expect(hubApprovalAnswerable("-----BEGIN PRIVATE KEY-----")).toBe(false);
  expect(hubApprovalAnswerable("curl -H 'Authorization: Bearer " + "ghp_" + "a1B".repeat(12) + "'")).toBe(false);
  expect(hubApprovalAnswerable("echo one", { alwaysAsk: true })).toBe(false);
  expect(hubApprovalAnswerable("echo one", { untrustedOrigin: true })).toBe(false);
});

test("approval kinds: a floor refuses both, the shell-only floors refuse a shell command and not a patch", () => {
  expect(hubApprovalKindEligible("patch", {})).toBe(true);
  expect(hubApprovalKindEligible("shell", {})).toBe(true);
  const none = { destructive: false, credentials: false, publishLease: false, humanConfirmation: false, hcLaunch: false, foreignRoot: false };
  expect(hubApprovalKindEligible("patch", none)).toBe(true);
  expect(hubApprovalKindEligible("shell", none)).toBe(true);
  for (const floor of ["destructive", "credentials", "publishLease"] as const) {
    expect({ floor, patch: hubApprovalKindEligible("patch", { ...none, [floor]: true }) }).toEqual({ floor, patch: false });
    expect({ floor, shell: hubApprovalKindEligible("shell", { ...none, [floor]: true }) }).toEqual({ floor, shell: false });
  }
  for (const floor of ["humanConfirmation", "hcLaunch", "foreignRoot"] as const) {
    expect({ floor, patch: hubApprovalKindEligible("patch", { ...none, [floor]: true }) }).toEqual({ floor, patch: true });
    expect({ floor, shell: hubApprovalKindEligible("shell", { ...none, [floor]: true }) }).toEqual({ floor, shell: false });
  }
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
  }), { url: server.url.href, headers: {}, projectId: "project", checkoutId: "checkout" });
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
}, 15_000);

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
