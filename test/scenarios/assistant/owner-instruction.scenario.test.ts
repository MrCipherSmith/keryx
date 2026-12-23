// The owner's own Telegram message is the instruction (owner decision, 2026-12-23): routine work it starts shows no card.
// In Trust the assistant opens the project's session unasked, in Trust; in Ask only opening the session takes a card, and
// the assistant answers what the session asks. A push is the owner's in both. The answer comes back where the owner asked.
// The project session is played here: the requests it raises are broker rows, as its approval leg writes them.

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { ACP_CLIENT_METHODS, KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "../../../src/acp/protocol";
import { updates } from "../../../src/acp/shell-profile.test-helpers";
import { askViaAssistant } from "../../../src/assistant/answer-provider";
import { readSessionTopic } from "../../../src/assistant/session-topics";
import { press, request } from "../../../src/assistant/telegram.test-helpers";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const MESSAGE = "In the project alpha start a new session and have it fix the failing test, then run the tests";
const TASK = "Fix the failing test, then run the tests and say what changed.";
const ANSWER = "alpha is fixed: sum.js added the numbers wrong, and its 1 test passes now.";
const REPLY = "**All tests now pass.**\n\n### What changed\n\n- `sum.js` adds the numbers";
const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const PATCH = "diff --git a/sum.js b/sum.js\n--- a/sum.js\n+++ b/sum.js\n@@ -1 +1 @@\n-export const sum = (a, b) => a - b;\n+export const sum = (a, b) => a + b;\n";

type Sent = Awaited<ReturnType<World["api"]["sendMessage"]>>;
/** Every request the owner was shown a card for, as it was posted: an answered card loses its buttons. One card may stand in two topics. */
let shown: Map<string, { message: Sent; text: string; threadId: number }>;
const cards = () => [...shown.values()];
function watchCards(): void {
  shown = new Map();
  const { api } = world!;
  const post = api.sendMessage.bind(api);
  api.sendMessage = async (params) => {
    const message = await post(params);
    for (const button of (params.inlineKeyboard ?? []).flat()) {
      const id = /^ast:allow:(.+)$/.exec(button.callback_data ?? "")?.[1];
      if (id !== undefined && !shown.has(id)) shown.set(id, { message, text: params.text, threadId: params.messageThreadId ?? 0 });
    }
    return message;
  };
}
const turnsEnded = (): number => updates(world!.chat.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).filter((u) => u["phase"] === "finished").length;

/** The owner writes the message; in Ask they allow the one card, which opens the session. */
async function ownerAsks(scenario: string, mode: "trust" | "ask") {
  world = await startWorld({ scenario, projects: true, doneCard: true });
  watchCards();
  const { chat, sessionId } = world;
  const set = chat.request("session/set_mode", { sessionId, modeId: mode });
  await chat.waitFor((f) => f.id === set);
  const { promptId } = await world.ownerSaysInTelegram(MESSAGE);
  if (mode === "ask") {
    const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
    expect(JSON.stringify(card.params)).toContain("Open a new session in alpha and send this?");
    await until(() => cards().length === 1, "the card in Telegram");
    // The chat's title is what its first message was about; the card names the project and the current request.
    expect(cards()[0]?.text).toContain(MESSAGE.slice(0, 40));
    chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  }
  const send = await chat.waitFor((f) => f.method === SEND);
  expect(send.params).toMatchObject({ project: world.alpha, text: TASK, newSession: true, mode, workOrigin: "assistant" });
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1", title: "an older question" } });
  await world.turnEnded(promptId);
  return send;
}

/** Alpha's session asks to run a call of the task, and gets its answer. */
function alphaAsks(id: string, over: Record<string, unknown>) {
  const row = request(id, { sessionId: "alpha-s1", project: world!.alpha, sessionTask: TASK, ownerAsked: true, raisedAt: new Date().toISOString(), ...over });
  return askViaAssistant(row, { optedIn: true, dir: world!.dir, deadlineMs: 200_000, pollMs: 10 });
}
const shell = (args: string) => ({ class: "project-shell", kind: "execute", tool: "shell_exec", args });

/** In Ask the session asks for each call; the assistant answers all three. */
async function alphaWorks(): Promise<void> {
  const calls: [string, Record<string, unknown>][] = [["test1", shell("bun test")], ["patch1", { class: "project-write", kind: "edit", tool: "apply_patch", args: PATCH }], ["test2", shell("bun test")]];
  for (const [index, [id, call]] of calls.entries()) {
    expect(await alphaAsks(id, call)).toMatchObject({ kind: "answered", answer: { decision: "allow" }, decidedBy: "assistant" });
    await until(() => turnsEnded() === index + 1, "the assistant's turn about the request");
  }
}

/** The session wants to push: the owner's card, which they allow. Returns once the session has the answer. */
async function alphaPushes(before: number): Promise<void> {
  const turns = turnsEnded();
  const pushed = alphaAsks("push1", { ...shell("git push origin main"), class: "publish", ownerRisk: "pushes to git", operatorOnly: true });
  await until(() => cards().length === before + 1, "the push's card");
  await until(() => turnsEnded() === turns + 1, "the assistant's turn about the push");
  const card = cards().at(-1)!;
  press(world!.api, "allow", "push1", { messageId: card.message.message_id, threadId: card.threadId });
  expect(await pushed).toMatchObject({ kind: "answered", answer: { decision: "allow" }, decidedBy: "operator" });
}

/** The session is done: its card is in its own topic, the assistant's answer in the topic the owner wrote in. */
async function alphaEnds(requestId: unknown): Promise<void> {
  const { chat, api, dir, threadId } = world!;
  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantProjectReply, { requestId, status: "answered", projectSessionId: "alpha-s1", text: REPLY });
  const holding = (part: string) => api.sent.filter((message) => message.text.includes(part));
  await until(() => holding("alpha is fixed").length > 0 && holding("<b>Done</b>").length > 0, "the answer and the done card");
  expect(holding("alpha is fixed").map((message) => message.messageThreadId)).toEqual([threadId]);
  expect(holding(ANSWER)).toHaveLength(1);
  const [done] = holding("<b>Done</b>");
  expect(done?.messageThreadId).toBe(readSessionTopic(dir, "alpha-s1", api.chatId)!.threadId);
  // What was asked, not the session's title; the Markdown as formatting, on its own lines.
  expect(done?.text).toContain("alpha · Fix the failing test");
  expect(done?.text).not.toContain("an older question");
  expect(done?.text).toContain("<b>All tests now pass.</b>\n");
  expect(done?.text).not.toMatch(/\*\*|###/);
  expect(api.sent.filter((message) => message.text.includes("requests permission"))).toEqual([]);
}

test("Trust: no card, and the answer comes back in the assistant's topic", async () => {
  const send = await ownerAsks("owner-instruction", "trust");
  await alphaEnds(send.id);
  expect(cards()).toEqual([]);
  expect(world!.chat.frames.some((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission)).toBe(false);
}, 30_000);

test("Trust, with a push: exactly one card, the push's, and no words beside it", async () => {
  const send = await ownerAsks("owner-instruction-push", "trust");
  await alphaPushes(0);
  await alphaEnds(send.id);
  expect(cards()).toHaveLength(1);
}, 30_000);

test("Ask: only opening the session takes a card; the assistant answers the tests and the edit", async () => {
  const send = await ownerAsks("owner-instruction-ask", "ask");
  await alphaWorks();
  await alphaEnds(send.id);
  expect(cards()).toHaveLength(1);
  expect(world!.chat.frames.filter((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission)).toHaveLength(1);
}, 30_000);

test("Ask, with a push: the push takes the one further card", async () => {
  const send = await ownerAsks("owner-instruction-ask-push", "ask");
  await alphaWorks();
  await alphaPushes(1);
  await alphaEnds(send.id);
  expect(cards()).toHaveLength(2);
}, 30_000);

test("a request the assistant leaves open comes to the owner as soon as its turn is over, with no words beside it", async () => {
  const send = await ownerAsks("owner-instruction-unanswered", "trust");
  const asked = alphaAsks("test1", shell("bun test"));
  // Well before the hold of a minute runs out.
  await until(() => cards().length === 1, "the card", 10_000);
  press(world!.api, "allow", "test1", { messageId: cards()[0]!.message.message_id, threadId: cards()[0]!.threadId });
  expect(await asked).toMatchObject({ kind: "answered", decidedBy: "operator" });
  await alphaEnds(send.id);
  expect(world!.api.sent.filter((message) => message.text.includes("not sure about this one"))).toEqual([]);
}, 30_000);
