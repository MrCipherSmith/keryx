// The connected bot in `channels-status`: its names, its health, and that Telegram can neither delay nor fail the answer.
import { afterEach, expect, test } from "bun:test";
import { BotProbe, groupTitleText, MAX_GROUP_TITLE_CHARS, type ProbeApi } from "./bot-probe";
import { commitChannelRecord } from "./channel-record";
import { ChannelsClient } from "./channels-client";
import { saveBotToken } from "./config";
import { desktopTelegramChannel } from "./desktop-telegram-channel";
import type { ChannelsStatusResponse, TelegramConnection } from "./protocol";
import { makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { FAKE_CHAT_ID, testConfig, until } from "./remote.test-helpers";
import { telegramGroupUrl } from "./topic-url";
import { BotApiError } from "./types";

const SECRET = "abcdefghijklmnopqrstuv";
const USER_ID = 90_113_377;
let rig: Rig | undefined;
afterEach(async () => {
  await rig?.cleanup();
  rig = undefined;
});

/** A machine paired earlier: the record holds a bot id and username, and never held a group title. */
async function pairedRig(config: Parameters<typeof testConfig>[0] = {}): Promise<Rig> {
  const made = makeRig({ configured: false });
  rig = made;
  const bot = await made.api.getMe();
  const saved = await commitChannelRecord(null, { token: `${bot.id}:${SECRET}`, bot, config: testConfig({ chatId: FAKE_CHAT_ID, allowedUserIds: [USER_ID], ...config }) }, made.dir);
  if (!saved.ok) throw new Error("fixture could not save the channel record");
  return made;
}

const serve = (made: Rig, probe?: { now?: () => number; timeoutMs?: number }): Promise<ServeInstance> =>
  made.startServe({ service: { experimentalChannelControl: true, pollTimeoutSec: 0, ...(probe === undefined ? {} : { probe }) } });

async function status(made: Rig): Promise<ChannelsStatusResponse> {
  const result = await new ChannelsClient({ dir: made.dir }).status();
  if (!result.ok) throw new Error(`status failed: ${result.code}`);
  return result.value;
}

async function connectionWhen(made: Rig, health: TelegramConnection["health"]): Promise<TelegramConnection> {
  let seen: TelegramConnection | undefined;
  await until(async () => {
    seen = (await status(made)).telegram.connection;
    return seen?.health === health;
  }, `health ${health}`);
  if (seen === undefined) throw new Error("no connection");
  return seen;
}

test("an already paired bot without a stored title gets one, without pairing again", async () => {
  const made = await pairedRig();
  await serve(made);
  const { username } = await made.api.getMe();
  expect(await connectionWhen(made, "ok")).toEqual({
    health: "ok", botUsername: username as string, groupTitle: "Keryx", groupLink: true, allowedUsers: 1, permissionMode: "trust",
  });
});

test("a legacy bot migrated at start is shown the same way", async () => {
  const made = makeRig({ config: { permissionMode: "ask", allowedUserIds: [1, 2] } });
  rig = made;
  expect(saveBotToken(`${(await made.api.getMe()).id}:${SECRET}`, made.dir).ok).toBe(true);
  await serve(made);
  expect(await connectionWhen(made, "ok")).toMatchObject({ groupTitle: "Keryx", allowedUsers: 2, permissionMode: "ask" });
});

test("the status holds no token, chat id or user id, and the fields an older Desktop reads are unchanged", async () => {
  const made = await pairedRig();
  await serve(made);
  await connectionWhen(made, "ok");
  made.api.setBotRights({ canManageTopics: false });
  const body = await status(made);
  const text = JSON.stringify(body);
  const botId = String((await made.api.getMe()).id);
  for (const secret of [SECRET, botId, String(FAKE_CHAT_ID), String(FAKE_CHAT_ID).slice(4), String(USER_ID)]) expect(text).not.toContain(secret);
  expect(body).toMatchObject({ capabilities: { desktopTelegram: 1 }, revision: 1, telegram: { state: "connected", sessions: 0 } });
});

test("many status polls make one check", async () => {
  const made = await pairedRig();
  await serve(made);
  await connectionWhen(made, "ok");
  const before = made.api.calls.filter(({ method }) => method === "getChat").length;
  for (let poll = 0; poll < 20; poll += 1) await status(made);
  expect(made.api.calls.filter(({ method }) => method === "getChat").length).toBe(before);
});

test("a Telegram that never answers does not hold the status, and is reported", async () => {
  const made = await pairedRig();
  made.api.getChat = () => new Promise(() => undefined);
  await serve(made, { timeoutMs: 200 });
  const first = await status(made);
  expect(first.telegram.state).toBe("connected");
  expect(first.telegram.connection?.health).toBe("checking");
  const seen = await connectionWhen(made, "unreachable");
  expect(seen.groupTitle).toBeUndefined();
});

test("each lost condition has its own health, and the known names stay", async () => {
  const made = await pairedRig();
  let now = 1_000_000;
  await serve(made, { now: () => now });
  await connectionWhen(made, "ok");
  const next = async (health: TelegramConnection["health"]) => {
    now += 61_000;
    return connectionWhen(made, health);
  };
  made.api.setBotRights({ canManageTopics: false });
  expect((await next("no-manage-topics")).groupTitle).toBe("Keryx");
  made.api.setBotRights({ canManageTopics: true, status: "left" });
  expect((await next("bot-removed")).groupTitle).toBe("Keryx");
  made.api.setBotRights({ canManageTopics: true, status: "administrator" });
  made.api.setForum(false);
  await next("topics-off");
  made.api.setForum(true);
  made.api.failNext("getChat", new BotApiError("rejected", "getChat: 403 Forbidden: bot was kicked from the supergroup chat", { status: 403 }));
  await next("bot-removed");
  made.api.failNext("getMe", new BotApiError("network", "getMe: request failed"));
  await next("unreachable");
  made.api.failNext("getMe", new BotApiError("rejected", "getMe: 401 Unauthorized", { status: 401 }));
  expect(await next("token-rejected")).toMatchObject({ groupTitle: "Keryx" });
  await next("ok");
});

test("another poller holding the token is a conflict, while running and at start", async () => {
  const conflict = () => new BotApiError("conflict", "getUpdates: 409 Conflict", { status: 409 });
  const made = await pairedRig();
  const running = await serve(made);
  await connectionWhen(made, "ok");
  made.api.failNext("getUpdates", conflict());
  await until(async () => (await status(made)).telegram.state === "off", "the hub stops");
  expect((await status(made)).telegram.connection).toMatchObject({ health: "conflict", groupTitle: "Keryx" });
  await running.stop();

  made.api.failNext("getUpdates", conflict());
  await serve(made);
  expect((await connectionWhen(made, "conflict")).botUsername).toBeDefined();
});

test("a hub that could not start is not shown as connected", async () => {
  const made = await pairedRig();
  made.api.failNext("getUpdates", new BotApiError("network", "getUpdates: request failed"));
  await serve(made);
  const body = await status(made);
  expect(body.telegram.state).toBe("off");
  expect(body.telegram.connection?.health).toBe("not-running");
  expect(body.telegram.reason).toBeDefined();
});

test("a failed test message says why and makes the next status check again", async () => {
  const made = await pairedRig();
  await serve(made);
  await connectionWhen(made, "ok");
  const client = new ChannelsClient({ dir: made.dir });
  const send = () => desktopTelegramChannel({ action: "test", expectedRevision: 1 }, client);
  made.api.setDown(true);
  expect(await send()).toEqual({ ok: false, code: "unreachable" });
  expect((await status(made)).telegram.connection?.health).not.toBe("ok");
  await connectionWhen(made, "unreachable");
  made.api.setDown(false);
  made.api.setTokenRejected(true);
  expect(await send()).toEqual({ ok: false, code: "token-rejected" });
});

test("the group link comes only from its own action and against the current revision", async () => {
  const made = await pairedRig();
  await serve(made);
  const client = new ChannelsClient({ dir: made.dir });
  expect(await desktopTelegramChannel({ action: "group-link", expectedRevision: 1 }, client)).toMatchObject({ ok: true, value: { link: telegramGroupUrl(FAKE_CHAT_ID) } });
  expect(await desktopTelegramChannel({ action: "group-link", expectedRevision: 7 }, client)).toEqual({ ok: false, code: "conflict" });
  expect(await desktopTelegramChannel({ action: "group-link", expectedRevision: 1, extra: 1 }, client)).toEqual({ ok: false, code: "invalid" });
});

test("a group no link can be built for offers none", async () => {
  const made = await pairedRig({ chatId: -4567 });
  await serve(made);
  expect((await status(made)).telegram.connection?.groupLink).toBe(false);
  expect(await desktopTelegramChannel({ action: "group-link", expectedRevision: 1 }, new ChannelsClient({ dir: made.dir }))).toEqual({ ok: false, code: "no-link" });
});

test("a disconnected machine reports no connection", async () => {
  const made = makeRig({ configured: false });
  rig = made;
  await serve(made);
  expect((await status(made)).telegram).toEqual({ state: "not-connected", sessions: 0 });
});

test("a group title is one bounded line of plain text", () => {
  expect(groupTitleText("Team\n\u202Eevil\u0007 name ")).toBe("Team evil name");
  expect(groupTitleText(" \u200B ")).toBeUndefined();
  expect(groupTitleText(42)).toBeUndefined();
  const long = groupTitleText("😀".repeat(500)) as string;
  expect(Array.from(long)).toHaveLength(MAX_GROUP_TITLE_CHARS);
  expect(long.endsWith("…")).toBe(true);
});

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const healthy = (title: string): ProbeApi => ({
  getMe: async () => ({ id: 1, username: "example_bot" }),
  getChat: async () => ({ id: -1001, type: "supergroup", title, is_forum: true }),
  getChatMember: async () => ({ status: "administrator", can_manage_topics: true }),
});

test("an answer nobody refreshed for long is not repeated as healthy", async () => {
  let now = 0;
  const probe = new BotProbe({ now: () => now });
  const target = { botId: 1, chatId: -1001, revision: 1, open: () => healthy("Team") };
  probe.read(target);
  await settled();
  expect(probe.read(target).health).toBe("ok");
  now += 100_000;
  expect(probe.read(target).health).toBe("ok");
  await settled();
  now += 3_600_000;
  expect(probe.read(target)).toEqual({ health: "checking", botUsername: "example_bot", groupTitle: "Team" });
});

test("a late answer about the previous channel is dropped", async () => {
  const probe = new BotProbe();
  let answer: (() => void) | undefined;
  const slow: ProbeApi = { ...healthy("Old"), getChat: () => new Promise((resolve) => { answer = () => resolve({ id: -1001, type: "supergroup", title: "Old", is_forum: true }); }) };
  probe.read({ botId: 1, chatId: -1001, revision: 1, open: () => slow });
  await settled();
  const current = { botId: 2, chatId: -1002, revision: 2, open: () => healthy("New") };
  probe.read(current);
  answer?.();
  await settled();
  expect(probe.read(current)).toMatchObject({ health: "ok", groupTitle: "New" });
});

test("being told to slow down is not a broken connection", async () => {
  let now = 0;
  const probe = new BotProbe({ now: () => now });
  let api = healthy("Team");
  const target = { botId: 1, chatId: -1001, revision: 1, open: () => api };
  probe.read(target);
  await settled();
  api = { ...api, getMe: async () => { throw new BotApiError("rate-limited", "getMe: 429", { status: 429, retryAfterSec: 5 }); } };
  now += 61_000;
  probe.read(target);
  await settled();
  expect(probe.read(target).health).toBe("ok");
});
