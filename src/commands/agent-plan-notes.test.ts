import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAgentTurn } from "./agent";
import { callRound, collectingIo, latestPlanNote, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";
import { executionPlanTools } from "../harness/tool/builtin/execution-plan-tool";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage } from "../harness/provider/types";
import { setExecutionPlan } from "../session/execution-plan";
import type { SlateSessionRef } from "../session/slate-lifecycle";

test("a plan change is appended to the request: the system instruction and the messages already sent stay", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-plan-notes-"));
  try {
    await writeFile(path.join(dir, "a.txt"), "alpha\n");
    await setExecutionPlan(dir, {
      expectedRevision: 0,
      items: [
        { id: "implement", title: "Implement it", status: "in_progress" },
        { id: "verify", title: "Verify it", status: "pending" },
      ],
    });
    const { provider, requests } = scriptedProvider(
      [
        callRound("r1", "read_file", JSON.stringify({ path: "a.txt" })),
        callRound("u", "plan_update", JSON.stringify({
          expectedRevision: 1,
          updates: [{ itemId: "implement", status: "completed" }, { itemId: "verify", status: "in_progress" }],
        })),
        callRound("r2", "read_file", JSON.stringify({ path: "a.txt" })),
        okReply,
      ],
      { exhausted: "empty" },
    );
    const deps = makeDeps(provider, { tools: [...builtinReadOnlyTools(dir), ...executionPlanTools(() => dir)], maxRounds: 10 });
    const history: NormalizedMessage[] = [];
    const slateSession: SlateSessionRef = { dir, cwd: dir, opened: true };

    await runAgentTurn(collectingIo().io, deps, history, "work", { slateSession });

    expect(requests.length).toBeGreaterThanOrEqual(4);
    expect(requests.some((request) => request.systemInstruction.includes("Current execution plan"))).toBe(false);
    expect(new Set(requests.map((request) => request.systemInstruction)).size).toBe(1);
    for (let i = 1; i < requests.length; i++) {
      const earlier = requests[i - 1]!.messages;
      expect(requests[i]!.messages.slice(0, earlier.length)).toEqual(earlier);
    }
    expect(latestPlanNote(requests[0]!)).toContain("Current execution plan (revision 1)");
    expect(latestPlanNote(requests.at(-1)!)).toContain("Current execution plan (revision 2)");
    // One note per revision, not one per round.
    const sent = requests.at(-1)!.messages.map((message) => message.content).join("\n");
    expect(sent.split("Current execution plan (revision ").length - 1).toBe(2);
    // The notes are request-only.
    expect(history.some((message) => message.content.includes("Current execution plan") || message.requestNote === true)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an emptied plan is noted once after an earlier note, and a session that never had items gets none", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-plan-notes-"));
  try {
    await setExecutionPlan(dir, { expectedRevision: 0, items: [{ id: "implement", title: "Implement it", status: "in_progress" }] });
    const { provider, requests } = scriptedProvider(
      [callRound("s", "plan_set", JSON.stringify({ expectedRevision: 1, items: [] })), okReply],
      { exhausted: "empty" },
    );
    const deps = makeDeps(provider, { tools: executionPlanTools(() => dir), maxRounds: 10 });
    const slateSession: SlateSessionRef = { dir, cwd: dir, opened: true };

    await runAgentTurn(collectingIo().io, deps, [], "work", { slateSession });
    expect(latestPlanNote(requests.at(-1)!)).toContain("(revision 2): no items, the plan was cleared.");

    const fresh: NormalizedMessage[] = [];
    await runAgentTurn(collectingIo().io, deps, fresh, "again", { slateSession });
    expect(latestPlanNote(requests.at(-1)!)).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
