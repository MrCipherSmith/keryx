// What an edit request changes, in a few lines for the approval card (assistant v2 P5, AV-5.1). Pure, no I/O.
//
// The card may keep Approve on a patch too long to show, as long as the summary names every file the patch touches (owner
// decision, p5-plan Q5). So the reader below follows `git apply -p1`, which runs the patch, and fails closed: a line it
// cannot place, a header that disagrees with another, or a file it cannot name makes the summary not `complete`, and
// Approve then falls back to "the whole request is on the card". Counting a hunk's lines by its header, as git does, is
// also what keeps a removed line that reads `-- a/x` from passing for a file header.
//
// Everything here is the project's text. `EditSummary` holds it redacted; whoever shows it still marks hidden characters
// and escapes it.

import { escapeHtml } from "../remote/format-html";
import { redactSensitiveLines } from "../security/service";
import type { DiffFile, EditSummary } from "./types";

export const FILES_MAX = 40;
export const PATH_MAX = 200;
export const HUNK_LINES_MAX = 20;
const HUNK_LINE_MAX = 200;
const HUNK_MAX = 1_200;
export const OTHER_MAX = 300;

interface OpenFile {
  names?: { old: string; new: string };
  git: boolean;
  /** Its `---` and `+++` lines were read, also when they name no file. */
  headed?: true;
  old?: string | null | undefined;
  new?: string | null | undefined;
  renameFrom?: string;
  renameTo?: string;
  copyFrom?: string;
  copyTo?: string;
  /** A plain patch whose first hunk has an empty side: git may then create or delete the file without a header saying so. */
  emptySide?: true;
  /** A hunk keeps a line, so the file has text on both sides. */
  keeps?: true;
  /** A blank line or a binary part ended the git header: git reads nothing more into this file. */
  headerOver?: true;
  created?: true;
  deleted?: true;
  binary?: true;
  mode?: string;
  added: number;
  removed: number;
}

export interface ReadPatch {
  readonly files: readonly DiffFile[];
  /** The first hunk whole, its `@@` line included. */
  readonly hunk?: { readonly path: string; readonly text: string };
  /** False when any line of the patch could not be placed the way git places it. */
  readonly understood: boolean;
  /** A `---` or `+++` line has a timestamp after the name. */
  readonly timestamp: boolean;
}

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** A name as git writes it: quoted C-style when it holds unusual characters, else as it is. Undefined when it is neither. */
function gitName(raw: string): string | undefined {
  if (!raw.startsWith('"')) return raw;
  const inner = /^"((?:[^"\\]|\\.)*)"$/.exec(raw)?.[1];
  if (inner === undefined) return undefined;
  const bytes: Buffer[] = [];
  for (const [part, octal, escape] of inner.matchAll(/\\([0-3][0-7]{2})|\\(.)|[^\\]+/g)) {
    if (octal !== undefined) bytes.push(Buffer.from([Number.parseInt(octal, 8)]));
    else if (escape === undefined) bytes.push(Buffer.from(part, "utf8"));
    else if (ESCAPES[escape] === undefined) return undefined;
    else bytes.push(Buffer.from([ESCAPES[escape]]));
  }
  return Buffer.concat(bytes).toString("utf8");
}

/** The path `-p1` leaves of a name; null for `/dev/null`, undefined when git could not use it. Nothing is trimmed: git trims nothing. */
function namePath(raw: string): string | null | undefined {
  const name = gitName(raw);
  if (name === "/dev/null") return null;
  const slash = name?.indexOf("/") ?? -1;
  return name === undefined || slash < 1 || slash === name.length - 1 ? undefined : name.slice(slash + 1);
}

/** A date at the end of a name: git takes it for a timestamp in a plain patch, and for part of the name in a git one. */
const DATE_AT_END = /\s(?:\d\d)?\d\d-\d\d-\d\d[\s\d:.+-]*$/;

/**
 * The path of a `---` or `+++` line. Undefined when a timestamp follows the name: git deletes or creates a file by one
 * (the epoch), so what the patch does can no longer be told from the names. Git ends a name that holds spaces with a tab.
 */
function headerPath(raw: string): string | null | undefined {
  return hasTimestamp(raw) ? undefined : namePath(raw.split("\t")[0] ?? "");
}

function hasTimestamp(raw: string): boolean {
  const [name = "", ...after] = raw.split("\t");
  return after.join("") !== "" || DATE_AT_END.test(name);
}

/**
 * Whether a card can show `name` as the file git means. Not when git reads it otherwise (it stops at a carriage return and
 * joins `//`), when its bytes are no text, or when it holds blanks a reader cannot see: `f.ts` and `f.ts ` are two files.
 */
const isPlainName = (name: string): boolean => !/\/\/|^\s|\s$|[^\S ]|[\uFFFD\u2800]|\p{Default_Ignorable_Code_Point}/u.test(name);

/** Both names of a `diff --git` line. Undefined when they differ unquoted: git then takes them from the lines below. */
function headerNames(rest: string): { old: string; new: string } | undefined {
  const quoted = /^("(?:[^"\\]|\\.)*"|[^" ]+) ("(?:[^"\\]|\\.)*"|[^" ]+)$/.exec(rest);
  const half = (rest.length - 1) / 2;
  const pair = quoted !== null ? [quoted[1], quoted[2]] : Number.isInteger(half) && rest[half] === " " ? [rest.slice(0, half), rest.slice(half + 1)] : [];
  const [from, to] = pair.map((name) => (name === undefined ? undefined : namePath(name)));
  if (typeof from !== "string" || typeof to !== "string") return undefined;
  return quoted !== null || from === to ? { old: from, new: to } : undefined;
}

/** What one file's part of the patch does; undefined when it names no file or disagrees with itself. */
function closeFile(open: OpenFile): DiffFile | undefined {
  const file = headerFile(open);
  const oldText = open.removed > 0 || open.keeps === true;
  const newText = open.added > 0 || open.keeps === true;
  return (file?.action === "create" && oldText) || (file?.action === "delete" && newText) ? undefined : file;
}

/** What the headers of one file say it is; undefined when they name no file or disagree. */
function headerFile(open: OpenFile): DiffFile | undefined {
  const counts = { added: open.added, removed: open.removed, ...(open.binary === undefined ? {} : { binary: open.binary }), ...(open.mode === undefined ? {} : { mode: open.mode }) };
  const agrees = (header: string | null | undefined, name: string | undefined): boolean => header === undefined || header === null || header === name;
  if (!open.git) {
    const { old, new: next } = open;
    if (open.emptySide === true && old !== null && next !== null) return undefined;
    if (typeof next === "string" && (old === null || old === next)) return { action: old === null ? "create" : "modify", path: next, ...counts };
    return next === null && typeof old === "string" ? { action: "delete", path: old, ...counts } : undefined;
  }
  const renamed = open.renameFrom !== undefined || open.renameTo !== undefined;
  const copied = open.copyFrom !== undefined || open.copyTo !== undefined;
  if (renamed && copied) return undefined;
  const moved = renamed ? "rename" : copied ? "copy" : undefined;
  if (moved !== undefined) {
    const from = moved === "rename" ? open.renameFrom : open.copyFrom;
    const to = moved === "rename" ? open.renameTo : open.copyTo;
    if (from === undefined || to === undefined || open.created === true || open.deleted === true) return undefined;
    if (open.names !== undefined && (open.names.old !== from || open.names.new !== to)) return undefined;
    return open.old !== null && open.new !== null && agrees(open.old, from) && agrees(open.new, to) ? { action: moved, path: to, from, ...counts } : undefined;
  }
  // Git refuses a patch whose lines disagree about the file, or about whether it is new or gone.
  if (open.names === undefined || open.names.old !== open.names.new) return undefined;
  const path = open.names.new;
  if (!agrees(open.old, path) || !agrees(open.new, path)) return undefined;
  // Git skips a header with nothing under it.
  if (open.headed === undefined && open.mode === undefined && open.created === undefined && open.deleted === undefined && open.binary === undefined) return undefined;
  const created = open.created === true;
  const deleted = open.deleted === true;
  if ((created && deleted) || (open.old !== undefined && created !== (open.old === null)) || (open.new !== undefined && deleted !== (open.new === null))) return undefined;
  return { action: created ? "create" : deleted ? "delete" : "modify", path, ...counts };
}

/** Read a unified diff the way `git apply -p1` does. */
export function readPatch(patch: string): ReadPatch {
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const files: DiffFile[] = [];
  let understood = true;
  let timestamp = false;
  let open: OpenFile | undefined;
  let hunk: { path: string; text: string } | undefined;
  let hunkOwner: OpenFile | undefined;
  let hunkText = "";
  const close = (): void => {
    if (open === undefined) return;
    const file = closeFile(open);
    if (file === undefined || !isPlainName(file.path) || !isPlainName(file.from ?? "x")) understood = false;
    if (file !== undefined) files.push(file);
    if (hunkOwner === open) hunk = { path: file?.path ?? "a file that could not be named", text: hunkText };
    open = undefined;
  };

  let at = 0;
  while (at < lines.length) {
    const line = (lines[at] ?? "").replace(/\r$/, "");
    at += 1;
    if (line.startsWith("diff --git ")) {
      close();
      const names = headerNames(line.slice("diff --git ".length));
      open = { git: true, added: 0, removed: 0, ...(names === undefined ? {} : { names }) };
      continue;
    }
    const nextLine = (lines[at] ?? "").replace(/\r$/, "");
    if (line.startsWith("--- ") && nextLine.startsWith("+++ ") && (lines[at + 1] ?? "").startsWith("@@ -")) {
      if (open?.headerOver === true && open.headed === undefined) understood = false;
      if (open === undefined || !open.git || open.headed === true) {
        close();
        open = { git: false, added: 0, removed: 0 };
      }
      const [old, next] = [headerPath(line.slice(4)), headerPath(nextLine.slice(4))];
      if (old === undefined || next === undefined) understood = false;
      if (hasTimestamp(line.slice(4)) || hasTimestamp(nextLine.slice(4))) timestamp = true;
      open.headed = true;
      open.old = old;
      open.new = next;
      at += 1;
      continue;
    }
    const range = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (range !== null && open?.headed === true) {
      let old = Number(range[1] ?? 1);
      let next = Number(range[2] ?? 1);
      const start = at - 1;
      if (!open.git && open.added + open.removed === 0 && (old === 0 || next === 0)) open.emptySide = true;
      while (at < lines.length && (old > 0 || next > 0 || (lines[at] ?? "").startsWith("\\"))) {
        const mark = (lines[at] ?? "")[0];
        if (mark === "+") {
          next -= 1;
          open.added += 1;
        } else if (mark === "-") {
          old -= 1;
          open.removed += 1;
        } else if (mark === " " || mark === undefined || lines[at] === "\r") {
          old -= 1;
          next -= 1;
          open.keeps = true;
        } else if (mark !== "\\") break;
        at += 1;
      }
      if (old !== 0 || next !== 0) understood = false;
      if (hunkOwner === undefined) {
        hunkOwner = open;
        hunkText = lines.slice(start, at).join("\n");
      }
      continue;
    }
    if (line.trim() === "") {
      if (open !== undefined) open.headerOver = true;
      continue;
    }
    if (open?.git === true && open.headed === undefined && open.headerOver === undefined) {
      const mode = /^(old|new|new file|deleted file) mode (\d{6})$/.exec(line);
      const moved = /^(rename|copy) (from|to) (.+)$/.exec(line);
      const name = moved === null ? undefined : gitName(moved[3] ?? "");
      if (mode !== null) {
        if (mode[1] === "new file") open.created = true;
        if (mode[1] === "deleted file") open.deleted = true;
        if (mode[1] === "new" || (mode[1] === "new file" && mode[2] !== "100644")) open.mode = mode[2] ?? "";
        continue;
      }
      if (moved !== null && name !== undefined) {
        open[`${moved[1] as "rename" | "copy"}${moved[2] === "from" ? "From" : "To"}`] = name;
        continue;
      }
      if (/^(?:similarity index|dissimilarity index|index) \S/.test(line)) continue;
      if (/^Binary files .* differ$/.test(line)) {
        open.binary = true;
        open.headerOver = true;
        continue;
      }
      if (line === "GIT binary patch" && /^(?:literal|delta) \d+\r?$/.test(lines[at] ?? "")) {
        open.binary = true;
        open.headerOver = true;
        while (at < lines.length && /^(?:(?:literal|delta) \d+|\S{0,66})\r?$/.test(lines[at] ?? "")) at += 1;
        continue;
      }
    }
    understood = false;
  }
  close();
  return { files, understood: understood && files.length > 0, timestamp, ...(hunk === undefined ? {} : { hunk }) };
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);

/** The first lines of a hunk. Redacted whole first: a key cut before its last line no longer reads as one. */
function cutHunk(text: string): string {
  const lines = redactSensitiveLines(text).split("\n").slice(0, HUNK_LINES_MAX);
  let kept = "";
  for (const line of lines) {
    const next = `${kept === "" ? "" : `${kept}\n`}${clip(line, HUNK_LINE_MAX)}`;
    if (next.length > HUNK_MAX) break;
    kept = next;
  }
  return kept;
}

/** The arguments but `keys`, one `key: value` line each: a line break inside one is a visible `⏎`, so it fakes no line. */
function otherArgs(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string {
  return Object.entries(record)
    .filter(([key]) => !keys.includes(key))
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : (JSON.stringify(value) ?? "")}`.replace(/\r\n|\r|\n/g, " ⏎ "))
    .join("\n");
}

/** The arguments of an `apply_patch` call: the patch, and every other argument as a card shows it. */
export function patchArgs(args: unknown): { readonly patch: string; readonly other: string } {
  let value: unknown = args;
  if (typeof args === "string") {
    try {
      value = JSON.parse(args);
    } catch {
      return { patch: args, other: "" };
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { patch: String(args ?? ""), other: "" };
  const record = value as Record<string, unknown>;
  const { patch } = record;
  return { patch: typeof patch === "string" ? patch : "", other: otherArgs(record, typeof patch === "string" ? ["patch"] : []) };
}

/** A line only a diff has: without one, a patch that names no file is shown as any other request. */
const DIFF_LINE = /^(?:diff --git |--- |\+\+\+ |@@ -)/m;

/**
 * The summary of an `apply_patch` call from its whole arguments. Undefined for any other tool, and for a text that is no
 * diff. `files` is empty when the diff names none for certain.
 */
export function summarizeEdit(tool: string, args: unknown, hasHidden: (text: string) => boolean): EditSummary | undefined {
  if (tool !== "apply_patch") return undefined;
  const { patch, other } = patchArgs(args);
  const read = readPatch(patch);
  if (read.files.length === 0 && !DIFF_LINE.test(patch)) return undefined;
  const paths = read.files.flatMap((file) => [file.path, ...(file.from === undefined ? [] : [file.from])]);
  const shown = (path: string): string => clip(redactSensitiveLines(path), PATH_MAX);
  const files = read.files.slice(0, FILES_MAX).map((file) => ({ ...file, path: shown(file.path), ...(file.from === undefined ? {} : { from: shown(file.from) }) }));
  const sum = (of: "added" | "removed"): number => read.files.reduce((total, file) => total + file[of], 0);
  const safeOther = redactSensitiveLines(other);
  return {
    files,
    total: read.files.length,
    added: sum("added"),
    removed: sum("removed"),
    lines: patch.split("\n").length - (patch.endsWith("\n") ? 1 : 0),
    ...(read.hunk === undefined ? {} : { hunk: { path: shown(read.hunk.path), text: cutHunk(read.hunk.text) } }),
    other: clip(safeOther, OTHER_MAX),
    complete: read.understood && read.files.length <= FILES_MAX && paths.every((path) => path.length <= PATH_MAX && redactSensitiveLines(path) === path) && safeOther.length <= OTHER_MAX,
    hidden: [patch, other, ...paths].some(hasHidden),
    ...(read.timestamp ? { timestamp: true as const } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const isText = (value: unknown, max: number): boolean => typeof value === "string" && value.length <= max;
const ACTIONS: readonly unknown[] = ["create", "modify", "delete", "rename", "copy"];

/** Whether a stored row's `edit` is a summary this module wrote. */
export function isEditSummary(value: unknown): value is EditSummary {
  if (!isRecord(value)) return false;
  const { files, total, added, removed, lines, hunk, other, complete, hidden, timestamp } = value;
  return Array.isArray(files) && (files.length > 0 || complete === false) && files.length <= FILES_MAX && files.every((file) =>
    isRecord(file) && ACTIONS.includes(file["action"]) && isText(file["path"], PATH_MAX) && isCount(file["added"]) && isCount(file["removed"]) &&
    (file["from"] === undefined || isText(file["from"], PATH_MAX)) && (file["binary"] === undefined || file["binary"] === true) && (file["mode"] === undefined || isText(file["mode"], 6)))
    && [total, added, removed, lines].every(isCount) && (complete !== true || total === files.length)
    && (hunk === undefined || (isRecord(hunk) && isText(hunk["path"], PATH_MAX) && isText(hunk["text"], HUNK_MAX)))
    && isText(other, OTHER_MAX) && typeof complete === "boolean" && typeof hidden === "boolean" && (timestamp === undefined || timestamp === true);
}

// ---------------------------------------------------------------------------------------------
// The words on the card.

const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "3 files, +12 −4". */
export function totalsText(summary: Pick<EditSummary, "total" | "added" | "removed">): string {
  return `${n(summary.total, "file")}, +${summary.added} −${summary.removed}`;
}

/** One line per file, plain text, the counts first and the path last, so a path cannot fake them. `show` prepares a path for display. */
function filesText(summary: EditSummary, max: number, show: (path: string) => string): { readonly text: string; readonly whole: boolean } {
  const rows = summary.files.map((file) => {
    const counts = file.binary === true ? "binary" : `+${file.added} −${file.removed}`;
    return `${counts}  ${file.action}${file.mode === undefined ? "" : ` (mode ${file.mode})`}  ${file.from === undefined ? "" : `${show(file.from)} → `}${show(file.path)}`;
  });
  const more = (kept: number): string => `… and ${n(summary.total - kept, "more file")}`;
  let kept = rows.length;
  const text = (): string => [...rows.slice(0, kept), ...(kept < summary.total ? [more(kept)] : [])].join("\n");
  while (kept > 0 && text().length > max) kept -= 1;
  return { text: text(), whole: kept === summary.total };
}

/**
 * The summary, the diff (or its first change and that change's path) and the other arguments together, in characters as
 * shown. With the longest of everything else on the card this stays inside Telegram's 4 096.
 */
const BODY_MAX = 1_700;
const FILES_TEXT_MAX = 1_000;
const FILES_TEXT_MIN = 300;
/** Where the owner reads the whole of a cut patch (owner decision, p5-plan Q5). */
export const FULL_DIFF_AT = "Keryx Desktop → project → session → Changes";

/** How the card prepares a text for the owner's eyes: both redact and mark hidden characters. */
export interface EditDisplay {
  readonly text: (text: string) => string;
  /** On one line. */
  readonly path: (path: string) => string;
}

export interface EditBody {
  /** Telegram HTML. */
  readonly blocks: readonly string[];
  /** The whole request is in `blocks`. */
  readonly whole: boolean;
  /** Cut, but every file is named, so Approve may stay (p5-plan Q5). */
  readonly enough: boolean;
  /** What is not shown, in plain words. Absent when `whole`. */
  readonly cut?: string;
}

/**
 * The body of an edit's card: the totals, the files, and the diff. A diff longer than `max` gives way to its first
 * change. `args` are the call's whole arguments, absent when the session had to cut them.
 */
export function renderEditBody(summary: EditSummary, args: { readonly patch: string; readonly other: string } | undefined, show: EditDisplay, max: number): EditBody {
  const pre = (text: string, language?: string): string =>
    language === undefined ? `<pre>${escapeHtml(text)}</pre>` : `<pre><code class="language-${language}">${escapeHtml(text)}</code></pre>`;
  const patch = args === undefined ? undefined : show.text(args.patch);
  const allOther = args === undefined ? undefined : show.text(args.other);
  const whole = patch !== undefined && allOther !== undefined && patch.length + allOther.length <= max;
  // Marked first, then cut: one hidden character is shown as eight.
  const other = whole ? allOther : clip(show.text(summary.other), OTHER_MAX);
  const files = filesText(summary, whole ? Math.max(FILES_TEXT_MIN, BODY_MAX - patch.length - other.length) : FILES_TEXT_MAX, show.path);
  const listed = summary.complete && files.whole;
  const doubt = summary.timestamp === true ? "a timestamp follows a file name in the patch" : "part of the patch could not be read for certain";
  const head = summary.total === 0
    ? [escapeHtml(`No file is listed, a list may miss or misname a file: ${doubt}.`)]
    : [`<b>${escapeHtml(totalsText(summary))}</b>`, pre(files.text), ...(summary.complete ? [] : [escapeHtml(`The list above may miss or misname a file: ${doubt}.`)])];
  const tail = other === "" ? [] : ["Other arguments:", pre(other)];
  if (whole) return { blocks: [...head, pre(patch.replace(/\n$/, ""), "diff"), ...tail], whole, enough: true };

  const hunkPath = summary.hunk === undefined ? "" : clip(show.path(summary.hunk.path), PATH_MAX);
  const room = Math.max(200, BODY_MAX - files.text.length - other.length - hunkPath.length);
  const first = summary.hunk === undefined ? "" : show.text(summary.hunk.text);
  let shown = first;
  while (shown.length > room) {
    const end = shown.lastIndexOf("\n");
    shown = end <= 0 ? clip(shown, room) : shown.slice(0, end);
  }
  const lines = shown === "" ? 0 : shown.split("\n").length;
  const what = lines === 0 ? "this patch has no text change to show" : `only the start of the first change is above (${n(lines, "line")} of ${summary.lines})`;
  return {
    blocks: [...head, ...(summary.hunk === undefined || shown === "" ? [] : [`First change, in <code>${escapeHtml(hunkPath)}</code>:`, pre(shown, "diff")]), ...tail],
    whole,
    enough: listed,
    cut: `${what}; ${listed ? "every file it touches is listed" : "not every file is listed"}. Full diff: ${FULL_DIFF_AT} (once applied; before that, the session's own approval card).`,
  };
}

const PATH_KEYS: readonly string[] = ["path", "file_path", "paths"];

/**
 * The body of an edit that names its file but carries no patch. Undefined when it names none, is longer than `max`, or
 * holds anything but names under a path key: the caller then shows the request as it is.
 */
export function renderPathsBody(args: unknown, show: EditDisplay, max: number): EditBody | undefined {
  let value: unknown = args;
  try {
    if (typeof args === "string") value = JSON.parse(args);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value["patch"] !== undefined) return undefined;
  const named = PATH_KEYS.filter((key) => key in value).map((key) => value[key]);
  if (named.some((entry) => Array.isArray(entry) && entry.length === 0)) return undefined;
  const paths = named.flat();
  if (paths.length === 0 || !paths.every((path): path is string => typeof path === "string" && path !== "")) return undefined;
  const files = paths.map(show.path).join("\n");
  const other = show.text(otherArgs(value, PATH_KEYS));
  if (files.length + other.length > max) return undefined;
  const pre = (text: string): string => `<pre>${escapeHtml(text)}</pre>`;
  return { blocks: [pre(files), "No diff is available: the request only names the file.", ...(other === "" ? [] : ["Other arguments:", pre(other)])], whole: true, enough: true };
}
