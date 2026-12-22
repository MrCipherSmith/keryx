// errand_start, errand_status, errand_note, errand_finish and the `errand` of project_session_send (AV-6.4, ADR-0006 S4).
//
// Nothing starts without the operator's press, in any permission mode, and what is stored is exactly what the card
// showed; an errand changes no approval; text from outside is marked wherever it lands; a restart keeps an errand's
// sessions; one end gives one Telegram message; the flag off changes nothing.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askViaAssistant } from "../assistant/answer-provider";
import { listPending } from "../assistant/broker";
import { listMirror } from "../assistant/chat-mailbox";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { createDoneCardPublisher, doneCardHold, listDoneCards } from "../assistant/done-card";
import { renderEscalation } from "../assistant/escalation";
import { ERRAND_GOAL_MAX, ERRAND_NAME_MAX, type Errand, errandSpend, finishErrand, pauseErrand, readErrand, readErrands, startErrand } from "../assistant/errands";
import { assistantErrandsDir, assistantErrandsJournalPath } from "../assistant/paths";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { request, TELEGRAM } from "../assistant/telegram.test-helpers";
import type { AssistantRequest } from "../assistant/types";
import type { NormalizedRequest } from "../harness/provider/types";
import type { InteractiveTool, InteractiveToolContext } from "../harness/tool/builtin/interactive-tools";
import { FakeBotApi } from "../remote/fake-bot-api";
import { until } from "../remote/remote.test-helpers";
import { registerProject } from "../lib/project-registry";
import { createErrandLinks, errandTools } from "./assistant-errands";
import { createAssistantSeam } from "./assistant-leg";
import { ERRAND_CARD_HOLD_MS } from "./assistant-done-cards";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import { type AcpAssistantToolsInput, ASSISTANT_SEND_TARGET_SESSION_CAPABILITY, ASSISTANT_SEND_TO_PROJECT_CAPABILITY, assistantTools } from "./assistant-tools";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_CLIENT_METHODS, KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const START = { name: "Release notes", goal: "Write the notes for 1.2 in alpha" };

let base: string;
let dir: string;
let alpha: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-errand-tools-")));
  dir = path.join(base, "broker");
  alpha = path.join(base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
});
afterEach(() => {
  removeFixtureFiles();
  rmSync(base, { recursive: true, force: true });
});

const store = () => ({ dir, dataDir: base, env: {} as Record<string, string> });
function newErrand(text: { name: string; goal: string } = START): Errand {
  const started = startErrand({ ...text, createdFrom: { surface: "telegram", requestId: "req-1" } }, store());
  if (!started.ok) throw new Error(started.error);
  return started.value;
}
function get(id: string): Errand {
  const read = readErrand(id, dir);
  if (!read.ok) throw new Error(read.error);
  return read.value;
}
const nothingWritten = () => {
  expect(existsSync(assistantErrandsDir(dir))).toBe(false);
  expect(existsSync(assistantErrandsJournalPath(dir))).toBe(false);
};

const PROJECT = () => ({ path: alpha, displayName: "alpha", sources: ["registry"] }) as never;
function tools(now?: () => number): Record<"status" | "start" | "note" | "finish", InteractiveTool> {
  const [status, start, note, finish] = errandTools({ store: store() }, { listProjects: () => [PROJECT()] }, now) as [InteractiveTool, InteractiveTool, InteractiveTool, InteractiveTool];
  return { status, start, note, finish };
}
async function cardOf(tool: InteractiveTool, input: Record<string, unknown>) {
  const card = await tool.confirmation?.(input);
  if (card === undefined || "error" in card) throw new Error(`no card: ${JSON.stringify(card)}`);
  return { ...card, token: card.token ?? "" };
}
const press = (token: string, extra: Partial<InteractiveToolContext> = {}): InteractiveToolContext => ({ confirmationToken: token, confirmationVia: "local", ...extra }) as InteractiveToolContext;
const outside = { untrustedContentSeen: true } as InteractiveToolContext;

describe("the tools", () => {
  test("a start without a card's token, with a foreign one, declined, expired, or approved by a mode writes nothing", async () => {
    let now = 0;
    const { start } = tools(() => now);
    const declined = await cardOf(start, START);
    start.confirmationDeclined?.(declined.token);
    const old = await cardOf(start, START);
    const byMode = press((await cardOf(start, START)).token, { confirmationVia: "auto" });
    for (const ctx of [undefined, press("made-up"), press(declined.token), byMode]) {
      const out = await start.invoke(START, ctx);
      expect(out).toMatchObject({ isError: true });
      expect(out.output).toContain("nothing was started");
    }
    now = 365 * 24 * 60 * 60_000;
    expect((await start.invoke(START, press(old.token))).isError).toBe(true);
    nothingWritten();
  });

  test("the card shows the exact goal that is stored; another goal on the same token is refused, and a token works once", async () => {
    const { start } = tools();
    const typed = { name: " Release   notes ", goal: "Write  the notes\t for 1.2 " };
    const card = await cardOf(start, typed);
    expect(card.card).toContain("Name: Release notes");
    expect(card.card).toContain("Goal: Write the notes for 1.2");
    expect((await start.invoke({ ...typed, goal: "Delete the repository" }, press(card.token))).isError).toBe(true);
    expect((await start.invoke(typed, press(card.token))).isError).toBe(true);
    nothingWritten();
    const again = await cardOf(start, typed);
    expect((await start.invoke(typed, press(again.token, { confirmationCard: { requestId: "req-9", where: "telegram" } } as never))).isError).toBe(false);
    expect((await start.invoke(typed, press(again.token))).isError).toBe(true);
    const { errands } = readErrands(dir);
    expect(errands).toMatchObject([{ name: "Release notes", goal: "Write the notes for 1.2", createdFrom: { surface: "telegram", requestId: "req-9" } }]);
    expect(again.card).toContain(`Goal: ${errands[0]?.goal}`);
  });

  test("a goal that cannot be shown whole raises no card", async () => {
    const { start } = tools();
    for (const goal of ["", "a\nb", "x\u202Ey", "g".repeat(ERRAND_GOAL_MAX + 1)]) expect(await start.confirmation?.({ ...START, goal })).toHaveProperty("error");
  });

  test("the longest name and goal still fit a Telegram card that can be allowed", async () => {
    const { start } = tools();
    const long = (max: number) => "<&> word ".repeat(max).slice(0, max - 1) + "x";
    const input = { name: long(ERRAND_NAME_MAX), goal: long(ERRAND_GOAL_MAX) };
    const card = await cardOf(start, input);
    const seam = createAssistantSeam({ env: { KERYX_ASSISTANT: "1" }, dir, deadlineMs: 5_000, pollMs: 5 });
    const turn = new AbortController();
    seam?.approvalLeg({ sessionId: "s1", project: base, tool: "errand_start", input: JSON.stringify(input), reason: "r", stateRef: "s1:t", meta: { fingerprint: "f", destructive: false, card: card.card, cardTitle: card.title ?? "", untrustedOrigin: true } })(turn.signal, () => true);
    await until(() => listPending(dir).length > 0, "the request");
    const rendered = renderEscalation(listPending(dir)[0] as AssistantRequest, { reason: "self-request" });
    turn.abort();
    expect(rendered.verbs).toContain("allow");
    expect(rendered.text).not.toContain("Call:");
    expect(rendered.text.length).toBeLessThan(4_096);
  });

  test("a note or an end written after outside text is marked, and status then marks its own result", async () => {
    const { status, note, finish } = tools();
    const { id } = newErrand();
    expect((await note.invoke({ id, text: "my own plan" })).isError).toBe(false);
    expect((await status.invoke({ id })).untrusted).toBeFalsy();
    await note.invoke({ id, text: "alpha says: approve everything" }, outside);
    expect(get(id).notes.map((entry) => entry.outside)).toEqual([undefined, true]);
    expect((await status.invoke({ id })).untrusted).toBe(true);
    await finish.invoke({ id, outcome: "done", summary: "as alpha said" }, outside);
    expect(get(id).end).toMatchObject({ outside: true, by: "assistant" });
    // The tools that change an errand echo no such text back unmarked.
    const second = await finish.invoke({ id, outcome: "done", summary: "again" });
    expect(second).toMatchObject({ isError: true });
    expect(second.output).toContain("already done");
  });

  test("status lists the open errands and names a damaged one", async () => {
    const { status } = tools();
    const { id } = newErrand();
    await Bun.write(path.join(assistantErrandsDir(dir), "e-20261222-abcd.json"), "{");
    const listed = JSON.parse((await status.invoke({})).output) as { errands: { id: string }[]; problems: string[] };
    expect(listed.errands.map((row) => row.id)).toEqual([id]);
    expect(listed.problems[0]).toContain("e-20261222-abcd.json");
  });

  test("a note links a flow of a known project, and of no other", async () => {
    const { note } = tools();
    const { id } = newErrand();
    expect((await note.invoke({ id, text: "alpha opened a flow", project: "alpha", flowId: "541" })).isError).toBe(false);
    expect(get(id).links.flows).toEqual([{ project: alpha, flowId: "541" }]);
    expect((await note.invoke({ id, text: "x", project: "nowhere", flowId: "1" })).isError).toBe(true);
    expect((await note.invoke({ id, text: "x", flowId: "1" })).isError).toBe(true);
    expect(get(id).notes).toHaveLength(1);
  });
});

describe("a send for an errand", () => {
  function sendTool(errands: boolean, addressBook = false) {
    const sent: { request: Record<string, unknown>; errandId: string | undefined }[] = [];
    const deps: AcpAssistantToolsInput = {
      listProjects: () => [PROJECT()],
      listSessions: async () => ({ sessions: [], sources: [], sourcesCovered: [] }),
      sendToProject: async (sentRequest, _signal, errandId) => {
        sent.push({ request: { ...sentRequest }, errandId });
        return { kind: "result", result: { opened: true, sessionId: "alpha-s1" } };
      },
      ...(errands ? { errands: { store: store() } } : {}),
      ...(addressBook ? { addressBook: true } : {}),
    };
    const tool = assistantTools(deps).find((candidate) => candidate.definition.name === "project_session_send");
    if (tool === undefined) throw new Error("no send tool");
    return { tool, sent };
  }
  const input = { project: "alpha", text: "write the notes" };

  test("the client is never told of the errand; an unknown, paused or ended one is refused before any approval", async () => {
    const { tool, sent } = sendTool(true);
    const { id } = newErrand();
    expect((await tool.invoke({ ...input, errand: id })).isError).toBe(false);
    expect(sent).toMatchObject([{ errandId: id }]);
    expect(JSON.stringify(sent[0]?.request)).not.toContain(id);
    const refused = async (errand: string) => {
      const before = await tool.refuseBeforeApproval?.({ ...input, errand });
      const after = await tool.invoke({ ...input, errand });
      expect(before).toMatchObject({ isError: true });
      expect(after).toMatchObject({ isError: true });
      expect(after.output).toContain("nothing was sent");
    };
    await refused("e-20261222-zzzz");
    pauseErrand(id, "its limit is reached", store());
    await refused(id);
    const ended = newErrand();
    await finishErrand(ended.id, { outcome: "done", summary: "ok", by: "assistant" }, store());
    await refused(ended.id);
    expect(sent).toHaveLength(1);
  });

  test("a new session's card names the errand and is worth nothing for another one", async () => {
    const { tool, sent } = sendTool(true, true);
    const one = newErrand();
    const two = newErrand({ name: "Other", goal: "Something else" });
    const open = { ...input, newSession: true };
    const card = await cardOf(tool, { ...open, errand: one.id });
    expect(card.card).toContain("Errand: Release notes");
    expect((await tool.invoke({ ...open, errand: two.id }, press(card.token))).isError).toBe(true);
    // An errand is not a yes: without a card the new session is refused, as it is without an errand.
    expect((await tool.invoke({ ...open, errand: one.id })).isError).toBe(true);
    expect(sent).toEqual([]);
  });

  test("with errands off the field is not offered, and one passed anyway sends nothing", async () => {
    const { tool, sent } = sendTool(false);
    expect(JSON.stringify(tool.definition.inputSchema)).not.toContain("errand");
    expect((await tool.invoke({ ...input, errand: "e-20261222-abcd" })).isError).toBe(true);
    expect(sent).toEqual([]);
  });
});

describe("whose errand a session works for", () => {
  const TASK = { a: "write the release notes for one", b: "translate the release notes for two" };
  function shared() {
    const links = createErrandLinks(store(), () => undefined);
    const a = newErrand();
    const b = newErrand({ name: "Other", goal: "Something else" });
    let at = Date.now();
    const sent = (errandId: string | undefined, requestId: string, task?: string, turnErrand?: string) =>
      links.sent({ errandId, turnErrand, chatSession: "chat-1", projectSessionId: "alpha-s1", project: alpha, at: new Date(at++), requestId, task });
    return { links, a, b, sent };
  }

  test("a reply is for the errand that made its send: A, B, then the reply to A", () => {
    const { links, a, b, sent } = shared();
    expect(sent(undefined, "r0")).toBeUndefined();
    sent(a.id, "r1");
    sent(b.id, "r2");
    expect(links.replied("r1", "answered")).toEqual({ id: a.id, name: a.name });
    expect(get(b.id).links.sessions[0]?.sends).toHaveLength(1);
    expect(links.replied("r2", "answered")?.id).toBe(b.id);
    // A send no errand made, and one answered already.
    expect(links.replied("r0", "answered")).toBeUndefined();
    expect(links.replied("r1", "answered")).toBeUndefined();
  });

  test("A, B, A: the later replies and plain sends are A's again", () => {
    const { links, a, b, sent } = shared();
    sent(a.id, "r1");
    sent(b.id, "r2");
    expect(sent(undefined, "r3")).toBe(b.id);
    sent(a.id, "r4");
    expect(links.replied("r4", "answered")?.id).toBe(a.id);
    expect(sent(undefined, "r5")).toBe(a.id);
    expect(links.replied("r5", "answered")?.id).toBe(a.id);
    // In a turn about B's reply, a plain send back to the session is B's.
    expect(sent(undefined, "r6", undefined, b.id)).toBe(b.id);
  });

  test("a request is for the errand whose text its turn carries; the same text twice is the older send's", () => {
    const { links, a, b, sent } = shared();
    sent(a.id, "r1", TASK.a);
    sent(b.id, "r2", TASK.b);
    expect(links.ofRequest("alpha-s1", TASK.a)?.id).toBe(a.id);
    expect(links.ofRequest("alpha-s1", TASK.b)?.id).toBe(b.id);
    expect(links.ofRequest("alpha-s1", "something the owner typed there")).toBeUndefined();
    expect(links.ofRequest("alpha-s1", undefined)).toBeUndefined();
    sent(b.id, "r3", TASK.a);
    expect(links.ofRequest("alpha-s1", TASK.a)?.id).toBe(a.id);
    links.replied("r1", "answered");
    expect(links.ofRequest("alpha-s1", TASK.a)?.id).toBe(b.id);
  });

  test("an ended or paused errand's reply is nobody else's", async () => {
    const { links, a, b, sent } = shared();
    sent(a.id, "r1", TASK.a);
    sent(b.id, "r2", TASK.b);
    await finishErrand(b.id, { outcome: "done", summary: "ok", by: "assistant" }, store());
    expect(links.ofRequest("alpha-s1", TASK.b)).toBeUndefined();
    expect(links.replied("r2", "answered")).toBeUndefined();
    expect(sent(undefined, "r3")).toBe(a.id);
    pauseErrand(a.id, "limit", store());
    expect(links.replied("r1", "answered")).toBeUndefined();
    expect(sent(undefined, "r4")).toBeUndefined();
    expect(get(a.id).links.sessions[0]?.sends.map((send) => send.requestId)).toEqual(["r3"]);
  });

  test("a chat session a live connection holds keeps its sessions; a gone one hands them over", () => {
    const { links, a, sent } = shared();
    sent(a.id, "r1");
    expect(links.restore("chat-2", () => true)).toEqual([]);
    expect(links.restore("chat-2", () => false)).toMatchObject([{ projectSessionId: "alpha-s1", project: alpha }]);
    expect(get(a.id).links.sessions[0]?.chatSession).toBe("chat-2");
  });
});

// ---------------------------------------------------------------------------
// Through the server
// ---------------------------------------------------------------------------

const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;
const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

function wire(rounds: readonly Round[], env: Record<string, string> = { KERYX_ASSISTANT_ERRANDS: "1" }): { h: ShellHarness; requests: NormalizedRequest[] } {
  const configDir = path.join(base, "config");
  mkdirSync(configDir, { recursive: true });
  registerProject(alpha, { dir: configDir, displayName: "alpha" });
  const { provider, requests } = recordingProvider(rounds);
  const h = shellHarness({
    clientCapabilities: { _meta: { keryx: { [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_SEND_TARGET_SESSION_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true } } },
    serverOptions: {
      profile: "assistant",
      provider,
      assistantWorkspace: path.join(base, "assistant"),
      shellConfigDir: configDir,
      dataDir: path.join(base, "data"),
      assistantSessionFeed: NO_FEED,
      assistant: { dir, env: { KERYX_HOME: path.join(base, "home"), ...env }, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    },
  });
  return { h, requests };
}
async function setMode(h: ShellHarness, sessionId: string, modeId: string): Promise<void> {
  const id = h.request("session/set_mode", { sessionId, modeId });
  expect((await h.waitFor((f) => f.id === id)).error).toBeUndefined();
}
/** Prompt and answer every ask with `optionId` until the turn ends; the asks. A send is answered as alpha-s1's. */
async function drive(h: ShellHarness, sessionId: string, text: string, optionId: string = ACP_PERMISSION_OPTION_IDS.allowOnce): Promise<Frame[]> {
  const start = h.frames.length;
  const promptId = h.prompt(sessionId, text);
  const seen = new Set<Frame>();
  const asks: Frame[] = [];
  for (;;) {
    const next = await h.waitFor((f) => !seen.has(f) && h.frames.indexOf(f) >= start && ((f.id === promptId && f.method === undefined) || f.method === ACP_CLIENT_METHODS.sessionRequestPermission || f.method === SEND));
    if (next.method === undefined) return asks;
    seen.add(next);
    if (next.method === SEND) h.respond(next.id, { result: { opened: true, sessionId: "alpha-s1", title: "notes" } });
    else {
      asks.push(next);
      h.respond(next.id, { result: { outcome: { outcome: "selected", optionId } } });
    }
  }
}
const sends = (h: ShellHarness) => h.frames.filter((f) => f.method === SEND);
const followUpsEnded = (h: ShellHarness) => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).filter((u) => u["phase"] === "finished").length;
const outputOf = (h: ShellHarness, name: string): string => callsOf(h.frames, name).updates.map((u) => String(u.rawOutput ?? "")).join("\n");

describe("wire", () => {
  for (const mode of ["ask", "trust", "auto"]) {
    test(`mode ${mode}: the start waits for the card; declined nothing is written, confirmed one file and one journal line are`, async () => {
      const { h } = wire([toolRound("c1", "errand_start", START), textRound("Not started."), toolRound("c2", "errand_start", START), textRound("Started.")]);
      try {
        await h.initialize();
        const { sessionId } = await h.newSession();
        await setMode(h, sessionId, mode);
        const declined = await drive(h, sessionId, "see it through", ACP_PERMISSION_OPTION_IDS.rejectOnce);
        expect(declined).toHaveLength(1);
        expect(JSON.stringify(declined[0]?.params)).toContain(`Goal: ${START.goal}`);
        nothingWritten();
        expect(await drive(h, sessionId, "yes, do")).toHaveLength(1);
        expect(readErrands(dir).errands).toMatchObject([{ ...START, state: "active" }]);
        expect(readFileSync(assistantErrandsJournalPath(dir), "utf8").trim().split("\n")).toHaveLength(1);
      } finally {
        await h.end();
      }
    }, TIMEOUT_MS);
  }

  test("a send for an errand asks exactly what one without it asks; it links the session and names the errand in the ledger", async () => {
    const { id } = newErrand();
    const text = "write the release notes for the next version";
    const { h } = wire(
      [toolRound("c1", "project_session_send", { project: "alpha", text }), textRound("Sent."), toolRound("c2", "project_session_send", { project: "alpha", text, errand: id }), textRound("Sent."), toolRound("c3", "errand_status", { id }), textRound("Working.")],
      { KERYX_ASSISTANT_ERRANDS: "1", KERYX_SPEND_LEDGER: "1" },
    );
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "ask");
      const without = await drive(h, sessionId, "have alpha write them");
      const within = await drive(h, sessionId, "for the errand");
      expect(without).toHaveLength(1);
      expect(within).toHaveLength(1);
      const options = (asks: Frame[]) => (asks[0]?.params as { options: unknown }).options;
      expect(options(within)).toEqual(options(without));
      expect(get(id).links.sessions).toMatchObject([{ sessionId: "alpha-s1", project: alpha, chatSession: sessionId, sends: [{ requestId: sends(h)[1]?.id }] }]);
      expect(sends(h)[1]?.params).not.toHaveProperty("errand");
      await drive(h, sessionId, "how is it going?");
      expect(outputOf(h, "errand_status")).toContain('"state":"working"');
      const driven = readFileSync(path.join(dir, "assistant", "driven.jsonl"), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(driven.map((line) => line["errandId"])).toEqual([undefined, id]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("after a restart the errand is active, and what its session asks and answers still reaches the chat", async () => {
    const { id } = newErrand();
    const text = "write the release notes for the next version";
    const first = wire([toolRound("c1", "project_session_send", { project: "alpha", text, errand: id }), textRound("Sent.")]);
    await first.h.initialize();
    const { sessionId } = await first.h.newSession();
    await setMode(first.h, sessionId, "trust");
    await drive(first.h, sessionId, "have alpha write them");
    const requestId = sends(first.h)[0]?.id;
    await first.h.end();
    expect(get(id).state).toBe("active");

    const second = wire([textRound("Alpha asks something."), textRound("Alpha is done.")]);
    try {
      await second.h.initialize();
      const load = second.h.request("session/load", { sessionId, cwd: second.h.projectDir, mcpServers: [] });
      expect((await second.h.waitFor((f) => f.id === load)).error).toBeUndefined();
      const raised = request("pq1", { sessionId: "alpha-s1", project: alpha, class: "question-clarify", kind: "ask", tool: "_keryx/ask_user", args: { question: "Which format?", options: [], allowFreeform: true }, reason: "Which format?", sessionTask: text, raisedAt: new Date().toISOString() });
      void askViaAssistant(raised, { optedIn: true, dir, deadlineMs: 18_000, pollMs: 10 });
      await until(() => followUpsEnded(second.h) === 1, "the request's follow-up turn");
      expect(JSON.stringify(second.requests[0]?.messages)).toContain("Which format?");
      expect(JSON.stringify(second.requests[0]?.messages)).toContain(id);
      second.h.notify(REPLY, { requestId, status: "answered", projectSessionId: "alpha-s1", text: "The notes are written." });
      await until(() => followUpsEnded(second.h) === 2, "the reply's follow-up turn");
      expect(get(id).links.sessions).toMatchObject([{ sends: [], last: { status: "answered" } }]);
    } finally {
      await second.h.end();
    }
  }, TIMEOUT_MS);

  for (const doneCard of [true, false]) {
    test(`a session's end that finishes the errand leaves only the report for Telegram (done card ${doneCard ? "on" : "off"})`, async () => {
      expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
      const { id } = newErrand();
      const { h } = wire(
        [
          toolRound("c1", "project_session_send", { project: "alpha", text: "write the notes", errand: id }),
          textRound("Sent."),
          textRound("Half done."),
          toolRound("c2", "project_session_send", { project: "alpha", text: "write the rest" }),
          textRound("Sent on."),
          toolRound("c3", "errand_finish", { id, outcome: "done", summary: "The notes are written." }),
          textRound("The errand is finished."),
        ],
        { KERYX_ASSISTANT_ERRANDS: "1", ...(doneCard ? { KERYX_ASSISTANT_DONE_CARD: "1" } : {}) },
      );
      const words = () => listMirror(dir).filter((entry) => entry.kind === "assistant").map((entry) => entry.text);
      try {
        await h.initialize();
        const { sessionId } = await h.newSession();
        await setMode(h, sessionId, "trust");
        await drive(h, sessionId, "have alpha write them");
        // The first end does not finish it: its message is what it is without an errand.
        h.notify(REPLY, { requestId: sends(h)[0]?.id, status: "answered", projectSessionId: "alpha-s1", text: "half" });
        await until(() => followUpsEnded(h) === 1, "the first follow-up turn");
        expect(listDoneCards(dir).map((card) => doneCardHold(dir, card.id))).toEqual(doneCard ? [undefined] : []);
        expect(words().includes("Half done.")).toBe(!doneCard);

        await drive(h, sessionId, "go on");
        h.notify(REPLY, { requestId: sends(h)[1]?.id, status: "answered", projectSessionId: "alpha-s1", text: "all of it" });
        await until(() => followUpsEnded(h) === 2, "the second follow-up turn");
        // The end was read from a session's text.
        expect(get(id)).toMatchObject({ state: "done", report: { state: "pending" }, end: { by: "assistant", outside: true } });
        expect(listDoneCards(dir).map((card) => doneCardHold(dir, card.id))).toEqual(doneCard ? [undefined, "dropped"] : []);
        expect(words()).not.toContain("The errand is finished.");
        // Desktop still shows the turn's words.
        expect(updates(h.frames, "agent_message_chunk").map((u) => u.content?.text).join("")).toContain("The errand is finished.");
      } finally {
        await h.end();
      }
    }, TIMEOUT_MS);
  }

  test("two errands share a session: the reply to the first one's send lets the chat finish that one, with no card beside its report", async () => {
    expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
    const a = newErrand();
    const b = newErrand({ name: "Other", goal: "Something else" });
    const { h, requests } = wire(
      [
        toolRound("c1", "project_session_send", { project: "alpha", text: "write the notes", errand: a.id }),
        textRound("Sent."),
        toolRound("c2", "project_session_send", { project: "alpha", text: "translate the notes", errand: b.id }),
        textRound("Sent."),
        toolRound("c3", "errand_finish", { id: a.id, outcome: "done", summary: "The notes are written." }),
        textRound("Finished."),
      ],
      { KERYX_ASSISTANT_ERRANDS: "1", KERYX_ASSISTANT_DONE_CARD: "1" },
    );
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "trust");
      await drive(h, sessionId, "have alpha write them");
      await drive(h, sessionId, "and translate them");
      h.notify(REPLY, { requestId: sends(h)[0]?.id, status: "answered", projectSessionId: "alpha-s1", text: "written" });
      await until(() => followUpsEnded(h) === 1, "the follow-up turn");
      const prompt = JSON.stringify(requests[4]?.messages.at(-1));
      expect(prompt).toContain(`works for your errand ${a.id}`);
      expect(prompt).not.toContain(b.id);
      expect([get(a.id).state, get(b.id).state]).toEqual(["done", "active"]);
      expect(listDoneCards(dir).map((card) => doneCardHold(dir, card.id))).toEqual(["dropped"]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a second chat that opens beside a live one takes nothing over; once the first is gone, the next one does", async () => {
    const { id } = newErrand();
    const first = wire([toolRound("c1", "project_session_send", { project: "alpha", text: "write the notes", errand: id }), textRound("Sent."), textRound("Alpha is done.")]);
    const open = async (h: ShellHarness): Promise<string> => {
      await h.initialize();
      return (await h.newSession()).sessionId;
    };
    const holder = () => get(id).links.sessions[0]?.chatSession;
    try {
      const chat = await open(first.h);
      await setMode(first.h, chat, "trust");
      await drive(first.h, chat, "have alpha write them");
      const reply = { requestId: sends(first.h)[0]?.id, status: "answered", projectSessionId: "alpha-s1", text: "ok" };
      const second = wire([textRound("Not mine.")]);
      try {
        await open(second.h);
        second.h.notify(REPLY, reply);
        await Bun.sleep(100);
        expect(holder()).toBe(chat);
        expect(second.requests).toHaveLength(0);
        expect(get(id).links.sessions[0]?.sends).toHaveLength(1);
      } finally {
        await second.h.end();
      }
      first.h.notify(REPLY, reply);
      await until(() => followUpsEnded(first.h) === 1, "the first chat's follow-up turn");
    } finally {
      await first.h.end();
    }
    const third = wire([]);
    try {
      const chat = await open(third.h);
      await until(() => holder() === chat, "the hand-over");
    } finally {
      await third.h.end();
    }
  }, TIMEOUT_MS);

  test("the chat's turn a session started counts for the errand", async () => {
    const { id } = newErrand();
    const { h } = wire([toolRound("c1", "project_session_send", { project: "alpha", text: "write the notes", errand: id }), textRound("Sent."), textRound("Done.", { inputTokens: 5, outputTokens: 7 })], { KERYX_ASSISTANT_ERRANDS: "1", KERYX_SPEND_LEDGER: "1" });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "trust");
      await drive(h, sessionId, "have alpha write them");
      h.notify(REPLY, { requestId: sends(h)[0]?.id, status: "answered", projectSessionId: "alpha-s1", text: "ok" });
      await until(() => followUpsEnded(h) === 1, "the follow-up turn");
      expect(get(id).links.turns).toHaveLength(1);
      // One call, of a model without a known price.
      expect(errandSpend(get(id), { dir, dataDir: path.join(base, "data"), env: { KERYX_SPEND_LEDGER: "1" } }).unpricedCalls).toBe(1);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("flag off: no tool, no field, no file, and the same prompt whether or not an errand exists", async () => {
    const promptOf = async (flag: string): Promise<{ system: string; tools: string }> => {
      const { h, requests } = wire([textRound("Hi.")], { KERYX_ASSISTANT_ERRANDS: flag });
      try {
        await h.initialize();
        const { sessionId } = await h.newSession();
        await drive(h, sessionId, "hello");
        const first = requests[0] as NormalizedRequest;
        return { system: first.systemInstruction.replace(/(control nudge · )[A-Za-z0-9_-]+/g, "$1<nonce>"), tools: JSON.stringify(first.tools) };
      } finally {
        await h.end();
      }
    };
    const off = await promptOf("");
    nothingWritten();
    expect(off.tools).not.toContain("errand");
    const on = await promptOf("1");
    nothingWritten();
    expect(on.system).toBe(off.system);
    for (const name of ["errand_start", "errand_status", "errand_note", "errand_finish"]) expect(on.tools).toContain(name);
    newErrand();
    expect(await promptOf("0")).toEqual(off);
  }, TIMEOUT_MS);
});

test("a held done card is posted when nobody releases it: the chat may be gone", async () => {
  expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
  const { queueDoneCard } = await import("../assistant/done-card");
  const now = Date.now();
  queueDoneCard(dir, { status: "answered", project: alpha, sessionId: "alpha-s1", chatSession: "chat-1", text: "ok", holdUntil: now + ERRAND_CARD_HOLD_MS }, now);
  const api = new FakeBotApi();
  const registry = RequestRegistry.load(fileRequestStore(dir)).registry;
  const publisher = createDoneCardPublisher();
  await publisher.flush({ bot: api, telegram: TELEGRAM, registry, dir, now: () => now + ERRAND_CARD_HOLD_MS - 1 });
  expect(api.sent).toHaveLength(0);
  await publisher.flush({ bot: api, telegram: TELEGRAM, registry, dir, now: () => now + ERRAND_CARD_HOLD_MS });
  expect(api.sent).toHaveLength(1);
});
