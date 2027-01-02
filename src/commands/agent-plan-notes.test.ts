import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { harnessEnvelopePrefix, runAgentTurn } from "./agent";
import { callRound, collectingIo, latestPlanNote, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";
import { executionPlanTools } from "../harness/tool/builtin/execution-plan-tool";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import { SUBMIT_RESULT_TOOL_NAME } from "../harness/tool/builtin/submit-result-tool";
import { estimateRequestTokens } from "../harness/provider/context-guard";
import type { NormalizedMessage, NormalizedRequest } from "../harness/provider/types";
import { getExecutionPlan, renderExecutionPlanSnapshot, setExecutionPlan, updateExecutionPlanItems } from "../session/execution-plan";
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
    // History keeps one hidden harness note per revision, without the control marker or the wire-only flag.
    const notes = history.filter((message) => message.planNote !== undefined);
    expect(notes.map((m) => [m.planNote, m.provenance, m.injected])).toEqual([["plan", "harness", true], ["plan", "harness", true]]);
    expect(notes.every((m) => m.content.startsWith("Current execution plan (revision "))).toBe(true);
    expect(history.some((message) => message.requestNote === true)).toBe(false);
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

const NONCE = "plan-test-nonce";

/** Several earlier operator turns, big enough to cross a small window and for compaction to cut. */
function bigTurns(count: number): NormalizedMessage[] {
  return Array.from({ length: count }, (_, n): NormalizedMessage[] => [
    { role: "user", content: `old question ${n} `.repeat(60), provenance: "project" },
    { role: "assistant", content: `old answer ${n} `.repeat(60), provenance: "model" },
  ]).flat();
}

/** How many times the request carries the stored plan under the control marker. */
async function plansSent(request: NormalizedRequest, dir: string): Promise<number> {
  const marked = `${harnessEnvelopePrefix(NONCE)} ${renderExecutionPlanSnapshot(await getExecutionPlan(dir))!}`;
  return request.messages.map((message) => message.content).join("\n").split(marked).length - 1;
}

async function inPlanDir(run: (dir: string, slateSession: SlateSessionRef) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-plan-notes-"));
  try {
    await run(dir, { dir, cwd: dir, opened: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const onePlan = { expectedRevision: 0, items: [{ id: "implement", title: "Implement it", status: "in_progress" as const }] };

test("after a compaction cuts the plan note away, the request still carries the current plan", () =>
  inPlanDir(async (dir, slateSession) => {
    await setExecutionPlan(dir, onePlan);
    const history: NormalizedMessage[] = [];
    const first = scriptedProvider([okReply], { exhausted: "empty" });
    await runAgentTurn(collectingIo().io, makeDeps(first.provider, { controlNonce: NONCE }), history, "work", { slateSession });
    const original = history.find((message) => message.planNote === "plan")!;
    history.push(...bigTurns(8));

    let compactions = 0;
    const second = scriptedProvider([okReply], { exhausted: "empty" });
    const deps = makeDeps(second.provider, { controlNonce: NONCE, contextWindow: 3000, onContextCompaction: () => void compactions++ });
    await runAgentTurn(collectingIo().io, deps, history, "again", { slateSession });

    expect(compactions).toBe(1);
    expect(history).not.toContain(original);
    expect(await plansSent(second.requests[0]!, dir)).toBe(1);
    expect(history.filter((message) => message.planNote === "plan")).toHaveLength(1);
  }));

test("the plan note about to be appended counts toward the compaction threshold", () =>
  inPlanDir(async (dir, slateSession) => {
    const turn = async (contextWindow?: number): Promise<{ request: NormalizedRequest; compactions: number }> => {
      let compactions = 0;
      const { provider, requests } = scriptedProvider([okReply], { exhausted: "empty" });
      const deps = makeDeps(provider, {
        controlNonce: NONCE,
        onContextCompaction: () => void compactions++,
        ...(contextWindow === undefined ? {} : { contextWindow }),
      });
      await runAgentTurn(collectingIo().io, deps, bigTurns(5), "new question", { slateSession });
      return { request: requests[0]!, compactions };
    };
    const bare = (await turn()).request;
    // The threshold is 85% of the window: put it about 40 tokens above the request without a plan.
    const estimate = estimateRequestTokens(bare.messages, bare.systemInstruction, bare.tools ?? []);
    const window = Math.ceil((estimate + 40) / 0.85);
    expect((await turn(window)).compactions).toBe(0);

    await setExecutionPlan(dir, {
      expectedRevision: 0,
      items: Array.from({ length: 7 }, (_, n) => ({ id: `step-${n}`, title: "long title ".repeat(10), status: "pending" as const })),
    });
    const planned = await turn(window);
    expect(planned.compactions).toBe(1);
    expect(await plansSent(planned.request, dir)).toBe(1);
  }));

test("a no-progress wrap-up shows the revision the plan reached during the stalled round", () =>
  inPlanDir(async (dir, slateSession) => {
    await writeFile(path.join(dir, "a.txt"), "alpha\n");
    await setExecutionPlan(dir, onePlan);
    const same = (id: string) => callRound(id, "read_file", JSON.stringify({ path: "a.txt" }));
    const scripted = scriptedProvider([same("s1"), same("s2"), same("s3"), same("s4"), same("s5"), okReply], { exhausted: "empty" });
    // The plan moves while the fifth round streams (its call is then refused as a repeat), as an operator's edit would.
    const provider: typeof scripted.provider = {
      describe: () => scripted.provider.describe(),
      stream: (request, options) => {
        const stalled = scripted.requests.length === 4;
        const events = scripted.provider.stream(request, options);
        return (async function* () {
          if (stalled) await updateExecutionPlanItems(dir, { expectedRevision: 1, updates: [{ itemId: "implement", status: "completed" }] });
          yield* events;
        })();
      },
    };
    const deps = makeDeps(provider, { controlNonce: NONCE, tools: builtinReadOnlyTools(dir), maxRounds: 10 });

    const result = await runAgentTurn(collectingIo().io, deps, [], "work", { slateSession });

    expect(result.finishReason).toBe("no-progress");
    const wrapUp = scripted.requests.at(-1)!;
    expect(wrapUp.tools).toBeUndefined();
    expect(latestPlanNote(scripted.requests.at(-2)!)).toContain("(revision 1)");
    expect(latestPlanNote(wrapUp)).toContain("(revision 2)");
    expect(await plansSent(wrapUp, dir)).toBe(1);
  }));

test("a subagent's submit_result round shows the revision the last tool round made", () =>
  inPlanDir(async (dir, slateSession) => {
    await setExecutionPlan(dir, onePlan);
    const { provider, requests } = scriptedProvider(
      [
        callRound("u", "plan_update", JSON.stringify({ expectedRevision: 1, updates: [{ itemId: "implement", status: "completed" }] })),
        callRound("submit", SUBMIT_RESULT_TOOL_NAME, JSON.stringify({ status: "partial", summary: "done", result: "ok" })),
      ],
      { exhausted: "empty" },
    );
    const deps = makeDeps(provider, {
      controlNonce: NONCE,
      tools: executionPlanTools(() => dir),
      maxRounds: 10,
      maxToolCalls: 1,
      subagentBudget: {},
    });

    const result = await runAgentTurn(collectingIo().io, deps, [], "work", { slateSession });

    expect(result.finishReason).toBe("tool-call-budget");
    const finalRound = requests.at(-1)!;
    expect(finalRound.tools?.map((tool) => tool.name)).toEqual([SUBMIT_RESULT_TOOL_NAME]);
    expect(latestPlanNote(finalRound)).toContain("(revision 2)");
    expect(await plansSent(finalRound, dir)).toBe(1);
  }));
