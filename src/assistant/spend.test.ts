// The spend ledger and its reader (ADR-0006 S1). The ACP server's side is `src/acp/spend-tap.server.test.ts`, the verb is
// in `src/commands/assistant.test.ts`, and the chat → project session case is `test/scenarios/assistant/spend.scenario.test.ts`.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import { registerProject } from "../lib/project-registry";
import { appendTriggerRunRecord, NO_MODEL_COST } from "../trigger/record";
import { assistantDrivenPath } from "./paths";
import { dayWindow, lastDaysWindow, readSpend, renderSpendText, spendWords, type SpendReport, type SpendWindow } from "./spend";
import { localDay, pruneSpendLedger, recordDrivenSession, recordSpend, SPEND_KEEP_DAYS, spendDirPath, type SpendCall, type SpendLedgerOptions } from "./spend-ledger";

let dir: string;
let failures: string[];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-spend-"));
  failures = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ON = { KERYX_SPEND_LEDGER: "1" };
/** An hour of December `day`, 2026, local time: the day files are named by the local date. */
const dec = (day: number, hour = 12): Date => new Date(2026, 11, day, hour);
const options = (at: Date): SpendLedgerOptions & { dir: string } => ({ env: ON, dataDir: dir, configDir: dir, dir, now: () => at, onError: (message) => failures.push(message) });
const usd = (amount: number) => ({ inputTokens: 1000, outputTokens: 100, cost: { amount, currency: "USD" } });
const call = (over: Partial<SpendCall> = {}): SpendCall => ({ sessionId: "s1", projectRoot: "/work/alpha", surface: "acp", provider: "openrouter", model: "m", usage: usd(1), ...over });
const read = (window: SpendWindow): Promise<SpendReport> => readSpend(window, { dir });
const dayFile = (at: Date): string => path.join(spendDirPath(dir), `${localDay(at)}.jsonl`);
const linesOf = (at: Date): Record<string, unknown>[] => readFileSync(dayFile(at), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
const DAY20 = dayWindow("2026-12-20")!;

describe("recordSpend", () => {
  test("a line says who called which model, with the tokens and the provider's own charge, in an owner-only file of the day", () => {
    recordSpend(call({ turnId: "t1", usage: { ...usd(0.25), cacheReadTokens: 400 } }), options(dec(20)));
    expect(failures).toEqual([]);
    expect(linesOf(dec(20))).toEqual([
      {
        v: 1, at: dec(20).toISOString(), day: "2026-12-20", sessionId: "s1", turnId: "t1", projectRoot: "/work/alpha", surface: "acp", provider: "openrouter", model: "m",
        tokens: { in: 1000, out: 100, cacheRead: 400, cacheWrite: 0 }, costUsd: 0.25, costBasis: "provider-reported",
      },
    ]);
    expect(statSync(dayFile(dec(20))).mode & 0o777).toBe(0o600);
  });

  test("a model with a known price is estimated from its profile; what keryx cannot price is null, never 0", async () => {
    await setModelCapabilityField("openai", "priced", { path: "price.input", value: 4 }, dir);
    await setModelCapabilityField("openai", "priced", { path: "price.output", value: 10 }, dir);
    const priced = { provider: "openai", model: "priced" };
    recordSpend(call({ ...priced, usage: { inputTokens: 1_000_000, outputTokens: 200_000 } }), options(dec(20)));
    expect(linesOf(dec(20))[0]).toMatchObject({ costUsd: 6, costBasis: "profile-estimate" });

    const unpriced: Partial<SpendCall>[] = [
      { provider: "openai", model: "nobody-knows", usage: { inputTokens: 5, outputTokens: 5 } },
      // Half a count, an empty report, another currency, and an external agent's run on a model keryx does know.
      { ...priced, usage: { inputTokens: 5 } },
      { ...priced, usage: { inputTokens: 0, outputTokens: 0 } },
      { provider: "x", usage: { cost: { amount: 3, currency: "EUR" } } },
      { ...priced, usage: { inputTokens: 5, outputTokens: 5 }, estimate: false },
    ];
    for (const over of unpriced) recordSpend(call(over), options(dec(21)));
    expect(linesOf(dec(21)).map((line) => [line["costUsd"], line["costBasis"]])).toEqual(unpriced.map(() => [null, "unknown"]));
    expect(linesOf(dec(21))[3]?.["tokens"]).toBeNull();
  });

  test("with the flag off nothing is written, not even a folder", () => {
    for (const env of [{ KERYX_SPEND_LEDGER: "" }, { KERYX_SPEND_LEDGER: "0" }]) {
      recordSpend(call(), { ...options(dec(20)), env });
      recordDrivenSession({ at: dec(20), sessionId: "s1", project: "/work/alpha" }, { ...options(dec(20)), env });
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test("with nothing set it is written: the ledger is on by default", () => {
    recordSpend(call(), { ...options(dec(20)), env: {} });
    expect(linesOf(dec(20))).toHaveLength(1);
  });

  test("a write that fails is reported and does not throw, even when the reporter does", () => {
    mkdirSync(dayFile(dec(20)), { recursive: true });
    recordSpend(call(), options(dec(20)));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("spend ledger: a model call was not recorded");
    expect(() => recordSpend(call(), { ...options(dec(20)), onError: () => { throw new Error("log is gone"); } })).not.toThrow();
  });

  test("a FIFO in the file's place does not hold the call up", async () => {
    mkdirSync(spendDirPath(dir), { recursive: true, mode: 0o700 });
    expect(await Bun.spawn(["mkfifo", dayFile(dec(20))]).exited).toBe(0);
    recordSpend(call(), options(dec(20)));
    expect(failures).toHaveLength(1);
  });

  test("processes appending at once leave every line whole", async () => {
    const writers = 4;
    const each = 150;
    const go = path.join(dir, "go");
    const script = path.join(dir, "writer.ts");
    writeFileSync(
      script,
      `import { existsSync, writeFileSync } from "node:fs";
       import { recordSpend } from ${JSON.stringify(path.join(import.meta.dir, "spend-ledger.ts"))};
       const name = process.argv[2];
       const at = new Date(2026, 11, 20, 12);
       writeFileSync(${JSON.stringify(dir)} + "/ready-" + name, "");
       while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(1);
       for (let n = 0; n < ${each}; n++) recordSpend(
         { sessionId: name + "-" + n, projectRoot: "/work/" + "x".repeat(300), surface: "acp", provider: "openrouter", model: "m", usage: { cost: { amount: 1, currency: "USD" } } },
         { env: { KERYX_SPEND_LEDGER: "1" }, dataDir: ${JSON.stringify(dir)}, now: () => at, onError: (message) => { console.error(message); process.exitCode = 1; } });`,
    );
    const names = Array.from({ length: writers }, (_, n) => `w${n}`);
    const children = names.map((name) => Bun.spawn([process.execPath, script, name], { stderr: "inherit" }));
    // All of them are up before any writes, so their appends overlap.
    while (!names.every((name) => existsSync(path.join(dir, `ready-${name}`)))) await Bun.sleep(5);
    writeFileSync(go, "");
    expect(await Promise.all(children.map((child) => child.exited))).toEqual(names.map(() => 0));
    const ids = linesOf(dec(20)).map((line) => line["sessionId"]);
    expect(ids).toHaveLength(writers * each);
    expect(new Set(ids).size).toBe(writers * each);
    const report = await read(DAY20);
    expect(report.problems).toEqual([]);
    expect(report.total).toMatchObject({ calls: writers * each, usd: writers * each });
  }, 60_000);
});

describe("a writer that dies mid-line while others append", () => {
  test("costs no other process a record, whenever it happens", async () => {
    const [writers, each] = [4, 150];
    const go = path.join(dir, "go");
    const start = (name: string, body: string): Bun.Subprocess => {
      const script = path.join(dir, `${name}.ts`);
      writeFileSync(
        script,
        `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
         import { recordSpend } from ${JSON.stringify(path.join(import.meta.dir, "spend-ledger.ts"))};
         writeFileSync(${JSON.stringify(dir)} + "/ready-${name}", "");
         while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(1);
         ${body}`,
      );
      return Bun.spawn([process.execPath, script], { stderr: "inherit" });
    };
    // What a dead writer leaves: the start of a record. It lands at every point of the others' appends.
    recordSpend(call({ sessionId: "first" }), options(dec(20)));
    const stop = path.join(dir, "stop");
    const tearing = start("tearing", `while (!existsSync(${JSON.stringify(stop)})) for (let n = 0; n < 20; n++) appendFileSync(${JSON.stringify(dayFile(dec(20)))}, '{"v":1,"at":"2026-');`);
    const good = Array.from({ length: writers }, (_, w) =>
      start(`good${w}`, `for (let n = 0; n < ${each}; n++) recordSpend(
        { sessionId: "good${w}-" + n, projectRoot: "/work", surface: "acp", provider: "openrouter", model: "m", usage: { cost: { amount: 1, currency: "USD" } } },
        { env: { KERYX_SPEND_LEDGER: "1" }, dataDir: ${JSON.stringify(dir)}, now: () => new Date(2026, 11, 20, 12), onError: (message) => { console.error(message); process.exitCode = 1; } });`));
    const names = ["tearing", ...good.map((_, w) => `good${w}`)];
    while (!names.every((name) => existsSync(path.join(dir, `ready-${name}`)))) await Bun.sleep(5);
    writeFileSync(go, "");
    expect(await Promise.all(good.map((child) => child.exited))).toEqual(good.map(() => 0));
    writeFileSync(stop, "");
    await tearing.exited;
    const report = await read(DAY20);
    expect(report.total).toMatchObject({ calls: writers * each + 1, usd: writers * each + 1 });
    expect(report.incomplete).toBe(true);
  }, 60_000);

  test("blank lines are no damage", async () => {
    recordSpend(call(), options(dec(20)));
    writeFileSync(dayFile(dec(20)), `\n\n${readFileSync(dayFile(dec(20)), "utf8")}\n\n`);
    expect(await read(DAY20)).toMatchObject({ incomplete: false, problems: [], total: { calls: 1 } });
  });
});

describe("pruneSpendLedger", () => {
  test(`deletes day files older than ${SPEND_KEEP_DAYS} days and nothing else`, () => {
    const folder = spendDirPath(dir);
    mkdirSync(folder, { recursive: true });
    const daysAgo = (days: number): string => `${localDay(dec(20 - days))}.jsonl`;
    for (const name of [daysAgo(0), daysAgo(SPEND_KEEP_DAYS), daysAgo(SPEND_KEEP_DAYS + 1), "notes.jsonl"]) writeFileSync(path.join(folder, name), "");
    pruneSpendLedger({ dataDir: dir, now: dec(20) });
    expect(readdirSync(folder).sort()).toEqual([daysAgo(SPEND_KEEP_DAYS), daysAgo(0), "notes.jsonl"].sort());
  });

  test("no folder is not an error", () => {
    expect(() => pruneSpendLedger({ dataDir: path.join(dir, "none") })).not.toThrow();
  });
});

/** Dec 19: alpha 1. Dec 20: alpha s1 2 and s2 4, beta s3 8 and one unpriced call. Dec 21: alpha 16. */
function fixture(): void {
  const beta = { sessionId: "s3", projectRoot: "/work/beta" };
  recordSpend(call({ usage: usd(1) }), options(dec(19)));
  recordSpend(call({ usage: usd(2) }), options(dec(20)));
  recordSpend(call({ sessionId: "s2", usage: usd(4) }), options(dec(20)));
  recordSpend(call({ ...beta, usage: usd(8) }), options(dec(20)));
  recordSpend(call({ ...beta, provider: "x", model: "unpriced", usage: { inputTokens: 1200, outputTokens: 34 } }), options(dec(20)));
  recordSpend(call({ usage: usd(16) }), options(dec(21)));
}

describe("readSpend", () => {
  test("a day's figures per project and per session", async () => {
    fixture();
    const report = await read(DAY20);
    expect(report.total).toMatchObject({ calls: 4, usd: 14, unpricedCalls: 1, unpricedTokens: { in: 1200, out: 34 } });
    expect(report.projects.map((row) => [row.projectRoot, row.usd, row.calls])).toEqual([["/work/beta", 8, 2], ["/work/alpha", 6, 2]]);
    expect(report.sessions.map((row) => [row.sessionId, row.usd, row.group])).toEqual([["s3", 8, "own"], ["s2", 4, "own"], ["s1", 2, "own"]]);
    expect(report.problems).toEqual([]);
  });

  test("a window over several days has a row per day, starts at `since` and leaves `until` out", async () => {
    fixture();
    const all = await read(lastDaysWindow(3, dec(21, 13)));
    expect(all.days.map((row) => [row.day, row.usd])).toEqual([["2026-12-19", 1], ["2026-12-20", 14], ["2026-12-21", 16]]);
    expect((await read({ since: dec(20), until: dec(21) })).total.usd).toBe(14);
    expect((await read(lastDaysWindow(1, dec(21, 13)))).total.usd).toBe(16);
  });

  test("a call is found by its own time when its file has another time zone's date", async () => {
    recordSpend(call({ usage: usd(5) }), options(dec(20)));
    writeFileSync(dayFile(dec(21)), readFileSync(dayFile(dec(20))), { mode: 0o600 });
    rmSync(dayFile(dec(20)));
    expect((await read(DAY20)).total.usd).toBe(5);
  });

  test("a session's calls are the assistant's from its first send on; before it they are the operator's own", async () => {
    const chat = { sessionId: "chat", projectRoot: "/a" };
    recordSpend(call({ ...chat, surface: "assistant-chat", usage: usd(1) }), options(dec(20, 9)));
    recordSpend(call({ ...chat, surface: "child", parentSurface: "assistant-chat", usage: usd(2) }), options(dec(20, 9)));
    recordSpend(call({ usage: usd(4) }), options(dec(20, 9)));
    recordDrivenSession({ at: dec(20, 15), sessionId: "s1", project: "/work/alpha" }, options(dec(20)));
    recordDrivenSession({ at: dec(20, 10), sessionId: "s1", project: "/work/alpha" }, options(dec(20)));
    recordSpend(call({ usage: usd(8) }), options(dec(20, 10)));
    recordSpend(call({ surface: "child", parentSurface: "acp", usage: usd(16) }), options(dec(20, 11)));
    recordSpend(call({ sessionId: null, surface: "external", usage: usd(32) }), options(dec(20, 11)));
    const report = await read(DAY20);
    expect([report.groups.assistant.usd, report.groups.driven.usd, report.groups.own.usd, report.groups.external.usd]).toEqual([3, 24, 4, 32]);
    expect(report.assistantTotal.usd).toBe(27);
    expect(report.sessions.filter((row) => row.sessionId === "s1").map((row) => [row.group, row.usd])).toEqual([["driven", 24], ["own", 4]]);
  });

  test("a day file that cannot be read is named, and the total is not shown as $0", async () => {
    mkdirSync(dayFile(dec(20)), { recursive: true });
    const report = await read(DAY20);
    expect(report.incomplete).toBe(true);
    expect(report.problems.join("\n")).toContain("spend/2026-12-20.jsonl could not be read");
    const text = renderSpendText(report, "project");
    expect(text).toContain("Assistant total: unknown, the ledger could not be read in full");
    expect(text).toContain("warning: spend/2026-12-20.jsonl");
    expect(text).not.toContain("$0");
    // Another day's report is whole.
    expect((await read(dayWindow("2026-12-22")!)).incomplete).toBe(false);
  });

  test("a damaged line is counted and named, and the good ones still add up", async () => {
    recordSpend(call({ usage: usd(2) }), options(dec(20)));
    writeFileSync(dayFile(dec(20)), `${readFileSync(dayFile(dec(20)), "utf8")}{half a li\n{"v":1,"at":"2026-12-20T10:00:00Z","costUsd":"0"}\n`);
    const report = await read(DAY20);
    expect(report.total.usd).toBe(2);
    expect(report.problems).toEqual(["spend/2026-12-20.jsonl: 2 line(s) could not be read and are missing here"]);
    expect(report.incomplete).toBe(true);
  });

  test("a writer that died mid-line loses its own line only: the next call starts a new one", async () => {
    recordSpend(call({ usage: usd(2) }), options(dec(20)));
    writeFileSync(dayFile(dec(20)), `${readFileSync(dayFile(dec(20)), "utf8")}{"v":1,"at":"2026-12-`);
    recordSpend(call({ usage: usd(5) }), options(dec(20)));
    const report = await read(DAY20);
    expect(report.total).toMatchObject({ usd: 7, calls: 2 });
    expect(report.problems).toEqual(["spend/2026-12-20.jsonl: 1 line(s) could not be read and are missing here"]);
  });

  test.each(["project", "session", "day"] as const)("a cut last line makes the report incomplete, and the rows by %s say it too", async (by) => {
    recordSpend(call({ usage: usd(2) }), options(dec(20)));
    writeFileSync(dayFile(dec(20)), `${readFileSync(dayFile(dec(20)), "utf8")}{"v":1,"at":"2026-12-`);
    const report = await read(DAY20);
    expect(report.incomplete).toBe(true);
    const rows = renderSpendText(report, by).split("everything above:\n")[1]!.split("\n").filter((line) => line.startsWith("  "));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEndWith("$2.00 (1 call), incomplete");
  });

  test("an unreadable list of driven sessions is named", async () => {
    mkdirSync(assistantDrivenPath(dir), { recursive: true });
    expect((await read(DAY20)).problems.join("\n")).toContain("a session the assistant drove may be shown as your own");
  });

  test("with that list damaged the assistant total is incomplete, unless no call could be a driven one", async () => {
    mkdirSync(assistantDrivenPath(dir), { recursive: true });
    recordSpend(call({ surface: "assistant-chat", sessionId: "chat" }), options(dec(20)));
    expect(renderSpendText(await read(DAY20), "project")).toContain("Assistant total: $1.00 (1 call)\n");
    recordSpend(call({ usage: usd(4) }), options(dec(20)));
    const text = renderSpendText(await read(DAY20), "project");
    expect(text).toContain("Assistant total: $1.00 (1 call), incomplete");
    expect(text).toContain("sessions it drives: unknown");
    expect(text).toContain("your own sessions: $4.00 (1 call), incomplete");
    expect(text).toContain("assistant chat: $1.00 (1 call)\n");
  });

  test("unattended runs are listed apart and are in no total", async () => {
    const project = path.join(dir, "gamma");
    mkdirSync(path.join(project, ".metaproject"), { recursive: true });
    expect(registerProject(project, { dir }).ok).toBe(true);
    const run = { trigger: "nightly", firedBy: { kind: "schedule", cron: "0 2 * * *" }, action: { kind: "rebuild" }, outcome: "ok", detail: "", cost: NO_MODEL_COST } as const;
    for (const day of [18, 20]) await appendTriggerRunRecord(project, { ...run, at: dec(day).toISOString() });
    const report = await read(DAY20);
    expect(report.unattended).toHaveLength(1);
    expect(report.unattended[0]).toMatchObject({ runs: 1 });
    expect(report.total.calls).toBe(0);
    expect(renderSpendText(report, "project")).toContain("Unattended runs (their own ledger, in no total above):");
  });

  test("no ledger at all is a real $0, and reading creates nothing", async () => {
    const report = await read(DAY20);
    expect(report.incomplete).toBe(false);
    expect(renderSpendText(report, "project")).toContain("Assistant total: $0.00 (no calls)");
    expect(existsSync(spendDirPath(dir))).toBe(false);
  });
});

describe("words", () => {
  test("an unpriced call is said with its tokens and never reads as $0", () => {
    const totals = { calls: 3, usd: 1.5, unpricedCalls: 1, tokens: { in: 3000, out: 60 }, unpricedTokens: { in: 1200, out: 34 }, unpricedWithoutTokens: 0 };
    expect(spendWords(totals)).toBe("$1.50 (3 calls), plus 1 call unpriced (1.2K in, 34 out tokens)");
    expect(spendWords({ ...totals, calls: 1, usd: null })).toBe("price unknown: 1 call unpriced (1.2K in, 34 out tokens)");
    expect(spendWords({ ...totals, usd: 0.0004, unpricedCalls: 0 })).toBe("$0.0004 (3 calls)");
  });

  test("token counts nobody reported are said as unknown, never as 0", () => {
    const none = { in: 0, out: 0 };
    const totals = { calls: 2, usd: null, unpricedCalls: 2, tokens: none, unpricedTokens: none, unpricedWithoutTokens: 2 };
    expect(spendWords(totals)).toBe("price unknown: 2 calls unpriced (tokens unknown)");
    expect(spendWords({ ...totals, calls: 3, unpricedCalls: 3, unpricedTokens: { in: 12, out: 3 } })).toBe("price unknown: 3 calls unpriced (12 in, 3 out tokens; tokens unknown for 2)");
  });

  test("a date that does not exist is no window", () => {
    expect(dayWindow("2026-02-30")).toBeUndefined();
    expect(dayWindow("20-12-2026")).toBeUndefined();
  });
});
