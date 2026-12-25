// An errand's own spend limit end to end (ADR-0006 S5, AV-6.3): the errands' files, the spend ledger, the assistant
// process's guard and the chat server over one folder. What the limit decides is errand-limit.test.ts.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCallbackHandler } from "../assistant/callbacks";
import { listIncoming, listMirror, removeChatListener, writeChatListener } from "../assistant/chat-mailbox";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { continueText, createDoneCardPublisher, doneCardHold, listDoneCards, queueDoneCard } from "../assistant/done-card";
import { createErrandBook } from "../assistant/errand-book";
import { type Errand, ERRANDS_ENV, finishErrand, limitErrand, linkErrandSend, pauseErrand, readErrand, startErrand } from "../assistant/errands";
import { answerLimitCard, type LimitChoice, RAISED_ALONE, REPORT_WAITS } from "../assistant/limit-card";
import { createLimitGuard, type LimitGuard } from "../assistant/limit-guard";
import { runAssistant } from "../assistant/process";
import { chatSpent, damageLedger, limitOf, LIMITS_ON } from "../assistant/limits.test-helpers";
import { assistantErrandsDir, assistantPidPath } from "../assistant/paths";
import { fileRequestStore, type RequestRecord, RequestRegistry } from "../assistant/request-registry";
import { localDay, recordSpend, spendDirPath } from "../assistant/spend-ledger";
import { press, TELEGRAM } from "../assistant/telegram.test-helpers";
import { registerProject } from "../lib/project-registry";
import { FakeBotApi } from "../remote/fake-bot-api";
import { until } from "../remote/remote.test-helpers";
import { type Box, newBox, NO_FEED } from "./assistant-service.test-helpers";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import { ASSISTANT_SESSION_CONTROL_CAPABILITY } from "./assistant-session-control";
import { ASSISTANT_SEND_TARGET_SESSION_CAPABILITY, ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, recordingProvider, removeFixtureFiles, type Round, shellHarness, type ShellHarness, textRound, toolRound, updates } from "./shell-profile.test-helpers";

const ON = { ...LIMITS_ON, [ERRANDS_ENV]: "1" };
const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;
const REACHED = "its limit of $2.00 is reached ($2.10 spent)";

// With the address book on, a new session asks on a card first; these tests are about what the limit does.
const bookBefore = process.env["KERYX_ASSISTANT_ADDRESS_BOOK"];
beforeAll(() => {
  process.env["KERYX_ASSISTANT_ADDRESS_BOOK"] = "0";
});
afterAll(() => {
  if (bookBefore === undefined) delete process.env["KERYX_ASSISTANT_ADDRESS_BOOK"];
  else process.env["KERYX_ASSISTANT_ADDRESS_BOOK"] = bookBefore;
});

let box: Box;
let alpha: string;
let beta: string;
let api: FakeBotApi;
let open: ShellHarness | undefined;
let clock: number;
const guards: LimitGuard[] = [];
beforeEach(() => {
  box = newBox();
  api = new FakeBotApi();
  clock = Date.now();
  [alpha, beta] = ["alpha", "beta"].map((name) => {
    const folder = path.join(box.base, name);
    mkdirSync(path.join(folder, ".metaproject"), { recursive: true });
    expect(registerProject(folder, { dir: box.dir, displayName: name }).ok).toBe(true);
    return folder;
  }) as [string, string];
  // The assistant chat is open, so a Raise can be told to it.
  writeChatListener(box.dir, process.pid);
  expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, box.dir).ok).toBe(true);
});
afterEach(async () => {
  for (const guard of guards.splice(0)) guard.dispose();
  await open?.end();
  open = undefined;
  removeFixtureFiles();
  rmSync(box.base, { recursive: true, force: true });
});

const errands = () => ({ dir: box.dir, dataDir: box.dataDir, env: ON });
/** An errand that has sent work to `sessionId` of `project`, a minute ago. */
function errandAt(name: string, limitUsd: number | undefined, sessionId?: string, project = alpha): Errand {
  const before = { ...errands(), now: () => new Date(Date.now() - 60_000) };
  const started = startErrand({ name, goal: `See ${name} through`, limitUsd, createdFrom: { surface: "telegram", requestId: "r" } }, before);
  if (!started.ok) throw new Error(started.error);
  if (sessionId !== undefined) linkErrandSend(started.value.id, { sessionId, project, chatSession: "gone", at: before.now().toISOString() }, before);
  return started.value;
}
const get = (id: string): Errand => {
  const read = readErrand(id, box.dir);
  if (!read.ok) throw new Error(read.error);
  return read.value;
};
function sessionSpent(sessionId: string, amount: number | undefined): void {
  recordSpend(
    { sessionId, projectRoot: alpha, surface: "acp", provider: "p", model: "m", usage: { inputTokens: 10, outputTokens: 10, ...(amount === undefined ? {} : { cost: { amount, currency: "USD" } }) } },
    { env: ON, dataDir: box.dataDir, configDir: box.dataDir },
  );
}

const requests = (): RequestRegistry => RequestRegistry.load(fileRequestStore(box.dir)).registry;
/** The assistant process's side, started now over what is on disk; its clock runs on by itself. */
function assistant(env: Record<string, string> = ON) {
  const guard = createLimitGuard({ dir: box.dir, dataDir: box.dataDir, env, now: () => new Date(clock), registry: requests(), errands: createErrandBook(errands()) });
  guards.push(guard);
  return {
    guard,
    tick: async () => {
      clock += 20_000;
      await guard.tick({ telegram: { bot: api, telegram: TELEGRAM, dir: box.dir } });
    },
  };
}
const cards = (): RequestRecord[] => requests().list({ state: "open" }).filter((record) => record.source.kind === "spend-limit");
const answer = (choice: LimitChoice) => answerLimitCard({ registry: requests(), id: cards()[0]?.id ?? "", choice, where: "telegram" });
const told = (): string[] => listIncoming(box.dir).map((entry) => entry.text);
const sentTo = (part: string) => api.sent.filter((message) => message.text.includes(part));

function connect(rounds: readonly Round[], env: Record<string, string> = ON, processIsAlive?: (pid: number) => boolean): { h: ShellHarness; model: ReturnType<typeof recordingProvider> } {
  const model = recordingProvider(rounds);
  open = shellHarness({
    clientCapabilities: { _meta: { keryx: { askUser: true, [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_SEND_TARGET_SESSION_CAPABILITY]: true, [ASSISTANT_SESSION_CONTROL_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true } } },
    serverOptions: {
      profile: "assistant",
      provider: model.provider,
      assistantWorkspace: path.join(box.base, "workspace"),
      shellConfigDir: box.dir,
      dataDir: box.dataDir,
      assistantSessionFeed: NO_FEED,
      assistant: { dir: box.dir, env: { ...env, KERYX_ASSISTANT_DONE_CARD: "1" }, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0, ...(processIsAlive === undefined ? {} : { processIsAlive }) },
    },
  });
  return { h: open, model };
}
async function chatOf(h: ShellHarness): Promise<string> {
  await h.initialize();
  const { sessionId } = await h.newSession();
  const mode = h.request("session/set_mode", { sessionId, modeId: "trust" });
  await h.waitFor((f) => f.id === mode);
  return sessionId;
}
/** One prompt to its end. A send reaches the session it names, else `<project>-new`. */
async function drive(h: ShellHarness, sessionId: string, text: string): Promise<void> {
  const start = h.frames.length;
  const promptId = h.prompt(sessionId, text);
  const seen = new Set<Frame>();
  for (;;) {
    const next = await h.waitFor((f) => !seen.has(f) && h.frames.indexOf(f) >= start && ((f.id === promptId && f.method === undefined) || f.method === SEND));
    if (next.method === undefined) return;
    seen.add(next);
    const params = next.params as { project: string };
    h.respond(next.id, { result: { opened: true, sessionId: `${path.basename(params.project)}-new` } });
  }
}
const sends = (h: ShellHarness): string[] => h.frames.filter((f) => f.method === SEND).map((f) => (f.params as { text: string }).text);
const outputs = (h: ShellHarness, name: string): string[] => callsOf(h.frames, name).updates.map((u) => String(u.rawOutput ?? "")).filter((text) => text !== "");
const refusals = (h: ShellHarness, name = "project_session_send"): string[] => outputs(h, name).filter((text) => text.includes("refused"));
const said = (h: ShellHarness): string => updates(h.frames, "agent_message_chunk").map((update) => update.content?.text ?? "").join("");
const send = (id: string, input: Record<string, unknown>): Round => toolRound(id, "project_session_send", { project: "alpha", ...input });

test("over its limit an errand is paused and its sends refused, the rest goes on; Raise writes the button's number, tells the chat, and the next send goes", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  const docs = errandAt("Docs", 2, "beta-s1", beta);
  sessionSpent("alpha-s1", 2.1);
  const { tick } = assistant();
  await tick();
  expect(get(notes.id)).toMatchObject({ state: "paused", paused: { reason: REACHED } });
  expect(get(docs.id).state).toBe("active");

  const { h } = connect([
    send("c1", { text: "for the errand", errand: notes.id }),
    send("c2", { text: "to its session", sessionId: "alpha-s1" }),
    send("c3", { text: "to the shown session" }),
    toolRound("c4", "project_session_ask", { project: "alpha", question: "how far?" }),
    toolRound("c5", "project_session_stop", { project: "alpha", sessionId: "alpha-s1", thenSend: "do this" }),
    send("c6", { project: "beta", text: "for the other errand", errand: docs.id }),
    send("c7", { text: "the owner's own", newSession: true }),
    textRound("Done."),
    send("c8", { text: "on with it", errand: notes.id }),
    textRound("Sent."),
  ]);
  const chat = await chatOf(h);
  await drive(h, chat, "go on");
  expect(sends(h)).toEqual(["for the other errand", "the owner's own"]);
  const refused = [...refusals(h), ...refusals(h, "project_session_ask"), ...refusals(h, "project_session_stop")];
  expect(refused).toHaveLength(5);
  // With Keryx Desktop alone no card asks: the refused call itself says why, and what the owner can do.
  for (const text of refused) for (const part of [`errand ${notes.id} "Notes" is paused: ${REACHED}`, `keryx assistant errands limit ${notes.id} <usd>`]) expect(text).toContain(part);

  expect(cards()[0]?.question?.options[0]?.label).toBe("Raise its limit to $4.00");
  expect(answer("raise").ok).toBe(true);
  await tick();
  await tick();
  expect(get(notes.id)).toMatchObject({ state: "active", limitUsd: 4 });
  expect(told()).toEqual([expect.stringContaining(`[Raise pressed for errand ${notes.id} "Notes"] Its limit is $4.00 now and it goes on.`)]);
  await drive(h, chat, told()[0] ?? "");
  expect(sends(h).at(-1)).toBe("on with it");
}, 30_000);

test("a chat that is alone refuses at the limit too, before any process has paused the errand", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("It is at its limit.")]);
  await drive(h, await chatOf(h), "go on");
  expect(sends(h)).toEqual([]);
  expect(refusals(h)[0]).toContain(`errand ${notes.id} "Notes": ${REACHED}. The operator raises its limit`);
  expect(get(notes.id).state).toBe("active");
}, 30_000);

test("a reply to a paused errand starts no model call: its text is kept for the owner's next turn", async () => {
  const notes = errandAt("Notes", 2);
  const { h, model } = connect([send("c1", { text: "write them", errand: notes.id }), textRound("Sent."), textRound("Alpha wrote them.")]);
  const chat = await chatOf(h);
  await drive(h, chat, "have alpha write them");
  // The turn that made the first send is the errand's spend as well.
  expect(get(notes.id).links.turns).toHaveLength(1);
  const { requestId } = get(notes.id).links.sessions[0]?.sends[0] ?? {};
  sessionSpent("alpha-new", 2.1);
  await assistant().tick();
  expect(get(notes.id).state).toBe("paused");

  h.notify(REPLY, { requestId, status: "answered", projectSessionId: "alpha-new", text: "The notes are in docs/notes.md." });
  await until(() => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((update) => update["phase"] === "finished"), "the follow-up turn");
  expect(said(h)).toContain(`This turn stops here: errand ${notes.id} "Notes" is paused: ${REACHED}`);
  expect(model.requests).toHaveLength(2);
  expect(get(notes.id).links).toMatchObject({ sessions: [{ sends: [], last: { status: "answered" } }] });
  expect(get(notes.id).links.turns).toHaveLength(2);
  // Telegram has the done card, and one line about the session's reply. The owner started no turn, so none "stops" there.
  expect(listMirror(box.dir).filter((entry) => entry.text.includes("This turn stops here"))).toEqual([]);
  const notesSent = listMirror(box.dir).filter((entry) => entry.text.includes("The assistant did not go on with what the session replied"));
  expect(notesSent).toMatchObject([{ kind: "note" }]);
  expect(notesSent[0]?.text).toContain(`errand ${notes.id} "Notes" is paused: ${REACHED}`);
  expect(listDoneCards(box.dir).map((card) => doneCardHold(box.dir, card.id))).toEqual([undefined]);
  await drive(h, chat, "what came of it?");
  expect(model.requests).toHaveLength(3);
  expect(JSON.stringify(model.requests[2]?.messages)).toContain("docs/notes.md");
}, 30_000);

test("a chat turn that sends for two errands is the spend of the first", async () => {
  const [a, b] = [errandAt("Notes", 2), errandAt("Docs", 2)];
  const { h } = connect([send("c1", { text: "one", errand: a.id }), send("c2", { project: "beta", text: "two", errand: b.id }), textRound("Sent.")]);
  await drive(h, await chatOf(h), "both, please");
  expect([get(a.id).links.turns.length, get(b.id).links.turns.length]).toEqual([1, 0]);
}, 30_000);

test("a done card's Continue to a paused errand's session sends nothing and says it was not continued", async () => {
  errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  const { h } = connect([send("c1", { text: "Continue." }), textRound("Not sent.")]);
  const chat = await chatOf(h);
  const card = queueDoneCard(box.dir, { status: "answered", project: alpha, sessionId: "alpha-s1", chatSession: chat, text: "ok" });
  await createDoneCardPublisher().flush({ bot: api, telegram: TELEGRAM, registry: requests(), dir: box.dir });
  await drive(h, chat, continueText(card.id, alpha, "alpha-s1"));
  expect(sends(h)).toEqual([]);
  expect(refusals(h)[0]).toContain(REACHED);
  expect(said(h)).toContain("Not continued: ");
}, 30_000);

test("a Continue to another session of the same project goes there", async () => {
  errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  const { h } = connect([send("c1", { text: "Continue." }), textRound("Sent.")]);
  const chat = await chatOf(h);
  const card = queueDoneCard(box.dir, { status: "answered", project: alpha, sessionId: "alpha-s2", chatSession: chat, text: "ok" });
  await createDoneCardPublisher().flush({ bot: api, telegram: TELEGRAM, registry: requests(), dir: box.dir });
  await drive(h, chat, continueText(card.id, alpha, "alpha-s2"));
  expect(sends(h)).toEqual(["Continue."]);
}, 30_000);

test("with limits switched off nothing checks an errand's limit", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Sent.")], { ...ON, KERYX_ASSISTANT_LIMITS: "0" });
  await drive(h, await chatOf(h), "go on");
  expect(sends(h)).toEqual(["more"]);
}, 30_000);

describe("limits switched off while an errand is paused at its limit", () => {
  const OFF = { ...ON, KERYX_ASSISTANT_LIMITS: "0" };

  test("the assistant process closes the card and the errand is active again; one paused for another reason stays paused", async () => {
    const [notes, held] = [errandAt("Notes", 2, "alpha-s1"), errandAt("Held", 2, "beta-s1", beta)];
    pauseErrand(held.id, "waiting for a review", errands());
    sessionSpent("alpha-s1", 2.1);
    await assistant().tick();
    const card = cards().find((record) => record.source.sessionId === notes.id);
    await assistant(OFF).tick();
    expect(requests().get(card?.id ?? "")?.state).toBe("withdrawn");
    expect([get(notes.id).state, get(held.id).state]).toEqual(["active", "paused"]);
  });

  test("Keryx Desktop alone sends for it too, and not for the other", async () => {
    const [notes, held] = [errandAt("Notes", 2, "alpha-s1"), errandAt("Held", 2, "beta-s1", beta)];
    pauseErrand(held.id, "waiting for a review", errands());
    sessionSpent("alpha-s1", 2.1);
    await assistant().tick();
    expect(get(notes.id).state).toBe("paused");
    const { h } = connect([send("c1", { text: "more", errand: notes.id }), send("c2", { project: "beta", text: "held", errand: held.id }), textRound("Sent.")], OFF);
    await drive(h, await chatOf(h), "go on");
    expect(sends(h)).toEqual(["more"]);
    expect(refusals(h)[0]).toContain("is paused: waiting for a review");
  }, 30_000);
});

test("Keryx Desktop with limits off leaves the pauses to an assistant process that is running", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  writeFileSync(assistantPidPath(box.dir), "4242\n", { mode: 0o600 });
  const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Paused.")], { ...ON, KERYX_ASSISTANT_LIMITS: "0" }, (pid) => pid === 4242);
  expect(get(notes.id).state).toBe("paused");
  await drive(h, await chatOf(h), "go on");
  expect(sends(h)).toEqual([]);
  await h.end();
  // The same pid file after that process is gone.
  connect([], { ...ON, KERYX_ASSISTANT_LIMITS: "0" }, () => false);
  expect(get(notes.id).state).toBe("active");
}, 30_000);

/** The assistant process with errands off, until `done` holds. */
async function runWithErrandsOff(limits: string, done: () => boolean, what: string): Promise<void> {
  const controller = new AbortController();
  const env = { ...ON, [ERRANDS_ENV]: "0", KERYX_ASSISTANT_LIMITS: limits };
  const running = runAssistant({ dir: box.dir, pollMs: 10, signal: controller.signal, addressBook: () => ({ stop: () => Promise.resolve() }), limits: { env, dataDir: box.dataDir }, errands: { env, dataDir: box.dataDir } });
  try {
    await until(done, what);
  } finally {
    controller.abort();
    await running;
  }
}

for (const limits of ["0", "1"]) {
  test(`the background assistant started with errands off and limits ${limits === "0" ? "off" : "on"} leaves no errand paused at its limit`, async () => {
    const [notes, held] = [errandAt("Notes", 2, "alpha-s1"), errandAt("Held", 2, "beta-s1", beta)];
    pauseErrand(held.id, "waiting for a review", errands());
    sessionSpent("alpha-s1", 2.1);
    await assistant().tick();
    expect(get(notes.id).state).toBe("paused");
    await runWithErrandsOff(limits, () => get(notes.id).state === "active", "the pause taken back");
    expect(get(held.id).state).toBe("paused");
    // Keryx Desktop checks by its own switches: with limits on it refuses by the spend, without a pause.
    const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Done.")], { ...ON, KERYX_ASSISTANT_LIMITS: limits });
    await drive(h, await chatOf(h), "go on");
    expect(sends(h)).toEqual(limits === "0" ? ["more"] : []);
  }, 30_000);
}

test("a Raise given before errands were switched off counts, and the chat, which has no errand tools now, is told nothing", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  answer("raise");
  await runWithErrandsOff("1", () => get(notes.id).state === "active" && cards().length === 0, "the Raise taken");
  expect(get(notes.id).limitUsd).toBe(4);
  expect(told()).toEqual([]);
}, 30_000);

test("Cancel pressed with errands off does not promise the report now", async () => {
  errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir: box.dir, deadlineMs: 60_000, errands: { ...errands(), env: { ...ON, [ERRANDS_ENV]: "0" } } });
  await handler.handle([press(api, "cancel", cards()[0]?.id ?? "")]);
  expect(api.answeredCallbacks.at(-1)?.text).toBe(`The errand is cancelled. ${REPORT_WAITS}`);
});

test("the background assistant started with errands off takes a Cancel given before", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  answer("cancel");
  const docs = errandAt("Docs", 2, "alpha-s2");
  sessionSpent("alpha-s2", 5);
  await runWithErrandsOff("1", () => get(notes.id).state === "cancelled", "the Cancel taken");
  expect(cards()).toEqual([]);
  // Errands are off: no other errand is looked at.
  expect(get(docs.id).state).toBe("active");
}, 30_000);

test("another errand's name does not open a stopped errand's session, also when that errand has no limit; a new session takes the work", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  const docs = errandAt("Docs", undefined);
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  const { h } = connect([
    send("c1", { text: "by session", errand: docs.id, sessionId: "alpha-s1" }),
    send("c2", { text: "by project", errand: docs.id }),
    send("c3", { text: "in its own", errand: docs.id, newSession: true }),
    textRound("Sent."),
    send("c4", { text: "on with it", errand: docs.id, sessionId: "alpha-new" }),
    textRound("Sent."),
  ]);
  const chat = await chatOf(h);
  await drive(h, chat, "go on with the docs");
  expect(sends(h)).toEqual(["in its own"]);
  expect(refusals(h)).toHaveLength(2);
  for (const text of refusals(h)) for (const part of [`errand ${notes.id} "Notes" is paused: ${REACHED}`, "`newSession`"]) expect(text).toContain(part);
  await drive(h, chat, "and on");
  expect(sends(h).at(-1)).toBe("on with it");
}, 30_000);

describe("Raise", () => {
  test("a higher limit the owner set after the card stands", async () => {
    const notes = errandAt("Notes", 2, "alpha-s1");
    sessionSpent("alpha-s1", 2.1);
    const { tick } = assistant();
    await tick();
    expect(cards()[0]?.question?.options[0]?.label).toBe("Raise its limit to $4.00");
    limitErrand(notes.id, 10, errands());
    expect(answer("raise").ok).toBe(true);
    await tick();
    expect(get(notes.id)).toMatchObject({ state: "active", limitUsd: 10 });
    expect(told()[0]).toContain("Its limit is $10.00 now");
  });

  test("with the assistant chat closed the limit goes up, nothing is left for the chat, and the owner is told it stands still", async () => {
    const notes = errandAt("Notes", 2, "alpha-s1");
    sessionSpent("alpha-s1", 2.1);
    const { tick } = assistant();
    await tick();
    removeChatListener(box.dir, process.pid);
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir: box.dir, deadlineMs: 60_000, errands: errands() });
    await handler.handle([press(api, "raise", cards()[0]?.id ?? "")]);
    expect(api.answeredCallbacks.at(-1)?.text).toContain(RAISED_ALONE);
    await tick();
    expect(get(notes.id)).toMatchObject({ state: "active", limitUsd: 4 });
    expect(told()).toEqual([]);
    expect(api.message(sentTo("is paused")[0]?.messageId ?? 0)?.text).toContain(RAISED_ALONE);
  });
});

test("the background assistant tells its own chat of a Raise, also while that chat is not running and no Keryx Desktop listens", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  await assistant().tick();
  removeChatListener(box.dir, process.pid);
  answer("raise");
  const controller = new AbortController();
  const running = runAssistant({
    dir: box.dir,
    pollMs: 10,
    signal: controller.signal,
    chatHost: () => ({ stop: () => Promise.resolve() }),
    addressBook: () => ({ stop: () => Promise.resolve() }),
    limits: { env: ON, dataDir: box.dataDir },
    errands: { env: ON, dataDir: box.dataDir },
  });
  try {
    await until(() => get(notes.id).state === "active" && told().length === 1, "the Raise told to the chat");
  } finally {
    controller.abort();
    await running;
  }
}, 30_000);

describe("a spend that is not known", () => {
  test("a damaged ledger refuses the errand's sends and says how to go on; once repaired they go", async () => {
    const notes = errandAt("Notes", 2, "alpha-s1");
    sessionSpent("alpha-s1", 0.5);
    const file = path.join(spendDirPath(box.dataDir), `${localDay(new Date())}.jsonl`);
    const good = readFileSync(file, "utf8");
    damageLedger(box.dataDir);
    const { tick } = assistant();
    await tick();
    await tick();
    const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Unknown."), send("c2", { text: "again", errand: notes.id }), textRound("Sent.")]);
    const chat = await chatOf(h);
    await drive(h, chat, "go on");
    expect(sends(h)).toEqual([]);
    expect(sentTo("is unknown")).toHaveLength(1);
    for (const text of [refusals(h)[0] ?? "", sentTo("is unknown")[0]?.text ?? ""]) {
      for (const part of ["to repair it, delete the lines of that file", "It goes on by itself once that is repaired. Or finish it", `errands limit ${notes.id} none`]) expect(text).toContain(part);
    }
    // Not paused, and no card offers a higher limit: that would not make the spend known.
    expect([get(notes.id).state, cards()]).toEqual(["active", []]);
    writeFileSync(file, good);
    await drive(h, chat, "and now?");
    expect(sends(h)).toEqual(["again"]);
  }, 30_000);

  test("a ledger that is switched off does the same; calls without a price are said and hold nothing", async () => {
    const notes = errandAt("Notes", 2, "alpha-s1");
    sessionSpent("alpha-s1", undefined);
    await assistant().tick();
    expect(sentTo('spend of the errand "Notes" has no known price')).toHaveLength(1);
    const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Sent.")]);
    await drive(h, await chatOf(h), "go on");
    expect(sends(h)).toEqual(["more"]);
    await h.end();
    const off = connect([send("c1", { text: "more", errand: notes.id }), textRound("Off.")], { ...ON, KERYX_SPEND_LEDGER: "0" });
    await drive(off.h, await chatOf(off.h), "go on");
    expect(sends(off.h)).toEqual([]);
    expect(refusals(off.h)[0]).toContain("the spend ledger is off (KERYX_SPEND_LEDGER=1 turns it on)");
  }, 30_000);
});

test("an errand without a limit, also one whose file knows none, is never held", async () => {
  const notes = errandAt("Notes", undefined, "alpha-s1");
  expect(readFileSync(path.join(assistantErrandsDir(box.dir), `${notes.id}.json`), "utf8")).not.toContain("limitUsd");
  sessionSpent("alpha-s1", 500);
  damageLedger(box.dataDir);
  await assistant().tick();
  const { h } = connect([send("c1", { text: "more", errand: notes.id }), textRound("Sent.")]);
  await drive(h, await chatOf(h), "go on");
  expect(sends(h)).toEqual(["more"]);
  expect([api.sent, cards(), get(notes.id).state]).toEqual([[], [], "active"]);
}, 30_000);

describe("the assistant process restarts", () => {
  test("between the pause and its card, and between the answer and its effect: one card, one raise, the chat told once", async () => {
    const notes = errandAt("Notes", 2, "alpha-s1");
    sessionSpent("alpha-s1", 2.1);
    // The pause was written, and the process went away before the card.
    expect(createErrandBook(errands()).pause(notes.id, REACHED)).toBe(true);
    await assistant().tick();
    await assistant().tick();
    expect(sentTo("is paused")).toHaveLength(1);
    answer("raise");
    await assistant().tick();
    await assistant().tick();
    expect(get(notes.id)).toMatchObject({ state: "active", limitUsd: 4 });
    expect(told()).toHaveLength(1);
    expect(cards()).toEqual([]);
  });

  test("the card's Finish and Cancel end it with one report; an errand that ended meanwhile is not told of a Raise", async () => {
    for (const [verb, state, words] of [["finish", "done", "Finished by you on the card of its limit."], ["cancel", "cancelled", "Cancelled by you on the card of its limit."]] as const) {
      const notes = errandAt("Notes", 2, `alpha-${verb}`);
      sessionSpent(`alpha-${verb}`, 2.1);
      const { tick } = assistant();
      await tick();
      // As the poll hands a press on: the idle card has buttons of the same names.
      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir: box.dir, deadlineMs: 60_000, errands: errands() });
      await handler.handle([press(api, verb, cards()[0]?.id ?? "")]);
      expect(api.answeredCallbacks.at(-1)?.text).toContain("Its report follows.");
      await tick();
      expect(get(notes.id)).toMatchObject({ state, end: { by: "owner", summary: words }, report: { state: "pending" } });
    }
    const late = errandAt("Late", 2, "alpha-late");
    sessionSpent("alpha-late", 2.1);
    const { tick } = assistant();
    await tick();
    answer("raise");
    await finishErrand(late.id, { outcome: "done", summary: "ok", by: "assistant" }, errands());
    await tick();
    expect(get(late.id).limitUsd).toBe(2);
    expect(told()).toEqual([]);
  });
});

test("the day's limit and the errand's reached at once: one card in Telegram, and the errand's after it", async () => {
  const notes = errandAt("Notes", 2, "alpha-s1");
  sessionSpent("alpha-s1", 2.1);
  limitOf(box.dir, 1);
  chatSpent(box.dataDir, 1.5);
  const { guard, tick } = assistant();
  guard.check(1);
  await tick();
  expect(api.sent.filter((message) => message.inlineKeyboard !== undefined)).toHaveLength(1);
  expect(cards()[0]?.question?.text).toContain('An errand also reached its own limit and is paused: "Notes".');
  answer("raise");
  await tick();
  expect(cards().map((card) => card.source.sessionId)).toEqual([notes.id]);
});
