/**
 * The bundled-skill side of `install-backups.ts`: what `keryx update` saves,
 * records and reports when it replaces `skills/gdskills/`.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeContained } from "../lib/contained-write";
import { copyDirectoryContained } from "./guarded-fs-ops";
import { preserveBeforeReplace, readKnownHashes, sha256Bytes, writeHashRecord, type KnownHashes } from "./install-backups";

/**
 * What keryx itself wrote under `skills/gdskills/`. Under `core/`, not `data/`:
 * every update writes it, and `keryx update` leaves data artifacts alone.
 */
const SKILLS_RECORD = ".metaproject/core/gdskills/skills-installed.json";
/** Where a differing skill file is saved before `keryx update` replaces it. */
const SKILL_BACKUPS = ".metaproject/data/gdskills/skill-backups";
const SKILLS_PREFIX = ".metaproject/skills/gdskills/";
/** The record's keys are relative to this directory, as keryx 1.0.1 writes them. */
const RECORD_KEYS_BELOW = ".metaproject/";
const PROJECT_ADDITIONS = "put project additions in a project skill of your own under "
  + ".metaproject/project-skills/<module>/<name>/, which `keryx update` does not rewrite";

type Saved = { file: string; backup: string };
type Unsaved = { file: string; backup: string | null; code: string };
const RETRY = "it is left as it is, and the next `keryx update` tries again";

export type SkillBackupSession = {
  /**
   * Call before replacing an installed skill directory (`skillPath` is its path
   * under `skills/gdskills/`) with `files`, keyed by their path inside it.
   * Returns the files that must not be written: they could not be saved.
   */
  preserve(skillPath: string, files: ReadonlyMap<string, Uint8Array>): Promise<ReadonlySet<string>>;
  /** Record what `preserve` let through and return the warnings. */
  finish(): Promise<string[]>;
};

/** Every regular file of a bundled directory, keyed by its `/`-separated path inside it. */
export async function readBundledFiles(source: string, inside = ""): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const entry of await readdir(path.join(source, inside), { withFileTypes: true })) {
    const rel = inside === "" ? entry.name : `${inside}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [name, bytes] of await readBundledFiles(source, rel)) files.set(name, bytes);
    } else if (entry.isFile()) {
      files.set(rel, await readFile(path.join(source, rel)));
    }
  }
  return files;
}

/** True when a directory between `skillDir` and `file` is a symlink: nothing is read through one. */
async function isBehindSymlink(skillDir: string, file: string): Promise<boolean> {
  let current = skillDir;
  for (const segment of file.split("/").slice(0, -1)) {
    current = path.join(current, segment);
    if ((await lstat(current).catch(() => undefined))?.isSymbolicLink()) return true;
  }
  return false;
}

type InstalledDirectory = {
  source: string;
  target: string;
  /** The files of `source`, by their path inside it. */
  files: ReadonlyMap<string, Uint8Array>;
  kept: ReadonlySet<string>;
};

/**
 * Copy the bundled directory `source` over `target`, leaving the files in
 * `kept` alone. With nothing kept this is the whole-tree copy; otherwise each
 * other file is copied on its own, and none through a symlinked directory,
 * which the whole-tree copy would refuse.
 */
export async function replaceInstalledDirectory({ source, target, files, kept }: InstalledDirectory): Promise<void> {
  if (kept.size === 0) {
    await copyDirectoryContained(source, target);
    return;
  }
  for (const file of files.keys()) {
    if (kept.has(file) || await isBehindSymlink(target, file)) continue;
    await copyDirectoryContained(path.join(source, file), path.join(target, file));
  }
}

/** What to say of one skill's edited files, when the record tells an edit from an older version. */
function skillWarnings(where: string, { saved, unsaved }: { saved: readonly Saved[]; unsaved: readonly Unsaved[] }): string[] {
  const replaced = saved.length === 0 ? [] : [
    `${where}: ${saved.map((entry) => entry.file).join(", ")} differed from every version keryx installed there and was replaced by keryx's copy; `
      + `your version is saved at ${saved.map((entry) => entry.backup).join(", ")} — ${PROJECT_ADDITIONS}`,
  ];
  const left = unsaved.map((entry) => {
    const why = entry.backup === null
      ? `it could not be read to be saved (${entry.code})`
      : `it differs from every version keryx installed there, and saving it to ${entry.backup} failed (${entry.code})`;
    return `${where}/${entry.file} was not updated: ${why}; ${RETRY} — ${PROJECT_ADDITIONS}`;
  });
  return [...replaced, ...left];
}

/** One line for every skill together, when there is no record yet and each differing file may be only older. */
function firstRunWarnings(saved: number, unsaved: readonly Unsaved[]): string[] {
  const count = (n: number): string => `${n} skill file${n === 1 ? "" : "s"}`;
  const was = (n: number): string => (n === 1 ? "was" : "were");
  const parts: string[] = [];
  if (saved > 0) {
    parts.push(
      `${count(saved)} under skills/gdskills differ${saved === 1 ? "s" : ""} from this keryx version's copies and `
        + `${was(saved)} replaced (there is no record yet of what an earlier keryx wrote); the previous versions are saved under ${SKILL_BACKUPS}/`,
    );
  }
  const failed = unsaved.length;
  if (failed > 0) {
    parts.push(
      `${count(failed)}${saved === 0 ? " under skills/gdskills" : " more"} ${was(failed)} not updated, because saving under ${SKILL_BACKUPS}/ was not possible: `
        + `${unsaved.map((entry) => `${entry.file} (${entry.code})`).join(", ")}; `
        + `${failed === 1 ? RETRY : "they are left as they are, and the next `keryx update` tries again"}`,
    );
  }
  return parts.length === 0 ? [] : [`${parts.join("; ")} — ${PROJECT_ADDITIONS}`];
}

/** The backups ignore themselves: `keryx skills install` alone writes no ignore rules, and the copies are not for git. */
async function ignoreBackups(projectRoot: string): Promise<void> {
  // The backup itself was just written beside it; without this file the copies only show up in `git status`.
  await writeContained(projectRoot, `${SKILL_BACKUPS}/.gitignore`, "*\n").catch(() => undefined);
}

export async function openSkillBackups(projectRoot: string): Promise<SkillBackupSession> {
  const known: KnownHashes = await readKnownHashes(projectRoot, SKILLS_RECORD, SKILLS_PREFIX, RECORD_KEYS_BELOW);
  const record: Record<string, string> = { ...known.recorded };
  const warnings: string[] = [];
  let firstRunSaved = 0;
  const firstRunUnsaved: Unsaved[] = [];

  return {
    async preserve(skillPath, files) {
      const saved: Saved[] = [];
      const unsaved: Unsaved[] = [];
      const linked: string[] = [];
      for (const [file, incoming] of files) {
        const rel = `${SKILLS_PREFIX}${skillPath}/${file}`;
        if (await isBehindSymlink(path.join(projectRoot, SKILLS_PREFIX, skillPath), file)) {
          linked.push(file);
          continue;
        }
        const outcome = await preserveBeforeReplace(projectRoot, {
          rel,
          backup: `${SKILL_BACKUPS}/${skillPath}/${file}`,
          incoming,
          known: known.all.get(rel),
        });
        // A file left as it is keeps its old record entry, so it is seen as differing again.
        if (outcome.status === "unchanged" || outcome.status === "saved") record[rel] = sha256Bytes(incoming);
        if (outcome.status === "saved") saved.push({ file, backup: outcome.backup });
        if (outcome.status === "failed") unsaved.push({ file, backup: outcome.backup, code: outcome.code });
        if (outcome.status === "unreadable") unsaved.push({ file, backup: null, code: outcome.code });
      }
      if (saved.length > 0) await ignoreBackups(projectRoot);
      const where = `skills/gdskills/${skillPath}`;
      const kept = new Set(unsaved.map((entry) => entry.file));
      // The file-by-file copy that keeping requires skips these, so say so.
      if (kept.size > 0) {
        for (const file of linked) warnings.push(`${where}/${file} was not updated: it is behind a symlinked directory`);
      }
      if (!known.hasRecord) {
        firstRunSaved += saved.length;
        firstRunUnsaved.push(...unsaved.map((entry) => ({ ...entry, file: `${where}/${entry.file}` })));
        return kept;
      }
      warnings.push(...skillWarnings(where, { saved, unsaved }));
      return kept;
    },

    async finish() {
      warnings.push(...firstRunWarnings(firstRunSaved, firstRunUnsaved));
      const byKey = Object.fromEntries(Object.entries(record).map(([rel, hash]) => [rel.slice(RECORD_KEYS_BELOW.length), hash]));
      const code = await writeHashRecord(projectRoot, SKILLS_RECORD, byKey);
      if (code !== null) {
        warnings.push(`${SKILLS_RECORD} could not be written (${code}); the next \`keryx update\` cannot tell an edited skill from an older keryx version of it`);
      }
      return warnings;
    },
  };
}
