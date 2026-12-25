import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import { bundledSkillSourcePath } from "./guarded-fs-ops";
import { installGdskills } from "./install";

const SKILL = "skills/gdskills/orchestration/task-implementer";
const RECORD = "core/gdskills/skills-installed.json";
// Each test installs the whole bundle several times.
const TIMEOUT = 60_000;
const BACKUPS = ".metaproject/data/gdskills/skill-backups";
const bundled = () => readFile(path.join(bundledSkillSourcePath("orchestration", "task-implementer"), "SKILL.md"), "utf8");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const skillWarnings = (warnings: string[]): string[] => warnings.filter((warning) => warning.includes("skills/gdskills") || warning.includes("skill-backups"));

async function withProject(run: (root: string, metaprojectRoot: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-skill-backups-"));
  try {
    await installGdskills(path.join(root, ".metaproject"), "recommended");
    await run(root, path.join(root, ".metaproject"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a hand-edited bundled skill is replaced, saved without overwriting an earlier backup, and reported once per skill", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    const shared = path.join(metaprojectRoot, "skills", "gdskills", "shared", "git-merge-base.md");
    const sharedShipped = await readFile(shared, "utf8");
    const shipped = await bundled();
    await writeFile(installed, `${shipped}\nThe acme house rule.\n`);
    await writeFile(shared, "acme shared notes\n");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(installed, "utf8")).toBe(shipped);
    expect(await readFile(shared, "utf8")).toBe(sharedShipped);
    const backup = path.join(root, BACKUPS, "orchestration", "task-implementer", "SKILL.md");
    expect(await readFile(backup, "utf8")).toContain("The acme house rule.");
    expect(await readFile(path.join(root, BACKUPS, "shared", "git-merge-base.md"), "utf8")).toBe("acme shared notes\n");
    const warnings = skillWarnings(result.warnings);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe(
      `${SKILL}: SKILL.md differed from every version keryx installed there and was replaced by keryx's copy; `
        + `your version is saved at ${BACKUPS}/orchestration/task-implementer/SKILL.md — put project additions in a project skill `
        + "of your own under .metaproject/project-skills/<module>/<name>/, which `keryx update` does not rewrite",
    );
    expect(warnings[1]).toContain("skills/gdskills/shared: git-merge-base.md differed");

    // Quiet once everything matches again.
    expect(skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings)).toEqual([]);

    await writeFile(installed, `${shipped}\nA later acme rule.\n`);
    const later = await installGdskills(metaprojectRoot, "recommended");
    expect(await readFile(backup, "utf8")).toContain("The acme house rule.");
    expect(await readFile(`${backup}.1`, "utf8")).toContain("A later acme rule.");
    expect(skillWarnings(later.warnings)[0]).toContain(`${BACKUPS}/orchestration/task-implementer/SKILL.md.1`);
  });
}, TIMEOUT);

test("an unedited skill of an earlier recorded version is replaced with no backup and no warning", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    const older = "# an earlier release of this skill\n";
    const recordPath = path.join(metaprojectRoot, RECORD);
    const record = JSON.parse(await readFile(recordPath, "utf8")) as Record<string, string>;
    record[`${SKILL}/SKILL.md`] = sha256(older);
    await writeFile(recordPath, JSON.stringify(record));
    await writeFile(installed, older);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(installed, "utf8")).toBe(await bundled());
    expect(skillWarnings(result.warnings)).toEqual([]);
    expect(existsSync(path.join(root, BACKUPS))).toBe(false);
  });
}, TIMEOUT);

test("the record of keryx 1.0.1 is read and kept in its form, and the copies stay out of git", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const record = JSON.parse(await readFile(path.join(metaprojectRoot, RECORD), "utf8")) as Record<string, string>;
    // 1.0.1 names each file relative to `.metaproject`.
    expect(record[`${SKILL}/SKILL.md`]).toBe(sha256(await bundled()));
    expect(Object.keys(record).filter((key) => !key.startsWith("skills/gdskills/"))).toEqual([]);

    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    await writeFile(path.join(metaprojectRoot, SKILL, "SKILL.md"), "# mine\n");
    await installGdskills(metaprojectRoot, "recommended");
    expect(existsSync(path.join(root, BACKUPS, "orchestration", "task-implementer", "SKILL.md"))).toBe(true);
    const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: root }).stdout.toString();
    expect(status).toContain("SKILL.md");
    expect(status).not.toContain("skill-backups");
  });
}, TIMEOUT);

test("the first run without a record backs up every differing file and says so in one line that does not call them edited", async () => {
  await withProject(async (root, metaprojectRoot) => {
    await rm(path.join(metaprojectRoot, RECORD));
    await writeFile(path.join(metaprojectRoot, SKILL, "SKILL.md"), "# one\n");
    await writeFile(path.join(metaprojectRoot, "skills", "gdskills", "shared", "git-merge-base.md"), "# two\n");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(skillWarnings(result.warnings)).toEqual([
      "2 skill files under skills/gdskills differ from this keryx version's copies and were replaced (there is no record yet of what an earlier keryx wrote); "
        + `the previous versions are saved under ${BACKUPS}/ — put project additions in a project skill of your own under `
        + ".metaproject/project-skills/<module>/<name>/, which `keryx update` does not rewrite",
    ]);
    expect(await readFile(path.join(root, BACKUPS, "orchestration", "task-implementer", "SKILL.md"), "utf8")).toBe("# one\n");
    expect(existsSync(path.join(metaprojectRoot, RECORD))).toBe(true);
  });
}, TIMEOUT);

const JOB = "skills/gdskills/orchestration/job-orchestrator";
const readRecord = async (metaprojectRoot: string): Promise<Record<string, string>> =>
  JSON.parse(await readFile(path.join(metaprojectRoot, RECORD), "utf8")) as Record<string, string>;

test("a file whose backup cannot be written is not updated, the rest of its skill is, and a later update tries again", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const detail = path.join(metaprojectRoot, JOB, "SKILL.detail.md");
    const main = path.join(metaprojectRoot, JOB, "SKILL.md");
    const shared = path.join(metaprojectRoot, "skills", "gdskills", "shared", "git-merge-base.md");
    const shippedDetail = await readFile(detail, "utf8");
    const shippedMain = await readFile(main, "utf8");
    // SKILL.md: an earlier recorded version. The others: hand edits.
    const record = await readRecord(metaprojectRoot);
    const recordedDetail = record[`${JOB}/SKILL.detail.md`];
    record[`${JOB}/SKILL.md`] = sha256("# older\n");
    await writeFile(path.join(metaprojectRoot, RECORD), JSON.stringify(record));
    await writeFile(main, "# older\n");
    await writeFile(detail, "# acme detail\n");
    await writeFile(shared, "acme shared notes\n");
    // A regular file where the backup directory has to go.
    await writeFile(path.join(root, BACKUPS), "in the way");

    const warnings = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);

    expect(await readFile(detail, "utf8")).toBe("# acme detail\n");
    expect(await readFile(shared, "utf8")).toBe("acme shared notes\n");
    expect(await readFile(main, "utf8")).toBe(shippedMain);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toStartWith(
      `${JOB}/SKILL.detail.md was not updated: it differs from every version keryx installed there, and saving it to ${BACKUPS}/orchestration/job-orchestrator/SKILL.detail.md failed (`,
    );
    expect(warnings[1]).toStartWith("skills/gdskills/shared/git-merge-base.md was not updated:");
    expect((await readRecord(metaprojectRoot))[`${JOB}/SKILL.detail.md`]).toBe(recordedDetail);

    await rm(path.join(root, BACKUPS));
    const retried = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);
    expect(await readFile(detail, "utf8")).toBe(shippedDetail);
    expect(await readFile(path.join(root, BACKUPS, "orchestration", "job-orchestrator", "SKILL.detail.md"), "utf8")).toBe("# acme detail\n");
    expect(retried).toHaveLength(2);
  });
}, TIMEOUT);

test("on the first run a file that cannot be saved is left as it is, in the one line, and is retried later", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    await rm(path.join(metaprojectRoot, RECORD));
    await writeFile(path.join(root, BACKUPS), "in the way");
    await writeFile(installed, "# one\n");

    const first = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);

    expect(await readFile(installed, "utf8")).toBe("# one\n");
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("1 skill file under skills/gdskills was not updated");
    expect(first[0]).toContain(`${SKILL}/SKILL.md (`);
    expect(first[0]).not.toContain("edited");
    expect((await readRecord(metaprojectRoot))[`${SKILL}/SKILL.md`]).toBeUndefined();

    const second = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);
    expect(await readFile(installed, "utf8")).toBe("# one\n");
    expect(second).toHaveLength(1);
    expect(second[0]).toStartWith(`${SKILL}/SKILL.md was not updated:`);
  });
}, TIMEOUT);

// Root reads a mode-000 file, so there is nothing to provoke.
test.skipIf(process.getuid?.() === 0)("a file that cannot be read to be saved is not updated", async () => {
  await withProject(async (_root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    await writeFile(installed, "# one\n");
    await chmod(installed, 0o000);
    try {
      const warnings = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toStartWith(`${SKILL}/SKILL.md was not updated: it could not be read to be saved (EACCES)`);
    } finally {
      await chmod(installed, 0o644);
    }
    expect(await readFile(installed, "utf8")).toBe("# one\n");
  });
}, TIMEOUT);

test("a symlinked skill directory is refused and nothing is backed up through it", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const skillDir = path.join(metaprojectRoot, SKILL);
    const elsewhere = path.join(root, "elsewhere");
    await rm(skillDir, { recursive: true });
    await mkdir(elsewhere);
    await writeFile(path.join(elsewhere, "SKILL.md"), "# linked\n");
    await symlink(elsewhere, skillDir);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(path.join(elsewhere, "SKILL.md"), "utf8")).toBe("# linked\n");
    expect(existsSync(path.join(root, BACKUPS))).toBe(false);
    expect(skillWarnings(result.warnings)[0]).toContain("is a symlink");
  });
}, TIMEOUT);

const crlf = (text: string): string => `\ufeff${text.replaceAll("\n", "\r\n")}`;

test("a skill file that only got CRLF line ends and a BOM is no edit; an edited one is saved with its own bytes", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    const shared = path.join(metaprojectRoot, "skills", "gdskills", "shared", "git-merge-base.md");
    const older = "# an earlier release\n";
    const record = await readRecord(metaprojectRoot);
    record["skills/gdskills/shared/git-merge-base.md"] = sha256(older);
    await writeFile(path.join(metaprojectRoot, RECORD), JSON.stringify(record));
    await writeFile(installed, crlf(await bundled()));
    await writeFile(shared, crlf(older));
    expect(skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings)).toEqual([]);
    expect(existsSync(path.join(root, BACKUPS))).toBe(false);

    // With no record of what keryx wrote, the incoming file alone has to show it.
    await rm(path.join(metaprojectRoot, RECORD));
    await writeFile(installed, crlf(await bundled()));
    expect(skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings)).toEqual([]);

    const edited = crlf(`${await bundled()}The acme house rule.\n`);
    await writeFile(installed, edited);
    expect(skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings)).toHaveLength(1);
    expect(await readFile(path.join(root, BACKUPS, "orchestration", "task-implementer", "SKILL.md"), "utf8")).toBe(edited);
  });
}, TIMEOUT);

test("a symlinked directory inside a skill is not written through when another file of it cannot be saved", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const nested = [...new Bun.Glob("*/**/*").scanSync({ cwd: path.join(metaprojectRoot, "skills", "gdskills"), onlyFiles: true })]
      .map((file) => file.split("/"))
      .find((parts) => parts.length > 3 && existsSync(path.join(metaprojectRoot, "skills", "gdskills", parts[0]!, parts[1]!, "SKILL.md")));
    if (nested === undefined) throw new Error("no bundled skill has a subdirectory");
    const [category, name, directory, ...rest] = nested as [string, string, string, ...string[]];
    const skillDir = path.join(metaprojectRoot, "skills", "gdskills", category, name);
    const elsewhere = path.join(root, "elsewhere");
    const linkedFile = path.join(elsewhere, ...rest);
    await mkdir(path.dirname(linkedFile), { recursive: true });
    await writeFile(linkedFile, "not keryx's\n");
    await rm(path.join(skillDir, directory), { recursive: true });
    await symlink(elsewhere, path.join(skillDir, directory));
    await writeFile(path.join(skillDir, "SKILL.md"), "# mine\n");
    await writeFile(path.join(root, BACKUPS), "in the way");

    const warnings = skillWarnings((await installGdskills(metaprojectRoot, "recommended")).warnings);

    expect(await readFile(linkedFile, "utf8")).toBe("not keryx's\n");
    expect(await readFile(path.join(skillDir, "SKILL.md"), "utf8")).toBe("# mine\n");
    expect(warnings.join("\n")).toContain(`${[directory, ...rest].join("/")} was not updated: it is behind a symlinked directory`);
  });
}, TIMEOUT);

test("a SKILL.md that is a symlink is replaced by keryx's file, and what it points to is neither saved nor changed", async () => {
  await withProject(async (root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, "not keryx's\n");
    await rm(installed);
    await symlink(elsewhere, installed);
    const { warnings } = await installGdskills(metaprojectRoot, "recommended");
    expect(skillWarnings(warnings)).toEqual([]);
    expect(await readFile(elsewhere, "utf8")).toBe("not keryx's\n");
    expect(await readFile(installed, "utf8")).toBe(await bundled());
    expect(existsSync(path.join(root, BACKUPS))).toBe(false);
  });
}, TIMEOUT);

test("a record that cannot be written is reported, and the skills are installed all the same", async () => {
  await withProject(async (_root, metaprojectRoot) => {
    const installed = path.join(metaprojectRoot, SKILL, "SKILL.md");
    await rm(path.join(metaprojectRoot, RECORD));
    await mkdir(path.join(metaprojectRoot, RECORD));
    await writeFile(installed, "# mine\n");
    const { warnings } = await installGdskills(metaprojectRoot, "recommended");
    expect(warnings.join("\n")).toContain(`.metaproject/${RECORD} could not be written (`);
    expect(await readFile(installed, "utf8")).toBe(await bundled());
  });
}, TIMEOUT);
