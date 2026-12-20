// The request registry's state machine and journal (assistant v2 P2, ADR-0001): one transition per record, recorded
// once with who/where/when, a refusal that names the state for anything after it (AV-2.4), and a replay that keeps
// open records open across a restart (AV-2.5).

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantRequestsJournalPath } from "./paths";
import { fileRequestStore, memoryRequestStore, refusalMessage, RequestRegistry, type RequestEvent } from "./request-registry";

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
