// Scenario (AV-5.3): the daily digest. The assistant runs overnight; at 09:00 local it posts one digest to its general
// topic, naming a scheduled run that failed and a question that waits; restarted at 09:05 it posts no second one; the
// next day, with nothing to report, it posts nothing. No model and no chat: the digest is built from the journals.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveAssistantTelegramConfig } from "../../../src/assistant/config-write";
import { submitRequest } from "../../../src/assistant/broker";
import { readDigestState } from "../../../src/assistant/digest-clock";
import { runAssistant, type AssistantTick, type RunAssistantOptions } from "../../../src/assistant/process";
import { fileRequestStore, RequestRegistry } from "../../../src/assistant/request-registry";
import { cardsSent, request, stubProvider } from "../../../src/assistant/telegram.test-helpers";
import { registerProject } from "../../../src/lib/project-registry";
import { FakeBotApi } from "../../../src/remote/fake-bot-api";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";
import { appendTriggerRunRecord, type TriggerRunRecord } from "../../../src/trigger/record";

let base: string;
let dir: string;
let api: FakeBotApi;
let now: Date;
let stop: (() => Promise<void>) | undefined;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-scenario-digest-")));
  dir = path.join(base, "keryx");
  mkdirSync(dir);
  api = new FakeBotApi();
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  rmSync(base, { recursive: true, force: true });
});

/** The assistant as a process: `ticks` polls after the clock moves to `at`. */
async function startAssistantAt(at: string, digest: RunAssistantOptions["digest"] = {}): Promise<{ moveTo(at: string): Promise<void> }> {
  now = new Date(at);
  const seen: AssistantTick[] = [];
  const controller = new AbortController();
  const running = runAssistant({
    dir,
    bot: api,
    provider: stubProvider(),
    pid: 4242,
    isAlive: () => true,
    pollMs: 5,
    telegramTimeoutSec: 1,
    signal: controller.signal,
    onTick: (tick) => seen.push(tick),
    digest: { now: () => now, timeZone: "Europe/Berlin", ...digest },
  });
  stop = async () => {
    controller.abort();
    await running;
  };
  // Two whole polls after the move: the first may have read the clock before it.
  const settled = async (): Promise<void> => {
    const from = seen.length;
    await until(() => seen.length >= from + 2, "two polls");
    expect(seen.map((tick) => tick.error).filter((error) => error !== undefined)).toEqual([]);
  };
  await settled();
  return {
    async moveTo(next) {
      now = new Date(next);
      await settled();
    },
  };
}

const digests = (): string[] => cardsSent(api).map((message) => message.text).filter((text) => text.startsWith("Daily digest"));

test("a stop in the middle of a send waits for the message, so the day marked as done has its digest", async () => {
  expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "scenario assistant" }, dir).ok).toBe(true);
  const send = api.sendMessage.bind(api);
  let sending = false;
  let sent = false;
  api.sendMessage = async (...args: Parameters<typeof send>) => {
    if (!JSON.stringify(args).includes("slow digest")) return send(...args);
    sending = true;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const result = await send(...args);
    sent = true;
    return result;
  };
  const assistant = await startAssistantAt("2026-12-21T20:00:00Z", { read: async () => ({ text: "slow digest", quiet: false, problems: [] }) });
  await assistant.moveTo("2026-12-22T08:00:00Z");
  await until(() => sending, "the send to start");
  expect(sent).toBe(false);
  await stop?.();
  expect(sent).toBe(true);
  // Finished, not only sent: the window of the next digest starts here.
  expect(readDigestState(dir)).toMatchObject({ day: "2026-12-22", until: "2026-12-22T08:00:00.000Z" });
});

test("project folders that hang hold neither the polls nor a stop", async () => {
  expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "scenario assistant" }, dir).ok).toBe(true);
  let reads = 0;
  const assistant = await startAssistantAt("2026-12-21T20:00:00Z", { read: () => { reads += 1; return new Promise(() => undefined); } });
  await assistant.moveTo("2026-12-22T08:00:00Z");
  await until(() => reads === 1, "the read to start");
  await assistant.moveTo("2026-12-22T08:01:00Z");
  expect(reads).toBe(1);
  const before = Date.now();
  await stop?.();
  expect(Date.now() - before).toBeLessThan(4_000);
});

test("one digest at 09:00 in the general topic, none again after a restart at 09:05, none on a quiet day", async () => {
  expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "scenario assistant" }, dir).ok).toBe(true);
  const alpha = path.join(base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  writeFileSync(path.join(alpha, ".metaproject", "index.md"), "# Index\n");
  expect(registerProject(alpha, { dir, displayName: "alpha" }).ok).toBe(true);
  const failed = { at: "2026-12-22T02:00:00.000Z", trigger: "nightly", firedBy: { kind: "cron" }, action: { kind: "agent-task" }, outcome: "failed", detail: "stopped at https://ci.example/run", cost: { recorded: false, reason: "x" } };
  await appendTriggerRunRecord(alpha, failed as unknown as Omit<TriggerRunRecord, "v">);
  const session = RequestRegistry.load(fileRequestStore(dir), { owner: "77/session", now: () => new Date("2026-12-22T03:00:00Z") }).registry;
  const question = session.open({ source: { kind: "project-session", sessionId: "s1", project: alpha }, kind: "question", question: { text: "Which branch?", options: [] } });

  // The row the relay writes when it hands the question to the operator.
  expect(submitRequest(request("r1", { project: alpha, registryId: question.id }), dir)).toEqual({ ok: true });

  // Berlin is UTC+1: 09:00 is 08:00Z.
  const overnight = await startAssistantAt("2026-12-21T20:00:00Z");
  await overnight.moveTo("2026-12-22T07:59:00Z");
  expect(digests()).toEqual([]);
  await overnight.moveTo("2026-12-22T08:00:00Z");
  await until(() => digests().length === 1, "the digest");
  const [text] = digests();
  expect(text).toContain("Waiting on you (1)\n- alpha: Which branch?, since 04:00");
  expect(text).toContain("Failed (1)\n- alpha · nightly failed, 03:00: stopped at https[:]//ci[.]example/run");
  expect(text).toContain("spend: $0.00 (no calls)");
  const general = api.topics().find((topic) => topic.name === "scenario assistant");
  expect(cardsSent(api).find((message) => message.text === text)?.messageThreadId).toBe(general?.messageThreadId as number);
  await stop?.();

  const restarted = await startAssistantAt("2026-12-22T08:05:00Z");
  expect(digests()).toHaveLength(1);

  session.settle(question.id, "answered", { by: "owner", where: "desktop" });
  await restarted.moveTo("2026-12-23T08:00:00Z");
  await until(() => readDigestState(dir)?.day === "2026-12-23", "the quiet day to be looked at");
  expect(digests()).toHaveLength(1);
});
