/**
 * `keryx skills overlay install|update`: a team's whole set of project skills
 * and rules, installed from a directory or a repository and kept up to date
 * against the record in `.metaproject/project-skills/overlay.json`.
 *
 * Everything is read, gated and checked for containment before the first write.
 * The record is saved after each package and rule, so it never claims a file
 * that was not written, and a run that stopped half way can be run again.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { removeContained, rmdirIfEmptyContained, writeContained } from "../lib/contained-write";
import { pathExists, toPosix, withFileLock } from "../lib/fs";
import { BUNDLED_GDSKILLS } from "./catalog";
import {
  loadOverlayRecord,
  OVERLAY_RECORD_PATH,
  OverlayRecordError,
  overlayFileHash,
  type OverlayPackageRecord,
  type OverlayRecord,
  type OverlayRuleRecord,
} from "./copy-state";
import { fileInTheWay, gateRowParts, gateText, plannedSkillText, taskTypesOption, versionOption, type ImportSecurity } from "./import-skills";
import { projectRuleEntry } from "./import-rules";
import { decideUnit, type UnitAction, type UnitDecision } from "./overlay-decide";
import { OverlayError } from "./overlay-error";
import {
  overlaySourceId,
  readOverlaySource,
  type OverlaySource,
  type SkippedSource,
  type SourcePackage,
  type SourceRule,
  type WithheldSource,
} from "./overlay-source";
import { PROJECT_RULES_DIR, projectRulePathFor, readProjectRuleRegistry, sha256Hex, updateProjectRuleRegistry } from "./project-rules";
import {
  assertProjectWritesContained,
  PROJECT_SKILLS_CATALOG_PATH,
  PROJECT_SKILLS_DIR,
  PROJECT_SKILLS_MANIFEST_PATH,
  projectSkillKey,
  projectSkillPackagePath,
  registerProjectSkill,
  unregisterProjectSkill,
  withInstalledHash,
} from "./project-skills";

export { OverlayError } from "./overlay-error";

export type SyncOverlayOptions = {
  projectRoot: string;
  command: "install" | "update";
  /** Required to install; an update without it reads the recorded source. */
  from?: string | undefined;
  ref?: string | undefined;
  path?: string | undefined;
  dryRun?: boolean | undefined;
  /** Replace edited and local packages and rules. */
  force?: boolean | undefined;
  allowFlagged?: boolean | undefined;
  tempRoot?: string | undefined;
};

export type OverlayRowStatus =
  | "installed"
  | "would-install"
  | "updated"
  | "would-update"
  | "removed"
  | "would-remove"
  | "unchanged"
  | "adopted"
  | "modified"
  | "orphaned"
  | "local"
  | "refused"
  | "would-refuse"
  | "skipped";

type RowOutcome = { status: OverlayRowStatus; reason?: string; security?: ImportSecurity };
export type OverlayPackageRow = { module: string; name: string; path: string } & RowOutcome;
export type OverlayRuleRow = { ref: string; path: string } & RowOutcome;

export type OverlayResult = {
  schemaVersion: 1;
  outcome: "ok" | "refused";
  command: "install" | "update";
  dryRun: boolean;
  force: boolean;
  source: string;
  ref?: string;
  commit?: string;
  path?: string;
  packages: OverlayPackageRow[];
  rules: OverlayRuleRow[];
  skipped: SkippedSource[];
};

const LOCK_PATH = ".metaproject/data/gdskills/overlay.lock";
const VERIFICATION_FILE = "verification.md";
const CHANGELOG_FILE = "skill-changelog.md";
const BUNDLED_NAMES = new Set(BUNDLED_GDSKILLS.map((entry) => entry.name));

/** A file as it would be written. */
type Planned = { content: string; hash: string };

/** What the source has for one unit: files to install, a reason it is left as it is, or nothing. */
type SourceSide =
  | { state: "present"; files: Map<string, Planned>; security?: ImportSecurity; reason?: string }
  | { state: "withheld"; status: "refused" | "skipped"; reason: string; security?: ImportSecurity }
  | { state: "absent" };

type PackageUnit = {
  module: string;
  name: string;
  source: SourceSide;
  item?: SourcePackage;
  optional: Set<string>;
  recorded?: OverlayPackageRecord;
};

type RuleUnit = { path: string; ref: string; source: SourceSide; item?: SourceRule; recorded?: OverlayRuleRecord };

export async function syncOverlay(options: SyncOverlayOptions): Promise<OverlayResult> {
  const { projectRoot } = options;
  await requireMetaproject(projectRoot);
  const request = sourceRequest(options, await recordOrRefuse(projectRoot));
  const source = await readOverlaySource({ projectRoot, ...request, tempRoot: options.tempRoot });
  if (source.packages.length + source.rules.length + source.withheld.length === 0) {
    throw new OverlayError("nothing to install: the source has no skill packages and no rules in either layout.", 2);
  }

  // Decided from the record and the disk as they are under the lock, so two runs cannot interleave.
  const decideAndApply = async (): Promise<OverlayResult> => {
    const record = await recordOrRefuse(projectRoot);
    if (JSON.stringify(sourceRequest(options, record)) !== JSON.stringify(request)) {
      throw new OverlayError("the installed overlay changed while the source was read; run the command again.", 2);
    }
    const units = await planUnits(options, source, record);
    await refuseUnwritable(projectRoot, units);
    return apply(options, source, units, record);
  };
  if (options.dryRun === true) return decideAndApply();
  // A sibling name: the lock itself is a directory while another run holds it.
  await refuseUncontained(projectRoot, [`${LOCK_PATH}.probe`]);
  return withFileLock(path.join(projectRoot, LOCK_PATH), decideAndApply);
}

async function refuseUncontained(projectRoot: string, targets: string[]): Promise<void> {
  try {
    await assertProjectWritesContained(projectRoot, targets);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new OverlayError(`${reason}. Nothing was written.`, 1, { cause: error });
  }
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
  if (command === "install") {
    if (from === undefined) throw new OverlayError("install needs --from <dir|git-url>.");
    const elsewhere =
      record !== undefined && (overlaySourceId(projectRoot, from) !== record.source || options.path !== record.path);
    if (elsewhere) {
      throw new OverlayError(
        `an overlay from another source is installed (${record.source}${record.path === undefined ? "" : `, path ${record.path}`}). ` +
          "To move to this one run `keryx skills overlay update --from <source>`.",
      );
    }
    return { from, ref, path: options.path };
  }
  if (record === undefined) {
    throw new OverlayError("no overlay is installed; run `keryx skills overlay install --from <dir|git-url>`.");
  }
  // The recorded ref and path belong to the recorded source, not to another one.
  const same = from === undefined || overlaySourceId(projectRoot, from) === record.source;
  return {
    from: from ?? record.source,
    ref: ref ?? (same ? record.ref : undefined),
    path: options.path ?? (same ? record.path : undefined),
  };
}

type Units = { packages: PackageUnit[]; rules: RuleUnit[] };

async function planUnits(options: SyncOverlayOptions, source: OverlaySource, record: OverlayRecord | undefined): Promise<Units> {
  const packages = new Map<string, PackageUnit>();
  for (const item of source.packages) {
    const optional = new Set<string>();
    const planned = await planPackage(options, item, optional);
    packages.set(projectSkillKey(item), { module: item.module, name: item.name, item, optional, source: planned });
  }
  for (const recorded of record?.packages ?? []) {
    const key = projectSkillKey(recorded);
    const unit = packages.get(key);
    if (unit !== undefined) unit.recorded = recorded;
    else {
      packages.set(key, {
        module: recorded.module,
        name: recorded.name,
        recorded,
        optional: new Set(),
        source: unreadInSource(source.withheld, recorded),
      });
    }
  }

  const rules = new Map<string, RuleUnit>();
  for (const item of source.rules) {
    const target = projectRulePathFor(item.ref);
    rules.set(target, { path: target, ref: item.ref, item, source: await planRule(options, item) });
  }
  for (const recorded of record?.rules ?? []) {
    const unit = rules.get(recorded.path);
    if (unit !== undefined) unit.recorded = recorded;
    else {
      const ref = recorded.path.slice(PROJECT_RULES_DIR.length + 1);
      const unread = source.withheld.some((entry) => entry.kind === "rule" && entry.ref === ref);
      rules.set(recorded.path, {
        path: recorded.path,
        ref,
        recorded,
        source: unread ? { state: "withheld", status: "skipped", reason: "the source's file is not read" } : { state: "absent" },
      });
    }
  }
  return {
    packages: [...packages.values()].sort((a, b) => projectSkillKey(a).localeCompare(projectSkillKey(b))),
    rules: [...rules.values()].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

function unreadInSource(withheld: readonly WithheldSource[], recorded: OverlayPackageRecord): SourceSide {
  const unread = withheld.some(
    (entry) =>
      entry.kind === "package" && entry.name === recorded.name && (entry.module === undefined || entry.module === recorded.module),
  );
  return unread ? { state: "withheld", status: "skipped", reason: "the source's SKILL.md is not read" } : { state: "absent" };
}

/** A package as it would be written, every file through the gate; one refusal withholds all of it. */
async function planPackage(options: SyncOverlayOptions, item: SourcePackage, optional: Set<string>): Promise<SourceSide> {
  if (BUNDLED_NAMES.has(item.name)) {
    return { state: "withheld", status: "refused", reason: "the name of a bundled keryx skill; rename it in the source" };
  }
  const root = projectSkillPackagePath(item.module, item.name);
  const files = new Map<string, Planned>();
  let note: Pick<RowOutcome, "reason" | "security"> = {};
  for (const [file, content] of item.files) {
    const text = file === "SKILL.md" ? plannedSkillText(content, item) : content;
    const verdict = await gateText(options.projectRoot, text, `${root}/${file}`, options.allowFlagged === true);
    if (verdict.kind !== "write") {
      return {
        state: "withheld",
        status: "refused",
        reason: `${file}: ${verdict.reason}`,
        ...(verdict.kind === "refuse" ? { security: verdict.security } : {}),
      };
    }
    const written = file === "SKILL.md" ? withInstalledHash(verdict.content) : verdict.content;
    files.set(file, { content: written, hash: overlayFileHash(file, written) });
    const parts = gateRowParts(verdict, options.dryRun === true);
    if (parts.reason !== undefined && note.reason === undefined) {
      note = { reason: `${file}: ${parts.reason}`, ...(parts.security ? { security: parts.security } : {}) };
    }
  }
  if (!files.has(CHANGELOG_FILE)) {
    // `keryx skills verify` and `learn` need one.
    const content = changelogFor(item);
    files.set(CHANGELOG_FILE, { content, hash: overlayFileHash(CHANGELOG_FILE, content) });
    optional.add(CHANGELOG_FILE);
  }
  return { state: "present", files, ...note };
}

/** Undated, so the same source gives the same bytes. */
function changelogFor(item: SourcePackage): string {
  return `# ${item.name} Skill Changelog

Version: 0.1.0

- Source: installed by \`keryx skills overlay\`.
- Module: \`${item.module}\`.
- Target: \`${item.name}\`.
`;
}

async function planRule(options: SyncOverlayOptions, item: SourceRule): Promise<SourceSide> {
  const target = projectRulePathFor(item.ref);
  const verdict = await gateText(options.projectRoot, item.content, target, options.allowFlagged === true);
  if (verdict.kind !== "write") {
    return {
      state: "withheld",
      status: "refused",
      reason: verdict.reason,
      ...(verdict.kind === "refuse" ? { security: verdict.security } : {}),
    };
  }
  const parts = gateRowParts(verdict, options.dryRun === true);
  return {
    state: "present",
    files: new Map([[target, { content: verdict.content, hash: overlayFileHash(target, verdict.content) }]]),
    ...(parts.reason !== undefined ? { reason: parts.reason } : {}),
    ...(parts.security ? { security: parts.security } : {}),
  };
}

const packageFiles = (unit: PackageUnit): string[] => [
  ...new Set([
    ...Object.keys(unit.recorded?.files ?? {}),
    ...(unit.source.state === "present" ? unit.source.files.keys() : []),
  ]),
];

/** Refuse the whole run when any destination cannot be written inside the project. */
async function refuseUnwritable(projectRoot: string, units: Units): Promise<void> {
  const targets = [
    ...units.packages.flatMap((unit) => packageFiles(unit).map((file) => `${projectSkillPackagePath(unit.module, unit.name)}/${file}`)),
    ...units.rules.map((unit) => unit.path),
    OVERLAY_RECORD_PATH,
    PROJECT_SKILLS_MANIFEST_PATH,
    PROJECT_SKILLS_CATALOG_PATH,
  ];
  await refuseUncontained(projectRoot, targets);
  for (const target of targets) {
    const blocker = await fileInTheWay(projectRoot, target);
    if (blocker !== undefined) {
      throw new OverlayError(`${blocker} is a file, not a directory. Nothing was written.`);
    }
  }
}

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new OverlayError(`cannot read ${file}`, 2, { cause: error });
  }
}

/** The record being built, saved after each unit that changes it. */
type RecordWriter = {
  packages: Map<string, OverlayPackageRecord>;
  rules: Map<string, OverlayRuleRecord>;
  save: () => Promise<void>;
};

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
  units: Units,
  record: OverlayRecord | undefined,
): Promise<OverlayResult> {
  const writer = recordWriter(options, source, record);
  const packages: OverlayPackageRow[] = [];
  for (const unit of units.packages) {
    packages.push(await applyPackage(options, unit, writer));
    await writer.save();
  }
  const rules: OverlayRuleRow[] = [];
  for (const unit of units.rules) {
    rules.push(await applyRule(options, unit, writer));
    await writer.save();
  }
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

const STATUS: Record<UnitAction, { done: OverlayRowStatus; dry: OverlayRowStatus; reason?: string }> = {
  install: { done: "installed", dry: "would-install" },
  update: { done: "updated", dry: "would-update" },
  remove: { done: "removed", dry: "would-remove" },
  forget: { done: "removed", dry: "would-remove", reason: "already deleted from the project" },
  unchanged: { done: "unchanged", dry: "unchanged" },
  adopt: { done: "adopted", dry: "adopted" },
  modified: { done: "modified", dry: "modified", reason: "edited in the project and kept; --force replaces it" },
  orphaned: { done: "orphaned", dry: "orphaned", reason: "the source no longer has it; kept because it was edited" },
  local: { done: "local", dry: "local", reason: "not installed by the overlay, and different; --force replaces it" },
};

function rowFor(options: SyncOverlayOptions, decision: UnitDecision, side: SourceSide): RowOutcome {
  const entry = STATUS[decision.action];
  const note = side.state === "present" ? side : undefined;
  const reason = decision.replaced ? "replaced local changes (--force)" : (entry.reason ?? note?.reason);
  return {
    status: options.dryRun === true ? entry.dry : entry.done,
    ...(reason === undefined ? {} : { reason }),
    ...(note?.security === undefined ? {} : { security: note.security }),
  };
}

function withheldRow(options: SyncOverlayOptions, side: Extract<SourceSide, { state: "withheld" }>): RowOutcome {
  return {
    status: side.status === "refused" && options.dryRun === true ? "would-refuse" : side.status,
    reason: side.reason,
    ...(side.security === undefined ? {} : { security: side.security }),
  };
}

async function hashesOnDisk(projectRoot: string, files: readonly string[], at: (file: string) => string): Promise<Map<string, string>> {
  const disk = new Map<string, string>();
  for (const file of files) {
    const content = await readIfPresent(path.join(projectRoot, at(file)));
    if (content !== undefined) disk.set(file, overlayFileHash(file, content));
  }
  return disk;
}

const desiredHashes = (side: SourceSide): Map<string, string> | undefined =>
  side.state === "present" ? new Map([...side.files].map(([file, planned]) => [file, planned.hash])) : undefined;

async function applyPackage(options: SyncOverlayOptions, unit: PackageUnit, writer: RecordWriter): Promise<OverlayPackageRow> {
  const { projectRoot } = options;
  const root = projectSkillPackagePath(unit.module, unit.name);
  const base = { module: unit.module, name: unit.name, path: root };
  if (unit.source.state === "withheld") return { ...base, ...withheldRow(options, unit.source) };

  const at = (file: string): string => `${root}/${file}`;
  const decision = decideUnit({
    recorded: unit.recorded?.files,
    desired: desiredHashes(unit.source),
    disk: await hashesOnDisk(projectRoot, packageFiles(unit), at),
    force: options.force === true,
    ignored: new Set([VERIFICATION_FILE]),
    optional: unit.optional,
  });
  const row = { ...base, ...rowFor(options, decision, unit.source) };
  if (options.dryRun === true) return row;

  if (unit.source.state === "present") {
    // SKILL.md last: until it is there the package is not a skill.
    const writes = [...decision.writes].sort((a, b) => Number(a === "SKILL.md") - Number(b === "SKILL.md"));
    for (const file of writes) await writeContained(projectRoot, at(file), unit.source.files.get(file)?.content ?? "");
  }
  for (const file of decision.deletes) await removeContained(projectRoot, at(file));
  await removeEmptied(projectRoot, decision.deletes.map(at), PROJECT_SKILLS_DIR);

  if (unit.source.state === "present" && decision.record !== undefined && decision.action !== "modified") {
    await registerPackage(projectRoot, unit, root, decision.writes.length > 0);
  }
  if ((decision.action === "remove" || decision.action === "forget") && !(await pathExists(path.join(projectRoot, at("SKILL.md"))))) {
    await unregisterProjectSkill(projectRoot, root);
  }
  const key = projectSkillKey(unit);
  if (decision.record === undefined) writer.packages.delete(key);
  else writer.packages.set(key, { module: unit.module, name: unit.name, files: sorted(decision.record) });
  return row;
}

const sorted = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));

/** Put the package in the registry and the catalog, when it was written or is not there. */
async function registerPackage(projectRoot: string, unit: PackageUnit, root: string, written: boolean): Promise<void> {
  if (!written) {
    const manifest = await readIfPresent(path.join(projectRoot, PROJECT_SKILLS_MANIFEST_PATH));
    const registry = (
      JSON.parse(manifest ?? "{}") as { modules?: { gdskills?: { projectSkillRegistry?: { path: string }[] } } }
    ).modules?.gdskills?.projectSkillRegistry;
    if (registry?.some((entry) => entry.path === root) === true) return;
  }
  const skill = unit.item?.files.get("SKILL.md") ?? "";
  await registerProjectSkill(projectRoot, {
    kind: "skill",
    module: unit.module,
    name: unit.name,
    target: unit.name,
    path: root,
    version: versionOption(skill).version ?? "0.1.0",
    status: "active",
    ...taskTypesOption(skill),
    updatedAt: new Date().toISOString(),
  });
}

/** Remove the directories the deleted `files` leave empty, below `stop`. */
async function removeEmptied(projectRoot: string, files: readonly string[], stop: string): Promise<void> {
  for (const file of files) {
    let directory = path.posix.dirname(toPosix(file));
    while (directory.startsWith(`${stop}/`) && (await rmdirIfEmptyContained(projectRoot, directory))) {
      directory = path.posix.dirname(directory);
    }
  }
}

async function applyRule(options: SyncOverlayOptions, unit: RuleUnit, writer: RecordWriter): Promise<OverlayRuleRow> {
  const { projectRoot } = options;
  const base = { ref: unit.ref, path: unit.path };
  if (unit.source.state === "withheld") return { ...base, ...withheldRow(options, unit.source) };

  const decision = decideUnit({
    recorded: unit.recorded === undefined ? undefined : { [unit.path]: unit.recorded.hash },
    desired: desiredHashes(unit.source),
    disk: await hashesOnDisk(projectRoot, [unit.path], (file) => file),
    force: options.force === true,
    ignored: new Set(),
    optional: new Set(),
  });
  const row = { ...base, ...rowFor(options, decision, unit.source) };
  if (options.dryRun === true) return row;

  const planned = unit.source.state === "present" ? unit.source.files.get(unit.path) : undefined;
  if (planned !== undefined && decision.writes.length > 0) await writeContained(projectRoot, unit.path, planned.content);
  for (const file of decision.deletes) await removeContained(projectRoot, file);
  await removeEmptied(projectRoot, decision.deletes, PROJECT_RULES_DIR);

  const registered = (await readProjectRuleRegistry(projectRoot)).some((entry) => entry.ref === unit.ref);
  const kept = decision.action === "modified" || decision.action === "orphaned" || decision.action === "local";
  if (planned !== undefined && unit.item !== undefined && !kept && (decision.writes.length > 0 || !registered)) {
    const { ref, content, origin } = unit.item;
    const entry = projectRuleEntry({ ref, content, writtenText: planned.content, origin, originSha256: sha256Hex(content) }, "copy");
    await updateProjectRuleRegistry(projectRoot, { upsert: [entry] });
  }
  if ((decision.action === "remove" || decision.action === "forget") && registered) {
    await updateProjectRuleRegistry(projectRoot, { remove: [unit.ref] });
  }

  const hash = decision.record?.[unit.path];
  if (hash === undefined) writer.rules.delete(unit.path);
  else writer.rules.set(unit.path, { path: unit.path, hash });
  return row;
}
