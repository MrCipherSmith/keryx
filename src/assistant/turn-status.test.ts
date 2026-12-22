// The live status message of an assistant-chat turn: the chat process's recorder, and the assistant process's
// publisher, against the fake Bot API.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createChatBridge, EMPTY_TURN_NOTE, MODEL_FAILED_NOTE, UNDELIVERED_NOTE } from "../acp/assistant-chat-bridge";
import { until } from "../remote/remote.test-helpers";
import { FakeBotApi } from "../remote/fake-bot-api";
import { flushMirror, listIncoming, listMirror, queueIncoming, queueMirror } from "./chat-mailbox";
import { makeDir, T0, TELEGRAM } from "./telegram.test-helpers";
import { createTurnStatusRecorder, describeToolCall, listTurnStatuses, readTurnStatus, type TurnStatus, turnStatusDir, writeTurnStatus } from "./turn-status";
import { createTurnStatusPublisher, formatElapsed, formatTokens, renderTurnStatus, STATUS_ABANDONED_MS } from "./turn-status-message";

const FAKE_SECRET = `ghp_${"a1B2".repeat(9)}`;
const TARGET = { chatId: TELEGRAM.chatId, messageId: 4_321 };

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("turn-status");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const iso = (at: number): string => new Date(at).toISOString();

/** A running turn's status as the chat process writes it. */
function status(overrides: Partial<TurnStatus> = {}): TurnStatus {
  return {
    turnId: "turn-1",
    replyTo: TARGET.messageId,
    replyChat: TARGET.chatId,
    startedAt: iso(T0),
    updatedAt: iso(T0),
    progressAt: iso(T0),
    phase: "tool",
    lines: ["$ gh pr list"],
    tokens: 2_500,
    toolCount: 1,
    state: "running",
    ...overrides,
  };
}

describe("the chat process's recorder", () => {
  test("writes at the start, at most once a second while running, and at the end", () => {
    let now = T0;
    const recorder = createTurnStatusRecorder({ dir, turnId: "turn-1", reply: TARGET, now: () => now, intervalMs: 1_000 });
    expect(readTurnStatus(dir, "turn-1")).toMatchObject({ state: "running", phase: "thinking", replyTo: TARGET.messageId, replyChat: TARGET.chatId, lines: [] });

    now += 100;
    recorder.tool("shell_exec", { command: "gh pr list --state open" });
    // Inside the window: kept in memory, written when the window ends.
    expect(readTurnStatus(dir, "turn-1")?.lines).toEqual([]);
    now += 1_000;
    recorder.usage(1_200);
    expect(readTurnStatus(dir, "turn-1")).toMatchObject({ phase: "tool", toolCount: 1, tokens: 1_200, lines: ["$ gh pr list --state open"] });

    recorder.finish("failed");
    expect(readTurnStatus(dir, "turn-1")).toMatchObject({ state: "failed", endedAt: iso(now) });
  });

  test("keeps the first line of the current reasoning, the last ten lines, and no secret", () => {
    const recorder = createTurnStatusRecorder({ dir, turnId: "turn-1", intervalMs: 0 });
    recorder.thought("**Checking");
    recorder.thought(" the open PRs** first\nthen the rest");
    expect(readTurnStatus(dir, "turn-1")?.lines).toEqual(["💭 Checking the open PRs first"]);
    recorder.thought(`${"x".repeat(200)}`);
    expect(readTurnStatus(dir, "turn-1")?.lines).toHaveLength(1);

    recorder.text("Here");
    expect(readTurnStatus(dir, "turn-1")?.phase).toBe("writing");
    recorder.thought("A second thought");
    expect(readTurnStatus(dir, "turn-1")?.lines.at(-1)).toBe("💭 A second thought");

    recorder.tool("shell_exec", { command: `curl -H "Authorization: token ${FAKE_SECRET}" api` });
    for (let index = 0; index < 12; index += 1) recorder.tool("read_file", { path: `/work/shop/src/file-${index}.ts` });
    const written = readTurnStatus(dir, "turn-1");
    expect(written?.lines).toHaveLength(10);
    expect(written?.lines.at(-1)).toBe("Read file-11.ts");
    expect(written?.toolCount).toBe(13);
    expect(JSON.stringify(readdirSync(turnStatusDir(dir)))).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(written)).not.toContain(FAKE_SECRET);
  });

  test("a tool call is one short line", () => {
    expect(describeToolCall("shell_exec", { command: "gh pr list" })).toBe("$ gh pr list");
    expect(describeToolCall("read_file", { path: "/work/shop/src/a.ts" })).toBe("Read a.ts");
    expect(describeToolCall("apply_patch", { path: "src/b.ts" })).toBe("Edit b.ts");
    expect(describeToolCall("project_session_send", { project: "/work/vantage-frontend", text: "run the tests" })).toBe("project_session_send → vantage-frontend");
    expect(describeToolCall("projects_list", {})).toBe("projects_list");
    expect(describeToolCall("shell_exec", { command: "y".repeat(200) })).toHaveLength(80);
  });
});

describe("the status message", () => {
  test("renders the running and the final layout", () => {
    expect(formatElapsed(12_000)).toBe("12s");
    expect(formatElapsed(65_000)).toBe("1m 5s");
    expect(formatTokens(850)).toBe("850");
    expect(formatTokens(2_500)).toBe("2.5k");

    const running = renderTurnStatus(status({ lines: ["$ a <b>"] }), T0 + 12_000);
    expect(running.text).toBe("⏳ <i>12s · ↓ 2.5k</i> ⚡\n<blockquote expandable>$ a &lt;b&gt;</blockquote>");
    // The timer is not part of the signature; the stall sign is.
    expect(renderTurnStatus(status({ lines: ["$ a <b>"] }), T0 + 40_000).signature).toBe(running.signature);
    expect(renderTurnStatus(status(), T0 + 61_000).text.startsWith("⚠️")).toBe(true);

    const done = renderTurnStatus(status({ state: "done", endedAt: iso(T0 + 65_000), toolCount: 3 }), T0 + 70_000);
    expect(done.text).toBe("✅ 1m 5s · ↓ 2.5k · 🔧 3\n<blockquote expandable>$ gh pr list</blockquote>");
  });

  test("is sent as a reply to the turn's message, pinned silently, and edited with new lines", async () => {
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status());
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 1_000 });

    expect(api.sent).toHaveLength(1);
    const message = api.sent[0];
    expect(message?.replyToMessageId).toBe(TARGET.messageId);
    expect(message?.text).toContain("⏳ <i>1s · ↓ 2.5k</i> ⚡");
    expect(api.pins).toEqual([expect.objectContaining({ kind: "pin", messageId: message?.messageId, disableNotification: true })]);

    writeTurnStatus(dir, status({ lines: ["$ gh pr list", "Read a.ts"], toolCount: 2 }));
    // Too soon after the last edit: nothing yet.
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 2_000 });
    expect(api.edits).toHaveLength(0);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 4_500 });
    expect(api.edits).toHaveLength(1);
    expect(api.message(message?.messageId as number)?.text).toContain("Read a.ts");
  });

  test("is not edited while only the timer changed, except to move it every 15 s", async () => {
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status());
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 1_000 });
    for (const at of [4_500, 8_000, 12_000]) await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + at });
    expect(api.edits).toHaveLength(0);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 16_500 });
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toContain("16s");
  });

  test("a 429 holds the edits for retry_after, and 30 s at least when it repeats", async () => {
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status());
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 });
    writeTurnStatus(dir, status({ lines: ["one"] }));
    api.rateLimitNext("editMessageText", 5);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 3_000 });
    expect(api.callCount("editMessageText")).toBe(1);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 7_000 });
    expect(api.callCount("editMessageText")).toBe(1);

    api.rateLimitNext("editMessageText", 5);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 8_500 });
    expect(api.callCount("editMessageText")).toBe(2);
    // The second 429 in a row: 30 s, not 5.
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 20_000 });
    expect(api.callCount("editMessageText")).toBe(2);
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 39_000 });
    expect(api.callCount("editMessageText")).toBe(3);
    expect(api.edits).toHaveLength(1);
  });

  test("ends as ✅, ❌ or ⏹, unpinned, with its file removed", async () => {
    for (const [state, icon] of [["done", "✅"], ["failed", "❌"], ["stopped", "⏹"]] as const) {
      api = new FakeBotApi();
      const publisher = createTurnStatusPublisher();
      writeTurnStatus(dir, status());
      await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 1_000 });
      const messageId = api.sent[0]?.messageId as number;
      writeTurnStatus(dir, status({ state, endedAt: iso(T0 + 65_000), toolCount: 4 }));
      // At once, without waiting for the edit cadence.
      await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 65_500 });
      expect(api.message(messageId)?.text).toBe(`${icon} 1m 5s · ↓ 2.5k · 🔧 4\n<blockquote expandable>$ gh pr list</blockquote>`);
      expect(api.pins.map((pin) => pin.kind)).toEqual(["pin", "unpin"]);
      expect(api.pinned.size).toBe(0);
      expect(listTurnStatuses(dir)).toEqual([]);
      expect(readdirSync(turnStatusDir(dir))).toEqual([]);
    }
  });

  test("a bot that may not pin still gets its status, and is not asked again", async () => {
    api.setBotCanPin(false);
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status());
    writeTurnStatus(dir, status({ turnId: "turn-2" }));
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 });
    expect(api.sent).toHaveLength(2);
    expect(api.callCount("pinChatMessage")).toBe(1);
    writeTurnStatus(dir, status({ state: "done", endedAt: iso(T0 + 2_000) }));
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 2_000 });
    expect(api.callCount("unpinChatMessage")).toBe(0);
    expect(api.sent[0]?.text.startsWith("✅")).toBe(true);
  });

  test("an edit Telegram calls 'not modified' counts as done", async () => {
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status());
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 });
    // The same text, so the fake answers "message is not modified"; the turn still ends cleanly.
    writeTurnStatus(dir, status({ state: "done", endedAt: iso(T0) }));
    const messageId = api.sent[0]?.messageId as number;
    await api.editMessageText({ chatId: TELEGRAM.chatId, messageId, text: renderTurnStatus(status({ state: "done", endedAt: iso(T0) }), T0).text, parseMode: "HTML" });
    await publisher.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 + 500 });
    expect(listTurnStatuses(dir)).toEqual([]);
  });

  test("a turn that ended before its message was posted gets the summary, before its reply", async () => {
    const publisher = createTurnStatusPublisher();
    writeTurnStatus(dir, status({ state: "done", endedAt: iso(T0 + 2_000) }));
    queueMirror(dir, "assistant", "All green.", T0 + 2_000, undefined, { reply: TARGET, turnId: "turn-1" });
    const deps = { bot: api, telegram: TELEGRAM, dir, now: () => T0 + 2_500 };
    const mirrorDeps = { ...deps, holdTurn: (turnId: string) => publisher.holdTurn(dir, turnId, T0 + 2_500) };
    await flushMirror(mirrorDeps);
    expect(api.sent).toEqual([]);
    await publisher.flush(deps);
    await flushMirror(mirrorDeps);
    expect(api.sent.map((message) => [message.text.slice(0, 1), message.replyToMessageId])).toEqual([
      ["✅", TARGET.messageId],
      ["A", TARGET.messageId],
    ]);
    expect(api.pins).toEqual([]);
  });

  test("on start, a turn left running for more than 10 minutes is finalised as stopped", async () => {
    const old = T0 - STATUS_ABANDONED_MS - 1_000;
    const first = createTurnStatusPublisher();
    writeTurnStatus(dir, status({ startedAt: iso(old), updatedAt: iso(old), progressAt: iso(old) }));
    // The first process posts it, then dies; a second turn's status was written after that and never posted.
    await first.flush({ bot: api, telegram: TELEGRAM, dir, now: () => old + 1 });
    const messageId = api.sent[0]?.messageId as number;
    writeTurnStatus(dir, status({ turnId: "never-posted", startedAt: iso(old), updatedAt: iso(old), progressAt: iso(old) }));
    const next = createTurnStatusPublisher();
    await next.flush({ bot: api, telegram: TELEGRAM, dir, now: () => T0 });
    expect(listTurnStatuses(dir)).toEqual([]);
    expect(api.sent.map((message) => [message.messageId, message.text.slice(0, 1)])).toEqual([[messageId, "⏹"]]);
    expect(existsSync(turnStatusDir(dir)) ? readdirSync(turnStatusDir(dir)) : []).toEqual([]);
  });
});

describe("the bridge carries the turn's message through the turn", () => {
  const bridge = () => createChatBridge({ env: {}, dir, relayAvailable: () => true, pollMs: 5 });

  test("a topic message: the status, the reply and its turn id answer that message", async () => {
    queueIncoming(dir, "list my PRs", Date.now(), { chatId: TARGET.chatId, messageId: TARGET.messageId, threadId: 7 });
    const chat = bridge();
    chat.listen(async () => ({ kind: "result", result: { accepted: true } }));
    await until(() => listIncoming(dir).length === 0, "the inbox to be taken", 2_000);
    chat.close();

    const turn = chat.turnStarted("list my PRs");
    const [running] = listTurnStatuses(dir);
    expect(running).toMatchObject({ state: "running", replyTo: TARGET.messageId, replyChat: TARGET.chatId });
    turn.tool("shell_exec", { command: "gh pr list" });
    turn.text("Two open.");
    turn.finish(false);

    expect(readTurnStatus(dir, running?.turnId as string)).toMatchObject({ state: "done", toolCount: 1 });
    const reply = listMirror(dir).find((entry) => entry.kind === "assistant") as unknown as Record<string, unknown>;
    expect(reply).toMatchObject({ text: "Two open.", replyTo: TARGET.messageId, turnId: running?.turnId });
  });

  test("a typed message: the status answers its 'You · in the app' mirror; a failed turn says so", () => {
    const turn = bridge().turnStarted("check the build");
    const you = listMirror(dir)[0] as unknown as Record<string, unknown>;
    const [running] = listTurnStatuses(dir);
    expect(running?.replyToKey).toBe(you["key"] as string);
    turn.finish(false, true);
    expect(readTurnStatus(dir, running?.turnId as string)?.state).toBe("failed");
  });

  test("a failed model call ends the turn failed, and the topic is told what failed instead of 'no reply'", () => {
    const turn = bridge().turnStarted("check the build");
    const [running] = listTurnStatuses(dir);
    turn.error("[error] provider deepseek: 402 Insufficient Balance\n");
    turn.finish(false);
    expect(readTurnStatus(dir, running?.turnId as string)?.state).toBe("failed");
    const notes = listMirror(dir).filter((entry) => entry.kind === "note").map((entry) => entry.text);
    expect(notes).toEqual([`${MODEL_FAILED_NOTE} provider deepseek: 402 Insufficient Balance`]);
  });

  test("one 'no reply' or 'failed' notice per topic per burst: follow-ups that end empty add none until a reply is posted", () => {
    const chat = bridge();
    const notes = (): string[] => listMirror(dir).filter((entry) => entry.kind === "note").map((entry) => entry.text);
    chat.followUpStarted(undefined).finish(false);
    chat.followUpStarted(undefined).finish(false);
    const failed = chat.followUpStarted(undefined);
    failed.error("[error] 500 upstream");
    failed.finish(false);
    expect(notes()).toEqual([EMPTY_TURN_NOTE]);
    // Another topic has its own burst.
    chat.followUpStarted("sess-1").finish(false);
    expect(notes()).toEqual([EMPTY_TURN_NOTE, EMPTY_TURN_NOTE]);
    // A reply ends the burst: the next empty turn is told again.
    const replied = chat.followUpStarted(undefined);
    replied.text("All green.");
    replied.finish(false);
    chat.followUpStarted(undefined).finish(false);
    expect(notes()).toEqual([EMPTY_TURN_NOTE, EMPTY_TURN_NOTE, EMPTY_TURN_NOTE]);
  });

  test("a message the app took but could not send is answered in its topic: not delivered, send it again", async () => {
    queueIncoming(dir, "deploy alpha", Date.now(), { chatId: TARGET.chatId, messageId: TARGET.messageId, threadId: 7 });
    const id = listIncoming(dir)[0]?.id as string;
    const chat = bridge();
    chat.listen(async () => ({ kind: "result", result: { accepted: true } }));
    await until(() => listIncoming(dir).length === 0, "the inbox to be taken", 2_000);
    chat.close();
    chat.undelivered("unknown-id");
    chat.undelivered(id);
    chat.undelivered(id);
    const sorry = listMirror(dir).filter((entry) => entry.text.includes(UNDELIVERED_NOTE));
    expect(sorry).toHaveLength(1);
    expect(sorry[0] as unknown as Record<string, unknown>).toMatchObject({ kind: "assistant", text: `⚠️ ${UNDELIVERED_NOTE}`, replyTo: TARGET.messageId });
    // The text no longer counts as delivered: the same words typed in the app are the operator's own.
    chat.turnStarted("deploy alpha").finish(false);
    expect(listMirror(dir).some((entry) => entry.kind === "you" && entry.text === "deploy alpha")).toBe(true);
  });

  test("no status while Telegram cannot be reached", () => {
    createChatBridge({ env: {}, dir, relayAvailable: () => false }).turnStarted("hello").finish(false);
    expect(listTurnStatuses(dir)).toEqual([]);
  });
});
