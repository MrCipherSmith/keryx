// One bot, one role (docs/requirements/telegram-roles-split, R2 and AC3.4): the assistant and the remote hub refuse
// each other's bot when it is configured and when they start, and the token stays in its own file on every path.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { runAssistant, type AssistantTick } from "../assistant/process";
import { loadAssistantBot, saveAssistantBotToken, telegramStatus } from "../assistant/telegram-config";
import { checkDistinctBot, recordBotIdentity, releaseBotIdentity, sameBotReason } from "./bot-identity";
import { ChannelControl } from "./channel-control";
import { commitChannelRecord, disconnectChannelRecord } from "./channel-record";
import { stageChannelToken } from "./channel-staging";
import { removeBotToken, saveBotToken, type RemoteConfig } from "./config";
import { FakeBotApi } from "./fake-bot-api";
import { hubOwnsTopic } from "./hub-topics";
import { readTree } from "./remote.test-helpers";
import { openRemoteService } from "./service";

const SHARED = "7123456:fake_shared_token_value_0123";
/** The same bot after its token was issued again. */
const REISSUED = "7123456:fake_reissued_token_value_99";
const OTHER = "8999999:fake_other_token_value_01234";
const CHAT = -1001;
const CONFIG: RemoteConfig = { schemaVersion: 1, chatId: CHAT, allowedUserIds: [12], orphanMs: 1234, runTimeoutMs: 0, permissionMode: "ask", approvalTimeoutMs: 30_000 };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-bot-identity-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The hub's older two-file setup, connected to `token`. */
function hubUses(token: string): void {
  expect(saveBotToken(token, dir).ok).toBe(true);
  writeFileSync(path.join(dir, "remote", "config.json"), JSON.stringify(CONFIG), { mode: 0o600 });
  recordBotIdentity("hub", token, dir);
}

const filesWith = (secret: string): string[] => readTree(dir).filter((entry) => entry.text.includes(secret)).map((entry) => path.relative(dir, entry.file));

describe("configuring a bot", () => {
  test("the assistant refuses the hub's bot, also with a new token of it, and writes nothing", () => {
    hubUses(SHARED);
    for (const token of [SHARED, REISSUED]) expect(saveAssistantBotToken(token, dir)).toEqual({ ok: false, reason: sameBotReason("assistant") });
    expect(readTree(dir).some((entry) => entry.file.includes(`${path.sep}assistant${path.sep}`))).toBe(false);
    expect(saveAssistantBotToken(OTHER, dir)).toEqual({ ok: true });
  });

  test("the hub refuses the assistant's bot, on the file path and on the staged one, before it polls", async () => {
    expect(saveAssistantBotToken(SHARED, dir).ok).toBe(true);
    expect(saveBotToken(REISSUED, dir)).toEqual({ ok: false, reason: sameBotReason("hub") });

    const api = new FakeBotApi();
    const control = new ChannelControl({ dir, hasActiveHub: () => false, openCandidate: () => api, pairing: { pollTimeoutSec: 0 } });
    const staged = stageChannelToken(SHARED, dir);
    if (!staged.ok) throw new Error("staging failed");
    const response = await control.handle(new Request("http://localhost", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: 1, action: "begin", expectedRevision: null, stagingId: staged.value }) }));
    expect(response.status).toBe(422);
    expect(await response.text()).toContain(sameBotReason("hub"));
    expect(api.calls).toHaveLength(0);
    // The refused operation does not block the next one.
    expect(control.pendingOperation()).toBeUndefined();
  });

  test("a hub that has not said which bot it uses is a warning, not a refusal", () => {
    expect(saveBotToken(SHARED, dir).ok).toBe(true);
    expect(saveAssistantBotToken(OTHER, dir)).toEqual({ ok: true, warning: "Could not check that the remote hub uses another bot; start it once so Keryx can compare." });
  });

  test("a hub that was disconnected no longer holds its bot", async () => {
    expect((await commitChannelRecord(null, { token: SHARED, bot: { id: 7123456 }, config: CONFIG }, dir)).ok).toBe(true);
    recordBotIdentity("hub", SHARED, dir);
    expect(checkDistinctBot("assistant", SHARED, dir).ok).toBe(false);
    expect((await disconnectChannelRecord(1, dir)).ok).toBe(true);
    expect(checkDistinctBot("assistant", SHARED, dir)).toEqual({ ok: true });
  });

  test("a hub that an older version connected is known to have no bot once it is disconnected", async () => {
    expect((await commitChannelRecord(null, { token: SHARED, bot: { id: 7123456 }, config: CONFIG }, dir)).ok).toBe(true);
    expect(checkDistinctBot("assistant", OTHER, dir)).toMatchObject({ ok: true, warning: expect.any(String) });
    expect((await disconnectChannelRecord(1, dir)).ok).toBe(true);
    expect(checkDistinctBot("assistant", OTHER, dir)).toEqual({ ok: true });
  });

  test("an identity file that cannot be written does not throw", () => {
    mkdirSync(path.join(dir, "remote", "bot-identity.json"), { recursive: true });
    expect(() => recordBotIdentity("hub", SHARED, dir)).not.toThrow();
  });

  test("a hub whose token was erased no longer holds its bot", () => {
    hubUses(SHARED);
    expect(removeBotToken(dir)).toBe(true);
    expect(checkDistinctBot("assistant", SHARED, dir)).toEqual({ ok: true });
  });

  test("releasing a bot nobody recorded writes nothing", () => {
    releaseBotIdentity("hub", dir);
    expect(readTree(dir)).toEqual([]);
  });
});

describe("starting", () => {
  /** Both sides already hold the same bot, as an install from before the check may. */
  function assistantHolds(token: string): void {
    mkdirSync(path.join(dir, "assistant"), { recursive: true });
    writeFileSync(path.join(dir, "assistant", "bot-token"), `${token}\n`, { mode: 0o600 });
    saveAssistantTelegramConfig({ chatId: CHAT, allowedUserIds: [12] }, dir);
  }

  test("the assistant does not poll the hub's bot, says why, and does not claim the bot", async () => {
    hubUses(SHARED);
    assistantHolds(SHARED);
    const refused = { ok: false, reason: "same-bot", detail: sameBotReason("assistant") } as const;
    expect(loadAssistantBot(dir)).toEqual(refused);
    expect(telegramStatus(dir)).toMatchObject({ state: "same-bot", tokenSet: true, detail: sameBotReason("assistant") });
    // The hub, which had the bot first, still may use it.
    expect(checkDistinctBot("hub", SHARED, dir).ok).toBe(true);

    const fetched = spyOn(globalThis, "fetch");
    const stop = new AbortController();
    const ticks: AssistantTick[] = [];
    try {
      await runAssistant({ dir, pollMs: 5, signal: stop.signal, onTick: (tick) => { ticks.push(tick); if (ticks.length === 2) stop.abort(); } });
      expect(ticks[0]?.telegram).toMatchObject({ state: "same-bot" });
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
  });

  test("the hub does not poll the assistant's bot; with another bot it starts in the same group", async () => {
    hubUses(OTHER);
    rmSync(path.join(dir, "remote", "bot-identity.json"));
    assistantHolds(OTHER);
    recordBotIdentity("assistant", OTHER, dir);
    const api = new FakeBotApi({ chatId: CHAT });
    const notices: string[] = [];
    const serve = () => openRemoteService({ dir, api, pollTimeoutSec: 0, onNotice: (line) => notices.push(line) });
    let service = serve();
    const endpoint = { address: "127.0.0.1", port: 4711 };
    try {
      expect(await service.start(endpoint)).toEqual({ ok: false, reason: sameBotReason("hub") });
      expect(api.calls).toHaveLength(0);
      expect(notices.join("\n")).toContain(sameBotReason("hub"));

      expect(saveAssistantBotToken(SHARED, dir).ok).toBe(true);
      await service.stop();
      service = serve();
      expect((await service.start(endpoint)).ok).toBe(true);
      expect(checkDistinctBot("assistant", OTHER, dir).ok).toBe(false);
      expect(filesWith(OTHER.split(":")[1] as string)).toEqual([path.join("remote", "bot-token")]);
      expect(filesWith(SHARED.split(":")[1] as string)).toEqual([path.join("assistant", "bot-token")]);
      expect(notices.join("\n")).not.toContain(OTHER.split(":")[1] as string);
    } finally {
      await service.stop();
    }
  });
});

describe("topics of the hub, seen by the assistant", () => {
  test("a session's topic and a service topic, in the older place and under a channel binding", () => {
    const write = (root: string, file: string, threadId: number): void => {
      mkdirSync(path.join(root, "remote"), { recursive: true });
      writeFileSync(path.join(root, "remote", file), JSON.stringify({ version: 1, records: [{ name: "x", chatId: CHAT, threadId }] }));
    };
    expect(hubOwnsTopic(dir, CHAT, 1)).toBe(false);
    write(dir, "sessions.json", 1);
    write(dir, "service-topics.json", 2);
    const binding = path.join(dir, "remote", "channel-state", "a".repeat(32));
    write(binding, "sessions.json", 3);
    writeFileSync(path.join(binding, "remote", "service-topics.json"), "not json");
    expect([1, 2, 3, 4].map((thread) => hubOwnsTopic(dir, CHAT, thread))).toEqual([true, true, true, false]);
    expect(hubOwnsTopic(dir, CHAT - 1, 1)).toBe(false);
  });
});
