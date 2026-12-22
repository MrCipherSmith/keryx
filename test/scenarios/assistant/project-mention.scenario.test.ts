// Scenario (ADR-0005, slice 2): the owner mentions a project as @alpha in Telegram. keryx resolves the handle against the
// address book and tells the model, in its own note, that alpha has no live session; the model sends with
// newSession: true, and keryx asks the owner on a card "Open a new session in @alpha and send this?" even in trust mode.
// Confirmed, Desktop opens the session with the exact text; declined, nothing is sent.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { ADDRESS_BOOK_ENV, readAddressBook } from "../../../src/assistant/address-book";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
const flagBefore = process.env[ADDRESS_BOOK_ENV];
afterEach(async () => {
  try {
    await world?.stop();
  } finally {
    // Restored even when stop() throws (a drifted recording), so the flag never leaks into the next scenario file.
    world = undefined;
    if (flagBefore === undefined) delete process.env[ADDRESS_BOOK_ENV];
    else process.env[ADDRESS_BOOK_ENV] = flagBefore;
  }
});

/** Up to the card: the world with alpha in the book, the owner's mention sent, the card's frame. */
async function ownerMentionsAlpha(): Promise<{ card: { id: number; params: unknown }; promptId: number }> {
  process.env[ADDRESS_BOOK_ENV] = "1";
  world = await startWorld({ scenario: "project-mention", projects: true });
  const { chat, sessionId, dir } = world;
  mkdirSync(path.join(world.alpha, ".metaproject"), { recursive: true });
  writeFileSync(path.join(world.alpha, ".metaproject", "index.md"), "# Metaproject Index\n");
  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects, { projects: [{ path: world.alpha }] });
  await until(() => {
    const read = readAddressBook(dir);
    return read.ok && read.book.projects.some((entry) => entry.handle === "alpha");
  }, "the daemon to put alpha in the address book", 10_000);
  // Trust mode: a plain send would go without asking; opening a session still takes the card.
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);

  const { promptId } = await world.ownerSaysInTelegram("@alpha run the tests and tell me what fails");
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  return { card: { id: card.id as number, params: card.params }, promptId };
}

test("a mention of a project with no live session opens one only on the owner's card, with the exact text", async () => {
  const { card, promptId } = await ownerMentionsAlpha();
  const { chat } = world!;

  // keryx's note reached the model before the owner's line: alpha, no live session, the new-session path.
  const firstRequest = JSON.stringify(world!.modelRequests[0]?.messages ?? []);
  expect(firstRequest).toContain("[project mentions]");
  expect(firstRequest).toContain("@alpha is the project");
  expect(firstRequest).toContain("no live session");
  expect(firstRequest).toContain("newSession: true");

  const shown = JSON.stringify(card.params);
  expect(shown).toContain("Open a new session in @alpha and send this?");
  expect(shown).toContain("run the tests and tell me what fails");
  expect(chat.frames.some((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject)).toBe(false);

  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  expect(send.params).toMatchObject({ project: world!.alpha, text: "run the tests and tell me what fails", newSession: true });
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
  await world!.turnEnded(promptId);
  expect(world!.chatReply()).toContain("alpha");
}, 30_000);

test("declined on the card: no session is opened and nothing is sent", async () => {
  const { card, promptId } = await ownerMentionsAlpha();
  const { chat } = world!;

  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await world!.turnEnded(promptId);
  expect(chat.frames.some((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject)).toBe(false);
}, 30_000);
