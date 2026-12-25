// A Desktop session's approval requests and questions in its hub topic, end to end: the real ACP server and its real Telegram client,
// a real background service over loopback, and the fake Bot API in front of Telegram.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, requestStatus, resolveRequest } from "../assistant/broker";
import { approvalCallbackData, OWN_ANSWER_BUTTON_LABEL, parseApprovalCallback } from "../remote/protocol";
import type { FakeSentMessage } from "../remote/fake-bot-api";
import { makeRig, type Rig } from "../remote/remote.http.test-helpers";
import { OWNER_ID, STRANGER_ID, until } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import type { AcpServerOptions } from "./server";
import type { Frame } from "./server-harness.test-helpers";
import { removeFixtureFiles, shellHarness, textRound, toolRound, type Round } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";
import { ACP_CLIENT_METHODS } from "./protocol";

const T = 20_000;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  removeFixtureFiles();
});

const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
const isQuestion = (frame: Frame): boolean => frame.method === "_keryx/ask_user";
const buttonsOf = (message: FakeSentMessage): string[] => (message.inlineKeyboard ?? []).flat().map((button) => button.text);

async function attached(input: { rounds?: readonly Round[]; serverOptions?: Partial<AcpServerOptions> }) {
  const rig: Rig = makeRig();
  cleanups.push(() => rig.cleanup());
  await rig.startServe();
  const h = shellHarness({
    ...(input.rounds === undefined ? {} : { rounds: input.rounds }),
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    serverOptions: {
      // The client the server makes itself, without the pairing its opt-in asks for.
      telegramBindingTestOnly: { create: ({ topicName: _topicName, ...binding }) => rig.makeClient(binding) },
      ...input.serverOptions,
    },
  });
  cleanups.push(() => h.end());
  await h.initialize();
  const { sessionId } = await h.newSession();
  const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
  const { result } = await h.waitFor((frame) => frame.id === attach);
  const threadId = Number(String(result?.topicUrl).split("/").at(-1));
  const card = async (): Promise<FakeSentMessage> => {
    const find = (): FakeSentMessage | undefined => rig.api.sentTo(threadId).find((message) => message.inlineKeyboard !== undefined);
    await until(() => find() !== undefined, "a card with buttons in the topic");
    return find()!;
  };
  return {
    rig, h, sessionId, threadId, card,
    ask: () => h.waitFor(isAsk),
    question: () => h.waitFor(isQuestion),
    /** What the model was told the operator answered. */
    toldModel: (text: string): boolean => h.frames.some((frame) => frame.params?.update?.sessionUpdate === "tool_call_update" && JSON.stringify(frame.params.update).includes(text)),
    run: () => {
      const id = h.prompt(sessionId, "go");
      return h.waitFor((frame) => frame.id === id && frame.method === undefined);
    },
    /** Presses the button named `text` as it was first posted, whether or not it is still there. */
    press: (message: FakeSentMessage, text: string, fromId = OWNER_ID): void => {
      const data = (message.inlineKeyboard ?? []).flat().find((button) => button.text === text)?.callback_data;
      if (data === undefined) throw new Error(`no ${text} button`);
      rig.api.pushCallback({ fromId, data, threadId, messageId: message.messageId });
    },
    textOf: (message: FakeSentMessage): string => rig.api.message(message.messageId)?.text ?? "",
    keysOf: (message: FakeSentMessage): unknown => rig.api.message(message.messageId)?.inlineKeyboard,
    said: (text: string): boolean => rig.api.sentTo(threadId).some((message) => message.text.includes(text)),
    file: (name: string): boolean => existsSync(path.join(h.projectDir, name)),
    withdrawn: (ask: Frame): boolean => h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(ask.id))),
  };
}

/** The topic's next message is refused, in its HTML form and in the plain one tried after it. */
const refuseNextMessage = async (c: Awaited<ReturnType<typeof attached>>): Promise<void> => {
  await until(() => c.said("Remote control on"), "the first line of the topic");
  c.rig.api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 403 Forbidden: bot is not allowed to post", { status: 403 }), 2);
};

test("Telegram refuses the card for good: the topic gets one line that says where the request waits, and Desktop still answers", async () => {
  const c = await attached({ rounds: command("touch refused.txt") });
  await refuseNextMessage(c);
  const turn = c.run();
  const ask = await c.ask();
  const line = "A permission request waits in Keryx Desktop. It could not be shown here.";
  await until(() => c.said(line), "the line about it");
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await turn;
  expect(c.file("refused.txt")).toBe(true);
  await Bun.sleep(50);
  const lines = c.rig.api.sentTo(c.threadId).map((message) => message.text);
  expect(lines.filter((text) => text.includes(line))).toHaveLength(1);
  expect(lines.join("\n")).not.toContain("refused.txt");
  expect(lines.join("\n")).not.toContain("Answered in");
}, T);

const command = (line: string): Round[] => [toolRound("run", "shell_exec", { command: line }), textRound("Done.")];

test("Allow in the topic runs the command once and closes the Desktop card; nobody else can press, and a second press changes nothing", async () => {
  const c = await attached({ rounds: command("echo x >> pressed.txt && ls") });
  const turn = c.run();
  const ask = await c.ask();
  const card = await c.card();
  const first = { ...card, inlineKeyboard: card.inlineKeyboard?.map((row) => [...row]) } as FakeSentMessage;
  expect(card.text).toContain("The session wants to run a command.");
  expect(card.text).toContain("echo x &gt;&gt; pressed.txt &amp;&amp; ls");
  expect(buttonsOf(card)).toEqual(["Allow", "Deny"]);

  c.press(first, "Allow", STRANGER_ID);
  await Bun.sleep(60);
  expect(c.file("pressed.txt")).toBe(false);
  expect(c.withdrawn(ask)).toBe(false);

  c.press(first, "Allow");
  await turn;
  expect(await Bun.file(path.join(c.h.projectDir, "pressed.txt")).text()).toBe("x\n");
  expect(c.withdrawn(ask)).toBe(true);
  await until(() => c.textOf(card).includes("Allowed by you"), "the outcome on the card");

  const settled = c.textOf(card);
  const answers = c.rig.api.answeredCallbacks.length;
  c.press(first, "Deny");
  await until(() => c.rig.api.answeredCallbacks.length > answers, "the late press to be answered");
  expect(c.textOf(card)).toBe(settled);
  // Nor does an answer that comes from Desktop now.
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await Bun.sleep(20);
  expect(await Bun.file(path.join(c.h.projectDir, "pressed.txt")).text()).toBe("x\n");
}, T);

test("Deny in the topic denies", async () => {
  const c = await attached({ rounds: command("touch denied.txt") });
  const turn = c.run();
  c.press(await c.card(), "Deny");
  await turn;
  expect(c.file("denied.txt")).toBe(false);
}, T);

test("an answer in Desktop closes the card and says where it was given", async () => {
  const c = await attached({ rounds: command("touch desktop.txt") });
  const turn = c.run();
  const ask = await c.ask();
  const card = await c.card();
  const first = { ...card, inlineKeyboard: card.inlineKeyboard?.map((row) => [...row]) } as FakeSentMessage;
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await turn;
  await until(() => c.textOf(card).includes("Answered in Keryx Desktop at "), "where it was answered");
  expect(c.keysOf(card)).toBeUndefined();
  c.press(first, "Allow");
  await until(() => c.rig.api.answeredCallbacks.length > 0, "the late press to be answered");
  expect(c.file("desktop.txt")).toBe(false);
}, T);

test("a command too long to show whole gets only Deny", async () => {
  const c = await attached({ rounds: command(`touch long.txt # ${"x".repeat(1_600)}`) });
  const turn = c.run();
  await c.ask();
  const card = await c.card();
  expect(buttonsOf(card)).toEqual(["Deny"]);
  expect(card.text).toContain("only Deny is offered here");
  // The yes of a button that was never offered, built from the one that was.
  const deny = card.inlineKeyboard!.flat()[0]!.callback_data!;
  const parts = parseApprovalCallback(deny)!;
  c.rig.api.pushCallback({ fromId: OWNER_ID, data: approvalCallbackData(parts.approvalId, "allow"), threadId: c.threadId, messageId: card.messageId });
  await Bun.sleep(60);
  expect(c.file("long.txt")).toBe(false);
  c.press(card, "Deny");
  await turn;
  expect(c.file("long.txt")).toBe(false);
}, T);

test("a destructive command stays in Desktop: the topic says so and shows neither buttons nor the command", async () => {
  const c = await attached({ rounds: command("sudo touch private-notes") });
  const turn = c.run();
  const ask = await c.ask();
  await until(() => c.said("A permission request waits in Keryx Desktop. It can delete or overwrite data."), "the line about it");
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await turn;
  expect(c.said("private-notes")).toBe(false);
  expect(c.rig.api.sentTo(c.threadId).some((message) => message.inlineKeyboard !== undefined)).toBe(false);
}, T);

test("the assistant's copy and the topic's settle together, whichever is answered", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-topic-approval-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await attached({
    rounds: [toolRound("one", "shell_exec", { command: "touch one.txt" }), toolRound("two", "shell_exec", { command: "touch two.txt" }), textRound("Done.")],
    serverOptions: { assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } },
  });
  const turn = c.run();
  const one = await c.card();
  await until(() => listPending(dir).length === 1, "the assistant's copy");
  c.press(one, "Allow");
  await until(() => listPending(dir).every((row) => !String(row.args).includes("one.txt")), "the assistant's copy to close");

  await until(() => listPending(dir).some((row) => String(row.args).includes("two.txt")), "the second request");
  const cards = (): FakeSentMessage[] => c.rig.api.sentTo(c.threadId).filter((message) => message.text.includes("two.txt"));
  await until(() => cards().length === 1, "its card");
  resolveRequest(listPending(dir)[0]!.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
  await turn;
  await until(() => c.textOf(cards()[0]!).includes("Answered through the assistant at "), "where it was answered");
  expect([c.file("one.txt"), c.file("two.txt")]).toEqual([true, true]);
}, T);

test("the topic hears that the model call failed, in one short line without a secret", async () => {
  const secret = `sk-ant-api03-${"a1B2".repeat(12)}`;
  const c = await attached({ rounds: [[{ kind: "provider_error", error: { kind: "unknown", message: `HTTP 402: payment required\nkey ${secret} ${"detail ".repeat(80)}`, retryable: false } }] as unknown as Round] });
  await c.run();
  await until(() => c.said("The turn stopped: the model call failed."), "the failure notice");
  const notice = c.rig.api.sentTo(c.threadId).find((message) => message.text.includes("the model call failed"))!.text;
  expect(notice).toContain("402");
  expect(notice).not.toContain(secret);
  expect(notice.length).toBeLessThan(300);
}, T);

test("/history in a Desktop session's topic says why it is refused and what works", async () => {
  const c = await attached({ rounds: [textRound("Hello.")] });
  c.rig.api.pushMessage({ fromId: OWNER_ID, text: "/history 5", threadId: c.threadId });
  await until(() => c.said("/history works only for a session of keryx shell. Read this session's history in Keryx Desktop. In this topic you can send /status, /stop or a message."), "the reason");
  c.rig.api.pushMessage({ fromId: OWNER_ID, text: "/model", threadId: c.threadId });
  await until(() => c.said("Keryx Desktop does not take commands from here."), "the reason for another command");
}, T);

test("a card the topic never got: the topic is told that the request waits, and Desktop still answers it", async () => {
  const said: string[] = [];
  const asked: { ms: number; openInDesktop: boolean | undefined }[] = [];
  const c = await attached({
    rounds: command("touch undelivered.txt"),
    serverOptions: { telegramBindingTestOnly: { create: () => ({
      start: async () => ({ ok: true, threadId: 7 }), close: async () => {}, reply: async (text) => { said.push(text); return true; },
      desktopApprovals: true,
      askApproval: async (_prompt, ms, { openInDesktop }) => { asked.push({ ms, openInDesktop }); return { decision: "deny", undelivered: true }; },
    }) } },
  });
  const turn = c.run();
  const ask = await c.ask();
  await until(() => said.includes("A permission request waits in Keryx Desktop. It could not be shown here."), "the line about it");
  // The app withdraws an unanswered request itself (`desktopPermissionTimeoutMs`), so its buttons live as long and no longer.
  expect(asked).toEqual([{ ms: 1_800_000, openInDesktop: undefined }]);
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await turn;
  expect(c.file("undelivered.txt")).toBe(true);
}, T);

const WAY = { question: "Which way, [here](http://x.test)?", options: [{ id: "left-id", label: "Left", description: "the short one" }, { id: "right-id", label: "Right", description: "", recommended: true }] };
const asking = (input: Record<string, unknown> = {}): Round[] => [toolRound("q", "ask_user", { ...WAY, ...input }), textRound("Done.")];
const asPosted = (card: FakeSentMessage): FakeSentMessage => ({ ...card, inlineKeyboard: card.inlineKeyboard?.map((row) => [...row]) }) as FakeSentMessage;

test("an option pressed in the topic answers the question once and closes the Desktop card; nobody else can press", async () => {
  const c = await attached({ rounds: asking() });
  const turn = c.run();
  const ask = await c.question();
  const card = asPosted(await c.card());
  // Shown whole and as literal text: a link in it hides nothing.
  expect(card.text).toContain("Which way, [here](http://x.test)?");
  expect(card.text).toContain("1. Left - the short one");
  expect(buttonsOf(card)).toEqual(["1. Left", "2. Right"]);

  c.press(card, "1. Left", STRANGER_ID);
  await Bun.sleep(60);
  expect(c.withdrawn(ask)).toBe(false);

  c.press(card, "2. Right");
  await turn;
  expect(c.toldModel("right-id")).toBe(true);
  expect(c.withdrawn(ask)).toBe(true);
  await until(() => c.textOf(card).includes("Chosen: 2. Right"), "the choice on the card");
  expect(c.keysOf(card)).toBeUndefined();
}, T);

test("an answer in Desktop closes the question in the topic and says where it was given", async () => {
  const c = await attached({ rounds: asking() });
  const turn = c.run();
  const ask = await c.question();
  const card = asPosted(await c.card());
  c.h.respond(ask.id, { result: { outcome: "answered", answers: ["Left"] } });
  await turn;
  await until(() => c.textOf(card).includes("Answered in Keryx Desktop at "), "where it was answered");
  c.press(card, "2. Right");
  await until(() => c.rig.api.answeredCallbacks.length > 0, "the late press to be answered");
  expect([c.toldModel("left-id"), c.toldModel("right-id")]).toEqual([true, false]);
}, T);

test("a declined question closes in the topic as no longer open", async () => {
  const c = await attached({ rounds: asking() });
  const turn = c.run();
  const ask = await c.question();
  const card = await c.card();
  c.h.respond(ask.id, { result: { outcome: "cancelled" } });
  await turn;
  await until(() => c.textOf(card).includes("the question is no longer open"), "the closed question");
}, T);

test("a question that takes free text says how to answer it, and the reply is the answer", async () => {
  const c = await attached({ rounds: asking({ allow_freeform: true }) });
  const turn = c.run();
  await c.question();
  const card = await c.card();
  expect(card.text).toContain("To answer in your own words, press");
  c.press(card, OWN_ANSWER_BUTTON_LABEL);
  const box = (): FakeSentMessage | undefined => c.rig.api.sentTo(c.threadId).find((message) => message.forceReply !== undefined);
  await until(() => box() !== undefined, "the reply box");
  c.rig.api.pushMessage({ fromId: OWNER_ID, text: "Straight ahead", threadId: c.threadId, replyToMessageId: box()!.messageId });
  await turn;
  expect(c.toldModel("Straight ahead")).toBe(true);
}, T);

test("a question about a credential stays in Desktop: the topic says so and never what it asks", async () => {
  const c = await attached({ rounds: asking({ question: "What is the password of harbour-db?", allow_freeform: true }) });
  const turn = c.run();
  const ask = await c.question();
  await until(() => c.said("A question waits in Keryx Desktop. It is about credentials."), "the line about it");
  c.h.respond(ask.id, { result: { outcome: "answered", answers: ["Left"] } });
  await turn;
  expect(c.said("harbour-db")).toBe(false);
}, T);

test("the assistant's copy of a question and the topic's settle together, whichever is answered", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-topic-question-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await attached({
    rounds: [toolRound("one", "ask_user", { ...WAY, question: "First?" }), toolRound("two", "ask_user", { ...WAY, question: "Second?" }), textRound("Done.")],
    serverOptions: { assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } },
  });
  const turn = c.run();
  const one = await c.card();
  await until(() => listPending(dir).length === 1, "the assistant's copy");
  const first = listPending(dir)[0]!.id;
  c.press(one, "1. Left");
  await until(() => JSON.stringify(requestStatus(first, dir)).includes("\"dropped\""), "the assistant's copy to close");
  expect(requestStatus(first, dir)).toMatchObject({ status: "dropped", resolution: { reason: "settled-by-session" } });

  await until(() => listPending(dir).length === 1, "the second question");
  const second = (): FakeSentMessage | undefined => c.rig.api.sentTo(c.threadId).find((message) => message.text.includes("Second?"));
  await until(() => second() !== undefined, "its card");
  resolveRequest(listPending(dir)[0]!.id, { status: "answered", answer: { decision: "other", text: "right-id" }, decidedBy: "operator" }, dir);
  await turn;
  await until(() => c.textOf(second()!).includes("Answered through the assistant at "), "where it was answered");
  expect([c.toldModel("left-id"), c.toldModel("right-id")]).toEqual([true, true]);
}, T);

test("Telegram refuses the question's card: the topic says once that it waits in Desktop", async () => {
  const c = await attached({ rounds: asking() });
  await refuseNextMessage(c);
  const turn = c.run();
  const ask = await c.question();
  await until(() => c.said("A question waits in Keryx Desktop. It could not be shown here."), "the line about it");
  c.h.respond(ask.id, { result: { outcome: "answered", answers: ["Left"] } });
  await turn;
  await Bun.sleep(50);
  expect(c.rig.api.sentTo(c.threadId).filter((message) => message.text.includes("A question waits"))).toHaveLength(1);
  expect(c.said("Answered in")).toBe(false);
}, T);

test("a question the topic never got: the topic is told that it waits, and Desktop still answers it", async () => {
  const said: string[] = [];
  const asked: { ms: number; openInDesktop: boolean | undefined }[] = [];
  const c = await attached({
    rounds: asking(),
    serverOptions: { telegramBindingTestOnly: { create: () => ({
      start: async () => ({ ok: true, threadId: 7 }), close: async () => {}, reply: async (text) => { said.push(text); return true; },
      askChoice: async (_text, _rows, ms, { openInDesktop }) => { asked.push({ ms, openInDesktop }); return { kind: "none", refusal: "too many" }; },
    }) } },
  });
  const turn = c.run();
  const ask = await c.question();
  await until(() => said.includes("A question waits in Keryx Desktop. It could not be shown here."), "the line about it");
  expect(asked).toEqual([{ ms: 3_600_000, openInDesktop: true }]);
  c.h.respond(ask.id, { result: { outcome: "answered", answers: ["Left"] } });
  await turn;
  expect(c.toldModel("left-id")).toBe(true);
}, T);

test("Detach with an open request: its buttons approve nothing any more, and Desktop still can", async () => {
  const c = await attached({ rounds: command("touch detached.txt") });
  const turn = c.run();
  const ask = await c.ask();
  const card = await c.card();
  const first = { ...card, inlineKeyboard: card.inlineKeyboard?.map((row) => [...row]) } as FakeSentMessage;
  const detach = c.h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "detach", sessionId: c.sessionId });
  await c.h.waitFor((frame) => frame.id === detach);
  await until(() => c.keysOf(card) === undefined, "the buttons to go");
  expect(c.textOf(card)).toContain("answer it in Keryx Desktop");
  expect(c.textOf(card)).not.toContain("denied");
  c.press(first, "Allow");
  await Bun.sleep(80);
  expect(c.file("detached.txt")).toBe(false);
  expect(c.withdrawn(ask)).toBe(false);
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await turn;
  expect(c.file("detached.txt")).toBe(true);
}, T);
