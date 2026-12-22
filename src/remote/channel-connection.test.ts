// The connected bot in `channels-status`: its names, its health, and that Telegram can neither delay nor fail the answer.
import { writeFileSync } from "node:fs";
import { afterEach, expect, spyOn, test } from "bun:test";
import { ensureKeryxSubdir } from "../lib/config-dir";
import { recordBotIdentity } from "./bot-identity";
import { BotProbe, groupTitleText, MAX_GROUP_TITLE_CHARS, type ProbeApi } from "./bot-probe";
import { commitChannelRecord, disconnectChannelRecord } from "./channel-record";
import { ChannelsController } from "./channels";
import { ChannelsClient } from "./channels-client";
import { saveBotToken } from "./config";
import { desktopTelegramChannel } from "./desktop-telegram-channel";
import type { ChannelsStatusResponse, TelegramConnection } from "./protocol";
import type { RemoteHub } from "./hub";
import { makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { FAKE_CHAT_ID, testConfig, until } from "./remote.test-helpers";
import { telegramGroupUrl } from "./topic-url";
import { BotApiError, type BotApi } from "./types";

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

test("a hub that lost its token to another poller is a conflict before it has stopped", async () => {
  const made = await pairedRig();
  let state = "running";
  const controller = new ChannelsController({
    experimentalControl: true,
    host: {
      dir: made.dir, machine: "studio", hub: () => ({ list: () => [], pollerStatus: () => ({ state }) }) as unknown as RemoteHub, hubReason: () => undefined,
      startHub: async () => ({ ok: true }), stopHub: async () => undefined, settle: async () => undefined, openApi: () => ({ ok: false, reason: "not used" }),
      openProbe: () => made.api,
    },
  });
  const seen = async () => ((await (await controller.handle("channels-status", new Request("http://localhost/"))).json()) as ChannelsStatusResponse).telegram;
  await until(async () => (await seen()).connection?.health === "ok", "a healthy bot");
  state = "conflict";
  expect(await seen()).toMatchObject({ state: "connected", connection: { health: "conflict" } });
});

test("a service that is still starting is checking, not broken", async () => {
  const made = await pairedRig();
  const getUpdates = made.api.getUpdates.bind(made.api);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let polled = false;
  made.api.getUpdates = async (...args: Parameters<BotApi["getUpdates"]>) => {
    polled = true;
    await held;
    return getUpdates(...args);
  };
  const starting = serve(made);
  try {
    await until(() => polled, "the first poll");
    // Past the first check of the bot too: it is fine, and still nobody polls for it.
    await until(async () => (await status(made)).telegram.connection?.groupTitle === "Keryx", "the title");
    const during = (await status(made)).telegram;
    expect(during.state).toBe("off");
    expect(during.connection?.health).toBe("checking");
  } finally {
    release();
  }
  await starting;
  await connectionWhen(made, "ok");
});

test("a hub that is off because the assistant has its bot says so", async () => {
  const made = await pairedRig();
  const token = `${(await made.api.getMe()).id}:${SECRET}`;
  writeFileSync(`${ensureKeryxSubdir(["assistant"], made.dir)}/bot-token`, `${token}\n`, { mode: 0o600 });
  recordBotIdentity("assistant", token, made.dir);
  await serve(made);
  expect((await status(made)).telegram).toMatchObject({ state: "off", connection: { health: "bot-in-use" } });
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
  made.api.setTokenRejected(false);
  made.api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request: not enough rights to send text messages", { status: 400 }), 5);
  expect(await send()).toEqual({ ok: false, code: "send-failed" });
});

test("a request to wait is its own test result and leaves the connection as it was", async () => {
  const made = await pairedRig();
  await serve(made);
  await connectionWhen(made, "ok");
  made.api.rateLimitNext("sendMessage", 5, 5);
  expect(await desktopTelegramChannel({ action: "test", expectedRevision: 1 }, new ChannelsClient({ dir: made.dir }))).toEqual({ ok: false, code: "rate-limited" });
  expect((await status(made)).telegram.connection?.health).toBe("ok");
});

test("a test message that arrives ends a problem that is over, and leaves a healthy answer alone", async () => {
  const made = await pairedRig();
  // The clock stands still, so only the test message can cause another check.
  await serve(made, { now: () => 1_000_000 });
  made.api.failNext("getMe", new BotApiError("network", "getMe: request failed"));
  await connectionWhen(made, "unreachable");
  const send = () => desktopTelegramChannel({ action: "test", expectedRevision: 1 }, new ChannelsClient({ dir: made.dir }));
  expect(await send()).toMatchObject({ ok: true });
  expect((await status(made)).telegram.connection?.health).not.toBe("unreachable");
  await connectionWhen(made, "ok");
  expect(await send()).toMatchObject({ ok: true });
  expect((await status(made)).telegram.connection?.health).toBe("ok");
});

test("a test message that arrives ends the wait Telegram asked for", async () => {
  const made = await pairedRig();
  // The clock stands still, so the wait never ends by itself.
  await serve(made, { now: () => 1_000_000 });
  made.api.rateLimitNext("getMe", 600);
  for (let read = 0; read < 3; read += 1) {
    expect((await status(made)).telegram.connection?.health).toBe("checking");
    await settled();
  }
  expect(await desktopTelegramChannel({ action: "test", expectedRevision: 1 }, new ChannelsClient({ dir: made.dir }))).toMatchObject({ ok: true });
  await connectionWhen(made, "ok");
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

test("a disconnected record gives no group link", async () => {
  const made = await pairedRig();
  const removed = await disconnectChannelRecord(1, made.dir);
  if (!removed.ok) throw new Error("fixture could not disconnect");
  await serve(made);
  expect(await desktopTelegramChannel({ action: "group-link", expectedRevision: removed.value.revision }, new ChannelsClient({ dir: made.dir }))).toEqual({ ok: false, code: "no-link" });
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

/** `healthy`, with `getChat` answered by hand. */
function held(title: string): { api: ProbeApi; answer(): void; asked(): number } {
  let resolveChat: (() => void) | undefined;
  let asked = 0;
  const api = healthy(title);
  return {
    asked: () => asked,
    answer: () => resolveChat?.(),
    api: { ...api, getChat: (input) => { asked += 1; return new Promise((resolve) => { resolveChat = () => resolve(api.getChat(input)); }); } },
  };
}

test("another bot starts without the old names, and a late answer about the old one is dropped", async () => {
  const probe = new BotProbe();
  const old = held("Old");
  const next = held("New");
  const before = { botId: 1, chatId: -1001, revision: 1, open: () => old.api };
  const current = { botId: 2, chatId: -1002, revision: 2, open: () => next.api };
  probe.read(before);
  await settled();
  expect(probe.read(before).botUsername).toBe("example_bot");
  expect(probe.read(current)).toEqual({ health: "checking" });
  await settled();
  // The check of the new bot is still waiting, so whatever changes now came from the old one.
  old.answer();
  await settled();
  expect(probe.read(current)).toEqual({ health: "checking", botUsername: "example_bot" });
  expect(next.asked()).toBe(1);
  next.answer();
  await settled();
  expect(probe.read(current)).toMatchObject({ health: "ok", groupTitle: "New" });
});

test("a new revision of the same channel is checked at once and keeps the names", async () => {
  const probe = new BotProbe();
  const target = { botId: 1, chatId: -1001, revision: 1, open: () => healthy("Team") };
  probe.read(target);
  await settled();
  expect(probe.read(target).health).toBe("ok");
  expect(probe.read({ ...target, revision: 2 })).toEqual({ health: "checking", botUsername: "example_bot", groupTitle: "Team" });
  await settled();
  expect(probe.read({ ...target, revision: 2 }).health).toBe("ok");
});

test("reads during a check start no second one, and its time limit does not keep the process alive", async () => {
  const timers = spyOn(globalThis, "setTimeout");
  try {
    const probe = new BotProbe({ timeoutMs: 12_345 });
    const slow = held("Team");
    const target = { botId: 1, chatId: -1001, revision: 1, open: () => slow.api };
    probe.read(target);
    await settled();
    for (let read = 0; read < 5; read += 1) probe.read(target);
    await settled();
    expect(slow.asked()).toBe(1);
    const limits = timers.mock.calls.flatMap(([, ms], index) => (ms === 12_345 ? [timers.mock.results[index]?.value as unknown as NodeJS.Timeout] : []));
    expect(limits).toHaveLength(2);
    for (const timer of limits) expect(timer.hasRef()).toBe(false);
    slow.answer();
    await settled();
  } finally {
    timers.mockRestore();
  }
});

test("a slow Telegram that answers every call is not a silent one", async () => {
  const later = <T>(value: Promise<T>): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), 120));
  const api = healthy("Team");
  const target = { botId: 1, chatId: -1001, revision: 1, open: (): ProbeApi => ({ getMe: () => later(api.getMe()), getChat: (input) => later(api.getChat(input)), getChatMember: (input) => later(api.getChatMember(input)) }) };
  // The three calls together take longer than the limit of one.
  const probe = new BotProbe({ timeoutMs: 300 });
  await until(() => probe.read(target).health !== "checking", "an answer");
  expect(probe.read(target).health).toBe("ok");
});

test("being told to slow down is not a broken connection, and is obeyed", async () => {
  let now = 0;
  let limited = false;
  let asked = 0;
  const probe = new BotProbe({ now: () => now });
  const target = {
    botId: 1, chatId: -1001, revision: 1,
    open: (): ProbeApi => ({ ...healthy("Team"), getMe: async () => {
      asked += 1;
      if (limited) throw new BotApiError("rate-limited", "getMe: 429", { status: 429, retryAfterSec: 40 });
      return { id: 1, username: "example_bot" };
    } }),
  };
  const read = async () => {
    probe.read(target);
    await settled();
    return probe.read(target).health;
  };
  expect(await read()).toBe("ok");
  limited = true;
  now += 61_000;
  expect(await read()).toBe("ok");
  expect(asked).toBe(2);
  now += 39_000;
  await read();
  expect(asked).toBe(2);
  now += 1_000;
  await read();
  expect(asked).toBe(3);
  // The answer from before the refusals still gets old.
  for (let minute = 0; minute < 60; minute += 1) {
    now += 60_000;
    await read();
  }
  expect(await read()).toBe("checking");
  limited = false;
  now += 60_000;
  expect(await read()).toBe("ok");
});

test("a check asked for again still waits as long as Telegram said", async () => {
  let asked = 0;
  const probe = new BotProbe({ now: () => 0 });
  const target = { botId: 1, chatId: -1001, revision: 1, open: (): ProbeApi => ({ ...healthy("Team"), getMe: async () => { asked += 1; throw new BotApiError("rate-limited", "getMe: 429", { status: 429, retryAfterSec: 5 }); } }) };
  probe.read(target);
  await settled();
  probe.recheck();
  expect(probe.read(target).health).toBe("checking");
  await settled();
  expect(asked).toBe(1);
});

/** A bot whose first check is told to wait `retryAfterSec`; every later one is answered. */
function limitedOnce(botId: number, retryAfterSec: number): { target: { botId: number; chatId: number; revision: number; open(): ProbeApi }; asked(): number } {
  let asked = 0;
  return {
    asked: () => asked,
    target: { botId, chatId: -1001, revision: 1, open: () => ({ ...healthy("Team"), getMe: async () => {
      asked += 1;
      if (asked === 1) throw new BotApiError("rate-limited", "getMe: 429", { status: 429, retryAfterSec });
      return { id: botId, username: "example_bot" };
    } }) },
  };
}

test("a wait of days is obeyed for an hour", async () => {
  let now = 0;
  const probe = new BotProbe({ now: () => now });
  const { target, asked } = limitedOnce(1, 7 * 86_400);
  probe.read(target);
  await settled();
  now += 59 * 60_000;
  probe.read(target);
  await settled();
  expect(asked()).toBe(1);
  now += 60_000;
  probe.read(target);
  await settled();
  expect(probe.read(target).health).toBe("ok");
});

test("the wait one bot was told does not hold another one back", async () => {
  const probe = new BotProbe({ now: () => 0 });
  probe.read(limitedOnce(1, 600).target);
  await settled();
  const next = { botId: 2, chatId: -1001, revision: 1, open: () => healthy("Team") };
  probe.read(next);
  await settled();
  expect(probe.read(next).health).toBe("ok");
});
