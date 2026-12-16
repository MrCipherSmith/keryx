import { describe, expect, test } from "bun:test";
import { renderStatusText, telegramViewOf, TELEGRAM_HOST, type AssistantStatusView } from "./display";
import type { TelegramStatus } from "./telegram-config";

const AT = "2026-12-14T10:00:00.000Z";

describe("telegramViewOf", () => {
  test("not configured stays a plain string", () => {
    expect(telegramViewOf({ state: "not-configured" })).toBe("not-configured");
  });

  test("a configured connection without a failure is plain configured", () => {
    const status: TelegramStatus = { state: "configured", chatId: -100123, topicName: "ops", allowedUsers: 1 };
    expect(telegramViewOf(status)).toBe("configured");
  });

  test("an invalid configuration reads as config-invalid on the Telegram host", () => {
    expect(telegramViewOf({ state: "invalid", detail: "bad token" })).toEqual({ lastError: { kind: "config-invalid", host: TELEGRAM_HOST } });
  });

  test("a configured connection with a classified failure keeps kind and host and drops message and time", () => {
    const status: TelegramStatus = {
      state: "configured",
      chatId: -100123,
      lastError: { kind: "proxy-blocked", host: "api.telegram.org", message: "CONNECT refused for a private remedy", at: AT },
    };
    const view = telegramViewOf(status);
    expect(view).toEqual({ lastError: { kind: "proxy-blocked", host: "api.telegram.org" } });
    expect(JSON.stringify(view)).not.toContain("private remedy");
  });
});

describe("renderStatusText", () => {
  const base: AssistantStatusView = { running: true, pid: 7, telegram: "configured", tokenSet: true, chatId: -100123, sourcesCovered: [], sessions: [], pending: [] };

  test("a configured status with a classified failure names the failure and the host", () => {
    const text = renderStatusText({ ...base, telegram: { lastError: { kind: "tls-untrusted", host: "api.telegram.org" } } });
    expect(text).toContain("Telegram: last delivery failed: tls-untrusted (api.telegram.org)");
  });

  test("an invalid configuration reads as a configuration problem", () => {
    const text = renderStatusText({ ...base, telegram: { lastError: { kind: "config-invalid", host: TELEGRAM_HOST } } });
    expect(text).toContain("Telegram: configuration invalid (api.telegram.org)");
  });

  test("plain configured and a bare object without lastError both read as configured", () => {
    expect(renderStatusText(base)).toContain("Telegram: configured");
    expect(renderStatusText({ ...base, telegram: {} })).toContain("Telegram: configured");
  });

  test("a running assistant without a pid says unknown", () => {
    expect(renderStatusText({ ...base, pid: null })).toContain("Assistant: running (pid unknown)");
  });
});
