/**
 * Two ways a model's edit becomes a unified diff that `git apply` accepts:
 *
 * - {@link textEditPatch}: "replace this text with that text", with no line numbers to count;
 * - {@link recountPatch}: a diff whose `@@` headers state the wrong number of lines.
 *
 * Both run BEFORE the approval, the hooks and the path checks. Those read the patch, and a hunk header
 * that claims too many lines would hide a file section from them, so the text they read has to be the
 * text git applies. Nothing here touches the disk.
 */

const CONTEXT_LINES = 3;

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

// --- old text → new text ----------------------------------------------------

export interface TextEdit {
  oldText: string;
  newText: string;
  replaceAll: boolean;
}

export type TextEditResult = { patch: string } | { problem: string };

/** Lines with their line ends; the last one has none when the text does not end with a newline. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function diffLine(sign: " " | "-" | "+", line: string): string {
  return line.endsWith("\n") ? `${sign}${line}` : `${sign}${line}\n\\ No newline at end of file\n`;
}

const range = (start: number, count: number): string => `${count === 0 ? start : start + 1},${count}`;

/** A git header path: git ends a path that holds a space with a tab. */
const headerPath = (side: "a" | "b", path: string): string => `${side}/${path}${/\s/.test(path) ? "\t" : ""}`;

/** A diff that creates `path` with `content`. */
export function newFilePatch(path: string, content: string): string {
  const lines = splitLines(content);
  return `--- /dev/null\n+++ ${headerPath("b", path)}\n@@ -0,0 +${range(0, lines.length)} @@\n${lines.map((l) => diffLine("+", l)).join("")}`;
}

function occurrences(text: string, wanted: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) out.push(at);
  return out;
}

interface Region {
  /** First and one-past-last line, 0-based. */
  from: number;
  to: number;
  /** Offsets of the matches inside. */
  at: number[];
}

/** The lines `oldText` covers when the file's own line ends and indentation are ignored, if that is one place. */
function looseMatch(fileLines: readonly string[], oldText: string): { from: number; to: number } | undefined {
  const squash = (line: string): string => line.replace(/\s+/g, " ").trim();
  const wanted = splitLines(oldText).map(squash);
  while (wanted[0] === "") wanted.shift();
  while (wanted.at(-1) === "") wanted.pop();
  if (wanted.length === 0) return undefined;
  const have = fileLines.map(squash);
  const found: number[] = [];
  for (let i = 0; i + wanted.length <= have.length && found.length < 2; i += 1) {
    if (wanted.every((line, k) => have[i + k] === line)) found.push(i);
  }
  return found.length === 1 ? { from: found[0]!, to: found[0]! + wanted.length } : undefined;
}

const SHOWN_LINES = 40;

/** Replace text in `before` (the content of `path`) and return the change as a unified diff. */
export function textEditPatch(path: string, before: string, edit: TextEdit): TextEditResult {
  let { oldText, newText } = edit;
  if (oldText.length === 0) return { problem: "old_string is empty but the file has content; copy the text to replace from the file" };
  if (oldText === newText) return { problem: "old_string and new_string are the same, so there is nothing to change" };
  // A model writes \n; a file with Windows line ends keeps its own.
  if (before.includes("\r\n") && !oldText.includes("\r")) {
    oldText = oldText.replaceAll("\n", "\r\n");
    newText = newText.replace(/\r?\n/g, "\r\n");
  }
  const found = occurrences(before, oldText);
  const lines = splitLines(before);
  if (found.length === 0) {
    const near = looseMatch(lines, oldText);
    if (near !== undefined && near.to - near.from <= SHOWN_LINES) {
      return {
        problem:
          `old_string differs from the file only in spaces, tabs or line breaks. Lines ${near.from + 1}-${near.to} of the file are:\n` +
          lines.slice(near.from, near.to).join(""),
      };
    }
    return { problem: "old_string is not in the file. Read the file again and copy the text exactly, without line numbers" };
  }
  if (found.length > 1 && !edit.replaceAll) {
    return { problem: `old_string occurs ${found.length} times. Add surrounding lines to make it unique, or set replace_all to true` };
  }

  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length;
  }
  const lineAt = (position: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= position) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const startOf = (line: number): number => starts[line] ?? before.length;
  const replaced = (region: Region): string => {
    let out = "";
    let cursor = startOf(region.from);
    for (const at of region.at) {
      out += before.slice(cursor, at) + newText;
      cursor = at + oldText.length;
    }
    return out + before.slice(cursor, startOf(region.to));
  };

  // Matches whose hunks would touch share one hunk.
  const regions: Region[] = [];
  for (const at of found) {
    const from = lineAt(at);
    const to = lineAt(at + oldText.length - 1) + 1;
    const last = regions.at(-1);
    if (last !== undefined && from <= last.to + 2 * CONTEXT_LINES) {
      last.to = Math.max(last.to, to);
      last.at.push(at);
    } else regions.push({ from, to, at: [at] });
  }

  let patch = `--- ${headerPath("a", path)}\n+++ ${headerPath("b", path)}\n`;
  let shift = 0;
  for (const region of regions) {
    // A replacement that swallowed a line end joins the next line, which then changes too.
    const text = replaced(region);
    if (text.length > 0 && !text.endsWith("\n") && region.to < lines.length) region.to += 1;
    let removed = lines.slice(region.from, region.to);
    let added = splitLines(replaced(region));
    let from = region.from;
    while (removed.length > 0 && added.length > 0 && removed[0] === added[0]) {
      removed = removed.slice(1);
      added = added.slice(1);
      from += 1;
    }
    while (removed.length > 0 && added.length > 0 && removed.at(-1) === added.at(-1)) {
      removed = removed.slice(0, -1);
      added = added.slice(0, -1);
    }
    const head = lines.slice(Math.max(0, from - CONTEXT_LINES), from);
    const tail = lines.slice(from + removed.length, from + removed.length + CONTEXT_LINES);
    const start = from - head.length;
    const around = head.length + tail.length;
    patch +=
      `@@ -${range(start, removed.length + around)} +${range(start + shift, added.length + around)} @@\n` +
      head.map((l) => diffLine(" ", l)).join("") +
      removed.map((l) => diffLine("-", l)).join("") +
      added.map((l) => diffLine("+", l)).join("") +
      tail.map((l) => diffLine(" ", l)).join("");
    shift += added.length - removed.length;
  }
  return { patch };
}

// --- wrong line counts ------------------------------------------------------

/** Where a hunk body that starts at `from` ends, by what the lines look like. */
function bodyEnd(lines: readonly string[], from: number): number {
  let end = from;
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") === true) break;
    if (line !== "" && !/^[ +\-\\]/.test(line)) break;
    // A bare empty line is an empty context line only when more of the hunk follows it.
    if (line !== "") end = i + 1;
  }
  return end;
}

function countBody(body: readonly string[]): { old: number; new: number } {
  const count = { old: 0, new: 0 };
  for (const line of body) {
    if (line.startsWith("\\")) continue;
    if (!line.startsWith("+")) count.old += 1;
    if (!line.startsWith("-")) count.new += 1;
  }
  return count;
}

/** True when the header's counts end the body at a place where a hunk may end. */
function countsFit(lines: readonly string[], from: number, old: number, next: number): boolean {
  let i = from;
  while (old > 0 || next > 0) {
    const line = lines[i];
    if (line === undefined || (line !== "" && !/^[ +\-\\]/.test(line))) return false;
    if (line.startsWith("\\")) {
      i += 1;
      continue;
    }
    if (!line.startsWith("+")) old -= 1;
    if (!line.startsWith("-")) next -= 1;
    if (old < 0 || next < 0) return false;
    i += 1;
  }
  while (lines[i]?.startsWith("\\") === true) i += 1;
  const after = lines[i];
  if (after === undefined || after === "") return bodyEnd(lines, i) <= i;
  return !/^[ +-]/.test(after) || (after.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") === true);
}

/**
 * Correct the line counts in `@@` headers. Models get the lines right and the counts wrong, and git calls
 * such a patch corrupt. A patch whose counts are right is returned unchanged, byte for byte.
 */
export function recountPatch(patch: string): string {
  const lines = patch.split("\n");
  let named = false;
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.startsWith("+++ ") || line.startsWith("diff --git ")) named = true;
    const header = named ? HUNK_HEADER.exec(line.replace(/\r$/, "")) : null;
    if (header === null) continue;
    const old = Number(header[2] ?? 1);
    const next = Number(header[4] ?? 1);
    const end = bodyEnd(lines, i + 1);
    if (!countsFit(lines, i + 1, old, next)) {
      const count = countBody(lines.slice(i + 1, end));
      lines[i] = `@@ -${header[1]},${count.old} +${header[3]},${count.new} @@${header[5]}${line.endsWith("\r") ? "\r" : ""}`;
      changed = true;
    }
    i = Math.max(i, end - 1);
  }
  return changed ? lines.join("\n") : patch;
}
