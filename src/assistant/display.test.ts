import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { chatSpent, damageLedger, limitOf, LIMITS_ON } from "./limits.test-helpers";
import { buildStatusView, chatServiceViewOf, renderStatusText, telegramViewOf, TELEGRAM_HOST, VIEW_TEXT_MAX, type AssistantStatusView } from "./display";
import { writeServiceState } from "./service-state";
import type { TelegramStatus } from "./telegram-config";

const AT = "2026-12-14T10:00:00.000Z";

describe("telegramViewOf", () => {
  test("not configured stays a plain string", () => {
    expect(telegramViewOf({ state: "not-configured", tokenSet: false })).toBe("not-configured");
  });

  test("a configured connection without a failure is plain configured", () => {
    const status: TelegramStatus = { state: "configured", tokenSet: true, chatId: -100123, topicName: "ops", allowedUsers: 1 };
    expect(telegramViewOf(status)).toBe("configured");
  });

  test("a bot the remote hub uses reads as same-bot", () => {
    expect(telegramViewOf({ state: "same-bot", tokenSet: true })).toEqual({ lastError: { kind: "same-bot", host: TELEGRAM_HOST } });
  });

  test("an invalid configuration reads as config-invalid on the Telegram host", () => {
    expect(telegramViewOf({ state: "invalid", tokenSet: false, detail: "bad token" })).toEqual({ lastError: { kind: "config-invalid", host: TELEGRAM_HOST } });
  });

  test("a configured connection with a classified failure keeps kind and host and drops message and time", () => {
    const status: TelegramStatus = {
      state: "configured",
      tokenSet: true,
      chatId: -100123,
      lastError: { kind: "proxy-blocked", host: "api.telegram.org", message: "CONNECT refused for a private remedy", at: AT },
    };
    const view = telegramViewOf(status);
    expect(view).toEqual({ lastError: { kind: "proxy-blocked", host: "api.telegram.org" } });
    expect(JSON.stringify(view)).not.toContain("private remedy");
  });
});

describe("renderStatusText", () => {
  const base: AssistantStatusView = { running: true, pid: 7, chatService: null, telegram: "configured", tokenSet: true, chatId: -100123, sourcesCovered: [], sessions: [],
      createdSessions: [], projects: [], pending: [] };

  test("a configured status with a classified failure names the failure and the host", () => {
    const text = renderStatusText({ ...base, telegram: { lastError: { kind: "tls-untrusted", host: "api.telegram.org" } } });
    expect(text).toContain("Telegram: last delivery failed: tls-untrusted (api.telegram.org)");
  });

  test("a bot the remote hub uses reads as off, with what to do", () => {
    const text = renderStatusText({ ...base, telegram: { lastError: { kind: "same-bot", host: TELEGRAM_HOST } } });
    expect(text).toContain("Telegram: off. This bot is already used by the remote hub on this machine. Each needs its own bot");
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

// Review r1 F-054: the view builder reads the token's presence from the status model, not from the token file.
describe("buildStatusView", () => {
  test("display.ts does not open the bot token file itself", () => {
    const source = readFileSync(path.join(import.meta.dir, "display.ts"), "utf8");
    expect(source).not.toContain("loadAssistantBotToken");
    expect(source).toContain("status.telegram.tokenSet");
  });
});

// Review 2026-12-16 security-code-w3 F-001: the rights keys Settings offers are the raw project paths, while the
// session rows keep their redacted and clipped display copy.
describe("buildStatusView projects", () => {
  test("a live session's project is listed raw in projects and clipped in its session row", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-display-"));
    try {
      const project = `/work/${"x".repeat(VIEW_TEXT_MAX + 40)}`;
      const view = await buildStatusView(dir, {
        feed: { projects: () => [], remote: () => [{ sessionId: "s1", name: "demo", project }] },
      });
      expect(view.sessions[0]?.project).not.toBe(project);
      expect(view.sessions[0]?.project.endsWith("…")).toBe(true);
      expect(view.projects).toEqual([project]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("a daily limit is in the status with the calls it does not count, and only where limits are on", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-display-limit-"));
  try {
    const view = (env: Record<string, string>) => buildStatusView(dir, { feed: { projects: () => [], remote: () => [] }, limits: { env, dataDir: dir } });
    expect(await view(LIMITS_ON)).not.toHaveProperty("dailyLimit");
    limitOf(dir, 1);
    chatSpent(dir, 0.4);
    chatSpent(dir, undefined);
    expect(renderStatusText(await view(LIMITS_ON))).toContain("\nDaily limit: $0.40 of $1.00 spent today, plus 1 call unpriced (10 in, 10 out tokens), not counted in dollars\n");
    damageLedger(dir);
    expect((await view(LIMITS_ON)).dailyLimit).toContain("$1.00, today's spend is unknown: ");
    expect(await view({ KERYX_ASSISTANT_LIMITS: "0" })).not.toHaveProperty("dailyLimit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Assistant v2 P3 (ADR-0002): the service and the apps attached to it.
describe("the chat service in the status", () => {
  test("a live service shows its state, restarts and attached apps; a dead one's leftover file shows none", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-display-service-"));
    try {
      expect(chatServiceViewOf(dir)).toBeNull();
      writeServiceState(dir, { pid: process.pid, child: { pid: 1, state: "running", restarts: 2, lastExit: "SIGKILL" }, attached: 1 });
      const view = await buildStatusView(dir, { feed: { projects: () => [], remote: () => [] } });
      expect(view.chatService).toEqual({ state: "running", restarts: 2, lastExit: "SIGKILL", attached: 1 });
      expect(renderStatusText(view)).toContain("Assistant chat: in the background process, running, apps attached: 1, restarts: 2 (last exit: SIGKILL)\n");
      expect(chatServiceViewOf(dir, () => false)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without a service the text says the chat is Keryx Desktop's", () => {
    const text = renderStatusText({ running: false, pid: null, chatService: null, telegram: "not-configured", tokenSet: false, chatId: null, sourcesCovered: [], sessions: [],
      createdSessions: [], projects: [], pending: [] });
    expect(text).toContain("Assistant chat: in Keryx Desktop, while its Assistant screen is open\n");
  });
});
