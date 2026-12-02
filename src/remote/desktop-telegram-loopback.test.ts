import { expect, test } from "bun:test";
import { shellHarness, textRound, updateOf } from "../acp/shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "../acp/telegram-session";
import { type ChannelsResult, ChannelsClient, type RevisionedChannelResponse } from "./channels-client";
import { desktopTelegramChannel } from "./desktop-telegram-channel";
import { makeRig } from "./remote.http.test-helpers";
import { until } from "./remote.test-helpers";

test("Desktop control pairs over real loopback and mirrors only its attached ACP session", async () => {
  const rig = makeRig({ configured: false });
  const account = 42;
  const code = "ABCD2345";
  const client = new ChannelsClient({ dir: rig.dir });
  const channel = <T,>(request: unknown) => desktopTelegramChannel(request, client) as Promise<ChannelsResult<T>>;
  try {
    await rig.startServe({ service: { experimentalChannelControl: true, pairing: { code, pollTimeoutSec: 0 } } });
    expect(await channel({ action: "status" })).toMatchObject({ ok: true, value: { capabilities: { desktopTelegram: 1 }, revision: null } });
    const { id: botId } = await rig.api.getMe();
    const begin = await channel<RevisionedChannelResponse>({ action: "begin", token: `${botId}:abcdefghijklmnopqrstuv`, expectedRevision: null });
    if (!begin.ok) throw new Error(`Fixture pairing failed: ${begin.code}`);
    const operation = { operationId: begin.value.operationId, expectedRevision: null };
    const pairing = async () => {
      const next = await channel<RevisionedChannelResponse>({ action: "operation-status", ...operation });
      return next.ok ? next.value.pairing?.state : undefined;
    };
    rig.api.pushPrivateMessage({ fromId: account, text: `/start ${code}` });
    await until(async () => await pairing() === "waiting-for-confirmation", "operator claim");
    expect(await channel({ action: "confirm-account", ...operation })).toMatchObject({ ok: true });
    rig.api.pushMyChatMember({ fromId: account });
    await until(async () => await pairing() === "ready", "verified forum");
    expect(await channel({ action: "confirm", ...operation })).toMatchObject({ ok: true, value: { state: "connected", revision: 1 } });
    expect(await channel({ action: "test", expectedRevision: 1 })).toMatchObject({ ok: true, value: { delivered: true } });
    expect(rig.api.sent.some(message => message.chatId === rig.api.chatId && message.messageThreadId === undefined)).toBe(true);

    const h = shellHarness({ rounds: [textRound("Fixture answer from Telegram."), textRound("Fixture answer from Desktop.")],
      clientCapabilities: { _meta: { keryx: { telegramSession: true } } },
      serverOptions: { telegramSessionEnabled: true, shellConfigDir: rig.dir } });
    try {
      const { result } = await h.initialize();
      expect(result).toMatchObject({ _meta: { keryx: { extensions: expect.arrayContaining([ACP_TELEGRAM_SESSION_METHOD]) } } });
      const { sessionId } = await h.newSession();
      const other = (await h.newSession()).sessionId;
      const control = async (operation: string, owner = sessionId) => {
        const id = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation, sessionId: owner, ...(operation === "attach" ? { topicName: "QA control" } : {}) });
        return (await h.waitFor(frame => frame.id === id)).result;
      };
      const attached = await control("attach");
      expect(attached).toMatchObject({ sessionId, state: "active" });
      expect(await control("status", other)).toMatchObject({ sessionId: other, state: "detached" });
      const threadId = Number(String(attached?.topicUrl).split("/").at(-1));
      expect(Number.isSafeInteger(threadId)).toBe(true);
      const sent = (text: string) => rig.api.sentTo(threadId).some(message => message.text.includes(text));

      rig.api.pushMessage({ fromId: account, text: "Control message from the fixture", threadId });
      await until(() => sent("Fixture answer from Telegram."), "the Telegram-origin turn reply");
      expect(h.frames.filter(frame => updateOf(frame).sessionUpdate === "_keryx/telegram/turn").map(frame => frame.params?.sessionId)).toEqual([sessionId, sessionId]);

      const prompt = h.prompt(sessionId, "A control message from Desktop");
      expect((await h.waitFor(frame => frame.id === prompt)).result).toMatchObject({ stopReason: "end_turn" });
      await until(() => sent("Fixture answer from Desktop."), "the Desktop-origin turn reply");
      expect(await control("detach")).toMatchObject({ state: "detached" });
      expect(rig.api.closedTopics).toContainEqual({ chatId: rig.api.chatId, messageThreadId: threadId });
    } finally { await h.end(); }
  } finally { await rig.cleanup(); }
}, 15_000);
