// What the daily digest reads (AV-5.3): the real journals in a temp folder, and what it says when one cannot be read.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deliveryPath } from "../scheduler/digest-delivery";
import { createSession } from "../session/store";
import { appendTriggerRunRecord, triggerRunsPath, type TriggerRunRecord } from "../trigger/record";
import { addressBookPath, writeAddressBook, type AddressBookEntry } from "./address-book";
import { submitRequest } from "./broker";
import { collectDigest, readDigest, type DigestSourceOptions } from "./digest-sources";
import { assistantRequestsJournalPath, assistantShellAuditJournalPath, ensureAssistantDir, JOURNAL_DIRNAME } from "./paths";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { saveSessionTopic } from "./session-topics";
import { fileShellAuditStore, ShellAuditJournal } from "./shell-audit";
import { makeDir, request } from "./telegram.test-helpers";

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

const options = (over: Partial<DigestSourceOptions> = {}): DigestSourceOptions => ({ dir, since: SINCE, until: UNTIL, timeZone: "UTC", env: {}, isAlive: () => true, dataDir: path.join(base, "data"), ...over });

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

  test("a project whose record is damaged is named, and the others still count", async () => {
    const [app, shop] = [project("app"), project("shop")];
    book({ path: app }, { path: shop });
    await ran(app, "nightly");
    await ran(shop, "weekly");
    appendFileSync(triggerRunsPath(shop), "{torn\n");
    const { text } = await readDigest(options());
    expect(text).toContain("app · nightly");
    expect(text).toContain("Could not be read (1)\n- shop: its record of scheduled runs is damaged");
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

describe("requests", () => {
  test("every open record waits, however old; an expired one failed only in its window; an answered one is neither", async () => {
    book();
    const at = { value: "2026-12-10T08:00:00.000Z" };
    const registry = RequestRegistry.load(fileRequestStore(dir), { owner: "77/x", now: () => new Date(at.value) }).registry;
    const open = (title: string) => registry.open({ source: { kind: "project-session", sessionId: "s1", project: "/work/app" }, kind: "permission", permission: { title } }).id;
    open("Old and open");
    const answered = open("Answered");
    const longAgo = open("Expired long ago");
    const lately = open("Expired lately");
    const actor = { by: "keryx", where: "restart" };
    registry.settle(answered, "answered", { ...actor, decision: "allow" });
    registry.settle(longAgo, "expired", actor);
    at.value = IN;
    registry.settle(lately, "expired", actor);

    const alive = await collectDigest(options());
    expect(alive.waiting).toEqual([{ project: "app", what: "Old and open", since: "2026-12-10T08:00:00.000Z" }]);
    expect(alive.expired.map((record) => record.permission?.title)).toEqual(["Expired lately"]);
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
    const { text } = await readDigest(options({ spend: (window) => { asked.push(window); return { usd: 0.5, calls: 2, unpricedCalls: 0 }; } }));
    expect(asked).toEqual([{ since: SINCE, until: UNTIL }]);
    expect(text).toContain("spend: $0.50 (2 model calls)");
    expect((await readDigest(options())).text).toContain("spend: not tracked yet");
    expect((await readDigest(options({ spend: () => { throw new Error("x"); } }))).text).toContain("spend: could not be read");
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
