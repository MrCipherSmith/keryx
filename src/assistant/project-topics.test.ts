// One forum topic per project: routing, reuse, names, recreation, and presses and replies in every topic.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID } from "../remote/remote.test-helpers";
import { requestStatus } from "./broker";
import { createCallbackHandler } from "./callbacks";
import { repositoryRoot } from "./project-topics";
import { DEADLINE_MS, makeDir, post, press, T0, TELEGRAM } from "./telegram.test-helpers";
import { ASSISTANT_CHAT_ASKER, type AssistantRequest } from "./types";

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("project-topics");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const topicOf = (threadId: number): string | undefined => api.topics().find((topic) => topic.messageThreadId === threadId)?.name;
const handler = () => createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 30_000 });

const ASK: Partial<AssistantRequest> = {
  kind: "ask",
  tool: "_keryx/ask_user",
  class: "question-clarify",
  args: { question: "Which?", options: [{ id: "a", label: "A", description: "", recommended: true }], allowFreeform: true },
};

describe("topic per project", () => {
  test("each project gets its own topic once, and worktrees of a repository share it", async () => {
    const first = await post(api, dir, "r1", { project: "/work/app" });
    const other = await post(api, dir, "r2", { project: "/work/site" });
    const worktree = await post(api, dir, "r3", { project: "/work/app/.claude/worktrees/fix" });

    expect(topicOf(first.threadId)).toBe("app");
    expect(topicOf(other.threadId)).toBe("site");
    expect(worktree.threadId).toBe(first.threadId);
    expect(api.topics()).toHaveLength(2);
  });

  test("the assistant's own chat and a request without a project use the machine topic", async () => {
    const chat = await post(api, dir, "r1", { asker: ASSISTANT_CHAT_ASKER, class: "self-request" });
    const none = await post(api, dir, "r2", { project: "" });

    expect(topicOf(chat.threadId)).toBe(TELEGRAM.topicName);
    expect(none.threadId).toBe(chat.threadId);
  });

  test("two projects with one folder name keep two topics, told apart by the parent folder", async () => {
    const first = await post(api, dir, "r1", { project: "/work/app" });
    const second = await post(api, dir, "r2", { project: "/play/app" });

    expect(second.threadId).not.toBe(first.threadId);
    expect(topicOf(second.threadId)).toBe("app (play)");
  });

  test("a topic deleted in Telegram is created again and then reused", async () => {
    const first = await post(api, dir, "r1");
    await api.deleteForumTopic({ chatId: TELEGRAM.chatId, messageThreadId: first.threadId });

    const second = await post(api, dir, "r2");
    const third = await post(api, dir, "r3");

    expect(second.threadId).not.toBe(first.threadId);
    expect(topicOf(second.threadId)).toBe("app");
    expect(third.threadId).toBe(second.threadId);
  });

  test("a press works in every project topic", async () => {
    const a = await post(api, dir, "r1", { project: "/work/app" });
    const b = await post(api, dir, "r2", { project: "/work/site" });
    await handler().handle([press(api, "allow", "r1", a), press(api, "deny", "r2", b)]);

    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" } } });
    expect(requestStatus("r2", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "deny" } } });
  });

  test("Other answer prompts in two topics wait side by side, each taking the reply in its own topic", async () => {
    const a = await post(api, dir, "r1", { ...ASK, project: "/work/app" });
    const b = await post(api, dir, "r2", { ...ASK, project: "/work/site" });
    const h = handler();
    await h.handle([press(api, "other", "r1", a), press(api, "other", "r2", b)]);
    expect(api.sent.slice(2).map((message) => message.messageThreadId)).toEqual([a.threadId, b.threadId]);

    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "first words", threadId: a.threadId })]);
    await h.handle([api.pushMessage({ fromId: OWNER_ID, text: "second words", threadId: b.threadId })]);

    expect(requestStatus("r1", dir)).toMatchObject({ resolution: { answer: { decision: "other", text: "first words" } } });
    expect(requestStatus("r2", dir)).toMatchObject({ resolution: { answer: { decision: "other", text: "second words" } } });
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
