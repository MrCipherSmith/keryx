// review r2 F-002: the F-062 fix at its call site. `askClientFor` (server.ts) tells the assistant leg that the chat
// card answered only when Desktop's result is an answer; a decline (`{ outcome: "cancelled" }`) is a JSON-RPC
// result too. If the call site went back to `outcome.kind === "result"`, a decline would be journalled as
// "answered in the assistant chat".

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, requestStatus } from "../assistant/broker";
import { ANSWERED_IN_CHAT_REASON, CLOSED_UNANSWERED_REASON } from "../assistant/types";
import { removeFixtureFiles, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

const ASK = {
  question: "Which colour?",
  options: [
    { id: "r", label: "Red", description: "warm" },
    { id: "b", label: "Blue", description: "cool", recommended: true },
  ],
};
const TIMEOUT_MS = 60_000;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-ask-call-site-"));
});
afterEach(() => {
  removeFixtureFiles();
  rmSync(dir, { recursive: true, force: true });
});

async function pendingRowId(read: () => string | undefined, ms = 5_000): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    const id = read();
    if (id !== undefined) return id;
    if (Date.now() > end) throw new Error("the assistant leg wrote no request row within the deadline");
    await Bun.sleep(5);
  }
}

async function askAndAnswerDesktop(result: unknown): Promise<string> {
  const h = shellHarness({
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    rounds: [toolRound("q1", "ask_user", ASK), textRound("ok")],
    serverOptions: {
      profile: "assistant",
      assistantWorkspace: path.join(dir, "assistant"),
      assistant: { dir, relayAvailable: () => true, deadlineMs: 20_000, pollMs: 5 },
    },
  });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const promptId = h.prompt(sessionId, "ask me");
    const ask = await h.waitFor((f) => f.method === "_keryx/ask_user");
    // The assistant chat has no project journal: its question has no arm, so the preselection flag is absent.
    expect((ask.params as { _meta?: { keryx?: Record<string, unknown> } })._meta?.keryx).not.toHaveProperty("preselected");
    const rowId = await pendingRowId(() => listPending(dir)[0]?.id);
    h.respond(ask.id as string, { result });
    await h.waitFor((f) => f.id === promptId);
    const status = requestStatus(rowId, dir);
    expect(status).toMatchObject({ status: "dropped" });
    return String((status as { resolution?: { reason?: unknown } }).resolution?.reason);
  } finally {
    await h.end();
  }
}

describe("the ask_user call site hands the assistant leg Desktop's real outcome", () => {
  test("a Desktop decline closes the assistant's row as closed without an answer, not as answered anywhere", async () => {
    expect(await askAndAnswerDesktop({ outcome: "cancelled" })).toBe(CLOSED_UNANSWERED_REASON);
  }, TIMEOUT_MS);

  test("a Desktop answer closes the assistant's row as answered in the chat", async () => {
    expect(await askAndAnswerDesktop({ outcome: "answered", answers: ["Blue"] })).toBe(ANSWERED_IN_CHAT_REASON);
  }, TIMEOUT_MS);
});
