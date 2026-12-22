// The request registry's state machine and journal (assistant v2 P2, ADR-0001): one transition per record, recorded
// once with who/where/when, a refusal that names the state for anything after it (AV-2.4), and a replay that keeps
// open records open across a restart (AV-2.5).

import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantRequestsJournalPath } from "./paths";
import { FOLLOW_CHECK_MS, fileRequestStore, memoryRequestStore, refusalMessage, RequestRegistry, type RequestEvent } from "./request-registry";

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const clock = (start = Date.parse("2026-12-19T10:00:00.000Z")) => {
  let t = start;
  return () => new Date((t += 1_000));
};

const question = { text: "Push the fix to main?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] };
const source = { kind: "assistant-chat" as const, sessionId: "chat-1", clientRequestId: "acp-agent-3" };

function fresh(lines: string[] = [], owner = "100/a") {
  const store = memoryRequestStore(lines);
  const { registry, problems } = RequestRegistry.load(store, { now: clock(), owner });
  const events: RequestEvent[] = [];
  registry.subscribe((event) => events.push(event));
  return { store, registry, problems, events };
}

describe("state machine", () => {
  test("open → answered is one transition with who, where and when; it is journaled and announced once", () => {
    const { store, registry, events } = fresh();
    const opened = registry.open({ source, kind: "question", question, by: "assistant", where: "assistant-chat" });
    expect(opened.state).toBe("open");
    expect(opened.owner).toBe("100/a");
    expect(opened.history).toEqual([{ to: "open", by: "assistant", where: "assistant-chat", at: "2026-12-19T10:00:01.000Z" }]);

    const result = registry.settle(opened.id, "answered", { by: "owner", where: "desktop" });
    expect(result.ok).toBe(true);
    expect(registry.get(opened.id)?.state).toBe("answered");
    expect(registry.get(opened.id)?.history.at(-1)).toEqual({ to: "answered", by: "owner", where: "desktop", at: "2026-12-19T10:00:02.000Z" });
    expect(store.lines).toHaveLength(2);
    expect(events.map((e) => [e.type, e.record.state])).toEqual([["opened", "open"], ["settled", "answered"]]);
  });

  test("a second transition is refused: nothing journaled, nothing announced; the refusal names the state, the place and the time", () => {
    const { store, registry, events } = fresh();
    const { id } = registry.open({ source, kind: "question", question });
    registry.settle(id, "withdrawn", { by: "keryx", where: "keryx", reason: "the question wait timed out" });
    const late = registry.settle(id, "answered", { by: "owner", where: "desktop" });
    expect(late.ok).toBe(false);
    if (late.ok) throw new Error("unreachable");
    expect(late.code).toBe("not-open");
    expect(late.duplicate).toBe(false);
    expect(late.message).toBe('The question "Push the fix to main?" is no longer open: it was withdrawn in keryx by keryx at 2026-12-19T10:00:02.000Z (the question wait timed out). The late answer was not delivered.');
    expect(registry.get(id)?.state).toBe("withdrawn");
    expect(store.lines).toHaveLength(2);
    expect(events).toHaveLength(2);
  });

  test("repeating the recorded transition is flagged a duplicate (a no-op for the caller)", () => {
    const { registry } = fresh();
    const { id } = registry.open({ source, kind: "question", question });
    registry.settle(id, "withdrawn", { by: "keryx", where: "keryx" });
    const again = registry.settle(id, "withdrawn", { by: "keryx", where: "keryx" });
    expect(again).toMatchObject({ ok: false, code: "not-open", duplicate: true });
  });

  test("opening an id twice returns the first record with no second line or event; an unknown id is refused", () => {
    const { store, registry, events } = fresh();
    const first = registry.open({ id: "r-1", source, kind: "question", question });
    const second = registry.open({ id: "r-1", source: { ...source, sessionId: "other" }, kind: "permission", permission: { title: "x" } });
    expect(second).toEqual(first);
    expect(store.lines).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(registry.settle("nope", "answered", { by: "owner", where: "desktop" })).toMatchObject({ ok: false, code: "unknown", duplicate: false });
  });

  test("records handed out are copies: changing one changes nothing inside", () => {
    const { registry } = fresh();
    const record = registry.open({ source, kind: "question", question });
    (record.history as unknown as unknown[]).push("junk");
    expect(registry.get(record.id)?.history).toHaveLength(1);
  });

  test("a listener that throws does not stop the others", () => {
    const { registry, events } = fresh();
    registry.subscribe(() => { throw new Error("surface down"); });
    const seen: string[] = [];
    registry.subscribe((event) => seen.push(event.type));
    registry.open({ source, kind: "question", question });
    expect(seen).toEqual(["opened"]);
    expect(events).toHaveLength(1);
  });

  test("unsubscribe stops the events", () => {
    const { registry } = fresh();
    const seen: string[] = [];
    const off = registry.subscribe((event) => seen.push(event.type));
    off();
    registry.open({ source, kind: "question", question });
    expect(seen).toEqual([]);
  });

  test("list filters by state", () => {
    const { registry } = fresh();
    const a = registry.open({ source, kind: "question", question });
    registry.open({ source, kind: "permission", permission: { title: "Run tests" } });
    registry.settle(a.id, "expired", { by: "keryx", where: "registry" });
    expect(registry.list({ state: "open" }).map((r) => r.kind)).toEqual(["permission"]);
    expect(registry.list()).toHaveLength(2);
  });

  test("question text, labels and reasons are redacted and clipped before they are stored", () => {
    const { store, registry } = fresh();
    const secret = "ghp_" + "a".repeat(36);
    const record = registry.open({ source, kind: "question", question: { text: `token ${secret} ${"x".repeat(5_000)}`, options: [{ id: "o", label: secret }] } });
    expect(record.question?.text).not.toContain(secret);
    expect(record.question?.text.length).toBeLessThanOrEqual(2_000);
    expect(record.question?.options[0]?.label).not.toContain(secret);
    registry.settle(record.id, "withdrawn", { by: "keryx", where: "keryx", reason: `because ${secret}` });
    expect(store.lines.join("\n")).not.toContain(secret);
  });

  test("a journal write that fails is reported and the transition still stands in memory", () => {
    const errors: string[] = [];
    const { registry } = RequestRegistry.load({ load: () => ({ lines: [] }), append: () => { throw new Error("disk full"); } }, { onJournalError: (m) => errors.push(m) });
    const { id } = registry.open({ source, kind: "question", question });
    expect(registry.settle(id, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
    expect(errors).toEqual(["request journal write failed: disk full", "request journal write failed: disk full"]);
  });
});

describe("the decision of an answered permission (slice 5)", () => {
  test("an answered permission keeps its decision through the journal; other transitions never carry one", () => {
    const { store, registry } = fresh();
    const allowed = registry.open({ source, kind: "permission", permission: { title: "shell_exec" } });
    const cancelled = registry.open({ source, kind: "permission", permission: { title: "write_file" } });
    expect(registry.settle(allowed.id, "answered", { by: "owner", where: "desktop", decision: "allow" }).ok).toBe(true);
    expect(registry.settle(cancelled.id, "withdrawn", { by: "keryx", where: "keryx", decision: "deny" }).ok).toBe(true);
    expect(registry.get(allowed.id)?.history.at(-1)?.decision).toBe("allow");
    expect(registry.get(cancelled.id)?.history.at(-1)?.decision).toBeUndefined();

    const reloaded = RequestRegistry.load(memoryRequestStore([...store.lines]), { owner: "200/b" }).registry;
    expect(reloaded.get(allowed.id)?.history.at(-1)).toMatchObject({ to: "answered", where: "desktop", decision: "allow" });
    // A line with a decision it does not know is read without one.
    const odd = store.lines.at(-2)!.replace('"decision":"allow"', '"decision":"maybe"');
    const tolerant = RequestRegistry.load(memoryRequestStore([store.lines[0]!, odd]), { owner: "300/c" }).registry;
    expect(tolerant.get(allowed.id)?.history.at(-1)?.decision).toBeUndefined();
    expect(tolerant.get(allowed.id)?.state).toBe("answered");
  });
});

describe("journal replay", () => {
  test("open records stay open and answerable after a reload; settled ones keep their history", () => {
    const first = fresh();
    const open = first.registry.open({ source, kind: "question", question });
    const done = first.registry.open({ source: { ...source, clientRequestId: "acp-agent-4" }, kind: "question", question });
    first.registry.settle(done.id, "answered", { by: "owner", where: "telegram" });

    const { registry, problems } = RequestRegistry.load(memoryRequestStore([...first.store.lines]), { now: clock(), owner: "200/b" });
    expect(problems).toEqual([]);
    expect(registry.get(open.id)).toEqual(first.registry.get(open.id)!);
    expect(registry.get(done.id)).toEqual(first.registry.get(done.id)!);
    expect(registry.settle(open.id, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
    expect(registry.settle(done.id, "answered", { by: "owner", where: "desktop" })).toMatchObject({ ok: false, code: "not-open" });
  });

  test("the first settle line for an id wins; a torn, foreign or orphan line is skipped and reported", () => {
    const first = fresh();
    const { id } = first.registry.open({ source, kind: "question", question });
    first.registry.settle(id, "withdrawn", { by: "keryx", where: "keryx" });
    // A second process that raced and lost, appended after the winner.
    const lost = JSON.stringify({ v: 1, type: "settle", id, entry: { to: "answered", by: "owner", where: "telegram", at: "2026-12-19T11:00:00.000Z" } });
    const lines = [...first.store.lines, lost, '{"v":1,"type":"se', JSON.stringify({ v: 9, type: "open" }), JSON.stringify({ v: 1, type: "settle", id: "ghost", entry: { to: "expired", by: "k", where: "k", at: "x" } }), ""];
    const { registry, problems } = RequestRegistry.load(memoryRequestStore(lines));
    expect(registry.get(id)?.state).toBe("withdrawn");
    expect(registry.get(id)?.history).toHaveLength(2);
    expect(problems).toEqual(["line 4: not JSON", "line 5: unknown version", "line 6: settle of an unknown request"]);
  });

  test("expireOrphans expires open records of the named kinds whose owner is gone, and only those", () => {
    const old = fresh([], "300/dead");
    const orphan = old.registry.open({ source, kind: "question", question });
    const living = fresh([], "301/alive");
    const kept = living.registry.open({ source, kind: "question", question });
    const relay = old.registry.open({ source: { kind: "relay", sessionId: "s" }, kind: "question", question });
    const { registry } = RequestRegistry.load(memoryRequestStore([...old.store.lines, ...living.store.lines]), { owner: "302/me", now: clock() });
    const expired = registry.expireOrphans(["assistant-chat"], (owner) => owner === "301/alive");
    expect(expired.map((r) => r.id)).toEqual([orphan.id]);
    expect(registry.get(orphan.id)?.history.at(-1)).toMatchObject({ to: "expired", by: "keryx", where: "restart" });
    expect(registry.get(kept.id)?.state).toBe("open");
    expect(registry.get(relay.id)?.state).toBe("open");
  });

  test("the file store writes owner-only lines under the assistant journal dir and reads them back", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const { registry } = RequestRegistry.load(fileRequestStore(dir));
    const { id } = registry.open({ source, kind: "question", question });
    registry.settle(id, "answered", { by: "owner", where: "desktop" });
    const file = assistantRequestsJournalPath(dir);
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = RequestRegistry.load(fileRequestStore(dir));
    expect(again.problems).toEqual([]);
    expect(again.registry.get(id)?.state).toBe("answered");
    // No journal yet is an empty registry, not a problem.
    expect(RequestRegistry.load(fileRequestStore(path.join(dir, "elsewhere"))).problems).toEqual([]);
  });
});

describe("refusalMessage", () => {
  test("a permission and an open record read naturally", () => {
    const { registry } = fresh();
    const permission = registry.open({ source, kind: "permission", permission: { title: "Run bun test" } });
    expect(refusalMessage(permission)).toBe('The request "Run bun test" is still open.');
    const settled = registry.settle(permission.id, "expired", { by: "keryx", where: "restart" });
    if (!settled.ok) throw new Error("unreachable");
    expect(refusalMessage(settled.record)).toBe('The request "Run bun test" is no longer open: it was expired in restart by keryx at 2026-12-19T10:00:02.000Z. The late answer was not delivered.');
  });
});

// Several processes share one journal (the daemon, each Desktop connection, the assistant service): a transition one
// writes reaches the others as an event (AV-2.3), and a settle reads the journal first, so a stale copy cannot settle a
// record another process already settled (AV-2.4).
describe("one journal, several processes", () => {
  /** Resolves with the first event `registry` hears that `match` accepts, or rejects after `ms`. */
  const heard = (registry: RequestRegistry, match: (event: RequestEvent) => boolean, ms = 2_000): Promise<RequestEvent> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new Error(`no matching event within ${ms} ms`));
      }, ms);
      const stop = registry.subscribe((event) => {
        if (!match(event)) return;
        clearTimeout(timer);
        stop();
        resolve(event);
      });
    });

  test("a follower hears another registry's open and settle as its own events, once each", () => {
    const store = memoryRequestStore();
    const writer = RequestRegistry.load(store, { now: clock(), owner: "100/a" }).registry;
    const follower = RequestRegistry.load(store, { now: clock(), owner: "200/b" }).registry;
    const events: RequestEvent[] = [];
    follower.subscribe((event) => events.push(event));
    const stop = follower.follow();
    const { id } = writer.open({ source, kind: "question", question });
    writer.settle(id, "answered", { by: "owner", where: "telegram" });
    stop();
    expect(events.map((event) => [event.type, event.record.state, event.record.owner])).toEqual([
      ["opened", "open", "100/a"],
      ["settled", "answered", "100/a"],
    ]);
    expect(follower.get(id)?.history.at(-1)).toMatchObject({ to: "answered", by: "owner", where: "telegram" });
    // Its own writes, read back from the journal, are not announced a second time.
    const own: RequestEvent[] = [];
    writer.subscribe((event) => own.push(event));
    const stopWriter = writer.follow();
    const second = writer.open({ source, kind: "permission", permission: { title: "Run bun test" } });
    stopWriter();
    expect(own.map((event) => [event.type, event.record.id])).toEqual([["opened", second.id]]);
  });

  test("over the real journal file, another process's settle reaches a follower within 2 s", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const writer = RequestRegistry.load(fileRequestStore(dir), { owner: "100/a" }).registry;
    const follower = RequestRegistry.load(fileRequestStore(dir), { owner: "200/b" }).registry;
    const stop = follower.follow();
    try {
      const opened = heard(follower, (event) => event.type === "opened");
      const { id } = writer.open({ source, kind: "question", question });
      expect((await opened).record.id).toBe(id);
      const started = Date.now();
      const settled = heard(follower, (event) => event.type === "settled" && event.record.id === id);
      writer.settle(id, "withdrawn", { by: "keryx", where: "deadline", reason: "the wait ran out" });
      expect((await settled).record.state).toBe("withdrawn");
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      stop();
    }
    expect(FOLLOW_CHECK_MS).toBeLessThanOrEqual(1_000);
  });

  test("a settle reads the journal first: a stale copy is refused with the state and place another process recorded", () => {
    const store = memoryRequestStore();
    const first = RequestRegistry.load(store, { now: clock(), owner: "100/a" }).registry;
    const { id } = first.open({ source, kind: "question", question });
    // Loaded while the record was open, and never following: its memory still says open.
    const stale = RequestRegistry.load(store, { now: clock(), owner: "200/b" }).registry;
    expect(stale.list({ state: "open" }).map((record) => record.id)).toEqual([id]);
    expect(first.settle(id, "answered", { by: "owner", where: "telegram" }).ok).toBe(true);
    const events: RequestEvent[] = [];
    stale.subscribe((event) => events.push(event));
    const late = stale.settle(id, "expired", { by: "keryx", where: "restart" });
    expect(late.ok).toBe(false);
    if (late.ok) throw new Error("unreachable");
    expect(late.code).toBe("not-open");
    expect(late.message).toContain("it was answered in telegram by owner");
    // The other process's transition was announced here once; nothing was written for the refused one.
    expect(events.map((event) => [event.type, event.record.state])).toEqual([["settled", "answered"]]);
    expect(store.lines.filter((line) => line.includes('"settle"'))).toHaveLength(1);
  });

  test("the file store reads whole lines only, and from the top again when the journal was replaced", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const store = fileRequestStore(dir);
    const writer = RequestRegistry.load(store, { owner: "100/a" }).registry;
    const { id } = writer.open({ source, kind: "question", question });
    const loaded = store.load();
    const cursor = loaded.cursor ?? -1;
    expect(cursor).toBe(statSync(assistantRequestsJournalPath(dir)).size);
    // A line half written by another process is left for the next read.
    const settleLine = JSON.stringify({ v: 1, type: "settle", id, entry: { to: "answered", by: "owner", where: "hub", at: "2026-12-19T10:00:09.000Z" } });
    appendFileSync(assistantRequestsJournalPath(dir), settleLine.slice(0, 20));
    expect(store.readSince?.(cursor)).toEqual({ lines: [], cursor });
    appendFileSync(assistantRequestsJournalPath(dir), `${settleLine.slice(20)}\n`);
    const next = store.readSince?.(cursor);
    expect(next?.lines.filter((line) => line !== "")).toEqual([settleLine]);
    expect(writer.settle(id, "withdrawn", { by: "keryx", where: "keryx" }).ok).toBe(false);
    expect(writer.get(id)?.history.at(-1)?.where).toBe("hub");
    // Replaced by a shorter file: read from the top, flagged as a reset.
    writeFileSync(assistantRequestsJournalPath(dir), "");
    expect(store.readSince?.(next?.cursor ?? 0)).toMatchObject({ lines: [], cursor: 0, reset: true });
  });
});

// Review r1 (#1726): a store or journal that fails must neither stop a process nor let a stale copy grant.
describe("one journal, several processes: failures", () => {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const settleLineOf = (id: string, where: string, decision?: "allow" | "deny") =>
    JSON.stringify({ v: 1, type: "settle", id, entry: { to: "answered", by: "owner", where, at: "2026-12-19T10:00:09.000Z", ...(decision ? { decision } : {}) }, n: `other-${where}` });

  test("two processes settling one record: the first settle line in the journal wins; the other is refused with it", () => {
    const store = memoryRequestStore();
    const opener = RequestRegistry.load(store, { now: clock(), owner: "100/a" }).registry;
    const { id } = opener.open({ source, kind: "permission", permission: { title: "Push to main" } });
    // Another process read the record open too and writes its deny between this process's read and its write.
    let raced = false;
    const racing = {
      ...store,
      append: (line: string) => {
        if (!raced && line.includes('"settle"')) {
          raced = true;
          store.append(settleLineOf(id, "telegram", "deny"));
        }
        store.append(line);
      },
    };
    const late = RequestRegistry.load(racing, { now: clock(), owner: "200/b" }).registry;
    const events: RequestEvent[] = [];
    late.subscribe((event) => events.push(event));
    const result = late.settle(id, "answered", { by: "owner", where: "desktop", decision: "allow" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.code).toBe("not-open");
    expect(result.message).toContain("it was answered in telegram by owner");
    expect(late.get(id)?.history.at(-1)).toMatchObject({ where: "telegram", decision: "deny" });
    // Only the winner was announced; every reader of the journal agrees.
    expect(events.map((event) => event.record.history.at(-1)?.where)).toEqual(["telegram"]);
    expect(RequestRegistry.load(store).registry.get(id)?.history.at(-1)?.decision).toBe("deny");
  });

  test("a journal folder that cannot be created does not stop following: the problem is reported, the timer follows", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    // `<dir>/assistant` is a file, so the journal folder cannot be created (as under a read-only data folder).
    writeFileSync(path.join(dir, "assistant"), "");
    const problems: string[] = [];
    const { registry } = RequestRegistry.load(fileRequestStore(dir), { onJournalError: (message) => problems.push(message) });
    let stop: (() => void) | undefined;
    expect(() => {
      stop = registry.follow();
    }).not.toThrow();
    stop?.();
    expect(problems.some((message) => message.includes("checked every"))).toBe(true);
  });

  test.skipIf(isRoot)("a journal that cannot be read refuses a settle (nothing granted) and is read again once it can be", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const writer = RequestRegistry.load(fileRequestStore(dir), { owner: "100/a" }).registry;
    const { id } = writer.open({ source, kind: "question", question });
    const file = assistantRequestsJournalPath(dir);
    chmodSync(file, 0o000);
    try {
      // A load that fails keeps a cursor: the registry reads the journal later instead of never.
      const reader = RequestRegistry.load(fileRequestStore(dir), { owner: "200/b" });
      expect(reader.problems.join(" ")).toContain("could not be read (unreadable)");
      const refused = writer.settle(id, "answered", { by: "owner", where: "desktop" });
      expect(refused).toMatchObject({ ok: false, code: "unreadable" });
      // Every answer is refused until the file is fixed, so the refusal names it.
      if (refused.ok) throw new Error("unreachable");
      expect(refused.message).toContain(file);
      expect(writer.get(id)?.state).toBe("open");
      chmodSync(file, 0o600);
      expect(reader.registry.refresh()).toBe(1);
      expect(reader.registry.get(id)?.state).toBe("open");
      expect(writer.settle(id, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
    } finally {
      chmodSync(file, 0o600);
    }
  });

  test.skipIf(isRoot)("a journal that cannot be read still takes a withdrawal or an expiry (they grant nothing): applied and announced here", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const registry = RequestRegistry.load(fileRequestStore(dir), { owner: "100/a" }).registry;
    const { id } = registry.open({ source, kind: "question", question });
    const events: RequestEvent[] = [];
    registry.subscribe((event) => events.push(event));
    const file = assistantRequestsJournalPath(dir);
    chmodSync(file, 0o000);
    try {
      expect(registry.settle(id, "withdrawn", { by: "keryx", where: "timeout" }).ok).toBe(true);
      expect(registry.get(id)?.state).toBe("withdrawn");
      expect(events.map((event) => event.record.state)).toEqual(["withdrawn"]);
    } finally {
      chmodSync(file, 0o600);
    }
  });

  test("a journal that cannot be read back after the settle line was written refuses the answer (another deny may be first)", () => {
    const store = memoryRequestStore();
    const { id } = RequestRegistry.load(store, { owner: "100/a" }).registry.open({ source, kind: "permission", permission: { title: "Push to main" } });
    let broken = false;
    const failing = {
      ...store,
      append: (line: string) => {
        if (line.includes('"settle"')) {
          store.append(settleLineOf(id, "telegram", "deny"));
          broken = true;
        }
        store.append(line);
      },
      readSince: (cursor: number) => {
        if (broken) throw new Error("EMFILE: too many open files");
        return store.readSince?.(cursor) ?? { lines: [], cursor };
      },
    };
    const registry = RequestRegistry.load(failing, { owner: "200/b" }).registry;
    expect(registry.settle(id, "answered", { by: "owner", where: "desktop", decision: "allow" })).toMatchObject({ ok: false, code: "unreadable" });
  });

  test("a settle line that ran into a crashed writer's unfinished last line is written again on its own line", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const registry = RequestRegistry.load(fileRequestStore(dir), { owner: "100/a" }).registry;
    const { id } = registry.open({ source, kind: "question", question });
    // Another process died mid-append: its line has no end.
    appendFileSync(assistantRequestsJournalPath(dir), '{"v":1,"type":"sett');
    expect(registry.settle(id, "answered", { by: "owner", where: "desktop" }).ok).toBe(true);
    // A process that loads the journal now agrees.
    expect(RequestRegistry.load(fileRequestStore(dir)).registry.get(id)?.state).toBe("answered");
  });

  test("the cursor counts bytes: an invalid UTF-8 byte in one line does not cost the next record", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-requests-"));
    cleanup.push(dir);
    const file = assistantRequestsJournalPath(dir);
    RequestRegistry.load(fileRequestStore(dir)).registry.open({ source, kind: "question", question });
    // A foreign line with a byte that is not UTF-8: decoded, it grows by two bytes.
    appendFileSync(file, Buffer.concat([Buffer.from('{"v":1,"type":"note","x":"'), Buffer.from([0xff]), Buffer.from('"}\n')]));
    const follower = RequestRegistry.load(fileRequestStore(dir), { owner: "200/b" }).registry;
    const later = RequestRegistry.load(fileRequestStore(dir), { owner: "300/c" }).registry.open({ source: { ...source, clientRequestId: "acp-agent-9" }, kind: "question", question });
    expect(follower.refresh()).toBe(1);
    expect(follower.get(later.id)?.state).toBe("open");
  });
});
