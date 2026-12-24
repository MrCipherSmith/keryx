/**
 * The decision table of `keryx skills overlay`, for one unit: a package (all
 * its files) or a rule (one file). No I/O; hashes in, what to do out.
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

export type UnitState = {
  /** File to hash as the record has it; absent when the record does not list the unit. */
  recorded?: Readonly<Record<string, string>> | undefined;
  /** File to hash as the source would install it; absent when the source dropped the unit. */
  desired?: ReadonlyMap<string, string> | undefined;
  /** Hash of every file of `recorded` and `desired` that is on disk. */
  disk: ReadonlyMap<string, string>;
  force: boolean;
  /** Files keryx generates over: a change of one is never an edit. */
  ignored: ReadonlySet<string>;
  /** Files of `desired` keryx made up itself: a different one already there is kept and not recorded. */
  optional: ReadonlySet<string>;
};

export type UnitDecision = {
  action: UnitAction;
  writes: string[];
  deletes: string[];
  /** The record's files afterwards; undefined when the unit leaves the record or never enters it. */
  record: Record<string, string> | undefined;
  /** An edit or a local file was replaced because of `force`. */
  replaced: boolean;
};

export function decideUnit(state: UnitState): UnitDecision {
  const { recorded, desired } = state;
  if (desired === undefined) return decideDropped(state);
  const counted = (file: string): boolean => !state.ignored.has(file) && !state.optional.has(file);
  const differs = (file: string): boolean => state.disk.has(file) && state.disk.get(file) !== desired.get(file);

  if (recorded === undefined) {
    const present = [...desired.keys()].filter((file) => counted(file) && state.disk.has(file));
    if (present.length === 0) return install(state, desired, "install");
    if (!present.some(differs)) return install(state, desired, "adopt");
    return state.force ? { ...install(state, desired, "update"), replaced: true } : keep("local", undefined);
  }

  const gone = Object.keys(recorded).every((file) => state.ignored.has(file) || !state.disk.has(file));
  const edited = [...new Set([...Object.keys(recorded), ...desired.keys()])].filter((file) => {
    if (state.ignored.has(file) || (state.optional.has(file) && recorded[file] === undefined)) return false;
    // As recorded, or already what the source has: a run that stopped half way left it.
    const now = state.disk.get(file);
    return !(now === desired.get(file) || now === recorded[file]);
  });
  // Nothing of it left is not an edit to protect; a different file in the way is.
  if (gone && !edited.some(differs)) return install(state, desired, "install");
  if (edited.length === 0) return install(state, desired, "update");
  if (!state.force) return keep("modified", recorded);
  return { ...install(state, desired, "update"), replaced: true };
}

/** The source no longer has the unit: its unedited files go, an edited unit stays whole. */
function decideDropped(state: UnitState): UnitDecision {
  const recorded = state.recorded ?? {};
  const files = Object.keys(recorded).filter((file) => state.disk.has(file));
  const matches = (file: string): boolean => state.disk.get(file) === recorded[file];
  const gone = files.every((file) => state.ignored.has(file));
  if (!gone && files.some((file) => !state.ignored.has(file) && !matches(file))) return keep("orphaned", recorded);
  return { action: gone ? "forget" : "remove", writes: [], deletes: files.filter(matches), record: undefined, replaced: false };
}

function keep(action: "local" | "modified" | "orphaned", recorded: UnitState["recorded"]): UnitDecision {
  return { action, writes: [], deletes: [], record: recorded === undefined ? undefined : { ...recorded }, replaced: false };
}

/** Bring the unit to `desired`, touching only the files that are not there already. */
function install(
  state: UnitState,
  desired: ReadonlyMap<string, string>,
  intent: "install" | "update" | "adopt",
): UnitDecision {
  const recorded = state.recorded ?? {};
  const writes: string[] = [];
  const record: Record<string, string> = {};
  for (const [file, hash] of desired) {
    const now = state.disk.get(file);
    const special = state.ignored.has(file) || state.optional.has(file);
    // A generated or made-up file is replaced only while it is still the one recorded.
    const write = now !== hash && (!special || now === undefined || now === recorded[file]);
    if (write) writes.push(file);
    if (write || now === hash) record[file] = hash;
    else if (recorded[file] === hash) record[file] = hash;
  }
  const deletes = Object.keys(recorded).filter((file) => !desired.has(file) && state.disk.get(file) === recorded[file]);
  return { action: settledAction(intent, writes, deletes), writes, deletes, record, replaced: false };
}

function settledAction(intent: "install" | "update" | "adopt", writes: string[], deletes: string[]): UnitAction {
  const changed = writes.length + deletes.length > 0;
  if (intent === "adopt") return changed ? "install" : "adopt";
  if (intent === "update") return changed ? "update" : "unchanged";
  return intent;
}
