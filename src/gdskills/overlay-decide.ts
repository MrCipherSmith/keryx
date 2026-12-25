/**
 * The decision table of `keryx skills overlay`, for one unit: a package (all
 * its files) or a rule (one file). No I/O; hashes in, what to do out. Files are
 * kept in maps, never in plain objects: their names come from the source, and
 * one may be `constructor` or `__proto__`.
 */

export type UnitAction =
  | "install"
  | "update"
  | "remove"
  /** Recorded, dropped by the source and no longer on disk. */
  | "forget"
  | "unchanged"
  | "adopt"
  | "modified"
  | "orphaned"
  | "local";

/** File to the hash it is compared by. */
export type FileHashes = ReadonlyMap<string, string>;

export type UnitState = {
  /** The files as the record has them; absent when the record does not list the unit. */
  recorded?: FileHashes | undefined;
  /** The files as the source would install them; absent when the source dropped the unit. */
  desired?: FileHashes | undefined;
  /** Every file of `recorded` and `desired` that is on disk. */
  disk: FileHashes;
  force: boolean;
  /** Files of `desired` keryx made up itself: a different one already there is kept and not recorded. */
  optional: ReadonlySet<string>;
  /** Files of `recorded` the unit has moved away from: `force` removes an edited one, which any other dropped file survives. */
  left?: ReadonlySet<string> | undefined;
  /** Files to write although their hash is the desired one: what changed in them, the hashes do not show. */
  outdated?: ReadonlySet<string> | undefined;
};

export type UnitDecision = {
  action: UnitAction;
  writes: string[];
  deletes: string[];
  /** The record's files afterwards; undefined when the unit leaves the record or never enters it. */
  record: FileHashes | undefined;
  /** An edit or a local file was replaced because of `force`. */
  replaced: boolean;
};

/** `keryx skills verify` writes it, so a changed one in a package is never an edit. */
const GENERATED_FILES: ReadonlySet<string> = new Set(["verification.md"]);

/** The recorded files that are no longer what was recorded, removed ones included. */
export function changedFiles(recorded: FileHashes, disk: FileHashes): string[] {
  return [...recorded].filter(([file, hash]) => !GENERATED_FILES.has(file) && disk.get(file) !== hash).map(([file]) => file);
}

/** Whether the two paths cannot both be files: one is a directory of the other. */
export function collide(a: string, b: string): boolean {
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function decideUnit(state: UnitState): UnitDecision {
  const { recorded, desired, disk } = state;
  if (desired === undefined) return decideDropped(recorded ?? new Map(), disk);
  const differs = (file: string): boolean => disk.has(file) && disk.get(file) !== desired.get(file);
  const unrecorded = [...desired.keys()].filter(
    (file) => recorded?.has(file) !== true && !GENERATED_FILES.has(file) && !state.optional.has(file) && disk.has(file),
  );

  if (recorded === undefined) {
    if (unrecorded.length === 0) return install(state, desired, "install");
    if (!unrecorded.some(differs)) return install(state, desired, "adopt");
    return state.force ? replace(state, desired, unrecorded.filter(differs)) : keep("local", undefined);
  }

  const gone = [...recorded.keys()].every((file) => GENERATED_FILES.has(file) || !disk.has(file));
  // Already what the source has is no edit: a run that stopped half way left it.
  const edited = [
    ...changedFiles(recorded, disk).filter((file) => disk.get(file) !== desired.get(file)),
    ...unrecorded.filter(differs),
  ];
  // Nothing of it left is not an edit to protect; a different file in the way is.
  if (gone && !edited.some(differs)) return install(state, desired, "install");
  if (edited.length === 0) return install(state, desired, "update");
  return state.force ? replace(state, desired, edited) : keep("modified", recorded);
}

/** The source no longer has the unit: its unedited files go, an edited unit stays whole. */
function decideDropped(recorded: FileHashes, disk: FileHashes): UnitDecision {
  if (changedFiles(recorded, disk).some((file) => disk.has(file))) return keep("orphaned", recorded);
  const files = [...recorded.keys()].filter((file) => disk.has(file));
  const action = files.every((file) => GENERATED_FILES.has(file)) ? "forget" : "remove";
  const deletes = files.filter((file) => disk.get(file) === recorded.get(file));
  return { action, writes: [], deletes, record: undefined, replaced: false };
}

function keep(action: "local" | "modified" | "orphaned", recorded: FileHashes | undefined): UnitDecision {
  return { action, writes: [], deletes: [], record: recorded, replaced: false };
}

/** `--force`: {@link install} over the `edited` files. */
function replace(state: UnitState, desired: FileHashes, edited: readonly string[]): UnitDecision {
  const decision = install(state, desired, "update");
  const touched = new Set([...decision.writes, ...decision.deletes]);
  return { ...decision, replaced: edited.some((file) => touched.has(file)) };
}

/** Bring the unit to `desired`, touching only the files that are not there already. */
function install(state: UnitState, desired: FileHashes, intent: "install" | "update" | "adopt"): UnitDecision {
  const recorded: FileHashes = state.recorded ?? new Map();
  const writes: string[] = [];
  const record = new Map<string, string>();
  for (const [file, hash] of desired) {
    const now = state.disk.get(file);
    const write = now === hash ? state.outdated?.has(file) === true : mayWrite(state, recorded, file, now);
    if (write) writes.push(file);
    if (write || now === hash || recorded.get(file) === hash) record.set(file, hash);
  }
  const wanted = [...desired.keys()];
  const deletes = [...recorded.keys()].filter((file) => {
    if (desired.has(file) || !state.disk.has(file)) return false;
    // An edited file goes only where the new version needs its place.
    if (state.disk.get(file) === recorded.get(file)) return true;
    return state.force && (state.left?.has(file) === true || wanted.some((other) => collide(file, other)));
  });
  return { action: settledAction(intent, writes, deletes), writes, deletes, record, replaced: false };
}

/** A generated or made-up file is replaced only while it is still the one recorded; `force` replaces a recorded made-up one. */
function mayWrite(state: UnitState, recorded: FileHashes, file: string, now: string | undefined): boolean {
  if (now === undefined || now === recorded.get(file)) return true;
  if (GENERATED_FILES.has(file)) return false;
  return !state.optional.has(file) || (state.force && recorded.has(file));
}

function settledAction(intent: "install" | "update" | "adopt", writes: string[], deletes: string[]): UnitAction {
  const changed = writes.length + deletes.length > 0;
  if (intent === "adopt") return changed ? "install" : "adopt";
  if (intent === "update") return changed ? "update" : "unchanged";
  return intent;
}
