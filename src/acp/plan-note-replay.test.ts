// A plan note (`src/session/plan-notes.ts`) is keryx's own message to the model: `session/load` sends
// the client nothing for it, and the stored history keeps it.

import { expect, test } from "bun:test";
import path from "node:path";
import { createSession, loadContext, persistHistory } from "../session";
import type { NormalizedMessage } from "../harness/provider/types";
import { duePlanNotes } from "../session/plan-notes";
import { shellHarness } from "./shell-profile.test-helpers";

test("replay: a plan note and its reminder reach the client in no form; the stored history keeps them", async () => {
  const h = shellHarness({ rounds: [] });
  try {
    const dataDir = path.join(h.projectDir, "data");
    const history: NormalizedMessage[] = [{ role: "user", content: "go" }];
    history.push(...duePlanNotes(history, "Current execution plan (revision 1):\n- a [pending]: A", "plan-reminder-text", "t"));
    history.push({ role: "assistant", content: "ok" });
    history.push(...duePlanNotes(history, "Current execution plan (revision 2):\n- a [completed]: A", undefined, "t"));
    const handle = createSession({ cwd: h.projectDir, provider: "test", model: "test-model", dataDir });
    persistHistory(handle, history, { provider: "test", model: "test-model" });

    await h.initialize();
    const id = h.request("session/load", { sessionId: handle.summary.id, cwd: h.projectDir, mcpServers: [] });
    expect((await h.waitFor((f) => f.id === id)).error).toBeUndefined();

    const chunks = h.frames.filter((f) => f.params?.update?.sessionUpdate === "user_message_chunk");
    expect(chunks.map((f) => f.params?.update?.content?.text)).toEqual(["go"]);
    expect(JSON.stringify(h.frames)).not.toContain("Current execution plan");
    expect(JSON.stringify(h.frames)).not.toContain("plan-reminder-text");
    expect(loadContext(h.projectDir, handle.summary.id, dataDir).filter((m) => m.planNote !== undefined)).toHaveLength(3);
  } finally {
    await h.end();
  }
});
