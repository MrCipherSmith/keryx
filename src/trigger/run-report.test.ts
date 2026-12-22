// Flow 562 (AC10): the run report's strict parsing, the text boundary a notification crosses, the
// once-per-block key and the rate limit.

import { describe, expect, test } from "bun:test";
import {
  blockKeyOf,
  decideNotification,
  notificationBody,
  parseRunReport,
  RUN_REPORT_BLOCK_REASON_MAX,
  RUN_REPORT_NOTIFY_MAX,
  RUN_REPORT_SCHEMA,
  RUN_REPORT_SCHEMA_JSON,
  RUN_REPORT_SUMMARY_MAX,
  sanitiseNotifyText,
  sanitiseReport,
} from "./run-report";

const identity = (text: string): string => text;
const mask = (text: string): string => text.replace(/sk-[A-Za-z0-9]{10,}/g, "[redacted]");

describe("the exported schema document", () => {
  test("is closed, requires did_work, summary and blocked, and is the same document as its JSON form", () => {
    expect(RUN_REPORT_SCHEMA.additionalProperties).toBe(false);
    expect([...RUN_REPORT_SCHEMA.required]).toEqual(["did_work", "summary", "blocked"]);
    expect(JSON.parse(RUN_REPORT_SCHEMA_JSON)).toEqual(RUN_REPORT_SCHEMA);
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

  test("every wrongly typed field is no report", () => {
    expect(parseRunReport(JSON.stringify({ ...body, summary: 5 }))).toBeUndefined();
    expect(parseRunReport(JSON.stringify({ ...body, blocked: "no" }))).toBeUndefined();
    expect(parseRunReport(JSON.stringify({ ...body, blocked: true, block_reason: ["CI"] }))).toBeUndefined();
  });

  test("strict: an unknown key is no report, however well formed the rest is", () => {
    expect(parseRunReport(JSON.stringify({ ...body, extra: "padding" }))).toBeUndefined();
  });

  test("a field past the schema's maxLength is still a report: it is cut to the bound after scrubbing, never dropped", () => {
    const long = parseRunReport(JSON.stringify({ ...body, blocked: true, summary: "s".repeat(RUN_REPORT_SUMMARY_MAX + 1), block_reason: "r".repeat(RUN_REPORT_BLOCK_REASON_MAX + 1), notify: "n".repeat(RUN_REPORT_NOTIFY_MAX + 1) }));
    if (long === undefined) throw new Error("an over-long report was dropped");
    expect(long.blocked).toBe(true);
    const clean = sanitiseReport(long, identity);
    expect(clean.summary.length).toBe(RUN_REPORT_SUMMARY_MAX);
    expect(clean.summary.endsWith("…")).toBe(true);
    expect(clean.blockReason?.length).toBe(RUN_REPORT_BLOCK_REASON_MAX);
    expect(clean.notify?.length).toBe(RUN_REPORT_NOTIFY_MAX);
    expect(sanitiseReport(parseRunReport(JSON.stringify({ ...body, summary: "s".repeat(RUN_REPORT_SUMMARY_MAX) }))!, identity).summary).toBe("s".repeat(RUN_REPORT_SUMMARY_MAX));
  });

  test("length is counted in code points, as JSON Schema's maxLength counts: 500 emoji are not cut", () => {
    const emoji = "\u{1F600}".repeat(RUN_REPORT_SUMMARY_MAX);
    const report = parseRunReport(JSON.stringify({ ...body, summary: emoji }));
    if (report === undefined) throw new Error("no report");
    expect(sanitiseReport(report, identity).summary).toBe(emoji);
    const cut = sanitiseNotifyText("\u{1F600}".repeat(RUN_REPORT_SUMMARY_MAX + 1), RUN_REPORT_SUMMARY_MAX, identity);
    expect(Array.from(cut).length).toBe(RUN_REPORT_SUMMARY_MAX);
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  test("the candidate search stops after its cap: a summary holding 60 opening braces hides the report", () => {
    // The whole message is not JSON (prose first), so the search walks back from the last `}` over
    // each `{` inside the summary string; the real opening brace is the 61st and is never reached.
    const braces = { did_work: true, summary: "{".repeat(60), blocked: false };
    expect(parseRunReport(`Prose first.\n${JSON.stringify(braces)}`)).toBeUndefined();
    const fewer = { did_work: true, summary: "{".repeat(10), blocked: false };
    expect(parseRunReport(`Prose first.\n${JSON.stringify(fewer)}`)?.summary).toBe("{".repeat(10));
  });

  test("only the tail is searched: a report at the end of a 70 KiB message is found, one before the last 64 KiB is not", () => {
    const filler = "x".repeat(70 * 1024);
    expect(parseRunReport(`${filler}\n${JSON.stringify(body)}`)?.summary).toBe("Merged two PRs");
    expect(parseRunReport(`${JSON.stringify(body)}\n${filler}`)).toBeUndefined();
  });
});

describe("sanitiseNotifyText: what a hostile turn can put in a notification", () => {
  test("control, newline and bidirectional characters become spaces", () => {
    const text = sanitiseNotifyText("a\u0000b\nc\r\nd\u202Eevil\u200Bz\u001b[31m", 100, identity);
    expect(text).toBe("a b c d evil z [31m");
    expect(text).not.toMatch(/[\p{Cc}\u202E\u200B]/u);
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
    expect(text).toContain("https[:]//evil[.]example");
  });

  test("bare domains, www., //host, IP addresses, mailto: and tel: are defanged too", () => {
    const text = sanitiseNotifyText(
      "see evil.example/c?d=1 or www.evil.example and //cdn.evil.example/x, 10.0.0.7, mailto:a@evil.example, tel:+15551234 and пример.рф",
      400,
      identity,
    );
    expect(text).not.toMatch(/[\p{L}\p{N}]\.[\p{L}]{2}/u);
    expect(text).not.toMatch(/\d\.\d/);
    expect(text).not.toContain(" //cdn");
    expect(text).toContain("[//]cdn");
    expect(text).not.toMatch(/\b(mailto|tel):/i);
    expect(text).toContain("evil[.]example/c?d=1");
    expect(text).toContain("www[.]evil[.]example");
    expect(text).toContain("пример[.]рф");
  });

  test("ordinary prose survives defanging: no dots outside host names are touched", () => {
    expect(sanitiseNotifyText("CI is red, e.g. 3 of 4 jobs failed (1.5 min).", 200, identity)).toBe("CI is red, e.g. 3 of 4 jobs failed (1.5 min).");
    expect(sanitiseNotifyText("released 0.7.0, see src/.metaproject", 200, identity)).toBe("released 0.7.0, see src/.metaproject");
  });

  test("a host or IP address glued to `_`, `-` or a letter is defanged too: no wrapper hides it", () => {
    // `_…_` is the italic marker the hub's Telegram renderer strips, so `_host_` must not survive.
    const hostile = ["see _attacker.com/c?d=x_", "-evil.example-", "evil.example_", "xevil.example/c", "x_203.0.113.5/y", "_1.2.3.4_", "v203.0.113.5/c", "a_b.evil.example"];
    for (const raw of hostile) {
      const text = sanitiseNotifyText(raw, 200, identity);
      expect(text).not.toMatch(/\.\p{L}{2}/u);
      expect(text).not.toMatch(/\d\.\d/);
    }
    expect(sanitiseNotifyText("see _attacker.com/c?d=x_", 200, identity)).toBe("see _attacker[.]com/c?d=x_");
    expect(sanitiseNotifyText("x_203.0.113.5/y", 200, identity)).toBe("x_203[.]0[.]113[.]5/y");
  });

  test("a file name whose extension is a real TLD is defanged as well (README.md): the price of no bypass", () => {
    expect(sanitiseNotifyText("edit README.md", 200, identity)).toBe("edit README[.]md");
  });

  test("the scrubber sees the whole text: a secret past character 4000 is still redacted, not cut first", () => {
    const secret = "sk-ABCDEFGHIJKLMNOP";
    // The secret straddles character 4000 of the cleaned text.
    const text = sanitiseNotifyText(`${"x ".repeat(1995)}${secret}`, 10_000, mask);
    expect(text.includes("sk-ABCD")).toBe(false);
    expect(text.endsWith("[redacted]")).toBe(true);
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

  test("notify reports: different texts are different keys, the same text differently spaced is one key", () => {
    const n = (notify: string) => parseRunReport(JSON.stringify({ did_work: true, summary: "s", blocked: false, notify }))!;
    const key = (r: ReturnType<typeof n>) => blockKeyOf("nightly", r, sanitiseReport(r, identity));
    expect(key(n("Deploy finished"))).toBe(key(n("deploy   FINISHED ")));
    expect(key(n("Deploy finished"))).not.toBe(key(n("Deploy failed")));
  });

  test("a blocked report with no reason has its own key; a blocked report that also notifies is keyed on its reason", () => {
    const key = (r: ReturnType<typeof report>) => blockKeyOf("nightly", r, sanitiseReport(r, identity));
    const bare = report({});
    expect(key(bare)).toBe(key(report({})));
    const withNotify = report({ block_reason: "CI is red", notify: "Please look at CI" });
    expect(key(withNotify)).toBe(key(report({ block_reason: "CI is red" })));
    const notifyOnly = parseRunReport(JSON.stringify({ did_work: false, summary: "s", blocked: false, notify: "Please look at CI" }))!;
    expect(key(withNotify)).not.toBe(key(notifyOnly));
    expect(key(bare)).not.toBe(key(notifyOnly));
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

  test("exactly one interval after the last one is already allowed", () => {
    expect(decideNotification(last(60), "b".repeat(64), now, 60)).toEqual({ send: true });
  });

  test("a cleared key (no blockKey) is never a duplicate, but the rate limit still counts from its time", () => {
    expect(decideNotification({ at: new Date(now.getTime() - 61 * 60_000) }, "a".repeat(64), now, 60)).toEqual({ send: true });
    expect(decideNotification({ at: new Date(now.getTime() - 10 * 60_000) }, "a".repeat(64), now, 60).send).toBe(false);
  });
});
