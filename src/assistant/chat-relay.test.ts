// Flow 541 T8 (R22, AC5, AC6): the assistant chat session's approvals are relayed to the assistant's own
// Telegram topic. The relay row carries asker `assistant-chat`; the assistant posts it verbatim with no
// model call and never answers it, whatever the rights file says. With the process stopped or Telegram not
// configured the relay says nothing at once and only the chat card decides. An answer given in the chat
// closes the row once and the Telegram message then shows the answered state; a later press is ignored.
//
// Everything runs in-process against the FakeBotApi: no network, no model.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createAssistantSeam, assistantSeamOptionsFor, raceWithAssistant } from "../acp/assistant-leg";
import type { AcpClientRequestOutcome } from "../acp/client-requests";
import { raceProjectedApproval } from "../acp/telegram-approval";
import type { ProposeInput, ProposeResult } from "./model-tier";
import { FakeBotApi } from "../remote/fake-bot-api";
import { createAssistantProvider, decidedBeforeModel } from "./answer-provider";
import { listPending, requestStatus, resolveRequest, submitRequest } from "./broker";
import { createCallbackHandler } from "./callbacks";
import { classifyRequest } from "./classifier";
import { escalatePending, readEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { assistantInboxDir, assistantPidPath, assistantRightsPath, ensureAssistantDir } from "./paths";
import { assistantRelayAvailable } from "./process";
import { defaultRights, loadRights, type Rights } from "./rights";
import { saveAssistantBotToken, saveAssistantTelegramConfig } from "./telegram-config";
import { makeDir, press, request, TELEGRAM } from "./telegram.test-helpers";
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
  test("the assistant profile gets the relay seam without KERYX_ASSISTANT; the shell profile does not", () => {
    expect(assistantSeamOptionsFor("assistant", { env: {}, dir }).asker).toBe("assistant-chat");
    expect(createAssistantSeam(assistantSeamOptionsFor("assistant", { env: {}, dir }))).toBeDefined();
    expect(createAssistantSeam(assistantSeamOptionsFor("shell", { env: {}, dir }))).toBeUndefined();
    expect(assistantSeamOptionsFor("shell", { env: {}, dir }).asker).toBeUndefined();
  });
});

describe("AC5: relayed to the assistant topic without a model call, never answered", () => {
  test("the chat approval is written to the inbox with asker assistant-chat and the floor class self-request", async () => {
    const desktop = pendingDesktop();
    const result = raceApproval(relaySeam(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row).toMatchObject({ asker: "assistant-chat", class: "self-request", tool: "shell_exec", args: "bun test src/assistant", sessionId: "chat1", project: WORKSPACE });
    // R9: the row carries the request fields only, nothing of the agent's reasoning.
    expect(Object.keys(row).sort()).toEqual(["args", "asker", "class", "id", "kind", "project", "raisedAt", "reason", "sessionId", "sessionName", "sessionStateRef", "tool"]);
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
    const text = api.sent[0]?.text ?? "";
    expect(text).toContain("<b>Class</b>: self-request");
    expect(text).toContain("<b>Suggested answer</b>: none.");
    expect(text).toContain("<pre>bun test src/assistant</pre>");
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

  test("process running but Telegram not configured: unavailable as well", () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantPidPath(dir), `${process.pid}\n`, { mode: 0o600 });
    expect(assistantRelayAvailable(dir)).toBe(false);
    expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds] }, dir)).toEqual({ ok: true });
    expect(saveAssistantBotToken("123456789:fake_test_token_value_only_here", dir)).toEqual({ ok: true });
    expect(assistantRelayAvailable(dir)).toBe(true);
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
    expect(shown?.text).toContain("<b>Answered</b>: answered in the assistant chat");
    expect(shown?.inlineKeyboard ?? []).toEqual([]);
    expect(readEscalation(row.id, dir)?.closedAt).toBeDefined();
    const editsAfterSweep = api.edits.length;
    expect((await handler.sweep()).settledInChat).toEqual([]);

    // A later press is ignored: nothing is written, and the message keeps its answered state.
    await handler.handle([press(api, "allow", row.id, { messageId: record.messageId })]);
    expect(api.answeredCallbacks.at(-1)?.text).toBe("Already answered in the chat.");
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
    expect(api.edits.length).toBe(editsAfterSweep);
    expect(api.message(record.messageId)?.text).toContain("<b>Answered</b>: answered in the assistant chat");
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
    const offered = (api.sent[0]?.inlineKeyboard ?? []).flat().map((button) => button.callback_data.split(":")[1]);
    expect(offered).not.toContain("allow");
    desktop.resolve({ kind: "result", result: { answer: "b" } } as unknown as AcpClientRequestOutcome);
    expect((await raced).from).toBe("desktop");
    const closed = await waitFor(() => {
      const status = requestStatus(row.id, dir);
      return status.ok && status.status !== "pending" ? status : undefined;
    });
    expect(closed).toMatchObject({ status: "dropped", resolution: { reason: "answered-in-chat" } });
  });

  test("a chat card that is cancelled, not answered, closes the row as settled by the session", async () => {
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
    expect(closed).toMatchObject({ status: "dropped", resolution: { reason: "settled-by-session" } });
    const swept = await createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS }).sweep();
    expect(swept.settledInChat).toEqual([row.id]);
    expect(api.message(record.messageId)?.text).toContain("<b>Closed</b>");
    expect(api.message(record.messageId)?.inlineKeyboard ?? []).toEqual([]);
    expect(allowOrDenyRecorded()).toEqual([]);
  });
});
