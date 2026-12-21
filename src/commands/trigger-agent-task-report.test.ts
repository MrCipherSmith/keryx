// Flow 562 (AC10): an `agent-task` run's structured report, end to end through `runTriggerOnce`.
// The model is scripted, the sandbox inert and the delivery sink a fake of serve's Telegram path.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runTriggerOnce } from "./trigger";
import type { UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { FakeSink } from "../scheduler/digest.test-helpers";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { RUN_REPORT_NOTIFY_MAX } from "../trigger/run-report";
import { addConfirmedSchedule } from "../trigger/store";

let keyHome = "";
const savedKeyEnv = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
let root = "";
const realLog = console.log;
const realError = console.error;

beforeEach(async () => {
  keyHome = await mkdtemp(path.join(tmpdir(), "keryx-report-key-home-"));
  process.env["HOME"] = keyHome;
  process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
  root = await mkdtemp(path.join(tmpdir(), "keryx-report-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  console.log = () => {};
  console.error = () => {};
  process.exitCode = 0;
  await addConfirmedSchedule(root, {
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
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  for (const [name, value] of Object.entries(savedKeyEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
  await rm(keyHome, { recursive: true, force: true });
});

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

/** A provider whose final message is `text`; it records the requests it was sent. */
function scripted(text: string): ProviderPort & { requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    describe: () => DESCRIPTION,
    stream: (request: NormalizedRequest, opts: StreamOptions) => {
      requests.push(request);
      const round: Partial<NormalizedEvent>[] = [
        { kind: "usage_update", usage: { inputTokens: 10, outputTokens: 5 } },
        { kind: "text_delta", text },
        { kind: "model_end" },
      ];
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of round) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
      })();
    },
  };
}

const INERT_SANDBOX: UnattendedSandboxPlan = { ok: true, kind: "bubblewrap", label: "bubblewrap", launcher: "none", args: [], env: { PATH: "/usr/bin:/bin" }, wrap: () => ["/bin/true"] };

function report(extra: Record<string, unknown>): string {
  return `Checked everything.\n${JSON.stringify({ did_work: false, summary: "Nothing merged", blocked: false, ...extra })}`;
}

interface RunOptions {
  readonly sink?: FakeSink;
  readonly at?: string;
  readonly intervalMinutes?: number;
  readonly target?: boolean;
}

async function run(finalText: string, options: RunOptions = {}): Promise<ProviderPort & { requests: NormalizedRequest[] }> {
  const provider = scripted(finalText);
  const at = new Date(options.at ?? "2026-12-21T12:00:00Z");
  await runTriggerOnce(root, "nightly", {
    agentTask: {
      makeProvider: () => provider,
      planSandbox: () => INERT_SANDBOX,
      now: () => at,
      notify: {
        ...(options.sink !== undefined ? { sink: options.sink } : {}),
        targetConfigured: () => options.target === true,
        ...(options.intervalMinutes !== undefined ? { intervalMinutes: options.intervalMinutes } : {}),
      },
    },
  });
  return provider;
}

async function lastRecord(): Promise<TriggerRunRecord> {
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error(`no run record: ${read.state}`);
  return read.records[read.records.length - 1]!;
}

describe("AC10: the run report is asked for and recorded", () => {
  test("the turn's prompt asks for the report as a closing JSON object", async () => {
    const provider = await run(report({}));
    const wire = JSON.stringify(provider.requests[0]);
    expect(wire).toContain("did_work");
    expect(wire).toContain("block_reason");
  });

  test("did_work, blocked, block_reason and notify are stored in the trigger record", async () => {
    const sink = new FakeSink();
    await run(report({ did_work: true, blocked: true, block_reason: "CI is red", notify: "Build is broken" }), { sink });
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toMatchObject({ report: "present", didWork: true, blocked: true, blockReason: "CI is red", notify: "Build is broken" });
    expect(record.agentTask?.runReport?.notification?.status).toBe("sent");
  });

  test("a final message with no report still succeeds, recorded report: absent, and nothing is sent", async () => {
    const sink = new FakeSink();
    await run("All quiet, nothing to report.", { sink });
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toEqual({ report: "absent" });
    expect(sink.sent.length).toBe(0);
  });

  test("a malformed report is the same as an absent one", async () => {
    await run('{"did_work": "yes", "blocked": false}');
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toEqual({ report: "absent" });
  });

  test("a report that asks for nothing sends nothing and carries no notification", async () => {
    const sink = new FakeSink();
    await run(report({ did_work: true }), { sink });
    const record = await lastRecord();
    expect(record.agentTask?.runReport).toMatchObject({ report: "present", didWork: true, blocked: false });
    expect(record.agentTask?.runReport?.notification).toBeUndefined();
    expect(sink.sent.length).toBe(0);
  });
});

describe("AC10: one notification per distinct block", () => {
  test("the same block twice sends once; the second run is recorded as a duplicate", async () => {
    const sink = new FakeSink();
    await run(report({ blocked: true, block_reason: "CI is red" }), { sink, at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "ci is  RED" }), { sink, at: "2026-12-21T15:00:00Z" });
    expect(sink.sent.length).toBe(1);
    expect(sink.sent[0]!.text).toContain("blocked: CI is red");
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("duplicate");
  });

  test("a different block after the interval sends a second notification", async () => {
    const sink = new FakeSink();
    await run(report({ blocked: true, block_reason: "CI is red" }), { sink, at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "token expired" }), { sink, at: "2026-12-21T13:30:00Z" });
    expect(sink.sent.map((m) => m.text)).toEqual(['Schedule "nightly": blocked: CI is red', 'Schedule "nightly": blocked: token expired']);
  });

  test("a different block inside the interval is rate-limited, then goes out once the interval has passed", async () => {
    const sink = new FakeSink();
    await run(report({ blocked: true, block_reason: "CI is red" }), { sink, at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "token expired" }), { sink, at: "2026-12-21T12:20:00Z" });
    expect(sink.sent.length).toBe(1);
    const limited = (await lastRecord()).agentTask?.runReport?.notification;
    expect(limited?.status).toBe("rate-limited");
    expect(limited?.nextAllowedAt).toBe("2026-12-21T13:00:00.000Z");
    await run(report({ blocked: true, block_reason: "token expired" }), { sink, at: "2026-12-21T13:05:00Z" });
    expect(sink.sent.length).toBe(2);
  });

  test("the interval is configurable", async () => {
    const sink = new FakeSink();
    await run(report({ notify: "first" }), { sink, at: "2026-12-21T12:00:00Z", intervalMinutes: 5 });
    await run(report({ notify: "second" }), { sink, at: "2026-12-21T12:06:00Z", intervalMinutes: 5 });
    expect(sink.sent.length).toBe(2);
  });

  test("with no sink and no delivery target the request is recorded undelivered and nothing else happens", async () => {
    await run(report({ notify: "Deploy finished" }));
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport?.notification?.status).toBe("undelivered");
    expect(record.agentTask?.runReport?.notification?.at).toBeUndefined();
  });

  test("an undelivered request does not count as sent: the same block goes out once a sink exists", async () => {
    await run(report({ notify: "Deploy finished" }));
    const sink = new FakeSink();
    await run(report({ notify: "Deploy finished" }), { sink });
    expect(sink.sent.length).toBe(1);
  });

  test("a sink that refuses is recorded failed, and the same block is not queued a second time", async () => {
    const sink = new FakeSink();
    sink.script = [{ ok: false, reason: "telegram down" }];
    await run(report({ notify: "Deploy finished" }), { sink, at: "2026-12-21T12:00:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("failed");
    await run(report({ notify: "Deploy finished" }), { sink, at: "2026-12-21T12:01:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("duplicate");
  });
});

describe("AC10: model-chosen notification text cannot be an exfiltration channel", () => {
  test("a secret, a URL, control characters and an oversized text are neutralised before the sink sees them", async () => {
    const sink = new FakeSink();
    const hostile = `token ghp_abcdefghijklmnopqrstuvwxyz0123456789 \u001b[2J see https://evil.example/?d=secret\nline2 ${"z".repeat(5000)}`;
    await run(report({ notify: hostile }), { sink });
    expect(sink.sent.length).toBe(1);
    const text = sink.sent[0]!.text;
    expect(text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(text).toContain("[redacted:github_token]");
    expect(text).not.toContain("://");
    expect(text).not.toMatch(/[\u0000-\u001f]/);
    expect(text.length).toBeLessThanOrEqual(RUN_REPORT_NOTIFY_MAX + 40);
    const stored = (await lastRecord()).agentTask?.runReport;
    expect(stored?.notify).not.toContain("ghp_");
    expect((stored?.notify ?? "").length).toBeLessThanOrEqual(RUN_REPORT_NOTIFY_MAX);
  });
});
