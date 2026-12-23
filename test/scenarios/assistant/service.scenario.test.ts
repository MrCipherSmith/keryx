// The assistant service (assistant v2 P3, ADR-0002), end to end: the assistant daemon (`runAssistant`) against the fake
// Telegram Bot API, hosting the chat as a REAL child process (`keryx acp --profile assistant --fixture`), supervised and
// restarted by `startAssistantService`. Slice 2's scenarios attach an app the way Keryx Desktop does: through the
// service socket, by `keryx assistant attach`'s pipe (`attachToService`), speaking ACP.
//
// The child's model replays scripted rounds by call order (the fixture provider, the same event shape as
// `recordings/*.jsonl`); each child process gets its own rounds, as a restarted process starts counting again.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { type AssistantService, interruptedNote, type ServiceFrame, spawnChatChild, startAssistantService } from "../../../src/acp/assistant-service";
import { attachToService } from "../../../src/commands/assistant";
import { ACP_CLI } from "../../../src/acp/process-client.test-helpers";
import { SAFE_BUN_SPAWN_ARGS } from "../../../src/lib/safe-exec";
import { textRound, toolRound, type Round } from "../../../src/acp/shell-profile.test-helpers";
import { saveAssistantTelegramConfig } from "../../../src/assistant/config-write";
import { runAssistant } from "../../../src/assistant/process";
import type { VoiceDeps } from "../../../src/assistant/voice";
import { readServiceState, serviceChatPath, serviceSocketPath } from "../../../src/assistant/service-state";
import { cardsSent, stubProvider } from "../../../src/assistant/telegram.test-helpers";
import { FakeBotApi } from "../../../src/remote/fake-bot-api";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";

const NOT_OPEN_WORDS = "is not open in Keryx Desktop";
const CHILD_START_MS = 30_000;

interface Machine {
  base: string;
  /** The keryx config directory: `XDG_DATA_HOME/keryx` for the child. */
  dir: string;
  dataDir: string;
  api: FakeBotApi;
}

function newMachine(): Machine {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "ks-")));
  const dir = path.join(base, "keryx");
  const dataDir = path.join(base, "data");
  mkdirSync(dir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const api = new FakeBotApi();
  if (saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "service assistant" }, dir).ok !== true) throw new Error("setup: telegram config refused");
  return { base, dir, dataDir, api };
}

interface Daemon {
  service: () => AssistantService;
  threadId: number;
  stop(): Promise<void>;
}

/** One run of the assistant daemon with the service on; child N (from 0 over all runs of this machine) replays `children[N]`. */
let spawnedOnMachine = 0;
async function startDaemon(machine: Machine, children: readonly Round[][], backoffMs: readonly number[] = [200], waitSec = "1", voice?: VoiceDeps): Promise<Daemon> {
  const stop = new AbortController();
  let service: AssistantService | undefined;
  const daemon = runAssistant({
    dir: machine.dir,
    bot: machine.api,
    provider: stubProvider(),
    pollMs: 10,
    telegramTimeoutSec: 1,
    signal: stop.signal,
    ...(voice === undefined ? {} : { voice }),
    chatHost: () => {
      service = startAssistantService({
        dir: machine.dir,
        cwd: machine.base,
        backoffMs,
        socketPath: serviceSocketPath(machine.dir),
        logError: () => undefined,
        spawn: () => {
          const index = spawnedOnMachine;
          spawnedOnMachine += 1;
          const fixture = path.join(machine.base, `child-${index}.json`);
          writeFileSync(fixture, JSON.stringify({ turns: children[index] ?? [] }), "utf8");
          return spawnChatChild({
            // As the daemon starts it (`assistantServiceHost`): without these flags the CLI runs itself again, and a kill
            // reaches only the outer process while the chat ends cleanly and gives its session back.
            argv: [process.execPath, ...SAFE_BUN_SPAWN_ARGS, ACP_CLI, "acp", "--profile", "assistant", "--fixture", fixture, "--data-dir", machine.dataDir],
            cwd: machine.base,
            env: { ...process.env, KERYX_HOME: machine.base, XDG_DATA_HOME: machine.base, APPDATA: machine.base, KERYX_ASSISTANT_PERMISSION_WAIT_SEC: waitSec, KERYX_SESSION_LEASE_STALE_MS: "4000" },
          });
        },
      });
      return service;
    },
  });
  await until(() => service !== undefined && machine.api.topics().length >= 1, "the daemon to start the service and open its topic");
  await until(() => service!.status().state === "running", "the chat process to be running", CHILD_START_MS);
  return {
    service: () => service as AssistantService,
    threadId: machine.api.topics()[0]?.messageThreadId ?? 0,
    async stop() {
      stop.abort();
      await daemon;
    },
  };
}

const topicTexts = (machine: Machine, threadId: number): string[] => cardsSent(machine.api).filter((m) => m.messageThreadId === threadId).map((m) => m.text);

/** Every file under `root` whose text holds all of `needles` (the session store's transcript, wherever it lives). */
function filesHolding(root: string, needles: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const file = path.join(at, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (needles.every((needle) => readFileSync(file, "utf8").includes(needle))) found.push(file);
    }
  };
  walk(root);
  return found;
}

function firstButton(machine: Machine, cardId: number): string {
  const sent = machine.api.sent.find((message) => message.messageId === cardId);
  const button = (sent?.inlineKeyboard ?? []).flat().find((b) => "callback_data" in b && typeof b.callback_data === "string");
  if (button === undefined || !("callback_data" in button) || button.callback_data === undefined) throw new Error("the card had no button");
  return button.callback_data;
}

/** An app attached the way Keryx Desktop is: ACP lines through `keryx assistant attach`'s pipe to the service socket. */
function desktopApp(machine: Machine) {
  const input = new PassThrough();
  const received: ServiceFrame[] = [];
  let buffered = "";
  const done = attachToService(serviceSocketPath(machine.dir), {
    input,
    output: {
      write: (chunk) => {
        buffered += chunk.toString();
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line !== "") received.push(JSON.parse(line) as ServiceFrame);
          newline = buffered.indexOf("\n");
        }
        return true;
      },
    },
    logError: () => undefined,
  });
  let seq = 0;
  const send = (frame: ServiceFrame): void => {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  };
  const request = async (method: string, params: Record<string, unknown>): Promise<ServiceFrame> => {
    seq += 1;
    const id = `desktop-${seq}`;
    send({ id, method, params });
    await until(() => received.some((f) => f.id === id && f.method === undefined), `the answer to ${method}`, 20_000);
    return received.find((f) => f.id === id && f.method === undefined) as ServiceFrame;
  };
  /** Opens the chat as Desktop does: initialize, its stored id (unknown to the service), "a new" session, which names the hosted one, and its load. */
  const open = async (): Promise<string> => {
    await request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { keryx: { askUser: true, operatorCards: true, assistantIncoming: true } } } });
    const stale = await request("session/load", { sessionId: "desktop-own-session", cwd: "~/.keryx/assistant", mcpServers: [] });
    expect(stale.error?.code).toBe(-32002);
    const opened = await request("session/new", { cwd: "~/.keryx/assistant", mcpServers: [] });
    expect(opened.error).toBeUndefined();
    const sessionId = (opened.result as { sessionId: string }).sessionId;
    expect((await request("session/load", { sessionId, cwd: "~/.keryx/assistant", mcpServers: [] })).error).toBeUndefined();
    return sessionId;
  };
  const texts = (kind: string): string =>
    received
      .filter((f) => f.method === "session/update")
      .map((f) => f.params?.["update"] as { sessionUpdate?: string; content?: { text?: string } })
      .filter((u) => u.sessionUpdate === kind)
      .map((u) => u.content?.text ?? "")
      .join("");
  const asks = (): ServiceFrame[] => received.filter((f) => f.method === "_keryx/ask_user" && f.id !== undefined);
  /** The service or keryx told it a request is settled elsewhere (`$/cancel_request`, or the registry's update). */
  const withdrawn = (id: unknown): boolean =>
    received.some(
      (f) =>
        (f.method === "$/cancel_request" && f.params?.["requestId"] === id) ||
        (f.method === "session/update" && (f.params?.["update"] as { sessionUpdate?: string } | undefined)?.sessionUpdate === "_keryx/request"),
    );
  return { received, send, request, open, texts, asks, withdrawn, close: () => input.end(), done };
}

const ASK_FORMAT = toolRound("q1", "ask_user", { question: "Which report format do you want?", options: [{ id: "short", label: "Short" }, { id: "full", label: "Full" }] });

let machine: Machine | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  spawnedOnMachine = 0;
  if (machine !== undefined) rmSync(machine.base, { recursive: true, force: true });
  machine = undefined;
});

test("with no Desktop, a Telegram message is answered by the service's chat process", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[textRound("Two tests fail in the cart module.")]]);
  expect(readServiceState(machine.dir)?.child?.state).toBe("running");

  machine.api.pushMessage({ fromId: OWNER_ID, text: "how many tests fail?", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Two tests fail in the cart module.")), "the answer in Telegram", 20_000);
  expect(topicTexts(machine, daemon.threadId).some((t) => t.includes(NOT_OPEN_WORDS))).toBe(false);
}, 60_000);

test("the chat's question goes to Telegram with no Desktop; a press answers it and the turn goes on", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[ASK_FORMAT, textRound("Short report it is.")]]);

  machine.api.pushMessage({ fromId: OWNER_ID, text: "make me a report", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Which report format do you want?")), "the question in Telegram", 20_000);
  const cardId = cardsSent(machine.api).find((m) => m.text.includes("Which report format do you want?"))?.messageId ?? 0;
  machine.api.pushCallback({ fromId: OWNER_ID, data: firstButton(machine, cardId), messageId: cardId, threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Short report it is.")), "the reply after the answer", 20_000);
  await until(() => (machine!.api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the card's buttons to go");
}, 60_000);

test("a question nobody answers expires at the question wait, and the chat goes on", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[ASK_FORMAT, textRound("No answer, so a short one."), textRound("Next one done.")]]);

  machine.api.pushMessage({ fromId: OWNER_ID, text: "make me a report", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Which report format do you want?")), "the question in Telegram", 20_000);
  const cardId = cardsSent(machine.api).find((m) => m.text.includes("Which report format do you want?"))?.messageId ?? 0;
  // KERYX_ASSISTANT_PERMISSION_WAIT_SEC=1 in the child: declined after a second, the card expires.
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("No answer, so a short one.")), "the turn to go on without an answer", 20_000);
  await until(() => (machine!.api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the card to close");
  expect(machine.api.message(cardId)?.text ?? "").toContain("Expired");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "next", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Next one done.")), "the next turn", 20_000);
}, 60_000);

test("the chat process crashes mid-question: the owner is told, Telegram keeps taking messages, the restarted process answers on the same session", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[textRound("First answer."), ASK_FORMAT], [textRound("Answered after the restart.")]], [1_500]);
  const sessionId = daemon.service().status().sessionId;

  machine.api.pushMessage({ fromId: OWNER_ID, text: "first", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("First answer.")), "the first answer", 20_000);
  machine.api.pushMessage({ fromId: OWNER_ID, text: "make me a report", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Which report format do you want?")), "the question in Telegram", 20_000);

  const crashed = daemon.service().status().childPid as number;
  process.kill(crashed, "SIGKILL");
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes(interruptedNote("make me a report"))), "the owner to be told", 20_000);
  // Sent while the chat process is down (the backoff is 1.5 s): queued, not refused.
  await until(() => daemon!.service().status().state === "restarting", "the service to wait out the backoff");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "are you back?", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Answered after the restart.")), "the answer from the restarted process", 30_000);
  expect(topicTexts(machine, daemon.threadId).some((t) => t.includes(NOT_OPEN_WORDS))).toBe(false);
  expect(daemon.service().status().restarts).toBe(1);
  expect(daemon.service().status().childPid).not.toBe(crashed);
  expect(daemon.service().status().sessionId).toBe(sessionId);
  // One transcript holds the turns before and after the crash.
  expect(filesHolding(machine.dataDir, ["First answer.", "Answered after the restart."]).length).toBeGreaterThan(0);
}, 90_000);

test("a daemon restart keeps the hosted session: the next run loads it and answers in it", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[textRound("Noted: the deploy is on Friday.")], [textRound("It is on Friday.")]]);
  const sessionId = daemon.service().status().sessionId ?? "";
  expect(sessionId).not.toBe("");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "remember: deploy is on Friday", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Noted: the deploy is on Friday.")), "the first answer", 20_000);
  await daemon.service().idle();
  await daemon.stop();
  daemon = undefined;
  expect(readServiceState(machine.dir)).toBeUndefined();

  daemon = await startDaemon(machine, [[], [textRound("It is on Friday.")]]);
  expect(daemon.service().status().sessionId).toBe(sessionId);
  expect((JSON.parse(readFileSync(serviceChatPath(machine.dir), "utf8")) as { sessionId: string }).sessionId).toBe(sessionId);
  machine.api.pushMessage({ fromId: OWNER_ID, text: "when is the deploy?", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("It is on Friday.")), "the answer after the restart", 20_000);
  expect(filesHolding(machine.dataDir, ["remember: deploy is on Friday", "It is on Friday."]).length).toBeGreaterThan(0);
}, 90_000);

test("Keryx Desktop attaches while a Telegram turn waits on a question: it sees the turn and the card, answers it, and Telegram's card closes", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[ASK_FORMAT, textRound("Short report, as chosen in the app.")]], [200], "30");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "make me a report", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Which report format do you want?")), "the question in Telegram", 20_000);
  const cardId = cardsSent(machine.api).find((m) => m.text.includes("Which report format do you want?"))?.messageId ?? 0;

  const desktop = desktopApp(machine);
  const sessionId = await desktop.open();
  expect(sessionId).toBe(daemon.service().status().sessionId as string);
  // Not refused as busy: the running turn, from the line that began it, and its open card.
  expect(desktop.texts("user_message_chunk")).toContain("make me a report");
  await until(() => desktop.asks().length === 1, "the card in the app");
  const card = desktop.asks()[0] as ServiceFrame;
  desktop.send({ id: card.id, result: { outcome: "answered", answers: ["short"] } });
  await until(() => desktop.texts("agent_message_chunk").includes("Short report, as chosen in the app."), "the turn to finish in the app", 20_000);
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Short report, as chosen in the app.")), "the reply in Telegram", 20_000);
  await until(() => (machine!.api.message(cardId)?.inlineKeyboard ?? []).length === 0, "Telegram's card to close", 20_000);
  expect(machine.api.message(cardId)?.text ?? "").not.toContain("Expired");
  desktop.close();
  expect(await desktop.done).toBe(0);
}, 90_000);

test("Telegram answers a card the app also shows: the app's card is withdrawn, and the app's late answer does not count twice", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[ASK_FORMAT, textRound("Answered once.")]], [200], "30");
  const desktop = desktopApp(machine);
  await desktop.open();
  machine.api.pushMessage({ fromId: OWNER_ID, text: "make me a report", threadId: daemon.threadId });
  await until(() => desktop.asks().length === 1, "the card in the app", 20_000);
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Which report format do you want?")), "the card in Telegram", 20_000);
  const cardId = cardsSent(machine.api).find((m) => m.text.includes("Which report format do you want?"))?.messageId ?? 0;
  const card = desktop.asks()[0] as ServiceFrame;

  machine.api.pushCallback({ fromId: OWNER_ID, data: firstButton(machine, cardId), messageId: cardId, threadId: daemon.threadId });
  await until(() => desktop.withdrawn(card.id), "the app's card to be withdrawn", 20_000);
  desktop.send({ id: card.id, result: { outcome: "answered", answers: ["full"] } });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Answered once.")), "the turn to finish", 20_000);
  await daemon.service().idle();
  expect(topicTexts(machine, daemon.threadId).filter((t) => t.includes("Answered once.")).length).toBe(1);
  expect(desktop.texts("agent_message_chunk")).toContain("Answered once.");
}, 90_000);

test("attaching and detaching end nothing: the chat answers Telegram before, during and after an app was attached", async () => {
  machine = newMachine();
  daemon = await startDaemon(machine, [[textRound("Before the app."), textRound("While the app watches."), textRound("After the app left.")]]);
  machine.api.pushMessage({ fromId: OWNER_ID, text: "one", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("Before the app.")), "the first answer", 20_000);
  await daemon.service().idle();

  const desktop = desktopApp(machine);
  await desktop.open();
  expect(desktop.texts("agent_message_chunk")).toContain("Before the app.");
  await until(() => readServiceState(machine!.dir)?.attached === 1, "the app to count as attached");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "two", threadId: daemon.threadId });
  await until(() => desktop.texts("agent_message_chunk").includes("While the app watches."), "the app to see the Telegram turn live", 20_000);
  expect(desktop.texts("user_message_chunk")).toContain("two");

  desktop.close();
  expect(await desktop.done).toBe(0);
  await until(() => readServiceState(machine!.dir)?.attached === 0, "the app to detach");
  machine.api.pushMessage({ fromId: OWNER_ID, text: "three", threadId: daemon.threadId });
  await until(() => topicTexts(machine!, daemon!.threadId).some((t) => t.includes("After the app left.")), "the answer after the app left", 20_000);
  expect(daemon.service().status().restarts).toBe(0);
}, 90_000);

test("a voice note is transcribed by the daemon, answered by the service's chat process, and the recap of the answer is spoken", async () => {
  machine = newMachine();
  const spoken: string[] = [];
  const run = async (args: readonly string[], options: { stdin?: string }): Promise<string> => {
    if (args[0] === "say") {
      spoken.push(options.stdin ?? "");
      writeFileSync(args[args.indexOf("--out") + 1] as string, new Uint8Array([9, 9, 9]));
      return "";
    }
    return "how many tests fail?\n[lang: en, confidence: 1.00]\n";
  };
  daemon = await startDaemon(machine, [[textRound("Two tests fail in the cart module."), textRound("Two cart tests fail.")]], [200], "1", { run });
  machine.api.registerFile("voice-1", new Uint8Array([1, 2, 3]));
  machine.api.pushVoice({ fromId: OWNER_ID, fileId: "voice-1", duration: 3, threadId: daemon.threadId, mimeType: "audio/ogg" });

  await until(() => machine!.api.sentVoices.length >= 1, "the spoken recap", 30_000);
  const texts = topicTexts(machine, daemon.threadId);
  const echo = texts.findIndex((t) => t.includes("how many tests fail?"));
  const reply = texts.findIndex((t) => t.includes("Two tests fail in the cart module."));
  expect(echo).toBeGreaterThanOrEqual(0);
  expect(reply).toBeGreaterThan(echo);
  expect(spoken).toEqual(["Two cart tests fail."]);
  expect(machine.api.sentVoices).toHaveLength(1);
}, 60_000);
