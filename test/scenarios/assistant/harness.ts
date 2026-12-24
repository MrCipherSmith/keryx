// Scenario harness for the operator assistant (assistant v2, P1, AV-1.1).
//
// One "world" runs the assistant end to end inside the test process:
//   - the assistant daemon (`runAssistant`) polling a fake Telegram Bot API (`FakeBotApi`),
//   - the assistant chat: a real ACP server in the `assistant` profile behind the in-process wire harness,
//     sharing the daemon's broker directory (the same files the two real processes share),
//   - a stand-in for Keryx Desktop on the ACP side (takes `_keryx/assistant/incoming`, sends the prompt, answers asks),
//   - a model that replays a recording (`recordings/<scenario>.jsonl`, one model round per line).
//
// Scenarios assert what the OWNER would see: Telegram messages, buttons and edits, and the ACP frames the chat gets.
// Nothing here reads a package's internals except through the same seams the unit tests use.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "../../../src/acp/assistant-project-replies";
import { ASSISTANT_SESSION_CONTROL_CAPABILITY } from "../../../src/acp/assistant-session-control";
import { ASSISTANT_SEND_TARGET_SESSION_CAPABILITY, ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "../../../src/acp/assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import type { Frame } from "../../../src/acp/server-harness.test-helpers";
import { removeFixtureFiles, shellHarness, updates, type ShellHarness } from "../../../src/acp/shell-profile.test-helpers";
import { readErrands } from "../../../src/assistant/errands";
import { saveAssistantTelegramConfig, setAssistantConfigValue } from "../../../src/assistant/config-write";
import { type AssistantTick, runAssistant } from "../../../src/assistant/process";
import type { SessionFeedDeps } from "../../../src/assistant/session-feed";
import type { VoiceDeps } from "../../../src/assistant/voice";
import { cardsSent, stubProvider } from "../../../src/assistant/telegram.test-helpers";
import { registerProject } from "../../../src/lib/project-registry";
import { FakeBotApi } from "../../../src/remote/fake-bot-api";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";
import { FINGERPRINT_ENV, RECORD_ENV, readFingerprint, readRounds, recordingFile, recordingWriter, replayProvider, writeFingerprint, type Fingerprint, type Round } from "./recording";
import { liveProvider } from "./live-provider";

export { OWNER_ID };

/** The model rounds of one scenario: `recordings/<name>.jsonl`, each line one round (an array of provider events). */
export function loadRecording(name: string, dir?: string): Round[] {
  return readRounds(recordingFile(name, dir)) as Round[];
}

const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

export interface WorldOptions {
  /** The recording to replay: `recordings/<scenario>.jsonl`. */
  readonly scenario: string;
  /** Another folder to read the recording and its fingerprint from (the recording tests' own copies). */
  readonly recordingsDir?: string;
  /** The app answers `_keryx/ask_user` (Desktop's question card). */
  readonly askUser?: boolean;
  /** The app can send to project sessions and gets their replies back. */
  readonly projects?: boolean;
  /** The app can also ask a project session on the side and stop its turn (`project_session_ask`, `project_session_stop`). */
  readonly sessionControl?: boolean;
  /** The app renders operator cards (`_meta.keryx.operatorCards`): changing project tools ask on a card naming the exact command. */
  readonly operatorCards?: boolean;
  /** How long a permission or question of a turn nobody watches waits before it is denied, ms. */
  readonly permissionWaitMs?: number;
  /** The owner's preferences are on (ADR-0006, `KERYX_ASSISTANT_PREFERENCES`). */
  readonly preferences?: boolean;
  /** The switch `doneCard` is on: a driven turn that ends is one card in Telegram (done-card.ts). */
  readonly doneCard?: boolean;
  /** Errands are on in the chat and the daemon (ADR-0006 S4). `{{errand}}` in a recorded tool input is the id of the errand started in this run. */
  readonly errands?: boolean;
  /** The chat records its model calls in the spend ledger (ADR-0006 S1), in the broker directory: `keryx assistant spend --dir` reads it there. */
  readonly spendLedger?: boolean;
  /** The switch `approvalCard` is on: Approve / Reject / Ask, and what an edit changes (diff-summary.ts). */
  readonly approvalCard?: boolean;
  /** The speech process (`kesha`) the daemon runs for a voice note and a spoken recap; the scenario injects a fake. */
  readonly voice?: VoiceDeps;
}

export interface World extends Daemon {
  /** The chat's ACP connection (Desktop's side of the wire). */
  readonly chat: ShellHarness;
  readonly sessionId: string;
  /** Every request the replayed model was sent. */
  readonly modelRequests: { messages: { role: string; content: unknown }[] }[];
  /** The owner types `text` in the assistant's Telegram topic; Desktop takes it and sends it as the chat's next prompt. `forwarded`: they forward somebody else's message. */
  ownerSaysInTelegram(text: string, how?: { forwarded?: boolean }): Promise<{ promptId: number }>;
  /** Desktop takes the next message keryx hands the chat (from the topic, or a card's button) and sends it as a prompt. */
  desktopTakesMessage(): Promise<{ text: string; promptId: number }>;
  /** The owner sends a voice note (`bytes` are what Telegram serves for it); Desktop takes the transcript the daemon queued and prompts with it. */
  ownerSendsVoiceInTelegram(bytes?: Uint8Array): Promise<{ promptId: number; prompt: string }>;
  /** The chat turn `promptId` ended (its prompt reply frame). */
  turnEnded(promptId: number): Promise<Frame>;
  /** What the chat shows as the assistant's words, in order. */
  chatReply(): string;
}

/** The daemon half of a world: the assistant process against the fake Bot API, with a project `alpha` registered. */
export interface Daemon {
  /** Broker directory: the files the daemon and the chat share. */
  readonly dir: string;
  readonly base: string;
  readonly configDir: string;
  /** Path of the registered project `alpha`. */
  readonly alpha: string;
  readonly api: FakeBotApi;
  /** The assistant's machine topic in Telegram. */
  readonly threadId: number;
  /** The bot's messages in the machine topic, without the pinned "write here" line. */
  telegramMessages(): FakeBotApi["sent"];
  /** The latest text of a Telegram message, after edits. */
  telegramTextOf(messageId: number): string;
  stop(): Promise<void>;
}

export async function startDaemon(options: { readonly voice?: VoiceDeps; readonly errands?: boolean; readonly approvalCard?: boolean } = {}): Promise<Daemon> {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-scenario-")));
  const dir = path.join(base, "broker");
  mkdirSync(dir);
  const configDir = path.join(base, "config");
  mkdirSync(configDir);
  const alpha = path.join(base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  if (registerProject(alpha, { dir: configDir, displayName: "alpha" }).ok !== true) throw new Error("scenario setup: project registry refused alpha");

  const api = new FakeBotApi();
  if (saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "scenario assistant" }, dir).ok !== true) throw new Error("scenario setup: telegram config refused");
  if (setAssistantConfigValue("switches.approvalCard", options.approvalCard === true ? "on" : "off", dir).ok !== true) throw new Error("scenario setup: the switch was refused");
  const stopDaemon = new AbortController();
  const ticks: AssistantTick[] = [];
  const daemon = runAssistant({
    dir,
    bot: api,
    provider: stubProvider(),
    pid: 4242,
    isAlive: () => true,
    pollMs: 10,
    telegramTimeoutSec: 1,
    signal: stopDaemon.signal,
    ...(options.voice === undefined ? {} : { voice: options.voice }),
    errands: { env: { KERYX_ASSISTANT_ERRANDS: options.errands === true ? "1" : "0" }, dataDir: dir },
    onTick: (tick) => ticks.push(tick),
  });
  await until(() => ticks.length >= 1 && api.topics().length >= 1, "the daemon to open the assistant's topic");
  const threadId = api.topics()[0]?.messageThreadId ?? 0;
  return {
    dir,
    base,
    configDir,
    alpha,
    api,
    threadId,
    telegramMessages: () => cardsSent(api).filter((message) => message.messageThreadId === threadId),
    telegramTextOf: (messageId) => api.message(messageId)?.text ?? "",
    async stop() {
      stopDaemon.abort();
      await daemon.catch(() => undefined);
      removeFixtureFiles();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

export async function startWorld(options: WorldOptions): Promise<World> {
  const daemon = await startDaemon({ ...(options.voice === undefined ? {} : { voice: options.voice }), ...(options.errands === true ? { errands: true } : {}), ...(options.approvalCard === undefined ? {} : { approvalCard: options.approvalCard }) });
  const { api, dir, base, configDir, threadId } = daemon;

  // The chat: a real ACP server in the assistant profile, its model a replay of the recording (or, with
  // `KERYX_SCENARIO_RECORD=<scenario>`, the live provider, whose rounds are written back as the new recording).
  const recording = process.env[RECORD_ENV] === options.scenario;
  const scrub = [base];
  const recorder = recording ? recordingWriter({ scenario: options.scenario, live: await liveProvider(options.scenario), scrub, ...(options.recordingsDir === undefined ? {} : { dir: options.recordingsDir }) }) : undefined;
  const rounds = recording ? [] : loadRecording(options.scenario, options.recordingsDir);
  let firstRequest: Fingerprint | undefined;
  const replay = replayProvider({
    scenario: options.scenario,
    rounds,
    expected: recording ? undefined : readFingerprint(options.scenario, options.recordingsDir),
    scrub,
    ...(options.errands === true ? { fill: (input: string) => input.replaceAll("{{errand}}", readErrands(dir).errands[0]?.id ?? "no-errand") } : {}),
    onFirstRequest: (fingerprint) => {
      firstRequest = fingerprint;
    },
  });
  const modelProvider = recorder?.provider ?? replay.provider;
  const chat = shellHarness({
    rounds,
    clientCapabilities: {
      _meta: {
        keryx: {
          assistantIncoming: true,
          assistantSetSessionModel: true,
          ...(options.askUser === true ? { askUser: true } : {}),
          ...(options.operatorCards === true ? { operatorCards: true } : {}),
          ...(options.projects === true ? { [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_SEND_TARGET_SESSION_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true } : {}),
          ...(options.sessionControl === true ? { [ASSISTANT_SESSION_CONTROL_CAPABILITY]: true } : {}),
        },
      },
    },
    serverOptions: {
      profile: "assistant",
      provider: modelProvider,
      assistantWorkspace: path.join(base, "assistant"),
      ...(options.spendLedger === true ? { dataDir: dir } : {}),
      shellConfigDir: configDir,
      assistantSessionFeed: NO_FEED,
      assistant: {
        // The owner's home is always the scenario's own: nothing here reads or writes the real one.
        env: {
          KERYX_HOME: path.join(base, "home"),
          KERYX_SPEND_LEDGER: options.spendLedger === true ? "1" : "0",
          KERYX_ASSISTANT_PREFERENCES: options.preferences === true ? "1" : "0",
          KERYX_ASSISTANT_ERRANDS: options.errands === true ? "1" : "0",
          KERYX_ASSISTANT_LIMITS: "0",
          KERYX_ASSISTANT_DONE_CARD: options.doneCard === true ? "1" : "0",
        },
        dir,
        relayAvailable: () => true,
        pollMs: 10,
        followUpGraceMs: 0,
        ...(options.permissionWaitMs === undefined ? {} : { permissionWaitMs: options.permissionWaitMs }),
      },
    },
  });
  await chat.initialize();
  const { sessionId } = await chat.newSession();
  const incomingSeen = new Set<unknown>();
  let voiceNotes = 0;
  // Desktop takes the topic's message (`_keryx/assistant/incoming`) and sends it as the chat's next prompt.
  const takeIncoming = async (fallback: string): Promise<{ promptId: number; prompt: string }> => {
    const incoming = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantIncoming && !incomingSeen.has(f.id));
    incomingSeen.add(incoming.id);
    const message = incoming.params as { text?: string };
    chat.respond(incoming.id, { result: { accepted: true } });
    const prompt = message.text ?? fallback;
    return { promptId: chat.prompt(sessionId, prompt), prompt };
  };

  return {
    ...daemon,
    chat,
    sessionId,
    modelRequests: replay.requests,
    async desktopTakesMessage() {
      const { promptId, prompt } = await takeIncoming("");
      return { promptId, text: prompt };
    },
    async ownerSaysInTelegram(text, how) {
      api.pushMessage({ fromId: OWNER_ID, text, threadId, ...(how?.forwarded === true ? { forwarded: true } : {}) });
      return takeIncoming(text);
    },
    async ownerSendsVoiceInTelegram(bytes = new Uint8Array([1, 2, 3, 4])) {
      voiceNotes += 1;
      const fileId = `voice-${voiceNotes}`;
      api.registerFile(fileId, bytes);
      api.pushVoice({ fromId: OWNER_ID, fileId, duration: 3, threadId, mimeType: "audio/ogg" });
      const { promptId, prompt } = await takeIncoming("");
      return { promptId, prompt };
    },
    turnEnded: (promptId) => chat.waitFor((f) => f.id === promptId && f.method === undefined),
    chatReply: () => updates(chat.frames, "agent_message_chunk").map((u) => u.content?.text ?? "").join(""),
    async stop() {
      await chat.end();
      await daemon.stop();
      if (recorder !== undefined) {
        recorder.save();
        return;
      }
      if (process.env[FINGERPRINT_ENV] === "write" && firstRequest !== undefined) writeFingerprint(options.scenario, firstRequest, options.recordingsDir);
      // A recording that no longer fits fails the scenario with the way to refresh it, not only with its assertions.
      if (replay.drifts.length > 0) throw new Error(replay.drifts[0]);
    },
  };
}
