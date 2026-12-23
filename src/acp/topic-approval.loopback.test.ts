// A Desktop session's approval questions in its hub topic, end to end: the real ACP server and its real Telegram client,
// a real background service over loopback, and the fake Bot API in front of Telegram.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, resolveRequest } from "../assistant/broker";
import { approvalCallbackData, parseApprovalCallback } from "../remote/protocol";
import type { FakeSentMessage } from "../remote/fake-bot-api";
import { makeRig, type Rig } from "../remote/remote.http.test-helpers";
import { OWNER_ID, STRANGER_ID, until } from "../remote/remote.test-helpers";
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
const buttonsOf = (message: FakeSentMessage): string[] => (message.inlineKeyboard ?? []).flat().map((button) => button.text);

async function attached(input: { rounds?: readonly Round[]; serverOptions?: Partial<AcpServerOptions> }) {
  const rig: Rig = makeRig();
  cleanups.push(() => rig.cleanup());
  await rig.startServe();
  const h = shellHarness({
    ...(input.rounds === undefined ? {} : { rounds: input.rounds }),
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
  await until(() => c.textOf(card).includes("Allowed by user"), "the outcome on the card");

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
  // No limit of its own: the buttons get the longest life the service gives.
  expect(asked).toEqual([{ ms: 3_600_000, openInDesktop: true }]);
  c.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await turn;
  expect(c.file("undelivered.txt")).toBe(true);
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
