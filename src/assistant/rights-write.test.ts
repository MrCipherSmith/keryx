// AC8 (flow 541, task T9, R25): `keryx assistant rights set` takes a rights document on stdin, refuses one
// that opens a floor class or the default to `answer` (naming it) and then writes nothing, and writes an
// accepted one with no write bit and a revision one above the previous file. The running decider loads
// the new file on its next request. Only the operator's command imports the writer.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantCommand, type RightsShowView } from "../commands/assistant";
import { createAssistantProvider } from "./answer-provider";
import type { ProposeInput, ProposeResult } from "./model-tier";
import { assistantRightsPath, ensureAssistantDir } from "./paths";
import { loadRights } from "./rights";
import { replaceRightsFile } from "./rights-write";
import { FLOOR_CLASSES, type AssistantRequest } from "./types";

let dir: string;
let out: string[];
let err: string[];
const realLog = console.log;
const realError = console.error;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-rights-write-"));
  out = [];
  err = [];
  console.log = (...parts: unknown[]): void => {
    out.push(parts.map(String).join(" "));
  };
  console.error = (...parts: unknown[]): void => {
    err.push(parts.map(String).join(" "));
  };
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

async function rightsSet(doc: unknown): Promise<void> {
  const text = typeof doc === "string" ? doc : JSON.stringify(doc);
  await assistantCommand(["rights", "set", "--dir", dir], { readInput: async () => text });
}

/** A read-only rights file put in place the way an operator would, before any `rights set`. */
function putReadOnlyRights(doc: unknown): string {
  ensureAssistantDir(dir);
  const file = assistantRightsPath(dir);
  writeFileSync(file, JSON.stringify(doc), { mode: 0o600 });
  chmodSync(file, 0o444);
  return file;
}

const posix = process.platform !== "win32";

describe("a floor class or the default set to answer is refused and nothing is written", () => {
  test("every floor class, at the class level: refused naming the class, no file created", async () => {
    for (const cls of FLOOR_CLASSES) {
      err.length = 0;
      process.exitCode = 0;
      await rightsSet({ version: 1, classes: { [cls]: "answer" } });
      expect({ cls, exit: process.exitCode }).toEqual({ cls, exit: 1 });
      expect(err.join("\n")).toContain(`classes.${cls} is a floor class`);
      expect(existsSync(assistantRightsPath(dir))).toBe(false);
    }
  });

  test("a floor class opened in one project only is refused too", async () => {
    await rightsSet({ version: 1, projects: { "/work/a": { publish: "answer" } } });
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain('projects["/work/a"].publish is a floor class');
    expect(existsSync(assistantRightsPath(dir))).toBe(false);
  });

  test('"default": "answer" is refused naming the default', async () => {
    await rightsSet({ version: 1, default: "answer" });
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain('"default" cannot be "answer"');
    expect(existsSync(assistantRightsPath(dir))).toBe(false);
  });

  test("an existing file stays byte for byte and mode for mode after a refusal", async () => {
    const file = putReadOnlyRights({ version: 1, revision: 4, classes: { "read-only-tool": "answer" } });
    const before = { text: readFileSync(file, "utf8"), mode: statSync(file).mode, mtime: statSync(file).mtimeMs };
    await rightsSet({ version: 1, classes: { "read-only-tool": "answer", destructive: "answer" } });
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("destructive");
    expect({ text: readFileSync(file, "utf8"), mode: statSync(file).mode, mtime: statSync(file).mtimeMs }).toEqual(before);
  });

  test("the writer itself refuses a floor answer, whoever calls it", () => {
    const result = replaceRightsFile(JSON.stringify({ version: 1, classes: { "self-request": "answer" } }), dir);
    expect(result).toMatchObject({ ok: false, reason: "refused" });
    expect(result.ok ? "" : result.detail).toContain("self-request");
    expect(existsSync(assistantRightsPath(dir))).toBe(false);
  });

  test("input that is not JSON exits 2 and writes nothing", async () => {
    await rightsSet("{ not json");
    expect(process.exitCode).toBe(2);
    expect(err.join("\n")).toContain("not valid JSON");
    expect(existsSync(assistantRightsPath(dir))).toBe(false);
  });

  test("a positional argument is refused; the document comes on stdin only", async () => {
    let read = false;
    await assistantCommand(["rights", "set", "rights.json", "--dir", dir], {
      readInput: async () => {
        read = true;
        return "{}";
      },
    });
    expect(process.exitCode).toBe(1);
    expect(read).toBe(false);
  });
});

describe("an accepted file", () => {
  test("is written with no write bit and revision 1, and the loader accepts it", async () => {
    await rightsSet({ version: 1, classes: { "read-only-tool": "answer", "project-shell": "never" } });
    expect(process.exitCode ?? 0).toBe(0);
    expect(out.join("\n")).toContain("revision 1");
    const file = assistantRightsPath(dir);
    if (posix) {
      expect(statSync(file).mode & 0o222).toBe(0);
      expect(statSync(file).mode & 0o777).toBe(0o444);
    }
    const loaded = loadRights(dir);
    expect(loaded).toMatchObject({ ok: true, source: "file" });
    if (!loaded.ok) return;
    expect(loaded.rights.revision).toBe(1);
    expect(loaded.rights.classes).toEqual({ "read-only-tool": "answer", "project-shell": "never" });
  });

  test("replaces a read-only file in one step with a revision one higher; an input revision is replaced", async () => {
    putReadOnlyRights({ version: 1, revision: 7 });
    const first = loadRights(dir);
    await rightsSet({ version: 1, revision: 2, classes: { "project-write": "never" } });
    expect(process.exitCode ?? 0).toBe(0);
    const second = loadRights(dir);
    expect(second.ok && second.rights.revision).toBe(8);
    expect(second.ok && second.rightsVersion).not.toBe(first.ok && first.rightsVersion);
    if (posix) expect(statSync(assistantRightsPath(dir)).mode & 0o222).toBe(0);

    await rightsSet({ version: 1, classes: { "project-write": "suggest-only" } });
    const third = loadRights(dir);
    expect(third.ok && third.rights.revision).toBe(9);
  });

  test("a previous file the loader refuses (a write bit) still has its revision climbed above, and is made read-only", async () => {
    const file = putReadOnlyRights({ version: 1, revision: 3 });
    if (posix) chmodSync(file, 0o644);
    expect(loadRights(dir)).toMatchObject({ ok: false, reason: "writable" });
    await rightsSet({ version: 1 });
    const loaded = loadRights(dir);
    expect(loaded.ok && loaded.rights.revision).toBe(4);
  });

  test("no temporary file is left beside it", async () => {
    await rightsSet({ version: 1 });
    await rightsSet({ version: 1, default: "never" });
    expect(readdirSync(path.dirname(assistantRightsPath(dir))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

// Review r1 F-011: `rights set` replaces the whole file, so a caller that read revision N writes only over revision N.
// The check runs inside the writer's lock, so no other write can land between it and the rename.
describe("F-011: --expected-revision makes the write conditional", () => {
  const base = { version: 1, default: "suggest-only", classes: { "project-write": "never" }, projects: {}, breaker: { consecutive: 3, flood: 20 } };

  async function rightsSetExpecting(doc: unknown, expected: string): Promise<void> {
    await assistantCommand(["rights", "set", "--expected-revision", expected, "--dir", dir], { readInput: async () => JSON.stringify(doc) });
  }

  test("a stale window's save is refused (stale), names both revisions, and the other editor's change stays", async () => {
    // Window B loads revision 1; window A then saves publish=never (revision 2); B saves from its stale read.
    await rightsSet(base);
    await rightsSet({ ...base, classes: { ...base.classes, publish: "never" } });
    const file = assistantRightsPath(dir);
    const before = { text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs };
    err.length = 0;
    await rightsSetExpecting({ ...base, classes: { ...base.classes, "project-shell": "never" } }, "1");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("Rights not saved (stale)");
    expect(err.join("\n")).toContain("revision 2");
    expect(err.join("\n")).toContain("revision 1");
    expect(err.join("\n")).toContain("Nothing was written");
    expect({ text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs }).toEqual(before);
    const loaded = loadRights(dir);
    expect(loaded.ok && loaded.rights.revision).toBe(2);
    expect(loaded.ok && loaded.rights.classes).toEqual({ "project-write": "never", publish: "never" });
  });

  test("the revision the caller read is written one above it, in both flag spellings", async () => {
    await rightsSet(base);
    await rightsSetExpecting({ ...base, default: "never" }, "1");
    expect(process.exitCode ?? 0).toBe(0);
    await assistantCommand(["rights", "set", "--expected-revision=2", "--dir", dir], { readInput: async () => JSON.stringify(base) });
    expect(process.exitCode ?? 0).toBe(0);
    const loaded = loadRights(dir);
    expect(loaded.ok && loaded.rights.revision).toBe(3);
  });

  test("0 expects no file (or one with no revision): it creates the file, and is stale once one exists", async () => {
    await rightsSetExpecting(base, "0");
    expect(process.exitCode ?? 0).toBe(0);
    expect(loadRights(dir)).toMatchObject({ ok: true, rights: { revision: 1 } });
    await rightsSetExpecting({ ...base, default: "never" }, "0");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("(stale)");
    expect(loadRights(dir)).toMatchObject({ ok: true, rights: { revision: 1, default: "suggest-only" } });
  });

  test("a value that is not a whole number of 0 or more is refused before the document is read", async () => {
    for (const value of ["abc", "-1", "1.5", "0x2", ""]) {
      let read = false;
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["rights", "set", `--expected-revision=${value}`, "--dir", dir], {
        readInput: async () => {
          read = true;
          return JSON.stringify(base);
        },
      });
      expect({ value, exit: process.exitCode, read }).toEqual({ value, exit: 1, read: false });
      expect(err.join("\n")).toContain("--expected-revision");
      expect(existsSync(assistantRightsPath(dir))).toBe(false);
    }
  });

  test("the writer itself refuses a stale revision, whoever calls it", () => {
    expect(replaceRightsFile(JSON.stringify(base), dir)).toMatchObject({ ok: true, revision: 1 });
    const stale = replaceRightsFile(JSON.stringify({ ...base, default: "never" }), dir, { expectedRevision: 0 });
    expect(stale).toMatchObject({ ok: false, reason: "stale", currentRevision: 1 });
    expect(replaceRightsFile(JSON.stringify({ ...base, default: "never" }), dir, { expectedRevision: 1 })).toMatchObject({ ok: true, revision: 2 });
  });
});

// Review r1 F-030: the header promises that any `revision` in the input is replaced, but the operator's raw document
// was validated before the key was dropped, so a revision the loader refuses (0, negative, text, a fraction) failed a
// write that would have replaced it anyway.
describe("F-030: an input revision of any value is replaced, never validated", () => {
  test.each([0, -1, "x", 1.5, null, Number.MAX_SAFE_INTEGER + 2])("revision %p in the input is replaced by revision 1", (revision) => {
    const result = replaceRightsFile(JSON.stringify({ version: 1, revision, classes: { "project-write": "never" } }), dir);
    expect(result).toMatchObject({ ok: true, revision: 1 });
    const loaded = loadRights(dir);
    expect(loaded.ok && loaded.rights.revision).toBe(1);
  });

  test("a refused document is still refused when it carries a bad revision too", () => {
    const result = replaceRightsFile(JSON.stringify({ version: 1, revision: 0, classes: { publish: "answer" } }), dir);
    expect(result).toMatchObject({ ok: false, reason: "refused" });
    expect(existsSync(assistantRightsPath(dir))).toBe(false);
  });
});

// Review r1 F-031: a failure after the rename leaves the new file on disk, so "Nothing was written" is untrue there.
describe("F-031: a failure after the rename says the file was written", () => {
  const readBackRefused = (): ReturnType<typeof loadRights> => ({ ok: false, reason: "invalid", detail: "rights.json is not valid JSON" });

  test("the writer marks an after-rename failure as written, and a pre-write failure as not", () => {
    const after = replaceRightsFile(JSON.stringify({ version: 1 }), dir, { loadBack: readBackRefused });
    expect(after).toMatchObject({ ok: false, reason: "write-failed", written: true });
    expect(existsSync(assistantRightsPath(dir))).toBe(true);

    const before = replaceRightsFile(JSON.stringify({ version: 1, default: "answer" }), dir);
    expect(before).toMatchObject({ ok: false, reason: "refused" });
    expect(before).not.toHaveProperty("written");
  });

  test("a read-back at another revision than the one written is marked written too", () => {
    const wrongRevision = (loadDir?: string): ReturnType<typeof loadRights> => {
      const loaded = loadRights(loadDir);
      return loaded.ok ? { ...loaded, rights: { ...loaded.rights, revision: 99 } } : loaded;
    };
    const result = replaceRightsFile(JSON.stringify({ version: 1 }), dir, { loadBack: wrongRevision });
    expect(result).toMatchObject({ ok: false, reason: "write-failed", written: true });
    expect(result.ok ? "" : result.detail).toContain("reads back at revision 99, not 1");
    expect(existsSync(assistantRightsPath(dir))).toBe(true);
  });

  test("rights set tells the operator the file was written but does not verify, not 'Nothing was written'", async () => {
    await assistantCommand(["rights", "set", "--dir", dir], {
      readInput: async () => "{}",
      replaceRights: () => ({ ok: false, reason: "write-failed", detail: "rights.json was written but the assistant's loader refuses it", written: true }),
    });
    expect(process.exitCode).toBe(1);
    const text = err.join("\n");
    expect(text).toContain("was written");
    expect(text).not.toContain("Nothing was written");
    expect(text).toContain("rights show");
  });

  test("a refusal before the write keeps the plain wording", async () => {
    await rightsSet({ version: 1, default: "answer" });
    expect(err.join("\n")).toContain("Nothing was written");
  });
});

// Review r1 F-063: a running assistant started from an older build refuses the new `revision` key on its next load.
describe("F-063: rights set tells the operator a running older assistant must be restarted", () => {
  test("the success message names the restart", async () => {
    await rightsSet({ version: 1 });
    const text = out.join("\n");
    expect(text).toContain("revision 1");
    expect(text).toContain("restart");
    expect(text).toContain("revision");
  });
});

// Review r1 F-047: on Windows the file was written without the read-only attribute, so the loader refused it on every
// request. The platform is stubbed here because no Windows runner exists; the attribute is what chmod 0444 maps to.
describe("F-047: the read-only mode is applied on win32 too", () => {
  test("a write and a replacement under a win32 platform leave a file with no write bit that the loader accepts", () => {
    const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      expect(replaceRightsFile(JSON.stringify({ version: 1 }), dir)).toMatchObject({ ok: true, revision: 1 });
      expect(statSync(assistantRightsPath(dir)).mode & 0o222).toBe(0);
      // Replacing a file that already carries the attribute: the destination is made writable for the rename.
      expect(replaceRightsFile(JSON.stringify({ version: 1, default: "never" }), dir)).toMatchObject({ ok: true, revision: 2 });
      expect(statSync(assistantRightsPath(dir)).mode & 0o222).toBe(0);
    } finally {
      Object.defineProperty(process, "platform", real);
    }
    expect(loadRights(dir)).toMatchObject({ ok: true, rights: { revision: 2 } });
  });

  // Flow 542 review (logic F-001 of slice 13): the attribute was cleared for the rename and not put back when the rename
  // failed, so the old file, still the one in use, was refused by the loader while the operator read "Nothing was written".
  test("a rename that fails under win32 puts the old file's read-only mode back and reports nothing written", () => {
    const file = putReadOnlyRights({ version: 1, revision: 3 });
    const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    const rename = fs.renameSync;
    let refused = 0;
    const spy = spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file) {
        refused += 1;
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      }
      return rename(from, to);
    }) as typeof fs.renameSync);
    Object.defineProperty(process, "platform", { value: "win32" });
    let result: ReturnType<typeof replaceRightsFile>;
    try {
      result = replaceRightsFile(JSON.stringify({ version: 1, default: "never" }), dir);
    } finally {
      Object.defineProperty(process, "platform", real);
      spy.mockRestore();
    }
    expect(refused).toBe(1);
    expect(result).toMatchObject({ ok: false, reason: "write-failed" });
    expect(result).not.toHaveProperty("written");
    expect(statSync(file).mode & 0o222).toBe(0);
    expect(loadRights(dir)).toMatchObject({ ok: true, rights: { revision: 3 } });
    expect(readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

const FILE_LOCK = path.join(import.meta.dir, "../lib/file-lock.ts");
const CONFIG_DIR = path.join(import.meta.dir, "../lib/config-dir.ts");

// Review r1 F-065: the lock waited 5 s while a crashed holder's lock only became breakable after 10 s, so every write
// failed for that window.
describe("F-065: a crashed holder's lock is broken before the write gives up", () => {
  test("a lock left by a writer killed inside its section does not block the write", () => {
    ensureAssistantDir(dir);
    const lock = `${assistantRightsPath(dir)}.lock`;
    const killed = Bun.spawnSync([
      process.execPath,
      "-e",
      `const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)}); withFileLock(${JSON.stringify(lock)}, () => process.kill(process.pid, "SIGKILL"));`,
    ]);
    expect(killed.signalCode).toBe("SIGKILL");
    expect(existsSync(lock)).toBe(true);
    const started = Date.now();
    expect(replaceRightsFile(JSON.stringify({ version: 1 }), dir)).toMatchObject({ ok: true, revision: 1 });
    expect(Date.now() - started).toBeLessThan(1_000);
  }, 20_000);

  test("a lock that names no holder (an older keryx's) is still broken once older than the default stale age", () => {
    ensureAssistantDir(dir);
    const lock = `${assistantRightsPath(dir)}.lock`;
    writeFileSync(lock, "dead-holder");
    const old = new Date(Date.now() - 11_000);
    utimesSync(lock, old, old);
    expect(replaceRightsFile(JSON.stringify({ version: 1 }), dir)).toMatchObject({ ok: true, revision: 1 });
  });
});

// Flow 542 review (highload F-001): a 3 s age threshold let a waiter break a live but slow holder's lock. Both writers
// then read the same revision, both wrote revision N+1 and both reported "saved", and one rights document was lost.
describe("a live, slow rights writer's lock is never broken", () => {
  test("a write that waits on a holder stalled for 3.6 s lands after it, one revision above, and loses nothing", async () => {
    ensureAssistantDir(dir);
    const file = assistantRightsPath(dir);
    const ready = path.join(dir, "holder-ready");
    // The other writer reads the revision on disk, stalls inside its section, then writes the next revision, the way a
    // stopped or swapped-out `rights set` would.
    const holder = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { readFileSync, writeFileSync } = await import("node:fs");
         const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)});
         const { writeReadOnlyFileAtomic } = await import(${JSON.stringify(CONFIG_DIR)});
         const file = ${JSON.stringify(file)};
         const lock = file + ".lock";
         const outcome = withFileLock(lock, () => {
           const mine = readFileSync(lock, "utf8");
           let revision = 0;
           try { revision = JSON.parse(readFileSync(file, "utf8")).revision ?? 0; } catch {}
           writeFileSync(${JSON.stringify(ready)}, "held");
           Bun.sleepSync(3_600);
           let intact = false;
           try { intact = readFileSync(lock, "utf8") === mine; } catch {}
           writeReadOnlyFileAtomic(file, JSON.stringify({ version: 1, revision: revision + 1, default: "never" }, null, 2) + "\\n");
           return intact ? "intact" : "broken";
         }, { timeoutMs: 5_000 });
         process.stdout.write(String(outcome));`,
      ],
      { stdout: "pipe" },
    );
    const until = Date.now() + 10_000;
    while (!existsSync(ready)) {
      if (Date.now() > until) throw new Error("the slow holder never took the lock");
      await Bun.sleep(5);
    }
    const mine = replaceRightsFile(JSON.stringify({ version: 1, default: "suggest-only", classes: { publish: "never" } }), dir);
    expect(await holder.exited).toBe(0);
    expect(await new Response(holder.stdout).text()).toBe("intact");
    expect(mine).toMatchObject({ ok: true, revision: 2 });
    const loaded = loadRights(dir);
    expect(loaded).toMatchObject({ ok: true, rights: { revision: 2, default: "suggest-only", classes: { publish: "never" } } });
  }, 20_000);
});

// Review r1 F-095: `revisionOnDisk` has a branch per way the previous file can be wrong.
describe("F-095: the revision counter reads a damaged previous file", () => {
  test("a previous file that is not JSON, or has an unusable revision, starts the count at 1", () => {
    for (const previous of ["{ not json", '{"version":1,"revision":0}', '{"version":1,"revision":-3}', '{"version":1,"revision":1.5}', '{"version":1,"revision":"7"}', "[1,2]", "7"]) {
      rmSync(assistantRightsPath(dir), { force: true });
      ensureAssistantDir(dir);
      writeFileSync(assistantRightsPath(dir), previous, { mode: 0o600 });
      chmodSync(assistantRightsPath(dir), 0o444);
      expect({ previous, result: replaceRightsFile(JSON.stringify({ version: 1 }), dir) }).toMatchObject({ result: { ok: true, revision: 1 } });
    }
  });

  test.skipIf(!posix)("an unreadable previous file (a directory in the way) is refused as unreadable and nothing is written", () => {
    ensureAssistantDir(dir);
    mkdirSync(assistantRightsPath(dir));
    const result = replaceRightsFile(JSON.stringify({ version: 1 }), dir);
    expect(result).toMatchObject({ ok: false, reason: "unreadable" });
    expect(statSync(assistantRightsPath(dir)).isDirectory()).toBe(true);
    expect(readdirSync(path.dirname(assistantRightsPath(dir))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("a revision never goes backwards over successive writes", () => {
    const seen: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const result = replaceRightsFile(JSON.stringify({ version: 1, revision: 1 }), dir);
      if (result.ok) seen.push(result.revision);
    }
    expect(seen).toEqual([1, 2, 3, 4]);
  });
});

describe("the decider loads the new file on its next request", () => {
  function request(): AssistantRequest {
    return {
      id: "r1",
      sessionId: "s1",
      project: "/work/demo",
      class: "read-only-tool",
      kind: "permission",
      tool: "read_file",
      args: { path: "src/a.ts" },
      reason: "read a source file",
      raisedAt: "2026-12-14T10:00:00.000Z",
      sessionStateRef: "t1",
    };
  }

  test("one provider, two requests: suggest-only before, rights-never after rights set, with no restart", async () => {
    let proposals = 0;
    const propose = async (_input: ProposeInput): Promise<ProposeResult> => {
      proposals += 1;
      return { ok: true, text: '{"answer":"allow","reason":"reads one file"}', model: { providerId: "fake", modelId: "m" }, tier: "light" };
    };
    const provider = createAssistantProvider({ dir, propose, tier: "light" });

    const before = await provider.consider(request());
    expect(before).toMatchObject({ kind: "escalate", reason: "suggest-only" });
    expect(proposals).toBe(1);

    await rightsSet({ version: 1, classes: { "read-only-tool": "never" } });
    expect(process.exitCode ?? 0).toBe(0);

    const after = await provider.consider(request());
    expect(after).toMatchObject({ kind: "escalate", reason: "rights-never" });
    expect(proposals).toBe(1);
  });
});

describe("rights show", () => {
  test("--json prints the versioned view of the file just written", async () => {
    await rightsSet({ version: 1, classes: { "read-only-tool": "answer" } });
    out.length = 0;
    await assistantCommand(["rights", "show", "--json", "--dir", dir]);
    const view = JSON.parse(out.join("\n")) as RightsShowView;
    expect(Object.keys(view).sort()).toEqual(["floorClasses", "outcome", "path", "revision", "rights", "rightsVersion", "schemaVersion", "source"]);
    expect(view).toMatchObject({ schemaVersion: 1, outcome: "ok", source: "file", revision: 1, path: assistantRightsPath(dir) });
    if (view.outcome !== "ok") return;
    expect(view.floorClasses).toEqual([...FLOOR_CLASSES]);
    expect(view.rights.classes).toEqual({ "read-only-tool": "answer" });
  });

  test("with no file it shows the defaults; a writable file is reported with exit 1", async () => {
    await assistantCommand(["rights", "show", "--dir", dir]);
    expect(out.join("\n")).toContain("every class is suggest-only");
    out.length = 0;
    if (!posix) return;
    chmodSync(putReadOnlyRights({ version: 1 }), 0o644);
    await assistantCommand(["rights", "show", "--json", "--dir", dir]);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ schemaVersion: 1, outcome: "writable" });
    expect(process.exitCode).toBe(1);
  });
});

describe("only the operator's command imports the writer", () => {
  // A plain walk, not lib/config-dir.scan: that scanner's own guard pins the exact list of its importers.
  // Every loading position: `from "…"`, `import "…"`, `import("…")`, `require("…")`, with or without an extension.
  const LOADS_WRITER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`][^"'`]*\brights-write(?:\.[cm]?[jt]s)?["'`]/;

  test("the pattern sees every loading spelling", () => {
    for (const line of ['import { a } from "./rights-write";', "export * from '../assistant/rights-write.ts';", 'await import("./rights-write.js")', 'require("./rights-write")']) {
      expect({ line, loads: LOADS_WRITER.test(line) }).toEqual({ line, loads: true });
    }
    expect(LOADS_WRITER.test('import { loadRights } from "./rights";')).toBe(false);
  });

  /** Production modules (relative to `src/`) that load a module matching `loads`. */
  function importersOf(loads: RegExp): string[] {
    const root = path.join(import.meta.dir, "..");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
      (file) => /\.[cm]?[jt]sx?$/.test(file) && !file.includes(".test.") && !file.includes("node_modules"),
    );
    expect(files.length).toBeGreaterThan(200);
    return files
      .filter((file) => loads.test(readFileSync(path.join(root, file), "utf8")))
      .map((file) => file.split(path.sep).join("/"))
      .sort();
  }

  test("only the operator's command and the tighten-only module load rights-write", () => {
    expect(importersOf(LOADS_WRITER)).toEqual(["assistant/rights-tighten.ts", "commands/assistant.ts"]);
  });

  test("only the preference card's tools load rights-tighten", () => {
    expect(importersOf(/["'`][^"'`]*\brights-tighten(?:\.[cm]?[jt]s)?["'`]/)).toEqual(["acp/assistant-preferences.ts"]);
  });
});
