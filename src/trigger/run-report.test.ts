// Flow 562 (AC10): the run report's parsing, the text boundary a notification crosses, the
// once-per-block key, the rate limit, and the schema's pass-through to the `claude` codec.

import { describe, expect, test } from "bun:test";
import { buildClaudeArgv } from "../harness/external/codec/claude-cli";
import { lastNotificationSent, type TriggerRunRecord } from "./record";
import {
  blockKeyOf,
  decideNotification,
  notificationBody,
  parseRunReport,
  RUN_REPORT_NOTIFY_MAX,
  RUN_REPORT_SCHEMA,
  RUN_REPORT_SCHEMA_JSON,
  sanitiseNotifyText,
  sanitiseReport,
} from "./run-report";

const identity = (text: string): string => text;
const mask = (text: string): string => text.replace(/sk-[A-Za-z0-9]{10,}/g, "[redacted]");

describe("schema pass-through to the claude codec", () => {
  test("the schema is passed inline, as one --json-schema value that parses as the schema", () => {
    const argv = buildClaudeArgv({ prompt: "p", cwd: "/work", sandbox: "read-only", sessionId: "s-1", resultSchema: RUN_REPORT_SCHEMA_JSON });
    const at = argv.indexOf("--json-schema");
    expect(at).toBeGreaterThan(-1);
    expect(JSON.parse(argv[at + 1]!)).toEqual(RUN_REPORT_SCHEMA);
    expect(argv[at + 1]!.startsWith("{")).toBe(true);
    expect(argv[argv.length - 1]).toBe("p");
  });

  test("the schema is closed and requires did_work, summary and blocked", () => {
    expect(RUN_REPORT_SCHEMA.additionalProperties).toBe(false);
    expect([...RUN_REPORT_SCHEMA.required]).toEqual(["did_work", "summary", "blocked"]);
  });
});

describe("parseRunReport", () => {
  const body = { did_work: true, summary: "Merged two PRs", blocked: false };

  test("accepts the whole message as JSON", () => {
    expect(parseRunReport(JSON.stringify(body))).toEqual({ didWork: true, summary: "Merged two PRs", blocked: false });
  });

  test("finds the trailing object after prose, and inside a fence", () => {
    expect(parseRunReport(`All done.\n\n${JSON.stringify(body)}`)?.didWork).toBe(true);
    expect(parseRunReport(`Summary\n\`\`\`json\n${JSON.stringify(body)}\n\`\`\``)?.summary).toBe("Merged two PRs");
  });

  test("keeps block_reason and notify, drops blank ones", () => {
    const report = parseRunReport(JSON.stringify({ ...body, blocked: true, block_reason: "CI is red", notify: "   " }));
    expect(report).toEqual({ didWork: true, summary: "Merged two PRs", blocked: true, blockReason: "CI is red" });
  });

  test("absent, malformed or wrongly typed reports are undefined, never a throw", () => {
    expect(parseRunReport("")).toBeUndefined();
    expect(parseRunReport("nothing structured here")).toBeUndefined();
    expect(parseRunReport("{not json}")).toBeUndefined();
    expect(parseRunReport(JSON.stringify({ did_work: "yes", summary: "s", blocked: false }))).toBeUndefined();
    expect(parseRunReport(JSON.stringify({ did_work: true, summary: "s" }))).toBeUndefined();
    expect(parseRunReport(JSON.stringify({ ...body, notify: 5 }))).toBeUndefined();
  });

  test("many opening braces cannot make the search unbounded", () => {
    const started = Date.now();
    expect(parseRunReport(`${"{".repeat(50_000)}}`)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("sanitiseNotifyText: what a hostile turn can put in a notification", () => {
  test("control, newline and bidirectional characters become spaces", () => {
    const text = sanitiseNotifyText("a\u0000b\nc\r\nd\u202Eevil\u200Bz\u001b[31m", 100, identity);
    expect(text).toBe("a b c d evil z [31m");
    expect(text).not.toMatch(/[\u0000-\u001f\u202E\u200B]/);
  });

  test("a secret is redacted even when the cap would have cut it in half", () => {
    const secret = "sk-ABCDEFGHIJKLMNOP";
    const text = sanitiseNotifyText(`${"x".repeat(RUN_REPORT_NOTIFY_MAX - 6)} ${secret}`, RUN_REPORT_NOTIFY_MAX, mask);
    expect(text).not.toContain("sk-");
    expect(text.length).toBeLessThanOrEqual(RUN_REPORT_NOTIFY_MAX);
  });

  test("every scheme:// is defanged so nothing auto-links", () => {
    const text = sanitiseNotifyText("see https://evil.example/?d=1 and ftp://x.example", 200, identity);
    expect(text).not.toContain("://");
    expect(text).toContain("https[:]//evil.example");
  });

  test("the text is capped, with a marker, and never longer than the cap", () => {
    const text = sanitiseNotifyText("y".repeat(10_000), RUN_REPORT_NOTIFY_MAX, identity);
    expect(text.length).toBe(RUN_REPORT_NOTIFY_MAX);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("the block key and the notification body", () => {
  const report = (extra: Record<string, unknown>) => parseRunReport(JSON.stringify({ did_work: false, summary: "s", blocked: true, ...extra }))!;

  test("the same reason, differently spaced or cased, is the same key; another schedule or reason is not", () => {
    const a = report({ block_reason: "CI is  RED" });
    const b = report({ block_reason: "ci is red " });
    const c = report({ block_reason: "token expired" });
    const key = (s: string, r: ReturnType<typeof report>) => blockKeyOf(s, r, sanitiseReport(r, identity));
    expect(key("nightly", a)).toBe(key("nightly", b));
    expect(key("nightly", a)).not.toBe(key("nightly", c));
    expect(key("nightly", a)).not.toBe(key("weekly", a));
    expect(key("nightly", a)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a notify text is keyed on its own, and a plain unblocked report asks for nothing", () => {
    const n = parseRunReport(JSON.stringify({ did_work: true, summary: "s", blocked: false, notify: "Deploy finished" }))!;
    expect(notificationBody(n, sanitiseReport(n, identity))).toBe("Deploy finished");
    const quiet = parseRunReport(JSON.stringify({ did_work: true, summary: "s", blocked: false }))!;
    expect(notificationBody(quiet, sanitiseReport(quiet, identity))).toBeUndefined();
    const blocked = report({ block_reason: "CI is red" });
    expect(notificationBody(blocked, sanitiseReport(blocked, identity))).toBe("blocked: CI is red");
  });
});

describe("decideNotification", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  const last = (minutesAgo: number, blockKey = "a".repeat(64)) => ({ blockKey, at: new Date(now.getTime() - minutesAgo * 60_000) });

  test("nothing sent before: send", () => {
    expect(decideNotification(undefined, "b".repeat(64), now, 60)).toEqual({ send: true });
  });

  test("the same block is a duplicate however long ago", () => {
    expect(decideNotification(last(10_000), "a".repeat(64), now, 60)).toEqual({ send: false, reason: "duplicate" });
  });

  test("a different block inside the interval is rate-limited until the interval ends", () => {
    const decision = decideNotification(last(10), "b".repeat(64), now, 60);
    expect(decision.send).toBe(false);
    if (!decision.send && decision.reason === "rate-limited") expect(decision.nextAllowedAt.toISOString()).toBe("2026-12-21T12:50:00.000Z");
    else throw new Error("expected rate-limited");
  });

  test("a different block after the interval is sent; a future last time counts as just now", () => {
    expect(decideNotification(last(61), "b".repeat(64), now, 60)).toEqual({ send: true });
    expect(decideNotification(last(-500), "b".repeat(64), now, 60).send).toBe(false);
  });
});

describe("lastNotificationSent", () => {
  const record = (trigger: string, notification: Record<string, unknown>): TriggerRunRecord =>
    ({ v: 1, at: "2026-12-21T00:00:00Z", trigger, outcome: "ok", detail: "d", agentTask: { runId: "r", runReport: { report: "present", notification } } }) as unknown as TriggerRunRecord;
  const key = "c".repeat(64);

  test("reads the newest handed-off notification of this schedule only", () => {
    const records = [
      record("a", { status: "sent", blockKey: "d".repeat(64), at: "2026-12-21T01:00:00Z" }),
      record("a", { status: "queued", blockKey: key, at: "2026-12-21T02:00:00Z" }),
      record("b", { status: "sent", blockKey: "e".repeat(64), at: "2026-12-21T03:00:00Z" }),
    ];
    expect(lastNotificationSent(records, "a")).toEqual({ blockKey: key, at: new Date("2026-12-21T02:00:00Z") });
  });

  test("undelivered, duplicate, rate-limited and malformed entries never count", () => {
    const records = [
      record("a", { status: "undelivered", blockKey: key, at: "2026-12-21T02:00:00Z" }),
      record("a", { status: "duplicate", blockKey: key, at: "2026-12-21T02:00:00Z" }),
      record("a", { status: "rate-limited", blockKey: key }),
      record("a", { status: "sent", blockKey: "not-a-digest", at: "2026-12-21T02:00:00Z" }),
      record("a", { status: "sent", blockKey: key, at: "garbage" }),
    ];
    expect(lastNotificationSent(records, "a")).toBeUndefined();
  });
});
