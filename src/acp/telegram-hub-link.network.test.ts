// The desktop session's Telegram topic carries the link to the session's stored copy on the Hub, through
// the production composition: the agent server builds the real shell client, the client registers with a
// real serve on a loopback port, and the fake Bot API stands where Telegram is. The link is what the
// builder makes from real sync state in the session's own directory. Loopback only.

import { expect, test } from "bun:test";
import path from "node:path";
import { type ChannelsResult, ChannelsClient, type RevisionedChannelResponse } from "../remote/channels-client";
import { desktopTelegramChannel } from "../remote/desktop-telegram-channel";
import { makeRig, type Rig } from "../remote/remote.http.test-helpers";
import { until } from "../remote/remote.test-helpers";
import { sessionDir } from "../session/paths";
import { hubSessionLinkOf } from "../session/sync/hub-link";
import { writeSessionSyncState } from "../session/sync/state";
import { shellHarness } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";

const HUB = "https://hub.example.test";
const PROJECT = "3f2b8c1e-9a4d-4e7b-8c21-5d6f7a8b9c0d";
const STORED = "b7e1c2d3-4f5a-4b6c-9d7e-8f9a0b1c2d3e";
const LINK = `${HUB}/?project=${PROJECT}&view=library&synced=${STORED}`;

/** The link targets of one message as Telegram receives them: the `href` values, entities decoded. */
function linkTargets(html: string): string[] {
  return [...html.matchAll(/<a href="([^"]*)">/g)].map((match) => (match[1] ?? "").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
}

/** Pairs the rig's serve with the fake Telegram the way the desktop does, so the serve reports a connected channel. */
async function pairDesktopChannel(rig: Rig): Promise<void> {
  const account = 42;
  const code = "ABCD2345";
  const client = new ChannelsClient({ dir: rig.dir });
  const channel = <T,>(request: unknown) => desktopTelegramChannel(request, client) as Promise<ChannelsResult<T>>;
  await rig.startServe({ service: { experimentalChannelControl: true, pairing: { code, pollTimeoutSec: 0 } } });
  const { id: botId } = await rig.api.getMe();
  const begin = await channel<RevisionedChannelResponse>({ action: "begin", token: `${botId}:abcdefghijklmnopqrstuv`, expectedRevision: null });
  if (!begin.ok) throw new Error(`Fixture pairing failed: ${begin.code}`);
  const operation = { operationId: begin.value.operationId, expectedRevision: null };
  const pairing = async (): Promise<string | undefined> => {
    const next = await channel<RevisionedChannelResponse>({ action: "operation-status", ...operation });
    return next.ok ? next.value.pairing?.state : undefined;
  };
  rig.api.pushPrivateMessage({ fromId: account, text: `/start ${code}` });
  await until(async () => await pairing() === "waiting-for-confirmation", "operator claim");
  expect(await channel({ action: "confirm-account", ...operation })).toMatchObject({ ok: true });
  rig.api.pushMyChatMember({ fromId: account });
  await until(async () => await pairing() === "ready", "verified forum");
  expect(await channel({ action: "confirm", ...operation })).toMatchObject({ ok: true, value: { state: "connected", revision: 1 } });
}

test("a desktop session with a stored copy opens a Telegram topic that links to it on the Hub", async () => {
  const rig = makeRig({ configured: false });
  try {
    await pairDesktopChannel(rig);
    const h = shellHarness({
      clientCapabilities: { _meta: { keryx: { telegramSession: true } } },
      serverOptions: { telegramSessionEnabled: true, shellConfigDir: rig.dir },
    });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const plain = (await h.newSession()).sessionId;
      const dir = sessionDir(h.projectDir, sessionId, path.join(h.projectDir, "data"));
      writeSessionSyncState(dir, { hubUrl: HUB, hubProjectId: PROJECT, hubSessionId: STORED, generation: 1, seq: 1, contextVersion: 1, prefixDigest: "digest" });
      expect(hubSessionLinkOf(dir)).toBe(LINK);

      const attach = async (owner: string, topicName: string): Promise<number> => {
        const id = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId: owner, topicName });
        const result = (await h.waitFor((frame) => frame.id === id)).result;
        expect(result).toMatchObject({ sessionId: owner, state: "active" });
        const threadId = Number(String(result?.["topicUrl"]).split("/").at(-1));
        expect(Number.isSafeInteger(threadId)).toBe(true);
        return threadId;
      };
      const targets = (threadId: number): string[] => rig.api.sentTo(threadId).flatMap((message) => linkTargets(message.text));

      const threadId = await attach(sessionId, "Stored session");
      await until(() => targets(threadId).length > 0, "the Hub link in the session's topic");
      expect([...new Set(targets(threadId))]).toEqual([LINK]);

      // A session of the same connection with no stored copy gets a topic with no link in it.
      const plainThread = await attach(plain, "Plain session");
      await until(() => rig.api.sentTo(plainThread).length > 0, "the opening note of the plain topic");
      expect(targets(plainThread)).toEqual([]);
    } finally { await h.end(); }
  } finally { await rig.cleanup(); }
}, 15_000);
