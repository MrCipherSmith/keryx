import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installGdskills } from "./install";

let project = "";
let root = "";
beforeEach(async () => {
  project = await mkdtemp(path.join(tmpdir(), "gd-skill-backups-"));
  root = path.join(project, ".metaproject");
});
afterEach(async () => { await rm(project, { recursive: true, force: true }); });

const SKILL = "skills/gdskills/review/review-orchestrator/SKILL.md";
const BACKUP = "data/gdskills/skill-backups/review/review-orchestrator/SKILL.md";
const read = (rel: string) => readFile(path.join(root, rel), "utf8");
const append = async (rel: string, line: string) => writeFile(path.join(root, rel), `${await read(rel)}${line}\n`);
const named = (warnings: readonly string[]) => warnings.filter((warning) => warning.includes("skill-backups"));

test("a fresh install and a repeat one say nothing about edited skill files", async () => {
  expect(named((await installGdskills(root, "full")).warnings)).toEqual([]);
  expect(named((await installGdskills(root, "full")).warnings)).toEqual([]);
});

test("an edited skill file is named and kept, and each edit keeps its own copy", async () => {
  await installGdskills(root, "full");
  const shipped = await read(SKILL);
  await append(SKILL, "my line");
  const edited = await read(SKILL);
  const warnings = named((await installGdskills(root, "full")).warnings);
  expect(warnings).toEqual([`${SKILL} was edited and was replaced by keryx's copy; your version is saved at .metaproject/${BACKUP}`]);
  expect(await read(BACKUP)).toBe(edited);
  expect(await read(SKILL)).toBe(shipped);
  await append(SKILL, "second");
  await installGdskills(root, "full");
  expect(await read(BACKUP)).toBe(edited);
  expect(await read(`${BACKUP}.1`)).toContain("second");
});

test("with no record of what was installed, a differing file is still kept", async () => {
  await installGdskills(root, "full");
  await rm(path.join(root, "core/gdskills/skills-installed.json"));
  await append(SKILL, "older copy");
  const warnings = named((await installGdskills(root, "full")).warnings);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain(`${SKILL} (saved at .metaproject/${BACKUP})`);
  expect(await read(BACKUP)).toContain("older copy");
});

test("an untouched file an earlier keryx installed is updated without a warning", async () => {
  await installGdskills(root, "full");
  await writeFile(path.join(root, SKILL), "what an earlier keryx installed\n");
  const record = JSON.parse(await read("core/gdskills/skills-installed.json")) as Record<string, string>;
  record[SKILL] = new Bun.CryptoHasher("sha256").update("what an earlier keryx installed\n").digest("hex");
  await writeFile(path.join(root, "core/gdskills/skills-installed.json"), JSON.stringify(record));
  expect(named((await installGdskills(root, "full")).warnings)).toEqual([]);
  expect(await read(SKILL)).not.toContain("earlier keryx");
});

test("the saved copies are ignored by git, also after `skills install` alone", async () => {
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: project }).stdout.toString();
  git("init", "-q");
  await installGdskills(root, "full");
  await append(SKILL, "my line");
  await installGdskills(root, "full");
  expect(await read(BACKUP)).toContain("my line");
  expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain("skill-backups");
});
