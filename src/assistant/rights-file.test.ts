// R8, R11, AC3: the rights file loader. A file with a write bit is refused, a file that opens a floor
// class (or the default) to `answer` is rejected at load, a missing file means suggest-only everywhere,
// and the assistant has no function that writes the file.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureAssistantDir, assistantRightsPath } from "./paths";
import { defaultRights, effectiveRight, grantedAnswer, loadRights, parseRights } from "./rights";
import { FLOOR_CLASSES, REQUEST_CLASSES } from "./types";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-rights-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function putRights(value: unknown, mode = 0o444): string {
  ensureAssistantDir(dir);
  const file = assistantRightsPath(dir);
  rmSync(file, { force: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
  chmodSync(file, mode);
  return file;
}

describe("loading", () => {
  test("a missing file means suggest-only for every class", () => {
    const loaded = loadRights(dir);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.source).toBe("defaults");
    for (const cls of REQUEST_CLASSES) expect(effectiveRight(loaded.rights, cls)).toBe("suggest-only");
  });

  test("a valid read-only file loads and carries a content-derived version", () => {
    putRights({ version: 1, default: "suggest-only", classes: { "read-only-tool": "answer", "project-shell": "never" }, deadlineSeconds: 60 });
    const first = loadRights(dir);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.source).toBe("file");
    expect(typeof first.rightsVersion).toBe("number");
    expect(effectiveRight(first.rights, "project-shell")).toBe("never");
    // answer is loaded and validated but is not answering in this phase
    expect(effectiveRight(first.rights, "read-only-tool")).toBe("suggest-only");
    expect(grantedAnswer(first.rights, "read-only-tool")).toBe(true);

    putRights({ version: 1, classes: { "read-only-tool": "suggest-only" } });
    const second = loadRights(dir);
    expect(second.ok && second.rightsVersion).not.toBe(first.rightsVersion);
    const again = loadRights(dir);
    expect(again.ok && again.rightsVersion).toBe(second.ok && second.rightsVersion);
  });

  test("a file with any write bit is refused as writable", () => {
    for (const mode of [0o644, 0o666, 0o464, 0o442, 0o600]) {
      putRights({ version: 1 }, mode);
      const loaded = loadRights(dir);
      expect(loaded).toMatchObject({ ok: false, reason: "writable" });
    }
  });

  test("invalid JSON and a wrong version are refused", () => {
    putRights("{ not json");
    expect(loadRights(dir)).toMatchObject({ ok: false, reason: "invalid" });
    putRights({ version: 2 });
    expect(loadRights(dir)).toMatchObject({ ok: false, reason: "invalid" });
  });

  test("a project path override applies to that project only", () => {
    putRights({ version: 1, projects: { "/work/a": { "project-shell": "never" } } });
    const loaded = loadRights(dir);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(effectiveRight(loaded.rights, "project-shell", "/work/a")).toBe("never");
    expect(effectiveRight(loaded.rights, "project-shell", "/work/b")).toBe("suggest-only");
  });
});

describe("validation (pure)", () => {
  test("every floor class set to answer is rejected, at the class level and in a project", () => {
    for (const cls of FLOOR_CLASSES) {
      expect(parseRights({ version: 1, classes: { [cls]: "answer" } }).ok).toBe(false);
      expect(parseRights({ version: 1, projects: { "/p": { [cls]: "answer" } } }).ok).toBe(false);
      expect(parseRights({ version: 1, classes: { [cls]: "never" } }).ok).toBe(true);
      expect(parseRights({ version: 1, classes: { [cls]: "suggest-only" } }).ok).toBe(true);
    }
  });

  test('"default": "answer" is rejected', () => {
    expect(parseRights({ version: 1, default: "answer" }).ok).toBe(false);
    expect(parseRights({ version: 1, default: "never" }).ok).toBe(true);
  });

  test("unknown class keys, unknown top-level keys and bad values are rejected", () => {
    expect(parseRights({ version: 1, classes: { "made-up": "never" } }).ok).toBe(false);
    expect(parseRights({ version: 1, projects: { "/p": { "made-up": "never" } } }).ok).toBe(false);
    expect(parseRights({ version: 1, extra: true }).ok).toBe(false);
    expect(parseRights({ version: 1, classes: { "read-only-tool": "yes" } }).ok).toBe(false);
    expect(parseRights({ version: 1, deadlineSeconds: 0 }).ok).toBe(false);
    expect(parseRights({ version: 1, breaker: { consecutive: 3, flood: "x" } }).ok).toBe(false);
    expect(parseRights("text").ok).toBe(false);
  });

  // Review r1 F-094: only the writer's tests used a valid revision; nothing pinned what the loader refuses.
  test("a revision that is not a whole number from 1 to MAX_SAFE_INTEGER is refused by the loader, and a valid one is returned", () => {
    for (const revision of [0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1]) {
      const parsed = parseRights({ version: 1, revision });
      expect({ revision, ok: parsed.ok }).toEqual({ revision, ok: false });
      expect(parsed.ok ? "" : parsed.reason).toContain("revision");
      putRights({ version: 1, revision });
      expect(loadRights(dir)).toMatchObject({ ok: false, reason: "invalid" });
    }
    putRights({ version: 1, revision: 3 });
    expect(loadRights(dir)).toMatchObject({ ok: true, rights: { revision: 3 } });
    expect(parseRights({ version: 1, revision: Number.MAX_SAFE_INTEGER })).toMatchObject({ ok: true, rights: { revision: Number.MAX_SAFE_INTEGER } });
    expect(parseRights({ version: 1 })).toMatchObject({ ok: true });
    const none = parseRights({ version: 1 });
    expect(none.ok && none.rights.revision).toBeUndefined();
  });

  test("the defaults give every class suggest-only", () => {
    const rights = defaultRights();
    for (const cls of REQUEST_CLASSES) expect(effectiveRight(rights, cls)).toBe("suggest-only");
  });

  test("a floor class never grants an answer even when the object was built by hand", () => {
    const rights = defaultRights();
    (rights.classes as Record<string, string>)["publish"] = "answer";
    expect(effectiveRight(rights, "publish")).toBe("suggest-only");
    expect(grantedAnswer(rights, "publish")).toBe(false);
  });
});

describe("the assistant never writes the rights file", () => {
  test("no module of src/assistant writes rights.json or exports a writer for it", async () => {
    const mod = await import("./rights");
    for (const name of Object.keys(mod)) expect(/^(write|save|store|persist|put|update|chmod)/i.test(name)).toBe(false);
    const source = readFileSync(path.join(import.meta.dir, "rights.ts"), "utf8");
    expect(source).not.toMatch(/writeFile|writeOwnerOnly|appendFile|createOwnerOnlyFile|renameSync|unlinkSync|chmodSync/);
  });
});
