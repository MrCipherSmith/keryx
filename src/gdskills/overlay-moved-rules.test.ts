import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOverlayRecord, OVERLAY_RECORD_PATH, overlayFileHash } from "./copy-state";
import { migrateMovedRuleOverrides } from "./guarded-fs-ops";
import { projectRuleEntry } from "./import-rules";
import { syncOverlay, type OverlayResult, type SyncOverlayOptions } from "./overlay";
import { migrateMovedRuleRegistry, readProjectRuleRegistry, sha256Hex, updateProjectRuleRegistry } from "./project-rules";
import { MOVED_RULES } from "./retired-rules";
import { resolveRuleReference, ruleReferences, unresolvedRuleReferences } from "./rule-references";
import { updateProjectRules } from "./update-rules";

// A rule of the source at a name keryx moved out of `core/`: one copy, where a citation is resolved.
const RULES = ".metaproject/rules/project";
const OLD = `${RULES}/core/git-rules.mdc`;
const NEW = `${RULES}/process/git-rules.mdc`;

let base: string;
let project: string;
let source: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-overlay-moved-"));
  project = path.join(base, "project");
  source = path.join(base, "source");
  await put(project, ".metaproject/metaproject.json", "{}\n");
  await put(source, "rules/core/naming.mdc", "naming\n");
  await ships("one\n");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(root: string, relative: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await writeFile(path.join(root, relative), content);
}

const ships = (text: string, at = "core"): Promise<void> => put(source, `rules/${at}/git-rules.mdc`, text);
const drop = (at = "core"): Promise<void> => rm(path.join(source, `rules/${at}/git-rules.mdc`));
const read = (relative: string): Promise<string> => readFile(path.join(project, relative), "utf8");
const copies = (): string[] => [OLD, NEW].filter((file) => existsSync(path.join(project, file)));

function run(command: "install" | "update", extra: Partial<SyncOverlayOptions> = {}): Promise<OverlayResult> {
  return syncOverlay({ projectRoot: project, command, ...(command === "install" ? { from: source } : {}), ...extra });
}

const row = (result: OverlayResult) => result.rules.filter((rule) => rule.ref.endsWith("git-rules.mdc")).map(({ ref, path: at, status }) => ({ ref, path: at, status }));

/** What `keryx update` does to the project's own copies of moved rules. */
async function keryxUpdate(): Promise<void> {
  await migrateMovedRuleOverrides(path.join(project, ".metaproject/rules"));
  await migrateMovedRuleRegistry(project, MOVED_RULES, async (ref) => existsSync(path.join(project, RULES, ref)));
}

/** An install as the version before this one left it: the rule, its record and its registry entry under `core/`. */
async function olderInstall(text = "one\n"): Promise<void> {
  const record = await loadOverlayRecord(project);
  if (record === undefined) {
    await run("install");
    await rm(path.join(project, RULES, "process"), { recursive: true, force: true });
  }
  await put(project, OLD, text);
  const current = await loadOverlayRecord(project);
  if (current === undefined) throw new Error("no record");
  const others = current.rules.filter((entry) => !entry.path.endsWith("git-rules.mdc"));
  await put(project, OVERLAY_RECORD_PATH, JSON.stringify({ ...current, rules: [...others, { path: OLD, hash: overlayFileHash(OLD, text) }] }));
  const naming = (await readProjectRuleRegistry(project)).find((entry) => entry.ref === "core/naming.mdc");
  const origin = (naming?.origin ?? "").replace("naming.mdc", "git-rules.mdc");
  const entry = projectRuleEntry({ ref: "core/git-rules.mdc", gatedText: text, origin, originSha256: sha256Hex(text) }, "copy");
  await updateProjectRuleRegistry(project, { upsert: [entry], ...(record === undefined ? { remove: ["process/git-rules.mdc"] } : {}) });
}

/** One copy with `text`, at the path a reviewer that cites the old name reads, known to the registry and the record. */
async function expectOneCopy(text: string): Promise<void> {
  expect(copies()).toEqual([NEW]);
  expect(await read(NEW)).toBe(text);
  const [ref = ""] = ruleReferences("Read `core/git-rules.mdc`.");
  expect((await resolveRuleReference(project, ref)).resolved).toBe(NEW);
  expect((await readProjectRuleRegistry(project)).map((entry) => entry.path)).toEqual([`${RULES}/core/naming.mdc`, NEW]);
  expect((await loadOverlayRecord(project))?.rules.map((entry) => entry.path)).toEqual([`${RULES}/core/naming.mdc`, NEW]);
}

test("after an install, a keryx update and the next overlay update there is one copy with the current text", async () => {
  expect(row(await run("install"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "installed" }]);
  await expectOneCopy("one\n");
  await keryxUpdate();
  expect(row(await run("update"))[0]?.status).toBe("unchanged");
  await ships("two\n");
  expect(row(await run("update"))[0]?.status).toBe("updated");
  await expectOneCopy("two\n");
});

test("a rule keryx moved into a stack pack goes to the pack's path", async () => {
  await put(source, "rules/core/mobx-store-template.mdc", "stores\n");
  await run("install");
  expect(await read(`${RULES}/stacks/mobx/mobx-store-template.mdc`)).toBe("stores\n");
});

describe("an install made before the rule followed its move", () => {
  // Each: what happened to the project since. The last is what the older version left behind after both updates.
  const states: [string, () => Promise<void>][] = [
    ["nothing", async () => undefined],
    ["a keryx update", keryxUpdate],
    ["a keryx update and an overlay update", async () => {
      await keryxUpdate();
      await olderInstall("one and a half\n");
      expect(copies()).toEqual([OLD, NEW]);
    }],
  ];

  test.each(states)("after %s, the next overlay update leaves one copy", async (_label, since) => {
    await olderInstall();
    await since();
    await ships("two\n");
    expect(row(await run("update"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "updated" }]);
    await expectOneCopy("two\n");
    expect(row(await run("update"))[0]?.status).toBe("unchanged");
  });

  test.each(states)("after %s, a source that did not change is followed too", async (_label, since) => {
    await olderInstall();
    await since();
    // The last state is of a source that has changed once.
    if (copies().length === 2) await ships("one and a half\n");
    const text = await read(copies()[0] ?? "");
    await run("update");
    await expectOneCopy(text);
  });

  test("a source that went back to the text of the newer copy leaves that one", async () => {
    await olderInstall();
    await keryxUpdate();
    await olderInstall("one and a half\n");
    await run("update");
    await expectOneCopy("one\n");
  });

  test("a copy at the new path with the installed text is the overlay's, registered or not", async () => {
    await olderInstall();
    await put(project, NEW, "one\n");
    await ships("two\n");
    await run("update");
    await expectOneCopy("two\n");
  });

  test("core/ goes with its last rule", async () => {
    await olderInstall();
    await rm(path.join(source, "rules/core/naming.mdc"));
    await run("update");
    expect(existsSync(path.join(project, RULES, "core"))).toBe(false);
  });

  test.each(states)("after %s, a rule the source dropped is gone with its registry entry", async (_label, since) => {
    await olderInstall();
    await since();
    await drop();
    expect(row(await run("update")).map(({ status }) => status)).toEqual(["removed"]);
    expect(copies()).toEqual([]);
    expect((await readProjectRuleRegistry(project)).map((entry) => entry.ref)).toEqual(["core/naming.mdc"]);
    expect((await loadOverlayRecord(project))?.rules).toHaveLength(1);
  });

  test("an edited copy is kept where it is, before and after a keryx update, and --force replaces it by one", async () => {
    await olderInstall();
    await put(project, OLD, "mine\n");
    await ships("two\n");
    expect(row(await run("update"))).toEqual([{ ref: "core/git-rules.mdc", path: OLD, status: "modified" }]);
    await keryxUpdate();
    expect(row(await run("update"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "modified" }]);
    expect(await read(NEW)).toBe("mine\n");
    await run("update", { force: true });
    await expectOneCopy("two\n");
  });

  test("--force replaces a copy edited under core/ by one at the new path", async () => {
    await olderInstall();
    await put(project, OLD, "mine\n");
    expect((await run("update", { force: true })).rules.find((rule) => rule.path === NEW)).toMatchObject({ status: "updated", reason: expect.stringContaining("--force") });
    await expectOneCopy("one\n");
  });

  /** The registry entry of a rule at the new path that was imported from `origin` with `text`. */
  async function registerNew(origin: string, text: string): Promise<void> {
    const entry = projectRuleEntry({ ref: "process/git-rules.mdc", gatedText: text, origin, originSha256: sha256Hex(text) }, "copy");
    await updateProjectRuleRegistry(project, { upsert: [entry] });
  }

  test.each([
    ["imported from elsewhere", () => registerNew("elsewhere/git-rules.mdc", "mine\n")],
    ["the overlay's, but edited", async () => {
      const older = (await readProjectRuleRegistry(project)).find((entry) => entry.ref === "core/git-rules.mdc");
      await registerNew(older?.origin ?? "", "one\n");
    }],
  ])("a rule at the new path that is %s is not overwritten without --force, nor removed with the dropped one", async (_label, register) => {
    await olderInstall();
    await put(project, NEW, "mine\n");
    await register();
    await ships("two\n");
    expect(row(await run("update"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "modified" }]);
    expect([await read(OLD), await read(NEW)]).toEqual(["one\n", "mine\n"]);
    await drop();
    expect(row(await run("update"))).toEqual([{ ref: "core/git-rules.mdc", path: OLD, status: "removed" }]);
    expect(copies()).toEqual([NEW]);
    expect(await read(NEW)).toBe("mine\n");
    expect((await readProjectRuleRegistry(project)).map((entry) => entry.ref)).toEqual(["core/naming.mdc", "process/git-rules.mdc"]);
  });

  test("--force over the project's own rule at the new path says it replaced something", async () => {
    await olderInstall();
    await put(project, NEW, "mine\n");
    expect((await run("update", { force: true })).rules.find((rule) => rule.path === NEW)?.reason).toContain("--force");
    await expectOneCopy("one\n");
  });

  test("an edited copy the source dropped is orphaned, before and after a keryx update", async () => {
    await olderInstall();
    await put(project, OLD, "mine\n");
    await drop();
    expect(row(await run("update"))).toEqual([{ ref: "core/git-rules.mdc", path: OLD, status: "orphaned" }]);
    await keryxUpdate();
    expect(row(await run("update"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "orphaned" }]);
    expect(await read(NEW)).toBe("mine\n");
  });

  test("a dry run changes nothing", async () => {
    await olderInstall();
    expect(row(await run("update", { dryRun: true }))[0]?.status).toBe("would-update");
    expect(copies()).toEqual([OLD]);
  });

  test("the layout is settled though another one, passed over, has rules that are not read", async () => {
    await olderInstall();
    await symlink("nowhere", path.join(source, "rules/project"));
    await run("update", { path: "." });
    expect((await loadOverlayRecord(project))?.layout).toBe("skills");
  });

  test("skills update --rules leaves the copy to the overlay, before and after a keryx update", async () => {
    await olderInstall();
    for (const since of [async () => undefined, keryxUpdate]) {
      await since();
      const own = (await updateProjectRules({ projectRoot: project })).rules.find((rule) => rule.ref.endsWith("git-rules.mdc"));
      expect(own).toMatchObject({ status: "skipped", reason: expect.stringContaining("overlay") });
    }
  });
});

describe("a copy at the old place that the overlay did not install", () => {
  /** What `keryx skills import --rules` leaves: the file under `core/` and its registry entry. */
  async function ownCopy(text: string): Promise<void> {
    await put(project, OLD, text);
    const entry = projectRuleEntry({ ref: "core/git-rules.mdc", gatedText: text, origin: "elsewhere/git-rules.mdc", originSha256: sha256Hex(text) }, "copy");
    await updateProjectRuleRegistry(project, { upsert: [entry] });
  }

  test("with the source's text it is adopted, as the one copy at the new place", async () => {
    await ownCopy("one\n");
    expect(row(await run("install", { dryRun: true }))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "adopted" }]);
    expect(copies()).toEqual([OLD]);
    expect(row(await run("install"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "adopted" }]);
    await expectOneCopy("one\n");
    expect(row(await run("update"))[0]?.status).toBe("unchanged");
  });

  test("with another text it is local and stays the only copy, until --force", async () => {
    await ownCopy("mine\n");
    for (const command of ["install", "update"] as const) {
      expect(row(await run(command))).toEqual([{ ref: "core/git-rules.mdc", path: OLD, status: "local" }]);
      expect(copies()).toEqual([OLD]);
      expect(await read(OLD)).toBe("mine\n");
    }
    expect((await run("update", { force: true })).rules.find((rule) => rule.path === NEW)).toMatchObject({ status: "updated", reason: expect.stringContaining("--force") });
    await expectOneCopy("one\n");
  });

  test("beside a copy at the new place it is left alone", async () => {
    await ownCopy("mine\n");
    await put(project, NEW, "one\n");
    expect(row(await run("install"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "adopted" }]);
    expect(await read(OLD)).toBe("mine\n");
  });

  test("a relative link there is left where it is, and the rule is installed beside it", async () => {
    // This rule moved one level deeper, where the target of a moved link would name nothing.
    const link = `${RULES}/core/nestjs-dto.mdc`;
    await put(source, "rules/core/nestjs-dto.mdc", "one\n");
    await put(project, "my/n.mdc", "one\n");
    await mkdir(path.join(project, RULES, "core"), { recursive: true });
    await symlink("../../../../my/n.mdc", path.join(project, link));
    const statusOf = (result: OverlayResult) => result.rules.find((rule) => rule.ref === "stacks/nestjs/nestjs-dto.mdc")?.status;
    expect(statusOf(await run("install"))).toBe("installed");
    expect((await lstat(path.join(project, link))).isSymbolicLink()).toBe(true);
    expect((await lstat(path.join(project, RULES, "stacks/nestjs/nestjs-dto.mdc"))).isFile()).toBe(true);
    expect(statusOf(await run("update"))).toBe("unchanged");
  });

  test("a directory of that name is left where it is, and the rule is installed beside it", async () => {
    await put(project, `${OLD}/note.txt`, "mine\n");
    expect(row(await run("install"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "installed" }]);
    expect(await read(`${OLD}/note.txt`)).toBe("mine\n");
    expect(row(await run("update"))[0]?.status).toBe("unchanged");
  });

  test("a run that stopped after the move leaves no entry that writes the old copy again", async () => {
    await ownCopy("one\n");
    await rm(path.join(project, OLD));
    await put(project, NEW, "one\n");
    expect(row(await run("install"))[0]?.status).toBe("adopted");
    await put(project, "elsewhere/git-rules.mdc", "one\n");
    await updateProjectRules({ projectRoot: project });
    expect(copies()).toEqual([NEW]);
    expect((await readProjectRuleRegistry(project)).map((entry) => entry.ref).filter((ref) => ref.endsWith("git-rules.mdc"))).toEqual(["process/git-rules.mdc"]);
  });
});

/** Whether the temporary directory tells `a` from `A`; TMPDIR can name one that does. */
const caseSensitive = ((): boolean => {
  const directory = mkdtempSync(path.join(tmpdir(), "keryx-case-"));
  try {
    writeFileSync(path.join(directory, "a"), "");
    return !existsSync(path.join(directory, "A"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
})();

describe.skipIf(!caseSensitive)("on a case-sensitive disk only: an own copy under the source's spelling of a layer directory", () => {
  const OWN = `${RULES}/Core/house.mdc`;
  const TARGET = `${RULES}/core/house.mdc`;
  const both = (): string[] => [OWN, TARGET].filter((file) => existsSync(path.join(project, file)));
  const house = (result: OverlayResult) => result.rules.filter((rule) => rule.ref.endsWith("house.mdc")).map(({ path: at, status }) => ({ path: at, status }));

  async function ownCopy(text: string): Promise<void> {
    await put(source, "rules/Core/house.mdc", "one\n");
    await put(project, OWN, text);
    const entry = projectRuleEntry({ ref: "Core/house.mdc", gatedText: text, origin: "elsewhere/house.mdc", originSha256: sha256Hex(text) }, "copy");
    await updateProjectRuleRegistry(project, { upsert: [entry] });
  }
  const registered = async (): Promise<string[]> => (await readProjectRuleRegistry(project)).map((entry) => entry.ref).filter((ref) => ref.endsWith("house.mdc"));

  test("with the source's text it is adopted, as the one copy", async () => {
    await ownCopy("one\n");
    expect(house(await run("install"))).toEqual([{ path: TARGET, status: "adopted" }]);
    expect(both()).toEqual([TARGET]);
    expect(await registered()).toEqual(["core/house.mdc"]);
    expect(house(await run("update"))).toEqual([{ path: TARGET, status: "unchanged" }]);
  });

  test("with another text it is local and the only copy, until --force", async () => {
    await ownCopy("mine\n");
    for (const command of ["install", "update"] as const) {
      expect(house(await run(command))).toEqual([{ path: OWN, status: "local" }]);
      expect(both()).toEqual([OWN]);
    }
    expect(house(await run("update", { force: true }))).toEqual([{ path: TARGET, status: "updated" }]);
    expect(both()).toEqual([TARGET]);
    expect(await read(TARGET)).toBe("one\n");
    expect(await registered()).toEqual(["core/house.mdc"]);
  });
});

describe("a source that spells a layer directory in other letter case", () => {
  test("its rules go where a citation is read, and other directories keep their case", async () => {
    await put(source, "rules/Process/house.mdc", "house\n");
    await put(source, "rules/House/own.mdc", "own\n");
    const result = await run("install");
    expect(result.rules.map((rule) => rule.path)).toContain(`${RULES}/process/house.mdc`);
    expect(result.rules.map((rule) => rule.path)).toContain(`${RULES}/House/own.mdc`);
    expect((await loadOverlayRecord(project))?.rules.map((entry) => entry.path)).toContain(`${RULES}/process/house.mdc`);
    expect(await unresolvedRuleReferences(project, "Read `Process/house.mdc`.")).toEqual([]);
  });

  test("one that is not read keeps the rules installed from it", async () => {
    await put(source, "rules/Process/house.mdc", "house\n");
    await run("install");
    await rm(path.join(source, "rules/Process"), { recursive: true });
    await symlink("nowhere", path.join(source, "rules/Process"));
    expect((await run("update")).rules.find((rule) => rule.ref === "process/house.mdc")?.status).toBe("skipped");
  });
});

test("the source moving the file to the new name itself changes nothing in the project", async () => {
  await run("install");
  await drop();
  await ships("one\n", "process");
  await run("update");
  await expectOneCopy("one\n");
});

test("a source with both spellings is reported, neither is installed over the other, and the rest is updated", async () => {
  await run("install");
  await ships("theirs\n", "process");
  await put(source, "rules/core/naming.mdc", "naming two\n");
  const result = await run("update");
  expect(result.outcome).toBe("refused");
  expect(result.rules).toEqual([
    { ref: "core/naming.mdc", path: `${RULES}/core/naming.mdc`, status: "updated" },
    { ref: "process/git-rules.mdc", path: NEW, status: "refused", reason: expect.stringContaining("rules/core/git-rules.mdc and rules/process/git-rules.mdc") },
  ]);
  await expectOneCopy("one\n");
  await drop();
  expect(row(await run("update"))[0]?.status).toBe("updated");
  await expectOneCopy("theirs\n");
});

test("both copies an older version installed from such a source are kept until it has one", async () => {
  await olderInstall();
  await put(project, NEW, "theirs\n");
  const record = await loadOverlayRecord(project);
  await put(project, OVERLAY_RECORD_PATH, JSON.stringify({ ...record, rules: [...(record?.rules ?? []), { path: NEW, hash: overlayFileHash(NEW, "theirs\n") }] }));
  await ships("theirs\n", "process");
  await run("update");
  expect([await read(OLD), await read(NEW)]).toEqual(["one\n", "theirs\n"]);
  await drop();
  await run("update");
  await expectOneCopy("theirs\n");
});

test("a rule that is not read at its old name keeps the copy at the new one", async () => {
  await run("install");
  await writeFile(path.join(source, "rules/core/git-rules.mdc"), new Uint8Array([0xff, 0xfe, 0x81]));
  expect(row(await run("update"))).toEqual([{ ref: "process/git-rules.mdc", path: NEW, status: "skipped" }]);
  await expectOneCopy("one\n");
});

test("a moved rule that another layout has under either name stops the run", async () => {
  await run("install");
  await drop();
  // The last is not UTF-8, so its text is not read, but its name is.
  for (const [at, text] of [["core", "one\n"], ["process", "one\n"], ["core", new Uint8Array([0xff, 0xfe, 0x81])]] as const) {
    await mkdir(path.join(source, "rules/project", at), { recursive: true });
    await writeFile(path.join(source, "rules/project", at, "git-rules.mdc"), text);
    await expect(run("update")).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("rule process/git-rules.mdc") });
    await rm(path.join(source, "rules/project"), { recursive: true });
  }
});
