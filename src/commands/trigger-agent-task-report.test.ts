// Flow 562 (AC10): an `agent-task` run's structured report, end to end through `runTriggerOnce`.
// The model is scripted and the sandbox inert. Delivery is queue-only: a run queues its one
// notification, and the test flushes the queue into a fake of serve's Telegram path, as the serve
// ticker would.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runTriggerOnce } from "./trigger";
import type { UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { withFileLock } from "../lib/fs";
import { deliveryPath, flushDeliveries, readDeliveryState } from "../scheduler/digest-delivery";
import { FakeSink } from "../scheduler/digest.test-helpers";
import { readTriggerRuns, triggerRunsPath, type TriggerRunRecord } from "../trigger/record";
import { RUN_REPORT_BLOCK_REASON_MAX, RUN_REPORT_NOTIFY_MAX } from "../trigger/run-report";
import { readScheduleState, scheduleStatePath } from "../trigger/schedule-state";
import { addConfirmedSchedule } from "../trigger/store";
import type { AgentTaskDeps } from "./trigger-agent-task";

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
  readonly at?: string;
  readonly intervalMinutes?: number;
  /** A Telegram target is configured (default true): the notification is queued for serve. */
  readonly target?: boolean;
  readonly enqueue?: NonNullable<AgentTaskDeps["notify"]>["enqueue"];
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
        targetConfigured: () => options.target !== false,
        ...(options.intervalMinutes !== undefined ? { intervalMinutes: options.intervalMinutes } : {}),
        ...(options.enqueue !== undefined ? { enqueue: options.enqueue } : {}),
      },
    },
  });
  return provider;
}

/** What the serve ticker would send now: flush the schedule's queue into a fake sink. */
async function delivered(sink: FakeSink, at = "2026-12-21T23:59:00Z"): Promise<string[]> {
  await flushDeliveries(root, "nightly", sink, () => new Date(at));
  return sink.sent.map((m) => m.text);
}

async function lastRecord(): Promise<TriggerRunRecord> {
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error(`no run record: ${read.state}`);
  return read.records[read.records.length - 1]!;
}

describe("AC10: the run report is asked for and recorded", () => {
  test("the turn's prompt asks for the report as a closing JSON object, after one summary instruction", async () => {
    const provider = await run(report({}));
    const wire = JSON.stringify(provider.requests[0]);
    expect(wire).toContain("did_work");
    expect(wire).toContain("block_reason");
    expect(wire).toContain("After that summary, end your FINAL message with one JSON object");
  });

  test("did_work, summary, blocked, block_reason and notify are stored in the trigger record, the summary sanitised", async () => {
    await run(report({ did_work: true, summary: "Merged\u0007 two PRs, see evil.example/x", blocked: true, block_reason: "CI is red", notify: "Build is broken" }));
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toMatchObject({
      report: "present",
      didWork: true,
      summary: "Merged two PRs, see evil[.]example/x",
      blocked: true,
      blockReason: "CI is red",
      notify: "Build is broken",
    });
    expect(record.agentTask?.runReport?.notification?.status).toBe("queued");
  });

  test("the human report renders the parsed report, not the raw JSON the turn closed with", async () => {
    await run(`Two PRs wait for review.\n\n\`\`\`json\n${JSON.stringify({ did_work: false, summary: "Two PRs wait", blocked: true, block_reason: "CI is red" })}\n\`\`\``);
    const reportPath = (await lastRecord()).agentTask?.reportPath;
    if (reportPath === undefined) throw new Error("no report written");
    const text = await readFile(path.join(root, reportPath), "utf8");
    const body = text.slice(text.indexOf("## Report"));
    expect(body).toContain("Two PRs wait for review.");
    expect(body).not.toContain('"did_work"');
    expect(body).not.toContain("```");
    expect(body).toContain("Summary: Two PRs wait");
    expect(body).toContain("Blocked: CI is red");
  });

  test("a final message with no report still succeeds, recorded report: absent, and nothing is queued", async () => {
    await run("All quiet, nothing to report.");
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toEqual({ report: "absent" });
    expect((await readDeliveryState(root, "nightly")).pending).toEqual([]);
  });

  test("a malformed report is the same as an absent one", async () => {
    await run('{"did_work": "yes", "blocked": false}');
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport).toEqual({ report: "absent" });
  });

  test("strict: a report with an unknown key is recorded absent and notifies nothing", async () => {
    await run(report({ blocked: true, block_reason: "CI is red", padding: "x" }));
    expect((await lastRecord()).agentTask?.runReport).toEqual({ report: "absent" });
    expect((await readDeliveryState(root, "nightly")).pending).toEqual([]);
  });

  test("a blocked report whose reason is past its bound is still told, the reason cut to the bound", async () => {
    await run(report({ blocked: true, block_reason: `CI is red ${"r".repeat(RUN_REPORT_BLOCK_REASON_MAX)}` }));
    const stored = (await lastRecord()).agentTask?.runReport;
    expect(stored?.report).toBe("present");
    expect(stored?.blockReason?.length).toBe(RUN_REPORT_BLOCK_REASON_MAX);
    expect(stored?.notification?.status).toBe("queued");
    const [text] = await delivered(new FakeSink());
    expect(text?.startsWith('Schedule "nightly": blocked: CI is red r')).toBe(true);
  });

  test("a report that asks for nothing queues nothing and carries no notification", async () => {
    await run(report({ did_work: true }));
    const record = await lastRecord();
    expect(record.agentTask?.runReport).toMatchObject({ report: "present", didWork: true, blocked: false });
    expect(record.agentTask?.runReport?.notification).toBeUndefined();
    expect((await readDeliveryState(root, "nightly")).pending).toEqual([]);
  });
});

describe("AC10: one notification per distinct block, queue-only", () => {
  test("the same block twice queues once; the second run is recorded as a duplicate", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "ci is  RED" }), { at: "2026-12-21T15:00:00Z" });
    expect(await delivered(new FakeSink())).toEqual(['Schedule "nightly": blocked: CI is red']);
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("duplicate");
  });

  test("a block that cleared and comes back is told again: block, unblocked run, same block gives two messages", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    await run(report({ did_work: true }), { at: "2026-12-21T13:00:00Z" });
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T14:00:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("queued");
    expect(await delivered(new FakeSink())).toEqual(['Schedule "nightly": blocked: CI is red', 'Schedule "nightly": blocked: CI is red']);
  });

  test("a cleared block is still rate-limited: it comes back inside the interval and waits", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    await run(report({ did_work: true }), { at: "2026-12-21T12:10:00Z" });
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:20:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification).toMatchObject({ status: "rate-limited", nextAllowedAt: "2026-12-21T13:00:00.000Z" });
  });

  test("a different block after the interval queues a second notification", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "token expired" }), { at: "2026-12-21T13:30:00Z" });
    expect(await delivered(new FakeSink())).toEqual(['Schedule "nightly": blocked: CI is red', 'Schedule "nightly": blocked: token expired']);
  });

  test("a different block inside the interval is rate-limited, then goes out once the interval has passed", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    await run(report({ blocked: true, block_reason: "token expired" }), { at: "2026-12-21T12:20:00Z" });
    const limited = (await lastRecord()).agentTask?.runReport?.notification;
    expect(limited?.status).toBe("rate-limited");
    expect(limited?.nextAllowedAt).toBe("2026-12-21T13:00:00.000Z");
    await run(report({ blocked: true, block_reason: "token expired" }), { at: "2026-12-21T13:05:00Z" });
    expect((await delivered(new FakeSink())).length).toBe(2);
  });

  test("the interval is configurable", async () => {
    await run(report({ notify: "first" }), { at: "2026-12-21T12:00:00Z", intervalMinutes: 5 });
    await run(report({ notify: "second" }), { at: "2026-12-21T12:06:00Z", intervalMinutes: 5 });
    expect((await delivered(new FakeSink())).length).toBe(2);
  });

  test("with no delivery target the request is recorded undelivered and nothing is queued", async () => {
    await run(report({ notify: "Deploy finished" }), { target: false });
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.runReport?.notification?.status).toBe("undelivered");
    expect(record.agentTask?.runReport?.notification?.at).toBeUndefined();
    expect((await readDeliveryState(root, "nightly")).pending).toEqual([]);
  });

  test("an undelivered request does not count: the same block is queued once a target exists", async () => {
    await run(report({ notify: "Deploy finished" }), { target: false });
    await run(report({ notify: "Deploy finished" }));
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("queued");
    expect((await delivered(new FakeSink())).length).toBe(1);
  });

  test("a queue whose lock cannot be taken records undelivered (never queued), and the block is not marked as told", async () => {
    const lock = path.join(path.dirname(deliveryPath(root, "nightly")), "delivery.lock");
    await mkdir(path.dirname(lock), { recursive: true });
    await withFileLock(lock, async () => {
      await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    });
    const first = (await lastRecord()).agentTask?.runReport?.notification;
    expect(first?.status).toBe("undelivered");
    expect(first?.at).toBeUndefined();
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:01:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("queued");
    expect(await delivered(new FakeSink())).toEqual(['Schedule "nightly": blocked: CI is red']);
  });

  test("a queue write that fails for another reason than its lock records that reason, not lock contention", async () => {
    // delivery.json is a non-empty directory: the atomic rename onto it fails.
    await mkdir(path.join(deliveryPath(root, "nightly"), "x"), { recursive: true });
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    const notification = (await lastRecord()).agentTask?.runReport?.notification;
    expect(notification?.status).toBe("undelivered");
    expect(notification?.detail).not.toContain("lock stayed busy");
    expect(notification?.detail).toContain("could not be written");
    expect(notification?.detail).toMatch(/E[A-Z]+|directory/);
    // The state was put back: the block is not marked as told.
    const state = await readScheduleState(root, "nightly");
    expect(state.state === "present" ? state.value.lastNotification : undefined).toBeUndefined();
  });

  test("a state rollback that fails after the queue failed is said in the record, not swallowed", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), {
      at: "2026-12-21T12:00:00Z",
      enqueue: async () => {
        // The disk turns hostile between the commit and the rollback: the state file becomes a non-empty directory.
        await rm(scheduleStatePath(root, "nightly"), { force: true });
        await mkdir(path.join(scheduleStatePath(root, "nightly"), "x"), { recursive: true });
        throw new Error("ENOSPC: no space left on device");
      },
    });
    const notification = (await lastRecord()).agentTask?.runReport?.notification;
    expect(notification?.status).toBe("undelivered");
    expect(notification?.detail).toContain("ENOSPC");
    expect(notification?.detail).toContain("could not be restored");
  });

  test("GAP: the once-per-block state does not wait for the run record; a lost record cannot re-allow a duplicate", async () => {
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:00:00Z" });
    // The run record never landed (an append that failed, or a run killed before it appended).
    await rm(triggerRunsPath(root), { force: true });
    await run(report({ blocked: true, block_reason: "CI is red" }), { at: "2026-12-21T12:05:00Z" });
    expect((await lastRecord()).agentTask?.runReport?.notification?.status).toBe("duplicate");
    expect((await delivered(new FakeSink())).length).toBe(1);
  });

  test("an unreadable schedule state records undelivered and queues nothing (the limits cannot be checked)", async () => {
    await mkdir(path.dirname(scheduleStatePath(root, "nightly")), { recursive: true });
    await writeFile(scheduleStatePath(root, "nightly"), "{not json", "utf8");
    await run(report({ notify: "Deploy finished" }));
    const notification = (await lastRecord()).agentTask?.runReport?.notification;
    expect(notification?.status).toBe("undelivered");
    expect(notification?.detail).toContain("could not be read");
    expect((await readDeliveryState(root, "nightly")).pending).toEqual([]);
  });

  test("a queued record says the message waits for keryx serve", async () => {
    await run(report({ notify: "Deploy finished" }));
    expect((await lastRecord()).agentTask?.runReport?.notification?.detail).toContain("keryx serve");
  });
});

describe("AC10: model-chosen notification text cannot be an exfiltration channel", () => {
  test("a secret, links of every shape, and control characters are neutralised before delivery", async () => {
    const hostile = `token ghp_abcdefghijklmnopqrstuvwxyz0123456789 \u001b[2J see https://evil.example/?d=secret or evil.example/c?d=1, www.evil.example, mailto:x@evil.example\nline2 ${"z".repeat(150)}`;
    await run(report({ notify: hostile }));
    const [text] = await delivered(new FakeSink());
    if (text === undefined) throw new Error("nothing was delivered");
    expect(text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(text).toContain("[redacted:github_token]");
    expect(text).not.toContain("://");
    expect(text).not.toContain("evil.example");
    expect(text).not.toContain("mailto:");
    expect(text).not.toMatch(/\p{Cc}/u);
    expect(text.length).toBeLessThanOrEqual(RUN_REPORT_NOTIFY_MAX + 40);
    const stored = (await lastRecord()).agentTask?.runReport;
    expect(stored?.notify).not.toContain("ghp_");
    expect((stored?.notify ?? "").length).toBeLessThanOrEqual(RUN_REPORT_NOTIFY_MAX);
  });
});
