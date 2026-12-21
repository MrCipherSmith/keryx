// Flow 562 (AC10): how serve carries a run report's notification. Serve passes its sink into the
// agent-task run, and its ticker retries a notification that did not go out the first time.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { access } from "node:fs/promises";
import type { UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { deliveryPath, enqueueDelivery, flushDeliveries } from "../scheduler/digest-delivery";
import { createDigestTicker } from "../scheduler/digest-ticker";
import { FakeSink, setupDigestEnv, TestClock, type DigestTestEnv } from "../scheduler/digest.test-helpers";
import { readTriggerRuns } from "../trigger/record";
import { addConfirmedSchedule } from "../trigger/store";
import { fireDigest } from "./serve-digest";
import { runTriggerOnce } from "./trigger";

let env: DigestTestEnv;
let clock: TestClock;

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

function scripted(text: string): ProviderPort {
  return {
    describe: () => DESCRIPTION,
    stream: (_request: NormalizedRequest, opts: StreamOptions) =>
      (async function* (): AsyncGenerator<NormalizedEvent> {
        const round: Partial<NormalizedEvent>[] = [
          { kind: "usage_update", usage: { inputTokens: 10, outputTokens: 5 } },
          { kind: "text_delta", text },
          { kind: "model_end" },
        ];
        let sequence = 0;
        for (const partial of round) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
      })(),
  };
}

const INERT_SANDBOX: UnattendedSandboxPlan = { ok: true, kind: "bubblewrap", label: "bubblewrap", launcher: "none", args: [], env: { PATH: "/usr/bin:/bin" }, wrap: () => ["/bin/true"] };
const REPORT = `Done.\n${JSON.stringify({ did_work: false, summary: "s", blocked: true, block_reason: "CI is red" })}`;

beforeEach(async () => {
  env = await setupDigestEnv({ board: false });
  clock = new TestClock("2026-12-21T12:00:00Z");
  await addConfirmedSchedule(env.root, {
    name: "nightly",
    on: { kind: "schedule", cron: "*/5 * * * *" },
    action: {
      kind: "agent-task",
      prompt: "Check the board.",
      dispatch: { provider: "scripted", model: "m", permissionMode: "ask", maxSeconds: 60 },
      grants: { network: "off", tools: [], repos: [], bins: {}, binDigests: {} },
    },
  });
});

afterEach(async () => {
  await env.teardown();
});

const seams = { makeProvider: () => scripted(REPORT), planSandbox: () => INERT_SANDBOX, now: () => clock.now() };

async function lastNotificationStatus(): Promise<string | undefined> {
  const read = await readTriggerRuns(env.root);
  if (read.state !== "present") throw new Error(read.state);
  return read.records[read.records.length - 1]!.agentTask?.runReport?.notification?.status;
}

describe("serve passes its sink into an agent-task run", () => {
  test("a run fired by serve delivers its notification to the sink, and leaves the exit code alone", async () => {
    const sink = new FakeSink();
    process.exitCode = 0;
    await fireDigest(env.root, "nightly", { sink }, seams);
    expect(sink.sent.map((m) => m.text)).toEqual(['Schedule "nightly": blocked: CI is red']);
    expect(sink.sent[0]!.via).toBe("topic");
    expect(sink.sent[0]!.to).toBe("Digest");
    expect(await lastNotificationStatus()).toBe("sent");
  });

  test("a plain `keryx trigger run` has no hub: the same report is recorded undelivered", async () => {
    await runTriggerOnce(env.root, "nightly", { agentTask: { ...seams, notify: { targetConfigured: () => false } } });
    expect(await lastNotificationStatus()).toBe("undelivered");
  });
});

describe("a run with no hub but a configured delivery target queues for the serve ticker", () => {
  const withTarget = { ...seams, notify: { targetConfigured: () => true } };

  test("the run is recorded queued, nothing is sent yet, and the ticker then sends it once", async () => {
    await runTriggerOnce(env.root, "nightly", { agentTask: withTarget });
    expect(await lastNotificationStatus()).toBe("queued");
    const sink = new FakeSink();
    const t = createDigestTicker({
      roots: () => [env.root],
      fire: async () => {},
      flush: async (root, name) => {
        await flushDeliveries(root, name, sink, clock.now);
      },
      now: clock.now,
    });
    await t.tick();
    await t.tick();
    expect(sink.sent.map((m) => m.text)).toEqual(['Schedule "nightly": blocked: CI is red']);
  });

  test("the same block twice while still queued is still one message", async () => {
    await runTriggerOnce(env.root, "nightly", { agentTask: withTarget });
    clock.advance(10 * 60_000);
    await runTriggerOnce(env.root, "nightly", { agentTask: withTarget });
    expect(await lastNotificationStatus()).toBe("duplicate");
    const sink = new FakeSink();
    await flushDeliveries(env.root, "nightly", sink, clock.now);
    expect(sink.sent.length).toBe(1);
  });
});

describe("the serve ticker flushes agent-task queues", () => {
  function ticker(sink: FakeSink, flushed: string[]) {
    return createDigestTicker({
      roots: () => [env.root],
      fire: async () => {},
      flush: async (root, name) => {
        flushed.push(name);
        await flushDeliveries(root, name, sink, clock.now);
      },
      now: clock.now,
    });
  }

  test("a message queued for a non-digest agent-task schedule is sent on the next tick", async () => {
    const sink = new FakeSink();
    await enqueueDelivery(env.root, "nightly", { runId: "r1", text: "queued earlier", topic: "Digest" }, clock.now());
    const flushed: string[] = [];
    await ticker(sink, flushed).tick();
    expect(flushed).toEqual(["nightly"]);
    expect(sink.sent.map((m) => m.text)).toEqual(["queued earlier"]);
  });

  test("a failed delivery is retried on a later tick, after its backoff", async () => {
    const sink = new FakeSink();
    sink.script = [{ ok: false, reason: "telegram down" }];
    await enqueueDelivery(env.root, "nightly", { runId: "r1", text: "retry me", topic: "Digest" }, clock.now());
    const t = ticker(sink, []);
    await t.tick();
    expect(sink.sent.length).toBe(0);
    await t.tick();
    expect(sink.sent.length).toBe(0);
    clock.advance(6 * 60_000);
    await t.tick();
    expect(sink.sent.map((m) => m.text)).toEqual(["retry me"]);
  });

  test("a schedule with nothing queued is not flushed and gets no queue file", async () => {
    const flushed: string[] = [];
    await ticker(new FakeSink(), flushed).tick();
    expect(flushed).toEqual([]);
    await expect(access(deliveryPath(env.root, "nightly"))).rejects.toThrow();
  });
});
