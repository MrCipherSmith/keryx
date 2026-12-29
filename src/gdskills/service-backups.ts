/**
 * The service-file side of `install-backups.ts`: what `keryx init`, `keryx
 * update`, `keryx rules sync|distill` and the bundled rule layers save, record
 * and report when they replace a file keryx writes under `.metaproject/`
 * (`index.md`, `routing.md`, `rules/<layer>/`, `skills/<module>/`, `modules/`,
 * `core/`, …). Bundled skills and stack rules keep their own records.
 */
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { AGENT_CONDUCT_RULE_PATH } from "../lib/agent-conduct";
import { writeContained } from "../lib/contained-write";
import { preserveBeforeReplace, readKnownHashes, sha256Bytes, writeHashRecord } from "./install-backups";
import { isKeryxRuleLayer } from "./rule-references";

const METAPROJECT = ".metaproject/";
/** What keryx itself wrote, keyed by path under `.metaproject/`. In `core/`, beside the skills record, so it travels with the files it describes. */
export const SERVICE_FILES_RECORD = ".metaproject/core/service-files-installed.json";
/** Where a differing service file is saved, at its own path under `.metaproject/`. */
export const SERVICE_BACKUPS = ".metaproject/data/service-backups";

const PROJECT_ADDITIONS = "keep project additions in .metaproject/rules/project/ or in a project skill of your own under "
  + ".metaproject/project-skills/<module>/<name>/, which `keryx update` does not rewrite";

type Unsaved = { file: string; backup: string | null; code: string };

export type ServiceBackupSession = {
  /**
   * Call before writing `incoming` to `file` (`/`-separated, under
   * `.metaproject/`). False when the installed file has changes that could not
   * be saved: it must not be written. `knownHash` is a sha256 the caller knows
   * keryx wrote there, for a project that has no record yet.
   */
  prepare(file: string, incoming: Uint8Array | string, knownHash?: string): Promise<boolean>;
  /** `prepare`, then write unless the file already has this content. `filePath` is absolute. */
  write(filePath: string, content: string): Promise<void>;
  /** Write the record and return the warnings. Call once, after the last write. */
  finish(): Promise<string[]>;
};

/** Where an edit of `file` belongs instead. */
function editHint(file: string): string {
  const [top, layer = "", ...rest] = file.split("/");
  // No project rule stands in for the conduct rule, so its hint does not offer one.
  if (top === "rules" && isKeryxRuleLayer(layer) && file !== AGENT_CONDUCT_RULE_PATH) {
    return `carry your edits into rules/project/${layer}/${rest.join("/")}, which keryx reads in place of its own copy`;
  }
  return PROJECT_ADDITIONS;
}

function unsavedReason({ backup, code }: Unsaved): string {
  return backup === null
    ? `it could not be read to be saved (${code})`
    : `it differs from every version keryx installed there, and saving it to ${backup} failed (${code})`;
}

/** One line for all of them when there is no record yet: each file may be only older, not edited. */
function firstRunWarning(saved: number): string {
  const one = saved === 1;
  return `${saved} service file${one ? "" : "s"} under .metaproject differ${one ? "s" : ""} from this keryx version's cop${one ? "y" : "ies"} and `
    + `${one ? "was" : "were"} replaced (there is no record yet of what an earlier keryx wrote); the previous version${one ? " is" : "s are"} saved under `
    + `${SERVICE_BACKUPS}/ — ${PROJECT_ADDITIONS}`;
}

/** False when the file's directory resolves outside the project: nothing is read there, and the write itself refuses. */
async function isInsideProject(projectRoot: string, file: string): Promise<boolean> {
  try {
    const [root, directory] = await Promise.all([realpath(projectRoot), realpath(path.dirname(path.join(projectRoot, file)))]);
    return directory.startsWith(`${root}${path.sep}`);
  } catch {
    return false;
  }
}

export async function openServiceBackups(projectRoot: string): Promise<ServiceBackupSession> {
  const known = await readKnownHashes(projectRoot, SERVICE_FILES_RECORD, METAPROJECT, METAPROJECT);
  const record: Record<string, string> = { ...known.recorded };
  const saved: { file: string; backup: string }[] = [];
  const unsaved: Unsaved[] = [];

  const session: ServiceBackupSession = {
    async prepare(file, incoming, knownHash) {
      const rel = `${METAPROJECT}${file}`;
      const bytes = typeof incoming === "string" ? Buffer.from(incoming) : incoming;
      if (await isInsideProject(projectRoot, rel)) {
        const hashes = new Set(known.all.get(rel));
        if (knownHash !== undefined) hashes.add(knownHash);
        const outcome = await preserveBeforeReplace(projectRoot, { rel, backup: `${SERVICE_BACKUPS}/${file}`, incoming: bytes, known: hashes });
        if (outcome.status === "failed" || outcome.status === "unreadable") {
          // The old record entry stays, so the file is seen as differing again.
          unsaved.push({ file, backup: outcome.status === "failed" ? outcome.backup : null, code: outcome.code });
          return false;
        }
        if (outcome.status === "saved") saved.push({ file, backup: outcome.backup });
      }
      const hash = sha256Bytes(bytes);
      record[rel] = hash;
      // A second write in the same run sees the first one as keryx's own.
      known.all.set(rel, (known.all.get(rel) ?? new Set()).add(hash));
      return true;
    },

    async write(filePath, content) {
      const rel = path.relative(projectRoot, filePath).split(path.sep).join("/");
      if (!(await session.prepare(rel.slice(METAPROJECT.length), content))) return;
      if ((await readFile(filePath, "utf8").catch(() => undefined)) === content) return;
      await writeContained(projectRoot, rel, content);
    },

    async finish() {
      const warnings = unsaved.map((entry) =>
        `${entry.file} was not updated: ${unsavedReason(entry)}; it is left as it is, and the next \`keryx update\` tries again — ${editHint(entry.file)}`);
      if (saved.length > 0) {
        // The copies are not for git, also in a project without keryx's ignore rules.
        await writeContained(projectRoot, `${SERVICE_BACKUPS}/.gitignore`, "*\n").catch(() => undefined);
        warnings.push(...(known.hasRecord
          ? saved.map(({ file, backup }) =>
            `${file} differed from every version keryx installed there and was replaced by keryx's copy; your version is saved at ${backup} — ${editHint(file)}`)
          : [firstRunWarning(saved.length)]));
      }
      const byFile = Object.fromEntries(Object.entries(record).map(([rel, hash]) => [rel.slice(METAPROJECT.length), hash]));
      const code = await writeHashRecord(projectRoot, SERVICE_FILES_RECORD, byFile);
      if (code !== null) {
        warnings.push(`${SERVICE_FILES_RECORD} could not be written (${code}); the next \`keryx update\` cannot tell an edited service file from an older keryx version of it`);
      }
      return warnings;
    },
  };
  return session;
}
