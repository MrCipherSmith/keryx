// What an older Keryx would start the previous bot from goes only after a switch succeeded, never before and never after a rollback.

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { commitChannelRecord, loadChannelRecord } from "./channel-record";
import { stageChannelToken } from "./channel-staging";
import { saveBotToken, saveRemoteConfig } from "./config";
import { FakeBotApi } from "./fake-bot-api";
import { botTokenPath, remoteConfigPath } from "./paths";
import { makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { FAKE_CHAT_ID, until } from "./remote.test-helpers";

const CODE = "ABCD2345";
const TOKEN = "123456:abcdefghijklmnopqrstuv";
const config = { schemaVersion: 1 as const, chatId: FAKE_CHAT_ID, allowedUserIds: [42], orphanMs: 2345, runTimeoutMs: 0, permissionMode: "ask" as const, approvalTimeoutMs: 30000 };
let rig: Rig;
afterEach(async () => rig.cleanup());

const request = (body: object): Request => new Request("http://localhost", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const leftovers = () => [existsSync(botTokenPath(rig.dir)), existsSync(remoteConfigPath(rig.dir))];

/** A connected record plus the two files of an older Keryx, as migration leaves them. */
async function connectedWithOldFiles(): Promise<void> {
  expect((await commitChannelRecord(null, { token: TOKEN, bot: await rig.api.getMe(), config }, rig.dir)).ok).toBe(true);
  expect(saveBotToken(TOKEN, rig.dir).ok).toBe(true);
  expect(saveRemoteConfig(config, rig.dir).ok).toBe(true);
  expect(leftovers()).toEqual([true, true]);
}

test("a token change for the same bot erases the old files only once it succeeded", async () => {
  rig = makeRig({ configured: false });
  await connectedWithOldFiles();
  const serve = await rig.startServe({ service: { revisionedChannelControl: true, pollTimeoutSec: 0 } });
  const staged = stageChannelToken("123456:zyxwvutsrqponmlkjihgfe", rig.dir);
  if (!staged.ok) throw new Error("staging failed");
  const call = (body: object) => serve.service.surface.handle("channels-control", request(body), { untimed: () => {} });
  const begun = await call({ version: 1, action: "begin", expectedRevision: 1, stagingId: staged.value });
  const { operationId } = await begun.json() as { operationId: string };
  expect(leftovers()).toEqual([true, true]);
  expect((await call({ version: 1, action: "confirm", expectedRevision: 1, operationId })).status).toBe(200);
  expect(leftovers()).toEqual([false, false]);
  expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "connected", revision: 2 } });
});

/** Pair another bot up to the point where only the confirmation is left. */
async function pairCandidate(serve: ServeInstance, candidate: FakeBotApi): Promise<() => Promise<Response>> {
  const staged = stageChannelToken("987654:zyxwvutsrqponmlkjihgfe", rig.dir);
  if (!staged.ok) throw new Error("staging failed");
  const call = (body: object) => serve.service.surface.handle("channels-control", request(body), { untimed: () => {} });
  const { operationId } = await (await call({ version: 1, action: "begin", expectedRevision: 1, stagingId: staged.value })).json() as { operationId: string };
  const state = async () => (await (await call({ version: 1, action: "status", expectedRevision: 1, operationId })).json() as { pairing: { state: string } }).pairing.state;
  candidate.pushPrivateMessage({ fromId: 42, text: CODE });
  await until(async () => await state() === "waiting-for-confirmation", "candidate claim");
  expect((await call({ version: 1, action: "confirm-account", expectedRevision: 1, operationId })).status).toBe(200);
  candidate.pushMyChatMember({ fromId: 42 });
  await until(async () => await state() === "ready", "candidate group");
  expect(leftovers()).toEqual([true, true]);
  return () => call({ version: 1, action: "confirm", expectedRevision: 1, operationId });
}

test("a switch to another bot erases the old files after it succeeded", async () => {
  rig = makeRig({ configured: false });
  const candidate = new FakeBotApi({ botId: 987654 });
  await connectedWithOldFiles();
  const serve = await rig.startServe({ service: { revisionedChannelControl: true, candidateApi: () => candidate, pairing: { code: CODE, pollTimeoutSec: 0 }, pollTimeoutSec: 0 } });
  const confirm = await pairCandidate(serve, candidate);
  expect((await confirm()).status).toBe(200);
  expect(leftovers()).toEqual([false, false]);
  expect(loadChannelRecord(rig.dir)).toMatchObject({ ok: true, value: { state: "connected", revision: 2, bot: { id: 987654 } } });
});

test("a switch that was rolled back keeps the old files", async () => {
  rig = makeRig({ configured: false });
  const candidate = new FakeBotApi({ botId: 987654 });
  await connectedWithOldFiles();
  const serve = await rig.startServe({ service: { revisionedChannelControl: true, candidateApi: () => candidate, afterBindingRevocation: async () => { throw new Error("fixture"); }, pairing: { code: CODE, pollTimeoutSec: 0 }, pollTimeoutSec: 0 } });
  const confirm = await pairCandidate(serve, candidate);
  expect((await confirm()).status).toBe(503);
  expect(leftovers()).toEqual([true, true]);
});
