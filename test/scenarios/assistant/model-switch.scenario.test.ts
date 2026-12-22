// Scenario 6 (AV-1.2): the owner has a session started in a project on a chosen model, then switches its model between
// turns. Desktop is told each time what to do; the owner reads what happened in Telegram and in the chat.

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { until } from "../../../src/remote/remote.test-helpers";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

test("a session started on one model is switched to another between turns, and Desktop is asked for exactly that", async () => {
  world = await startWorld({ scenario: "model-switch", projects: true });
  const { chat, sessionId, alpha } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);

  // Turn 1: start a session in alpha on the chosen model.
  const first = await world.ownerSaysInTelegram("start alpha on sonnet and run the tests");
  // The address book is on, so a new session opens only on the operator's card, in trust too (ADR-0005 decision 4).
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  expect(chat.frames.some((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject)).toBe(false);
  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  const start = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  expect(start.params).toMatchObject({ project: alpha, newSession: true, model: "anthropic/claude-sonnet-5-5" });
  expect(start.params).not.toHaveProperty("setModel");
  chat.respond(start.id, { result: { opened: true, sessionId: "alpha-s1", model: { value: "anthropic/claude-sonnet-5-5", applied: true } } });
  await world.turnEnded(first.promptId);
  await until(() => world!.telegramMessages().some((message) => message.text.includes("on anthropic/claude-sonnet-5-5")), "the first answer in Telegram");

  // Turn 2: switch it. Desktop gets one request, marked as a model switch of that very session.
  const second = await world.ownerSaysInTelegram("put it on opus");
  const switched = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject && f.id !== start.id);
  expect(switched.params).toMatchObject({ project: alpha, text: "", newSession: false, setModel: true, projectSessionId: "alpha-s1", model: "anthropic/claude-opus-5-5" });
  chat.respond(switched.id, { result: { opened: true, sessionId: "alpha-s1", model: { value: "anthropic/claude-opus-5-5", applied: true } } });
  await world.turnEnded(second.promptId);

  // The owner reads the outcome where they asked; Desktop got the start and the switch, nothing else.
  await until(() => world!.telegramMessages().some((message) => message.text.includes("now runs on anthropic/claude-opus-5-5")), "the second answer in Telegram");
  expect(world.chatReply()).toContain("now runs on anthropic/claude-opus-5-5");
  expect(chat.frames.filter((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject)).toHaveLength(2);
}, 20_000);
