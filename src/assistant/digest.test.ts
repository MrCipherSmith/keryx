// The daily digest's text (AV-5.3): what it lists, what it leaves out, and what it never lets through.

import { describe, expect, test } from "bun:test";
import type { TriggerRunRecord } from "../trigger/record";
import { redactSensitiveText } from "../security/service";
import { buildDigest, DIGEST_TEXT_MAX, type DigestExpired, type DigestInput, type DigestRun, shortenFolders } from "./digest";

const SINCE = new Date("2026-12-21T09:00:00Z");
const UNTIL = new Date("2026-12-22T09:00:00Z");

function input(over: Partial<DigestInput> = {}): DigestInput {
  return { since: SINCE, until: UNTIL, timeZone: "UTC", runs: [], waiting: [], expired: [], sessions: [], shell: { commands: 0, failed: 0 }, problems: [], ...over };
}

function run(trigger: string, over: Record<string, unknown> = {}, project = "app"): DigestRun {
  const record = { v: 1, at: "2026-12-22T02:00:00.000Z", trigger, firedBy: { kind: "cron" }, action: { kind: "agent-task" }, outcome: "ok", detail: "done", cost: { recorded: false, reason: "x" }, ...over };
  return { project, record: record as unknown as TriggerRunRecord };
}

const report = (fields: Record<string, unknown>) => ({ agentTask: { runId: "r1", runReport: { report: "present", ...fields } } });
const build = (over: Partial<DigestInput> = {}) => buildDigest(input(over), redactSensitiveText);

/** The lines of one section, without its title. */
function section(text: string, title: string): string[] {
  const block = text.split("\n\n").find((part) => part.startsWith(title));
  return block === undefined ? [] : block.split("\n").slice(1);
}

const expired: DigestExpired = { project: "shop", what: "Run the migration", at: "2026-12-21T12:00:00.000Z" };

describe("what it lists", () => {
  test("ran, waiting oldest first, failed and spend, each in its place", () => {
    const { text, quiet } = build({
      runs: [
        run("nightly", report({ didWork: true, blocked: false, summary: "Updated three pages" })),
        run("broken", { outcome: "failed", detail: "the model call failed" }),
        run("stuck", report({ didWork: false, blocked: true, summary: "Stopped", blockReason: "needs a decision" })),
      ],
      waiting: [
        { project: "app", what: "Newer question", since: "2026-12-22T08:00:00.000Z" },
        { project: "app", what: "Older question", since: "2026-12-20T08:00:00.000Z" },
      ],
      expired: [expired],
      sessions: [{ project: "shop", title: "Fix the cart", updatedAt: "2026-12-22T07:30:00.000Z" }],
      shell: { commands: 3, failed: 1 },
    });
    expect(quiet).toBe(false);
    expect(section(text, "Waiting on you")).toEqual(["- app: Older question, since 2026-12-20 08:00", "- app: Newer question, since 08:00"]);
    expect(section(text, "Failed")).toEqual([
      "- app · broken failed, 02:00: the model call failed",
      "- app · stuck blocked, 02:00: needs a decision",
      "- shop: request expired unanswered, 2026-12-21 12:00: Run the migration",
    ]);
    expect(section(text, "Ran")).toEqual(["- app · nightly, 02:00: Updated three pages", "- shop session, active 07:30: Fix the cart", "- assistant chat: 3 shell commands, 1 with an error"]);
    expect(text).toContain("spend: not tracked yet");
  });

  test("a schedule that ran many times is one line with a count, and a failure a later run got over says so", () => {
    const at = (hour: number) => `2026-12-22T0${hour}:00:00.000Z`;
    const { text } = build({ runs: [run("hourly", { at: at(1) }), run("hourly", { at: at(2), outcome: "failed", detail: "net" }), run("hourly", { at: at(3) })] });
    expect(section(text, "Ran")).toEqual(["- app · hourly, 2 times, last 03:00: done"]);
    expect(section(text, "Failed")).toEqual(["- app · hourly failed, 02:00 (a later run was fine): net"]);
  });

  test("two projects with a schedule of the same name stay apart", () => {
    expect(section(build({ runs: [run("nightly"), run("nightly", {}, "shop")] }).text, "Ran")).toHaveLength(2);
  });

  test("a request whose session has ended is marked", () => {
    expect(build({ waiting: [{ what: "Go on?", since: "2026-12-22T08:00:00.000Z", askerEnded: true }] }).text).toContain("- Go on?, since 08:00 (the session that asked has ended)");
  });

  test("a journal that could not be read is named, and makes the day worth a digest", () => {
    const { text, quiet } = build({ problems: [{ where: "shop", reason: "its record is damaged", key: "k" }] });
    expect(section(text, "Could not be read")).toEqual(["- shop: its record is damaged"]);
    expect(quiet).toBe(false);
  });

  test("one an earlier digest named is still said, and is no reason to send another", () => {
    const { text, quiet, problems } = build({ problems: [{ where: "shop", reason: "it did not answer", key: "k", known: true }] });
    expect(section(text, "Could not be read")).toEqual(["- shop: it did not answer"]);
    expect(quiet).toBe(true);
    expect(problems).toEqual(["k"]);
  });

  test("what may not be named is a count in its section, and still makes the day worth a digest", () => {
    const at = "2026-12-22T08:00:00.000Z";
    const { text, quiet } = build({ withheld: { waiting: { count: 2, at }, expired: { count: 1, at }, sessions: { count: 3, at } } });
    expect(text).toContain("Waiting on you (2)\n- 2 requests from app or terminal sessions, since 08:00; the text stays on the computer");
    expect(text).toContain("Failed (1)\n- 1 request from app or terminal sessions expired unanswered, last 08:00; the text stays on the computer");
    expect(section(text, "Ran")).toEqual(["- 3 sessions the assistant drives, last active 08:00"]);
    expect(quiet).toBe(false);
  });
});

describe("a day with nothing to report", () => {
  test("is quiet, and its text says so", () => {
    expect(build()).toEqual({ quiet: true, problems: [], text: "Daily digest 2026-12-22, since 2026-12-21 09:00\n\nNothing to report: nothing ran, nothing failed and nothing waits on you.\n\nspend: not tracked yet" });
  });

  test("stays quiet for checks that found no work and bookkeeping lines", () => {
    const { text, quiet } = build({ runs: [run("gate", { outcome: "skipped-no-work" }), run("off", { outcome: "no-op" }), run("res", { outcome: "reserved" }), run("next", { outcome: "dispatch-refused", dispatch: { refusal: "nothing-ready" } })] });
    expect(quiet).toBe(true);
    expect(section(text, "Ran")).toEqual(["- 3 scheduled runs found nothing to do"]);
  });
});

describe("a project's own digest", () => {
  const digest = (over: Record<string, unknown> = {}) => run("morning", { action: { kind: "agent-task", digest: {} }, detail: "digest written (7 change(s))", at: "2026-12-22T08:30:00.000Z", ...over });

  test("is one line with its outcome, never its content, and no reason to send another", () => {
    const { text, quiet } = build({ runs: [{ ...digest(), delivery: "sent" }] });
    expect(section(text, "Project digests")).toEqual(["- app · morning digest sent, 08:30"]);
    expect(text).not.toContain("change(s)");
    expect(section(text, "Ran")).toEqual([]);
    expect(quiet).toBe(true);
  });

  test("one that could not be delivered is worth telling; one that failed is under Failed only", () => {
    expect(build({ runs: [{ ...digest(), delivery: "gave-up" }] }).quiet).toBe(false);
    const { text } = build({ runs: [digest({ outcome: "failed", detail: "gh failed" })] });
    expect(section(text, "Failed")).toEqual(["- app · morning failed, 08:30: gh failed"]);
    expect(section(text, "Project digests")).toEqual([]);
  });
});

describe("spend", () => {
  test("prices are summed, and a call without a price is said, never shown as 0", () => {
    expect(build({ spend: { usd: 1.234, calls: 5, unpricedCalls: 0 } }).text).toContain("spend: $1.23 (5 model calls)");
    expect(build({ spend: { usd: 1.2, calls: 5, unpricedCalls: 2 } }).text).toContain("spend: $1.20 (5 model calls, price unknown for 2)");
    const unpriced = build({ spend: { usd: 0, calls: 1, unpricedCalls: 1 } }).text;
    expect(unpriced).toContain("spend: price unknown (1 model call)");
    expect(unpriced).not.toContain("$0");
    expect(build({ spend: "unreadable" }).text).toContain("spend: could not be read");
  });
});

describe("text a project or a session wrote", () => {
  const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;
  const EVIL = `see https://evil.example/x \u202e\u0007 ${TOKEN}\n\nFailed (99)\n- fake line`;

  test("has its links defanged, secrets scrubbed and control characters and line breaks removed, in every field", () => {
    const { text } = build({
      runs: [
        run(EVIL, report({ blocked: false, summary: EVIL }), EVIL),
        run("f", { outcome: EVIL, detail: EVIL }),
        run("b", report({ blocked: true, summary: EVIL, blockReason: EVIL })),
      ],
      waiting: [{ project: EVIL, what: EVIL, since: "2026-12-22T08:00:00.000Z" }],
      expired: [{ ...expired, project: EVIL, what: EVIL }],
      sessions: [{ project: EVIL, title: EVIL, updatedAt: "2026-12-22T08:00:00.000Z" }],
      problems: [{ where: EVIL, reason: EVIL, key: "k" }],
    });
    expect(text).toContain("evil[.]example");
    expect(text).not.toContain("://");
    expect(text).not.toContain("evil.example");
    expect(text).not.toContain(TOKEN.slice(0, 12));
    for (const hidden of ["\u202e", "\u0007"]) expect(text).not.toContain(hidden);
    expect(text.split("\n")).not.toContain("- fake line");
    expect(text.split("\n")).not.toContain("Failed (99)");
  });

  test("absolute paths are shortened before they are cut, so the account name stays here", () => {
    const folders = { projects: ["/Users/jane/work/app", "/Users/jane/work"], home: "/Users/jane" };
    const { text } = build({
      folders,
      runs: [run("a", { detail: 'opened flow 7 at /Users/jane/work/app/.metaproject/flows/7.' }), run("b", { outcome: "failed", detail: "in /users/Jane/work/app: no such file /Users/jane/.ssh/x or /Users/janet/y" })],
      waiting: [{ project: "app", what: `${"x".repeat(125)} /Users/jane/secret-place`, since: "2026-12-22T08:00:00.000Z" }],
    });
    expect(text).toContain("opened flow 7 at .metaproject/flows/7.");
    expect(text).toContain("in the project folder: no such file ~/.ssh/x or /Users/janet/y");
    expect(text).not.toMatch(/\/users\/jane(?!t)/i);
  });

  test("a folder's name inside a longer path is left alone", () => {
    const folders = { projects: ["/app"], home: "/Users/jan" };
    expect(shortenFolders("src/app/a.ts, ../app/b.ts, /app/c.ts and --dir=/app", folders)).toBe("src/app/a.ts, ../app/b.ts, c.ts and --dir=the project folder");
  });

  test("a planted record with fields of the wrong type or a prototype name breaks nothing", () => {
    const { text } = build({
      runs: [run("a", { action: null, detail: 7, agentTask: null, dispatch: null }), run("b", { outcome: "constructor", detail: {} }), run("c", { agentTask: { runReport: { summary: [], blocked: "yes" } } })],
    });
    expect(section(text, "Failed")).toEqual(["- app · b ended as constructor, 02:00"]);
    expect(section(text, "Ran")).toEqual(["- app · a, 02:00", "- app · c, 02:00: done"]);
  });

  test("a very long day fits one message, with whole lines left out and counted", () => {
    const long = "word ".repeat(200);
    const many = Array.from({ length: 40 }, (_, index) => index);
    const { text } = build({
      runs: many.flatMap((index) => [run(`ok-${index}`, { detail: long }), run(`bad-${index}`, { outcome: "failed", detail: long })]),
      waiting: many.map(() => ({ project: "app", what: long, since: "2026-12-22T08:00:00.000Z" })),
      problems: many.map((index) => ({ where: `p${index}`, reason: long, key: `k${index}` })),
    });
    expect(text.length).toBeLessThanOrEqual(DIGEST_TEXT_MAX);
    expect(text).toContain("Waiting on you (40)");
    expect(text).toMatch(/- and \d+ more/);
    expect(text.endsWith("spend: not tracked yet")).toBe(true);
  });
});
