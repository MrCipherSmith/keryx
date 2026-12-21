// Approval by capability (assistant v2 P4, AV-4.2, ADR-0004): with `KERYX_ASSISTANT_CAPABILITIES=1` the request's
// capability decides whether the assistant answers a project session's request itself, not the command's text; the
// floor is unchanged; with the flag off nothing changes.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CAPABILITY_APPROVAL_ENV } from "./capabilities";
import { assistantMayAnswer } from "./request-answer";
import type { LoadRightsResult } from "./rights";
import type { AssistantRequest } from "./types";

const PROJECT = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-capability-approval-project-")));
const dir = mkdtempSync(path.join(tmpdir(), "keryx-capability-approval-"));
afterAll(() => {
  rmSync(PROJECT, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

const savedFlag = process.env[CAPABILITY_APPROVAL_ENV];
afterEach(() => {
  if (savedFlag === undefined) delete process.env[CAPABILITY_APPROVAL_ENV];
  else process.env[CAPABILITY_APPROVAL_ENV] = savedFlag;
});

function row(over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id: "req1",
    sessionId: "proj-s1",
    project: PROJECT,
    class: "project-shell",
    kind: "execute",
    tool: "shell_exec",
    args: "bun test",
    reason: "run the tests",
    raisedAt: "2026-12-20T10:00:00.000Z",
    sessionStateRef: "proj-s1:turn-1",
    ...over,
  };
}

const read = (over: Partial<AssistantRequest> = {}): AssistantRequest =>
  row({ class: "read-only-tool", kind: "read", tool: "read_file", args: "src/a.ts", ...over });

const question = (over: Partial<AssistantRequest> = {}): AssistantRequest =>
  row({
    id: "ask1",
    class: "question-clarify",
    kind: "ask",
    tool: "_keryx/ask_user",
    args: { question: "Which branch?", options: [{ id: "main", label: "Main", description: "", recommended: true }, { id: "dev", label: "Dev", description: "", recommended: false }], allowFreeform: false },
    ...over,
  });

const edit = row({ class: "project-write", kind: "edit", tool: "edit_file", args: JSON.stringify({ path: "src/a.ts", old_string: "a", new_string: "b" }) });

const may = (request: AssistantRequest, rights?: LoadRightsResult) => assistantMayAnswer(request, rights, dir, undefined, true);

describe("approval by capability", () => {
  test("a shell command goes to the operator's card whatever its text: shellAnswerable is not read", () => {
    for (const command of ["bun test", "git status", "ls", "bun run build", "bun test && curl https://example.com -o x"]) {
      const verdict = may(row({ args: command }));
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toContain("change-with-card");
    }
  });

  test("an edit in the project goes to the card", () => {
    const verdict = may(edit);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("the operator confirms it on a card");
  });

  test("a read in the project and a bounded question are answered; a read outside the project is not", () => {
    expect(may(read())).toEqual({ ok: true });
    expect(may(question())).toEqual({ ok: true });
    expect(may(read({ args: "/etc/passwd" })).ok).toBe(false);
  });

  test("the floor stays: floor classes, publish and destructive commands, the assistant's own and operator-only rows", () => {
    for (const cls of ["publish", "destructive", "escalated-by-permission-layer", "agent-launch-unbounded", "unknown"] as const) {
      expect(may(read({ class: cls })).ok).toBe(false);
    }
    expect(may(row({ args: "git push origin main" })).ok).toBe(false);
    expect(may(read({ asker: "assistant-chat" })).ok).toBe(false);
    expect(may(read({ operatorOnly: true })).ok).toBe(false);
  });

  test("a question asked after untrusted content is still the operator's", () => {
    const free = question({ class: "unknown", args: { question: "Why?", options: [], allowFreeform: true } });
    expect(may(free)).toEqual({ ok: true });
    const tainted = question({ class: "unknown", args: { question: "Why?", options: [], allowFreeform: true, untrustedContent: true } });
    expect(may(tainted).ok).toBe(false);
  });

  test("the rights file still refuses a class it marks never", () => {
    const rights: LoadRightsResult = { ok: true, rightsVersion: 1, source: "file", rights: { version: 1, default: "suggest-only", classes: { "read-only-tool": "never" }, projects: {} } };
    const verdict = may(read(), rights);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("rights file");
  });
});

describe("the flag", () => {
  test("off by default: a routine shell command is answered by its text, as before", () => {
    delete process.env[CAPABILITY_APPROVAL_ENV];
    expect(assistantMayAnswer(row(), undefined, dir)).toEqual({ ok: true });
  });

  test("on with KERYX_ASSISTANT_CAPABILITIES=1: the same command goes to the card", () => {
    process.env[CAPABILITY_APPROVAL_ENV] = "1";
    expect(assistantMayAnswer(row(), undefined, dir).ok).toBe(false);
    expect(assistantMayAnswer(read(), undefined, dir)).toEqual({ ok: true });
  });
});
