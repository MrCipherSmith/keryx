// The rights editor's working copy of `rights.json` (flow 541, T12, R25). Pure: no I/O, no React.
//
// The file's schema and its floor belong to keryx (src/assistant/rights.ts and src/assistant/types.ts).
// Desktop never decides what is allowed: `keryx assistant rights set` validates every save with the
// loader's own rules and refuses a floor class set to `answer` by name. The lists below only order the
// editor's rows and lock the floor rows when the CLI's view does not carry its own floor list (an
// unusable file); the view's `floorClasses` wins whenever it is there.

export type RightLevel = "never" | "suggest-only" | "answer";
export type DefaultLevel = Exclude<RightLevel, "answer">;
export type ClassLevels = Record<string, RightLevel>;

export interface RightsDraft {
  default: DefaultLevel;
  /** Levels for every project; a class not listed takes `default`. */
  classes: ClassLevels;
  /** Per-project overrides; a class not listed takes the all-projects level. */
  projects: Record<string, ClassLevels>;
}

/** The request classes in specification table order (mirrors REQUEST_CLASSES in src/assistant/types.ts). */
export const REQUEST_CLASSES = [
  "read-only-tool",
  "project-write",
  "project-shell",
  "question-clarify",
  "review-confirm",
  "agent-launch-unbounded",
  "publish",
  "destructive",
  "escalated-by-permission-layer",
  "self-request",
  "unknown",
] as const;

/** The floor (mirrors FLOOR_CLASSES in src/assistant/types.ts); used only when the CLI's view has none. */
export const FLOOR_CLASSES: readonly string[] = [
  "agent-launch-unbounded",
  "publish",
  "destructive",
  "escalated-by-permission-layer",
  "self-request",
  "unknown",
];

const LEVELS: readonly RightLevel[] = ["never", "suggest-only", "answer"];

function isLevel(value: unknown): value is RightLevel {
  return typeof value === "string" && (LEVELS as readonly string[]).includes(value);
}

function levelsOf(raw: Record<string, string> | undefined): ClassLevels {
  return Object.fromEntries(Object.entries(raw ?? {}).filter((entry): entry is [string, RightLevel] => isLevel(entry[1])));
}

/** The editable part of a loaded rights document; `null` (no usable file) is suggest-only everywhere. */
export function draftOf(rights: { default: string; classes: Record<string, string>; projects: Record<string, Record<string, string>> } | null): RightsDraft {
  if (rights === null) return { default: "suggest-only", classes: {}, projects: {} };
  return {
    default: rights.default === "never" ? "never" : "suggest-only",
    classes: levelsOf(rights.classes),
    projects: Object.fromEntries(Object.entries(rights.projects).map(([project, levels]) => [project, levelsOf(levels)])),
  };
}

/**
 * The document `rights set` receives: `version` first, every key of `base` Desktop does not edit (the
 * breaker, a deadline) kept as it was, and no `revision` (the writer sets it one above the file it replaces).
 * A project with no override left is not written.
 */
export function rightsDocument(draft: RightsDraft, base: object | null): string {
  const kept = Object.fromEntries(
    Object.entries(base ?? {}).filter(([key]) => !["version", "revision", "default", "classes", "projects"].includes(key)),
  );
  const projects = Object.fromEntries(Object.entries(draft.projects).filter(([, levels]) => Object.keys(levels).length > 0));
  return JSON.stringify({ version: 1, ...kept, default: draft.default, classes: draft.classes, projects }, null, 2);
}

function sortedLevels(levels: ClassLevels): Array<[string, RightLevel]> {
  return Object.entries(levels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The draft as the file would hold it: keys sorted, a project with no override dropped (as `rightsDocument` writes it). */
function normalized(draft: RightsDraft): unknown {
  return [
    draft.default,
    sortedLevels(draft.classes),
    Object.entries(draft.projects)
      .filter(([, levels]) => Object.keys(levels).length > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([project, levels]) => [project, sortedLevels(levels)]),
  ];
}

/** Whether two drafts write the same document: key order and a project with no override are not differences (review r1 F-073). */
export function draftsEqual(a: RightsDraft, b: RightsDraft): boolean {
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
}

/** `draft` with `cls` set to `level` for `scope` ("" is every project); `""` removes the entry. */
export function withLevel(draft: RightsDraft, scope: string, cls: string, level: RightLevel | ""): RightsDraft {
  const set = (levels: ClassLevels): ClassLevels => {
    const { [cls]: _old, ...rest } = levels;
    return level === "" ? rest : { ...rest, [cls]: level };
  };
  if (scope === "") return { ...draft, classes: set(draft.classes) };
  return { ...draft, projects: { ...draft.projects, [scope]: set(draft.projects[scope] ?? {}) } };
}

function sameLevels(a: ClassLevels, b: ClassLevels): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((cls) => a[cls] === b[cls]);
}

/** `after`'s levels with every class the operator changed from `before` to `draft` (set or cleared) applied on top. */
function rebaseLevels(draft: ClassLevels, before: ClassLevels, after: ClassLevels): ClassLevels {
  const result: ClassLevels = { ...after };
  for (const cls of new Set([...Object.keys(draft), ...Object.keys(before)])) {
    if (draft[cls] === before[cls]) continue;
    const level = draft[cls];
    if (level === undefined) delete result[cls];
    else result[cls] = level;
  }
  return result;
}

/**
 * The operator's edits (`draft` against `before`, the file this tab had read) applied on top of `after`, the file
 * another editor saved since (review r2 F-049). An edited value stays; an untouched one takes what is saved now, so a
 * second Save writes the operator's edits and keeps the other editor's change everywhere else. A project the operator
 * removed stays removed; one they added or edited stays; one they did not touch follows `after`. Pure.
 */
export function rebaseDraft(draft: RightsDraft, before: RightsDraft, after: RightsDraft): RightsDraft {
  const projects: Record<string, ClassLevels> = Object.fromEntries(Object.entries(after.projects).map(([project, levels]) => [project, { ...levels }]));
  for (const project of new Set([...Object.keys(draft.projects), ...Object.keys(before.projects)])) {
    const mine = draft.projects[project];
    const read = before.projects[project];
    if (mine === undefined) {
      if (read !== undefined) delete projects[project];
      continue;
    }
    if (read !== undefined && sameLevels(mine, read)) continue;
    projects[project] = rebaseLevels(mine, read ?? {}, after.projects[project] ?? {});
  }
  return {
    default: draft.default !== before.default ? draft.default : after.default,
    classes: rebaseLevels(draft.classes, before.classes, after.classes),
    projects,
  };
}

/** The levels a row may offer: a floor class never offers `answer`. */
export function levelsFor(cls: string, floor: readonly string[]): RightLevel[] {
  return floor.includes(cls) ? ["never", "suggest-only"] : [...LEVELS];
}

/** The editor's rows: the known classes in table order, then any other class the floor or the file names. */
export function classOrder(draft: RightsDraft, floor: readonly string[]): string[] {
  const named = [...floor, ...Object.keys(draft.classes), ...Object.values(draft.projects).flatMap((levels) => Object.keys(levels))];
  const known: readonly string[] = REQUEST_CLASSES;
  const extra = [...new Set(named.filter((cls) => !known.includes(cls)))].sort();
  return [...known, ...extra];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The classes a CLI refusal names, as a key path (`classes.publish`) or in quotes (`"publish"`). */
export function classesNamedIn(message: string, classes: readonly string[]): string[] {
  return classes.filter((cls) => new RegExp(`(?:\\.${escapeRegExp(cls)}(?![A-Za-z0-9_-])|"${escapeRegExp(cls)}")`).test(message));
}
