import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRequest, submitRequest } from "./broker";
import { buildHistoryView, renderHistoryText } from "./history";
import { journalDropped, journalEscalation, journalOperatorAnswer, type DecisionBase } from "./journal";
import type { AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "assistant-history-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function row(id: string, over: Partial<AssistantRequest> = {}): DecisionBase {
  const request: AssistantRequest = {
    id,
    sessionId: "s1",
    project: "/work/app",
    class: "project-shell",
    kind: "execute",
    tool: "shell_exec",
    args: JSON.stringify({ command: "bun test" }),
    reason: "run the tests",
    raisedAt: "2026-12-17T10:00:00.000Z",
    sessionStateRef: "s1:turn-1",
    sessionName: "Fix login",
    ...over,
  };
  expect(submitRequest(request, dir)).toEqual({ ok: true });
  const base = { request, ruleMatched: null, rightsVersion: null, model: null };
  journalEscalation(base, dir);
  return base;
}

describe("assistant history", () => {
  test("one entry per request, newest first, with what was asked and how it ended", () => {
    const answered = row("answered1");
    resolveRequest("answered1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator", reason: "telegram" }, dir);
    journalOperatorAnswer({ ...answered, answer: { decision: "allow" }, press: { via: "telegram", fromId: 1, chatId: -1 } }, dir);
    const settled = row("settled1");
    resolveRequest("settled1", { status: "dropped", reason: "settled-by-session" }, dir);
    journalDropped({ ...settled, note: "settled by the session elsewhere" }, dir);
    row("waiting1");

    const { entries } = buildHistoryView(dir);
    expect(entries.map((entry) => [entry.id, entry.outcome, entry.answeredBy, entry.via])).toEqual([
      ["waiting1", "waiting", null, null],
      ["settled1", "settled", null, "session"],
      ["answered1", "allowed", "you", "Telegram"],
    ]);
    expect(entries[2]).toMatchObject({ project: "app", session: "Fix login", what: "bun test", projectPath: "/work/app" });
    expect(renderHistoryText({ entries })).toContain("app  bun test  allowed by you in Telegram");
  });

  test("the limit keeps the newest, and an empty journal says so", () => {
    expect(renderHistoryText(buildHistoryView(dir))).toBe("No relayed requests yet.\n");
    row("a1");
    row("a2");
    expect(buildHistoryView(dir, 1).entries.map((entry) => entry.id)).toEqual(["a2"]);
  });
});
