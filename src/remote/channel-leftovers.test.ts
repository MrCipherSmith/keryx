// The files a Keryx from before the channel record left behind: they may neither block a connection, nor outlive a
// disconnect, nor decide who may answer from Telegram.

import { afterEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { operatorConfirmTool } from "../commands/operator-confirm-tools";
import * as configDir from "../lib/config-dir";
import { botIdentityPath, checkDistinctBot, recordBotIdentity } from "./bot-identity";
import { OLDER_FILES_NOT_ERASED, RECORD_NOT_WRITTEN, commitChannelRecord, disconnectChannelRecord, finishDisconnect, loadChannelRecord, migrateLegacyChannelRecord, remoteAllowedUserIds } from "./channel-record";
import { desktopTelegramChannel } from "./desktop-telegram-channel";
import { stageChannelToken } from "./channel-staging";
import { ChannelsClient } from "./channels-client";
import { saveBotToken, saveRemoteConfig } from "./config";
import { botTokenPath, remoteConfigPath } from "./paths";
import { makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { testConfig, until } from "./remote.test-helpers";
import { BotApiError } from "./types";

const TOKEN = "123456:abcdefghijklmnopqrstuv";
const CODE = "ABCD2345";
let rig: Rig;
afterEach(async () => rig.cleanup());

const serve = (startRetryMs = [20]): Promise<ServeInstance> =>
  rig.startServe({ service: { revisionedChannelControl: true, pollTimeoutSec: 0, startRetryMs, pairing: { code: CODE, pollTimeoutSec: 0 } } });
const status = async () => {
  const result = await new ChannelsClient({ dir: rig.dir }).status();
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};
const leftovers = () => [existsSync(botTokenPath(rig.dir)), existsSync(remoteConfigPath(rig.dir))];
const offNotices = () => rig.notices.filter((line) => line.startsWith("remote control is off"));

function legacyToken(mode = 0o600): void {
  const saved = saveBotToken(TOKEN, rig.dir);
  if (!saved.ok) throw new Error(saved.reason);
  chmodSync(botTokenPath(rig.dir), mode);
}

/** Pair and connect as Desktop does, with `userId` as the account. */
async function pair(instance: ServeInstance, userId: number, expectedRevision: number | null): Promise<void> {
  const staged = stageChannelToken(TOKEN, rig.dir);
  if (!staged.ok) throw new Error("staging failed");
  const call = async (body: object) => {
    const response = await instance.service.surface.handle("channels-control", new Request("http://localhost", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: 1, expectedRevision, ...body }) }), { untimed: () => {} });
    const answer = await response.json() as { operationId: string; pairing: { state: string } };
    expect([response.status, answer]).toEqual([200, answer]);
    return answer;
  };
  const { operationId } = await call({ action: "begin", stagingId: staged.value });
  const state = async () => (await call({ action: "status", operationId })).pairing.state;
  rig.api.pushPrivateMessage({ fromId: userId, text: `/start ${CODE}` });
  await until(async () => await state() === "waiting-for-confirmation", "the account");
  await call({ action: "confirm-account", operationId });
  rig.api.pushMyChatMember({ fromId: userId });
  await until(async () => await state() === "ready", "the group");
  await call({ action: "confirm", operationId });
}

for (const mode of [0o600, 0o644]) {
  test(`a bot token without a config (mode ${mode.toString(8)}) is not connected and does not block a new connection`, async () => {
    rig = makeRig({ configured: false });
    legacyToken(mode);
    const instance = await serve();
    expect((await status()).telegram.state).toBe("not-connected");
    expect(offNotices()).toEqual([]);
    await pair(instance, 42, null);
    expect((await status()).telegram.state).toBe("connected");
  });
}

test.skipIf(process.platform === "win32")("a token file others can read is refused with the loader's reason, and Disconnect is a way out", async () => {
  rig = makeRig();
  legacyToken(0o644);
  await serve();
  const { telegram, revision } = await status();
  expect(telegram.state).toBe("off");
  expect(telegram.reason).toContain("is accessible to other users (mode 644); run: chmod 600");
  expect(offNotices()).toEqual([`remote control is off: ${telegram.reason}`]);
  expect(JSON.stringify([telegram, rig.notices])).not.toContain(TOKEN);

  expect(revision).toBeNull();
  expect(await new ChannelsClient({ dir: rig.dir }).disconnectRevisioned(null)).toMatchObject({ ok: true, value: { hubWasRunning: false, revision: 1 } });
  expect(leftovers()).toEqual([false, false]);
  expect((await status()).telegram.state).toBe("not-connected");
});

test("a broken config is named, not called incomplete", async () => {
  rig = makeRig({ configured: false });
  legacyToken();
  writeFileSync(remoteConfigPath(rig.dir), "{", { mode: 0o600 });
  expect(await migrateLegacyChannelRecord(rig.dir)).toMatchObject({ ok: false, reason: expect.stringContaining("is not valid JSON") });
});

test("Disconnect erases the old bot token and config that migration had kept", async () => {
  rig = makeRig();
  legacyToken();
  await serve();
  expect(leftovers()).toEqual([true, true]);
  expect(await new ChannelsClient({ dir: rig.dir }).disconnectRevisioned((await status()).revision as number)).toMatchObject({ ok: true, value: { hubWasRunning: true } });
  expect(leftovers()).toEqual([false, false]);
  expect(readFileSync(path.join(rig.dir, "remote", "channel.json"), "utf8")).not.toContain(TOKEN);
});

test("an old file that cannot be erased is reported, and the bot is disconnected all the same", async () => {
  rig = makeRig();
  legacyToken();
  await serve();
  const { revision } = await status();
  // A folder in the token's place cannot be unlinked.
  rmSync(botTokenPath(rig.dir));
  mkdirSync(botTokenPath(rig.dir));
  expect(await new ChannelsClient({ dir: rig.dir }).disconnectRevisioned(revision as number)).toMatchObject({ ok: false, reason: expect.stringContaining("could not be erased") });
  expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "disconnected" } });
  expect(rig.notices.at(-1)).toContain("remove it by hand");
});

test("a channel.json that cannot be written leaves the bot connected, held and disconnectable again without a restart", async () => {
  rig = makeRig();
  legacyToken();
  await serve();
  const { revision } = await status();
  const write = configDir.writeOwnerOnlyFileAtomic;
  let full = true;
  const disk = spyOn(configDir, "writeOwnerOnlyFileAtomic").mockImplementation((file, text) => {
    if (full && file.endsWith("channel.json")) throw new Error("ENOSPC: no space left on device");
    write(file, text);
  });
  try {
    const client = new ChannelsClient({ dir: rig.dir });
    expect(await client.disconnectRevisioned(revision as number)).toMatchObject({ ok: false, reason: RECORD_NOT_WRITTEN });
    // The status says why the bot is off and what to do, and Desktop gets the same fixed words.
    expect((await status()).telegram).toMatchObject({ state: "off", reason: RECORD_NOT_WRITTEN });
    expect(await desktopTelegramChannel({ action: "disconnect", expectedRevision: revision }, client)).toEqual({ ok: false, code: "unavailable", reason: RECORD_NOT_WRITTEN });
    // Nothing was given up: the record, the old files and the bot's identity stay as they were.
    expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "connected", revision } });
    expect(leftovers()).toEqual([true, true]);
    expect(checkDistinctBot("assistant", TOKEN, rig.dir).ok).toBe(false);
    full = false;
    expect(await client.disconnectRevisioned(revision as number)).toMatchObject({ ok: true });
  } finally { disk.mockRestore(); }
  expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "disconnected" } });
  expect(leftovers()).toEqual([false, false]);
  expect(checkDistinctBot("assistant", TOKEN, rig.dir).ok).toBe(true);
});

test("a crash between the record and the erase is finished at the next start", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: await rig.api.getMe(), config: testConfig() }, rig.dir)).ok).toBe(true);
  expect((await disconnectChannelRecord(1, rig.dir)).ok).toBe(true);
  // What is on disk when the process died after writing the record: the files are there, the identity still held.
  legacyToken();
  expect(saveRemoteConfig(testConfig(), rig.dir).ok).toBe(true);
  expect(leftovers()).toEqual([true, true]);
  await serve();
  expect(leftovers()).toEqual([false, false]);
  expect((await status()).telegram.state).toBe("not-connected");
  expect(checkDistinctBot("assistant", TOKEN, rig.dir).ok).toBe(true);
});

test("a crash after the record with no old files still releases the hub's bot, and never the assistant's", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: await rig.api.getMe(), config: testConfig() }, rig.dir)).ok).toBe(true);
  recordBotIdentity("hub", TOKEN, rig.dir);
  expect((await disconnectChannelRecord(1, rig.dir)).ok).toBe(true);
  // Died after the write and the erase, before the identity was released.
  recordBotIdentity("hub", TOKEN, rig.dir);
  recordBotIdentity("assistant", "777777:abcdefghijklmnopqrstuv", rig.dir);
  expect(checkDistinctBot("assistant", TOKEN, rig.dir).ok).toBe(false);
  await serve();
  expect(checkDistinctBot("assistant", TOKEN, rig.dir).ok).toBe(true);
  expect(readFileSync(botIdentityPath("assistant", rig.dir), "utf8")).toContain("777777");
});

test("finishing a disconnect leaves a connected record and its files alone", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: null, config: testConfig() }, rig.dir)).ok).toBe(true);
  legacyToken();
  expect(saveRemoteConfig(testConfig(), rig.dir).ok).toBe(true);
  await finishDisconnect(rig.dir);
  expect(leftovers()).toEqual([true, true]);
});

test("Desktop is told which old file to remove by hand, in fixed words without any id", async () => {
  rig = makeRig();
  legacyToken();
  await serve();
  const { revision } = await status();
  rmSync(botTokenPath(rig.dir));
  mkdirSync(botTokenPath(rig.dir));
  const answer = await desktopTelegramChannel({ action: "disconnect", expectedRevision: revision }, new ChannelsClient({ dir: rig.dir }));
  expect(answer).toEqual({ ok: false, code: "unavailable", reason: OLDER_FILES_NOT_ERASED });
  expect(OLDER_FILES_NOT_ERASED).toContain("bot-token");
  expect(OLDER_FILES_NOT_ERASED).toContain("config.json");
  expect(OLDER_FILES_NOT_ERASED).not.toMatch(/\d{5,}/);
});

test("a saved bot whose token Telegram refuses is not tried again, and the status says why", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: await rig.api.getMe(), config: testConfig() }, rig.dir)).ok).toBe(true);
  rig.api.setTokenRejected(true);
  await serve();
  const polls = () => rig.api.calls.filter(({ method }) => method === "getUpdates").length;
  const before = polls();
  await Bun.sleep(100);
  expect(polls()).toBe(before);
  expect(offNotices()).toEqual(["remote control is off: Telegram refused the saved bot token"]);
  expect((await status()).telegram).toMatchObject({ state: "off", reason: "Telegram refused the saved bot token" });
});

test("a saved bot whose first poll fails for another reason is tried again", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: await rig.api.getMe(), config: testConfig() }, rig.dir)).ok).toBe(true);
  rig.api.failNext("getUpdates", new BotApiError("network", "fixture offline"));
  const { service } = await serve();
  await until(() => service.hub() !== undefined, "the bot to come up");
});

test("a disk that refuses the migration does not end the service: it says why and tries again", async () => {
  rig = makeRig();
  legacyToken();
  const write = configDir.writeOwnerOnlyFileAtomic;
  let full = true;
  const disk = spyOn(configDir, "writeOwnerOnlyFileAtomic").mockImplementation((file, text) => {
    if (full && file.endsWith("channel.json")) throw new Error("ENOSPC: no space left on device");
    write(file, text);
  });
  try {
    const { service } = await serve();
    expect((await status()).telegram).toMatchObject({ state: "off", reason: expect.stringContaining("ENOSPC") });
    expect(offNotices()).toHaveLength(1);
    // Beginning a pairing meets the same disk and answers instead of failing.
    const staged = stageChannelToken(TOKEN, rig.dir);
    const begun = await service.surface.handle("channels-control", new Request("http://localhost", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: 1, action: "begin", expectedRevision: null, stagingId: staged.ok ? staged.value : "" }) }), { untimed: () => {} });
    expect(begun.status).toBe(503);
    full = false;
    await until(() => service.hub() !== undefined, "the bot to come up");
  } finally { disk.mockRestore(); }
});

test("with the service stopped, a change asks to start it, not to update", async () => {
  rig = makeRig({ configured: false });
  expect((await commitChannelRecord(null, { token: TOKEN, bot: null, config: testConfig() }, rig.dir)).ok).toBe(true);
  expect(await new ChannelsClient({ dir: rig.dir }).disconnect()).toMatchObject({ ok: false, code: "serve-down", reason: expect.stringContaining("Start `keryx serve`") });
  await serve();
  expect(await new ChannelsClient({ dir: rig.dir }).disconnect()).toMatchObject({ ok: false, code: "upgrade-required" });
});

test("a yes pressed in Telegram counts for the account paired now, not for the one in the old config", async () => {
  // The old config names account 1; the machine is then paired afresh with account 42.
  rig = makeRig({ configured: false });
  const instance = await serve();
  await pair(instance, 42, null);
  expect(remoteAllowedUserIds(rig.dir)).toEqual([42]);
  expect(saveRemoteConfig(testConfig({ allowedUserIds: [1] }), rig.dir).ok).toBe(true);

  const client = rig.makeClient({ sessionId: "sess-confirm-01", project: "/work/confirm", name: "confirm", onLine: () => undefined });
  const started = await client.start();
  if (!started.ok) throw new Error(started.message);
  let applied = 0;
  const tool = operatorConfirmTool({
    name: "test_confirm", description: "Confirm.", inputSchema: { type: "object", properties: {} },
    buildCard: async () => ({ title: "Do it?", lines: [], subject: "it", prepared: {} }),
    apply: async () => { applied += 1; return { output: "done" }; },
  }, { projectRoot: rig.dir, env: {}, allowedUserIds: () => remoteAllowedUserIds(rig.dir) });
  const confirm = async (pressedBy: number) => {
    const card = await tool.confirmation!({});
    if (!("token" in card)) throw new Error("no card");
    return tool.invoke({}, { confirmationToken: card.token, confirmationVia: "remote", confirmationPressedBy: pressedBy, confirmationPressedAt: new Date().toISOString() } as Parameters<typeof tool.invoke>[1]);
  };

  const asked = client.askApproval("Do it?", 10_000);
  const allow = () => rig.api.sentTo(started.threadId).flatMap((message) => (message.inlineKeyboard ?? []).flat().map((button) => ({ button, message }))).find(({ button }) => button.text === "Allow");
  await until(() => allow() !== undefined, "the buttons");
  const { button, message } = allow()!;
  rig.api.pushCallback({ fromId: 42, data: button.callback_data as string, threadId: started.threadId, messageId: message.messageId });
  const answer = await asked;
  expect(answer).toMatchObject({ decision: "allow", fromId: 42 });
  expect(await confirm(answer.fromId as number)).toEqual({ output: "done", isError: false });
  expect(await confirm(1)).toMatchObject({ isError: true, output: expect.stringContaining("not on the allowed list") });
  expect(applied).toBe(1);

  const { revision } = await status();
  expect((await disconnectChannelRecord(revision as number, rig.dir)).ok).toBe(true);
  expect(await confirm(42)).toMatchObject({ isError: true });
});

test("nothing outside this folder reads the old config by itself", async () => {
  rig = makeRig({ configured: false });
  const root = path.join(import.meta.dir, "..");
  const readers: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(root)) {
    if (file.startsWith("remote/") || /\.test\.tsx?$/.test(file)) continue;
    if (/\bloadRemoteConfig\b/.test(readFileSync(path.join(root, file), "utf8"))) readers.push(file);
  }
  expect(readers).toEqual([]);
});
