// The daily limit where the chat runs (ADR-0006 §3): the service's queue holds the next turn, a running turn ends before its
// next model call, the tools that start model work are refused, and the card is answered in Keryx Desktop. The service, the
// guard and the ACP server are the real ones; what the assistant process does with an answer is in limit-guard.test.ts.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { listMirror, queueIncoming } from "../assistant/chat-mailbox";
import { answerErrandCard, createErrandPublisher, ERRAND_IDLE_MS } from "../assistant/errand-publisher";
import { readErrand, startErrand } from "../assistant/errands";
import { answerLimitCard, type LimitChoice, newLimitCard, openErrandLimitRecord, openLimitRecord } from "../assistant/limit-card";
import { createLimitGuard, type LimitGate, type LimitGuard } from "../assistant/limit-guard";
import type { LimitDeps } from "../assistant/limits";
import { chatSpent, damageLedger, limitOf, LIMITS_ON } from "../assistant/limits.test-helpers";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import { serviceChatPath } from "../assistant/service-state";
import { TELEGRAM } from "../assistant/telegram.test-helpers";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { FakeBotApi } from "../remote/fake-bot-api";
import { until } from "../remote/remote.test-helpers";
import { createLimitCards, turnLimit, withSpendLimit } from "./assistant-limits";
import { type AssistantService, interruptedNote, type ServiceFrame, startAssistantService } from "./assistant-service";
import { type Box, fakeChild, handshakeAnswers, heldProvider, inProcessChat, newBox } from "./assistant-service.test-helpers";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, type AcpSessionUpdate } from "./protocol";
import { recordingProvider, removeFixtureFiles, type Round, textRound, toolRound } from "./shell-profile.test-helpers";

const FAST = { backoffMs: [5], stableMs: 60_000, desktopChatOpen: () => false, limitRetryMs: 20 } as const;

let box: Box;
let service: AssistantService | undefined;
let guard: LimitGuard | undefined;
beforeEach(() => {
  box = newBox();
});
afterEach(async () => {
  await service?.stop();
  service = undefined;
  guard?.dispose();
  guard = undefined;
  removeFixtureFiles();
  rmSync(box.base, { recursive: true, force: true });
});

const requests = (): RequestRegistry => RequestRegistry.load(fileRequestStore(box.dir)).registry;
const limitCards = () => requests().list({ state: "open" }).filter((record) => record.source.kind === "spend-limit");
const mirrored = (part: string): number => listMirror(box.dir).filter((entry) => entry.text.includes(part)).length;
const kept = (): { queue: string[]; origins?: string[] } => JSON.parse(readFileSync(serviceChatPath(box.dir), "utf8")) as { queue: string[]; origins?: string[] };

/** The owner answers the open card in another process. */
async function answer(choice: LimitChoice): Promise<void> {
  await until(() => limitCards().length === 1, "the card");
  expect(answerLimitCard({ registry: requests(), id: limitCards()[0]?.id ?? "", choice, where: "telegram" }).ok).toBe(true);
}

/** The assistant process hosting the chat: the service with the guard over the box's own folders. */
function host(model: ReturnType<typeof recordingProvider>["provider"], options: { limits?: LimitGate } = {}): AssistantService {
  guard?.dispose();
  guard = createLimitGuard({ dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON, registry: requests() });
  service = startAssistantService({
    ...FAST,
    dir: box.dir,
    cwd: box.base,
    limits: options.limits ?? guard,
    spawn: () => inProcessChat(box, model, { assistant: { env: LIMITS_ON, dir: box.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 } }).conn,
  });
  return service;
}
const running = (): Promise<unknown> => until(() => service?.status().state === "running", "the chat to run");

function overLimit(): void {
  limitOf(box.dir, 1);
  chatSpent(box.dataDir, 1.5);
}

/** An app attached to the service with the hosted chat open. */
async function desktop() {
  const received: ServiceFrame[] = [];
  const attachment = (service as AssistantService).attach({ send: (frame) => received.push(frame) });
  let seq = 0;
  const answerTo = (id: string): ServiceFrame | undefined => received.find((frame) => frame.id === id && frame.method === undefined);
  const send = (method: string, params: Record<string, unknown>): string => {
    seq += 1;
    attachment.receive({ jsonrpc: "2.0", id: `app-${seq}`, method, params });
    return `app-${seq}`;
  };
  const request = async (method: string, params: Record<string, unknown>): Promise<ServiceFrame> => {
    const id = send(method, params);
    await until(() => answerTo(id) !== undefined, `the answer to ${method}`, 10_000);
    return answerTo(id) as ServiceFrame;
  };
  await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  await request("session/new", { cwd: "~", mcpServers: [] });
  const sessionId = service?.status().sessionId as string;
  await request("session/load", { sessionId, cwd: "~", mcpServers: [] });
  const prompt = (text: string, meta: Record<string, unknown> = {}): string => send("session/prompt", { sessionId, prompt: [{ type: "text", text }], _meta: { keryx: meta } });
  const shown = (): string => received.filter((frame) => frame.method === "session/update").map((frame) => ((frame.params?.["update"] ?? {}) as { content?: { text?: string } }).content?.text ?? "").join("");
  return { attachment, sessionId, answerTo, prompt, shown };
}

describe("the queue", () => {
  test("a turn at the limit waits; allow one turn runs one, and the next one waits for a new card", async () => {
    overLimit();
    const model = recordingProvider([textRound("First done."), textRound("Second done.")]);
    host(model.provider);
    await running();
    queueIncoming(box.dir, "first");
    queueIncoming(box.dir, "second");
    await until(() => limitCards().length === 1 && service?.queued().length === 2, "both to wait behind one card");
    expect(model.requests).toHaveLength(0);

    await answer("once");
    await until(() => mirrored("First done.") === 1, "the allowed turn");
    await until(() => limitCards().length === 1, "a new card for the next one");
    await Bun.sleep(100);
    expect(model.requests).toHaveLength(1);
    expect(kept().queue).toEqual(["second"]);

    limitOf(box.dir, 100);
    await until(() => mirrored("Second done.") === 1, "the rest under the higher limit");
    expect(limitCards()).toEqual([]);
  }, 20_000);

  test("an errand's Continue waits behind the limit like any message, and runs once the owner lets it", async () => {
    overLimit();
    const model = recordingProvider([textRound("Going on.")]);
    host(model.provider);
    await running();
    const errands = { dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON };
    const started = startErrand({ name: "Notes", goal: "Write them", createdFrom: { surface: "telegram", requestId: "r" } }, { ...errands, now: () => new Date(Date.now() - ERRAND_IDLE_MS) });
    if (!started.ok) throw new Error(started.error);
    const registry = requests();
    await createErrandPublisher().flush({ bot: new FakeBotApi(), telegram: TELEGRAM, registry, errands });
    const asked = readErrand(started.value.id, box.dir);
    const cardId = asked.ok ? (asked.value.idle?.cardId ?? "") : "";
    expect(await answerErrandCard({ errands, registry, cardId, choice: "continue", chatTakesMessages: () => true })).toEqual({ ok: true, message: "Continuing." });
    await until(() => limitCards().length === 1 && service?.queued().length === 1, "the Continue to wait behind the card");
    await Bun.sleep(100);
    expect(model.requests).toHaveLength(0);
    await answer("once");
    await until(() => mirrored("Going on.") === 1, "the allowed turn");
    expect(JSON.stringify(model.requests[0])).toContain(started.value.id);
  }, 20_000);

  test("under the limit, and with none, turns run as before", async () => {
    const model = recordingProvider([textRound("One."), textRound("Two.")]);
    host(model.provider);
    await running();
    queueIncoming(box.dir, "with no limit");
    await until(() => mirrored("One.") === 1, "the turn with no limit");
    limitOf(box.dir, 1);
    chatSpent(box.dataDir, 0.1);
    queueIncoming(box.dir, "under it");
    await until(() => mirrored("Two.") === 1, "the turn under the limit");
    expect(limitCards()).toEqual([]);
  }, 20_000);

  test("with no limit reached, a message typed in Keryx Desktop that waits its turn is not written to disk", async () => {
    for (const limited of [false, true]) {
      if (limited) limitOf(box.dir, 100);
      const held = heldProvider(recordingProvider([textRound("One."), textRound("Two.")]).provider);
      host(held.provider);
      await running();
      const app = await desktop();
      app.prompt("first");
      await until(() => held.asked() === 1, "the first turn");
      app.prompt("second");
      await until(() => service?.queued().length === 1, "the second to wait");
      expect(kept().queue).toEqual([]);
      held.release();
      await until(() => app.shown().includes("One."), "the first reply");
      await service?.stop();
    }
  }, 20_000);

  test("what waits is kept across a restart, a message typed in Keryx Desktop too, and a closed app takes nothing with it", async () => {
    overLimit();
    const never = recordingProvider([]);
    host(never.provider);
    await running();
    queueIncoming(box.dir, "from Telegram");
    await until(() => service?.queued().length === 1, "the first to wait");
    const app = await desktop();
    app.prompt("from Desktop");
    await until(() => kept().queue.length === 2, "both to be on disk");
    app.attachment.detach();
    expect(service?.queued()).toEqual(["from Telegram", "from Desktop"]);
    await service?.stop();
    expect(kept().queue).toEqual(["from Telegram", "from Desktop"]);
    // Where each began is kept with it, also for the text whose app is gone.
    expect(kept().origins).toEqual(["assistant", "session"]);
    expect(never.requests).toHaveLength(0);

    limitOf(box.dir, 100);
    const model = recordingProvider([textRound("One."), textRound("Two.")]);
    host(model.provider);
    await until(() => mirrored("Two.") === 1, "both to run after the restart");
    expect(JSON.stringify(model.requests[0]?.messages)).toContain("from Telegram");
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("from Desktop");
  }, 20_000);

  test("Stop in the app takes back what that app has waiting, and nothing else", async () => {
    overLimit();
    host(recordingProvider([]).provider);
    await running();
    queueIncoming(box.dir, "from Telegram");
    await until(() => service?.queued().length === 1, "the first to wait");
    const app = await desktop();
    const id = app.prompt("from Desktop");
    await until(() => service?.queued().length === 2, "both to wait");
    app.attachment.receive({ jsonrpc: "2.0", method: ACP_AGENT_METHODS.sessionCancel, params: { sessionId: app.sessionId } });
    await until(() => app.answerTo(id) !== undefined, "the prompt to be answered");
    expect(app.answerTo(id)?.result).toEqual({ stopReason: "cancelled" });
    expect(service?.queued()).toEqual(["from Telegram"]);
  }, 20_000);

  test("while the one allowed turn runs, a message typed in Keryx Desktop stays on disk and outlives the app", async () => {
    overLimit();
    const held = heldProvider(recordingProvider([textRound("First done.")]).provider);
    host(held.provider);
    await running();
    const app = await desktop();
    app.prompt("first");
    app.prompt("second");
    await until(() => kept().queue.length === 2, "both to be on disk");
    await answer("once");
    await until(() => held.asked() === 1, "the allowed turn");
    expect(kept().queue).toEqual(["second"]);
    // One typed now waits behind the limit as well.
    app.prompt("third");
    await until(() => kept().queue.length === 2, "the new one to be on disk");
    app.attachment.detach();
    expect(service?.queued()).toEqual(["second", "third"]);
    await service?.stop();
    expect(kept().queue).toEqual(["second", "third"]);
    held.release();

    // The run ended inside the allowed turn: the next one says it was dropped, and does not run it again.
    const never = recordingProvider([]);
    host(never.provider);
    await running();
    expect(mirrored(interruptedNote("first"))).toBe(1);
    await until(() => limitCards().length === 1, "the card for what waits");
    expect(service?.queued()).toEqual(["second", "third"]);
  }, 20_000);

  test("the chat dies inside an allowed turn whose app was closed: the owner is told", async () => {
    overLimit();
    const held = heldProvider(recordingProvider([textRound("never said")]).provider);
    const children: ReturnType<typeof inProcessChat>[] = [];
    guard = createLimitGuard({ dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON, registry: requests() });
    service = startAssistantService({
      ...FAST,
      dir: box.dir,
      cwd: box.base,
      limits: guard,
      spawn: () => {
        const child = inProcessChat(box, held.provider, { assistant: { env: LIMITS_ON, dir: box.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 } });
        children.push(child);
        return child.conn;
      },
    });
    await running();
    const app = await desktop();
    app.prompt("a long job");
    await until(() => kept().queue.length === 1, "it to be on disk");
    await answer("once");
    await until(() => held.asked() === 1, "the allowed turn");
    app.attachment.detach();
    children[0]?.conn.kill();
    await until(() => mirrored(interruptedNote("a long job")) === 1, "the owner to be told");
    held.release();
  }, 20_000);

  test("stop for today keeps the queue and asks no more than how to resume", async () => {
    overLimit();
    const model = recordingProvider([textRound("Later.")]);
    host(model.provider);
    await running();
    queueIncoming(box.dir, "work");
    await answer("stop");
    await until(() => limitCards()[0]?.question?.options[0]?.id === "resume", "the way back");
    await Bun.sleep(150);
    expect(requests().list().filter((record) => record.source.kind === "spend-limit")).toHaveLength(2);
    expect(kept().queue).toEqual(["work"]);
    expect(model.requests).toHaveLength(0);
    limitOf(box.dir, 100);
    await until(() => mirrored("Later.") === 1, "the kept message to run after a raise");
  }, 20_000);

  test("a session that was busy gives the allowed turn back; each frame says what the limit let through", async () => {
    let undone = 0;
    let checks = 0;
    const gate: LimitGate = {
      check: () => {
        checks += 1;
        if (checks > 2) return { go: true, how: checks === 3 ? "under" : "unlimited" };
        return { go: true, how: "allowed", undo: () => (undone += 1) };
      },
      onAnswer: () => () => undefined,
    };
    let prompts = 0;
    const child = fakeChild((frame, reply) => {
      if (handshakeAnswers(frame, reply) || frame["method"] !== ACP_AGENT_METHODS.sessionPrompt) return;
      prompts += 1;
      if (prompts === 1) reply({ id: frame["id"], error: { code: -32600, message: "busy", data: { condition: "session-busy" } } });
      else reply({ id: frame["id"], result: { stopReason: "end_turn" } });
    });
    service = startAssistantService({ ...FAST, busyRetryMs: 10, dir: box.dir, cwd: box.base, limits: gate, spawn: () => child.conn });
    await running();
    ["a", "b", "c"].forEach((text, i) => child.push({ id: `in-${i}`, method: KERYX_ACP_EXTENSION_METHODS.assistantIncoming, params: { id: `m-${i}`, text, at: new Date().toISOString() } }));
    await until(() => prompts === 4, "every turn");
    const frames = child.sent.filter((frame) => frame["method"] === ACP_AGENT_METHODS.sessionPrompt).map((frame) => frame["params"] as { prompt: { text: string }[]; _meta: { keryx: { limit?: string } } });
    expect(frames.map((params) => [params.prompt[0]?.text, params._meta.keryx.limit])).toEqual([["a", "allowed"], ["a", "allowed"], ["b", "checked"], ["c", undefined]]);
    expect(undone).toBe(1);
  }, 20_000);

  test("with no limit to check, an app's own word that its turn was allowed does not reach the chat", async () => {
    const child = fakeChild((frame, reply) => {
      if (handshakeAnswers(frame, reply)) return;
      if (frame["id"] !== undefined) reply({ id: frame["id"], result: { stopReason: "end_turn" } });
    });
    service = startAssistantService({ ...FAST, dir: box.dir, cwd: box.base, spawn: () => child.conn });
    await running();
    const app = service.attach({ send: () => undefined });
    app.receive({ jsonrpc: "2.0", id: "p", method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "hi" }], _meta: { keryx: { limit: "allowed", other: 1 } } } });
    await until(() => child.sent.some((frame) => frame["method"] === "session/prompt"), "the prompt");
    expect((child.sent.find((frame) => frame["method"] === "session/prompt")?.["params"] as { _meta?: unknown })._meta).toEqual({ keryx: { other: 1 } });
  }, 20_000);

  test("a check that breaks holds the turn", async () => {
    let broken = true;
    const model = recordingProvider([textRound("Done.")]);
    host(model.provider, {
      limits: {
        check: () => {
          if (broken) throw new Error("no disk");
          return { go: true, how: "under" };
        },
        onAnswer: () => () => undefined,
      },
    });
    await running();
    queueIncoming(box.dir, "work");
    await until(() => service?.queued().length === 1, "the message to wait");
    await Bun.sleep(80);
    expect(model.requests).toHaveLength(0);
    broken = false;
    await until(() => mirrored("Done.") === 1, "the message to run");
  }, 20_000);
});

test("the warning's line goes to the apps that have the chat open, and to nobody when there is none", async () => {
  const chat = host(recordingProvider([]).provider);
  await running();
  expect(chat.notice("80 %")).toBe(false);
  const app = await desktop();
  expect(chat.notice("80 %")).toBe(true);
  expect(app.shown()).toContain("80 %");
}, 20_000);

/** The chat calls a tool, and the limit is reached while it runs. */
const readThen = (rounds: Round[]): Round[] => [toolRound("t1", "projects_list", {}), ...rounds];

describe("inside a turn", () => {
  test("the limit is crossed: the tool that runs finishes, no further model call is made, and the chat says why", async () => {
    limitOf(box.dir, 1);
    const inner = recordingProvider(readThen([textRound("never said")]));
    const held = heldProvider(inner.provider);
    host(held.provider);
    await running();
    queueIncoming(box.dir, "look around");
    await until(() => held.asked() === 1, "the first model call");
    chatSpent(box.dataDir, 1.5);
    held.release();
    await until(() => mirrored("This turn stops here: the daily limit of $1.00 is reached ($1.50 spent today).") === 1, "the visible end of the turn");
    await service?.idle();
    expect(inner.requests).toHaveLength(1);

    // The tool's result is in the history the next turn is sent.
    limitOf(box.dir, 100);
    queueIncoming(box.dir, "go on");
    await until(() => inner.requests.length === 2, "the next turn");
    const history = inner.requests[1]?.messages ?? [];
    expect(history.some((message) => message.role === "tool")).toBe(true);
    expect(JSON.stringify(history)).toContain("This turn stops here");
  }, 20_000);

  test("the limit is crossed while the first call of a turn the queue checked is retried: the retry is not made", async () => {
    limitOf(box.dir, 1);
    const inner = recordingProvider([[{ kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "HTTP 504" } }], textRound("never said")]);
    const held = heldProvider(inner.provider);
    host(held.provider);
    await running();
    queueIncoming(box.dir, "look around");
    await until(() => held.asked() === 1, "the first model call");
    chatSpent(box.dataDir, 1.5);
    held.release();
    await until(() => mirrored("This turn stops here: the daily limit of $1.00 is reached ($1.50 spent today).") === 1, "the visible end of the turn");
    await service?.idle();
    expect(inner.requests).toHaveLength(1);
  }, 20_000);

  test("the turn the owner allowed runs over the limit to its end", async () => {
    overLimit();
    const model = recordingProvider(readThen([textRound("All of it.")]));
    host(model.provider);
    await running();
    queueIncoming(box.dir, "look around");
    await answer("once");
    await until(() => mirrored("All of it.") === 1, "the whole turn");
    expect(model.requests).toHaveLength(2);
  }, 20_000);

  test("in the allowed turn a send to a project session is still refused, and a subagent is not", async () => {
    overLimit();
    const model = recordingProvider([
      toolRound("t1", "project_session_send", { project: "alpha", text: "run the tests" }),
      toolRound("t2", "spawn_subagent", { task: "look around", label: "scout" }),
    ]);
    host(model.provider);
    await running();
    queueIncoming(box.dir, "have alpha run the tests");
    await answer("once");
    // Not refused: the owner is asked to approve the subagent, as in any turn.
    await until(() => requests().list({ state: "open" }).some((record) => record.source.kind !== "spend-limit"), "the subagent's approval card");
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("project_session_send refused: the daily limit of $1.00 is reached");
  }, 20_000);

  test("an app cannot say its turn was allowed", async () => {
    limitOf(box.dir, 1);
    const inner = recordingProvider(readThen([textRound("never said")]));
    const held = heldProvider(inner.provider);
    host(held.provider);
    await running();
    const app = await desktop();
    const id = app.prompt("look around", { limit: "allowed" });
    await until(() => held.asked() === 1, "the first model call");
    chatSpent(box.dataDir, 1.5);
    held.release();
    await until(() => app.answerTo(id) !== undefined, "the turn to end");
    expect(app.shown()).toContain("This turn stops here");
    expect(inner.requests).toHaveLength(1);
  }, 20_000);

  test("what each kind of turn is checked for", () => {
    overLimit();
    const deps: LimitDeps = { dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON };
    // The queue checked it: its first call is made. Nobody checked a project's reply, or a chat with no service.
    expect(turnLimit("checked", deps)?.(true)).toBeUndefined();
    expect(turnLimit("checked", deps)?.(false)?.text).toContain("This turn stops here");
    expect(turnLimit(undefined, deps)?.(true)?.text).toContain("This turn stops here");
    expect(turnLimit("allowed", deps)).toBeUndefined();
    expect(turnLimit(undefined, { ...deps, env: { KERYX_ASSISTANT_LIMITS: "0" } })?.(true)).toBeUndefined();
  });

  test("a turn about an errand at its limit makes no model call, the allowed one included; the day is named first", () => {
    const deps: LimitDeps = { dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON };
    let stopped: string | undefined = 'errand e-1 "Notes" is paused';
    for (const mark of [undefined, "checked", "allowed"] as const) expect(turnLimit(mark, deps, () => stopped)?.(true)?.text).toContain('This turn stops here: errand e-1 "Notes" is paused');
    overLimit();
    expect(turnLimit(undefined, deps, () => stopped)?.(true)?.text).toContain("the daily limit of $1.00 is reached");
    expect(turnLimit("allowed", deps, () => stopped)?.(false)?.text).toContain('errand e-1 "Notes"');
    stopped = undefined;
    expect(turnLimit("allowed", deps, () => stopped)?.(false)).toBeUndefined();
  });
});

describe("tools that start model work", () => {
  const ran: string[] = [];
  const tool = (name: string): InteractiveTool => ({
    definition: { name, description: "", inputSchema: { type: "object" }, risk: "read" },
    invoke: async () => {
      ran.push(name);
      return { output: "ran", isError: false };
    },
  });
  const limited = (name: string, allowed = false, sendRefused?: () => void): InteractiveTool =>
    withSpendLimit(tool(name), { deps: { dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON }, allowed: () => allowed, ...(sendRefused === undefined ? {} : { sendRefused }) });
  const ctx = {} as Parameters<InteractiveTool["invoke"]>[1];
  beforeEach(() => {
    ran.length = 0;
  });

  test("are refused with the limit named, before the approval card and when they run", async () => {
    overLimit();
    let refused = 0;
    for (const name of ["project_session_send", "project_session_ask", "spawn_subagent", "review_dispatch", "child_send"]) {
      const wrapped = limited(name, false, () => (refused += 1));
      const words = `${name} refused: the daily limit of $1.00 is reached ($1.50 spent today).`;
      expect(wrapped.refuseBeforeApproval?.({})).toMatchObject({ isError: true, output: expect.stringContaining(words) as string });
      expect(await wrapped.invoke({}, ctx)).toMatchObject({ isError: true, output: expect.stringContaining(words) as string });
    }
    expect(ran).toEqual([]);
    // Only a refused send is told to the done card that asked for it.
    expect(refused).toBe(2);
  });

  test("an errand at its limit refuses the calls it is asked about, with the errand named; every other call runs", async () => {
    const asked: string[] = [];
    let refused = 0;
    const errand = (name: string, input: Record<string, unknown>) => (asked.push(name), input["errand"] === "e-1" ? 'errand e-1 "Notes" is paused: its limit of $2.00 is reached ($2.10 spent)' : undefined);
    const wrap = (name: string, allowed = false) => withSpendLimit(tool(name), { deps: { dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON }, allowed: () => allowed, errand, sendRefused: () => (refused += 1) });
    for (const name of ["project_session_send", "spawn_subagent"]) {
      const out = await wrap(name, true).invoke({ errand: "e-1" }, ctx);
      expect(out).toMatchObject({ isError: true, output: expect.stringContaining(`${name} refused: errand e-1 "Notes" is paused: its limit of $2.00 is reached ($2.10 spent). Nothing was started.`) as string });
      expect(wrap(name).refuseBeforeApproval?.({ errand: "e-1" })).toMatchObject({ isError: true });
      expect((await wrap(name).invoke({ errand: "e-2" }, ctx)).output).toBe("ran");
    }
    expect(refused).toBe(2);
    await wrap("projects_list").invoke({ errand: "e-1" }, ctx);
    await wrap("project_session_stop").invoke({ errand: "e-1" }, ctx);
    expect(asked).not.toContain("projects_list");
    expect(asked).not.toContain("project_session_stop");
  });

  test("a stop still stops, unless it also sends", async () => {
    overLimit();
    const stop = limited("project_session_stop");
    expect((await stop.invoke({}, ctx)).output).toBe("ran");
    expect((await stop.invoke({ thenSend: "go on" }, ctx)).isError).toBe(true);
  });

  test("the allowed turn may use a subagent, and still reaches no project session", async () => {
    overLimit();
    expect((await limited("spawn_subagent", true).invoke({}, ctx)).output).toBe("ran");
    expect((await limited("project_session_send", true).invoke({}, ctx)).isError).toBe(true);
  });

  test("an unknown spend refuses too; under the limit, and with none, they run", async () => {
    expect((await limited("project_session_send").invoke({}, ctx)).output).toBe("ran");
    limitOf(box.dir, 1);
    expect((await limited("project_session_send").invoke({}, ctx)).output).toBe("ran");
    damageLedger(box.dataDir);
    expect((await limited("project_session_send").invoke({}, ctx)).output).toContain("today's spend is unknown");
    expect(limited("projects_list").refuseBeforeApproval).toBeUndefined();
  });
});

describe("the card in Keryx Desktop", () => {
  interface Asked {
    readonly id: string;
    readonly params: { question: string; options: { label: string }[]; _meta: { keryx: Record<string, unknown> } };
    readonly settle: (outcome: AcpClientRequestOutcome) => Promise<void>;
    withdrawn?: { reason: string; late: LateAnswerListener };
  }
  const pick = (label: string) => ({ kind: "result", result: { outcome: "answered", answers: [label] } }) as const;

  function adapter() {
    const registry = requests();
    const asked: Asked[] = [];
    const sent: AcpSessionUpdate[] = [];
    const told: string[] = [];
    const cards = createLimitCards({
      registry,
      canAsk: () => true,
      ask: (params, onId) => {
        const id = `ask-${asked.length + 1}`;
        onId(id);
        return new Promise((resolve) => {
          asked.push({ id, params: params as Asked["params"], settle: async (outcome) => { resolve(outcome); await Bun.sleep(0); } });
        });
      },
      withdraw: (id, reason, late) => {
        const entry = asked.find((candidate) => candidate.id === id);
        if (entry === undefined) return false;
        entry.withdrawn = { reason, late };
        void entry.settle({ kind: "closed", reason });
        return true;
      },
      sendUpdate: (_session, update) => void sent.push(update),
      refused: (_session, message) => void told.push(message),
      logError: (message) => {
        throw new Error(message);
      },
    });
    const card = newLimitCard("over", { kind: "over", day: "2026-12-22", limitUsd: 1, dailyUsd: 1, spentUsd: 1.5, warnAt: 0.8, unpriced: 0, unpricedText: "" }, { waiting: 1, now: Date.now() });
    return { registry, asked, sent, told, cards, card };
  }

  test("an errand's card is shown with its own words, and settles the same way", async () => {
    const { registry, asked, cards } = adapter();
    cards.reopened("chat-1");
    openErrandLimitRecord(registry, "e-20261222-aaaa", { id: "errand-limit-000000000000001-00000000", text: "The errand is paused.", limitUsd: 2, raiseTo: 4 });
    expect(asked[0]?.params.options).toMatchObject([
      { label: "Raise its limit to $4.00", description: expect.stringContaining("The errand goes on") as string },
      { label: "Finish", description: expect.stringContaining("ends as done") as string },
      { label: "Cancel", description: expect.stringContaining("ends as cancelled") as string },
    ]);
    await asked[0]?.settle(pick("Finish"));
    expect(registry.get("errand-limit-000000000000001-00000000")?.history.at(-1)).toMatchObject({ to: "answered", where: "desktop", reason: "finished" });
    cards.dispose();
  });

  test("is shown in the open chat, and the answer settles the request", async () => {
    const { registry, asked, cards, card } = adapter();
    cards.reopened("chat-1");
    openLimitRecord(registry, card);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.params.options.map((option) => option.label)).toEqual(["Allow one turn", "Raise today's limit to $2.00", "Stop for today"]);
    // No turn waits on it, so the end of a turn does not take it away.
    expect(asked[0]?.params._meta.keryx["standing"]).toBe(true);
    await asked[0]?.settle(pick("Stop for today"));
    expect(registry.get(card.id)?.history.at(-1)).toMatchObject({ to: "answered", where: "desktop", reason: "stopped for today" });
    expect(cards.states("chat-1", ["ask-1", "ask-9"]).map((entry) => entry.requestId)).toEqual(["ask-1"]);
    cards.dispose();
  });

  test("one raised before the chat was open is shown when it opens; closing the question leaves it open", async () => {
    const { registry, asked, cards, card } = adapter();
    openLimitRecord(registry, card);
    expect(asked).toHaveLength(0);
    cards.reopened("chat-1");
    await until(() => asked.length === 1, "the card");
    await asked[0]?.settle({ kind: "result", result: { outcome: "cancelled" } });
    expect(registry.get(card.id)?.state).toBe("open");
    cards.reopened("chat-1");
    await until(() => asked.length === 2, "the card again");
    cards.dispose();
  });

  test("answered in Telegram first: the question is withdrawn, and a late answer here changes nothing", async () => {
    const { registry, asked, sent, told, cards, card } = adapter();
    cards.reopened("chat-1");
    openLimitRecord(registry, card);
    answerLimitCard({ registry: requests(), id: card.id, choice: "once", where: "telegram" });
    registry.refresh();
    expect(asked[0]?.withdrawn?.reason).toContain("Telegram");
    expect(sent).toHaveLength(1);
    asked[0]?.withdrawn?.late(pick("Raise today's limit to $2.00"));
    expect(told).toHaveLength(1);
    expect(registry.get(card.id)?.history.at(-1)).toMatchObject({ where: "telegram", reason: "allowed for one turn" });
    cards.dispose();
  });
});
