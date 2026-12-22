// The Telegram card's closing words from the request registry (assistant v2 P2 slice 3, ADR-0001): the label names
// the place the record was settled in, a late press is refused naming the state and place, an unlinked row keeps
// today's words, and a row linked to a record already settled elsewhere is refused before any answer is written.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { FakeBotApi } from "../remote/fake-bot-api";
import { requestStatus, submitRequest } from "./broker";
import { createCallbackHandler } from "./callbacks";
import { sessionClosure } from "./escalation";
import { lateAnswerNotice, linkedClosure, linkedRecord, REGISTRY_SETTLE_GRACE_MS, registryClosure } from "./registry-closure";
import { fileRequestStore, memoryRequestStore, RequestRegistry, type RequestRecord } from "./request-registry";
import { requestProblems } from "./store";
import { DEADLINE_MS, makeDir, post, press, request, T0, TELEGRAM } from "./telegram.test-helpers";
import { ANSWERED_IN_DESKTOP_REASON, SETTLED_BY_SESSION_REASON } from "./types";

const AT = () => new Date("2026-12-14T10:01:00.000Z");

function settled(to: "answered" | "withdrawn" | "expired", by: string, where: string, reason?: string, decision?: "allow" | "deny"): RequestRecord {
  const { registry } = RequestRegistry.load(memoryRequestStore(), { now: AT });
  const record = registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "permission", permission: { title: "echo" } });
  const result = registry.settle(record.id, to, { by, where, ...(reason === undefined ? {} : { reason }), ...(decision === undefined ? {} : { decision }) });
  if (!result.ok) throw new Error("test setup");
  return result.record;
}

describe("registryClosure and lateAnswerNotice", () => {
  test("the label names where the record was answered; today's detail stays where it names the same place", () => {
    expect(registryClosure(settled("answered", "owner", "telegram"))).toEqual({ label: "Answered in Telegram", closing: "answered by you in Telegram", notice: "Already answered in Telegram." });
    const legacy = sessionClosure("answered", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON });
    expect(registryClosure(settled("answered", "owner", "desktop"), legacy)).toMatchObject({ label: "Answered in Keryx Desktop", closing: "allowed by you in Keryx Desktop" });
    // The row alone said "settled in the session"; the record knows it was Desktop.
    const vague = sessionClosure("dropped", { status: "dropped", reason: SETTLED_BY_SESSION_REASON });
    expect(registryClosure(settled("answered", "owner", "desktop"), vague)).toMatchObject({ label: "Answered in Keryx Desktop", closing: "answered by you in Keryx Desktop" });
    expect(registryClosure(settled("answered", "assistant", "assistant-chat"))).toMatchObject({ label: "Answered in the assistant chat", closing: "answered by the assistant in the assistant chat" });
  });

  test("slice 5: an answered permission names its decision (live test 2026-12-20: Desktop allow read Answered)", () => {
    const legacy = sessionClosure("answered", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: ANSWERED_IN_DESKTOP_REASON });
    expect(registryClosure(settled("answered", "owner", "desktop", undefined, "allow"), legacy)).toEqual({
      label: "Allowed in Keryx Desktop",
      closing: "allowed by you in Keryx Desktop",
      notice: "Already allowed in Keryx Desktop.",
    });
    expect(registryClosure(settled("answered", "owner", "desktop", undefined, "deny"))).toEqual({
      label: "Denied in Keryx Desktop",
      closing: "denied by you in Keryx Desktop",
      notice: "Already denied in Keryx Desktop.",
    });
    expect(registryClosure(settled("answered", "owner", "telegram", undefined, "deny"))).toMatchObject({ label: "Denied in Telegram" });
    expect(registryClosure(settled("answered", "owner", "hub", undefined, "allow"))).toMatchObject({ label: "Allowed in the Hub" });
    // A row that said "allowed" never labels a record that denied: the record's own words stand.
    expect(registryClosure(settled("answered", "owner", "desktop", undefined, "deny"), legacy)).toMatchObject({ label: "Denied in Keryx Desktop", closing: "denied by you in Keryx Desktop" });
    expect(lateAnswerNotice(settled("answered", "owner", "desktop", undefined, "deny"))).toBe("Already denied in Keryx Desktop (10:01 UTC). Your answer was not delivered.");
    // A record from before slice 5 (no decision) keeps the slice-3 words.
    expect(registryClosure(settled("answered", "owner", "desktop"))).toMatchObject({ label: "Answered in Keryx Desktop" });
  });

  test("a question never takes a decision word, even if one was recorded", () => {
    const { registry } = RequestRegistry.load(memoryRequestStore(), { now: AT });
    const record = registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "question", question: { text: "Which?", options: [] } });
    const result = registry.settle(record.id, "answered", { by: "owner", where: "telegram", decision: "allow" });
    if (!result.ok) throw new Error("test setup");
    expect(registryClosure(result.record)).toMatchObject({ label: "Answered in Telegram" });
  });

  test("closed without an answer, expired, and an open record (no closing yet)", () => {
    expect(registryClosure(settled("withdrawn", "owner", "desktop", "declined or dismissed in Desktop"))).toMatchObject({ label: "Closed without an answer", closing: "closed in Keryx Desktop without an answer" });
    expect(registryClosure(settled("withdrawn", "keryx", "keryx", "the turn was cancelled"))).toMatchObject({ label: "Closed without an answer", closing: "the turn was cancelled" });
    expect(registryClosure(settled("expired", "keryx", "deadline", "the decision wait timed out"))).toEqual({ label: "Expired", closing: "the decision wait timed out", notice: "This request has expired." });
    const { registry } = RequestRegistry.load(memoryRequestStore());
    expect(registryClosure(registry.open({ source: { kind: "relay", sessionId: "s" }, kind: "permission" }))).toBeUndefined();
  });

  test("the assistant chat's own question answered on its Desktop card is answered in the assistant chat", () => {
    const { registry } = RequestRegistry.load(memoryRequestStore(), { now: AT });
    const record = registry.open({ source: { kind: "assistant-chat", sessionId: "c1" }, kind: "question", question: { text: "Which?", options: [] } });
    const result = registry.settle(record.id, "answered", { by: "owner", where: "desktop" });
    if (!result.ok) throw new Error("test setup");
    expect(registryClosure(result.record)).toMatchObject({ label: "Answered in the assistant chat", closing: "answered by you in the assistant chat" });
    expect(lateAnswerNotice(result.record)).toBe("Already answered in the assistant chat (10:01 UTC). Your answer was not delivered.");
  });

  test("a late press is told the state, the place and the time", () => {
    expect(lateAnswerNotice(settled("answered", "owner", "desktop"))).toBe("Already answered in Keryx Desktop (10:01 UTC). Your answer was not delivered.");
    expect(lateAnswerNotice(settled("expired", "keryx", "deadline"))).toBe("Already expired at its deadline (10:01 UTC). Your answer was not delivered.");
    expect(lateAnswerNotice(settled("withdrawn", "keryx", "restart"))).toBe("Already withdrawn on a restart (10:01 UTC). Your answer was not delivered.");
  });

  test("a record still open just after its row closed is waited for; past the grace, or unlinked, the row's words stand", () => {
    const store = memoryRequestStore();
    const { registry } = RequestRegistry.load(store);
    const open = registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "permission" });
    const legacy = sessionClosure("dropped", { status: "dropped", reason: SETTLED_BY_SESSION_REASON });
    const resolution = { status: "dropped" as const, reason: SETTLED_BY_SESSION_REASON, at: new Date(T0).toISOString() };
    expect(linkedClosure({ registryId: open.id }, resolution, legacy, { store, now: T0 + 1_000 })).toEqual({ kind: "wait" });
    expect(linkedClosure({ registryId: open.id }, resolution, legacy, { store, now: T0 + REGISTRY_SETTLE_GRACE_MS })).toBeUndefined();
    expect(linkedClosure({}, resolution, legacy, { store, now: T0 })).toBeUndefined();
    registry.settle(open.id, "answered", { by: "owner", where: "hub" });
    expect(linkedClosure({ registryId: open.id }, resolution, legacy, { store, now: T0 })).toMatchObject({ kind: "settled", closure: { label: "Answered in the Hub" } });
  });
});

describe("a row's registry id", () => {
  test("is checked for shape, and the broker's secret gate does not read the keryx-minted UUID", () => {
    expect(requestProblems(request("r1", { registryId: "0f5c2d4e-1111-4222-8333-123456789012" }))).toEqual([]);
    expect(requestProblems(request("r1", { registryId: "has space" }))).toContain("registryId is not a registry id");
    const dir = makeDir("registry-id");
    try {
      // Digit runs that read as a phone number elsewhere in the row would be refused; in the id they are not read.
      expect(submitRequest(request("r1", { registryId: "5550123456-4222-8333-0000-123456789012" }), dir)).toEqual({ ok: true });
      expect(submitRequest(request("r2", { reason: "call 5550123456 now" }), dir)).toEqual({ ok: false, reason: "secret-in-request" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a press on a pending row whose record was settled elsewhere", () => {
  let dir: string;
  let api: FakeBotApi;
  beforeEach(() => {
    dir = makeDir("registry-press");
    api = new FakeBotApi();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("is refused naming the state and place, writes nothing, and the card takes the record's words", async () => {
    const { registry } = RequestRegistry.load(fileRequestStore(dir), { now: AT });
    const record = registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "permission", permission: { title: "read" } });
    const { messageId } = await post(api, dir, "r1", { registryId: record.id });
    // The session settled the record in Desktop and has not closed the row yet.
    registry.settle(record.id, "answered", { by: "owner", where: "desktop" });

    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 31_000 });
    await handler.handle([press(api, "allow", "r1", { messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Already answered in Keryx Desktop (10:01 UTC). Your answer was not delivered.");
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(api.message(messageId)?.text).toContain("Answered in Keryx Desktop");
    expect(api.message(messageId)?.inlineKeyboard).toBeUndefined();
  });

  test("an unlinked row is answered as before", async () => {
    const { messageId } = await post(api, dir, "r1");
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 31_000 });
    await handler.handle([press(api, "allow", "r1", { messageId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Allowed.");
  });
});

describe("slice 5: a press that wins the row while its record is still open", () => {
  let dir: string;
  let api: FakeBotApi;
  beforeEach(() => {
    dir = makeDir("registry-late-press");
    api = new FakeBotApi();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function pressedWhileOpen() {
    const { registry } = RequestRegistry.load(fileRequestStore(dir), { now: AT });
    const record = registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "permission", permission: { title: "read" } });
    const { messageId } = await post(api, dir, "r1", { registryId: record.id });
    const events: string[] = [];
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 31_000, onEvent: (kind: string) => events.push(kind) } as Parameters<typeof createCallbackHandler>[0]);
    await handler.handle([press(api, "allow", "r1", { messageId })]);
    // The press won the broker row: the card reads Allowed for now.
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Allowed.");
    expect(api.message(messageId)?.text).toContain("Allowed");
    return { registry, record, messageId, handler, events };
  }

  test("the session settled the record with a Desktop deny it heard first: the next sweep puts the deny on the card", async () => {
    const { registry, record, messageId, handler } = await pressedWhileOpen();
    registry.settle(record.id, "answered", { by: "owner", where: "desktop", decision: "deny" });
    await handler.sweep();
    const text = api.message(messageId)?.text ?? "";
    expect(text).toContain("❌ <b>Denied in Keryx Desktop</b>");
    expect(text).not.toContain("✅");
    // Judged once: a later sweep does not edit it again.
    const edits = api.calls.filter((call) => call.method === "editMessageText").length;
    await handler.sweep();
    expect(api.calls.filter((call) => call.method === "editMessageText").length).toBe(edits);
  });

  test("the session's turn was cancelled first: the card says the request closed without an answer", async () => {
    const { registry, record, messageId, handler } = await pressedWhileOpen();
    registry.settle(record.id, "withdrawn", { by: "keryx", where: "keryx", reason: "the turn was cancelled" });
    await handler.sweep();
    expect(api.message(messageId)?.text).toContain("Closed without an answer");
  });

  test("the record took the press: the card keeps Allowed and is not edited again", async () => {
    const { registry, record, messageId, handler } = await pressedWhileOpen();
    const before = api.message(messageId)?.text;
    registry.settle(record.id, "answered", { by: "owner", where: "telegram", decision: "allow" });
    await handler.sweep();
    expect(api.message(messageId)?.text).toBe(before);
  });
});

describe("a followed registry", () => {
  test("a linked record is read from the registry after a refresh, so a settle written since the last read is seen", () => {
    const store = memoryRequestStore();
    const session = RequestRegistry.load(store, { owner: "1/session" }).registry;
    const { id } = session.open({ source: { kind: "project-session", sessionId: "s", clientRequestId: "acp-agent-1" }, kind: "permission", permission: { title: "Run" } });
    // The daemon's copy, loaded once; it is not following, so only the refresh on read can bring the settle in.
    const daemon = RequestRegistry.load(store, { owner: "2/daemon" }).registry;
    expect(linkedRecord({ registryId: id }, undefined, undefined, daemon)?.state).toBe("open");
    session.settle(id, "answered", { by: "owner", where: "desktop", decision: "deny" });
    expect(linkedRecord({ registryId: id }, undefined, undefined, daemon)?.history.at(-1)).toMatchObject({ to: "answered", where: "desktop", decision: "deny" });
    expect(linkedRecord({}, undefined, undefined, daemon)).toBeUndefined();
  });
});
