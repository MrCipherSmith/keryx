// AC13: every answer is written to the assistant's decision journal with request id, session, project,
// class, matched rule, rights version, model and who decided, and a revocation marks one answer
// revoked. The assistant never writes `decidedBy: "operator"` except from the verified callback path.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { appendOwnerOnlyLine } from "../lib/config-dir";
import { FakeBotApi } from "../remote/fake-bot-api";
import { fileMode, STRANGER_ID } from "../remote/remote.test-helpers";
import { requestStatus, resolveRequest } from "./broker";
import { createCallbackHandler } from "./callbacks";
import * as journalModule from "./journal";
import { journalDropped, journalEscalation, journalOperatorAnswer, listDecisions, readJournal, revokeDecision, type DecisionBase } from "./journal";
import { assistantJournalPath } from "./paths";
import { DEADLINE_MS, makeDir, post, press, request, T0, TELEGRAM } from "./telegram.test-helpers";

let dir: string;
beforeEach(() => {
  dir = makeDir("journal");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const base = (over: Partial<DecisionBase> = {}): DecisionBase => ({
  request: request("r1", { class: "project-write" }),
  ruleMatched: "suggest-only",
  rightsVersion: 12,
  model: "p/m",
  now: () => new Date("2026-12-14T10:05:00.000Z"),
  ...over,
});
const PRESS = { via: "telegram", fromId: 4242, chatId: TELEGRAM.chatId } as const;

describe("the records", () => {
  test("an escalation carries every field, decided by the assistant", () => {
    journalEscalation(base(), dir);
    expect(readJournal(dir).entries).toEqual([
      {
        kind: "decision",
        requestId: "r1",
        sessionId: "s1",
        project: "/work/app",
        class: "project-write",
        outcome: "escalated",
        answer: null,
        ruleMatched: "suggest-only",
        rightsVersion: 12,
        model: "p/m",
        decidedBy: "assistant",
        decidedAt: "2026-12-14T10:05:00.000Z",
      },
    ]);
  });

  test("an operator answer is decided by the operator and says how it arrived", () => {
    journalOperatorAnswer({ ...base(), answer: { decision: "allow" }, press: PRESS }, dir);
    expect(listDecisions(dir)).toMatchObject([
      { requestId: "r1", outcome: "answered", answer: { decision: "allow" }, decidedBy: "operator", via: "telegram", rightsVersion: 12, model: "p/m", ruleMatched: "suggest-only", revoked: false },
    ]);
  });

  test("a dropped request is the assistant's record, with a note", () => {
    journalDropped({ ...base(), note: "deadline passed" }, dir);
    expect(listDecisions(dir)).toMatchObject([{ outcome: "dropped", decidedBy: "assistant", answer: null, note: "deadline passed" }]);
  });

  test("the file is owner-only, one JSON document per line", () => {
    journalEscalation(base(), dir);
    journalEscalation(base({ request: request("r2") }), dir);
    expect(fileMode(assistantJournalPath(dir))).toBe(0o600);
    const lines = readFileSync(assistantJournalPath(dir), "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  test("an operator's free text is redacted before it is stored", () => {
    const secret = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD";
    journalOperatorAnswer({ ...base(), answer: { decision: "other", text: `use Authorization: Bearer ${secret}` }, press: PRESS }, dir);
    expect(readFileSync(assistantJournalPath(dir), "utf8")).not.toContain(secret);
  });

  test("an unreadable line is counted and the rest still reads", () => {
    journalEscalation(base(), dir);
    appendOwnerOnlyLine(assistantJournalPath(dir), "not json");
    appendOwnerOnlyLine(assistantJournalPath(dir), JSON.stringify({ kind: "decision", requestId: "x" }));
    const read = readJournal(dir);
    expect(read.entries).toHaveLength(1);
    expect(read.malformed).toBe(2);
  });

  test("an empty journal reads as empty", () => {
    expect(readJournal(dir)).toEqual({ entries: [], malformed: 0 });
    expect(listDecisions(dir)).toEqual([]);
  });
});

describe("revocation", () => {
  test("marks the answer revoked, keeps the original line, and refuses a second revoke", () => {
    journalOperatorAnswer({ ...base(), answer: { decision: "allow" }, press: PRESS }, dir);
    const before = readFileSync(assistantJournalPath(dir), "utf8");

    expect(revokeDecision("r1", "wrong call", dir, () => new Date("2026-12-14T11:00:00.000Z"))).toEqual({ ok: true, revokedAt: "2026-12-14T11:00:00.000Z" });
    expect(listDecisions(dir)).toMatchObject([{ requestId: "r1", revoked: true, revokedAt: "2026-12-14T11:00:00.000Z", revokeReason: "wrong call" }]);
    // Append-only: the original line is untouched, the revocation is a second line.
    const after = readFileSync(assistantJournalPath(dir), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split("\n")).toHaveLength(2);

    expect(revokeDecision("r1", "again", dir)).toEqual({ ok: false, reason: "already-revoked" });
  });

  test("refuses what has no answer to revoke", () => {
    journalEscalation(base(), dir);
    expect(revokeDecision("r1", "x", dir)).toEqual({ ok: false, reason: "not-answered" });
    expect(revokeDecision("r404", "x", dir)).toEqual({ ok: false, reason: "not-found" });
    expect(revokeDecision("not an id", "x", dir)).toEqual({ ok: false, reason: "invalid-id" });
  });

  test("a revocation does not undo what the session already received", async () => {
    const api = new FakeBotApi();
    const { messageId } = await post(api, dir);
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 30_000 });
    await handler.handle([press(api, "allow", "r1", { messageId })]);

    expect(revokeDecision("r1", "changed my mind", dir)).toMatchObject({ ok: true });
    expect(listDecisions(dir, { outcome: "answered" })).toMatchObject([{ requestId: "r1", revoked: true }]);
    // The answer the session got is still the answer.
    expect(requestStatus("r1", dir)).toMatchObject({ status: "answered", resolution: { answer: { decision: "allow" }, decidedBy: "operator" } });
  });
});

describe("who may write `decidedBy: operator`", () => {
  test("an operator record needs a verified press", () => {
    expect(() => journalOperatorAnswer({ ...base(), answer: { decision: "allow" }, press: { via: "telegram", fromId: Number.NaN, chatId: 1 } }, dir)).toThrow();
    expect(() => journalOperatorAnswer({ ...base(), answer: { decision: "allow" }, press: { via: "cli", fromId: 1, chatId: 1 } as any }, dir)).toThrow();
    expect(readJournal(dir).entries).toEqual([]);
  });

  test("the journal module offers no generic writer", () => {
    expect(Object.keys(journalModule).sort()).toEqual(
      ["journalAssistantAnswer", "journalDropped", "journalEscalation", "journalOperatorAnswer", "journalUndelivered", "listDecisions", "readJournal", "revokeDecision"],
    );
  });

  test("only the callback path writes it: an escalation, a stranger and a closed row leave no operator record", async () => {
    const api = new FakeBotApi();
    const { messageId } = await post(api, dir, "r1");
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS, now: () => T0 + 30_000 });
    await handler.handle([press(api, "allow", "r1", { messageId, fromId: STRANGER_ID })]);
    resolveRequest("r1", { status: "dropped", reason: "settled-by-session" }, dir);
    await handler.handle([press(api, "allow", "r1", { messageId })]);
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toEqual([]);

    // One verified press on a live request produces exactly one operator record.
    const second = await post(api, dir, "r2", { sessionId: "s2" });
    await handler.handle([press(api, "deny", "r2", { messageId: second.messageId })]);
    expect(listDecisions(dir).filter((entry) => entry.decidedBy === "operator")).toMatchObject([{ requestId: "r2", answer: { decision: "deny" } }]);
  });

  test("no source file but the callback path (and the session-side result type) names it", () => {
    const here = import.meta.dir;
    const writers = readdirSync(here)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".test-helpers.ts"))
      .filter((name) =>
        readFileSync(path.join(here, name), "utf8")
          .split("\n")
          // Comments may talk about it; code may not.
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .some((line) => /decidedBy\s*:\s*"operator"/.test(line)),
      )
      .sort();
    // answer-provider.ts only RETURNS an operator answer to a session; callbacks.ts writes a Telegram press and
    // request-answer.ts an answer given in Keryx Desktop's Status panel (`keryx assistant answer`).
    expect(writers).toEqual(["answer-provider.ts", "callbacks.ts", "request-answer.ts"]);
  });
});
