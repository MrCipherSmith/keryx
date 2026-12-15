// AC11: a pending request survives a restart of the assistant, is shown again and is answerable
// exactly once. The broker keeps no state in memory, so "restart" here is a second reader of the
// same directory.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { awaitResolution, listPending, recoverPending, resolveRequest, submitRequest } from "./broker";
import { assistantInboxDir } from "./paths";
import { readResolution, STALE_TEMP_MS, writeResolution } from "./store";
import type { AssistantRequest } from "./types";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-recovery-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

function request(id: string, over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id,
    sessionId: "session-1",
    project: "/work/demo",
    class: "read-only-tool",
    kind: "permission",
    tool: "Read",
    args: { path: "src/a.ts" },
    reason: "read a file",
    raisedAt: "2026-12-14T10:00:00.000Z",
    sessionStateRef: "turn-1",
    ...over,
  };
}

describe("request ids", () => {
  test("an id of at most 40 bytes made of safe characters is accepted", () => {
    expect(submitRequest(request("a".repeat(40)), dir)).toEqual({ ok: true });
  });

  test("an id over 40 bytes, empty, or with path characters is refused and nothing is written", () => {
    for (const id of ["a".repeat(41), "", "../x", "a/b", "a.b", "a b", "é".repeat(21)]) {
      expect(submitRequest(request(id), dir)).toEqual({ ok: false, reason: "invalid-id" });
    }
    expect(inboxFiles()).toEqual([]);
  });

  test("a second submit of the same id is a duplicate and keeps the first row", () => {
    expect(submitRequest(request("r1", { reason: "first" }), dir)).toEqual({ ok: true });
    expect(submitRequest(request("r1", { reason: "second" }), dir)).toEqual({ ok: false, reason: "duplicate" });
    expect(listPending(dir)[0]?.reason).toBe("first");
  });

  test("a request whose arguments carry a credential is refused, so the session keeps it with the human legs", () => {
    const secret = request("r2", { args: { command: "curl -H 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD' x" } });
    expect(submitRequest(secret, dir)).toEqual({ ok: false, reason: "secret-in-request" });
    expect(listPending(dir)).toEqual([]);
  });
});

describe("restart recovery", () => {
  test("pending rows are re-read from disk with every field intact", () => {
    submitRequest(request("r1"), dir);
    submitRequest(request("r2", { sessionId: "session-2", class: "project-write", tool: "Edit", sessionName: "backend" }), dir);

    const recovered = recoverPending(dir);
    expect(recovered.malformed).toEqual([]);
    expect(recovered.rows.map((row) => row.id).sort()).toEqual(["r1", "r2"]);
    expect(recovered.rows.find((row) => row.id === "r2")).toEqual(
      request("r2", { sessionId: "session-2", class: "project-write", tool: "Edit", sessionName: "backend" }),
    );
  });

  test("a resolved row is not recovered and a second resolve reports already-resolved", () => {
    submitRequest(request("r1"), dir);
    submitRequest(request("r2"), dir);

    const first = resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    expect(first).toEqual({ ok: true, applied: true });

    expect(recoverPending(dir).rows.map((row) => row.id)).toEqual(["r2"]);

    const second = resolveRequest("r1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("already-resolved");
    }
  });

  test("the first resolution is the one that stays", async () => {
    submitRequest(request("r1"), dir);
    resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    resolveRequest("r1", { status: "dropped", reason: "late" }, dir);

    const outcome = await awaitResolution("r1", { deadlineMs: 50, pollMs: 5, dir });
    expect(outcome.kind).toBe("resolved");
    if (outcome.kind === "resolved") {
      expect(outcome.resolution.status).toBe("answered");
      expect(outcome.resolution.answer).toEqual({ decision: "allow" });
    }
  });

  // resolveRequest is synchronous, so these calls run one after another: this checks that a second
  // resolve is refused, not that two processes racing on the file are. The race itself rests on the
  // hard-link publish in writeResolution, tested directly below.
  test("repeated resolves of one row apply exactly one resolution", async () => {
    submitRequest(request("r1"), dir);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        Promise.resolve().then(() => resolveRequest("r1", { status: "answered", answer: { decision: "allow" }, reason: `writer-${index}` }, dir)),
      ),
    );
    expect(results.filter((result) => result.ok).length).toBe(1);
    expect(results.filter((result) => !result.ok).every((result) => !result.ok && result.reason === "already-resolved")).toBe(true);
  });

  test("writeResolution publishes once: true for the first call, false for the second, and the first body stays", () => {
    submitRequest(request("r1"), dir);
    expect(writeResolution("r1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: "first" }, dir)).toBe(true);
    expect(writeResolution("r1", { status: "dropped", reason: "second" }, dir)).toBe(false);
    expect(readResolution("r1", dir)).toMatchObject({ state: "resolved", resolution: { status: "answered", reason: "first" } });
    // The temp files of both calls are gone; only the request and its resolution remain.
    expect(inboxFiles().sort()).toEqual(["r1.json", "r1.resolution.json"]);
  });

  test("a scan of the inbox removes resolution temp files older than an hour and keeps a fresh one (SEC-R2-003)", () => {
    submitRequest(request("r1"), dir);
    const inbox = assistantInboxDir(dir);
    const stale = path.join(inbox, "r1.resolution.json.tmp-1-aaaaaaaaaaaa");
    const fresh = path.join(inbox, "r1.resolution.json.tmp-2-bbbbbbbbbbbb");
    writeOwnerOnlyFileAtomic(stale, "{}\n");
    writeOwnerOnlyFileAtomic(fresh, "{}\n");
    const old = new Date(Date.now() - STALE_TEMP_MS - 60_000);
    utimesSync(stale, old, old);

    expect(listPending(dir).map((row) => row.id)).toEqual(["r1"]);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  test("resolving an unknown id reports not-found and creates no file", () => {
    expect(resolveRequest("ghost", { status: "dropped" }, dir)).toEqual({ ok: false, reason: "not-found" });
    expect(resolveRequest("../ghost", { status: "dropped" }, dir)).toEqual({ ok: false, reason: "invalid-id" });
    expect(inboxFiles()).toEqual([]);
  });

  test("an unreadable request file is reported as malformed and does not hide the other rows", () => {
    submitRequest(request("good"), dir);
    // Written through the broker's own door with a hostile shape: a truncated file from a crashed writer.
    submitRequest(request("bad"), dir);
    corruptRequestFile("bad");

    const recovered = recoverPending(dir);
    expect(recovered.rows.map((row) => row.id)).toEqual(["good"]);
    expect(recovered.malformed).toEqual(["bad"]);
    expect(listPending(dir).map((row) => row.id)).toEqual(["good"]);
  });

  test("a resolution file that cannot be read closes the row instead of reopening it", () => {
    submitRequest(request("r1"), dir);
    corruptResolutionFile("r1");
    expect(recoverPending(dir).rows).toEqual([]);
    expect(resolveRequest("r1", { status: "answered", answer: { decision: "allow" } }, dir)).toEqual({ ok: false, reason: "already-resolved" });
  });
});

describe("awaitResolution", () => {
  test("returns the resolution a second process writes while the session waits", async () => {
    submitRequest(request("r1"), dir);
    setTimeout(() => {
      resolveRequest("r1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    }, 30);
    const outcome = await awaitResolution("r1", { deadlineMs: 2000, pollMs: 5, dir });
    expect(outcome.kind).toBe("resolved");
    if (outcome.kind === "resolved") {
      expect(outcome.resolution.answer).toEqual({ decision: "deny" });
    }
  });

  test("returns deadline when nothing resolves, and writes nothing", async () => {
    submitRequest(request("r1"), dir);
    const started = Date.now();
    const outcome = await awaitResolution("r1", { deadlineMs: 60, pollMs: 10, dir });
    expect(outcome).toEqual({ kind: "deadline" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(recoverPending(dir).rows.map((row) => row.id)).toEqual(["r1"]);
  });

  test("a missing request and an invalid id fall back at once", async () => {
    expect(await awaitResolution("ghost", { deadlineMs: 500, pollMs: 5, dir })).toEqual({ kind: "deadline" });
    expect(await awaitResolution("../x", { deadlineMs: 500, pollMs: 5, dir })).toEqual({ kind: "deadline" });
  });

  test("an aborted wait returns deadline so the session falls back to its human legs", async () => {
    submitRequest(request("r1"), dir);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const outcome = await awaitResolution("r1", { deadlineMs: 5000, pollMs: 5, dir, signal: controller.signal });
    expect(outcome).toEqual({ kind: "deadline" });
  });
});

function inboxFiles(): string[] {
  return existsSync(assistantInboxDir(dir)) ? readdirSync(assistantInboxDir(dir)) : [];
}

// Test-side damage helpers: they act on the files the broker owns, through the same paths the broker uses.
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";

function corruptRequestFile(id: string): void {
  writeOwnerOnlyFileAtomic(path.join(assistantInboxDir(dir), `${id}.json`), "{ not json");
}

function corruptResolutionFile(id: string): void {
  writeOwnerOnlyFileAtomic(path.join(assistantInboxDir(dir), `${id}.resolution.json`), "{ not json");
}
