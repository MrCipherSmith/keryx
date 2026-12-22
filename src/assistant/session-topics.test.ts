// Topics: one per driven session (cards in the machine topic, a copy in the session's topic), presses and replies in
// either topic, recreation, the "(gone)" cleanup, and the earlier design's project topics.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { requestStatus, resolveRequest } from "./broker";
import { createCallbackHandler, MAX_CLOSE_ATTEMPTS } from "./callbacks";
import { readEscalation } from "./escalation";
import { listProjectTopics, repositoryRoot, saveProjectTopic } from "./project-topics";
import { listSessionTopics, readSessionTopic, sessionTopicName } from "./session-topics";
import { ensureSessionTopic } from "./telegram-topic";
import { closeGoneTopics } from "./topic-cleanup";
import { DEADLINE_MS, makeDir, post, press, T0, TELEGRAM } from "./telegram.test-helpers";
import { ASSISTANT_CHAT_ASKER, SETTLED_BY_SESSION_REASON, type AssistantRequest } from "./types";

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("session-topics");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const topicOf = (threadId: number): string | undefined => api.topics().find((topic) => topic.messageThreadId === threadId)?.name;
const handler = () => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 30_000 });
const drive = (sessionId: string, project = "/work/app", title?: string): Promise<number> =>
  ensureSessionTopic(api, dir, TELEGRAM.chatId, { sessionId, project, ...(title === undefined ? {} : { title }) });
const unavailable = (method: string): BotApiError => new BotApiError("network", `${method}: request failed`);

const ASK: Partial<AssistantRequest> = {
  kind: "ask",
  tool: "_keryx/ask_user",
  class: "question-clarify",
  args: { question: "Which?", options: [{ id: "a", label: "A", description: "", recommended: true }], allowFreeform: true },
};

describe("topic per driven session", () => {
  test("a card of a session nobody drives goes to the machine topic only, and creates no topic of its own", async () => {
    const posted = await post(api, dir, "r1", { sessionId: "free-session", project: "/work/app" });
    expect(topicOf(posted.threadId)).toBe(TELEGRAM.topicName);
    expect(api.topics()).toHaveLength(1);
    expect(readEscalation("r1", dir)?.copies).toBeUndefined();
  });

  test("a card of a driven session goes to the machine topic and a copy to the session's topic", async () => {
    const sessionThread = await drive("driven-1", "/work/app", "Cart bug");
    const posted = await post(api, dir, "r1", { sessionId: "driven-1", project: "/work/app" });
    expect(topicOf(posted.threadId)).toBe(TELEGRAM.topicName);
    expect(topicOf(sessionThread)).toBe("app · Cart bug");
    const record = readEscalation("r1", dir);
    expect(record?.copies?.map((copy) => copy.threadId)).toEqual([sessionThread]);
    const main = api.sent.find((message) => message.messageId === posted.messageId);
    const copy = api.sent.find((message) => message.messageId === record?.copies?.[0]?.messageId);
    expect(copy?.text).toBe(main?.text as string);
    expect(copy?.inlineKeyboard).toEqual(main?.inlineKeyboard as never);
  });

  test("the assistant's own chat never gets a copy, whatever its session id", async () => {
    await drive("s1");
    await post(api, dir, "r1", { asker: ASSISTANT_CHAT_ASKER, class: "self-request", sessionId: "s1" });
    expect(readEscalation("r1", dir)?.copies).toBeUndefined();
  });

  test("a press in the session's topic answers, and both messages end the same way", async () => {
    await drive("driven-1");
    await post(api, dir, "r1", { sessionId: "driven-1" });
    const copy = readEscalation("r1", dir)?.copies?.[0];
    await handler().handle([press(api, "allow", "r1", { messageId: copy?.messageId ?? 0, threadId: copy?.threadId ?? 0 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
    const record = readEscalation("r1", dir);
    const edited = api.edits.filter((edit) => edit.kind === "text").map((edit) => edit.messageId);
    expect(edited.sort()).toEqual([record?.messageId ?? -1, copy?.messageId ?? -1].sort());
    // A second press, in the other topic, finds it answered: the first answer counts.
    await handler().handle([press(api, "deny", "r1", { messageId: record?.messageId ?? 0 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
  });

  test("a copy whose closing edit failed on the network is recorded and edited by a later sweep, even after a restart", async () => {
    await drive("driven-1");
    await post(api, dir, "r1", { sessionId: "driven-1" });
    const copy = readEscalation("r1", dir)?.copies?.[0];
    const realEdit = api.editMessageText.bind(api);
    let copyEditsFailing = true;
    api.editMessageText = async (params) => {
      if (copyEditsFailing && params.messageId === copy?.messageId) throw unavailable("editMessageText");
      return realEdit(params);
    };
    await handler().handle([press(api, "allow", "r1")]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
    const copyEdited = () => api.edits.filter((edit) => edit.kind === "text" && edit.messageId === copy?.messageId);
    expect(copyEdited()).toEqual([]);
    expect(readEscalation("r1", dir)?.copyEdit?.copies.map((owed) => owed.messageId)).toEqual([copy?.messageId ?? -1]);

    // The network is back; a restarted process's sweep finds the owed edit on the record and makes it.
    copyEditsFailing = false;
    await handler().sweep();
    expect(copyEdited()).toHaveLength(1);
    expect(readEscalation("r1", dir)?.copyEdit).toBeUndefined();
    // Nothing is owed any more: a further sweep edits nothing.
    await handler().sweep();
    expect(copyEdited()).toHaveLength(1);
  });

  test("a copy that keeps failing is given up after the attempt cap", async () => {
    await drive("driven-1");
    await post(api, dir, "r1", { sessionId: "driven-1" });
    const copy = readEscalation("r1", dir)?.copies?.[0];
    const realEdit = api.editMessageText.bind(api);
    let copyTries = 0;
    api.editMessageText = async (params) => {
      if (params.messageId === copy?.messageId) {
        copyTries += 1;
        throw unavailable("editMessageText");
      }
      return realEdit(params);
    };
    await handler().handle([press(api, "allow", "r1")]);
    // A fresh handler each pass: no backoff carried over, as after a restart.
    for (let pass = 0; pass < MAX_CLOSE_ATTEMPTS + 2; pass += 1) await handler().sweep();
    expect(copyTries).toBe(1 + MAX_CLOSE_ATTEMPTS);
    expect(readEscalation("r1", dir)?.copyEdit).toBeUndefined();
  });

  test("a row its session closed elsewhere is closed in both topics by the sweep", async () => {
    await drive("driven-1");
    await post(api, dir, "r1", { sessionId: "driven-1" });
    resolveRequest("r1", { status: "dropped", reason: SETTLED_BY_SESSION_REASON }, dir);
    await handler().sweep();
    const record = readEscalation("r1", dir);
    const edited = api.edits.filter((edit) => edit.kind === "text").map((edit) => edit.messageId);
    expect(edited.sort()).toEqual([record?.messageId ?? -1, record?.copies?.[0]?.messageId ?? -1].sort());
  });

  test("an Other answer prompt goes to the topic it was pressed in and takes the reply there", async () => {
    const sessionThread = await drive("driven-1");
    await post(api, dir, "r1", { ...ASK, sessionId: "driven-1" });
    const copy = readEscalation("r1", dir)?.copies?.[0];
    const h = handler();
    await h.handle([press(api, "other", "r1", { messageId: copy?.messageId ?? 0, threadId: sessionThread })]);
    expect(api.sent.at(-1)?.messageThreadId).toBe(sessionThread);
    expect(api.sent.at(-1)?.forceReply).toBeDefined();
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "own words", threadId: sessionThread })]);
    expect(requestStatus("r1", dir)).toMatchObject({ resolution: { answer: { decision: "other", text: "own words" } } });
  });

  test("a session topic deleted in Telegram is created again under its name, and the card still goes out", async () => {
    const first = await drive("driven-1", "/work/app", "Cart bug");
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: first });
    await post(api, dir, "r1", { sessionId: "driven-1" });
    const again = readSessionTopic(dir, "driven-1", TELEGRAM.chatId);
    expect(again?.threadId).not.toBe(first);
    expect(topicOf(again?.threadId ?? 0)).toBe("app · Cart bug");
    expect(readEscalation("r1", dir)?.copies?.[0]?.threadId).toBe(again?.threadId as number);
  });

  test("a copy that cannot be posted does not stop the card", async () => {
    await drive("driven-1");
    await post(api, dir, "r0", { sessionId: "free" }); // the machine topic exists
    // The machine topic's send goes through; the copy's send fails on the network.
    const realSend = api.sendMessage.bind(api);
    let sends = 0;
    api.sendMessage = async (params) => {
      sends += 1;
      if (sends === 2) throw unavailable("sendMessage");
      return realSend(params);
    };
    const posted = await post(api, dir, "r1", { sessionId: "driven-1" });
    expect(posted.messageId).toBeGreaterThan(0);
    expect(readEscalation("r1", dir)?.copies).toBeUndefined();
  });

  test("the name is the project folder and the title, or the session id's start, within Telegram's limit", () => {
    expect(sessionTopicName({ sessionId: "abcdef0123456789", project: "/work/app" })).toBe("app · abcdef01");
    expect(sessionTopicName({ sessionId: "x", project: "/work/app", title: "Fix\nthe   cart" })).toBe("app · Fix the cart");
    expect(sessionTopicName({ sessionId: "x", project: "/work/app", title: "t".repeat(300) })).toHaveLength(128);
  });
});

describe("closeGoneTopics", () => {
  // One set per test, as the assistant process keeps one for its life.
  let missing: Set<string>;
  beforeEach(() => {
    missing = new Set();
  });
  /** Two passes: a folder must be missing on two consecutive ones before its topic is retired. */
  const closeGone = async (): Promise<number[]> => [...(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })), ...(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing }))];

  test("a folder missing on one pass only is not retired: it may be back on the next", async () => {
    const project = path.join(dir, "flaky");
    const thread = await drive("s-flaky", project);
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toEqual([]);
    mkdirSync(project);
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toEqual([]);
    rmSync(project, { recursive: true });
    // Missing again: this is a first sighting, not the second.
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toEqual([]);
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toEqual([thread]);
    expect(api.closedTopics).toHaveLength(1);
  });

  test("a project on a volume that is not mounted (its parent folder missing too) is never retired", async () => {
    await drive("s-volume", path.join(dir, "unmounted-volume", "code", "app"));
    expect(await closeGone()).toEqual([]);
    expect(await closeGone()).toEqual([]);
    expect(api.renamedTopics).toEqual([]);
    expect(api.closedTopics).toEqual([]);
  });

  test("renames and closes the topics of gone projects, session and earlier-design ones, once", async () => {
    const live = path.join(dir, "live-project");
    mkdirSync(live);
    const liveThread = await drive("s-live", live, "Kept");
    const goneThread = await drive("s-gone", path.join(dir, "gone-project"), "Old");
    const oldProject = (await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "legacy" })).message_thread_id;
    saveProjectTopic(dir, { project: path.join(dir, "legacy-gone"), chatId: TELEGRAM.chatId, threadId: oldProject, name: "legacy" });

    // The first pass only notes the missing folders.
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toEqual([]);
    const closed = await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing });
    expect(closed.sort()).toEqual([goneThread, oldProject].sort());
    expect(api.renamedTopics).toEqual([
      { messageThreadId: goneThread, name: "gone-project · Old (gone)" },
      { messageThreadId: oldProject, name: "legacy (gone)" },
    ]);
    expect(api.closedTopics.map((topic) => topic.messageThreadId).sort()).toEqual([goneThread, oldProject].sort());
    expect(listSessionTopics(dir).find((record) => record.threadId === liveThread)?.closed).toBeUndefined();
    // Closed records are not offered for posting any more, and a second pass does nothing.
    expect(readSessionTopic(dir, "s-gone", TELEGRAM.chatId)).toBeUndefined();
    expect(listProjectTopics(dir)[0]?.closed).toBe(true);
    expect(await closeGone()).toEqual([]);
  });

  test("a network failure leaves the topic open for the next pass", async () => {
    await drive("s-gone", path.join(dir, "gone"));
    api.failNext("editForumTopic", unavailable("editForumTopic"));
    expect(await closeGone()).toEqual([]);
    expect(await closeGoneTopics({ bot: api, telegram: TELEGRAM, dir, missing })).toHaveLength(1);
  });

  test("a message in a closed topic gets the hint instead of reaching the chat", async () => {
    const thread = await drive("s-gone", path.join(dir, "gone"));
    await closeGone();
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "still there?", threadId: thread })]);
    expect(api.sent.at(-1)?.text).toContain("The assistant does not read this topic");
    expect(api.sent.at(-1)?.messageThreadId).toBe(thread);
  });

  test("a message in a topic of the remote hub's session gets no hint", async () => {
    const topic = await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "keryx-1234" });
    mkdirSync(path.join(dir, "remote"), { recursive: true });
    writeFileSync(path.join(dir, "remote", "sessions.json"), JSON.stringify({ version: 2, records: [{ name: "keryx-1234", chatId: TELEGRAM.chatId, threadId: topic.message_thread_id }] }));
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "run the tests", threadId: topic.message_thread_id })]);
    expect(api.sent).toHaveLength(0);
  });
});

describe("repositoryRoot", () => {
  test("follows the gitdir line of a plain git worktree, and leaves anything else as it is", () => {
    const main = path.join(dir, "repo");
    const worktree = path.join(dir, "repo-feature");
    mkdirSync(path.join(main, ".git", "worktrees", "repo-feature"), { recursive: true });
    mkdirSync(worktree);
    writeFileSync(path.join(worktree, ".git"), `gitdir: ${path.join(main, ".git", "worktrees", "repo-feature")}\n`);

    expect(repositoryRoot(worktree)).toBe(main);
    expect(repositoryRoot(main)).toBe(main);
    expect(repositoryRoot("/nowhere/at/all")).toBe("/nowhere/at/all");
    expect(repositoryRoot("/work/app/.keryx/worktrees/child")).toBe("/work/app");
  });
});
