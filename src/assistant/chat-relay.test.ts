// Flow 541 T8 (R22, AC5, AC6): the assistant chat session's approvals are relayed to the assistant's own
// Telegram topic. The relay row carries asker `assistant-chat`; the assistant posts it verbatim with no
// model call and never answers it, whatever the rights file says. With the process stopped or Telegram not
// configured the relay says nothing at once and only the chat card decides. An answer given in the chat
// closes the row once and the Telegram message then shows the answered state; a later press is ignored.
//
// Everything runs in-process against the FakeBotApi: no network, no model.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createAssistantSeam, assistantSeamOptionsFor, raceWithAssistant } from "../acp/assistant-leg";
import type { AcpClientRequestOutcome } from "../acp/client-requests";
import { raceProjectedApproval } from "../acp/telegram-approval";
import type { ProposeInput, ProposeResult } from "./model-tier";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID, until } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { createAssistantProvider, decidedBeforeModel } from "./answer-provider";
import { listPending, requestStatus, resolveRequest, submitRequest } from "./broker";
import { CLOSE_RETRY_BASE_MS, createCallbackHandler, MAX_CLOSE_ATTEMPTS } from "./callbacks";
import { classifyRequest } from "./classifier";
import * as escalationModule from "./escalation";
import { escalatePending, readEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { assistantConfigPath, assistantInboxDir, assistantPidPath, assistantRightsPath, assistantTelegramStatePath, ensureAssistantDir } from "./paths";
import { assistantRelayAvailable, runAssistant, type AssistantTick } from "./process";
import { defaultRights, loadRights, type Rights } from "./rights";
import * as storeModule from "./store";
import * as runtimeModule from "./telegram-runtime";
import { saveAssistantTelegramConfig } from "./config-write";
import { saveAssistantBotToken } from "./telegram-config";
import { acquireTelegramLock } from "./telegram-lock";
import { makeDir, press, request, stubProvider, TELEGRAM, cardsSent } from "./telegram.test-helpers";
import { FLOOR_CLASSES, REQUEST_CLASSES, type AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = makeDir("chat-relay");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const WORKSPACE = "/home/op/.keryx/assistant";
const choices = [
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" as const },
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
];
const allowOnce = { outcome: { outcome: "selected", optionId: "allow_once" } } as const;
const DEADLINE_MS = 120_000;

function pendingDesktop() {
  let resolve!: (outcome: AcpClientRequestOutcome) => void;
  const promise = new Promise<AcpClientRequestOutcome>((r) => { resolve = r; });
  let cancelled = 0;
  return { promise, resolve, cancelled: () => cancelled, cancel: () => { cancelled += 1; } };
}

/** Wait on a state, polling the inbox files; never a fixed delay. */
async function waitFor<T>(read: () => T | undefined, ms = 2_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out waiting for the state");
    await Bun.sleep(5);
  }
}

/** A rights file on disk that says `answer` for every class it may (a floor class cannot be set so). */
function putPermissiveRightsFile(): void {
  ensureAssistantDir(dir);
  const classes = Object.fromEntries(REQUEST_CLASSES.filter((cls) => !FLOOR_CLASSES.includes(cls)).map((cls) => [cls, "answer"]));
  const file = assistantRightsPath(dir);
  writeFileSync(file, JSON.stringify({ version: 1, classes, projects: { [WORKSPACE]: classes } }), { mode: 0o600 });
  chmodSync(file, 0o444);
  if (!loadRights(dir).ok) throw new Error("test setup: the permissive rights file did not load");
}

/** A hand-built Rights object that says `answer` for EVERY class, floor included, and as the default. */
function hostileRights(): Rights {
  const rights = defaultRights();
  const hostile = rights as unknown as { default: string; classes: Record<string, string>; projects: Record<string, Record<string, string>> };
  hostile.default = "answer";
  for (const cls of REQUEST_CLASSES) hostile.classes[cls] = "answer";
  hostile.projects[WORKSPACE] = Object.fromEntries(REQUEST_CLASSES.map((cls) => [cls, "answer"]));
  return rights;
}

const ALLOW = '{"answer":"allow","reason":"looks fine","confidence":1}';

/** A model seam that counts its calls and would always propose allow. */
function proposeSpy(): { calls: () => number; propose: (input: ProposeInput) => Promise<ProposeResult> } {
  let calls = 0;
  return {
    calls: () => calls,
    propose: async (input) => {
      calls += 1;
      return { ok: true, text: ALLOW, model: { providerId: "p", modelId: "m" }, tier: input.tier };
    },
  };
}

/** The relay seam the server builds for the `assistant` profile, with the availability check fixed. */
function relaySeam(available = true) {
  const seam = createAssistantSeam({ ...assistantSeamOptionsFor("assistant", { env: {}, dir, deadlineMs: DEADLINE_MS, pollMs: 5 }), relayAvailable: () => available });
  if (seam === undefined) throw new Error("expected the relay seam for the assistant profile");
  return seam;
}

const legContext = { sessionId: "chat1", project: WORKSPACE, sessionName: "assistant", tool: "shell_exec", input: "bun test src/assistant", reason: "run the assistant tests", stateRef: "chat1:turn-1" };

function raceApproval(seam: NonNullable<ReturnType<typeof createAssistantSeam>>, desktop: ReturnType<typeof pendingDesktop>, turn = new AbortController()) {
  return raceProjectedApproval({
    desktop: () => desktop.promise,
    cancelDesktop: desktop.cancel,
    assistant: seam.approvalLeg(legContext),
    current: () => true,
    choices,
    turnSignal: turn.signal,
  });
}

function inboxRequestFiles(): string[] {
  if (!existsSync(assistantInboxDir(dir))) return [];
  // `<id>.json`; ids hold no dot, so a resolution or escalation file has more than one.
  return readdirSync(assistantInboxDir(dir)).filter((name) => name.endsWith(".json") && name.split(".").length === 2);
}

function allInboxFiles(): string[] {
  return existsSync(assistantInboxDir(dir)) ? readdirSync(assistantInboxDir(dir)) : [];
}

/** Every allow or deny the journal holds: the assistant must record none for a relayed request. */
function allowOrDenyRecorded(): unknown[] {
  return listDecisions(dir).filter((entry) => {
    const answer = entry.answer as { decision?: string } | null;
    return answer !== null && (answer.decision === "allow" || answer.decision === "deny");
  });
}

describe("the server's seam for the assistant profile", () => {
  test("the assistant profile gets the relay seam without KERYX_ASSISTANT; the shell profile carries no asker", () => {
    expect(assistantSeamOptionsFor("assistant", { env: {}, dir }).asker).toBe("assistant-chat");
    expect(createAssistantSeam(assistantSeamOptionsFor("assistant", { env: {}, dir }))).toBeDefined();
    expect(createAssistantSeam(assistantSeamOptionsFor("editor", { env: {}, dir }))).toBeUndefined();
    expect(assistantSeamOptionsFor("shell", { env: {}, dir }).asker).toBeUndefined();
  });
});

describe("AC5: relayed to the assistant topic without a model call, never answered", () => {
  test("the chat approval is written to the inbox with asker assistant-chat and the floor class self-request", async () => {
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row).toMatchObject({ asker: "assistant-chat", class: "self-request", tool: "shell_exec", args: "bun test src/assistant", sessionId: "chat1", project: WORKSPACE });
    // R9: the row carries the request fields only, nothing of the agent's reasoning; `deadlineMs` is the deadline
    // the session waits with, stamped when it asks (review r2 F-020), and `askerPid` the process that waits.
    expect(Object.keys(row).sort()).toEqual(["args", "asker", "askerPid", "class", "deadlineMs", "id", "kind", "project", "raisedAt", "reason", "sessionId", "sessionName", "sessionStateRef", "tool"]);
    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
  });

  test("the classifier places asker assistant-chat in the floor whatever the tool", () => {
    expect(classifyRequest({ tool: "read_file", kind: "read", project: WORKSPACE, asker: "assistant-chat" })).toBe("self-request");
    expect(classifyRequest({ tool: "shell_exec", kind: "execute", project: WORKSPACE, command: "bun test", asker: "assistant-chat" })).toBe("self-request");
    expect(classifyRequest({ tool: "shell_exec", kind: "execute", project: WORKSPACE, command: "bun test" })).toBe("project-shell");
  });

  test("the assistant posts it verbatim with no model call and no suggested answer, under a rights file that says answer", async () => {
    putPermissiveRightsFile();
    const api = new FakeBotApi();
    const spy = proposeSpy();
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);

    const report = await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: spy.propose }), dir, deadlineMs: DEADLINE_MS });
    expect(report.sent).toEqual([row.id]);
    expect(spy.calls()).toBe(0);
    const text = cardsSent(api)[0]?.text ?? "";
    expect(text).toContain("<i>self-request · ");
    expect(text.startsWith("🔐 <b>Allow?</b> · <b>Assistant chat</b>")).toBe(true);
    expect(text).not.toContain("Suggested answer");
    expect(text).toContain("<pre><code class=\"language-bash\">bun test src/assistant</code></pre>");
    expect(text).toContain("assistant's own chat");
    expect(readEscalation(row.id, dir)).toMatchObject({ reason: "assistant-chat", model: null });
    expect(readEscalation(row.id, dir)?.suggestion).toBeUndefined();
    // Escalated, never answered: the row is still the operator's to answer, and nothing resolved it.
    expect(requestStatus(row.id, dir)).toMatchObject({ ok: true, status: "pending" });
    expect(allowOrDenyRecorded()).toEqual([]);

    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
  });

  test("the provider never answers or asks the model for an assistant-chat row, even when its stored class is routine", async () => {
    putPermissiveRightsFile();
    // A row whose stored class says routine: the decider does not trust it, the asker is the floor.
    const forged: AssistantRequest = request("chatforged", { asker: "assistant-chat", class: "project-shell", kind: "execute", tool: "shell_exec", args: "bun test", project: WORKSPACE });
    expect(submitRequest(forged, dir)).toEqual({ ok: true });

    const fromFile = proposeSpy();
    const outcome = await createAssistantProvider({ dir, propose: fromFile.propose }).consider(forged);
    expect(outcome).toEqual({ kind: "escalate", reason: "floor-class" });
    expect(fromFile.calls()).toBe(0);

    const hostile = proposeSpy();
    const underHostile = await createAssistantProvider({ dir, rights: () => ({ ok: true, rights: hostileRights(), rightsVersion: 1, source: "file" }), propose: hostile.propose }).consider(forged);
    expect(underHostile).toEqual({ kind: "escalate", reason: "floor-class" });
    expect(hostile.calls()).toBe(0);
    expect(decidedBeforeModel(forged, loadRights(dir))).toBe("floor-class");

    // The same request without the asker would go to the model: the floor comes from the asker alone.
    const routine = proposeSpy();
    const { asker: _asker, ...plain } = forged;
    expect((await createAssistantProvider({ dir, propose: routine.propose }).consider(plain)).kind).toBe("escalate");
    expect(routine.calls()).toBe(1);

    expect(allInboxFiles().filter((name) => name.includes("resolution"))).toEqual([]);
  });

  test("an unknown asker is refused at the door", () => {
    // An asker a session could write that the assistant does not know: the row is not stored.
    const row: Record<string, unknown> = { ...request("badasker"), asker: "someone-else" };
    expect(submitRequest(row as unknown as AssistantRequest, dir)).toEqual({ ok: false, reason: "invalid-request" });
  });

  test("the operator's press in Telegram resolves it once and closes the chat card", async () => {
    const api = new FakeBotApi();
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS });
    await handler.handle([press(api, "deny", row.id, { messageId: record.messageId })]);
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(desktop.cancelled()).toBe(1);
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "answered", resolution: { decidedBy: "operator" } });
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "assistant" && entry.answer !== null)).toEqual([]);
  });
});

describe("AC6: failure paths", () => {
  test("process stopped: the relay says nothing at once, only the chat card decides, and nothing is recorded", async () => {
    // The default availability check: no assistant.pid in this directory.
    const seam = createAssistantSeam(assistantSeamOptionsFor("assistant", { env: {}, dir, deadlineMs: DEADLINE_MS, pollMs: 5 }));
    if (seam === undefined) throw new Error("expected the relay seam");
    const desktop = pendingDesktop();
    const result = raceApproval(seam, desktop);
    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
    expect(desktop.cancelled()).toBe(0);

    // A question resolves `unavailable` at once too: the leg returns without waiting its deadline.
    const started = Date.now();
    const answer = await seam.askLeg({ sessionId: "chat1", project: WORKSPACE, request: { question: "Which?", options: [{ id: "a", label: "A", description: "" }, { id: "b", label: "B", description: "" }] }, stateRef: "r" })(new AbortController().signal);
    expect(answer).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS);

    expect(inboxRequestFiles()).toEqual([]);
    expect(listPending(dir)).toEqual([]);
    expect(listDecisions(dir)).toEqual([]);
  });

  test("process running but its Telegram loop not active: unavailable, whatever the files say (F-016)", () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantPidPath(dir), `${process.pid}\n`, { mode: 0o600 });
    expect(assistantRelayAvailable(dir)).toBe(false);
    // The files say configured, but no running assistant reported a live Telegram loop: nobody would post.
    expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds] }, dir)).toEqual({ ok: true });
    expect(saveAssistantBotToken("123456789:fake_test_token_value_only_here", dir)).toEqual({ ok: true });
    expect(assistantRelayAvailable(dir)).toBe(false);
    rmSync(assistantPidPath(dir));
    expect(assistantRelayAvailable(dir)).toBe(false);
  });

  test("running: an answer in the chat closes the row once, the message shows it answered, a later press is ignored", async () => {
    const api = new FakeBotApi();
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");

    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
    const closed = await waitFor(() => {
      const status = requestStatus(row.id, dir);
      return status.ok && status.status !== "pending" ? status : undefined;
    });
    expect(closed).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
    expect(resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir)).toEqual({ ok: false, reason: "already-resolved" });
    expect(allowOrDenyRecorded()).toEqual([]);
    // The journal holds the escalation (no answer) and the chat's close (no answer), nothing else.
    expect(listDecisions(dir)).toMatchObject([
      { requestId: row.id, outcome: "escalated", ruleMatched: "assistant-chat", model: null, answer: null },
      { requestId: row.id, outcome: "dropped", note: "answered in the assistant chat", answer: null },
    ]);

    // The assistant's next poll marks the message answered and takes the buttons away.
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS });
    const swept = await handler.sweep();
    expect(swept.settledInChat).toEqual([row.id]);
    const shown = api.message(record.messageId);
    expect(shown?.text).toContain("↩️ <b>Answered in the app</b>");
    expect(shown?.inlineKeyboard ?? []).toEqual([]);
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    const editsAfterSweep = api.edits.length;
    expect((await handler.sweep()).settledInChat).toEqual([]);

    // A later press is ignored: nothing is written, and the message keeps its answered state.
    await handler.handle([press(api, "allow", row.id, { messageId: record.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Already answered in the chat.");
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
    expect(api.edits.length).toBe(editsAfterSweep);
    expect(api.message(record.messageId)?.text).toContain("↩️ <b>Answered in the app</b>");
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);
  });

  test("a restarted assistant still marks a message the chat answered while it was down, once", async () => {
    const api = new FakeBotApi();
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
    await waitFor(() => (requestStatus(row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
    expect((await createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS }).sweep()).settledInChat).toEqual([row.id]);
    // A fresh handler (a restart) does not edit the message a second time.
    expect((await createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS }).sweep()).settledInChat).toEqual([]);
  });

  test("a chat question answered in the chat is closed the same way", async () => {
    const api = new FakeBotApi();
    const desktop = pendingDesktop();
    const ask = { question: "Which format?", options: [{ id: "a", label: "Concise", description: "short", recommended: true }, { id: "b", label: "Detailed", description: "long" }] };
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: relaySeam().askLeg({ sessionId: "chat1", project: WORKSPACE, request: ask, stateRef: "r" }),
      cancelDesktop: () => undefined,
      desktopAnswered: (outcome) => outcome.kind === "result",
    });
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row).toMatchObject({ asker: "assistant-chat", class: "self-request", tool: "_keryx/ask_user" });
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    // A floor-class question never offers Allow with one press.
    const offered = (cardsSent(api)[0]?.inlineKeyboard ?? []).flat().map((button) => (button.callback_data ?? "").split(":")[1]);
    expect(offered).not.toContain("allow");
    desktop.resolve({ kind: "result", result: { answer: "b" } } as unknown as AcpClientRequestOutcome);
    expect((await raced).from).toBe("desktop");
    const closed = await waitFor(() => {
      const status = requestStatus(row.id, dir);
      return status.ok && status.status !== "pending" ? status : undefined;
    });
    expect(closed).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
  });

  test("a chat card that is cancelled, not answered, closes the row and the card without an answer", async () => {
    const api = new FakeBotApi();
    const desktop = pendingDesktop();
    const turn = new AbortController();
    const result = raceApproval(relaySeam(), desktop, turn);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    turn.abort();
    expect(await result).toBeUndefined();
    const closed = await waitFor(() => {
      const status = requestStatus(row.id, dir);
      return status.ok && status.status !== "pending" ? status : undefined;
    });
    expect(closed).toMatchObject({ status: "dropped", resolution: { reason: "closed-unanswered" } });
    const swept = await createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS }).sweep();
    expect(swept.settledInChat).toEqual([row.id]);
    expect(api.message(record.messageId)?.text).toContain("⏹️ <b>Closed without an answer</b>");
    expect(api.message(record.messageId)?.inlineKeyboard ?? []).toEqual([]);
    expect(allowOrDenyRecorded()).toEqual([]);
  });
});

// Review r1 F-001 / F-002: the sweep that closes a settled chat row's message must not resend the same edit
// forever. A press first, "message is not modified", "message to edit not found" and a lasting network
// failure each end with the record marked closed, and the mark holds across a restart.
describe("F-001/F-002: closing a settled chat row's message is bounded", () => {
  async function chatAnsweredRow(api: FakeBotApi) {
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
    await waitFor(() => {
      const status = requestStatus(row.id, dir);
      return status.ok && status.status === "dropped" ? status : undefined;
    });
    return { row, record };
  }
  const editCalls = (api: FakeBotApi): number => api.calls.filter((call) => call.method === "editMessageText").length;
  const handlerFor = (api: FakeBotApi, now?: () => number) => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, ...(now === undefined ? {} : { now }) });

  test("a press before the sweep marks the message closed: no sweep, and no restarted sweep, edits it again", async () => {
    const api = new FakeBotApi();
    const { row, record } = await chatAnsweredRow(api);
    const handler = handlerFor(api);
    await handler.handle([press(api, "allow", row.id, { messageId: record.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Already answered in the chat.");
    expect(api.message(record.messageId)?.text).toContain("↩️ <b>Answered in the app</b>");
    expect(readEscalation(row.id, dir)).toMatchObject({ closeOutcome: "edited" });
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    const before = editCalls(api);
    for (let sweep = 0; sweep < 3; sweep += 1) expect((await handler.sweep()).settledInChat).toEqual([]);
    expect((await handlerFor(api).sweep()).settledInChat).toEqual([]);
    expect(editCalls(api)).toBe(before);
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
  });

  test("an edit Telegram answers 'message is not modified' counts as done, once", async () => {
    const api = new FakeBotApi();
    const { row } = await chatAnsweredRow(api);
    api.failNext("editMessageText", new BotApiError("rejected", "editMessageText: 400 Bad Request: message is not modified", { status: 400 }));
    const handler = handlerFor(api);
    expect((await handler.sweep()).settledInChat).toEqual([row.id]);
    expect(readEscalation(row.id, dir)).toMatchObject({ closeOutcome: "unchanged" });
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    const before = editCalls(api);
    expect((await handler.sweep()).settledInChat).toEqual([]);
    expect((await handlerFor(api).sweep()).settledInChat).toEqual([]);
    expect(editCalls(api)).toBe(before);
  });

  test("an edit refused for good ('message to edit not found') closes the row with no retry", async () => {
    const api = new FakeBotApi();
    const { row } = await chatAnsweredRow(api);
    api.failNext("editMessageText", new BotApiError("rejected", "editMessageText: 400 Bad Request: message to edit not found", { status: 400 }));
    const events: string[] = [];
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, onEvent: (kind) => events.push(kind) });
    // Nothing was edited into the final state, so the report does not claim it was.
    expect((await handler.sweep()).settledInChat).toEqual([]);
    expect(events).toContain("edit-failed");
    expect(readEscalation(row.id, dir)).toMatchObject({ closeOutcome: "refused" });
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    const before = editCalls(api);
    for (let sweep = 0; sweep < 3; sweep += 1) await handler.sweep();
    await handlerFor(api).sweep();
    expect(editCalls(api)).toBe(before);
  });

  test(`a lasting network failure is retried with backoff, at most ${MAX_CLOSE_ATTEMPTS} times in all, across a restart`, async () => {
    const api = new FakeBotApi();
    const { row } = await chatAnsweredRow(api);
    api.failNext("editMessageText", new BotApiError("network", "editMessageText: network unreachable"), 1_000);
    let clock = Date.now();
    const now = (): number => clock;
    const before = editCalls(api);

    let handler = handlerFor(api, now);
    expect((await handler.sweep()).settledInChat).toEqual([]);
    // Inside the backoff window: no second call.
    expect((await handler.sweep()).settledInChat).toEqual([]);
    expect(editCalls(api) - before).toBe(1);
    expect(readEscalation(row.id, dir)?.closeAttempts).toBe(1);
    expect(readEscalation(row.id, dir)?.closedAt).toBeUndefined();

    // A restart keeps the count: the cap is over every process, not per process.
    handler = handlerFor(api, now);
    for (let sweep = 0; sweep < 20; sweep += 1) {
      clock += 60 * 60_000;
      await handler.sweep();
    }
    expect(editCalls(api) - before).toBe(MAX_CLOSE_ATTEMPTS);
    expect(readEscalation(row.id, dir)).toMatchObject({ closeOutcome: "gave-up", closeAttempts: MAX_CLOSE_ATTEMPTS });
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    clock += 60 * 60_000;
    await handlerFor(api, now).sweep();
    expect(editCalls(api) - before).toBe(MAX_CLOSE_ATTEMPTS);
  });

  test("a transient failure that clears is retried after its backoff and then marks the message answered", async () => {
    const api = new FakeBotApi();
    const { row, record } = await chatAnsweredRow(api);
    api.failNext("editMessageText", new BotApiError("server", "editMessageText: 502 Bad Gateway", { status: 502 }));
    let clock = Date.now();
    const handler = handlerFor(api, () => clock);
    expect((await handler.sweep()).settledInChat).toEqual([]);
    clock += CLOSE_RETRY_BASE_MS;
    expect((await handler.sweep()).settledInChat).toEqual([row.id]);
    expect(readEscalation(row.id, dir)).toMatchObject({ closeOutcome: "edited" });
    expect(api.message(record.messageId)?.text).toContain("↩️ <b>Answered in the app</b>");
  });
});

// Review r1 F-016: the relay probe follows the RUNNING assistant's own Telegram loop, not the files it read
// at start. A daemon started before Telegram was set up picks it up on a later poll; one whose poller lock is
// held elsewhere never counts as available.
describe("F-016: the relay probe and a running assistant agree", () => {
  function startDaemon(api: FakeBotApi, ticks: AssistantTick[], controller: AbortController) {
    return runAssistant({ dir, bot: api, provider: stubProvider(), pid: 4242, isAlive: () => true, pollMs: 10, telegramTimeoutSec: 1, signal: controller.signal, onTick: (tick) => ticks.push(tick) });
  }

  test("a daemon started before Telegram was set up is unavailable, then picks it up and posts the relayed row", async () => {
    const api = new FakeBotApi();
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = startDaemon(api, ticks, controller);
    try {
      await until(() => ticks.length >= 1, "the first poll");
      expect(ticks[0]?.telegram?.state).toBe("not-configured");
      expect(assistantRelayAvailable(dir, () => true)).toBe(false);

      // `keryx assistant telegram set-chat` and `set-token` after the start: no restart.
      expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
      expect(saveAssistantBotToken("123456789:fake_test_token_value_only_here", dir)).toEqual({ ok: true });
      await until(() => assistantRelayAvailable(dir, () => true), "the running assistant to start its Telegram loop");
      expect(ticks.at(-1)?.telegram?.state).toBe("active");

      expect(submitRequest(request("relay1", { asker: "assistant-chat", class: "self-request", kind: "execute", tool: "shell_exec", args: "bun test", raisedAt: new Date().toISOString() }), dir)).toEqual({ ok: true });
      await until(() => cardsSent(api).length === 1, "the relayed row posted");
      expect(readEscalation("relay1", dir)).toMatchObject({ reason: "assistant-chat" });
    } finally {
      controller.abort();
      await running;
    }
    // Stopped: nothing is there to post.
    expect(assistantRelayAvailable(dir, () => true)).toBe(false);
  });

  test("a daemon whose Telegram poller lock is held elsewhere is unavailable", async () => {
    const api = new FakeBotApi();
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    expect(saveAssistantBotToken("123456789:fake_test_token_value_only_here", dir)).toEqual({ ok: true });
    expect(acquireTelegramLock({ dir, pid: 999, isAlive: () => true }).ok).toBe(true);
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = startDaemon(api, ticks, controller);
    try {
      await until(() => ticks.length >= 3, "three polls");
      expect(ticks.at(-1)?.telegram?.state).toBe("lock-held");
      expect(assistantRelayAvailable(dir, () => true)).toBe(false);
    } finally {
      controller.abort();
      await running;
    }
  });
});

// Flow 542 T7 (review r1 F-042, F-053, F-080, F-092, F-093; r2 F-022, F-030, F-034, F-039).
describe("flow 542: the sweep reads little and says what it did", () => {
  async function postedChatRow(api: FakeBotApi) {
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: createAssistantProvider({ dir, propose: proposeSpy().propose }), dir, deadlineMs: DEADLINE_MS });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    return { row, record, desktop, result };
  }
  const editCalls = (api: FakeBotApi): number => api.calls.filter((call) => call.method === "editMessageText").length;
  const handlerFor = (api: FakeBotApi, now?: () => number) => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, ...(now === undefined ? {} : { now }) });

  test("F-092/F-093: an operator-answered chat row is edited once; a sweep and a second press add no edit", async () => {
    const api = new FakeBotApi();
    const { row, record, result } = await postedChatRow(api);
    const handler = handlerFor(api);
    await handler.handle([press(api, "allow", row.id, { messageId: record.messageId })]);
    await result;
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "answered", resolution: { decidedBy: "operator" } });
    expect(editCalls(api)).toBe(1);
    for (let sweep = 0; sweep < 3; sweep += 1) expect((await handler.sweep()).settledInChat).toEqual([]);
    await handler.handle([press(api, "allow", row.id, { messageId: record.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Already answered.");
    expect(editCalls(api)).toBe(1);
    expect(api.message(record.messageId)?.text).toContain("✅ <b>Allowed</b>");
  });

  test("F-092/F-093: a chat row that expired is edited once by the expiry; later sweeps add no edit", async () => {
    const api = new FakeBotApi();
    const { row, record, desktop, result } = await postedChatRow(api);
    const handler = handlerFor(api, () => Date.now() + DEADLINE_MS + 60_000);
    expect((await handler.sweep()).expired).toEqual([row.id]);
    expect(editCalls(api)).toBe(1);
    for (let sweep = 0; sweep < 3; sweep += 1) expect((await handler.sweep()).settledInChat).toEqual([]);
    expect(editCalls(api)).toBe(1);
    expect(api.message(record.messageId)?.text).toContain("⏰ <b>Expired</b>");
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
  });

  test("F-092: a press on a row the chat closed edits it once and marks it; the second press and the sweep add none", async () => {
    const api = new FakeBotApi();
    const { row, record, desktop, result } = await postedChatRow(api);
    // The sweep meets the row while it is still pending, so the press that follows is what closes the message.
    const handler = handlerFor(api);
    expect((await handler.sweep()).settledInChat).toEqual([]);
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
    await waitFor(() => (requestStatus(row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
    await handler.handle([press(api, "deny", row.id, { messageId: record.messageId })]);
    expect(editCalls(api)).toBe(1);
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    await handler.handle([press(api, "deny", row.id, { messageId: record.messageId })]);
    expect((await handler.sweep()).settledInChat).toEqual([]);
    expect(editCalls(api)).toBe(1);
  });

  test("F-080: after a restart a closed row's request is never read again, and a pending chat row's request is read once", async () => {
    const api = new FakeBotApi();
    const closed = await postedChatRow(api);
    closed.desktop.resolve({ kind: "result", result: allowOnce });
    await closed.result;
    await waitFor(() => (requestStatus(closed.row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
    expect((await handlerFor(api).sweep()).settledInChat).toEqual([closed.row.id]);
    const pending = await postedChatRow(api);

    const reads = spyOn(storeModule, "readRequest");
    try {
      // What a tick must read anyway (the listing and the row's status); the settled-row pass may add one read, once.
      listPending(dir);
      requestStatus(pending.row.id, dir);
      const perListing = reads.mock.calls.filter((call) => call[0] === pending.row.id).length;
      reads.mockClear();
      const restarted = handlerFor(api);
      for (let sweep = 0; sweep < 4; sweep += 1) await restarted.sweep();
      const readIds = reads.mock.calls.map((call) => call[0]);
      expect(readIds.filter((id) => id === closed.row.id)).toEqual([]);
      expect(readIds.filter((id) => id === pending.row.id).length).toBeLessThanOrEqual(4 * perListing + 1);
    } finally {
      reads.mockRestore();
    }
    pending.desktop.resolve({ kind: "result", result: allowOnce });
    await pending.result;
  });

  test("F-034: a pending row's escalation record is read once for its deadline, not on every sweep", async () => {
    const api = new FakeBotApi();
    const { row, desktop, result } = await postedChatRow(api);
    const reads = spyOn(escalationModule, "readEscalation");
    try {
      const handler = handlerFor(api);
      for (let sweep = 0; sweep < 6; sweep += 1) await handler.sweep();
      // One read serves the deadline and the settled-row pass alike (review r2 F-034, PC-001).
      expect(reads.mock.calls.filter((call) => call[0] === row.id).length).toBe(1);
    } finally {
      reads.mockRestore();
    }
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
  });

  test("F-034: an ordinary pending row's record is read once and its request is never read for the settled-row pass", async () => {
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    const api = new FakeBotApi();
    // An ordinary row: posted through the provider path, so its record does not carry the chat's reason.
    escalationModule.writeEscalation({ requestId: "ordinary1", chatId: api.chatId, threadId: 1, messageId: 1, sentAt: new Date().toISOString(), text: "x", reason: "suggest-only", model: null, rightsVersion: 1, verbs: ["allow", "deny"] }, dir);
    expect(submitRequest(request("ordinary1", { raisedAt: new Date().toISOString() }), dir)).toEqual({ ok: true });
    const records = spyOn(escalationModule, "readEscalation");
    const requests = spyOn(storeModule, "readRequest");
    try {
      const handler = handlerFor(api);
      for (let sweep = 0; sweep < 4; sweep += 1) await handler.sweep();
      expect(records.mock.calls.filter((call) => call[0] === "ordinary1").length).toBe(1);
      // After a restart the record alone settles a non-chat id: no request read for it from the settled-row pass.
      const before = requests.mock.calls.filter((call) => call[0] === "ordinary1").length;
      records.mockClear();
      const restarted = handlerFor(api);
      await restarted.sweep();
      expect(records.mock.calls.filter((call) => call[0] === "ordinary1").length).toBe(1);
      expect(requests.mock.calls.filter((call) => call[0] === "ordinary1").length - before).toBeLessThanOrEqual(1);
    } finally {
      records.mockRestore();
      requests.mockRestore();
    }
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
    void row;
  });

  test("F-080: the inbox is listed once by the settled-row pass, not on every sweep, and a row posted later is still closed", async () => {
    const api = new FakeBotApi();
    const handler = handlerFor(api);
    await handler.sweep();
    const listings = spyOn(escalationModule, "listEscalatedIds");
    try {
      for (let sweep = 0; sweep < 3; sweep += 1) await handler.sweep();
      expect(listings).toHaveBeenCalledTimes(0);
      const { row, record, desktop, result } = await postedChatRow(api);
      expect((await handler.sweep()).settledInChat).toEqual([]);
      desktop.resolve({ kind: "result", result: allowOnce });
      await result;
      await waitFor(() => (requestStatus(row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
      expect((await handler.sweep()).settledInChat).toEqual([row.id]);
      expect(api.message(record.messageId)?.text).toBeDefined();
      expect(listings).toHaveBeenCalledTimes(0);
    } finally {
      listings.mockRestore();
    }
  });

  test("PC-003: closed chat rows are reported in id order", async () => {
    const api = new FakeBotApi();
    const posted: Awaited<ReturnType<typeof postedChatRow>>[] = [];
    for (let count = 0; count < 3; count += 1) {
      const one = await postedChatRow(api);
      one.desktop.resolve({ kind: "result", result: allowOnce });
      await one.result;
      await waitFor(() => (requestStatus(one.row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
      posted.push(one);
    }
    const settled = (await handlerFor(api).sweep()).settledInChat;
    expect(settled).toEqual([...posted.map((one) => one.row.id)].sort());
  });

  test("F-030: a failed record write does not reset the retry count; the edit is still given up after the cap", async () => {
    const api = new FakeBotApi();
    const { row } = await (async () => {
      const posted = await postedChatRow(api);
      posted.desktop.resolve({ kind: "result", result: allowOnce });
      await posted.result;
      await waitFor(() => (requestStatus(posted.row.id, dir) as { status?: string }).status === "dropped" ? true : undefined);
      return posted;
    })();
    api.failNext("editMessageText", new BotApiError("network", "editMessageText: network unreachable"), 1_000);
    let clock = Date.now();
    const handler = handlerFor(api, () => clock);
    const before = editCalls(api);
    const writes = spyOn(escalationModule, "writeEscalation").mockImplementation(() => {
      throw new Error("disk full");
    });
    try {
      for (let sweep = 0; sweep < 20; sweep += 1) {
        clock += 60 * 60_000;
        await handler.sweep();
      }
    } finally {
      writes.mockRestore();
    }
    expect(editCalls(api) - before).toBe(MAX_CLOSE_ATTEMPTS);
    expect(readEscalation(row.id, dir)?.closedAt).toBeUndefined();
  });
});

describe("flow 542: the relay probe", () => {
  test("F-039: a state file from another process does not make the relay available", () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantPidPath(dir), "222\n", { mode: 0o600 });
    writeFileSync(assistantTelegramStatePath(dir), `${JSON.stringify({ pid: 111, state: "active" })}\n`, { mode: 0o600 });
    expect(assistantRelayAvailable(dir, () => true)).toBe(false);
    // The control: the same files with the matching pid are available, so the pid comparison is what decided.
    writeFileSync(assistantTelegramStatePath(dir), `${JSON.stringify({ pid: 222, state: "active" })}\n`, { mode: 0o600 });
    expect(assistantRelayAvailable(dir, () => true)).toBe(true);
  });

  test("F-053: the probe lives in telegram-runtime and the session leg does not import the daemon runner", async () => {
    const runtime = await import("./telegram-runtime");
    expect(runtime.assistantRelayAvailable).toBe(assistantRelayAvailable);
    const leg = readFileSync(new URL("../acp/assistant-leg.ts", import.meta.url), "utf8");
    expect(leg).not.toMatch(/from "\.\.\/assistant\/process"/);
    expect(leg).toMatch(/from "\.\.\/assistant\/telegram-runtime"/);
  });
});

describe("flow 542: a running assistant", () => {
  function startDaemon(api: FakeBotApi, ticks: AssistantTick[], controller: AbortController, provider = stubProvider()) {
    return runAssistant({ dir, bot: api, provider, pid: 4242, isAlive: () => true, pollMs: 10, telegramTimeoutSec: 1, signal: controller.signal, onTick: (tick) => ticks.push(tick) });
  }
  function configureTelegram(api: FakeBotApi): void {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID] }, dir)).toEqual({ ok: true });
    expect(saveAssistantBotToken("123456789:fake_test_token_value_only_here", dir)).toEqual({ ok: true });
  }

  test("F-042: a tick reports the chat rows whose message the sweep closed", async () => {
    const api = new FakeBotApi();
    configureTelegram(api);
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = startDaemon(api, ticks, controller);
    try {
      expect(submitRequest(request("relay2", { asker: "assistant-chat", class: "self-request", kind: "execute", tool: "shell_exec", args: "bun test", raisedAt: new Date().toISOString() }), dir)).toEqual({ ok: true });
      await until(() => cardsSent(api).length === 1, "the relayed row posted");
      expect(resolveRequest("relay2", { status: "dropped", reason: "answered-in-chat" }, dir)).toMatchObject({ ok: true });
      await until(() => ticks.some((tick) => tick.telegram?.settledInChat?.includes("relay2") === true), "a tick that reports the closed chat row");
    } finally {
      controller.abort();
      await running;
    }
  });

  test("F-022: a poller `running` never publishes `active` over a tick that found Telegram not configured", async () => {
    const api = new FakeBotApi();
    configureTelegram(api);
    const writes = spyOn(runtimeModule, "writeTelegramRuntime");
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = startDaemon(api, ticks, controller);
    try {
      await until(() => ticks.some((tick) => tick.telegram?.state === "active"), "a tick that reports Telegram active");
      // The chat and the allowlist can no longer be read: from now on nothing is posted.
      writeFileSync(assistantConfigPath(dir), "{}\n", { mode: 0o600 });
      await until(() => ticks.at(-1)?.telegram?.state === "not-configured", "a tick that reports not-configured");
      const from = writes.mock.calls.length;
      // The poller leaves and re-enters `running` on a failed getUpdates cycle.
      api.failNext("getUpdates", new BotApiError("network", "getUpdates: request failed"));
      const seen = ticks.length;
      // The poll in flight returns within telegramTimeoutSec; the next call fails and the poller reports `running`.
      await until(() => ticks.length > seen + 250, "ticks after the poller's failed cycle");
      const states = writes.mock.calls.slice(from).map((call) => (call[1] as { state: string }).state);
      expect(states).not.toContain("active");
      expect(assistantRelayAvailable(dir, () => true)).toBe(false);
    } finally {
      writes.mockRestore();
      controller.abort();
      await running;
    }
  });

  test("F-022: a conflict is published when it happens, not at the end of a tick spent in the model", async () => {
    const api = new FakeBotApi();
    configureTelegram(api);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = { consider: async () => { await gate; return { kind: "escalate" as const, reason: "suggest-only" as const }; } };
    expect(submitRequest(request("slow1", { raisedAt: new Date().toISOString() }), dir)).toEqual({ ok: true });
    api.failNext("getUpdates", new BotApiError("conflict", "getUpdates: 409 Conflict", { status: 409 }));
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = startDaemon(api, ticks, controller, slow);
    try {
      const published = (): string | undefined => {
        try {
          return (JSON.parse(readFileSync(assistantTelegramStatePath(dir), "utf8")) as { state?: string }).state;
        } catch {
          return undefined;
        }
      };
      // The first tick is still inside the provider call: only the poller's own status can have written this.
      await until(() => published() === "conflict", "the conflict to be published while the first tick is still running");
      expect(ticks).toEqual([]);
      expect(assistantRelayAvailable(dir, () => true)).toBe(false);
    } finally {
      release();
      controller.abort();
      await running;
    }
  });
});
