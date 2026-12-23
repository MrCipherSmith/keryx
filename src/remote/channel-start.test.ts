// How a serve starts with a bot that was connected before revisioned control: from the terminal, or while offline.

import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { shellHarness, textRound } from "../acp/shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "../acp/telegram-session";
import { loadChannelRecord } from "./channel-record";
import { saveBotToken } from "./config";
import { botTokenPath, remoteConfigPath } from "./paths";
import { makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { until } from "./remote.test-helpers";
import { BotApiError } from "./types";

/** A machine where the bot was connected from the terminal: the token file and the config, and no channel record. */
const legacyRig = (): Rig => {
  const rig = makeRig();
  const saved = saveBotToken("123456:abcdefghijklmnopqrstuv", rig.dir);
  if (!saved.ok) throw new Error(saved.reason);
  return rig;
};
const serve = (rig: Rig, startRetryMs = [20]): Promise<ServeInstance> => rig.startServe({ service: { revisionedChannelControl: true, pollTimeoutSec: 0, startRetryMs } });
const offline = (): never => { throw new BotApiError("network", "fixture offline"); };

test("a bot connected from the terminal keeps working and becomes the record Desktop manages; its files stay", async () => {
  const rig = legacyRig();
  try {
    const { service } = await serve(rig);
    expect(service.hub()).toBeDefined();
    expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "connected", bot: await rig.api.getMe() } });
    // An older Keryx on this machine still finds its own files.
    expect([existsSync(botTokenPath(rig.dir)), existsSync(remoteConfigPath(rig.dir))]).toEqual([true, true]);
  } finally { await rig.cleanup(); }
});

for (const migrated of [false, true]) {
  test(`a serve that starts offline connects by itself once Telegram answers (${migrated ? "record" : "terminal files"})`, async () => {
    const rig = legacyRig();
    try {
      if (migrated) await (await serve(rig)).stop();
      const { getMe, getUpdates } = rig.api;
      rig.api.getMe = async () => offline();
      rig.api.getUpdates = async () => offline();
      const { service } = await serve(rig);
      expect(service.hub()).toBeUndefined();
      await Bun.sleep(80);
      // Several tries, one line about it.
      expect(rig.notices.filter((line) => line.startsWith("remote control is off"))).toHaveLength(1);
      rig.api.getMe = getMe;
      rig.api.getUpdates = getUpdates;
      await until(() => service.hub() !== undefined, "the bot to come up");
      expect(rig.notices.at(-1)).toBe("remote control is on: Telegram answers again");
    } finally { await rig.cleanup(); }
  });
}

test("a token Telegram refuses is not tried again", async () => {
  const rig = legacyRig();
  try {
    let asked = 0;
    rig.api.getMe = async () => { asked += 1; throw new BotApiError("rejected", "Unauthorized", { status: 401 }); };
    const { service } = await serve(rig);
    await Bun.sleep(80);
    expect([asked, service.hub()]).toEqual([1, undefined]);
    expect(rig.notices).toEqual(["remote control is off: Telegram refused the saved bot token"]);
  } finally { await rig.cleanup(); }
});

test("stopping ends the retries", async () => {
  const rig = legacyRig();
  try {
    let asked = 0;
    rig.api.getMe = async () => { asked += 1; return offline(); };
    const instance = await serve(rig, [30]);
    await instance.stop();
    const before = asked;
    await Bun.sleep(100);
    expect(asked).toBe(before);
  } finally { await rig.cleanup(); }
});

const statusOf = async (h: ReturnType<typeof shellHarness>) => {
  await h.initialize();
  const { sessionId } = await h.newSession();
  return async () => {
    const id = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "status", sessionId });
    return (await h.waitFor((frame) => frame.id === id)).result;
  };
};

test("a session's status says what sharing it needs: the service, a bot, a running bot, or nothing", async () => {
  const rig = makeRig({ configured: false });
  const h = shellHarness({ rounds: [textRound("x")], clientCapabilities: { _meta: { keryx: { telegramSession: true } } }, serverOptions: { telegramSessionEnabled: true, shellConfigDir: rig.dir } });
  try {
    const status = await statusOf(h);
    expect(await status()).toMatchObject({ state: "unavailable", reason: "serve-unavailable" });
    const instance = await serve(rig);
    expect(await status()).toMatchObject({ state: "unavailable", reason: "pairing-required" });
    await instance.stop();
  } finally { await h.end(); await rig.cleanup(); }

  const bot = legacyRig();
  const h2 = shellHarness({ rounds: [textRound("x")], clientCapabilities: { _meta: { keryx: { telegramSession: true } } }, serverOptions: { telegramSessionEnabled: true, shellConfigDir: bot.dir } });
  try {
    const status = await statusOf(h2);
    const getMe = bot.api.getMe;
    bot.api.getMe = async () => offline();
    const { service } = await serve(bot, [200]);
    expect(await status()).toMatchObject({ state: "unavailable", reason: "bot-not-running" });
    bot.api.getMe = getMe;
    await until(() => service.hub() !== undefined, "the bot to come up");
    expect(await status()).toMatchObject({ state: "detached" });
  } finally { await h2.end(); await bot.cleanup(); }
});
