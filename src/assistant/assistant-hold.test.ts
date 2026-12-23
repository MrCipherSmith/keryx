// Which requests wait for the assistant before the owner sees a card, for how long, and what ends the wait; and the mode
// the background chat keeps over a restart.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ASSISTANT_HOLD_MS, assistantAnswersFirst, heldForAssistant, releaseToOwner } from "./assistant-hold";
import { readChatMode, writeChatMode } from "./chat-mode";
import { assistantDirPath } from "./paths";
import { replaceRightsFile } from "./rights-write";
import { request, T0 } from "./telegram.test-helpers";
import type { AssistantRequest } from "./types";

let base: string;
let dir: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-hold-")));
  dir = path.join(base, "keryx");
  mkdirSync(path.join(base, "alpha"));
  mkdirSync(dir);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const shell = (args: string, over: Partial<AssistantRequest> = {}): AssistantRequest =>
  request("r1", { project: path.join(base, "alpha"), class: "project-shell", kind: "execute", tool: "shell_exec", args, ownerAsked: true, raisedAt: new Date(T0).toISOString(), ...over });
const rights = (classes: Record<string, string>): void => {
  expect(replaceRightsFile(JSON.stringify({ version: 1, default: "suggest-only", classes, projects: {} }), dir).ok).toBe(true);
};

test("only routine work the owner asked for goes to the assistant first", () => {
  expect(assistantAnswersFirst(shell("bun test"), dir)).toBe(true);
  // Not on the short list of commands for other work, and nothing in it risks anything.
  expect(assistantAnswersFirst(shell("node scripts/report.js"), dir)).toBe(true);
  const { ownerAsked: _none, ...typed } = shell("bun test");
  expect(assistantAnswersFirst(typed, dir)).toBe(false);
  for (const owners of [shell("git push origin main"), shell("rm -rf src"), shell("bun test", { ownerRisk: "deletes files" }), shell("bun test", { operatorOnly: true }), shell("bun test", { class: "publish" })]) {
    expect({ args: owners.args, first: assistantAnswersFirst(owners, dir) }).toEqual({ args: owners.args, first: false });
  }
});

test("the rights file wins: a class it names as never or suggest-only is the owner's, its default alone is not", () => {
  rights({});
  expect(assistantAnswersFirst(shell("bun test"), dir)).toBe(true);
  for (const right of ["never", "suggest-only"]) {
    rights({ "project-shell": right });
    expect(assistantAnswersFirst(shell("bun test"), dir)).toBe(false);
  }
});

test("a card waits a minute at most, a third of a short deadline, and not after the assistant let it go", () => {
  const held = (after: number, deadlineMs = 300_000) => heldForAssistant(shell("bun test"), { dir, deadlineMs, now: T0 + after });
  expect([held(0), held(ASSISTANT_HOLD_MS - 1), held(ASSISTANT_HOLD_MS)]).toEqual([true, true, false]);
  expect([held(9_999, 30_000), held(10_000, 30_000)]).toEqual([true, false]);
  releaseToOwner(dir, "r1");
  expect(held(0)).toBe(false);
});

test("the background chat's mode is kept, and a file that holds none is no mode", () => {
  expect(readChatMode(dir)).toBeUndefined();
  writeChatMode(dir, "trust");
  expect(readChatMode(dir)).toBe("trust");
  rmSync(path.join(assistantDirPath(dir), "chat-mode"));
  writeFileSync(path.join(assistantDirPath(dir), "chat-mode"), "root\n", { mode: 0o600 });
  expect(readChatMode(dir)).toBeUndefined();
});
