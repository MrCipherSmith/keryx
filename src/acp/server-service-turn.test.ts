// The server side of the assistant service's unwatched mark (ADR-0002, decision 2): `_meta.keryx.unwatched` is read
// only from a client that declared `assistantService`. A Desktop that sends the mark gets the turn it always had: a
// question waits for its operator. (With the capability, src/acp/assistant-service.test.ts shows the question declined.)

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeFixtureFiles, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  removeFixtureFiles();
});

test("a client that is not the assistant service cannot mark its turn unwatched: the question waits past the permission wait", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-service-turn-"));
  const h = shellHarness({
    rounds: [toolRound("q1", "ask_user", { question: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }), textRound("Answered.")],
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    serverOptions: {
      profile: "assistant",
      assistantWorkspace: path.join(dir, "workspace"),
      shellConfigDir: dir,
      assistantSessionFeed: { remote: () => [], leases: () => [], presence: () => [] },
      assistant: { env: {}, dir, relayAvailable: () => false, pollMs: 10, followUpGraceMs: 0, permissionWaitMs: 100 },
    },
  });
  cleanup = async () => {
    await h.end();
    rmSync(dir, { recursive: true, force: true });
  };
  await h.initialize();
  const { sessionId } = await h.newSession();
  const promptId = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "ask me" }], _meta: { keryx: { unwatched: true } } });
  const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
  await new Promise((resolve) => setTimeout(resolve, 400));
  // Still open after four times the wait, and no "cannot keep the chat waiting" note.
  expect(h.frames.some((f) => f.method === "$/cancel_request")).toBe(false);
  expect(JSON.stringify(h.frames)).not.toContain("cannot keep the chat waiting");
  h.respond(ask.id, { result: { outcome: "answered", answers: ["A"] } });
  const reply = await h.waitFor((f) => f.id === promptId && f.method === undefined);
  expect(reply.error).toBeUndefined();
}, 20_000);

test("a client that is not the assistant service is still refused a reload during a turn, and its replays carry no mark", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-service-turn-"));
  const h = shellHarness({
    rounds: [toolRound("q1", "ask_user", { question: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }), textRound("Done.")],
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    serverOptions: {
      profile: "assistant",
      assistantWorkspace: path.join(dir, "workspace"),
      shellConfigDir: dir,
      assistantSessionFeed: { remote: () => [], leases: () => [], presence: () => [] },
      assistant: { env: {}, dir, relayAvailable: () => false, pollMs: 10, followUpGraceMs: 0 },
    },
  });
  cleanup = async () => {
    await h.end();
    rmSync(dir, { recursive: true, force: true });
  };
  await h.initialize();
  const { sessionId } = await h.newSession();
  const turn = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "ask me" }] });
  const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
  const busy = h.request("session/load", { sessionId, cwd: h.projectDir, mcpServers: [] });
  const refused = await h.waitFor((f) => f.id === busy && f.method === undefined);
  expect((refused.error?.data as { condition?: string } | undefined)?.condition).toBe("session-busy");
  h.respond(ask.id, { result: { outcome: "answered", answers: ["A"] } });
  await h.waitFor((f) => f.id === turn && f.method === undefined);
  const reloaded = h.request("session/load", { sessionId, cwd: h.projectDir, mcpServers: [] });
  const loaded = await h.waitFor((f) => f.id === reloaded && f.method === undefined);
  expect(loaded.error).toBeUndefined();
  expect(JSON.stringify(h.frames)).toContain("ask me");
  expect(JSON.stringify(h.frames)).not.toContain('"replay"');
}, 20_000);
