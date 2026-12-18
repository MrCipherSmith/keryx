// Answers given outside Telegram: Keryx Desktop's Status panel and the assistant chat (owner decisions 2026-12-18).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requestStatus, resolveRequest, submitRequest } from "./broker";
import { listDecisions } from "./journal";
import { answerRequest, assistantMayAnswer, checkAnswer, deletesOrForces, requestDetailView } from "./request-answer";
import type { AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-request-answer-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-18T10:00:00.000Z");
const alive = { isAlive: () => true, now: () => T0 + 1_000 };

function row(over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id: "req1",
    sessionId: "proj-s1",
    project: "/work/app",
    class: "project-shell",
    kind: "execute",
    tool: "shell_exec",
    args: "bun test",
    reason: "run the tests",
    raisedAt: new Date(T0).toISOString(),
    sessionStateRef: "proj-s1:turn-1",
    ...over,
  };
}

const question = (over: Partial<AssistantRequest> = {}): AssistantRequest =>
  row({
    id: "ask1",
    class: "question-clarify",
    kind: "ask",
    tool: "_keryx/ask_user",
    args: {
      question: "Which branch?",
      options: [
        { id: "main", label: "Main", description: "", recommended: true },
        { id: "dev", label: "Dev", description: "the dev line", recommended: false },
      ],
      allowFreeform: false,
    },
    ...over,
  });

function put(request: AssistantRequest): void {
  expect(submitRequest(request, dir)).toEqual({ ok: true });
}

describe("assistantMayAnswer: the dangerous requests stay the operator's", () => {
  test("a routine command, a read and a bounded question may be answered", () => {
    expect(assistantMayAnswer(row(), undefined, dir)).toEqual({ ok: true });
    expect(assistantMayAnswer(row({ class: "read-only-tool", kind: "read", tool: "read_file", args: "a.ts" }), undefined, dir)).toEqual({ ok: true });
    expect(assistantMayAnswer(question(), undefined, dir)).toEqual({ ok: true });
  });

  test("floor classes, the assistant's own rows and calls keryx cannot place are refused", () => {
    for (const cls of ["publish", "destructive", "escalated-by-permission-layer", "agent-launch-unbounded"] as const) {
      expect(assistantMayAnswer(row({ class: cls }), undefined, dir).ok).toBe(false);
    }
    expect(assistantMayAnswer(row({ asker: "assistant-chat" }), undefined, dir).ok).toBe(false);
    // An edit outside the project, or a tool keryx cannot place.
    expect(assistantMayAnswer(row({ class: "unknown", kind: "edit", tool: "apply_patch" }), undefined, dir).ok).toBe(false);
    // The stored class is not trusted: a publish command is a publish.
    expect(assistantMayAnswer(row({ args: "git push origin main" }), undefined, dir).ok).toBe(false);
  });

  test("deleting files, discarding work and forcing are the operator's even when keryx's classifier calls them routine", () => {
    for (const command of ["rm -rf build", "rm a.txt", "find . -name '*.log' -delete", "git clean -fdx", "git reset --hard HEAD~1", "git checkout -- src", "git branch -D topic", "git rebase --force-rebase", "ls | xargs rm", "/bin/rm x"]) {
      expect(deletesOrForces(command)).toBe(true);
      expect(assistantMayAnswer(row({ args: command }), undefined, dir).ok).toBe(false);
    }
    for (const command of ["bun test", "keryx update", "git status", "git commit -m 'remove notes'", "npm run format"]) expect(deletesOrForces(command)).toBe(false);
  });

  test("a free-form question may be answered, unless the session read untrusted content before it asked", () => {
    const free = question({ class: "unknown", args: { question: "Name?", options: [], allowFreeform: true } });
    expect(assistantMayAnswer(free, undefined, dir)).toEqual({ ok: true });
    const tainted = question({ class: "unknown", args: { question: "Name?", options: [], allowFreeform: true, untrustedContent: true } });
    expect(assistantMayAnswer(tainted, undefined, dir).ok).toBe(false);
  });

  test("a rights file that says never, or cannot be used, refuses", () => {
    const rights = { ok: true as const, rights: { version: 1 as const, default: "suggest-only" as const, classes: { "project-shell": "never" as const }, projects: {} }, rightsVersion: 1, source: "file" as const };
    expect(assistantMayAnswer(row(), rights).ok).toBe(false);
    expect(assistantMayAnswer(row(), { ok: false, reason: "invalid", detail: "x" }).ok).toBe(false);
  });
});

describe("answerRequest", () => {
  test("the operator's Desktop answer settles a pending permission and is journaled via desktop", () => {
    put(row());
    expect(answerRequest("req1", { verb: "allow" }, "operator", { dir, ...alive })).toEqual({ ok: true, answer: { decision: "allow" } });
    expect(requestStatus("req1", dir)).toMatchObject({ status: "answered", resolution: { decidedBy: "operator", reason: "desktop" } });
    expect(listDecisions(dir)).toMatchObject([{ requestId: "req1", outcome: "answered", decidedBy: "operator", via: "desktop" }]);
  });

  test("the first answer wins: a second one is refused and writes nothing", () => {
    put(row());
    resolveRequest("req1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator", reason: "telegram" }, dir);
    expect(answerRequest("req1", { verb: "allow" }, "assistant", { dir, ...alive })).toEqual({ ok: false, reason: "already answered or closed" });
    expect(listDecisions(dir)).toEqual([]);
  });

  test("the assistant answers a question with an option; a dangerous request is refused for it but not for the operator", () => {
    put(question());
    expect(answerRequest("ask1", { verb: "answer", text: "Dev" }, "assistant", { dir, ...alive })).toEqual({ ok: true, answer: { decision: "other", text: "dev" } });
    expect(listDecisions(dir)).toMatchObject([{ requestId: "ask1", decidedBy: "assistant", via: "assistant-chat" }]);
    put(row({ id: "rm1", args: "rm -rf dist" }));
    expect(answerRequest("rm1", { verb: "allow" }, "assistant", { dir, ...alive }).ok).toBe(false);
    expect(requestStatus("rm1", dir)).toMatchObject({ status: "pending" });
    expect(answerRequest("rm1", { verb: "deny" }, "operator", { dir, ...alive }).ok).toBe(true);
  });

  test("a verb or text the request does not take is refused", () => {
    put(row());
    put(question());
    expect(checkAnswer("req1", { verb: "answer", text: "yes" }, "operator", { dir, ...alive }).ok).toBe(false);
    expect(checkAnswer("ask1", { verb: "allow" }, "operator", { dir, ...alive }).ok).toBe(false);
    expect(checkAnswer("ask1", { verb: "answer", text: "staging" }, "operator", { dir, ...alive })).toMatchObject({ ok: false, reason: expect.stringContaining("names no option") });
    expect(checkAnswer("ask1", { verb: "deny" }, "operator", { dir, ...alive })).toMatchObject({ ok: true, answer: { decision: "deny" } });
  });

  test("a row whose session gave up or is gone is not answered", () => {
    put(row({ deadlineMs: 500 }));
    expect(answerRequest("req1", { verb: "allow" }, "operator", { dir, ...alive })).toMatchObject({ ok: false, reason: expect.stringContaining("deadline") });
    put(row({ id: "gone1", askerPid: 999_999 }));
    expect(answerRequest("gone1", { verb: "allow" }, "operator", { dir, isAlive: () => false, now: alive.now })).toMatchObject({ ok: false, reason: expect.stringContaining("gone") });
    expect(answerRequest("nope", { verb: "allow" }, "operator", { dir })).toEqual({ ok: false, reason: "no such request" });
  });
});

describe("requestDetailView", () => {
  test("a permission reads its command and offers allow and deny; a question its options and answer or deny", () => {
    expect(requestDetailView(row())).toMatchObject({ requestKind: "permission", summary: "bun test", detail: "bun test", verbs: ["allow", "deny"] });
    const view = requestDetailView(question());
    expect(view).toMatchObject({ requestKind: "question", verbs: ["answer", "deny"], allowFreeform: false });
    expect(view.options?.map((option) => option.id)).toEqual(["main", "dev"]);
    expect(view.detail).toContain("Which branch?");
  });

  test("hidden characters are shown and take Allow away", () => {
    const view = requestDetailView(row({ args: "echo \u202Eevil" }));
    expect(view.detail).toContain("⟦U+202E⟧");
    expect(view.verbs).toEqual(["deny"]);
  });
});
