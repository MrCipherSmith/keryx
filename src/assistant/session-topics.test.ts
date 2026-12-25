// A session's card is in the machine topic and links to the hub's topic of that session. What is left of the assistant's
// own session and project topics: cards that have a copy there, and the pass that closes them.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { pollerLockPath } from "../remote/poll-lock";
import { OWNER_ID } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { requestStatus, resolveRequest } from "./broker";
import { createCallbackHandler, MAX_CLOSE_ATTEMPTS } from "./callbacks";
import { readDrivenSessions } from "./driven-sessions";
import { readEscalation, writeEscalation } from "./escalation";
import { listProjectTopics, repositoryRoot, saveProjectTopic } from "./project-topics";
import { listSessionTopics, saveSessionTopic } from "./session-topics";
import { closeMovedTopics, migrationRetryMs, movedName } from "./topic-migration";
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
/** A topic the earlier design opened for a session. */
async function openTopic(sessionId: string, name: string): Promise<number> {
  const threadId = (await api.createForumTopic({ chatId: TELEGRAM.chatId, name })).message_thread_id;
  saveSessionTopic(dir, { sessionId, project: "/work/app", chatId: TELEGRAM.chatId, threadId, name });
  return threadId;
}
/** A supergroup's chat id: only such a chat has links to its topics. */
const LINKABLE = -1001234567890;
/** A hub that runs (this process holds its lock) with these records in its registry. */
function hubHolds(records: Record<string, unknown>[]): void {
  mkdirSync(path.join(dir, "remote"), { recursive: true });
  writeFileSync(path.join(dir, "remote", "sessions.json"), JSON.stringify({ version: 2, records }));
  writeFileSync(pollerLockPath(dir), `${process.pid}\n`);
}
const unavailable = (method: string): BotApiError => new BotApiError("network", `${method}: request failed`);

const ASK: Partial<AssistantRequest> = {
  kind: "ask",
  tool: "_keryx/ask_user",
  class: "question-clarify",
  args: { question: "Which?", options: [{ id: "a", label: "A", description: "", recommended: true }], allowFreeform: true },
};

/** A card of the earlier design: posted in the machine topic, with a copy in the session's topic. */
async function postWithCopy(id: string, over: Partial<AssistantRequest> = {}): Promise<{ threadId: number; messageId: number }> {
  const threadId = await openTopic("driven-1", "app · Cart bug");
  await post(api, dir, id, { sessionId: "driven-1", project: "/work/app", ...over });
  const record = readEscalation(id, dir)!;
  const main = api.sent.find((message) => message.messageId === record.messageId)!;
  const copy = await api.sendMessage({ chatId: TELEGRAM.chatId, messageThreadId: threadId, text: main.text, ...(main.inlineKeyboard === undefined ? {} : { inlineKeyboard: main.inlineKeyboard }) });
  writeEscalation({ ...record, copies: [{ chatId: TELEGRAM.chatId, threadId, messageId: copy.message_id }] }, dir);
  return { threadId, messageId: copy.message_id };
}

describe("a card of a project session", () => {
  test("goes to the machine topic only, whether or not the session had a topic; no topic is created for it", async () => {
    const old = await openTopic("driven-1", "app · Cart bug");
    const posted = await post(api, dir, "r1", { sessionId: "driven-1", project: "/work/app" });
    await post(api, dir, "r2", { sessionId: "free-session", project: "/work/app" });
    expect(topicOf(posted.threadId)).toBe(TELEGRAM.topicName);
    expect(api.sentTo(posted.threadId)).toHaveLength(2);
    expect(api.sentTo(old)).toEqual([]);
    expect(api.topics()).toHaveLength(2);
    expect(readEscalation("r1", dir)?.copies).toBeUndefined();
  });

  test("links to the hub's topic of the session while the hub runs, under its answer buttons", async () => {
    hubHolds([{ sessionId: "shared-1", chatId: LINKABLE, threadId: 77, status: "live" }]);
    const rows = async (id: string, over: Partial<AssistantRequest>) => {
      const { messageId } = await post(api, dir, id, over);
      return api.message(messageId)?.inlineKeyboard ?? [];
    };
    const linked = await rows("r1", { sessionId: "shared-1" });
    const plain = await rows("r2", { sessionId: "free-session" });
    expect(linked.at(-1)).toEqual([{ text: "Open the session's topic", url: "https://t.me/c/1234567890/77" }]);
    expect(linked).toHaveLength(plain.length + 1);
    // The assistant's own chat has no topic of the hub's, whatever its session id.
    expect((await rows("r3", { asker: ASSISTANT_CHAT_ASKER, class: "self-request", sessionId: "shared-1" })).flat().some((button) => button.url !== undefined)).toBe(false);
    rmSync(pollerLockPath(dir));
    expect(await rows("r4", { sessionId: "shared-1" })).toHaveLength(plain.length);
  });
});

describe("a card the earlier design copied into the session's topic", () => {
  test("a press on the copy answers, and both messages end the same way", async () => {
    const copy = await postWithCopy("r1");
    await handler().handle([press(api, "allow", "r1", copy)]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
    const record = readEscalation("r1", dir);
    const edited = api.edits.filter((edit) => edit.kind === "text").map((edit) => edit.messageId);
    expect(edited.sort()).toEqual([record?.messageId ?? -1, copy.messageId].sort());
    // A second press, in the other topic, finds it answered: the first answer counts.
    await handler().handle([press(api, "deny", "r1", { messageId: record?.messageId ?? 0 })]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
  });

  test("a copy whose closing edit failed on the network is recorded and edited by a later sweep, even after a restart", async () => {
    const copy = await postWithCopy("r1");
    const realEdit = api.editMessageText.bind(api);
    let copyEditsFailing = true;
    api.editMessageText = async (params) => {
      if (copyEditsFailing && params.messageId === copy.messageId) throw unavailable("editMessageText");
      return realEdit(params);
    };
    await handler().handle([press(api, "allow", "r1")]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered" });
    const copyEdited = () => api.edits.filter((edit) => edit.kind === "text" && edit.messageId === copy.messageId);
    expect(copyEdited()).toEqual([]);
    expect(readEscalation("r1", dir)?.copyEdit?.copies.map((owed) => owed.messageId)).toEqual([copy.messageId]);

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
    const copy = await postWithCopy("r1");
    const realEdit = api.editMessageText.bind(api);
    let copyTries = 0;
    api.editMessageText = async (params) => {
      if (params.messageId === copy.messageId) {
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
    const copy = await postWithCopy("r1");
    resolveRequest("r1", { status: "dropped", reason: SETTLED_BY_SESSION_REASON }, dir);
    await handler().sweep();
    const edited = api.edits.filter((edit) => edit.kind === "text").map((edit) => edit.messageId);
    expect(edited.sort()).toEqual([readEscalation("r1", dir)?.messageId ?? -1, copy.messageId].sort());
  });

  test("an Other answer prompt goes to the topic it was pressed in and takes the reply there", async () => {
    const copy = await postWithCopy("r1", ASK);
    const h = handler();
    await h.handle([press(api, "other", "r1", copy)]);
    expect(api.sent.at(-1)?.messageThreadId).toBe(copy.threadId);
    expect(api.sent.at(-1)?.forceReply).toBeDefined();
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "own words", threadId: copy.threadId })]);
    expect(requestStatus("r1", dir)).toMatchObject({ resolution: { answer: { decision: "other", text: "own words" } } });
  });
});

describe("closeMovedTopics", () => {
  const events: string[] = [];
  beforeEach(() => events.splice(0));
  const migrate = (telegram = TELEGRAM) => closeMovedTopics({ bot: api, telegram, dir, onEvent: (event, detail) => events.push(`${event}: ${detail}`) });
  const textsIn = (threadId: number) => api.sentTo(threadId).map((message) => message.text);

  test("each session and project topic gets one last message, the mark, and is closed; a second pass does nothing", async () => {
    const session = await openTopic("s-1", "app · Cart bug");
    const project = (await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "legacy" })).message_thread_id;
    saveProjectTopic(dir, { project: "/work/legacy", chatId: TELEGRAM.chatId, threadId: project, name: "legacy" });

    expect(await migrate()).toBe(true);
    expect(textsIn(session)).toEqual([`This topic is closed: the assistant no longer keeps a topic for each session. Write to the assistant in “${TELEGRAM.topicName}”.`]);
    expect(textsIn(project)).toEqual([`This topic is closed: the assistant no longer keeps a topic for each project. Write to the assistant in “${TELEGRAM.topicName}”.`]);
    expect(api.renamedTopics).toEqual([
      { messageThreadId: session, name: "app · Cart bug (moved)" },
      { messageThreadId: project, name: "legacy (moved)" },
    ]);
    expect(api.closedTopics.map((topic) => topic.messageThreadId)).toEqual([session, project]);
    expect(listSessionTopics(dir)[0]).toMatchObject({ closed: true, name: "app · Cart bug (moved)" });
    expect(listProjectTopics(dir)[0]).toMatchObject({ closed: true });
    expect(events).toEqual([`topic-migrated: ${session}`, `topic-migrated: ${project}`]);
    expect(api.callCount("deleteForumTopic")).toBe(0);

    const calls = api.calls.length;
    expect(await migrate()).toBe(true);
    expect(api.calls).toHaveLength(calls);
  });

  test("the last message links to the hub's topic of a shared session", async () => {
    const session = await openTopic("shared-1", "app · Cart bug");
    hubHolds([{ sessionId: "shared-1", chatId: LINKABLE, threadId: 77, status: "live" }]);
    await migrate();
    expect(textsIn(session)[0]).toEndWith("\nWork in this session here: https://t.me/c/1234567890/77");
  });

  test.each(["sendMessage", "editForumTopic", "closeForumTopic"] as const)("a network failure of %s leaves the topic for a later pass, and the message is posted once", async (method) => {
    const session = await openTopic("s-1", "app · Cart bug");
    api.failNext(method, unavailable(method));
    expect(await migrate()).toBe(false);
    expect(listSessionTopics(dir)[0]?.closed).toBeUndefined();
    expect(await migrate()).toBe(true);
    expect(textsIn(session)).toHaveLength(1);
    expect(listSessionTopics(dir)[0]).toMatchObject({ closed: true, name: "app · Cart bug (moved)" });
  });

  test("a topic deleted in Telegram is marked closed and does not hold up the next one", async () => {
    const gone = await openTopic("s-1", "app · One");
    const second = await openTopic("s-2", "app · Two");
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: gone });
    expect(await migrate()).toBe(true);
    expect(api.closedTopics.map((topic) => topic.messageThreadId)).toContain(second);
    expect(listSessionTopics(dir).every((record) => record.closed === true)).toBe(true);
  });

  test("a topic Telegram refuses to close stays open in the record and is closed by a later pass", async () => {
    const first = await openTopic("s-1", "app · One");
    const second = await openTopic("s-2", "app · Two");
    api.failNext("closeForumTopic", new BotApiError("rejected", "closeForumTopic: Bad Request: not enough rights to manage topics", { status: 400 }));
    expect(await migrate()).toBe(false);
    expect(listSessionTopics(dir).map((record) => record.closed)).toEqual([undefined, true]);
    expect(await migrate()).toBe(true);
    expect(listSessionTopics(dir).every((record) => record.closed === true)).toBe(true);
    expect(api.closedTopics.map((topic) => topic.messageThreadId)).toEqual([second, first]);
    expect(textsIn(first)).toHaveLength(1);
  });

  test("a topic already closed in Telegram counts as closed, and the wait between unfinished passes grows to an hour", async () => {
    await openTopic("s-1", "app · One");
    api.failNext("closeForumTopic", new BotApiError("rejected", "closeForumTopic: Bad Request: TOPIC_NOT_MODIFIED", { status: 400 }));
    expect(await migrate()).toBe(true);
    expect(listSessionTopics(dir)[0]?.closed).toBe(true);
    expect([1, 2, 3, 20].map(migrationRetryMs)).toEqual([60_000, 120_000, 240_000, 3_600_000]);
  });

  test("topics of another chat are not touched", async () => {
    await openTopic("s-1", "app · One");
    expect(await migrate({ ...TELEGRAM, chatId: TELEGRAM.chatId - 1 })).toBe(true);
    expect(listSessionTopics(dir)[0]?.closed).toBeUndefined();
    expect(api.sent).toEqual([]);
  });

  test("the sessions stay known as driven ones after their topics are closed", async () => {
    await openTopic("s-1", "app · Cart bug");
    await migrate();
    expect(readDrivenSessions(dir).records).toEqual([{ sessionId: "s-1", project: "/work/app", name: "app · Cart bug" }]);
  });

  test("a message in a closed topic gets the hint instead of reaching the chat", async () => {
    const thread = await openTopic("s-1", "app · Cart bug");
    await migrate();
    await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "still there?", threadId: thread })]);
    expect(api.sent.at(-1)?.text).toContain("The assistant does not read this topic");
    expect(api.sent.at(-1)?.messageThreadId).toBe(thread);
  });

  test("the mark fits Telegram's limit and is set once", () => {
    expect(movedName("t".repeat(128))).toHaveLength(128);
    expect(movedName("t".repeat(128))).toEndWith("… (moved)");
    expect(movedName("app (moved)")).toBe("app (moved)");
  });
});

test("a message in a topic of the remote hub's session gets no hint", async () => {
  const topic = await api.createForumTopic({ chatId: TELEGRAM.chatId, name: "keryx-1234" });
  hubHolds([{ name: "keryx-1234", chatId: TELEGRAM.chatId, threadId: topic.message_thread_id }]);
  await handler().handle([api.pushMessage({ fromId: OWNER_ID, text: "run the tests", threadId: topic.message_thread_id })]);
  expect(api.sent).toHaveLength(0);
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
