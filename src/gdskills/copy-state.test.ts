import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectReviewers } from "../review/reviewers";
import {
  OVERLAY_RECORD_PATH,
  overlayFileHash,
  overlayPackageState,
  projectSkillCopyState,
  readOverlayRecordState,
  type OverlayRecord,
} from "./copy-state";
import { importProjectSkills, updateProjectSkills } from "./import-skills";
import { createProjectSkill, hashOriginContent, stampImportHeader, stripImportHeader, withInstalledHash } from "./project-skills";
import { verifyProjectSkill } from "./verify";

let cwd: string;
const PACKAGE = ".metaproject/project-skills/review/house";
const HEADER =
  "Version: 0.1.0\nOrigin: src.md\nOrigin Hash: sha256:x\nImported At: 2026-01-01T00:00:00.000Z\nStatus: active\nLast Verified: never\n";
const SOURCE = "---\nname: house\n---\n\n# House\nrule one\n";

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "keryx-copy-state-"));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function write(relative: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(cwd, relative)), { recursive: true });
  await writeFile(path.join(cwd, relative), content, "utf8");
}

async function state(content: string, { record, ...extra }: { origin?: string; originHash?: string; record?: OverlayRecord } = {}) {
  return (await projectSkillCopyState(cwd, { module: "review", name: "house", content, ...extra, overlay: record === undefined ? {} : { record } })).state;
}

const imported = { origin: "gone.md", originHash: hashOriginContent(SOURCE) };

describe("projectSkillCopyState from the import header", () => {
  test("no recorded origin, or an origin with no hash, is local", async () => {
    expect(await state(SOURCE)).toBe("local");
    expect(await state(SOURCE, { origin: "src.md" })).toBe("local");
  });

  test("a stamped copy is unmodified without its source, and an edit of the body turns it modified", async () => {
    const installed = stampImportHeader(SOURCE, HEADER);
    expect(await state(installed, imported)).toBe("unmodified");
    expect(await state(`${installed}rule two\n`, imported)).toBe("modified");
    // A header-like line added to the body is an edit like any other.
    expect(await state(`${installed}Origin: elsewhere\n`, imported)).toBe("modified");
  });

  test("a rewritten header line is not an edit", async () => {
    const installed = stampImportHeader(SOURCE, HEADER).replace("Last Verified: never", "Last Verified: 2026-02-02");
    expect(await state(installed, imported)).toBe("unmodified");
  });

  test("a source without frontmatter, with a BOM, or with CRLF line ends reads unmodified", async () => {
    for (const source of ["# House\n", `\ufeff${SOURCE}`, SOURCE.replaceAll("\n", "\r\n")]) {
      const installed = stampImportHeader(source, HEADER);
      expect(await state(installed, { origin: "gone.md", originHash: hashOriginContent(source) })).toBe("unmodified");
    }
  });

  // The import drops these lines, so the copy alone cannot reproduce the source hash.
  const withOwnHeader = "---\nname: house\n---\nStatus: draft\nOrigin: older.md\n\n# House\nOrigin: in the body\n";

  test("a source with header-like lines of its own is unmodified while its origin is readable and unchanged", async () => {
    await write("src.md", withOwnHeader);
    const installed = stampImportHeader(withOwnHeader, HEADER);
    const provenance = { origin: "src.md", originHash: hashOriginContent(withOwnHeader) };
    expect(await state(installed, provenance)).toBe("unmodified");
    expect(await state(`${installed}rule two\n`, provenance)).toBe("modified");
  });

  test("the same source reads modified once its origin is gone or has moved on", async () => {
    const installed = stampImportHeader(withOwnHeader, HEADER);
    const provenance = { origin: "src.md", originHash: hashOriginContent(withOwnHeader) };
    expect(await state(installed, provenance)).toBe("modified");
    await write("src.md", `${withOwnHeader}more\n`);
    expect(await state(installed, provenance)).toBe("modified");
  });

  test("a source that changed only in a line the import drops has moved on too", async () => {
    const installed = stampImportHeader(withOwnHeader, HEADER);
    await write("src.md", withOwnHeader.replace("Status: draft", "Status: final"));
    expect(await state(installed, { origin: "src.md", originHash: hashOriginContent(withOwnHeader) })).toBe("modified");
  });

  test("a copy that only got CRLF line ends and a BOM is unmodified, whichever hash it is judged by", async () => {
    const crlf = (text: string): string => `\ufeff${text.replaceAll("\n", "\r\n")}`;
    const byOrigin = stampImportHeader(SOURCE, HEADER);
    const byInstalledHash = withInstalledHash(stampImportHeader(withOwnHeader, HEADER));
    for (const installed of [byOrigin, byInstalledHash]) {
      expect(await state(crlf(installed), imported)).toBe("unmodified");
      expect(await state(crlf(`${installed}rule two\n`), imported)).toBe("modified");
    }
  });

  test("a remote or git origin is never read as a path", async () => {
    // Not edited, and the source is at the path the origin would be read from: only its form decides.
    const installed = stampImportHeader(withOwnHeader, HEADER);
    for (const origin of ["https://example.com/SKILL.md", "git+https://example.com/acme.git#abc:SKILL.md"]) {
      await write(origin, withOwnHeader);
      expect(await state(installed, { origin, originHash: hashOriginContent(withOwnHeader) })).toBe("modified");
    }
  });
});

test("the reviewer inventory reads the origin of a header below the title, and none from the frontmatter", async () => {
  const older = `---\nname: house\nOrigin: not-this.md\n---\n\n# House\n\n${HEADER}\nrule one\n`;
  await write(`${PACKAGE}/SKILL.md`, older);
  expect((await collectReviewers(cwd)).project[0]?.origin).toBe("src.md");
  await write(`${PACKAGE}/SKILL.md`, "---\nname: house\nOrigin: not-this.md\n---\n\n# House\n");
  expect((await collectReviewers(cwd)).project[0]?.origin).toBeUndefined();
});

describe("the installed hash that import and create record", () => {
  const SECRET = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const redactable = `${SOURCE}key = ${SECRET}\n`;
  const withOwnHeader = "---\nname: house\n---\nStatus: draft\nOrigin: older.md\n\n# House\nrule one\n";
  const skillMd = () => path.join(cwd, PACKAGE, "SKILL.md");

  beforeEach(async () => {
    await mkdir(path.join(cwd, ".metaproject", "data", "gdskills"), { recursive: true });
    await write(".metaproject/metaproject.json", `${JSON.stringify({ modules: { gdskills: {} } })}\n`);
  });

  async function install(source: string): Promise<void> {
    await write("overlay/house/SKILL.md", source);
    await importProjectSkills({ projectRoot: cwd, from: "overlay/house", module: "review" });
  }

  async function copyState(): Promise<string | undefined> {
    return (await collectReviewers(cwd)).project[0]?.copyState;
  }

  async function installed(): Promise<string> {
    return readFile(skillMd(), "utf8");
  }

  async function edit(): Promise<void> {
    await writeFile(skillMd(), `${await installed()}rule two\n`, "utf8");
  }

  /** The line holds the hash of the file as written, header left out. */
  async function expectRecorded(): Promise<void> {
    const content = await installed();
    expect(content.match(/^Installed Hash: .*$/gm)).toEqual([
      `Installed Hash: ${hashOriginContent(stripImportHeader(content))}`,
    ]);
  }

  test("a redacted import is unmodified until it is edited", async () => {
    await install(redactable);
    expect(await installed()).not.toContain(SECRET);
    await expectRecorded();
    expect(await copyState()).toBe("unmodified");
    await edit();
    expect(await copyState()).toBe("modified");
  });

  test("a source with header lines of its own is unmodified without its origin", async () => {
    await install(withOwnHeader);
    await rm(path.join(cwd, "overlay"), { recursive: true });
    await expectRecorded();
    expect(await copyState()).toBe("unmodified");
    await edit();
    expect(await copyState()).toBe("modified");
  });

  test("a scaffold made with an origin is unmodified, also after `skills verify`, until it is edited", async () => {
    await write("profile.mdc", "# profile\n");
    await createProjectSkill(cwd, { target: "review profile", module: "review", name: "house", origin: "profile.mdc" });
    await expectRecorded();
    expect((await collectReviewers(cwd)).project[0]).toMatchObject({
      copyState: "unmodified",
      drift: "clean",
      originHash: hashOriginContent("# profile\n"),
    });

    await verifyProjectSkill(cwd, { input: "review/house" });
    expect(await installed()).not.toContain("Last Verified: never");
    expect(await copyState()).toBe("unmodified");
    await edit();
    expect(await copyState()).toBe("modified");
  });

  test("`skills update` records the hash of the text it installs", async () => {
    await install(redactable);
    await write("overlay/house/SKILL.md", `${redactable}rule from upstream\n`);
    await edit();
    await updateProjectSkills({ projectRoot: cwd, skill: "review/house" });
    expect(await installed()).toContain("rule from upstream");
    await expectRecorded();
    expect((await collectReviewers(cwd)).project[0]).toMatchObject({ copyState: "unmodified", drift: "clean" });

    await verifyProjectSkill(cwd, { input: "review/house" });
    expect(await copyState()).toBe("unmodified");
  });

  test("a skill installed before the line existed keeps the comparison with the origin hash", async () => {
    const withoutLine = async () => writeFile(skillMd(), (await installed()).replace(/^Installed Hash: .*\n/m, ""), "utf8");
    await install(SOURCE);
    await withoutLine();
    expect(await copyState()).toBe("unmodified");
    await edit();
    expect(await copyState()).toBe("modified");
  });

  test("a skill with no origin records no hash and stays local", async () => {
    await createProjectSkill(cwd, { target: "review profile", module: "review", name: "house" });
    expect(await installed()).not.toContain("Installed Hash:");
    expect(await copyState()).toBe("local");
  });
});

describe("overlay packages", () => {
  const installed = stampImportHeader(SOURCE, HEADER);
  const record = (): OverlayRecord => ({
    schemaVersion: 1,
    source: "https://example.com/acme.git",
    ref: "main",
    commit: "abc",
    packages: [
      {
        module: "review",
        name: "house",
        files: {
          "SKILL.md": overlayFileHash("SKILL.md", installed),
          "templates/report.md": overlayFileHash("templates/report.md", "report\n"),
          "verification.md": overlayFileHash("verification.md", "as shipped\n"),
        },
      },
    ],
    rules: [{ path: ".metaproject/rules/project/core/house.mdc", hash: overlayFileHash("house.mdc", "rule\n") }],
  });

  beforeEach(async () => {
    await write(`${PACKAGE}/SKILL.md`, installed);
    await write(`${PACKAGE}/templates/report.md`, "report\n");
  });

  test("the recorded hashes decide, whatever the header says about the origin", async () => {
    expect(await state(installed, { record: record(), origin: "gone.md", originHash: "sha256:other" })).toBe("unmodified");
  });

  test("verification.md, a rewritten header and a file the record does not list do not count", async () => {
    await write(`${PACKAGE}/SKILL.md`, installed.replace("Last Verified: never", "Last Verified: today"));
    await write(`${PACKAGE}/verification.md`, "rewritten by verify\n");
    await write(`${PACKAGE}/skill-changelog.md`, "local\n");
    expect(await overlayPackageState(cwd, record().packages[0]!)).toEqual({ state: "unmodified" });
  });

  test("an edited or removed recorded file turns the package modified", async () => {
    await write(`${PACKAGE}/templates/report.md`, "edited\n");
    expect(await state(installed, { record: record() })).toBe("modified");
    await rm(path.join(cwd, PACKAGE, "templates"), { recursive: true });
    expect(await state(installed, { record: record() })).toBe("modified");
  });

  test("a package the record does not list is judged by its header", async () => {
    expect(await state(installed, { record: { ...record(), packages: [] } })).toBe("local");
  });

  test("a written record reads back", async () => {
    await write(OVERLAY_RECORD_PATH, JSON.stringify(record()));
    expect(await readOverlayRecordState(cwd)).toEqual({ record: record() });
  });

  test("an absent record is no record, and a malformed one says why", async () => {
    expect(await readOverlayRecordState(cwd)).toEqual({});
    const good = record();
    const pkg = good.packages[0]!;
    const hash = pkg.files["SKILL.md"]!;
    const bad: unknown[] = [
      null,
      [],
      { ...good, schemaVersion: 2 },
      { ...good, source: "" },
      { ...good, commit: 1 },
      { ...good, packages: {} },
      { ...good, rules: undefined },
      { ...good, packages: [{ ...pkg, name: ".." }] },
      { ...good, packages: [{ ...pkg, module: "a/b" }] },
      { ...good, packages: [{ ...pkg, files: { "../outside.md": hash } }] },
      { ...good, packages: [{ ...pkg, files: { "/etc/hosts": hash } }] },
      { ...good, packages: [{ ...pkg, files: { "SKILL.md": "nope" } }] },
      { ...good, rules: [{ path: "../x.mdc", hash }] },
      { ...good, layout: "elsewhere" },
      { ...good, packages: [{ ...pkg, sourceHashes: { "SKILL.md": "nope" } }] },
      { ...good, rules: [{ ...good.rules[0], sourceHash: "nope" }] },
    ];
    for (const value of ["{", ...bad.map((entry) => JSON.stringify(entry))]) {
      await write(OVERLAY_RECORD_PATH, value);
      expect({ value, state: await readOverlayRecordState(cwd) }).toEqual({ value, state: { unreadable: expect.stringContaining("overlay.json") } });
    }
  });
});
