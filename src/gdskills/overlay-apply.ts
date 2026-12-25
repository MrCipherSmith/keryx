/**
 * The disk half of `keryx skills overlay`: what is installed now, the decision
 * for every unit, the check that all of it can be written, and the writes.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { removeContained, renameContained, rmdirIfEmptyContained, writeContained } from "../lib/contained-write";
import { OVERLAY_RECORD_PATH, overlayFileHash, type OverlayPackageRecord, type OverlayRuleRecord } from "./copy-state";
import { projectRuleEntry } from "./import-rules";
import { fileInTheWay, taskTypesOption, versionOption } from "./import-skills";
import { collide, decideUnit, type FileHashes, type UnitAction, type UnitDecision } from "./overlay-decide";
import { OverlayError } from "./overlay-error";
import { compareInstalled, movedRulePath, refOf, type PackageUnit, type RuleUnit, type SourceSide, type Units } from "./overlay-plan";
import type { OverlayPackageRow, OverlayRowStatus, OverlayRuleRow, RowOutcome, SyncOverlayOptions } from "./overlay-types";
import {
  PROJECT_RULES_DIR,
  projectRulePathFor,
  readProjectRuleRegistry,
  sha256Hex,
  updateProjectRuleRegistry,
  type ProjectRuleRegistryEntry,
} from "./project-rules";
import {
  assertProjectWritesContained,
  DEFAULT_SKILL_VERSION,
  isInSkillsCatalog,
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
import { preMoveRuleReferences } from "./rule-references";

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

export const folded = (file: string): string => file.normalize("NFC").toLowerCase();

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
    const sourceHashes = new Map(Object.entries(unit.recorded?.sourceHashes ?? {}));
    decided.packages.push(await decide(options, { unit, root: `${packageRoot(unit)}/`, recorded, sourceHashes, optional: unit.optional }));
  }
  const registry = await readProjectRuleRegistry(projectRoot);
  for (const unit of units.rules) {
    const { recorded, sourceHashes, left } = await recordedCopies(projectRoot, unit, registry);
    const older = await unrecordedOlderCopy(projectRoot, unit);
    if (older !== undefined) await refuseUncontained(projectRoot, [older]);
    decided.rules.push(await decide(options, { unit, root: "", recorded, sourceHashes, optional: new Set(), left, older }));
  }
  return decided;
}

/** The other refs the project may have a rule under: the one keryx moved it from, and the source's own spelling. */
const otherRefs = ({ ref, item }: RuleUnit): string[] => [...preMoveRuleReferences(ref), ...(item === undefined ? [] : [item.spelled])];

/** The project's own copy of a rule under one of its {@link otherRefs}, while nothing is recorded of the rule or at its place. */
async function unrecordedOlderCopy(projectRoot: string, unit: RuleUnit): Promise<string | undefined> {
  if (unit.recorded !== undefined) return undefined;
  const at = (file: string) => lstat(path.join(projectRoot, file)).catch(() => undefined);
  if ((await at(unit.path)) !== undefined) return undefined;
  for (const older of otherRefs(unit).map(projectRulePathFor)) {
    // A link or a directory is not moved: a relative link would name nothing at another depth.
    if ((await at(older))?.isFile() === true) return older;
  }
  return undefined;
}

type RecordedCopies = Pick<Undecided<RuleUnit>, "recorded" | "sourceHashes" | "left">;

/**
 * The copies of a rule that are the overlay's, by the path each is at. More
 * than the recorded one only for a rule recorded at a name keryx moved: the
 * copy is there, or `keryx update` moved it to the new place, or both, when an
 * older `overlay update` then wrote the old place again.
 */
async function recordedCopies(projectRoot: string, unit: RuleUnit, registry: readonly ProjectRuleRegistryEntry[]): Promise<RecordedCopies> {
  const { recorded, path: target } = unit;
  if (recorded === undefined) return { recorded: undefined, sourceHashes: new Map(), left: undefined };
  const at = (file: string): RecordedCopies => ({
    recorded: new Map([[file, recorded.hash]]),
    sourceHashes: new Map(recorded.sourceHash === undefined ? [] : [[file, recorded.sourceHash]]),
    left: undefined,
  });
  if (movedRulePath(recorded.path) !== target) return at(recorded.path);
  const [before, after] = await Promise.all([recorded.path, target].map((file) => readIfPresent(path.join(projectRoot, file))));
  if (before === undefined) return at(target);
  const old = { ...at(recorded.path), left: new Set([recorded.path]) };
  if (after === undefined || !isOverlayCopy({ unit, recorded, registry, text: after })) return old;
  return { ...old, recorded: new Map([[recorded.path, recorded.hash], [target, overlayFileHash(target, after)]]) };
}

/** Whether `text`, found at the new place of a moved rule, is an unedited copy the overlay left there and not the project's own. */
function isOverlayCopy(
  { unit, recorded, registry, text }: { unit: RuleUnit; recorded: OverlayRuleRecord; registry: readonly ProjectRuleRegistryEntry[]; text: string },
): boolean {
  if (overlayFileHash(unit.path, text) === recorded.hash) return true;
  const entry = registry.find(({ ref }) => ref === unit.ref);
  if (entry?.mode !== "copy" || entry.sha256 !== sha256Hex(text)) return false;
  const origins = [registry.find(({ ref }) => ref === refOf(recorded))?.origin, unit.item?.origin];
  return origins.some((origin) => origin !== undefined && isSameOrigin(origin, entry.origin));
}

type Undecided<Unit> = {
  unit: Unit;
  root: string;
  recorded: FileHashes | undefined;
  /** The source hashes the record keeps apart, of the files where they differ from `recorded`. */
  sourceHashes: FileHashes;
  optional: Set<string>;
  left?: ReadonlySet<string> | undefined;
  /** Where an unrecorded copy of the unit's one file is, when not at its place: it is judged as if it were there. */
  older?: string | undefined;
};

async function decide<Unit extends { source: SourceSide }>(
  options: SyncOverlayOptions,
  { unit, root, recorded, sourceHashes, optional, left, older }: Undecided<Unit>,
): Promise<Decided<Unit>> {
  if (unit.source.state === "withheld") return { unit };
  const { projectRoot } = options;
  const planned = unit.source.state === "present" ? unit.source.files : undefined;
  const desired = planned && new Map([...planned].map(([file, { hash }]) => [file, hash]));

  const renames = new Map<string, string>();
  const added = [...(desired?.keys() ?? [])].filter((file) => recorded?.has(file) !== true);
  for (const file of recorded?.keys() ?? []) {
    if (desired === undefined || desired.has(file)) continue;
    const renamedTo = await respelling(path.join(projectRoot, root), file, added);
    if (renamedTo !== undefined) renames.set(file, renamedTo);
  }
  if (older !== undefined) for (const file of added) renames.set(older, file);
  const known = recorded && new Map([...recorded].map(([file, hash]) => [renames.get(file) ?? file, hash]));
  const recordedSourceHashes = new Map(
    [...(recorded ?? [])].map(([file, hash]) => [renames.get(file) ?? file, sourceHashes.get(file) ?? hash]),
  );

  const installed = new Map<string, string>();
  for (const file of new Set([...(known?.keys() ?? []), ...(desired?.keys() ?? [])])) {
    const content = await readIfPresent(path.join(projectRoot, root, older ?? file));
    if (content !== undefined) installed.set(file, content);
  }
  const { disk, outdated } = compareInstalled({ installed, planned, recordedSourceHashes });
  const decision = decideUnit({ recorded: known, desired, disk, force: options.force === true, optional, outdated, left });
  if (KEPT.has(decision.action)) return { unit, plan: { decision: { ...decision, record: recorded }, renames: new Map() } };
  const action = decision.action === "unchanged" && renames.size > 0 ? "update" : decision.action;
  return { unit, plan: { decision: { ...decision, action }, renames } };
}

const KEPT: ReadonlySet<UnitAction> = new Set(["modified", "orphaned", "local"]);

/** Refuse the whole run when something this run would not itself remove stands where a file has to go. */
export async function refuseBlocked(projectRoot: string, { packages, rules }: DecidedUnits): Promise<void> {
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
  const own = decision.replaced ? "replaced local changes (--force)" : entry.reason;
  const reasons = KEPT.has(decision.action) ? [entry.reason] : [own, gateNote];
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

/** The hash of the source's text of `file` when line ends or a BOM set it apart from the file's own; the record then keeps both. */
function separateSourceHash(side: SourceSide, file: string): string | undefined {
  const planned = side.state === "present" ? side.files.get(file) : undefined;
  return planned?.sourceHash === planned?.hash ? undefined : planned?.sourceHash;
}

function recordedFiles(side: SourceSide, files: FileHashes): Pick<OverlayPackageRecord, "files" | "sourceHashes"> {
  const sourceHashes = new Map<string, string>();
  for (const file of files.keys()) {
    const hash = separateSourceHash(side, file);
    if (hash !== undefined) sourceHashes.set(file, hash);
  }
  return { files: sorted(files), ...(sourceHashes.size === 0 ? {} : { sourceHashes: sorted(sourceHashes) }) };
}

const sorted = (files: FileHashes): Record<string, string> =>
  Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)));

/**
 * Put the package in the registry and the catalog, when it was written or
 * either does not have it as it is: a run may have stopped between the files
 * and them. `skill` is the text as written.
 */
async function registerPackage(
  projectRoot: string,
  { unit, root, skill, written }: { unit: PackageUnit; root: string; skill: string; written: boolean },
): Promise<void> {
  const version = versionOption(skill).version ?? DEFAULT_SKILL_VERSION;
  const { taskTypes = [] } = taskTypesOption(skill);
  const known = (await readProjectSkillRegistry(projectRoot)).find((entry) => entry.path === root);
  const registered = known?.version === version && String(known.taskTypes ?? []) === String(taskTypes);
  if (!written && registered && (await isInSkillsCatalog(projectRoot, root))) return;
  await registerProjectSkill(projectRoot, {
    kind: "skill",
    module: unit.module,
    name: unit.name,
    target: unit.name,
    path: root,
    version,
    status: "active",
    ...(taskTypes.length === 0 ? {} : { taskTypes }),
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
  const at = await shownPath(projectRoot, { unit, decision: plan?.decision });
  const row = { ref: at.slice(PROJECT_RULES_DIR.length + 1), path: at, ...rowFor(options, unit.source, plan?.decision) };
  if (options.dryRun === true || plan === undefined || KEPT.has(plan.decision.action)) return row;

  const { decision } = plan;
  await writeUnit(projectRoot, plan, { side: unit.source, root: "", stop: PROJECT_RULES_DIR });
  await registerRule(projectRoot, { unit, decision });

  if (unit.recorded !== undefined) writer.rules.delete(unit.recorded.path);
  const hash = decision.record?.get(unit.path);
  if (hash === undefined) writer.rules.delete(unit.path);
  else {
    const sourceHash = separateSourceHash(unit.source, unit.path);
    writer.rules.set(unit.path, { path: unit.path, hash, ...(sourceHash === undefined ? {} : { sourceHash }) });
  }
  return row;
}

/** Where the copy a row speaks of is: at the old place of a moved rule while it is kept, or was removed, there. */
async function shownPath(projectRoot: string, { unit, decision }: { unit: RuleUnit; decision: UnitDecision | undefined }): Promise<string> {
  const { recorded, path: target } = unit;
  if (decision?.action === "local") return (await unrecordedOlderCopy(projectRoot, unit)) ?? target;
  if (recorded === undefined || movedRulePath(recorded.path) !== target) return target;
  if (decision !== undefined && isRemoval(decision.action)) {
    return decision.deletes.includes(target) || decision.deletes.length === 0 ? target : recorded.path;
  }
  if (decision !== undefined && !KEPT.has(decision.action)) return target;
  const [before, after] = await Promise.all([recorded.path, target].map((file) => readIfPresent(path.join(projectRoot, file))));
  if (before === undefined) return target;
  const unedited = overlayFileHash(recorded.path, before) === recorded.hash;
  // Of two copies, the edited one is what the run was kept from replacing.
  return decision !== undefined && after !== undefined && unedited ? target : recorded.path;
}

/** Bring the registry to what is on disk of the rule, also after a run that stopped before it got here. */
async function registerRule(projectRoot: string, { unit, decision }: { unit: RuleUnit; decision: UnitDecision }): Promise<void> {
  const registry = await readProjectRuleRegistry(projectRoot);
  const recordedRef = unit.recorded === undefined ? unit.ref : refOf(unit.recorded);
  const isRegistered = (ref: string): boolean => registry.some((entry) => entry.ref === ref);
  const isGone = async (ref: string): Promise<boolean> => (await readIfPresent(path.join(projectRoot, projectRulePathFor(ref)))) === undefined;
  const planned = unit.source.state === "present" ? unit.source.files.get(unit.path) : undefined;
  if (planned !== undefined && unit.item !== undefined) {
    const { ref, content, origin } = unit.item;
    const next = projectRuleEntry({ ref, gatedText: planned.content, origin, originSha256: sha256Hex(content) }, "copy");
    const former = recordedRef !== ref && isRegistered(recordedRef) ? [recordedRef] : [];
    for (const other of new Set(otherRefs(unit))) {
      if (other !== ref && other !== recordedRef && isRegistered(other) && (await isGone(other))) former.push(other);
    }
    const known = registry.find((entry) => entry.ref === ref);
    const current =
      known?.mode === next.mode && known.sha256 === next.sha256 && known.originSha256 === next.originSha256 && isSameOrigin(known.origin, origin);
    if (decision.writes.length > 0 || !current || former.length > 0) await updateProjectRuleRegistry(projectRoot, { upsert: [next], remove: former });
  }
  if (!isRemoval(decision.action)) return;
  const gone: string[] = [];
  for (const ref of new Set([unit.ref, recordedRef])) {
    // The project's own rule at the new place of a moved one keeps its entry.
    if (isRegistered(ref) && (await isGone(ref))) gone.push(ref);
  }
  if (gone.length > 0) await updateProjectRuleRegistry(projectRoot, { remove: gone });
}
