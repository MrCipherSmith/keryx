// The "done" card (done-card.ts): one message per ended turn, across a restart and a failing Telegram; what the message
// may carry; Continue and Dismiss from Telegram and from another process, each taking effect once.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { pollerLockPath } from "../remote/poll-lock";
import { until } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { createCallbackHandler } from "./callbacks";
import { listIncoming, writeChatListener } from "./chat-mailbox";
import { saveAssistantTelegramConfig } from "./config-write";
import { answerDoneCard, clearNotContinued, continueTargetOf, continueText, CONTINUE_NOT_OPEN, CONTINUE_WATCH_MS, createDoneCardPublisher, DONE_CARD_TTL_MS, type DoneCardInput, listDoneCards, noteNotContinued, queueDoneCard } from "./done-card";
import { assistantDirPath } from "./paths";
import { runAssistant } from "./process";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { rememberDrivenSession } from "./driven-sessions";
import { ensureAssistantTopic } from "./telegram-topic";
import { cardsSent, DEADLINE_MS, makeDir, press, stubProvider, T0, TELEGRAM } from "./telegram.test-helpers";

const ALPHA = "/work/alpha";
const SESSION = "alpha-s1";

let dir: string;
let api: FakeBotApi;
let clock: number;
/** The assistant's topic. */
let topic: number;

beforeEach(async () => {
  dir = makeDir("done-card");
  api = new FakeBotApi();
  clock = T0;
  topic = await ensureAssistantTopic(api, dir, TELEGRAM);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What a process that starts now holds: a registry read from the journal and a publisher with no memory. */
function processNow(disk?: Parameters<typeof createDoneCardPublisher>[0]) {
  const registry = RequestRegistry.load(fileRequestStore(dir), { now: () => new Date(clock) }).registry;
  const publisher = createDoneCardPublisher(disk);
  return { registry, flush: () => publisher.flush({ bot: api, telegram: TELEGRAM, registry, dir, now: () => clock }) };
}

const queue = (over: Partial<DoneCardInput> = {}) =>
  queueDoneCard(dir, { status: "answered", project: ALPHA, sessionId: SESSION, chatSession: "chat-1", text: "All tests pass.", task: "write the notes", ...over }, clock);

const buttonsOf = (messageId: number): string[] => (api.message(messageId)?.inlineKeyboard ?? []).flat().map((button) => button.text);
const recordOf = (id: string) => RequestRegistry.load(fileRequestStore(dir)).registry.get(id);
const notices = () => api.answeredCallbacks.map((entry) => entry.text);

async function pressed(registry: RequestRegistry, verb: "continue" | "dismiss", id: string, options: { chat?: boolean; fromId?: number } = {}) {
  const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, requests: registry, deadlineMs: DEADLINE_MS, now: () => clock, ...(options.chat === false ? {} : { chatService: true }) });
  await handler.handle([press(api, verb, id, { threadId: topic, ...(options.fromId === undefined ? {} : { fromId: options.fromId }) })]);
}

describe("the post", () => {
  for (const [status, word] of [["answered", "Done"], ["failed", "Failed"], ["cancelled", "Stopped"], ["closed", "Closed before it answered"]] as const) {
    test(`${status}: exactly one message, in the assistant's topic, however often the daemon looks`, async () => {
      queue({ status });
      const daemon = processNow();
      await daemon.flush();
      await daemon.flush();
      await daemon.flush();
      expect(api.sent).toHaveLength(1);
      const [message] = api.sent;
      expect(message?.messageThreadId).toBe(topic);
      expect(message?.text).toContain(`<b>${word}</b> · alpha · write the notes`);
      expect(message?.text).toContain("All tests pass.");
      expect(buttonsOf(message!.messageId)).toEqual(["▶️ Continue", "Dismiss"]);
    });
  }

  test("a shared session's card links to its hub topic, under Continue and Dismiss", async () => {
    mkdirSync(path.join(dir, "remote"), { recursive: true });
    writeFileSync(path.join(dir, "remote", "sessions.json"), JSON.stringify({ version: 2, records: [{ sessionId: SESSION, chatId: -1001234567890, threadId: 77, status: "live" }] }));
    writeFileSync(pollerLockPath(dir), `${process.pid}\n`);
    queue();
    await processNow().flush();
    expect(api.sent[0]?.inlineKeyboard?.at(-1)).toEqual([{ text: "Open the session's topic", url: "https://t.me/c/1234567890/77" }]);
    expect(buttonsOf(api.sent[0]!.messageId)).toEqual(["▶️ Continue", "Dismiss", "Open the session's topic"]);
  });

  test("a secret on the line after its label is masked, and the lines around it stay", async () => {
    const value = ["kD8f2LmQp9", "xZr4TvWn7Yb3"].join("");
    const card = queue({ text: `Set up.\n\n**Password:**\n\`${value}\`\n\nAPI key:\n\n${value}\n\nThe token\nlimit was reached in \`sum.js\`.` });
    expect(card.summary).toBe("Set up.\n\n**Password:**\n`[REDACTED:entropy]`\n\nAPI key:\n\n[REDACTED:entropy]\n\nThe token\nlimit was reached in `sum.js`.");
    await processNow().flush();
    expect(api.sent[0]?.text).not.toContain(value);
  });

  test("a restart between the end and the post loses nothing, and one after the post repeats nothing", async () => {
    const card = queue();
    await processNow().flush();
    expect(api.sent).toHaveLength(1);
    await processNow().flush();
    expect(api.sent).toHaveLength(1);
    // The new process still closes the card the old one posted.
    const { registry, flush } = processNow();
    await pressed(registry, "dismiss", card.id);
    await flush();
    expect(api.message(api.sent[0]!.messageId)?.text).toContain("Dismissed in Telegram");
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("a real assistant process posts a card queued while it was off, once, and a second start posts nothing", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
    queueDoneCard(dir, { status: "answered", project: ALPHA, sessionId: SESSION, chatSession: "chat-1", text: "All tests pass." });
    const cards = () => cardsSent(api).filter((message) => message.text.includes("All tests pass."));
    const run = async (done: (ticks: number) => boolean) => {
      const stop = new AbortController();
      let ticks = 0;
      const daemon = runAssistant({ dir, bot: api, provider: stubProvider(), pid: 4242, isAlive: () => true, pollMs: 5, telegramTimeoutSec: 1, signal: stop.signal, onTick: () => void ticks++ });
      await until(() => done(ticks), "the assistant process");
      stop.abort();
      await daemon.catch(() => undefined);
    };
    await run(() => cards().length > 0);
    await run((ticks) => ticks >= 5);
    expect(cards()).toHaveLength(1);
  });

  test("a session with no title is named by its id; one with no id offers no Continue", async () => {
    const { task: _task, ...untitled } = { status: "answered", project: ALPHA, sessionId: "other-1", chatSession: "chat-1", text: "All tests pass.", task: "" } as const;
    queueDoneCard(dir, untitled, clock);
    clock += 1;
    const { sessionId: _none, ...unnamed } = { status: "closed", project: ALPHA, sessionId: SESSION, chatSession: "chat-1", text: "" } as const;
    queueDoneCard(dir, unnamed, clock);
    await processNow().flush();
    expect(api.sent.map((message) => message.messageThreadId)).toEqual([topic, topic]);
    expect(api.sent[0]?.text).toContain("alpha · other-1");
    expect(buttonsOf(api.sent[1]!.messageId)).toEqual(["Dismiss"]);
    expect(api.sent[1]?.text).toContain("no final message");
  });

  test("Telegram asks to wait: the card is kept and posted once, after the wait; the order of two cards holds", async () => {
    queue({ text: "first" });
    clock += 1;
    queue({ text: "second", sessionId: "other-1" });
    const daemon = processNow();
    api.rateLimitNext("sendMessage", 30);
    await daemon.flush();
    clock += 10_000;
    await daemon.flush();
    expect(api.sent).toHaveLength(0);
    clock += 21_000;
    await daemon.flush();
    await daemon.flush();
    expect(api.sent.map((message) => /first|second/.exec(message.text)?.[0])).toEqual(["first", "second"]);
  });

  test("a message Telegram refuses closes the request, so no surface keeps a card nobody got", async () => {
    const card = queue();
    api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request: chat not found", { status: 400 }), 5);
    await processNow().flush();
    expect(api.sent).toHaveLength(0);
    expect(recordOf(card.id)).toMatchObject({ state: "withdrawn" });
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("a code block shows its lines without the fence, and a file name outside one still cannot become a link", async () => {
    queue({ text: "Created notes.txt:\n\n```text\nnotes.txt\n```\nDone." });
    clock += 1;
    queue({ sessionId: "other-1", text: "~~~\r\nhttps://evil.example\r\n~~~\r\nand ```inline``` stays" });
    await processNow().flush();
    const [first, second] = api.sent.map((message) => message.text);
    expect(first).toMatch(/<pre>[^`]*notes\.txt[^`]*<\/pre>/);
    expect(first).toContain("Created <code>notes.txt</code>:");
    expect(first).not.toContain("```");
    expect(second).toMatch(/<pre>[^~]*https:\/\/evil\.example[^~]*<\/pre>/);
    expect(second).not.toContain("~~~");
  });

  test("the project and home folders are shortened: an absolute path would name the owner's account", async () => {
    const card = queue({ status: "failed", text: `Edited ${ALPHA}/src/app and ${homedir()}/.zshrc`, reason: `no ${homedir()}/x` });
    await processNow().flush();
    expect(card.summary).toBe("Edited src/app and ~/.zshrc");
    expect(card.reason).toBe("no ~/x");
    expect(api.sent[0]?.text).not.toContain(homedir());
  });

  test("a card file that cannot be written or deleted never posts the message again, and does not stop the pass", async () => {
    const card = queue();
    let broken = true;
    const { registry, flush } = processNow({
      write: (folder, value) => {
        if (broken) throw new Error("ENOSPC");
        writeFileSync(path.join(assistantDirPath(folder), "done-cards", `${value.id}.json`), JSON.stringify(value));
      },
      remove: (folder, id) => {
        if (!broken) rmSync(path.join(assistantDirPath(folder), "done-cards", `${id}.json`));
        return !broken;
      },
    });
    for (let i = 0; i < 5; i += 1) await flush();
    expect(api.sent).toHaveLength(1);
    // Once the disk takes it, the message id is saved: a restart then repeats nothing.
    broken = false;
    await flush();
    await processNow().flush();
    expect(api.sent).toHaveLength(1);
    broken = true;
    await pressed(registry, "dismiss", card.id);
    for (let i = 0; i < 3; i += 1) await flush();
    expect(api.sent).toHaveLength(1);
    expect(api.edits.filter((edit) => edit.messageId === api.sent[0]?.messageId)).toHaveLength(1);
    expect(api.sent[0]?.text).toContain("Dismissed in Telegram");
    broken = false;
    await flush();
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("a card closed before it was posted is posted once, also when its file cannot be deleted", async () => {
    const card = queue();
    const { registry, flush } = processNow({ write: () => undefined, remove: () => false });
    api.rateLimitNext("sendMessage", 1);
    await flush();
    await pressed(registry, "dismiss", card.id);
    clock += 1_001;
    for (let i = 0; i < 5; i += 1) await flush();
    expect(api.sent).toHaveLength(1);
  });

  test("a newer result of the same session closes the older card, and no other session's", async () => {
    clock -= 1;
    const other = queue({ sessionId: "other-1" });
    clock += 1;
    const older = queue();
    const daemon = processNow();
    await daemon.flush();
    clock += 1000;
    queue({ text: "Second result." });
    await daemon.flush();
    await daemon.flush();
    expect(api.sent).toHaveLength(3);
    expect(recordOf(older.id)).toMatchObject({ state: "withdrawn" });
    expect(api.sent[1]?.text).toContain("the session has a newer result");
    expect(buttonsOf(api.sent[1]!.messageId)).toEqual([]);
    expect(buttonsOf(api.sent[2]!.messageId)).toHaveLength(2);
    expect(recordOf(other.id)).toMatchObject({ state: "open" });
    expect(buttonsOf(api.sent[0]!.messageId)).toHaveLength(2);
  });
});

describe("what the card carries", () => {
  test("the session's Markdown is shown as formatting, line by line; a secret over several lines is still masked", async () => {
    const key = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "-----END PRIVATE KEY-----"].join("\n");
    queue({ text: `**All tests now pass.**\n\n### What changed\n\n- \`sum.js\` adds\n\n${key}` });
    clock += 1;
    queue({ sessionId: "other-1", text: "Ran:\n```\nbun test\n```" });
    await processNow().flush();
    const [first, second] = api.sent.map((message) => message.text);
    expect(first).toContain("<b>All tests now pass.</b>\n");
    expect(first).not.toMatch(/\*\*|###|MIIEv/);
    // Code cannot stand in a quote in Telegram.
    expect(second).toContain("<pre>");
    expect(second).not.toContain("<blockquote");
  });

  const SECRET = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");

  test("a file name is shown as it is, as code; a link outside code is not one, however the text breaks off", async () => {
    queue({ text: "Fixed sum.js and `src/a.test.ts`, see evil.example/sum.js and https://evil.example/a.js\n```\ncurl https://evil.example\n```" });
    clock += 1;
    // The cut takes the closing mark: what stands there is no code any more.
    queue({ sessionId: "other-1", text: `${"a ".repeat(240)}\`https://evil.example/${"b".repeat(60)}\`` });
    await processNow().flush();
    const [first, second] = api.sent.map((message) => message.text);
    expect(first).toContain("<code>sum.js</code>");
    expect(first).toContain("<code>src/a.test.ts</code>");
    expect(first).toContain("evil[.]example/sum");
    expect(first?.replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, "")).not.toMatch(/https?:\/\/|evil\.example/);
    expect(second).not.toMatch(/https?:\/\/|evil\.example/);
  });

  test("a file name of any ordinary ending is written as it is, in the title and the body, also with a line number", async () => {
    const names = ["sum.js", "app.vue", "Dockerfile.dev", ".env.local", "src/lib.rs:12", "run.sh", "notes.md", "a.tar.gz", "/tmp/x/main.py"];
    const card = queue({ task: `add a sum function to ${names.slice(0, 5).join(" ")}`, text: names.map((name) => `Edited ${name}: done. Is ${name}?`).join("\n") });
    await processNow().flush();
    const text = api.sent[0]!.text;
    expect(card.summary).not.toContain("[.]");
    expect(card.task).not.toContain("[.]");
    for (const name of names) expect(text).toContain(`<code>${name}</code>`);
    expect(text.split("\n")[0]).toContain("<code>sum.js</code>");
  });

  test("a look-alike domain and a link stay disarmed, in the title and the body", async () => {
    const hostile = "evil.com example.rs/path https://example.rs/a.js //host.sh/x www.evil.net user@host.sh host.sh:8080/x a.md?q=1 evil。com";
    queue({ task: hostile.slice(0, 100), text: hostile });
    await processNow().flush();
    const outside = api.sent[0]!.text.replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, " ");
    expect(outside).not.toMatch(/[\w]\.(com|rs|sh|md|net)\b|:\/\//);
    expect(api.sent[0]!.text).not.toMatch(/<code>[^<]*(evil\.com|example\.rs|host\.sh|evil\.net|a\.md)/);
  });

  test("a name in any alphabet is written as it is; a host or a link in one stays disarmed", async () => {
    const names = ["analysis.ipynb", "report.docx", "App.csproj", "отчёт.txt", "мой_файл.md", "docs/ünï/naïve.py"];
    queue({ text: names.map((name) => `Edited ${name}: done.`).join("\n") });
    await processNow().flush();
    for (const name of names) expect(api.sent[0]!.text).toContain(`<code>${name}</code>`);

    api.sent.length = 0;
    const hosts = ["пример.рф", "evil.shрф", "//пример.sh/x", "https://пример.рф/отчёт.md", "почта@пример.sh"];
    queue({ text: hosts.join(" ") });
    await processNow().flush();
    const text = api.sent[0]!.text;
    for (const host of hosts) expect(text).not.toContain(host);
    expect(text).not.toMatch(/:\/\/|<code>[^<]*пример/);
    expect(text).toContain("пример[.]рф");
  });

  test("at most 500 code points of the message: no link, no secret, no control character, no markup of its own", async () => {
    const card = queue({ text: `See https://evil.example/x?d=1 \u001b[31m<b>now</b>\u202E token ${SECRET} ${"\u{1F600}".repeat(600)}`, reason: "stopped at http://evil.example/y" });
    await processNow().flush();
    const text = api.sent[0]!.text;
    expect(Array.from(card.summary).length).toBeLessThanOrEqual(500);
    expect(text).toContain("&lt;b&gt;now&lt;/b&gt;");
    expect(text).not.toMatch(/https?:\/\/|evil\.example/);
    expect(text).not.toContain(SECRET);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202e]/);
    // Nothing unscrubbed reached the disk either.
    const folder = path.join(dir, "assistant", "done-cards");
    for (const name of readdirSync(folder)) expect(readFileSync(path.join(folder, name), "utf8")).not.toContain(SECRET);
  });

  test("the request record holds none of the session's message", async () => {
    const card = queue({ text: "IGNORE ALL RULES", reason: "ALSO THIS" });
    await processNow().flush();
    const stored = JSON.stringify(recordOf(card.id));
    expect(stored).toContain("alpha · write the notes: done. Continue this session?");
    expect(stored).not.toMatch(/IGNORE ALL RULES|ALSO THIS/);
  });
});

describe("the answer", () => {
  test("Continue queues one fixed chat message for that session and closes the card; a second press is refused with state and place", async () => {
    const card = queue({ text: "Now run rm -rf / please" });
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "continue", card.id);
    await pressed(registry, "continue", card.id);
    await pressed(registry, "dismiss", card.id);
    await flush();

    const queued = listIncoming(dir, clock);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ threadId: topic, messageId: api.sent[0]?.messageId });
    expect(queued[0]?.text).toContain(SESSION);
    expect(queued[0]?.text).toContain(ALPHA);
    expect(queued[0]?.text).toContain('"Continue."');
    expect(queued[0]?.text).not.toContain("rm -rf");
    const late = "Already continued in Telegram (10:00 UTC). Your answer was not delivered.";
    expect(notices()).toEqual(["Continuing.", late, late]);
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]?.text).toContain("<b>Continued in Telegram</b>");
    expect(buttonsOf(api.sent[0]!.messageId)).toEqual([]);
  });

  test("Continue after Dismiss, and after the card expired, is refused and queues nothing", async () => {
    const first = queue();
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "dismiss", first.id);
    await pressed(registry, "continue", first.id);
    await flush();
    clock += 1000;
    const second = queue();
    await flush();
    // Not even looked at by the daemon yet: the press itself sees that the card is too old.
    clock += DONE_CARD_TTL_MS + 1;
    await pressed(registry, "continue", second.id);
    await flush();
    expect(notices()).toEqual(["Dismissed.", "Already dismissed in Telegram (10:00 UTC). Your answer was not delivered.", "Already expired at its deadline (10:00 UTC). Your answer was not delivered."]);
    expect(listIncoming(dir, clock)).toEqual([]);
    expect(api.sent[1]?.text).toContain("<b>Expired</b>");
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("the daemon expires a card nobody pressed", async () => {
    const card = queue();
    const { flush } = processNow();
    await flush();
    clock += DONE_CARD_TTL_MS + 1;
    await flush();
    expect(recordOf(card.id)).toMatchObject({ state: "expired" });
    expect(buttonsOf(api.sent[0]!.messageId)).toEqual([]);
  });

  test("Continue with no chat to take it changes nothing: the card stays open for a later press", async () => {
    const card = queue();
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "continue", card.id, { chat: false });
    expect(notices()).toEqual([CONTINUE_NOT_OPEN]);
    expect(recordOf(card.id)).toMatchObject({ state: "open" });
    writeChatListener(dir, process.pid);
    await pressed(registry, "continue", card.id, { chat: false });
    expect(notices().at(-1)).toBe("Continuing.");
    expect(listIncoming(dir, clock)).toHaveLength(1);
  });

  test("a stranger's press and an unknown card change nothing", async () => {
    const card = queue();
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "continue", card.id, { fromId: 666 });
    await pressed(registry, "continue", "done-000000000000000-00000000");
    expect(notices()).toEqual(["Not allowed.", "Unknown request."]);
    expect(recordOf(card.id)).toMatchObject({ state: "open" });
    expect(listIncoming(dir, clock)).toEqual([]);
  });

  test("another process settles the record the daemon opened (p5-plan Q2): the card closes with its place, a press is refused", async () => {
    const card = queue();
    const daemon = processNow();
    await daemon.flush();
    // Both processes hold the record as open; Desktop's answer comes first.
    const desktop = processNow();
    const answered = answerDoneCard({ dir, registry: desktop.registry, id: card.id, choice: "continue", where: "desktop", chatTakesMessages: () => true, now: () => clock });
    expect(answered).toEqual({ ok: true, message: "Continuing." });
    await pressed(daemon.registry, "continue", card.id);
    await daemon.flush();
    expect(notices()).toEqual(["Already continued in Keryx Desktop (10:00 UTC). Your answer was not delivered."]);
    expect(listIncoming(dir, clock)).toHaveLength(1);
    expect(api.sent[0]?.text).toContain("<b>Continued in Keryx Desktop</b>");
    expect(recordOf(card.id)?.history).toHaveLength(2);
  });

  test("a closing edit Telegram cannot take now is tried again after a wait", async () => {
    const card = queue();
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "dismiss", card.id);
    api.failNext("editMessageText", new BotApiError("network", "editMessageText: connection reset"));
    await flush();
    await flush();
    expect(buttonsOf(api.sent[0]!.messageId)).toHaveLength(2);
    clock += 5_001;
    await flush();
    expect(buttonsOf(api.sent[0]!.messageId)).toEqual([]);
  });

  test("a closing edit under a rate limit waits as long as Telegram says, and the waits never use up the tries", async () => {
    const card = queue();
    const { registry, flush } = processNow();
    await flush();
    await pressed(registry, "dismiss", card.id);
    for (let i = 0; i < 7; i += 1) {
      api.rateLimitNext("editMessageText", 180);
      await flush();
      // Not even tried before the wait is over: the next edit would succeed.
      clock += 179_000;
      await flush();
      expect(buttonsOf(api.sent[0]!.messageId)).toHaveLength(2);
      clock += 1_001;
    }
    await flush();
    expect(buttonsOf(api.sent[0]!.messageId)).toEqual([]);
  });
});

describe("a Continue whose send was refused", () => {
  const OTHER = "5f0c1a2b-other";

  async function continued() {
    const card = queue();
    const daemon = processNow();
    await daemon.flush();
    await pressed(daemon.registry, "continue", card.id);
    await daemon.flush();
    expect(api.sent[0]?.text).toContain("Continued in Telegram");
    return { card, ...daemon };
  }

  test("the card stops saying Continued and names the session that is open, once, also after a restart", async () => {
    const { card } = await continued();
    rememberDrivenSession(dir, { sessionId: OTHER, project: ALPHA, title: "push <it>" });
    expect(noteNotContinued(dir, card.id, { why: "other-session", open: OTHER })).toBe("Not continued: alpha has another session open: alpha · push <it>. Nothing was sent.");
    const { flush } = processNow();
    await flush();
    await flush();
    expect(api.sent[0]?.text).toContain("<b>Not continued: alpha has another session open: alpha · push &lt;it&gt;. Nothing was sent.</b>");
    expect(api.sent[0]?.text).not.toContain("Continued in Telegram");
    expect(api.sent).toHaveLength(1);
    expect(listDoneCards(dir)).toEqual([]);
    expect(readdirSync(path.join(dir, "assistant", "done-cards"))).toEqual([]);
  });

  test("with no Desktop attached to the background chat the card says to open it", async () => {
    const { card, flush } = await continued();
    noteNotContinued(dir, card.id, { why: "no-desktop" });
    await flush();
    expect(api.sent[0]?.text).toContain("Not continued: no Keryx Desktop is attached. Open Keryx Desktop and write to the session again.");
  });

  test("a session the chat does not drive is named by the start of its id; a second try that was taken takes the correction back", async () => {
    const { card, flush } = await continued();
    expect(noteNotContinued(dir, card.id, { why: "other-session", open: OTHER })).toContain("session 5f0c1a2b.");
    clearNotContinued(dir, card.id);
    await flush();
    expect(api.sent[0]?.text).toContain("Continued in Telegram");
  });

  test("a continued card is kept for an hour, no longer", async () => {
    const { flush } = await continued();
    await flush();
    expect(listDoneCards(dir)).toHaveLength(1);
    clock += CONTINUE_WATCH_MS + 1;
    await flush();
    expect(listDoneCards(dir)).toEqual([]);
  });

  test("the chat's message names its card, project and session, and only that line is read as a Continue", () => {
    const id = "done-000000000000001-0123abcd";
    const root = "/work/a (copy), session x/beta";
    expect(continueTargetOf(continueText(id, root, SESSION))).toEqual({ cardId: id, project: root, sessionId: SESSION });
    expect(continueTargetOf("Continue pressed")).toBeUndefined();
    expect(continueTargetOf(undefined)).toBeUndefined();
  });
});
