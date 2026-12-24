// What the daily digest reads (AV-5.3): the real journals in a temp folder, and what it says when one cannot be read.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliveryPath } from "../scheduler/digest-delivery";
import { createSession } from "../session/store";
import { appendTriggerRunRecord, triggerRunsPath, type TriggerRunRecord } from "../trigger/record";
import { addressBookPath, writeAddressBook, type AddressBookEntry } from "./address-book";
import { submitRequest } from "./broker";
import { collectDigest, readDigest, type DigestSourceOptions } from "./digest-sources";
import { assistantDrivenPath, assistantRequestsJournalPath, assistantShellAuditJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { saveSessionTopic } from "./session-topics";
import { fileShellAuditStore, ShellAuditJournal } from "./shell-audit";
import { createErrandPublisher, ERRAND_IDLE_MS } from "./errand-publisher";
import { startErrand } from "./errands";
import { createLimitGuard } from "./limit-guard";
import { chatSpent, limitOf, LIMITS_ON } from "./limits.test-helpers";
import { localDay, recordDrivenSession, recordSpend, spendDirPath } from "./spend-ledger";
import { FakeBotApi } from "../remote/fake-bot-api";
import { makeDir, request, TELEGRAM } from "./telegram.test-helpers";
import { setAssistantConfigValue } from "./config-write";

const UNTIL = new Date("2026-12-22T09:00:00Z");
const SINCE = new Date("2026-12-21T09:00:00Z");
const IN = "2026-12-22T02:00:00.000Z";
const BEFORE = "2026-12-21T08:59:00.000Z";

let base: string;
let dir: string;

beforeEach(() => {
  base = realpathSync(makeDir("digest-sources"));
  dir = path.join(base, "keryx");
  mkdirSync(dir);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function project(name: string): string {
  const folder = path.join(base, name);
  mkdirSync(path.join(folder, ".metaproject"), { recursive: true });
  writeFileSync(path.join(folder, ".metaproject", "index.md"), "# Index\n");
  return folder;
}

function book(...entries: (Partial<AddressBookEntry> & { path: string })[]): void {
  writeAddressBook(dir, {
    schemaVersion: 1,
    refreshedAt: IN,
    projects: entries.map((entry) => ({ handle: path.basename(entry.path), name: path.basename(entry.path), sources: ["registry"], ...entry })),
    skipped: 0,
    warnings: [],
  });
}

async function ran(folder: string, trigger: string, over: Record<string, unknown> = {}): Promise<void> {
  const record = { at: IN, trigger, firedBy: { kind: "cron" }, action: { kind: "agent-task" }, outcome: "ok", detail: "done", cost: { recorded: false, reason: "x" }, ...over };
  expect((await appendTriggerRunRecord(folder, record as unknown as Omit<TriggerRunRecord, "v">)).status).toBe("appended");
}

const options = (over: Partial<DigestSourceOptions> = {}): DigestSourceOptions => ({ dir, since: SINCE, until: UNTIL, timeZone: "UTC", env: { KERYX_ASSISTANT_LIMITS: "0", KERYX_SPEND_LEDGER: "0" }, isAlive: () => true, dataDir: path.join(base, "data"), ...over });

describe("scheduled runs", () => {
  test("of every project in the book, and only the window's", async () => {
    const [app, shop] = [project("app"), project("shop")];
    book({ path: app }, { path: shop });
    await ran(app, "nightly");
    await ran(app, "old", { at: BEFORE });
    await ran(app, "future", { at: "2026-12-22T09:00:01.000Z" });
    await ran(shop, "weekly");
    const { runs, problems } = await collectDigest(options());
    expect(runs.map((run) => `${run.project}/${run.record.trigger}`).sort()).toEqual(["app/nightly", "shop/weekly"]);
    expect(problems).toEqual([]);
  });

  test("a project whose record is damaged is named, and the lines that parse still count", async () => {
    const [app, shop] = [project("app"), project("shop")];
    book({ path: app }, { path: shop });
    await ran(app, "nightly");
    await ran(shop, "weekly");
    appendFileSync(triggerRunsPath(shop), "{torn\n");
    const { text } = await readDigest(options());
    expect(text).toContain("app · nightly");
    expect(text).toContain("shop · weekly");
    expect(text).toContain("Could not be read (1)\n- shop: its record of scheduled runs is damaged (1 unreadable line)");
    expect(text).not.toContain(base);
  });

  test("a folder that does not answer is named after the deadline, and a stale one is not touched", async () => {
    const [app, hung, gone] = [project("app"), project("hung"), project("gone")];
    book({ path: app }, { path: hung }, { path: gone, stale: true });
    const touched: string[] = [];
    const { problems } = await collectDigest(
      options({
        projectTimeoutMs: 20,
        readRuns: (folder) => {
          touched.push(path.basename(folder));
          return folder === hung ? new Promise(() => undefined) : Promise.resolve({ state: "absent", path: folder });
        },
      }),
    );
    expect(problems.map((problem) => problem.where).sort()).toEqual(["gone", "hung"]);
    expect(touched).not.toContain("gone");
  });

  test("a run record tracked in git is counted once, not again in the project's worktree", async () => {
    const [app, tree] = [project("app"), project("app-tree")];
    book({ path: app }, { path: tree, worktree: true });
    await ran(app, "nightly", { agentTask: { runId: "r1" } });
    await ran(tree, "nightly", { agentTask: { runId: "r1" } });
    await ran(tree, "own");
    expect((await collectDigest(options())).runs.map((run) => `${run.project}/${run.record.trigger}`).sort()).toEqual(["app-tree/own", "app/nightly"]);
  });

  test("with no address book the registered projects are found without writing one", async () => {
    const app = project("app");
    const { registerProject } = await import("../lib/project-registry");
    registerProject(app, { dir, displayName: "app" });
    await ran(app, "nightly");
    expect((await collectDigest(options())).runs).toHaveLength(1);
    expect(existsSync(addressBookPath(dir))).toBe(false);
  });

  test("a project digest carries what its delivery queue says about that run", async () => {
    const app = project("app");
    book({ path: app });
    await ran(app, "morning", { action: { kind: "agent-task", digest: {} }, agentTask: { runId: "d1" } });
    const file = deliveryPath(app, "morning");
    mkdirSync(path.dirname(file), { recursive: true });
    const state = (runId: string) => writeFileSync(file, JSON.stringify({ version: 1, pending: [], last: { at: IN, runId, status: "sent", detail: "x" } }));
    state("d1");
    expect((await readDigest(options())).text).toContain("- app · morning digest sent, 02:00");
    state("another-run");
    expect((await readDigest(options())).text).toContain("- app · morning digest ran, 02:00");
  });
});

describe("damage is news once", () => {
  const next = (reported: readonly string[], over: Partial<DigestSourceOptions> = {}) => readDigest(options({ reported: new Set(reported), ...over }));

  test("a torn line in a run record: named once, its other runs listed every day, a second torn line named again", async () => {
    const app = project("app");
    book({ path: app });
    mkdirSync(path.dirname(triggerRunsPath(app)), { recursive: true });
    writeFileSync(triggerRunsPath(app), "{torn\n");
    const first = await readDigest(options());
    expect(first.quiet).toBe(false);
    expect(first.problems.map((key) => /^damage:[0-9a-f]{32}$/.test(key))).toEqual([true]);
    expect(await next(first.problems)).toMatchObject({ quiet: true, problems: [] });
    await ran(app, "nightly");
    const later = await next(first.problems);
    expect(later.text).toContain("app · nightly");
    expect(later.text).not.toContain("Could not be read");
    appendFileSync(triggerRunsPath(app), "{torn again\n");
    expect((await next(first.problems)).problems).toHaveLength(1);
  });

  test("a folder that never answers: named every time, and a reason to send only the first", async () => {
    const gone = project("gone");
    book({ path: gone, stale: true });
    const first = await readDigest(options());
    expect(first.quiet).toBe(false);
    const second = await next(first.problems);
    expect(second.quiet).toBe(true);
    expect(second.text).toContain("- gone: its folder did not answer");
  });

  test("the other journals: request journal, inbox row, shell audit, session topics, a session, a delivery record", async () => {
    const app = project("app");
    book({ path: app });
    const dataDir = path.join(base, "data");
    const driven = createSession({ cwd: app, title: "Cart", dataDir });
    saveSessionTopic(dir, { sessionId: driven.summary.id, project: app, chatId: -1, threadId: 5, name: "app · cart" });
    const topics = path.join(dir, "assistant", "session-topics.json");
    const stored = JSON.parse(readFileSync(topics, "utf8")) as { records: unknown[] };
    writeFileSync(topics, JSON.stringify({ ...stored, records: [...stored.records, { sessionId: 7 }] }), { mode: 0o600 });
    writeFileSync(path.join(driven.dir, "summary.json"), "{torn");
    ensureAssistantDir(dir, JOURNAL_DIRNAME);
    writeFileSync(assistantRequestsJournalPath(dir), "{torn\n", { mode: 0o600 });
    writeFileSync(assistantShellAuditJournalPath(dir), "{torn\n", { mode: 0o600 });
    expect(submitRequest(request("r1"), dir)).toEqual({ ok: true });
    const inbox = readdirSync(path.join(dir, "assistant"), { recursive: true }).map(String).find((file) => file.endsWith("r1.json")) as string;
    writeFileSync(path.join(dir, "assistant", inbox), "{torn", { mode: 0o600 });
    await ran(app, "morning", { action: { kind: "agent-task", digest: {} }, agentTask: { runId: "d1" } });
    mkdirSync(path.dirname(deliveryPath(app, "morning")), { recursive: true });
    writeFileSync(deliveryPath(app, "morning"), "{torn");

    const first = await collectDigest(options());
    expect(first.problems.map((problem) => `${problem.where}: ${problem.reason}`).sort()).toEqual([
      "app: 1 session the assistant drives cannot be read",
      "app: the delivery record of its digest morning cannot be read",
      "driven sessions: their list is damaged, so sessions may be missing here",
      "request inbox: 1 waiting request cannot be read",
      "request journal: it is damaged, so requests may be missing here",
      "shell audit journal: it is damaged, so shell commands may be missing here",
    ]);
    const text = await readDigest(options());
    expect(text.text).toContain("app · morning digest ran, delivery unknown");
    // A file that gave nothing stays named; the rest is in the digest, so its damage is not said again.
    const second = await next(text.problems);
    expect(second.quiet).toBe(true);
    expect(second.problems.map((key) => key.split(":")[0])).toEqual(["missing", "missing", "missing"]);
    for (const still of ["delivery record", "waiting request", "session the assistant drives cannot"]) expect(second.text).toContain(still);
  });

  test("a delivery record with one bad row is damage, named once", async () => {
    const app = project("app");
    book({ path: app });
    await ran(app, "morning", { action: { kind: "agent-task", digest: {} }, agentTask: { runId: "d1" } });
    mkdirSync(path.dirname(deliveryPath(app, "morning")), { recursive: true });
    writeFileSync(deliveryPath(app, "morning"), JSON.stringify({ version: 1, pending: [{}] }));
    const first = await readDigest(options());
    expect(first.text).toContain("the delivery record of its digest morning is damaged");
    expect((await next(first.problems)).problems).toEqual([]);
  });

  test.each([
    ["request journal", () => assistantRequestsJournalPath(dir)],
    ["shell audit journal", () => assistantShellAuditJournalPath(dir)],
    ["driven sessions", () => path.join(dir, "assistant", "session-topics.json")],
  ])("%s that cannot be read as a whole stays named in later digests", async (where, file) => {
    book();
    ensureAssistantDir(dir, JOURNAL_DIRNAME);
    // A folder in its place: there, and not readable, whoever runs the test.
    mkdirSync(file());
    const first = await readDigest(options());
    expect(first.quiet).toBe(false);
    const second = await next(first.problems);
    expect(second.quiet).toBe(true);
    expect(second.text).toContain(`- ${where}: `);
    expect(second.problems.map((key) => key.split(":")[0])).toEqual(["missing"]);
  });

  test("a delivery record that cannot be read as a whole stays named too", async () => {
    const app = project("app");
    book({ path: app });
    await ran(app, "morning", { action: { kind: "agent-task", digest: {} }, agentTask: { runId: "d1" } });
    mkdirSync(deliveryPath(app, "morning"), { recursive: true });
    const first = await readDigest(options());
    expect((await next(first.problems)).text).toContain("- app: the delivery record of its digest morning cannot be read");
  });

  test("a whole session-topics file that is no JSON is named too", async () => {
    book();
    ensureAssistantDir(dir);
    writeFileSync(path.join(dir, "assistant", "session-topics.json"), "{torn", { mode: 0o600 });
    expect((await collectDigest(options())).problems.map((problem) => problem.where)).toEqual(["driven sessions"]);
  });
});

describe("requests", () => {
  /** The inbox row the relay writes when it hands the record to the operator. */
  const relayed = (registryId: string, row: string) => expect(submitRequest(request(row, { registryId }), dir)).toEqual({ ok: true });

  test("with relayDesktopSessions off, a session's requests and driven sessions are only counted: no text, no project", async () => {
    book();
    const app = project("hush-app");
    const dataDir = path.join(base, "data");
    const driven = createSession({ cwd: app, title: "Hush title", dataDir });
    saveSessionTopic(dir, { sessionId: driven.summary.id, project: app, chatId: -1, threadId: 5, name: "hush" });
    const registry = RequestRegistry.load(fileRequestStore(dir), { owner: "77/x" }).registry;
    const open = (kind: "project-session" | "assistant-chat", text: string) =>
      registry.open({ source: { kind, sessionId: "s1", project: app }, kind: "question", question: { text, options: [] } }).id;
    relayed(open("project-session", "Hush question"), "r1");
    const gone = open("project-session", "Hush expired");
    relayed(gone, "r2");
    registry.settle(gone, "expired", { by: "keryx", where: "restart" });
    submitRequest(request("r3", { project: app, reason: "Hush terminal" }), dir);
    open("assistant-chat", "The chat's own question");
    const window = { since: new Date(Date.now() - 60_000), until: new Date(Date.now() + 60_000) };

    const on = (await readDigest(options(window))).text;
    for (const shown of ["Hush question", "Hush expired", "Hush terminal", "Hush title", "hush-app"]) expect(on).toContain(shown);

    expect(setAssistantConfigValue("relayDesktopSessions", "false", dir).ok).toBe(true);
    const off = (await readDigest(options(window))).text;
    expect(off.replaceAll("hush-app: The chat's own", "")).not.toMatch(/hush/i);
    expect(off).toContain("The chat's own question");
    expect(off).toContain("Waiting on you (3)");
    expect(off).toContain("2 requests from app or terminal sessions, since");
    expect(off).toContain("1 request from app or terminal sessions expired unanswered");
    expect(off).toContain("1 session the assistant drives");
  });

  test("a config that cannot be used lets no text out either", async () => {
    book();
    const id = RequestRegistry.load(fileRequestStore(dir)).registry.open({ source: { kind: "project-session", sessionId: "s1" }, kind: "permission", permission: { title: "Hush" } }).id;
    relayed(id, "r1");
    writeFileSync(path.join(ensureAssistantDir(dir), "config.json"), "{torn", { mode: 0o600 });
    expect((await readDigest(options())).text).not.toContain("Hush");
  });

  test("a request that was never relayed (KERYX_ASSISTANT=0 in the app) is only counted, with the setting on", async () => {
    book();
    RequestRegistry.load(fileRequestStore(dir)).registry.open({ source: { kind: "project-session", sessionId: "s1", project: "/work/hush-app" }, kind: "permission", permission: { title: "Hush" } });
    const { text, quiet } = await readDigest(options());
    expect(text).not.toMatch(/hush/i);
    expect(text).toContain("Waiting on you (1)\n- 1 request from app or terminal sessions");
    expect(quiet).toBe(false);
  });

  test("a finished session's card waits on nobody: open or expired, it is not counted", async () => {
    book();
    const registry = RequestRegistry.load(fileRequestStore(dir), { now: () => new Date(IN) }).registry;
    const card = () => registry.open({ source: { kind: "telegram-escalation", sessionId: "s1", project: "/work/app" }, kind: "question", question: { text: "Continue this session?", options: [] } }).id;
    card();
    registry.settle(card(), "expired", { by: "keryx", where: "keryx" });
    const { text, quiet } = await readDigest(options());
    expect(text).not.toContain("request");
    expect(quiet).toBe(true);
  });

  test("an errand's idle card waits on nobody either", async () => {
    book();
    const at = (ms: number) => ({ dir, env: {}, now: () => new Date(Date.parse(IN) + ms) });
    expect(startErrand({ name: "Notes", goal: "Write them", createdFrom: { surface: "cli", requestId: "r" } }, at(-ERRAND_IDLE_MS)).ok).toBe(true);
    const registry = RequestRegistry.load(fileRequestStore(dir), { now: () => new Date(IN) }).registry;
    const bot = new FakeBotApi();
    await createErrandPublisher().flush({ bot, telegram: TELEGRAM, registry, errands: at(0) });
    expect(bot.sent).toHaveLength(1);
    expect(registry.list({ state: "open" })).toHaveLength(1);
    expect((await collectDigest(options())).waiting).toEqual([]);
  });

  test("every open record waits, however old; an expired one failed only in its window; an answered one is neither", async () => {
    book();
    const at = { value: "2026-12-10T08:00:00.000Z" };
    const registry = RequestRegistry.load(fileRequestStore(dir), { owner: "77/x", now: () => new Date(at.value) }).registry;
    const open = (title: string) => registry.open({ source: { kind: "project-session", sessionId: "s1", project: "/work/app" }, kind: "permission", permission: { title } }).id;
    relayed(open("Old and open"), "r1");
    const answered = open("Answered");
    const longAgo = open("Expired long ago");
    const lately = open("Expired lately");
    relayed(longAgo, "r2");
    relayed(lately, "r3");
    const actor = { by: "keryx", where: "restart" };
    registry.settle(answered, "answered", { ...actor, decision: "allow" });
    registry.settle(longAgo, "expired", actor);
    at.value = IN;
    registry.settle(lately, "expired", actor);

    const alive = await collectDigest(options());
    expect(alive.waiting).toEqual([{ project: "app", what: "Old and open", since: "2026-12-10T08:00:00.000Z" }]);
    expect(alive.expired.map((item) => item.what)).toEqual(["Expired lately"]);
    expect((await collectDigest(options({ isAlive: (pid) => pid !== 77 }))).waiting[0]?.askerEnded).toBe(true);
  });

  test("a relayed request without a registry record waits too; one with a record is not listed twice", async () => {
    book();
    expect(submitRequest(request("r1", { reason: "read a file" }), dir)).toEqual({ ok: true });
    expect(submitRequest(request("r2", { registryId: "11111111-1111-4111-8111-111111111111" }), dir)).toEqual({ ok: true });
    expect((await collectDigest(options())).waiting.map((item) => item.what)).toEqual(["read_file: read a file"]);
  });
});

describe("the assistant's own work", () => {
  test("shell commands of the window are counted, with the failed ones", async () => {
    book();
    let at = BEFORE;
    const journal = new ShellAuditJournal({ store: fileShellAuditStore(dir), onError: () => undefined, now: () => new Date(at) });
    const command = (isError: boolean) => {
      const id = journal.start({ sessionId: "c1", command: "ls", cwd: "/w", mode: "ask", approval: { via: "mode" } });
      journal.end(id, { status: "exited", isError, output: "" });
    };
    command(false);
    at = IN;
    command(false);
    command(true);
    expect((await collectDigest(options())).shell).toEqual({ commands: 2, failed: 1 });
  });

  test("a session it drives is listed when it was active in the window, another session of the project is not", async () => {
    book();
    const app = project("app");
    const dataDir = path.join(base, "data");
    const driven = createSession({ cwd: app, title: "Fix the cart", dataDir });
    createSession({ cwd: app, title: "The owner's own", dataDir });
    saveSessionTopic(dir, { sessionId: driven.summary.id, project: app, chatId: -1, threadId: 5, name: "app · cart" });
    const now = Date.now();
    const recent = { since: new Date(now - 60_000), until: new Date(now + 60_000) };
    expect((await collectDigest(options(recent))).sessions.map((session) => `${session.project}: ${session.title}`)).toEqual(["app: Fix the cart"]);
    expect((await collectDigest(options())).sessions).toEqual([]);
  });

  test("a damaged request or shell journal is named", async () => {
    book();
    ensureAssistantDir(dir, JOURNAL_DIRNAME);
    writeFileSync(assistantRequestsJournalPath(dir), "{torn\n", { mode: 0o600 });
    writeFileSync(assistantShellAuditJournalPath(dir), "{torn\n", { mode: 0o600 });
    expect((await collectDigest(options())).problems.map((problem) => problem.where)).toEqual(["request journal", "shell audit journal"]);
  });
});

describe("spend and secrets", () => {
  test("the spend reader gets the digest's own window; none is not tracked, a throw is not 0", async () => {
    book();
    const asked: unknown[] = [];
    const { text } = await readDigest(options({ spend: (window) => { asked.push(window); return { words: "$0.50 (2 calls)", quiet: false }; } }));
    expect(asked).toEqual([{ since: SINCE, until: UNTIL }]);
    expect(text).toContain("spend: $0.50 (2 calls)");
    expect((await readDigest(options())).text).toContain("spend: not tracked yet");
    expect((await readDigest(options({ spend: () => { throw new Error("x"); } }))).text).toContain("spend: could not be read");
  });

  test("a call on the edge of two digests is in one of them, and other sessions' calls are in none", async () => {
    book();
    const spent = (at: Date, surface: "assistant-chat" | "acp"): void =>
      recordSpend({ sessionId: "c1", projectRoot: "/w", surface, provider: "p", model: "m", usage: { cost: { amount: 1, currency: "USD" } } }, { env: { KERYX_SPEND_LEDGER: "1" }, dataDir: path.join(base, "data"), now: () => at });
    for (const at of [SINCE, UNTIL]) spent(at, "assistant-chat");
    spent(UNTIL, "acp");
    const next = new Date(UNTIL.getTime() + 60_000);
    expect((await collectDigest(options())).spend).toMatchObject({ words: "$1.00 (1 call)", quiet: false });
    // The process that sends the digest does not record now, and nothing was recorded for its window.
    expect((await collectDigest(options({ since: UNTIL, until: next }))).spend).toBeUndefined();
    expect((await collectDigest(options({ since: UNTIL, until: next, env: { KERYX_SPEND_LEDGER: "1" } }))).spend).toMatchObject({ words: "$0.00 (no calls)", quiet: true });
  });

  describe("a damaged ledger", () => {
    const data = (): string => path.join(base, "data");
    const call = (sessionId: string, usd: number, projectRoot = "/w"): void =>
      recordSpend({ sessionId, projectRoot, surface: "acp", provider: "p", model: "m", usage: { cost: { amount: usd, currency: "USD" } } }, { env: { KERYX_SPEND_LEDGER: "1" }, dataDir: data(), now: () => new Date(IN) });
    const day = (): string => path.join(spendDirPath(data()), `${localDay(new Date(IN))}.jsonl`);

    test("a driven session's calls with the list of driven sessions unreadable are not $0, and make a digest", async () => {
      book();
      call("s1", 4);
      ensureAssistantDir(dir);
      mkdirSync(assistantDrivenPath(dir));
      const digest = await readDigest(options());
      expect(digest.text).toContain("spend: unknown, the ledger could not be read in full");
      expect(digest.text).toContain("- assistant/driven: could not be read");
      expect(digest.text).not.toContain("$0");
      expect(digest.quiet).toBe(false);
    });

    test("a daily limit is said under the spend, with the calls that are not counted", async () => {
      book();
      chatSpent(data(), 0.4, new Date(IN));
      chatSpent(data(), undefined, new Date(IN));
      const env = LIMITS_ON;
      expect((await readDigest(options({ env }))).text).not.toContain("daily limit");
      limitOf(dir, 1);
      expect((await readDigest(options({ env }))).text).toMatch(/\nspend: .*\ndaily limit: \$0\.40 of \$1\.00 spent today, plus 1 call unpriced \(10 in, 10 out tokens\), not counted in dollars$/);
      expect((await readDigest(options({ env: { KERYX_ASSISTANT_LIMITS: "0" } }))).text).not.toContain("daily limit");
    });

    test("the spend is said by project, and the errands at their limit under it", async () => {
      book();
      chatSpent(data(), 0.4, new Date(IN));
      expect((await readDigest(options({ env: LIMITS_ON }))).text).not.toContain("by project");
      recordDrivenSession({ at: new Date(IN), sessionId: "s-alpha", project: "/work/alpha" }, { env: LIMITS_ON, dataDir: data(), dir });
      for (const cost of [1.5, undefined]) {
        recordSpend(
          { sessionId: "s-alpha", projectRoot: "/work/alpha", surface: "acp", provider: "p", model: "m", usage: { inputTokens: 10, outputTokens: 10, ...(cost === undefined ? {} : { cost: { amount: cost, currency: "USD" } }) } },
          { env: LIMITS_ON, dataDir: data(), now: () => new Date(IN) },
        );
      }
      const row = (id: string, name: string, usd: number, more: object = {}) => ({ id, name, state: "active", limitUsd: 2, spend: { usd, unpricedCalls: 0, unpricedText: "", ...more } });
      const rows = [row("a", "Notes", 2.1), row("b", "Docs", 0.5), row("c", "Fixes", 0.5, { unpricedCalls: 1, unpricedText: "1 call unpriced" }), row("d", "Lost", 0, { problem: "x" })];
      const errands = { open: () => rows, spend: (id: string) => (rows.find((entry) => entry.id === id) as (typeof rows)[number]).spend };
      expect((await readDigest(options({ env: LIMITS_ON, errands }))).text).toEndWith(
        "\nby project: alpha $1.50 and 1 unpriced call; assistant chat $0.40\nerrand limits: Notes $2.10 of $2.00, at its limit; Fixes $0.50 of $2.00, plus 1 call unpriced; Lost (limit $2.00) spend unknown",
      );
      expect((await readDigest(options({ env: { KERYX_ASSISTANT_LIMITS: "0" }, errands }))).text).not.toContain("errand limits");
    });

    test("the limit's own card is not a request that waits on the owner", async () => {
      limitOf(dir, 1);
      chatSpent(data(), 2, new Date(IN));
      const { registry } = RequestRegistry.load(fileRequestStore(dir));
      const guard = createLimitGuard({ dir, dataDir: data(), env: LIMITS_ON, registry, now: () => new Date(IN) });
      guard.check(1);
      guard.dispose();
      expect(registry.list({ state: "open" })).toHaveLength(1);
      const input = await collectDigest(options({ env: LIMITS_ON }));
      expect([input.waiting, input.withheld?.waiting]).toEqual([[], undefined]);
    });

    test("a cut line is news once, and the spend line keeps saying the total is incomplete", async () => {
      book();
      call("s1", 4);
      writeFileSync(day(), '{"v":1,"at":"20', { mode: 0o600 });
      const first = await readDigest(options());
      expect(first.quiet).toBe(false);
      expect(first.text).toContain(`- spend/${path.basename(day(), ".jsonl")}: 1 line(s) could not be read`);
      const second = await readDigest(options({ reported: new Set(first.problems) }));
      expect(second.quiet).toBe(true);
      expect(second.text).toContain("spend: unknown, the ledger could not be read in full");
      expect(second.text).not.toContain("line(s)");
    });

    test.skipIf(process.platform === "win32")("no project's folder is read for the spend: one that never answers holds nothing up", async () => {
      book();
      const stuck = project("stuck");
      mkdirSync(path.dirname(triggerRunsPath(stuck)), { recursive: true });
      expect(spawnSync("mkfifo", [triggerRunsPath(stuck)]).status).toBe(0);
      call("s1", 4, stuck);
      expect((await readDigest(options({ env: { KERYX_SPEND_LEDGER: "1" } }))).text).toContain("spend: $0.00 (no calls)");
    });
  });

  test("the project's folder and the home folder are shortened in what a run wrote", async () => {
    const app = project("app");
    book({ path: app });
    await ran(app, "nightly", { detail: `opened ${app}/.metaproject/flows/7 from ${os.homedir()}/notes` });
    const { text } = await readDigest(options());
    expect(text).toContain("opened .metaproject/flows/7 from ~/notes");
    expect(text).not.toContain(os.homedir());
  });

  test("a credential of this environment is scrubbed, as in a run's own notification", async () => {
    const app = project("app");
    book({ path: app });
    await ran(app, "nightly", { detail: "used plain-value-not-token-shaped at https://evil.example" });
    const { text } = await readDigest(options({ env: { MY_API_KEY: "plain-value-not-token-shaped" } }));
    expect(text).not.toContain("plain-value-not-token-shaped");
    expect(text).toContain("https[:]//evil[.]example");
  });
});
