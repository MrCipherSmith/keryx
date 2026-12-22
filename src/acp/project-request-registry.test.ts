// A project session's `ask_user` and `session/request_permission` through the request registry (assistant v2 P2
// slice 2, ADR-0001), on the wire of the `shell` profile (a project session in Keryx Desktop):
//
//   - flag on: the Desktop answer is one `answered` transition, journaled as a `project-session` record naming the
//     project, and reaches the client as one `_keryx/request` update; no v1 `_keryx/telegram/decision`;
//   - flag on: the turn cancelled is one `withdrawn` transition; the client hears ACP's `$/cancel_request` and the
//     registry event; an answer that crosses the withdrawal is refused naming the state and the place;
//   - flag on: a project-session request a process that ended left open is expired at start;
//   - flag off: no registry update, no journal, as before.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantRequestsJournalPath } from "../assistant/paths";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import { ACP_CLIENT_METHODS, KERYX_REQUEST_UPDATE, KERYX_REQUESTS_METHOD } from "./protocol";
import { removeFixtureFiles, shellHarness, textRound, toolRound, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const ASK_USER = "_keryx/ask_user";
const PERMISSION = ACP_CLIENT_METHODS.sessionRequestPermission;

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

function harnessFor(rounds: readonly Round[], options: { registry: boolean; dir?: string; noAssistantLeg?: boolean }) {
  const dir = options.dir ?? path.join(tempDir("keryx-project-registry-"), "home");
  mkdirSync(dir, { recursive: true });
  const h = shellHarness({
    rounds,
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    serverOptions: {
      // `KERYX_ASSISTANT=0`: no assistant leg, so a permission ask takes the plain (unraced) path.
      assistant: { env: { KERYX_REQUEST_REGISTRY: options.registry ? "1" : "0", ...(options.noAssistantLeg === true ? { KERYX_ASSISTANT: "0" } : {}) }, dir, relayAvailable: () => false },
    },
  });
  return { h, dir };
}

const registryUpdates = (h: ShellHarness) => updates(h.frames, KERYX_REQUEST_UPDATE);
const notesOf = (h: ShellHarness): string => updates(h.frames, "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
const cancelRequests = (h: ShellHarness, id: unknown): number =>
  h.frames.filter((f) => f.method === "$/cancel_request" && (f.params as { requestId?: unknown } | undefined)?.requestId === id).length;
const journal = (dir: string) => RequestRegistry.load(fileRequestStore(dir)).registry;
const cancel = (h: ShellHarness, sessionId: string): void => h.notify("session/cancel", { sessionId });

const ASK = toolRound("q1", "ask_user", { question: "Which branch?", options: [{ id: "main", label: "main" }, { id: "dev", label: "dev" }] });
const SHELL = toolRound("x1", "shell_exec", { command: "echo registry" });
const selected = (optionId: string) => ({ result: { outcome: { outcome: "selected", optionId } } });

describe("flag on: a project session's ask_user settles through the registry", () => {
  test("open → answered in Desktop: one journaled project-session transition, one `_keryx/request` update, no v1 close", async () => {
    const { h, dir } = harnessFor([ASK, textRound("ok")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "ask me");
      const ask = await h.waitFor((f) => f.method === ASK_USER);
      const [open] = journal(dir).list();
      expect(open).toMatchObject({ state: "open", kind: "question", source: { kind: "project-session", sessionId, clientRequestId: ask.id }, question: { text: "Which branch?" } });
      expect(open?.source.project).toBeString();
      expect(open?.history[0]).toMatchObject({ to: "open", by: "keryx", where: "project-session" });

      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["main"] } });
      await h.waitFor((f) => f.id === turn);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { id: open!.id, kind: "question", state: "answered", settled: { to: "answered", by: "owner", where: "desktop" } } });
      expect(journal(dir).get(open!.id)?.history.map((e) => e.to)).toEqual(["open", "answered"]);
      expect(updates(h.frames, "_keryx/telegram/decision")).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("open → withdrawn on the turn's cancel: ACP's cancel and one registry event; a crossing answer is refused", async () => {
    const { h, dir } = harnessFor([ASK, textRound("ok")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "ask me");
      const ask = await h.waitFor((f) => f.method === ASK_USER);
      cancel(h, sessionId);
      await h.waitFor((f) => f.id === turn);
      expect(cancelRequests(h, ask.id)).toBe(1);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { kind: "question", state: "withdrawn", settled: { by: "keryx", where: "keryx", reason: "the turn was cancelled" } } });

      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["main"] } });
      await h.waitFor(() => notesOf(h).includes("is no longer open"));
      expect(notesOf(h)).toContain('The question "Which branch?" is no longer open: it was withdrawn in keryx by keryx at ');
      expect(notesOf(h)).toContain("(the turn was cancelled). The late answer was not delivered.");
      const [record] = journal(dir).list();
      expect(record?.history.map((e) => e.to)).toEqual(["open", "withdrawn"]);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(updates(h.frames, "_keryx/telegram/decision")).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("slice 5: `_keryx/requests` tells a reattached view what became of its requests", () => {
  test("registry on: each named request's state on the session, this process's only; bad params are refused", async () => {
    const { h, dir } = harnessFor([SHELL, textRound("done")], { registry: true });
    try {
      // A request id an earlier process used: the same client id, another request, never answered for.
      RequestRegistry.load(fileRequestStore(dir), { owner: `${process.pid}/earlier` }).registry.open({ source: { kind: "project-session", sessionId: "s-old", clientRequestId: "acp-agent-1" }, kind: "permission" });
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "run it");
      const ask = await h.waitFor((f) => f.method === PERMISSION);
      const stillOpen = h.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: [ask.id, "acp-agent-1", "nope"] });
      expect((await h.waitFor((f) => f.id === stillOpen)).result).toEqual({
        requests: [{ requestId: ask.id, request: { id: expect.any(String), kind: "permission", state: "open" } }],
      });

      h.respond(ask.id as string, selected("allow_once"));
      await h.waitFor((f) => f.id === turn);
      const settled = h.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: [ask.id] });
      expect((await h.waitFor((f) => f.id === settled)).result).toMatchObject({
        requests: [{ requestId: ask.id, request: { state: "answered", settled: { to: "answered", by: "owner", where: "desktop", decision: "allow" } } }],
      });
      // Another session's view learns nothing of this one's requests.
      const other = h.request(KERYX_REQUESTS_METHOD, { sessionId: "s-other", requestIds: [ask.id] });
      expect((await h.waitFor((f) => f.id === other)).result).toEqual({ requests: [] });

      const bad = h.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: "acp-agent-1" });
      expect((await h.waitFor((f) => f.id === bad)).error).toMatchObject({ code: -32602 });
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("registry off: the method is not served, so a client goes by the live updates as before", async () => {
    const { h } = harnessFor([textRound("ok")], { registry: false });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const query = h.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: ["acp-agent-1"] });
      expect((await h.waitFor((f) => f.id === query)).error).toMatchObject({ code: -32601 });
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("flag on: a project session's permission request settles through the registry", () => {
  test("open → answered (a reject is an answer too): one journaled permission transition, one update", async () => {
    const { h, dir } = harnessFor([SHELL, textRound("done")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "run it");
      const ask = await h.waitFor((f) => f.method === PERMISSION);
      const [open] = journal(dir).list();
      expect(open).toMatchObject({ state: "open", kind: "permission", source: { kind: "project-session", sessionId, clientRequestId: ask.id } });
      expect(open?.permission?.title).toBeString();

      h.respond(ask.id as string, selected("reject_once"));
      await h.waitFor((f) => f.id === turn);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { kind: "permission", state: "answered", settled: { by: "owner", where: "desktop" } } });
      expect(journal(dir).get(open!.id)?.history.map((e) => e.to)).toEqual(["open", "answered"]);
      expect(updates(h.frames, "_keryx/telegram/decision")).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("open → withdrawn on the turn's cancel; a crossing allow is refused and never runs the call", async () => {
    const { h, dir } = harnessFor([SHELL, textRound("done")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "run it");
      const ask = await h.waitFor((f) => f.method === PERMISSION);
      cancel(h, sessionId);
      await h.waitFor((f) => f.id === turn);
      expect(cancelRequests(h, ask.id)).toBe(1);
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { kind: "permission", state: "withdrawn", settled: { by: "keryx", reason: "the turn was cancelled" } } });

      // A decline crossing the withdrawal is no answer: nothing is said.
      h.respond(ask.id as string, { result: { outcome: { outcome: "cancelled" } } });
      const before = notesOf(h);
      await Bun.sleep(20);
      expect(notesOf(h)).toBe(before);
      expect(journal(dir).list()[0]?.history.map((e) => e.to)).toEqual(["open", "withdrawn"]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a crossing allow after the cancel is refused naming the state and the place", async () => {
    const { h, dir } = harnessFor([SHELL, textRound("done")], { registry: true });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "run it");
      const ask = await h.waitFor((f) => f.method === PERMISSION);
      cancel(h, sessionId);
      await h.waitFor((f) => f.id === turn);
      h.respond(ask.id as string, selected("allow_once"));
      await h.waitFor(() => notesOf(h).includes("is no longer open"));
      expect(notesOf(h)).toMatch(/The request ".+" is no longer open: it was withdrawn in keryx by keryx at .+\(the turn was cancelled\)\. The late answer was not delivered\./);
      const [record] = journal(dir).list();
      expect(record?.state).toBe("withdrawn");
      expect(registryUpdates(h)).toHaveLength(1);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)("the plain (unraced) ask: an allow the record refuses (its journal cannot be read) is denied, the call never runs (review r2)", async () => {
    const counted = toolRound("x1", "shell_exec", { command: "echo ran >> runs.log" });
    const { h, dir } = harnessFor([counted, textRound("done")], { registry: true, noAssistantLeg: true });
    const file = assistantRequestsJournalPath(dir);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "run it");
      const ask = await h.waitFor((f) => f.method === PERMISSION);
      chmodSync(file, 0o000);
      h.respond(ask.id as string, selected("allow_once"));
      await h.waitFor((f) => f.id === turn);
      expect(existsSync(path.join(h.projectDir, "runs.log"))).toBe(false);
      expect(notesOf(h)).toContain(file);
    } finally {
      chmodSync(file, 0o600);
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a project-session request a process that ended left open is expired when the server starts", async () => {
    const dir = tempDir("keryx-project-registry-home-");
    const stale = RequestRegistry.load(fileRequestStore(dir), { owner: "999999999/gone" }).registry;
    const orphan = stale.open({ source: { kind: "project-session", sessionId: "old", clientRequestId: "acp-agent-1" }, kind: "permission", permission: { title: "shell_exec" } });
    const { h } = harnessFor([textRound("hi")], { registry: true, dir });
    try {
      await h.initialize();
      const record = journal(dir).get(orphan.id)!;
      expect(record.state).toBe("expired");
      expect(record.history.at(-1)).toMatchObject({ by: "keryx", where: "restart" });
      expect(registryUpdates(h)).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("flag off: v1 unchanged in the shell profile", () => {
  test("ask_user and a permission ask: no registry update, no journal", async () => {
    const { h, dir } = harnessFor([ASK, SHELL, textRound("done")], { registry: false });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const turn = h.prompt(sessionId, "go");
      const ask = await h.waitFor((f) => f.method === ASK_USER);
      h.respond(ask.id as string, { result: { outcome: "answered", answers: ["main"] } });
      await h.waitFor((f) => f.method === PERMISSION);
      cancel(h, sessionId);
      await h.waitFor((f) => f.id === turn);
      expect(registryUpdates(h)).toEqual([]);
      expect(existsSync(assistantRequestsJournalPath(dir))).toBe(false);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});
