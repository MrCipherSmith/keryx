// Assistant v2 P2 slice 5 (ADR-0001): Desktop catches up from the request registry after a reconnect.
//
// The chat's question is on Desktop's card and on the Telegram card. Desktop is away (its view detached; the live
// `_keryx/request` update reaches nobody) when the owner answers in Telegram. The view that attaches next still holds the
// card's request id; it asks keryx `_keryx/requests` and drops the card because its record is no longer open, read by
// Desktop's own reader (apps/desktop/src/acp/requestRegistry.ts), exactly as a live update is read.

import { afterEach, expect, test } from "bun:test";
import { settledFromQuery } from "../../../apps/desktop/src/acp/requestRegistry";
import { KERYX_REQUESTS_METHOD } from "../../../src/acp/protocol";
import { fileRequestStore, RequestRegistry } from "../../../src/assistant/request-registry";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

/** The callback data of the first button of a Telegram card, as it was posted. */
function firstButton(cardId: number): string {
  const sent = world!.api.sent.find((message) => message.messageId === cardId);
  const button = (sent?.inlineKeyboard ?? []).flat().find((candidate) => "callback_data" in candidate && typeof candidate.callback_data === "string");
  if (button === undefined || !("callback_data" in button) || button.callback_data === undefined) throw new Error("scenario: the card had no button");
  return button.callback_data;
}

/** What a reattached Desktop view asks keryx about its open cards, and the answer. */
async function ask(requestIds: readonly unknown[]): Promise<unknown> {
  const { chat, sessionId } = world!;
  const query = chat.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds });
  const answer = await chat.waitFor((f) => f.id === query);
  if (answer.error !== undefined) throw new Error(`scenario: ${JSON.stringify(answer.error)}`);
  return answer.result;
}

test("registry on: a card whose question was answered in Telegram while Desktop was away is dropped after the reattach", async () => {
  world = await startWorld({ scenario: "own-question", askUser: true, requestRegistry: true });
  const { chat, api } = world;

  const { promptId } = await world.ownerSaysInTelegram("make me a report");
  const desktopCard = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Which report format do you want?")), "the question card in Telegram");
  const cardId = world.telegramMessages().find((message) => message.text.includes("Which report format do you want?"))?.messageId ?? 0;

  // Still open: a view that attaches now keeps its card.
  const before = await ask([desktopCard.id]);
  expect(before).toMatchObject({ requests: [{ requestId: desktopCard.id, request: { state: "open" } }] });
  expect(settledFromQuery(before)).toEqual([]);

  // Desktop is away: the owner answers on the Telegram card; the chat's turn goes on with that answer.
  api.pushCallback({ fromId: OWNER_ID, data: firstButton(cardId), messageId: cardId, threadId: world.threadId });
  await world.turnEnded(promptId);
  const [record] = RequestRegistry.load(fileRequestStore(world.dir)).registry.list();
  expect(record?.state).toBe("answered");

  // The view that attaches next asks about the card it still holds (and one keryx never raised): the settled one goes.
  const after = await ask([desktopCard.id, "acp-agent-unknown"]);
  expect(after).toMatchObject({
    requests: [{ requestId: desktopCard.id, request: { id: record!.id, kind: "question", state: "answered", settled: { to: "answered", by: "owner" } } }],
  });
  expect((after as { requests: unknown[] }).requests).toHaveLength(1);
  expect(settledFromQuery(after)).toEqual([String(desktopCard.id)]);
}, 20_000);

test("registry off: keryx does not serve the query, so a reattached view keeps its cards and goes by live updates", async () => {
  world = await startWorld({ scenario: "own-question", askUser: true, requestRegistry: false });
  const { chat, sessionId } = world;
  const query = chat.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: ["acp-agent-1"] });
  expect((await chat.waitFor((f) => f.id === query)).error).toMatchObject({ code: -32601 });
}, 20_000);
