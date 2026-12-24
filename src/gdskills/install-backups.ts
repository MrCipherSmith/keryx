/**
 * How `keryx update` keeps what somebody changed in a file it is about to
 * replace: a record of the hashes keryx wrote, and a backup of an installed
 * file that matches neither them nor the incoming bytes. Shared by the stack
 * rules and the bundled skills (`install.ts`), which word their own warnings.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { ContainedWriteError, writeContained } from "../lib/contained-write";
import { readJsonFileOr } from "../lib/json";
import { errorCodeOf, isMissingPathError } from "./guarded-fs-ops";
import { readSkillsInstallState } from "./manifest/state";

export const sha256Bytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export type KnownHashes = {
  /** Whether this installer's own record was there to read. */
  hasRecord: boolean;
  /** This installer's own record, to be extended and written back. */
  recorded: Record<string, string>;
  /** Every version keryx is known to have put at a path. */
  all: Map<string, Set<string>>;
};

/**
 * Hashes of every version keryx is known to have put under `prefix`: the
 * record at `recordPath` (`recorded`), plus what a `keryx skills install
 * --target keryx-shell` recorded in its install-state (in `all` only). A record
 * that is missing or is not a JSON object counts as no record.
 */
export async function readKnownHashes(projectRoot: string, recordPath: string, prefix: string): Promise<KnownHashes> {
  const recorded: Record<string, string> = {};
  const all = new Map<string, Set<string>>();
  const add = (rel: string, hash: string): void => void all.set(rel, (all.get(rel) ?? new Set()).add(hash));
  const raw = await readJsonFileOr<unknown>(path.join(projectRoot, recordPath), null);
  const hasRecord = typeof raw === "object" && raw !== null && !Array.isArray(raw);
  if (hasRecord) {
    for (const [rel, hash] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof hash !== "string" || !rel.startsWith(prefix)) continue;
      recorded[rel] = hash;
      add(rel, hash);
    }
  }
  const state = await readSkillsInstallState(projectRoot, "keryx-shell").catch(() => undefined);
  for (const module of state?.installedModules ?? []) {
    for (const [rel, hash] of Object.entries(module.sha256)) add(rel, hash);
  }
  return { hasRecord, recorded, all };
}

/** Write the record with sorted keys. Returns the error code when it could not be written. */
export async function writeHashRecord(projectRoot: string, recordPath: string, record: Record<string, string>): Promise<string | null> {
  const sorted = Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  try {
    await writeContained(projectRoot, recordPath, `${JSON.stringify(sorted, null, 2)}\n`);
    return null;
  } catch (error) {
    return errorCodeOf(error);
  }
}

export type PreserveOutcome =
  /** Nothing to keep: absent, not a regular file, same as incoming, or a version keryx wrote. */
  | { status: "unchanged" }
  | { status: "saved"; backup: string }
  | { status: "failed"; backup: string; code: string }
  | { status: "unreadable"; code: string };

/** The bytes without a byte order mark and with LF line ends, for a hash that a line-ending conversion does not change. */
function withPlainLineEndingBytes(bytes: Uint8Array): Buffer {
  // One character per byte, so a file that is not UTF-8 keeps every other byte.
  const text = Buffer.from(bytes).toString("latin1");
  return Buffer.from(text.replace(/^\xef\xbb\xbf/, "").replaceAll("\r\n", "\n"), "latin1");
}

/**
 * Save the installed file at `rel` under `backup` when it differs both from
 * `incoming` and from every hash in `known` in more than its line ends or a
 * byte order mark. The backup keeps the file's own bytes. Never over an earlier backup: a
 * taken name gets the next free `.1`, `.2`, …. A symlink at `rel` itself is
 * not read; symlinked parent directories are the caller's to refuse.
 */
export async function preserveBeforeReplace(
  projectRoot: string,
  file: { rel: string; backup: string; incoming: Uint8Array; known: ReadonlySet<string> | undefined },
): Promise<PreserveOutcome> {
  const installedPath = path.join(projectRoot, file.rel);
  let stats;
  try {
    stats = await lstat(installedPath);
  } catch (error) {
    return isMissingPathError(error) ? { status: "unchanged" } : { status: "unreadable", code: errorCodeOf(error) };
  }
  if (!stats.isFile()) return { status: "unchanged" };
  let current: Buffer;
  try {
    current = await readFile(installedPath);
  } catch (error) {
    return { status: "unreadable", code: errorCodeOf(error) };
  }
  const hash = sha256Bytes(current);
  if (hash === sha256Bytes(file.incoming) || file.known?.has(hash)) return { status: "unchanged" };
  const plain = sha256Bytes(withPlainLineEndingBytes(current));
  if (plain === sha256Bytes(withPlainLineEndingBytes(file.incoming)) || file.known?.has(plain)) return { status: "unchanged" };
  let backup = file.backup;
  for (let n = 1; existsSync(path.join(projectRoot, backup)); n += 1) backup = `${file.backup}.${n}`;
  try {
    await writeContained(projectRoot, backup, current, { exclusive: true });
  } catch (error) {
    return { status: "failed", backup, code: error instanceof ContainedWriteError ? error.reason : errorCodeOf(error) };
  }
  return { status: "saved", backup };
}
