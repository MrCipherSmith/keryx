// Flow 542 (review r2 F-043, second half): an existing workspace is checked, not followed or trusted.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureAssistantWorkspace } from "./assistant-workspace";

const posix = process.platform !== "win32" && typeof process.getuid === "function";
const posixTest = posix ? test : test.skip;

const roots: string[] = [];
function scratch(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-ws-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("ensureAssistantWorkspace on an existing directory", () => {
  posixTest("F-043: a workspace that is a symlink is refused", () => {
    const root = scratch();
    const target = path.join(root, "elsewhere");
    mkdirSync(target, { mode: 0o700 });
    const dir = path.join(root, "home", "assistant");
    mkdirSync(path.dirname(dir), { recursive: true });
    symlinkSync(target, dir);
    expect(() => ensureAssistantWorkspace(dir)).toThrow(/symbolic link/);
  });

  posixTest("F-043: a workspace owned by another user is refused", () => {
    const root = scratch();
    const dir = path.join(root, "home", "assistant");
    ensureAssistantWorkspace(dir);
    const uid = process.getuid?.() ?? 0;
    const spy = spyOn(process, "getuid").mockReturnValue(uid + 1);
    try {
      expect(() => ensureAssistantWorkspace(dir)).toThrow(/another user/);
    } finally {
      spy.mockRestore();
    }
  });

  posixTest("F-043: an existing workspace left wider than owner-only is tightened to 0700", () => {
    const root = scratch();
    const dir = path.join(root, "home", "assistant");
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    fs.chmodSync(dir, 0o755);
    ensureAssistantWorkspace(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  posixTest("F-043: a chmod of the existing workspace that fails is surfaced, not ignored", () => {
    const root = scratch();
    const dir = path.join(root, "home", "assistant");
    ensureAssistantWorkspace(dir);
    const spy = spyOn(fs, "chmodSync").mockImplementation((target) => {
      if (String(target) === dir) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    try {
      expect(() => ensureAssistantWorkspace(dir)).toThrow(/cannot be made owner-only/);
    } finally {
      spy.mockRestore();
    }
  });

  posixTest("F-043: a parent that cannot be made owner-only is refused", () => {
    const root = scratch();
    const parent = path.join(root, "home");
    const dir = path.join(parent, "assistant");
    const spy = spyOn(fs, "chmodSync").mockImplementation((target) => {
      if (String(target) === parent) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    try {
      expect(() => ensureAssistantWorkspace(dir)).toThrow(/cannot be made owner-only/);
    } finally {
      spy.mockRestore();
    }
  });
});
