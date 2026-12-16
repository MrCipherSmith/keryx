// T7: the assistant's own bot token and Telegram settings. The token is the assistant's, owner-only,
// never echoed; a missing configuration leaves Telegram idle instead of failing.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { FakeBotApi } from "../remote/fake-bot-api";
import { fileMode } from "../remote/remote.test-helpers";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { loadAssistantConfig } from "./config";
import { assistantBotTokenPath, assistantConfigPath, ensureAssistantDir } from "./paths";
import { saveAssistantTelegramConfig } from "./config-write";
import { loadAssistantBot, loadAssistantBotToken, saveAssistantBotToken, telegramStatus } from "./telegram-config";
import { makeDir } from "./telegram.test-helpers";

let dir: string;
beforeEach(() => {
  dir = makeDir("tgconfig");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Shaped like a bot token, and not one.
const TOKEN = "123456789:AAFakeTokenForTestsOnly_abcdefghij";

describe("the bot token file", () => {
  test("is written owner-only and read back; the assistant's file, not the hub's", () => {
    expect(saveAssistantBotToken(TOKEN, dir)).toEqual({ ok: true });
    expect(fileMode(assistantBotTokenPath(dir))).toBe(0o600);
    expect(assistantBotTokenPath(dir)).toContain("assistant");
    expect(loadAssistantBotToken(dir)).toEqual({ ok: true, value: TOKEN });
  });

  test("a value that is not a token is refused without being echoed", () => {
    const result = saveAssistantBotToken("not-a-token-at-all", dir);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("not-a-token-at-all");
    expect(loadAssistantBotToken(dir)).toMatchObject({ ok: false, reason: "absent" });
  });

  test("a file that others can read is refused, and the reason names the fix, not the token", () => {
    saveAssistantBotToken(TOKEN, dir);
    chmodSync(assistantBotTokenPath(dir), 0o644);
    const result = loadAssistantBotToken(dir);
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect(JSON.stringify(result)).toContain("chmod 600");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  test("a file that holds something else is refused without echoing it", () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantBotTokenPath(dir), "hunter2-not-a-token\n");
    const result = loadAssistantBotToken(dir);
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });
});

describe("the telegram block of config.json", () => {
  test("is written, validated and loaded; other keys keep their place", () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), `${JSON.stringify({ deadlineSeconds: 45 })}\n`);
    expect(saveAssistantTelegramConfig({ chatId: -1001234567890, allowedUserIds: [4242, 4242, 7], topicName: "Ops assistant" }, dir)).toEqual({ ok: true });

    const loaded = loadAssistantConfig(dir);
    expect(loaded).toMatchObject({ ok: true, config: { deadlineSeconds: 45, telegram: { chatId: -1001234567890, allowedUserIds: [4242, 7], topicName: "Ops assistant" } } });
    // No model id and no token anywhere in the file.
    const text = readFileSync(assistantConfigPath(dir), "utf8");
    expect(text).not.toContain("token");
  });

  test("a bad value is refused and the file is not touched", () => {
    expect(saveAssistantTelegramConfig({ chatId: 0, allowedUserIds: [1] }, dir).ok).toBe(false);
    expect(saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [] }, dir).ok).toBe(false);
    expect(saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [-5] }, dir).ok).toBe(false);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, source: "defaults" });
  });

  test("an unknown key inside the block is still rejected at load", () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), `${JSON.stringify({ telegram: { token: "x" } })}\n`);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: false });
  });
});

describe("loadAssistantBot", () => {
  test("is `not-configured` when nothing is set, so the assistant idles on Telegram", () => {
    expect(loadAssistantBot(dir)).toMatchObject({ ok: false, reason: "not-configured" });
    expect(telegramStatus(dir)).toMatchObject({ state: "not-configured" });
  });

  test("is `not-configured` when the chat is set but there is no token file", () => {
    saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1] }, dir);
    expect(loadAssistantBot(dir)).toMatchObject({ ok: false, reason: "not-configured" });
  });

  test("is `invalid` when the config file cannot be used", () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), "{ not json");
    expect(loadAssistantBot(dir)).toMatchObject({ ok: false, reason: "invalid" });
    expect(telegramStatus(dir)).toMatchObject({ state: "invalid" });
  });

  test("returns a bot and the resolved topic name once both files are set", () => {
    saveAssistantBotToken(TOKEN, dir);
    saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1] }, dir);
    const loaded = loadAssistantBot(dir, { hostname: () => "alpha" });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.telegram).toEqual({ chatId: -100, allowedUserIds: [1], topicName: "alpha assistant" });
    const status = telegramStatus(dir, () => "alpha");
    expect(status).toEqual({ state: "configured", tokenSet: true, chatId: -100, topicName: "alpha assistant", allowedUsers: 1 });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });

  // Review r1 F-054: the status view builder asked the token file directly; the status model now carries `tokenSet`,
  // in every state, so a surface reads one model.
  test("F-054: the status model says whether the token file is usable, in every state", () => {
    expect(telegramStatus(dir)).toMatchObject({ state: "not-configured", tokenSet: false });
    saveAssistantBotToken(TOKEN, dir);
    // A token before the chat is set: not configured, but the token is there.
    expect(telegramStatus(dir)).toMatchObject({ state: "not-configured", tokenSet: true });
    saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1] }, dir);
    expect(telegramStatus(dir)).toMatchObject({ state: "configured", tokenSet: true });
    chmodSync(assistantBotTokenPath(dir), 0o644);
    expect(telegramStatus(dir)).toMatchObject({ state: "invalid", tokenSet: false });
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), "{ not json");
    expect(telegramStatus(dir)).toMatchObject({ state: "invalid", tokenSet: false });
  });

  test("an unusable config.json still reports a usable token as set", () => {
    saveAssistantBotToken(TOKEN, dir);
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantConfigPath(dir), "{ not json");
    expect(telegramStatus(dir)).toMatchObject({ state: "invalid", tokenSet: true });
  });

  test("an injected client replaces the token file", () => {
    saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1] }, dir);
    const api = new FakeBotApi();
    const loaded = loadAssistantBot(dir, { api });
    expect(loaded.ok && loaded.bot === api).toBe(true);
  });
});
