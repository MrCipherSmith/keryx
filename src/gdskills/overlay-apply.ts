/**
 * The disk half of `keryx skills overlay`: what is installed now, the decision
 * for every unit, the check that all of it can be written, and the writes.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { removeContained, renameContained, rmdirIfEmptyContained, writeContained } from "../lib/contained-write";
import { OVERLAY_RECORD_PATH, overlayFileHash, sourceTextHash, type OverlayPackageRecord, type OverlayRuleRecord } from "./copy-state";
import { projectRuleEntry } from "./import-rules";
import { fileInTheWay, taskTypesOption, versionOption } from "./import-skills";
import { collide, decideUnit, type FileHashes, type UnitAction, type UnitDecision } from "./overlay-decide";
import { OverlayError } from "./overlay-error";
import type { PackageUnit, RuleUnit, SourceSide, Units } from "./overlay-plan";
import type { OverlayPackageRow, OverlayRowStatus, OverlayRuleRow, RowOutcome, SyncOverlayOptions } from "./overlay-types";
import { PROJECT_RULES_DIR, readProjectRuleRegistry, sha256Hex, updateProjectRuleRegistry } from "./project-rules";
import {
  assertProjectWritesContained,
  DEFAULT_SKILL_VERSION,
  importHeaderValue,
  isSameOrigin,
  PROJECT_SKILLS_CATALOG_PATH,
  PROJECT_SKILLS_DIR,
  PROJECT_SKILLS_MANIFEST_PATH,
  projectSkillKey,
  projectSkillPackagePath,
  readProjectSkillRegistry,
  registerProjectSkill,
  unregisterProjectSkill,
} from "./project-skills";

/** The record being built, saved after each unit that changes it. */
export type RecordWriter = {
  packages: Map<string, OverlayPackageRecord>;
  rules: Map<string, OverlayRuleRecord>;
  /** Writes nothing while there is no record and nothing to put in one, unless `evenEmpty`. */
  save: (evenEmpty?: boolean) => Promise<void>;
};

/** A unit with what to do about it; no `plan` when the source's side of it is withheld. Paths are the unit's own. */
type Decided<Unit> = { unit: Unit; plan?: { decision: UnitDecision; renames: ReadonlyMap<string, string> } };
export type DecidedUnits = { packages: Decided<PackageUnit>[]; rules: Decided<RuleUnit>[] };

const packageRoot = (unit: PackageUnit): string => projectSkillPackagePath(unit.module, unit.name);

/** Refuse the whole run when any of `targets` leaves the project. */
export async function refuseUncontained(projectRoot: string, targets: readonly string[]): Promise<void> {
  const probes = await Promise.all(
    targets.map(async (target) => {
      const info = await lstat(path.join(projectRoot, target)).catch(() => undefined);
      // A directory in a file's place is inside the project all the same; `refuseBlocked` judges it.
      return info?.isDirectory() === true ? `${target}/file` : target;
    }),
  );
  try {
    await assertProjectWritesContained(projectRoot, probes);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new OverlayError(`${reason}. Nothing was written.`, 1, { cause: error });
  }
}

/** The file's text; nothing when no file is there. */
export async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return undefined;
    throw new OverlayError(`cannot read ${file}`, 2, { cause: error });
  }
}

const folded = (file: string): string => file.normalize("NFC").toLowerCase();

/** The one of `wanted` that names the same file on disk as `recorded` in another case, on a filesystem that ignores it. */
export async function respelling(projectRoot: string, recorded: string, wanted: readonly string[]): Promise<string | undefined> {
  const candidate = wanted.find((file) => file !== recorded && folded(file) === folded(recorded));
  if (candidate === undefined) return undefined;
  const [before, after] = await Promise.all(
    [recorded, candidate].map((file) => lstat(path.join(projectRoot, file)).catch(() => undefined)),
  );
  return before !== undefined && before.dev === after?.dev && before.ino === after.ino ? candidate : undefined;
}

/** Check that every destination stays in the project, then decide each unit from the disk as it is. */
export async function decideUnits(options: SyncOverlayOptions, units: Units): Promise<DecidedUnits> {
  const { projectRoot } = options;
  const files = (recorded: readonly string[], side: SourceSide): string[] => [
    ...new Set([...recorded, ...(side.state === "present" ? side.files.keys() : [])]),
  ];
  await refuseUncontained(projectRoot, [
    ...units.packages.flatMap((unit) =>
      files(Object.keys(unit.recorded?.files ?? {}), unit.source).map((file) => `${packageRoot(unit)}/${file}`),
    ),
    ...units.rules.flatMap((unit) => files([unit.path, ...(unit.recorded === undefined ? [] : [unit.recorded.path])], unit.source)),
    OVERLAY_RECORD_PATH,
    PROJECT_SKILLS_MANIFEST_PATH,
    PROJECT_SKILLS_CATALOG_PATH,
  ]);

  const decided: DecidedUnits = { packages: [], rules: [] };
  for (const unit of units.packages) {
    const recorded = unit.recorded === undefined ? undefined : new Map(Object.entries(unit.recorded.files));
    const encoded = new Map(Object.entries(unit.recorded?.encoded ?? {}));
    decided.packages.push(await decide(options, { unit, root: `${packageRoot(unit)}/`, recorded, encoded, optional: unit.optional }));
  }
  for (const unit of units.rules) {
    const recorded = unit.recorded === undefined ? undefined : new Map([[unit.recorded.path, unit.recorded.hash]]);
    const encoded = new Map(unit.recorded?.encoded === undefined ? [] : [[unit.recorded.path, unit.recorded.encoded]]);
    decided.rules.push(await decide(options, { unit, root: "", recorded, encoded, optional: new Set() }));
  }
  await refuseBlocked(projectRoot, decided);
  return decided;
}

type Undecided<Unit> = {
  unit: Unit;
  root: string;
  recorded: FileHashes | undefined;
  /** The record's `encoded` of the unit. */
  encoded: FileHashes;
  optional: Set<string>;
};

async function decide<Unit extends { source: SourceSide }>(
  options: SyncOverlayOptions,
  { unit, root, recorded, encoded, optional }: Undecided<Unit>,
): Promise<Decided<Unit>> {
  if (unit.source.state === "withheld") return { unit };
  const { projectRoot } = options;
  const planned = unit.source.state === "present" ? unit.source.files : undefined;
  const desired = planned && new Map([...planned].map(([file, { hash }]) => [file, hash]));

  const renames = new Map<string, string>();
  const added = [...(desired?.keys() ?? [])].filter((file) => recorded?.has(file) !== true);
  for (const file of recorded?.keys() ?? []) {
    if (desired === undefined || desired.has(file)) continue;
    const now = await respelling(path.join(projectRoot, root), file, added);
    if (now !== undefined) renames.set(file, now);
  }
  const known = recorded && new Map([...recorded].map(([file, hash]) => [renames.get(file) ?? file, hash]));
  const before = new Map([...(recorded ?? [])].map(([file, hash]) => [renames.get(file) ?? file, encoded.get(file) ?? hash]));

  const disk = new Map<string, string>();
  const outdated = new Set<string>();
  for (const file of new Set([...(known?.keys() ?? []), ...(desired?.keys() ?? [])])) {
    const content = await readIfPresent(path.join(projectRoot, root, file));
    if (content === undefined) continue;
    disk.set(file, overlayFileHash(file, content));
    const next = planned?.get(file);
    if (next === undefined || !before.has(file)) continue;
    const reencoded = before.get(file) !== next.textHash && sourceTextHash(file, content) !== next.textHash;
    if (reencoded || hasMovedOrigin(content, next.content)) outdated.add(file);
  }
  const decision = decideUnit({ recorded: known, desired, disk, force: options.force === true, optional, outdated });
  if (KEPT.has(decision.action)) return { unit, plan: { decision: { ...decision, record: recorded }, renames: new Map() } };
  const action = decision.action === "unchanged" && renames.size > 0 ? "update" : decision.action;
  return { unit, plan: { decision: { ...decision, action }, renames } };
}

/**
 * Whether the origin lines of an installed SKILL.md no longer say what the
 * source is. The hashes leave the header out, so they do not show it; in any
 * other file the same hash means the same lines. A copy without an Origin,
 * adopted as it was, has none to correct.
 */
function hasMovedOrigin(installed: string, planned: string): boolean {
  const origin = importHeaderValue(installed, "Origin");
  if (origin === undefined) return false;
  const sameHash = importHeaderValue(installed, "Origin Hash") === importHeaderValue(planned, "Origin Hash");
  return !sameHash || !isSameOrigin(origin, importHeaderValue(planned, "Origin") ?? "");
}

const KEPT: ReadonlySet<UnitAction> = new Set(["modified", "orphaned", "local"]);

/** Refuse the whole run when something this run would not itself remove stands where a file has to go. */
async function refuseBlocked(projectRoot: string, { packages, rules }: DecidedUnits): Promise<void> {
  const plans = [
    ...packages.map(({ unit, plan }) => ({ root: `${packageRoot(unit)}/`, plan })),
    ...rules.map(({ plan }) => ({ root: "", plan })),
  ];
  const at = (pick: (decision: UnitDecision) => string[]): string[] =>
    plans.flatMap(({ root, plan }) => (plan === undefined ? [] : pick(plan.decision).map((file) => `${root}${file}`)));
  const removed = new Set(at((decision) => decision.deletes));
  const own = [OVERLAY_RECORD_PATH, PROJECT_SKILLS_MANIFEST_PATH, PROJECT_SKILLS_CATALOG_PATH];
  for (const target of [...at((decision) => decision.writes), ...own]) {
    const blocker = await fileInTheWay(projectRoot, target);
    if (blocker !== undefined && !removed.has(blocker)) {
      throw new OverlayError(`${blocker} is a file, not a directory. Nothing was written.`);
    }
    const inside = (await contentsOf(projectRoot, target)).find((file) => !removed.has(file));
    if (inside !== undefined) throw new OverlayError(`${target} is a directory, not a file. Nothing was written.`);
  }
}

/** Every file below the directory at `target` and every empty directory, itself included; nothing when it is no directory. */
async function contentsOf(projectRoot: string, target: string): Promise<string[]> {
  const info = await lstat(path.join(projectRoot, target)).catch(() => undefined);
  if (info?.isDirectory() !== true) return [];
  const entries = await readdir(path.join(projectRoot, target), { withFileTypes: true });
  if (entries.length === 0) return [target];
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? contentsOf(projectRoot, `${target}/${entry.name}`) : [`${target}/${entry.name}`])),
  );
  return nested.flat();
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

function rowFor(options: SyncOverlayOptions, side: SourceSide, decision: UnitDecision | undefined): RowOutcome {
  const dryRun = options.dryRun === true;
  const security = side.state !== "absent" && side.security !== undefined ? { security: side.security } : {};
  if (side.state === "withheld" || decision === undefined) {
    const { status, reason } = side.state === "withheld" ? side : { status: "skipped" as const, reason: "not decided" };
    return { status: status === "refused" && dryRun ? "would-refuse" : status, reason, ...security };
  }
  const entry = STATUS[decision.action];
  const gateNote = side.state === "present" ? side.reason : undefined;
  const reasons = KEPT.has(decision.action)
    ? [entry.reason]
    : [decision.replaced ? "replaced local changes (--force)" : entry.reason, gateNote];
  const reason = reasons.filter((part) => part !== undefined).join("; ");
  return { status: dryRun ? entry.dry : entry.done, ...(reason === "" ? {} : { reason }), ...security };
}

/** Bring one unit's files to its decision. A stopped run is finished by the next: the record is saved only after this. */
async function writeUnit(
  projectRoot: string,
  { decision, renames }: { decision: UnitDecision; renames: ReadonlyMap<string, string> },
  { side, root, stop }: { side: SourceSide; root: string; stop: string },
): Promise<void> {
  const remove = async (files: readonly string[]): Promise<void> => {
    for (const file of files) await removeContained(projectRoot, `${root}${file}`);
    await removeEmptied(projectRoot, files.map((file) => `${root}${file}`), stop);
  };
  for (const [from, to] of renames) await renameContained(projectRoot, `${root}${from}`, `${root}${to}`);
  const inTheWay = decision.deletes.filter((file) => decision.writes.some((other) => collide(file, other)));
  await remove(inTheWay);
  if (side.state === "present") {
    // SKILL.md last: until it is there the package is not a skill.
    const writes = [...decision.writes].sort((a, b) => Number(a === "SKILL.md") - Number(b === "SKILL.md"));
    for (const file of writes) await writeContained(projectRoot, `${root}${file}`, side.files.get(file)?.content ?? "");
  }
  await remove(decision.deletes.filter((file) => !inTheWay.includes(file)));
}

/** Remove the directories the deleted `files` leave empty, below `stop`. */
async function removeEmptied(projectRoot: string, files: readonly string[], stop: string): Promise<void> {
  for (const file of files) {
    let directory = path.posix.dirname(file);
    while (directory.startsWith(`${stop}/`) && (await rmdirIfEmptyContained(projectRoot, directory))) {
      directory = path.posix.dirname(directory);
    }
  }
}

const isRemoval = (action: UnitAction): boolean => action === "remove" || action === "forget";

export async function applyPackage(
  options: SyncOverlayOptions,
  { unit, plan }: Decided<PackageUnit>,
  writer: RecordWriter,
): Promise<OverlayPackageRow> {
  const { projectRoot } = options;
  const root = packageRoot(unit);
  const row = { module: unit.module, name: unit.name, path: root, ...rowFor(options, unit.source, plan?.decision) };
  if (options.dryRun === true || plan === undefined || KEPT.has(plan.decision.action)) return row;

  const { decision } = plan;
  await writeUnit(projectRoot, plan, { side: unit.source, root: `${root}/`, stop: PROJECT_SKILLS_DIR });
  if (unit.source.state === "present") {
    const skill = unit.source.files.get("SKILL.md")?.content ?? "";
    await registerPackage(projectRoot, { unit, root, skill, written: decision.writes.length > 0 });
  }
  // Its SKILL.md is gone: an edited one would have kept the package.
  if (isRemoval(decision.action)) await unregisterProjectSkill(projectRoot, root);
  const key = projectSkillKey(unit);
  if (decision.record === undefined) writer.packages.delete(key);
  else writer.packages.set(key, { module: unit.module, name: unit.name, ...recordedFiles(unit.source, decision.record) });
  return row;
}

/** What the record's `encoded` says of `file`: the hash of the source's text when line ends or a BOM set it apart. */
function encodedOf(side: SourceSide, file: string): string | undefined {
  const planned = side.state === "present" ? side.files.get(file) : undefined;
  return planned?.textHash === planned?.hash ? undefined : planned?.textHash;
}

function recordedFiles(side: SourceSide, files: FileHashes): Pick<OverlayPackageRecord, "files" | "encoded"> {
  const encoded = new Map<string, string>();
  for (const file of files.keys()) {
    const hash = encodedOf(side, file);
    if (hash !== undefined) encoded.set(file, hash);
  }
  return { files: sorted(files), ...(encoded.size === 0 ? {} : { encoded: sorted(encoded) }) };
}

const sorted = (files: FileHashes): Record<string, string> =>
  Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)));

/** Put the package in the registry and the catalog, when it was written or is not there. `skill` is the text as written. */
async function registerPackage(
  projectRoot: string,
  { unit, root, skill, written }: { unit: PackageUnit; root: string; skill: string; written: boolean },
): Promise<void> {
  if (!written && (await readProjectSkillRegistry(projectRoot)).some((entry) => entry.path === root)) return;
  await registerProjectSkill(projectRoot, {
    kind: "skill",
    module: unit.module,
    name: unit.name,
    target: unit.name,
    path: root,
    version: versionOption(skill).version ?? DEFAULT_SKILL_VERSION,
    status: "active",
    ...taskTypesOption(skill),
    updatedAt: new Date().toISOString(),
  });
}

/** The rules, removals first: one may stand where another has to go. The rows keep the order of `units`. */
export async function applyRules(
  options: SyncOverlayOptions,
  units: readonly Decided<RuleUnit>[],
  writer: RecordWriter,
): Promise<OverlayRuleRow[]> {
  const rows = new Map<string, OverlayRuleRow>();
  const removes = ({ plan }: Decided<RuleUnit>): boolean => plan !== undefined && isRemoval(plan.decision.action);
  for (const decided of [...units.filter(removes), ...units.filter((entry) => !removes(entry))]) {
    rows.set(decided.unit.path, await applyRule(options, decided, writer));
    await writer.save();
  }
  return units.flatMap(({ unit }) => rows.get(unit.path) ?? []);
}

async function applyRule(options: SyncOverlayOptions, { unit, plan }: Decided<RuleUnit>, writer: RecordWriter): Promise<OverlayRuleRow> {
  const { projectRoot } = options;
  const row = { ref: unit.ref, path: unit.path, ...rowFor(options, unit.source, plan?.decision) };
  if (options.dryRun === true || plan === undefined || KEPT.has(plan.decision.action)) return row;

  const { decision, renames } = plan;
  await writeUnit(projectRoot, plan, { side: unit.source, root: "", stop: PROJECT_RULES_DIR });
  const registered = (await readProjectRuleRegistry(projectRoot)).find((entry) => entry.ref === unit.ref);
  const renamedRefs = [...renames.keys()].map((file) => file.slice(PROJECT_RULES_DIR.length + 1));
  const planned = unit.source.state === "present" ? unit.source.files.get(unit.path) : undefined;
  if (planned !== undefined && unit.item !== undefined) {
    const { ref, content, origin } = unit.item;
    const originSha256 = sha256Hex(content);
    const current = registered !== undefined && registered.originSha256 === originSha256 && isSameOrigin(registered.origin, origin);
    if (decision.writes.length > 0 || !current) {
      const entry = projectRuleEntry({ ref, gatedText: planned.content, origin, originSha256 }, "copy");
      await updateProjectRuleRegistry(projectRoot, { upsert: [entry], remove: renamedRefs });
    }
  }
  if (isRemoval(decision.action) && registered !== undefined) await updateProjectRuleRegistry(projectRoot, { remove: [unit.ref] });

  for (const file of renames.keys()) writer.rules.delete(file);
  const hash = decision.record?.get(unit.path);
  if (hash === undefined) writer.rules.delete(unit.path);
  else {
    const encoded = encodedOf(unit.source, unit.path);
    writer.rules.set(unit.path, { path: unit.path, hash, ...(encoded === undefined ? {} : { encoded }) });
  }
  return row;
}
