// An ordinary ACP shell-profile turn (what the Desktop app runs) reads the session's plan: the model sees the plan
// snapshot from the round after plan_set, and the stale-plan note once the open plan has gone unchanged for the
// stale window. Before, the plan reached the model only after `/goal` had opened a slate.

import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { NormalizedEvent, NormalizedRequest, ProviderPort, StreamOptions } from "../harness/provider/types";
import { createSession, persistHistory } from "../session";
import { latestPlanNote } from "../commands/agent.test-helpers";
import { EXECUTION_PLAN_STALE_NOTE, EXECUTION_PLAN_STALE_ROUNDS, setExecutionPlan } from "../session/execution-plan";
import { ACP_AGENT_METHODS } from "./protocol";
import { driveTurn, shellHarness, textRound, toolRound, updates, type Round } from "./shell-profile.test-helpers";

const READS = EXECUTION_PLAN_STALE_ROUNDS + 2;

function recordingProvider(rounds: readonly Round[]): { provider: ProviderPort; systems: string[]; plans: string[] } {
  const systems: string[] = [];
  // Per request: the newest plan note it carries, "" without one.
  const plans: string[] = [];
  let call = 0;
  const provider: ProviderPort = {
    describe: () => ({
      capabilities: {
        streaming: true,
        toolCalls: true,
        parallelToolCalls: false,
        structuredOutput: false,
        reasoningMetadata: true,
        promptCaching: false,
        vision: false,
        tokenCounting: false,
        modelListing: false,
      },
      descriptor: { providerId: "recording" },
    }),
    stream: (request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> => {
      systems.push(request.systemInstruction ?? "");
      plans.push(latestPlanNote(request));
      const events = rounds[call] ?? [];
      call += 1;
      return (async function* () {
        let sequence = 0;
        for (const partial of events) yield { sequence: sequence++, attemptId: opts.attemptId, ...partial } as NormalizedEvent;
      })();
    },
  };
  return { provider, systems, plans };
}

test("an ordinary ACP turn sees its plan and, once the plan stalls, the stale-plan note", async () => {
  const rounds: Round[] = [
    toolRound("p1", "plan_set", {
      expectedRevision: 0,
      items: [
        { id: "review", title: "Run the review", status: "in_progress" },
        { id: "report", title: "Write the report", status: "pending" },
      ],
    }),
    ...Array.from({ length: READS }, (_, i) => toolRound(`r${i}`, "read_file", { path: `f${i}.txt` })),
    textRound("done"),
  ];
  const { provider, systems, plans } = recordingProvider(rounds);
  const h = shellHarness({ serverOptions: { provider } });
  try {
    for (let i = 0; i < READS; i++) writeFileSync(path.join(h.projectDir, `f${i}.txt`), `file ${i}\n`, "utf8");
    await h.initialize();
    const { sessionId } = await h.newSession();
    const { reply } = await driveTurn(h, sessionId, "Review the open PR and report");
    expect(reply.result?.["stopReason"]).toBe("end_turn");
  } finally {
    await h.end();
  }

  expect(plans).toHaveLength(READS + 2);
  // The plan rides in the messages; the system instruction never changes with it.
  expect(systems.some((system) => system.includes("Current execution plan"))).toBe(false);
  // Round 1 runs before plan_set: no plan yet. Every later round carries the snapshot.
  expect(plans[0]).toBe("");
  expect(plans.slice(1).every((plan) => plan.includes("Current execution plan (revision 1)"))).toBe(true);
  // Round 2 takes the baseline; the note appears once the plan has been unchanged for the whole window.
  const firstStale = 1 + EXECUTION_PLAN_STALE_ROUNDS;
  expect(plans.slice(0, firstStale).some((plan) => plan.includes(EXECUTION_PLAN_STALE_NOTE))).toBe(false);
  expect(plans.slice(firstStale).every((plan) => plan.endsWith(EXECUTION_PLAN_STALE_NOTE))).toBe(true);
}, 60_000);

test("an editor-profile turn on a loaded session that holds a plan reads none of it", async () => {
  const { provider, systems, plans } = recordingProvider([toolRound("r0", "read_file", { path: "f0.txt" }), textRound("done")]);
  const h = shellHarness({ profile: "editor", serverOptions: { provider } });
  try {
    writeFileSync(path.join(h.projectDir, "f0.txt"), "file 0\n", "utf8");
    await h.initialize();
    // A session a shell-profile client left with an open plan, in the store the editor profile lists and loads too.
    const handle = createSession({ cwd: h.projectDir, provider: "test", model: "test-model", dataDir: path.join(h.projectDir, "data") });
    persistHistory(handle, [{ role: "user", content: "earlier" }, { role: "assistant", content: "ok" }], { provider: "test", model: "test-model" });
    await setExecutionPlan(handle.dir, {
      expectedRevision: 0,
      items: [
        { id: "review", title: "Run the review", status: "in_progress" },
        { id: "report", title: "Write the report", status: "pending" },
      ],
    });
    const sessionId = handle.summary.id;
    const loadId = h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: h.projectDir, mcpServers: [] });
    expect((await h.waitFor((f) => f.id === loadId)).error).toBeUndefined();

    const { reply } = await driveTurn(h, sessionId, "Look at f0.txt");
    expect(reply.result?.["stopReason"]).toBe("end_turn");
    expect(systems).toHaveLength(2);
    // The editor profile has no plan tools: its turns are given no plan to keep, and no `[plan]` notes about it.
    expect(systems.some((system) => system.includes("Current execution plan"))).toBe(false);
    expect(plans.every((plan) => plan === "")).toBe(true);
    const replyText = updates(h.frames, "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
    expect(replyText).toContain("done");
    expect(replyText).not.toContain("[plan]");
  } finally {
    await h.end();
  }
}, 60_000);
