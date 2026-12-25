// A message is in its session's files from the start of its turn: closing the client, stopping the process and killing it
// while the turn waits for an approval all leave it there once, marked as not answered.

import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import { makeRig } from "../remote/remote.http.test-helpers";
import { OWNER_ID, until } from "../remote/remote.test-helpers";
import { createSession, listSessions, loadArchive, loadContext, persistHistory } from "../session";
import type { AcpServerOptions } from "./server";
import { driveTurn, recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";
import { ACP_CLIENT_METHODS } from "./protocol";

const T = 20_000;
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  removeFixtureFiles();
});

const MARK = "keryx stopped while it was being worked on";
const TEXT = "make the file";
const asksThenDone: Round[] = [toolRound("run", "shell_exec", { command: "touch made.txt" }), textRound("Done.")];

/** What another process would read of the session now. */
const saved = (h: ShellHarness, sessionId: string) => {
  const dataDir = path.join(h.projectDir, "data");
  return { context: loadContext(h.projectDir, sessionId, dataDir), archive: loadArchive(h.projectDir, sessionId, dataDir), summary: listSessions(h.projectDir, dataDir).find(({ id }) => id === sessionId) };
};
const count = (messages: readonly { content: string }[], text: string): number => messages.filter(({ content }) => content.includes(text)).length;

/** A turn begun by `from` that waits for an approval nobody gives. */
async function waiting(from: "typed" | "telegram", serverOptions: Partial<AcpServerOptions> = {}) {
  const rig = makeRig();
  cleanups.push(() => rig.cleanup());
  await rig.startServe();
  const { provider, requests } = recordingProvider(asksThenDone);
  const h = shellHarness({ serverOptions: { provider, telegramBindingTestOnly: { create: ({ topicName: _topicName, ...binding }) => rig.makeClient(binding) }, ...serverOptions } });
  await h.initialize();
  const { sessionId } = await h.newSession();
  if (from === "typed") h.prompt(sessionId, TEXT);
  else {
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    const { result } = await h.waitFor((frame) => frame.id === attach);
    rig.api.pushMessage({ fromId: OWNER_ID, text: TEXT, threadId: Number(String(result?.topicUrl).split("/").at(-1)) });
  }
  const ask = await h.waitFor((frame) => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  return { h, sessionId, ask, requests };
}

for (const from of ["typed", "telegram"] as const) {
  test(`${from}: the message is saved, marked, while its approval waits; a turn that ends normally leaves it once and unmarked`, async () => {
    const { h, sessionId, ask } = await waiting(from);
    const killed = saved(h, sessionId);
    for (const messages of [killed.context, killed.archive]) {
      expect(count(messages, TEXT)).toBe(1);
      expect(messages.at(-1)?.content).toContain(MARK);
      expect(messages.at(-1)?.provenance).toBe("harness");
    }
    expect(killed.summary?.title).toContain(TEXT);

    h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
    await until(() => updates(h.frames, "agent_message_chunk").some((update) => update.content?.text?.includes("Done.") === true), "the answer", T);
    await h.end();
    const ended = saved(h, sessionId);
    for (const messages of [ended.context, ended.archive]) {
      expect(count(messages, TEXT)).toBe(1);
      expect(count(messages, MARK)).toBe(0);
      expect(messages.at(-1)?.content).toBe("Done.");
    }
    if (from === "typed") {
      const named = updates(h.frames, "session_info_update").filter((update) => typeof update["title"] === "string");
      expect(named.at(-1)?.["title"]).toBe(ended.summary?.title);
    }
  }, T);

  for (const how of ["close", "shutdown"] as const) {
    test(`${from}: ${how} while the approval waits leaves the message once, marked, with what was done for it`, async () => {
      const stop = new AbortController();
      const { h, sessionId } = await waiting(from, { shutdown: stop.signal });
      if (how === "shutdown") stop.abort();
      await h.end();
      const { context, archive } = saved(h, sessionId);
      for (const messages of [context, archive]) {
        expect(count(messages, TEXT)).toBe(1);
        expect(count(messages, MARK)).toBe(1);
        expect(messages.at(-1)?.content).toContain(MARK);
      }
    }, T);
  }
}

test("a killed turn's session goes on: the model reads the message once with the mark, and the client is shown no mark", async () => {
  const killed = await waiting("typed");
  const { context } = saved(killed.h, killed.sessionId);
  await killed.h.end();
  const { provider, requests } = recordingProvider([textRound("ok")]);
  const h = shellHarness({ serverOptions: { provider } });
  cleanups.push(() => h.end());
  const handle = createSession({ cwd: h.projectDir, provider: "test", model: "test-model", dataDir: path.join(h.projectDir, "data") });
  persistHistory(handle, context, { provider: "test", model: "test-model" });
  await h.initialize();
  const id = h.request("session/load", { sessionId: handle.summary.id, cwd: h.projectDir, mcpServers: [] });
  expect((await h.waitFor((frame) => frame.id === id)).error).toBeUndefined();
  await driveTurn(h, handle.summary.id, "what now?");
  const asked = requests[0]!.messages.filter(({ role }) => role === "user").map(({ content }) => ({ content }));
  expect(count(asked, TEXT)).toBe(1);
  expect(asked.findIndex(({ content }) => content.includes(MARK))).toBe(asked.findIndex(({ content }) => content.includes(TEXT)) + 1);
  expect(JSON.stringify(h.frames)).toContain(TEXT);
  expect(JSON.stringify(h.frames)).not.toContain(MARK);
}, T);

test("a turn the operator stopped before the close is not marked", async () => {
  const { h, sessionId } = await waiting("typed");
  h.notify("session/cancel", { sessionId });
  await until(() => h.frames.some((frame) => (frame.result as { stopReason?: string } | undefined)?.stopReason === "cancelled"), "the stop", T);
  await h.end();
  const { context } = saved(h, sessionId);
  expect(count(context, TEXT)).toBe(1);
  expect(count(context, MARK)).toBe(0);
}, T);
