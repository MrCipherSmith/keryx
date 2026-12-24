/**
 * `keryx skills overlay install|update`: a team's whole set of project skills
 * and rules, installed from a directory or a repository and kept up to date
 * against the record in `.metaproject/project-skills/overlay.json`.
 *
 * Everything is read, gated and checked for containment before the first write.
 * The record is saved after each package and rule, so it never claims a file
 * that was not written, and a run that stopped half way can be run again.
 */
import path from "node:path";
import { writeContained } from "../lib/contained-write";
import { pathExists, withFileLock } from "../lib/fs";
import { loadOverlayRecord, OVERLAY_RECORD_PATH, OverlayRecordError, type OverlayRecord } from "./copy-state";
import {
  applyPackage,
  applyRules,
  decideUnits,
  readIfPresent,
  refuseUncontained,
  respelling,
  type DecidedUnits,
  type RecordWriter,
} from "./overlay-apply";
import { OverlayError } from "./overlay-error";
import { planUnits, withheldPackage, withheldRule } from "./overlay-plan";
import { checkedInnerPath, overlaySourceId, readOverlaySource, type OverlaySource } from "./overlay-source";
import type { OverlayPackageRow, OverlayResult, SyncOverlayOptions } from "./overlay-types";
import { PROJECT_SKILLS_MANIFEST_PATH, projectSkillKey } from "./project-skills";

export { OverlayError } from "./overlay-error";

export type { OverlayPackageRow, OverlayResult, OverlayRowStatus, OverlayRuleRow, SyncOverlayOptions } from "./overlay-types";

const LOCK_PATH = ".metaproject/data/gdskills/overlay.lock";

export async function syncOverlay(options: SyncOverlayOptions): Promise<OverlayResult> {
  const { projectRoot } = options;
  await requireMetaproject(projectRoot);
  const request = sourceRequest(options, await recordOrRefuse(projectRoot));
  const source = await readOverlaySource({ projectRoot, ...request, tempRoot: options.tempRoot });
  // Decided from the record and the disk as they are under the lock, so two runs cannot interleave.
  const decideAndApply = async (): Promise<OverlayResult> => {
    const record = await recordOrRefuse(projectRoot);
    if (JSON.stringify(sourceRequest(options, record)) !== JSON.stringify(request)) {
      throw new OverlayError("the installed overlay changed while the source was read; run the command again.", 2);
    }
    refuseEmpty(source, record);
    const units = await planUnits(options, source, record, (recorded, wanted) => respelling(projectRoot, recorded, wanted));
    return apply(options, source, await decideUnits(options, units), record);
  };
  if (options.dryRun === true) return decideAndApply();
  // A sibling name: the lock itself is a directory while another run holds it.
  await refuseUncontained(projectRoot, [`${LOCK_PATH}.probe`]);
  return withFileLock(path.join(projectRoot, LOCK_PATH), decideAndApply);
}

/** Nothing was read, and nothing installed is waiting for an entry that could not be: a mistyped source, not an emptied one. */
function refuseEmpty(source: OverlaySource, record: OverlayRecord | undefined): void {
  if (source.packages.length + source.rules.length > 0) return;
  const kept =
    record?.packages.some((entry) => withheldPackage(source, entry) !== undefined) === true ||
    record?.rules.some((entry) => withheldRule(source, entry) !== undefined) === true;
  if (kept) return;
  const unread = source.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(", ");
  throw new OverlayError(
    "nothing to install: the source has no skill packages and no rules in either layout" +
      `${unread === "" ? "" : ` that are read; not read: ${unread}`}.`,
    2,
  );
}

async function requireMetaproject(projectRoot: string): Promise<void> {
  if (!(await pathExists(path.join(projectRoot, ".metaproject")))) {
    throw new OverlayError("Metaproject is not initialized. Run: keryx init", 2);
  }
  // A registry that does not parse would be read as empty and then overwritten.
  const text = await readIfPresent(path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH));
  if (text === undefined) return;
  try {
    JSON.parse(text);
  } catch (error) {
    throw new OverlayError(`${PROJECT_SKILLS_MANIFEST_PATH} is not JSON; nothing was written.`, 2, { cause: error });
  }
}

async function recordOrRefuse(projectRoot: string): Promise<OverlayRecord | undefined> {
  try {
    return await loadOverlayRecord(projectRoot);
  } catch (error) {
    if (!(error instanceof OverlayRecordError)) throw error;
    throw new OverlayError(`${error.message}. Nothing was written.`, 2, { cause: error });
  }
}

/** Which source, ref and path this run reads, from its options and the record. */
function sourceRequest(
  options: SyncOverlayOptions,
  record: OverlayRecord | undefined,
): { from: string; ref?: string | undefined; path?: string | undefined } {
  const { projectRoot, command, from, ref } = options;
  const inner = options.path === undefined ? undefined : checkedInnerPath(options.path);
  if (command === "install") {
    if (from === undefined) throw new OverlayError("install needs --from <dir|git-url>.");
    const elsewhere =
      record !== undefined && (overlaySourceId(projectRoot, from) !== record.source || inner !== record.path);
    if (elsewhere) {
      throw new OverlayError(
        `an overlay from another source is installed (${record.source}${record.path === undefined ? "" : `, path ${record.path}`}). ` +
          "To move to this one run `keryx skills overlay update --from <source>`.",
      );
    }
    return { from, ref: ref ?? record?.ref, path: inner };
  }
  if (record === undefined) {
    throw new OverlayError("no overlay is installed; run `keryx skills overlay install --from <dir|git-url>`.");
  }
  // The recorded ref and path belong to the recorded source, not to another one.
  const same = from === undefined || overlaySourceId(projectRoot, from) === record.source;
  return {
    from: from ?? record.source,
    ref: ref ?? (same ? record.ref : undefined),
    path: inner ?? (same ? record.path : undefined),
  };
}

function recordWriter(options: SyncOverlayOptions, source: OverlaySource, record: OverlayRecord | undefined): RecordWriter {
  const packages = new Map((record?.packages ?? []).map((entry) => [projectSkillKey(entry), entry]));
  const rules = new Map((record?.rules ?? []).map((entry) => [entry.path, entry]));
  let saved = record === undefined ? undefined : `${JSON.stringify(record, null, 2)}\n`;
  const save = async (): Promise<void> => {
    if (options.dryRun === true) return;
    const next: OverlayRecord = {
      schemaVersion: 1,
      source: source.source,
      ...(source.ref === undefined ? {} : { ref: source.ref }),
      ...(source.commit === undefined ? {} : { commit: source.commit }),
      ...(source.path === undefined ? {} : { path: source.path }),
      packages: [...packages.values()].sort((a, b) => projectSkillKey(a).localeCompare(projectSkillKey(b))),
      rules: [...rules.values()].sort((a, b) => a.path.localeCompare(b.path)),
    };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    if (text === saved) return;
    await writeContained(options.projectRoot, OVERLAY_RECORD_PATH, text);
    saved = text;
  };
  return { packages, rules, save };
}

async function apply(
  options: SyncOverlayOptions,
  source: OverlaySource,
  units: DecidedUnits,
  record: OverlayRecord | undefined,
): Promise<OverlayResult> {
  const writer = recordWriter(options, source, record);
  const packages: OverlayPackageRow[] = [];
  for (const unit of units.packages) {
    packages.push(await applyPackage(options, unit, writer));
    await writer.save();
  }
  const rules = await applyRules(options, units.rules, writer);
  await writer.save();
  const refused = [...packages, ...rules].some((row) => row.status === "refused" || row.status === "would-refuse");
  return {
    schemaVersion: 1,
    outcome: refused ? "refused" : "ok",
    command: options.command,
    dryRun: options.dryRun === true,
    force: options.force === true,
    source: source.source,
    ...(source.ref === undefined ? {} : { ref: source.ref }),
    ...(source.commit === undefined ? {} : { commit: source.commit }),
    ...(source.path === undefined ? {} : { path: source.path }),
    packages,
    rules,
    skipped: source.skipped,
  };
}
