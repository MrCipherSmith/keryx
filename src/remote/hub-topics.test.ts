// The link to a session's topic, for readers outside serve: only while a hub runs and the session is live in it.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hubSessionTopicUrl } from "./hub-topics";
import { pollerLockPath } from "./poll-lock";
import { remoteDirPath } from "./paths";
import { makeRemoteDir } from "./remote.test-helpers";

const LIVE = { sessionId: "s1", chatId: -1001234567890, threadId: 77, status: "live" };
let dir: string;
beforeEach(() => {
  dir = makeRemoteDir();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function registry(state: string, ...records: Record<string, unknown>[]): void {
  mkdirSync(remoteDirPath(state), { recursive: true });
  writeFileSync(path.join(remoteDirPath(state), "sessions.json"), JSON.stringify({ version: 2, records }));
}
const lock = (state: string, pid = process.pid): void => writeFileSync(pollerLockPath(state), `${pid}\n`);

test("a live session of a running hub, in either place the hub keeps its state", () => {
  registry(dir, LIVE);
  lock(dir);
  expect(hubSessionTopicUrl(dir, "s1")).toBe("https://t.me/c/1234567890/77");
  expect(hubSessionTopicUrl(dir, "s2")).toBeUndefined();
  const bound = path.join(remoteDirPath(dir), "channel-state", "binding-1");
  registry(bound, { ...LIVE, sessionId: "s2", threadId: 78 });
  expect(hubSessionTopicUrl(dir, "s2")).toBe("https://t.me/c/1234567890/78");
});

test.each([
  ["orphaned", { status: "orphaned" }],
  ["being closed", { closing: true }],
  ["in a chat with no links", { chatId: -42 }],
  ["with no topic yet", { threadId: undefined }],
])("no link for a session %s", (_what, over) => {
  registry(dir, { ...LIVE, ...over });
  lock(dir);
  expect(hubSessionTopicUrl(dir, "s1")).toBeUndefined();
});

test("no link while no hub runs, or when the registry cannot be read", () => {
  registry(dir, LIVE);
  expect(hubSessionTopicUrl(dir, "s1")).toBeUndefined();
  // Above every platform's highest process id.
  lock(dir, 2 ** 30);
  expect(hubSessionTopicUrl(dir, "s1")).toBeUndefined();
  lock(dir);
  writeFileSync(path.join(remoteDirPath(dir), "sessions.json"), "{torn");
  expect(hubSessionTopicUrl(dir, "s1")).toBeUndefined();
});
