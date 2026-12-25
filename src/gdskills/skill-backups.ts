// The installer refreshes the skill files under `.metaproject/skills/gdskills/` with the bundled copies. A file the
// project edited there is copied aside first and named in the install's warnings, never replaced without a word.

import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeContained } from "../lib/contained-write";
import { readJsonFileOr } from "../lib/json";
import { errorCodeOf } from "./guarded-fs-ops";

/** Hashes of the skill files keryx last wrote, so an older keryx copy is told from an edited one. */
const SKILLS_RECORD = "core/gdskills/skills-installed.json";
/** Where an edited skill file is saved before the install replaces it. */
const SKILL_BACKUPS = "data/gdskills/skill-backups";
const SKILLS_PREFIX = "skills/gdskills/";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A file the install is about to write: its path under `.metaproject` and the content it gets. */
export type PlannedSkillFile = { rel: string; next: Buffer };

/** Every file under `source`, as it will land in `target`. */
export async function plannedSkillFiles(metaprojectRoot: string, source: string, target: string): Promise<PlannedSkillFile[]> {
  const entries = await readdir(source, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  return Promise.all(files.map(async (file) => ({
    rel: path.relative(metaprojectRoot, path.join(target, path.relative(source, file))).split(path.sep).join("/"),
    next: await readFile(file),
  })));
}

/**
 * One install's view of the record. `preserve` runs before the files are written; `finish` stores what was written and
 * returns the warnings.
 */
export async function skillBackups(metaprojectRoot: string): Promise<{
  preserve: (files: readonly PlannedSkillFile[]) => Promise<void>;
  finish: () => Promise<string[]>;
}> {
  const raw = await readJsonFileOr<unknown>(path.join(metaprojectRoot, SKILLS_RECORD), {});
  const record = new Map<string, string>(typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    : []);
  const before = JSON.stringify([...record].sort());
  const warnings: string[] = [];
  /** Replaced files keryx has no record of writing: an edit, or the copy an earlier keryx installed. */
  const unrecorded: string[] = [];

  const preserve = async (files: readonly PlannedSkillFile[]): Promise<void> => {
    for (const { rel, next } of files) {
      const installed = path.join(metaprojectRoot, rel);
      const known = record.get(rel);
      record.set(rel, sha256(next));
      if (!(await lstat(installed).catch(() => undefined))?.isFile()) continue;
      const current = await readFile(installed).catch(() => undefined);
      if (current === undefined || current.equals(next) || sha256(current) === known) continue;
      const name = rel.startsWith(SKILLS_PREFIX) ? rel.slice(SKILLS_PREFIX.length) : rel;
      // Never over an earlier backup: a second edit gets the next free name.
      let backup = `${SKILL_BACKUPS}/${name}`;
      for (let n = 1; existsSync(path.join(metaprojectRoot, backup)); n += 1) backup = `${SKILL_BACKUPS}/${name}.${n}`;
      try {
        // The folder ignores itself: `skills install` alone writes no ignore rules, and the copies are not for git.
        if (!existsSync(path.join(metaprojectRoot, SKILL_BACKUPS, ".gitignore"))) {
          await writeContained(metaprojectRoot, `${SKILL_BACKUPS}/.gitignore`, "*\n");
        }
        await writeContained(metaprojectRoot, backup, current);
      } catch (error) {
        warnings.push(`${rel} was edited or is from another keryx version, and saving it to .metaproject/${backup} failed (${errorCodeOf(error)}); it was replaced by keryx's copy`);
        continue;
      }
      if (known === undefined) unrecorded.push(`${rel} (saved at .metaproject/${backup})`);
      else warnings.push(`${rel} was edited and was replaced by keryx's copy; your version is saved at .metaproject/${backup}`);
    }
  };

  const finish = async (): Promise<string[]> => {
    if (unrecorded.length > 0) {
      warnings.push(`replaced ${unrecorded.length} skill file(s) that differ from keryx's copy and that keryx has no record of writing `
        + `(your edits, or an earlier keryx version): ${unrecorded.join(", ")}`);
    }
    const sorted = [...record].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (JSON.stringify(sorted) !== before) {
      try {
        await writeContained(metaprojectRoot, SKILLS_RECORD, `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`);
      } catch (error) {
        warnings.push(`${SKILLS_RECORD} was not written (${errorCodeOf(error)}); the next install cannot tell your edits from an earlier keryx version`);
      }
    }
    return warnings;
  };

  return { preserve, finish };
}
