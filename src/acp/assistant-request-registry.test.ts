// The assistant chat's own `ask_user` through the request registry (assistant v2 P2 slice 1, ADR-0001), on the wire:
//
//   - flag on: the Desktop answer is one `answered` transition, journaled, and reaches the client as `_keryx/request`;
//   - flag on: the permission wait running out is one `withdrawn` transition; the client hears ACP's cancel and the
//     registry event, not the v1 `_keryx/telegram/decision`; a late answer is refused with the state and the place;
//   - flag on: a chat question left open by a process that ended is expired at start;
//   - flag off: no registry update and no journal, the v1 close as before.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantRequestsJournalPath } from "../assistant/paths";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { registerProject } from "../lib/project-registry";
import { fileRequestStore, memoryRequestStore, RequestRegistry } from "../assistant/request-registry";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import { ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE, KERYX_REQUEST_UPDATE, type AcpSessionUpdate } from "./protocol";
import { ClientRequestBridge, ownerProcessAlive, requestRegistryEnabled, startClientRequestBridge } from "./request-registry";
import { recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;
const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

const cleanup: string[] = [];
afterEach(() => {
  removeFixtureFiles();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

function harnessFor(rounds: readonly Round[], options: { registry: boolean; permissionWaitMs?: number; dir?: string }) {
  const base = tempDir("keryx-request-registry-");
  const configDir = path.join(base, "config");
  const alpha = path.join(base, "alpha");
  mkdirSync(configDir);
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  expect(registerProject(alpha, { dir: configDir, displayName: "alpha" }).ok).toBe(true);
  const assistantDir = options.dir ?? path.join(base, "assistant-home");
  const recorded = recordingProvider(rounds);
  const h = shellHarness({
    rounds,
    clientCapabilities: {
      _meta: { keryx: { [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true, askUser: true } },
    },
    serverOptions: {
      profile: "assistant",
      provider: recorded.provider,
      assistantWorkspace: path.join(base, "ws", "assistant"),
      shellConfigDir: configDir,
      assistantSessionFeed: NO_FEED,
      assistant: {
        env: { KERYX_REQUEST_REGISTRY: options.registry ? "1" : "0" },
        dir: assistantDir,
        relayAvailable: () => false,
        followUpGraceMs: 0,
        ...(options.permissionWaitMs !== undefined ? { permissionWaitMs: options.permissionWaitMs } : {}),
      },
    },
  });
  return { h, assistantDir };
}

const registryUpdates = (h: ShellHarness) => updates(h.frames, KERYX_REQUEST_UPDATE);
const notesOf = (h: ShellHarness): string => updates(h.frames, "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
const withdrawn = (h: ShellHarness, id: unknown): boolean =>
  h.frames.some((f) => f.method === "$/cancel_request" && (f.params as { requestId?: unknown } | undefined)?.requestId === id);
const journal = (dir: string) => RequestRegistry.load(fileRequestStore(dir)).registry;

const ASK = toolRound("q1", "ask_user", { question: "Which format?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] });

describe("flag on: the chat's ask_user settles through the registry", () => {
  test("open → answered in Desktop: one journaled transition, one `_keryx/request` update, no v1 close", async () => {
    const { h, assistantDir } = harnessFor([ASK, textRound("ok")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "ask me");
      const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
      const open = journal(assistantDir).list();
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ state: "open", kind: "question", source: { kind: "assistant-chat", sessionId, clientRequestId: ask.id }, question: { text: "Which format?" } });

      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["A"] } });
      await h.waitFor((f) => f.id === turn);
      const [update] = registryUpdates(h);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(update).toMatchObject({ requestId: ask.id, request: { id: open[0]!.id, kind: "question", state: "answered", settled: { to: "answered", by: "owner", where: "desktop" } } });
      const settled = journal(assistantDir).get(open[0]!.id)!;
      expect(settled.state).toBe("answered");
      expect(settled.history.map((e) => e.to)).toEqual(["open", "answered"]);
      expect(updates(h.frames, "_keryx/telegram/decision")).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("open → expired on the wait: the card closes from the registry event; a late answer is refused naming the state and place", async () => {
    const { h, assistantDir } = harnessFor(
      [
        toolRound("c1", "project_session_send", { project: "alpha", text: "run the tests" }),
        textRound("Sent."),
        toolRound("q1", "ask_user", { question: "Push the fix to main?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }),
        textRound("No answer came."),
      ],
      { registry: true, permissionWaitMs: 150 },
    );
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const trust = h.request("session/set_mode", { sessionId, modeId: "trust" });
      await h.waitFor((f) => f.id === trust);
      const start = h.frames.length;
      const first = h.prompt(sessionId, "run alpha's tests");
      const send = await h.waitFor((f) => f.method === SEND && h.frames.indexOf(f) >= start);
      h.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
      await h.waitFor((f) => f.id === first);
      h.notify(REPLY, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "Tests pass." });
      const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
      await h.waitFor(() => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((u) => u["phase"] === "finished"));

      expect(notesOf(h)).toContain('The question "Push the fix to main?" was not answered within 1 s, so it was declined.');
      expect(withdrawn(h, ask.id)).toBe(true);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { state: "expired", settled: { to: "expired", by: "keryx", where: "deadline", reason: "the question wait timed out" } } });
      // The registry event replaces the v1 surface close for this request.
      expect(updates(h.frames, "_keryx/telegram/decision")).toEqual([]);

      // Desktop's answer crossed the withdrawal: refused by the registry, told in the chat, never handed to the tool.
      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["Yes"] } });
      await h.waitFor(() => notesOf(h).includes("is no longer open"));
      expect(notesOf(h)).toContain('The question "Push the fix to main?" is no longer open: it was expired in deadline by keryx at ');
      expect(notesOf(h)).toContain("(the question wait timed out). The late answer was not delivered.");
      const [record] = journal(assistantDir).list();
      expect(record?.state).toBe("expired");
      expect(record?.history.map((e) => e.to)).toEqual(["open", "expired"]);
      expect(registryUpdates(h)).toHaveLength(1);
      // A Desktop decline crossing the withdrawal is no answer: nothing more is said.
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a chat question a process that ended left open is expired when the server starts", async () => {
    const dir = tempDir("keryx-request-registry-home-");
    const stale = RequestRegistry.load(fileRequestStore(dir), { owner: "999999999/gone" }).registry;
    const orphan = stale.open({ source: { kind: "assistant-chat", sessionId: "old", clientRequestId: "acp-agent-1" }, kind: "question", question: { text: "Old?", options: [] } });
    const { h } = harnessFor([textRound("hi")], { registry: true, dir });
    try {
      await h.initialize();
      const record = journal(dir).get(orphan.id)!;
      expect(record.state).toBe("expired");
      expect(record.history.at(-1)).toMatchObject({ by: "keryx", where: "restart" });
      // Nothing is sent for a session this process never had.
      expect(registryUpdates(h)).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("flag off: v1 unchanged", () => {
  test("the Desktop answer and the turn behave as before: no registry update, no journal", async () => {
    const { h, assistantDir } = harnessFor([ASK, textRound("ok")], { registry: false });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "ask me");
      const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["A"] } });
      await h.waitFor((f) => f.id === turn);
      expect(registryUpdates(h)).toEqual([]);
      expect(existsSync(assistantRequestsJournalPath(assistantDir))).toBe(false);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("the bridge", () => {
  const request = { question: "Go?", options: [{ id: "y", label: "Yes", description: "" }, { id: "n", label: "No", description: "" }] } as never;

  function bridge() {
    const sent: { sessionId: string; update: AcpSessionUpdate }[] = [];
    const refused: string[] = [];
    const b = startClientRequestBridge({ store: memoryRequestStore(), sendUpdate: (sessionId, update) => sent.push({ sessionId, update }), refused: (_s, m) => refused.push(m), logError: () => undefined });
    return { b, sent, refused };
  }

  test("the registry is on unless the switch is exactly 0", () => {
    expect(requestRegistryEnabled({ KERYX_REQUEST_REGISTRY: "1" })).toBe(true);
    expect(requestRegistryEnabled({ KERYX_REQUEST_REGISTRY: " 1 " })).toBe(true);
    expect(requestRegistryEnabled({ KERYX_REQUEST_REGISTRY: "0" })).toBe(false);
    expect(requestRegistryEnabled({ KERYX_REQUEST_REGISTRY: " 0 " })).toBe(false);
    expect(requestRegistryEnabled({ KERYX_REQUEST_REGISTRY: "true" })).toBe(true);
    expect(requestRegistryEnabled({})).toBe(true);
  });

  test("each client outcome is one transition; a settled request is no longer tracked", () => {
    const { b, sent } = bridge();
    b.opened("s", "r1", request);
    b.opened("s", "r2", request);
    b.opened("s", "r3", request);
    b.opened("s", "r4", request);
    b.settleFromOutcome("r1", { kind: "result", result: { outcome: "answered", answers: ["Yes"] } });
    b.settleFromOutcome("r2", { kind: "result", result: { outcome: "cancelled" } });
    b.settleFromOutcome("r3", { kind: "error", error: { code: -32601, message: "no" } });
    b.settleFromOutcome("r4", { kind: "closed", reason: "the turn was cancelled" });
    b.settleFromOutcome("r4", { kind: "closed", reason: "again" });
    expect(sent.map((s) => [s.update.sessionUpdate === KERYX_REQUEST_UPDATE ? s.update.requestId : "", s.update.sessionUpdate === KERYX_REQUEST_UPDATE ? s.update.request.settled?.where : ""])).toEqual([
      ["r1", "desktop"], ["r2", "desktop"], ["r3", "desktop"], ["r4", "keryx"],
    ]);
    expect(b.registry.list().map((r) => r.state)).toEqual(["answered", "withdrawn", "withdrawn", "withdrawn"]);
    expect(["r1", "r2", "r3", "r4"].some((id) => b.tracks(id))).toBe(false);
  });

  test("a late real answer is refused with the registry's text; a late decline is not reported", () => {
    const { b, refused } = bridge();
    b.opened("s", "r1", request);
    const late = b.lateAnswer("r1")!;
    expect(b.settle("r1", "withdrawn", { by: "keryx", where: "keryx", reason: "timed out" })).toBe(true);
    late({ kind: "result", result: { outcome: "cancelled" } });
    expect(refused).toEqual([]);
    late({ kind: "result", result: { outcome: "answered", answers: ["Yes"] } });
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain('The question "Go?" is no longer open: it was withdrawn in keryx by keryx');
    expect(b.lateAnswer("unknown")).toBeUndefined();
  });

  test("records of another owner (a reload) are not announced; dispose stops announcing", () => {
    const sent: unknown[] = [];
    const store = memoryRequestStore();
    const other = RequestRegistry.load(store, { owner: `${process.pid}/other` }).registry;
    const theirs = other.open({ source: { kind: "assistant-chat", sessionId: "s", clientRequestId: "x" }, kind: "question" });
    const b = startClientRequestBridge({ store, sendUpdate: (_s, u) => sent.push(u), refused: () => undefined, logError: () => undefined });
    b.registry.settle(theirs.id, "answered", { by: "owner", where: "telegram" });
    expect(sent).toEqual([]);
    b.opened("s", "r1", request);
    b.dispose();
    b.registry.settle(b.registry.list({ state: "open" })[0]!.id, "answered", { by: "owner", where: "desktop" });
    expect(sent).toEqual([]);
    expect(b).toBeInstanceOf(ClientRequestBridge);
  });

  test("a record another process settles (read from the shared journal) withdraws the client request it raised here and closes the card", () => {
    const store = memoryRequestStore();
    const sent: AcpSessionUpdate[] = [];
    const refused: string[] = [];
    const withdrawn: { id: string; reason: string; late: boolean }[] = [];
    const b = startClientRequestBridge({
      store,
      sendUpdate: (_s, u) => sent.push(u),
      refused: (_s, m) => refused.push(m),
      withdraw: (id, reason, late) => {
        withdrawn.push({ id, reason, late: late !== undefined });
        late?.({ kind: "result", result: { outcome: "answered", answers: ["Yes"] } });
        return true;
      },
      logError: () => undefined,
    });
    b.opened("s", "r1", request);
    const recordId = b.recordIdOf("r1")!;
    // Another process (the service, a daemon) loaded the same journal and settles the record there.
    const elsewhere = RequestRegistry.load(store, { owner: "999999/elsewhere" }).registry;
    expect(elsewhere.settle(recordId, "answered", { by: "owner", where: "telegram", reason: "pressed in Telegram" }).ok).toBe(true);
    expect(withdrawn).toEqual([{ id: "r1", reason: "pressed in Telegram", late: true }]);
    expect(b.tracks("r1")).toBe(false);
    expect(sent).toEqual([{ sessionUpdate: KERYX_REQUEST_UPDATE, requestId: "r1", request: expect.objectContaining({ state: "answered", settled: expect.objectContaining({ where: "telegram" }) }) }]);
    // A Desktop answer crossing the withdrawal is refused with the record's state and place; it changes nothing.
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain("it was answered in telegram by owner");
    expect(b.close("r1", "withdrawn", { by: "keryx", where: "keryx" }, "late")).toBe(false);
    b.dispose();
  });

  test("a Desktop allow the registry refuses (another process recorded a deny first) comes back closed, so the call is denied", () => {
    const store = memoryRequestStore();
    const refused: string[] = [];
    const b = startClientRequestBridge({ store, sourceKind: "project-session", sendUpdate: () => undefined, refused: (_s, m) => refused.push(m), logError: () => undefined });
    b.openedPermission("s", "p1", "git push", undefined, [{ optionId: "allow", kind: "allow_once" }, { optionId: "reject", kind: "reject_once" }]);
    const recordId = b.recordIdOf("p1")!;
    // Another process (a second writer, P5) denied it; its line is in the journal and this bridge has not read it yet.
    store.lines.push(JSON.stringify({ v: 1, type: "settle", id: recordId, entry: { to: "answered", by: "owner", where: "telegram", at: "2026-12-22T10:00:00.000Z", decision: "deny" }, n: "other" }));
    const allow = { kind: "result", result: { outcome: { outcome: "selected", optionId: "allow" } } } as const;
    const outcome = b.settleFromOutcome("p1", allow);
    expect(outcome.kind).toBe("closed");
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain("it was answered in telegram by owner");
    expect(b.registry.get(recordId)?.history.at(-1)?.decision).toBe("deny");
    // Nothing tracked any more: an outcome for it passes through unchanged.
    expect(b.settleFromOutcome("p1", allow)).toEqual(allow);
    b.dispose();
  });

  test("a data folder where the journal cannot be created does not stop the connection (every ACP profile starts the bridge)", () => {
    const dir = tempDir("keryx-request-registry-ro-");
    writeFileSync(path.join(dir, "assistant"), "");
    const errors: string[] = [];
    let b: ClientRequestBridge | undefined;
    expect(() => {
      b = startClientRequestBridge({ dir, sendUpdate: () => undefined, refused: () => undefined, logError: (m) => errors.push(m) });
    }).not.toThrow();
    b?.dispose();
    expect(errors.some((m) => m.includes("checked every"))).toBe(true);
  });

  test("close withdraws the client request first; a request no longer pending is left to its outcome", () => {
    const withdrawable = new Set(["r1"]);
    const sent: AcpSessionUpdate[] = [];
    const b = startClientRequestBridge({ store: memoryRequestStore(), sendUpdate: (_s, u) => sent.push(u), refused: () => undefined, withdraw: (id) => withdrawable.delete(id), logError: () => undefined });
    b.opened("s", "r1", request);
    b.opened("s", "r2", request);
    expect(b.close("r1", "expired", { by: "keryx", where: "deadline", reason: "the question wait timed out" }, "the question wait timed out")).toBe(true);
    // r2's answer is already on its way: nothing is recorded here, the outcome records it.
    expect(b.close("r2", "withdrawn", { by: "keryx", where: "keryx" }, "cancelled")).toBe(false);
    expect(b.tracks("r2")).toBe(true);
    b.settleFromOutcome("r2", { kind: "result", result: { outcome: "answered", answers: ["No"] } });
    expect(sent.map((u) => (u.sessionUpdate === KERYX_REQUEST_UPDATE ? [u.requestId, u.request.state] : []))).toEqual([["r1", "expired"], ["r2", "answered"]]);
    b.dispose();
  });

  test("permission requests: a selected option (allow or reject) is an answer, `cancelled` is not; a late allow is refused", () => {
    const sent: AcpSessionUpdate[] = [];
    const refused: string[] = [];
    const b = startClientRequestBridge({ store: memoryRequestStore(), sourceKind: "project-session", sendUpdate: (_s, u) => sent.push(u), refused: (_s, m) => refused.push(m), logError: () => undefined });
    b.openedPermission("s", "p1", "shell_exec", "/work/alpha");
    b.openedPermission("s", "p2", "shell_exec");
    b.openedPermission("s", "p3", "write_file");
    b.settleFromOutcome("p1", { kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    b.settleFromOutcome("p2", { kind: "result", result: { outcome: { outcome: "cancelled" } } });
    const late = b.lateAnswer("p3")!;
    b.settle("p3", "withdrawn", { by: "keryx", where: "keryx", reason: "the turn was cancelled" });
    late({ kind: "result", result: { outcome: { outcome: "cancelled" } } });
    expect(refused).toEqual([]);
    late({ kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
    expect(refused).toEqual([expect.stringContaining('The request "write_file" is no longer open: it was withdrawn in keryx by keryx')]);
    const records = b.registry.list();
    expect(records.map((r) => [r.kind, r.source.kind, r.state])).toEqual([["permission", "project-session", "answered"], ["permission", "project-session", "withdrawn"], ["permission", "project-session", "withdrawn"]]);
    expect(records[0]?.source.project).toBe("/work/alpha");
    expect(sent).toHaveLength(3);
  });

  test("slice 5: a permission answer is recorded with what its option decided, from Desktop or from a remote answer", () => {
    const sent: AcpSessionUpdate[] = [];
    const b = startClientRequestBridge({ store: memoryRequestStore(), sourceKind: "project-session", sendUpdate: (_s, u) => sent.push(u), refused: () => undefined, logError: () => undefined });
    const options = [
      { optionId: "allow_once", kind: "allow_once" as const },
      { optionId: "always", kind: "allow_always" as const },
      { optionId: "reject_once", kind: "reject_once" as const },
    ];
    b.openedPermission("s", "p1", "shell_exec", undefined, options);
    b.openedPermission("s", "p2", "shell_exec", undefined, options);
    b.openedPermission("s", "p3", "shell_exec", undefined, options);
    b.openedPermission("s", "p4", "shell_exec", undefined, options);
    b.openedPermission("s", "p5", "shell_exec");
    b.settleFromOutcome("p1", { kind: "result", result: { outcome: { outcome: "selected", optionId: "always" } } });
    b.settleFromOutcome("p2", { kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    // A remote answer (Telegram, the Hub) names the option it picked; the bridge turns it into the decision.
    b.settle("p3", "answered", { by: "owner", where: "telegram", optionId: "reject_once" });
    // An unused Desktop answer is not an answer: no decision is recorded on its withdrawal.
    b.settleFromOutcome("p4", { kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } }, { by: "keryx", where: "session", reason: "not used" });
    // No options were given (an older caller): still answered, with no decision.
    b.settleFromOutcome("p5", { kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
    expect(b.registry.list().map((r) => [r.state, r.history.at(-1)?.where, r.history.at(-1)?.decision])).toEqual([
      ["answered", "desktop", "allow"],
      ["answered", "desktop", "deny"],
      ["answered", "telegram", "deny"],
      ["withdrawn", "session", undefined],
      ["answered", "desktop", undefined],
    ]);
    expect(sent[0]).toMatchObject({ sessionUpdate: KERYX_REQUEST_UPDATE, requestId: "p1", request: { state: "answered", settled: { decision: "allow" } } });
  });

  test("slice 5: `states` answers this process's records of one session by client request id, open ones too", () => {
    const store = memoryRequestStore();
    // An earlier process used the same client request id: that is another request and is never answered for.
    RequestRegistry.load(store, { owner: `${process.pid}/earlier` }).registry.open({ source: { kind: "project-session", sessionId: "s", clientRequestId: "p1" }, kind: "permission" });
    const b = startClientRequestBridge({ store, sourceKind: "project-session", sendUpdate: () => undefined, refused: () => undefined, logError: () => undefined });
    b.openedPermission("s", "p1", "shell_exec", undefined, [{ optionId: "allow_once", kind: "allow_once" }]);
    b.openedPermission("s", "p2", "write_file");
    b.openedPermission("other", "p3", "write_file");
    b.settleFromOutcome("p1", { kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
    const answer = b.states("s", ["p1", "p2", "p3", "nope"]);
    expect(answer.map((entry) => [entry.requestId, entry.request.state, entry.request.settled?.where, entry.request.settled?.decision])).toEqual([
      ["p1", "answered", "desktop", "allow"],
      ["p2", "open", undefined, undefined],
    ]);
    expect(answer[1]?.request.settled).toBeUndefined();
    expect(b.states("s", [])).toEqual([]);
  });

  test("a project-session bridge expires a dead process's chat and project requests alike, and announces only its own kind", () => {
    const store = memoryRequestStore();
    const dead = RequestRegistry.load(store, { owner: "999999999/gone" }).registry;
    dead.open({ source: { kind: "assistant-chat", sessionId: "c", clientRequestId: "a" }, kind: "question" });
    dead.open({ source: { kind: "project-session", sessionId: "p", clientRequestId: "b" }, kind: "permission" });
    dead.open({ source: { kind: "relay", sessionId: "r" }, kind: "question" });
    const sent: unknown[] = [];
    const b = startClientRequestBridge({ store, sourceKind: "project-session", sendUpdate: (_s, u) => sent.push(u), refused: () => undefined, logError: () => undefined });
    expect(b.registry.list().map((r) => [r.source.kind, r.state])).toEqual([["assistant-chat", "expired"], ["project-session", "expired"], ["relay", "open"]]);
    b.opened("s", "q1", request);
    b.settle("q1", "answered", { by: "owner", where: "desktop" });
    expect(sent).toHaveLength(1);
  });

  test("ownerProcessAlive: this process is alive, a nonsense owner is not", () => {
    expect(ownerProcessAlive(`${process.pid}/x`)).toBe(true);
    expect(ownerProcessAlive("garbage")).toBe(false);
    expect(ownerProcessAlive("999999999/x")).toBe(false);
  });
});
