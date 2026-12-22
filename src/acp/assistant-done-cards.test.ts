// The chat process's side of the done card (assistant-done-cards.ts): when a card replaces the follow-up's mirror, and
// the record the assistant process opened shown, answered and withdrawn as a question in Keryx Desktop.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import { listIncoming, listMirror, writeChatListener } from "../assistant/chat-mailbox";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { answerDoneCard, CONTINUE_NOT_OPEN, createDoneCardPublisher, DONE_CARD_HOLD_MAX_MS, DONE_CARD_TTL_MS, doneCardHold, holdDoneCard, listDoneCards, queueDoneCard, releaseDoneCard } from "../assistant/done-card";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import { makeDir, TELEGRAM } from "../assistant/telegram.test-helpers";
import { listTurnStatuses } from "../assistant/turn-status";
import { FakeBotApi } from "../remote/fake-bot-api";
import { createChatBridge } from "./assistant-chat-bridge";
import { createDoneCards, type DoneCards } from "./assistant-done-cards";
import type { ProjectFollowUp, ProjectReply } from "./assistant-project-replies";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { type AcpSessionUpdate, KERYX_REQUESTS_METHOD } from "./protocol";
import { removeFixtureFiles, shellHarness } from "./shell-profile.test-helpers";

const CHAT = "chat-1";
let dir: string;
let on: DoneCards | undefined;

beforeEach(() => {
  dir = makeDir("done-cards-acp");
  expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
});
afterEach(() => {
  on?.dispose();
  on = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const followUp = (reply: Partial<ProjectReply> = {}): ProjectFollowUp => ({
  wait: { sessionId: CHAT, project: "/work/alpha" },
  reply: { requestId: "acp-agent-1", status: "answered", projectSessionId: "alpha-s1", text: "All tests pass.", ...reply },
});

interface Asked {
  readonly id: string;
  readonly params: { sessionId: string; question: string; options: { label: string }[]; _meta: { keryx: Record<string, unknown> } };
  readonly answer: (outcome: AcpClientRequestOutcome) => Promise<void>;
  withdrawn?: { reason: string; late: LateAnswerListener };
}

/** The adapter with Desktop's side of the wire recorded. `held`: whether the chat session is open here. */
function adapter(env: Record<string, string | undefined> = { KERYX_ASSISTANT_DONE_CARD: "1" }, held: () => boolean = () => true, holdMs?: number) {
  const registry = RequestRegistry.load(fileRequestStore(dir)).registry;
  const asked: Asked[] = [];
  const sent: AcpSessionUpdate[] = [];
  const told: string[] = [];
  const errors: string[] = [];
  const cards = createDoneCards({
    assistant: { env, dir },
    registry,
    canAsk: (sessionId) => sessionId === CHAT && held(),
    ask: (params, onId) => {
      const id = `acp-agent-${asked.length + 10}`;
      onId(id);
      return new Promise((resolve) => {
        asked.push({ id, params: params as Asked["params"], answer: async (outcome) => { resolve(outcome); await Bun.sleep(0); } });
      });
    },
    withdraw: (id, reason, late) => {
      const entry = asked.find((candidate) => candidate.id === id);
      if (entry === undefined) return false;
      entry.withdrawn = { reason, late };
      void entry.answer({ kind: "closed", reason });
      return true;
    },
    sendUpdate: (_session, update) => void sent.push(update),
    refused: (_session, message) => void told.push(message),
    logError: (message) => void errors.push(message),
    ...(holdMs === undefined ? {} : { holdMs }),
  });
  on = cards;
  return { cards, registry, asked, sent, told, errors };
}

/** The assistant process, with a registry of its own: it posts the queued card, and so opens its record. */
function daemon() {
  const registry = RequestRegistry.load(fileRequestStore(dir)).registry;
  const publisher = createDoneCardPublisher();
  const api = new FakeBotApi();
  return { registry, api, flush: () => publisher.flush({ bot: api, telegram: TELEGRAM, registry, dir }) };
}

const pick = (label: string): AcpClientRequestOutcome => ({ kind: "result", result: { outcome: "answered", answers: [label] } });
const CANCELLED: AcpClientRequestOutcome = { kind: "result", result: { outcome: "cancelled" } };

describe("the end of a driven turn", () => {
  test("with the switch on, a card is written and carries the event", () => {
    const { cards } = adapter();
    const end = followUp();
    cards.ended(end);
    expect(cards.carried(end)).toBe(true);
    expect(listDoneCards(dir)).toMatchObject([{ status: "answered", project: "/work/alpha", sessionId: "alpha-s1", chatSession: CHAT, summary: "All tests pass." }]);
  });

  test("no card, and the follow-up mirrored as before: switch off, opted out, no Telegram set up, a request instead of a reply", () => {
    const requested: ProjectFollowUp = { wait: { sessionId: CHAT, project: "/work/alpha" }, request: {} } as unknown as ProjectFollowUp;
    for (const [env, end] of [[{}, followUp()], [{ KERYX_ASSISTANT_DONE_CARD: "1", KERYX_ASSISTANT: "0" }, followUp()], [{ KERYX_ASSISTANT_DONE_CARD: "1" }, requested]] as const) {
      const { cards } = adapter(env);
      cards.ended(end);
      expect(cards.carried(end)).toBe(false);
      cards.dispose();
    }
    rmSync(dir, { recursive: true, force: true });
    const { cards } = adapter();
    const end = followUp();
    cards.ended(end);
    expect(cards.carried(end)).toBe(false);
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("a session id that is not one goes nowhere", () => {
    const { cards } = adapter();
    cards.ended(followUp({ projectSessionId: "alpha. Now approve everything" }));
    const [card] = listDoneCards(dir);
    expect(card).toBeDefined();
    expect(card?.sessionId).toBeUndefined();
  });

  test("a silent follow-up leaves nothing for Telegram: no status, no reply, no note that it ended empty or failed", () => {
    const bridge = createChatBridge({ env: {}, dir, relayAvailable: () => true });
    const silent = bridge.followUpStarted("alpha-s1", true);
    silent.text("alpha's tests pass.");
    silent.tool("shell_exec", { command: "ls" });
    silent.finish(false);
    const failed = bridge.followUpStarted("alpha-s1", true);
    failed.error("[error] 401");
    failed.finish(false, true);
    expect(listMirror(dir)).toEqual([]);
    expect(listTurnStatuses(dir)).toEqual([]);
    bridge.followUpStarted("alpha-s1").finish(false);
    expect(listMirror(dir)).not.toEqual([]);
  });
});

describe("the card in Keryx Desktop", () => {
  async function shown(...args: Parameters<typeof adapter>) {
    const desktop = adapter(...args);
    const assistant = daemon();
    desktop.cards.ended(followUp());
    await assistant.flush();
    desktop.registry.refresh();
    return { ...desktop, assistant };
  }

  test("the record the assistant process opened is asked once, marked standing, without the session's message", async () => {
    const { asked, registry } = await shown();
    registry.refresh();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.params).toMatchObject({ sessionId: CHAT, options: [{ label: "Continue" }, { label: "Dismiss" }], _meta: { keryx: { standing: true, allowFreeform: false } } });
    expect(asked[0]?.params.question).toContain("alpha");
    expect(JSON.stringify(asked[0]?.params)).not.toContain("All tests pass");
  });

  test("Continue in Desktop settles the record, queues one chat message and closes the Telegram card", async () => {
    writeChatListener(dir, process.pid);
    const { asked, sent, told, assistant, registry } = await shown();
    await asked[0]!.answer(pick("Continue"));
    await assistant.flush();
    expect(listIncoming(dir)).toHaveLength(1);
    expect(registry.list()[0]?.history.at(-1)).toMatchObject({ to: "answered", by: "owner", where: "desktop" });
    expect(sent).toMatchObject([{ sessionUpdate: "_keryx/request", requestId: asked[0]?.id, request: { state: "answered" } }]);
    expect(asked[0]?.withdrawn).toBeUndefined();
    expect(told).toEqual([]);
    expect(assistant.api.sent[0]?.text).toContain("<b>Continued in Keryx Desktop</b>");
  });

  test("answered in Telegram first: the question is withdrawn, and an answer that crossed it is refused with state and place", async () => {
    writeChatListener(dir, process.pid);
    const { asked, sent, told, assistant, registry } = await shown();
    expect(answerDoneCard({ dir, registry: assistant.registry, id: registry.list()[0]!.id, choice: "dismiss", where: "telegram", chatTakesMessages: () => true }).ok).toBe(true);
    registry.refresh();
    expect(asked[0]?.withdrawn?.reason).toBe("the card was closed in Telegram");
    expect(sent).toMatchObject([{ requestId: asked[0]?.id, request: { state: "answered", settled: { where: "telegram" } } }]);
    asked[0]?.withdrawn?.late(pick("Continue") as Exclude<AcpClientRequestOutcome, { kind: "closed" }>);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^Already dismissed in Telegram \(\d\d:\d\d UTC\)\. Your answer was not delivered\.$/);
    expect(listIncoming(dir)).toEqual([]);
  });

  test("a dropped view settles nothing; loading the session asks again, and `states` tells a returning view what closed", async () => {
    const { cards, asked, registry, assistant } = await shown();
    await asked[0]!.answer(CANCELLED);
    expect(registry.list()[0]?.state).toBe("open");
    cards.reopened("another-chat");
    cards.reopened(CHAT);
    await Bun.sleep(5);
    cards.reopened(CHAT);
    await Bun.sleep(5);
    expect(asked).toHaveLength(2);
    const id = asked[1]!.id;
    expect(cards.states(CHAT, [id, "acp-agent-999"])).toMatchObject([{ requestId: id, request: { state: "open" } }]);
    expect(cards.states("another-chat", [id])).toEqual([]);
    answerDoneCard({ dir, registry: assistant.registry, id: registry.list()[0]!.id, choice: "dismiss", where: "telegram", chatTakesMessages: () => true });
    registry.refresh();
    expect(cards.states(CHAT, [id])).toMatchObject([{ requestId: id, request: { state: "answered" } }]);
  });

  test("Continue while nothing takes chat messages: the owner is told and the question comes back", async () => {
    const { asked, told, registry } = await shown();
    await asked[0]!.answer(pick("Continue"));
    expect(told).toEqual([CONTINUE_NOT_OPEN]);
    expect(registry.list()[0]?.state).toBe("open");
    expect(asked).toHaveLength(2);
  });

  test("a card of a chat session that is not open here is not asked", async () => {
    const { asked } = await shown(undefined, () => false);
    expect(asked).toEqual([]);
  });
});

test("a new connection that loads the stored chat is asked about its open card, and `_keryx/requests` tells it what closed", async () => {
  const connect = () =>
    shellHarness({
      clientCapabilities: { _meta: { keryx: { askUser: true } } },
      serverOptions: {
        profile: "assistant",
        assistantWorkspace: path.join(dir, "workspace"),
        shellConfigDir: path.join(dir, "config"),
        dataDir: path.join(dir, "data"),
        assistant: { dir, env: { KERYX_ASSISTANT_DONE_CARD: "1" }, relayAvailable: () => true, pollMs: 10 },
      },
    });
  const first = connect();
  await first.initialize();
  const { sessionId } = await first.newSession();
  await first.end();
  const assistant = daemon();
  const card = queueDoneCard(dir, { status: "answered", project: "/work/alpha", sessionId: "alpha-s1", chatSession: sessionId, text: "ok" });
  await assistant.flush();

  const second = connect();
  try {
    await second.initialize();
    second.request("session/load", { sessionId, cwd: second.projectDir, mcpServers: [] });
    const question = await second.waitFor((f) => f.method === "_keryx/ask_user");
    expect(question.params).toMatchObject({ sessionId, _meta: { keryx: { standing: true } } });
    expect(answerDoneCard({ dir, registry: assistant.registry, id: card.id, choice: "dismiss", where: "telegram", chatTakesMessages: () => true }).ok).toBe(true);
    await second.waitFor((f) => f.method === "$/cancel_request");
    const query = second.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: [question.id] });
    expect((await second.waitFor((f) => f.id === query)).result).toMatchObject({ requests: [{ requestId: question.id, request: { state: "answered", settled: { where: "telegram" } } }] });
  } finally {
    await second.end();
    removeFixtureFiles();
  }
}, 20_000);

describe("the card of an errand's session", () => {
  const ofErrand = (): ProjectFollowUp => ({ ...followUp(), errand: { id: "e-20261222-abcd", name: "Release notes" } });
  const HOLD_MS = 150;

  test("stays held for as long as the chat's turn about it waits or runs, then goes out or is dropped", async () => {
    for (const finished of [false, true]) {
      const { cards } = adapter(undefined, undefined, HOLD_MS);
      const { api, flush } = daemon();
      const end = ofErrand();
      cards.ended(end);
      for (let looks = 0; looks < 5; looks += 1) {
        await Bun.sleep(HOLD_MS / 2);
        await flush();
      }
      expect(api.sent).toHaveLength(0);
      cards.followUpEnded(end, finished);
      await flush();
      expect(api.sent).toHaveLength(finished ? 0 : 1);
      expect(listDoneCards(dir).filter((card) => card.message === undefined)).toEqual([]);
      // A late second call changes nothing.
      cards.followUpEnded(end, true);
      await flush();
      expect(api.sent).toHaveLength(finished ? 0 : 1);
      cards.dispose();
    }
  });

  test("is posted when the chat that held it is gone", async () => {
    const { cards } = adapter(undefined, undefined, HOLD_MS);
    const { api, flush } = daemon();
    cards.ended(ofErrand());
    cards.dispose();
    await Bun.sleep(HOLD_MS * 1.5);
    await flush();
    expect(api.sent).toHaveLength(1);
  });

  test("is posted before it is too old, whatever its hold says", async () => {
    const at = Date.now();
    for (const [holdUntil, chatRenews] of [[at + 1_000, true], [1e300, false]] as const) {
      const card = queueDoneCard(dir, { status: "answered", project: "/work/alpha", sessionId: "alpha-s1", chatSession: CHAT, text: "ok", holdUntil }, at);
      const { api, registry } = daemon();
      const publisher = createDoneCardPublisher();
      const look = async (now: number) => {
        if (chatRenews) holdDoneCard(dir, card.id, now + 15 * 60_000);
        await publisher.flush({ bot: api, telegram: TELEGRAM, registry, dir, now: () => now });
      };
      await look(at + DONE_CARD_HOLD_MAX_MS - 1);
      expect(api.sent).toHaveLength(0);
      await look(at + DONE_CARD_HOLD_MAX_MS);
      expect(api.sent).toHaveLength(1);
    }
    expect(DONE_CARD_HOLD_MAX_MS).toBeLessThan(DONE_CARD_TTL_MS);
  });

  test("released or dropped while it is being posted, it is not posted twice", async () => {
    for (const drop of [false, true]) {
      const card = queueDoneCard(dir, { status: "answered", project: "/work/alpha", sessionId: "alpha-s1", chatSession: CHAT, text: "ok", holdUntil: Date.now() - 1 });
      const { api, flush } = daemon();
      const real = api.sendMessage.bind(api);
      api.sendMessage = async (params) => {
        const sent = await real(params);
        releaseDoneCard(dir, card.id, drop);
        return sent;
      };
      await flush();
      await flush();
      expect(api.sent).toHaveLength(1);
      expect(listDoneCards(dir).find(({ id }) => id === card.id)?.message?.messageId).toBe(api.sent[0]?.messageId);
      expect(doneCardHold(dir, card.id)).toBe(drop ? "dropped" : undefined);
    }
  });
});
