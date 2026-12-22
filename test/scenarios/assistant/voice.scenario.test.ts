// Slice D (AV-5.5): a voice note in the assistant's topic is transcribed, echoed, answered, and the answer is spoken.
// The speech process (`kesha`) is an injected `KeshaRunner`; nothing starts a real one.

import { afterEach, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assistantDirPath } from "../../../src/assistant/paths";
import { VoiceError, type KeshaRunner } from "../../../src/assistant/voice";
import { until } from "../../../src/remote/remote.test-helpers";
import { OWNER_ID, startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const SPOKEN = "how many tests fail?";
const REPLY = "Two tests fail in the cart module.";
const RECAP = "Two cart tests fail.";

interface Call {
  readonly args: readonly string[];
  readonly stdin: string | undefined;
}

/** A fake `kesha`: transcribes to `SPOKEN`; `say` writes audio to the `--out` file the caller named. */
function fakeKesha(calls: Call[], failTranscription = false): KeshaRunner {
  return async (args, options) => {
    calls.push({ args: [...args], stdin: options.stdin });
    if (args[0] === "say") {
      const out = args[args.indexOf("--out") + 1];
      if (out === undefined) throw new VoiceError("no --out");
      writeFileSync(out, new Uint8Array([9, 9, 9]));
      return "";
    }
    if (failTranscription) throw new VoiceError("kesha stopped with code 1");
    return `${SPOKEN}\n[lang: en, confidence: 1.00]\n`;
  };
}

test("a voice note is echoed as a transcript, answered, and the recap of the answer is spoken", async () => {
  const calls: Call[] = [];
  world = await startWorld({ scenario: "voice", voice: { run: fakeKesha(calls) } });
  const { api } = world;

  const { promptId, prompt } = await world.ownerSendsVoiceInTelegram();
  // What the chat is asked is the transcript, not the audio, and not kesha's language line.
  expect(prompt).toContain(SPOKEN);
  expect(prompt).not.toContain("[lang:");
  await world.turnEnded(promptId);
  await until(() => api.sentVoices.length >= 1, "the spoken recap");

  // Order in the topic: the transcript echo first, then the reply.
  const messages = world.telegramMessages();
  const echo = messages.findIndex((message) => message.text.includes(SPOKEN));
  const reply = messages.findIndex((message) => message.text.includes(REPLY));
  expect(echo).toBeGreaterThanOrEqual(0);
  expect(reply).toBeGreaterThan(echo);
  expect(messages[echo]?.messageThreadId).toBe(world.threadId);
  expect(world.chatReply()).toBe(REPLY);

  // The recap was asked of the model with the reply's text, and what the model said is what kesha speaks.
  expect(world.modelRequests).toHaveLength(2);
  expect(JSON.stringify(world.modelRequests[1]?.messages)).toContain(REPLY);
  const say = calls.find((call) => call.args[0] === "say");
  expect(say?.stdin).toBe(RECAP);
  expect(api.sentVoices).toHaveLength(1);
  expect(api.sentVoices[0]?.bytes).toBe(3);
  // The audio files do not stay on disk.
  await until(() => readdirSync(path.join(assistantDirPath(world!.dir), "voice-tmp")).length === 0, "the temp audio to be removed");
}, 20_000);

test("a voice note that cannot be transcribed gets a notice and queues nothing", async () => {
  const calls: Call[] = [];
  world = await startWorld({ scenario: "voice", voice: { run: fakeKesha(calls, true) } });
  const { api } = world;

  api.registerFile("voice-bad", new Uint8Array([1, 2, 3]));
  api.pushVoice({ fromId: OWNER_ID, fileId: "voice-bad", duration: 2, threadId: world.threadId, mimeType: "audio/ogg" });
  await until(() => world!.telegramMessages().some((message) => message.text.includes("could not be transcribed")), "the notice");

  const notice = world.telegramMessages().find((message) => message.text.includes("could not be transcribed"));
  expect(notice?.text).toContain("kesha stopped with code 1");
  expect(notice?.text).toContain("Send it as text");
  // Nothing reached the chat: no incoming message, no model call, no spoken recap.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(world.chat.frames.some((f) => f.method === "_keryx/assistant/incoming")).toBe(false);
  expect(world.modelRequests).toHaveLength(0);
  expect(api.sentVoices).toHaveLength(0);
  expect(calls.every((call) => call.args[0] !== "say")).toBe(true);
}, 20_000);
