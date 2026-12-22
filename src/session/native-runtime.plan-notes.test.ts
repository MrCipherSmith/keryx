import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { okReply, scriptedProvider } from "../commands/agent.test-helpers";
import type { NormalizedMessage } from "../harness/provider/types";
import { setExecutionPlan } from "./execution-plan";
import { createNativeSessionRuntime } from "./native-runtime";

test("two native turns on one history carry the plan note under the same control marker", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keryx-runtime-plan-"));
  const provider = scriptedProvider([okReply]);
  const runtime = createNativeSessionRuntime({ cwd, provider: provider.provider, providerId: "scripted", modelId: "m" });
  const config = { configVersion: 1, baselineCandidateId: "scripted:m", reasoningEffort: "none" as const, routing: { enabled: false, profileId: "local", candidateIds: ["scripted:m"], fallbackCandidateId: "scripted:m" }, policyDigest: "a".repeat(64), capabilityDigest: "a".repeat(64) };
  try {
    await setExecutionPlan(cwd, { expectedRevision: 0, items: [{ id: "implement", title: "Implement it", status: "in_progress" }] });
    runtime.bindSessionDir(cwd);
    const snapshot = await runtime.routing(config).select("work", config);
    const history: NormalizedMessage[] = [];
    await runtime.run({ write: () => {} }, history, "work", snapshot, {});
    await runtime.run({ write: () => {} }, history, "again", snapshot, {});

    const [first, second] = provider.requests;
    expect(first!.messages.at(-1)!.content).toContain("control nudge · ");
    expect(first!.messages.at(-1)!.content).toContain("Current execution plan (revision 1)");
    expect(second!.systemInstruction).toBe(first!.systemInstruction);
    expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
  } finally {
    await runtime.stop();
    await rm(cwd, { recursive: true, force: true });
  }
});
