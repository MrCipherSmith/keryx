// A1.2: the request classifier maps existing permission data onto the PRD classes. Unknown is the
// safe default and every class the classifier cannot place stays in the floor.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyRequest, type ClassifyInput } from "./classifier";
import { FLOOR_CLASSES, isFloorClass } from "./types";

const project = "/work/app";
const base = (over: Partial<ClassifyInput>): ClassifyInput => ({ tool: "read_file", kind: "read", project, ...over });
const meta = (over: Record<string, unknown> = {}) => ({ fingerprint: "f", destructive: false, ...over });

describe("classifyRequest", () => {
  test("read and search kinds are read-only-tool", () => {
    expect(classifyRequest(base({ kind: "read" }))).toBe("read-only-tool");
    expect(classifyRequest(base({ tool: "search_code", kind: "search" }))).toBe("read-only-tool");
  });

  test("edit inside the project is project-write, outside or with no path is unknown", () => {
    expect(classifyRequest(base({ tool: "apply_patch", kind: "edit", paths: ["src/a.ts", "/work/app/b.ts"] }))).toBe("project-write");
    expect(classifyRequest(base({ tool: "apply_patch", kind: "edit", paths: ["../other/a.ts"] }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "apply_patch", kind: "edit", paths: ["/etc/passwd"] }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "apply_patch", kind: "edit", paths: ["/work/app-evil/x"] }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "apply_patch", kind: "edit" }))).toBe("unknown");
  });

  test("SEC-01: an edit or a cwd through a link out of an existing project is unknown", () => {
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-classifier-outside-")));
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-classifier-project-")));
    try {
      mkdirSync(path.join(root, "src"));
      symlinkSync(outside, path.join(root, "notes"));
      const at = (over: Partial<ClassifyInput>): ClassifyInput => ({ ...base(over), project: root });
      expect(classifyRequest(at({ tool: "apply_patch", kind: "edit", paths: ["src/a.ts"] }))).toBe("project-write");
      expect(classifyRequest(at({ tool: "apply_patch", kind: "edit", paths: ["notes/a.ts"] }))).toBe("unknown");
      expect(classifyRequest(at({ tool: "shell_exec", kind: "execute", command: "ls", cwd: path.join(root, "notes") }))).toBe("unknown");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a non-destructive shell command in the project is project-shell", () => {
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "ls -la" }))).toBe("project-shell");
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "ls", cwd: "/elsewhere" }))).toBe("unknown");
  });

  test("destructive and publish commands are floor classes", () => {
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "rm -rf /" }))).toBe("destructive");
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "git push origin main" }))).toBe("publish");
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "ls", meta: meta({ destructive: true }) }))).toBe("destructive");
  });

  test("hcLaunch is agent-launch-unbounded", () => {
    expect(classifyRequest(base({ tool: "shell_exec", kind: "execute", command: "hc run x", meta: meta({ hcLaunch: "x" }) }))).toBe("agent-launch-unbounded");
  });

  test("any other escalation of the permission layer is escalated-by-permission-layer", () => {
    for (const flag of [{ credentials: true }, { untrustedOrigin: true }, { hookAsk: true }, { alwaysAsk: true }, { foreignRoot: "/x" }]) {
      expect(classifyRequest(base({ kind: "read", meta: meta(flag) }))).toBe("escalated-by-permission-layer");
    }
  });

  test("a bounded _keryx/ask_user is question-clarify; unbounded or irreversible is not", () => {
    const ask = (over: object) => base({ tool: "_keryx/ask_user", kind: "ask", askUser: { options: 3, ...over } });
    expect(classifyRequest(ask({}))).toBe("question-clarify");
    expect(classifyRequest(ask({ options: 1 }))).toBe("unknown");
    expect(classifyRequest(ask({ options: 40 }))).toBe("unknown");
    expect(classifyRequest(ask({ allowFreeform: true }))).toBe("unknown");
    expect(classifyRequest(ask({ untrustedContent: true }))).toBe("unknown");
    expect(classifyRequest(ask({ irreversible: true }))).toBe("destructive");
  });

  test("a review confirmation is review-confirm", () => {
    expect(classifyRequest(base({ tool: "_keryx/ask_user", kind: "ask", askUser: { options: 2 }, reviewConfirmation: true }))).toBe("review-confirm");
  });

  test("a request raised by the assistant is self-request, ahead of everything else", () => {
    expect(classifyRequest(base({ kind: "read", fromAssistant: true }))).toBe("self-request");
  });

  test("anything not placed is unknown, and unknown is in the floor", () => {
    expect(classifyRequest(base({ tool: "web_fetch", kind: "fetch" }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "use_tool", kind: "execute" }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "x", kind: "" }))).toBe("unknown");
    expect(classifyRequest(base({ tool: "x", kind: "brand-new-kind" }))).toBe("unknown");
    expect(isFloorClass("unknown")).toBe(true);
    expect(FLOOR_CLASSES).toContain("unknown");
  });
});
