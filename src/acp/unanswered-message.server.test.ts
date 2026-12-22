// A message the model never answered stays in the history. The next turn must not carry it out on its own, and
// `session/load` must show it as a message of its own rather than joined to the next one.

import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import { createSession, persistHistory } from "../session";
import { driveTurn, recordingProvider, removeFixtureFiles, shellHarness, textRound, type Round } from "./shell-profile.test-helpers";

afterEach(removeFixtureFiles);

const NOTE = "got no reply: the model call failed";
const refused: Round = [{ kind: "provider_error", error: { kind: "authentication", retryable: false, message: "403 token expired" } }];

test("after a failed model call the next request tells the model to leave the old message alone", async () => {
  const { provider, requests } = recordingProvider([refused, textRound("done"), textRound("done again")]);
  const h = shellHarness({ serverOptions: { provider } });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "send the report");
    await driveTurn(h, sessionId, "what time is it?");
    const asked = requests[1]!.messages.filter((m) => m.role === "user").map((m) => m.content);
    const at = asked.findIndex((text) => text.includes(NOTE));
    expect(asked[at - 1]).toBe("send the report");
    expect(asked[at + 1]).toContain("what time is it?");

    // Said once, and an answered turn adds none.
    await driveTurn(h, sessionId, "and the date?");
    expect(requests[2]!.messages.filter((m) => m.content.includes(NOTE))).toHaveLength(1);
    // The client is never shown the note.
    expect(JSON.stringify(h.frames)).not.toContain(NOTE);
  } finally {
    await h.end();
  }
});

test("replay: user messages in a row each carry an id of their own", async () => {
  const h = shellHarness({ rounds: [] });
  try {
    const dataDir = path.join(h.projectDir, "data");
    const handle = createSession({ cwd: h.projectDir, provider: "test", model: "test-model", dataDir });
    persistHistory(handle, [
      { role: "user", content: "never answered", provenance: "project" },
      { role: "user", content: "the next one", provenance: "project" },
      { role: "assistant", content: "ok" },
    ], { provider: "test", model: "test-model" });
    await h.initialize();
    const id = h.request("session/load", { sessionId: handle.summary.id, cwd: h.projectDir, mcpServers: [] });
    expect((await h.waitFor((f) => f.id === id)).error).toBeUndefined();
    const chunks = h.frames.map((f) => f.params?.update).filter((u) => u?.sessionUpdate === "user_message_chunk");
    expect(chunks.map((u) => u?.content?.text)).toEqual(["never answered", "the next one"]);
    const ids = chunks.map((u) => (u as { messageId?: unknown }).messageId);
    expect(ids.every((value) => typeof value === "string" && value !== "")).toBe(true);
    expect(new Set(ids).size).toBe(2);
  } finally {
    await h.end();
  }
});
