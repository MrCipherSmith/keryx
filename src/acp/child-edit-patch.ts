// What a managed child's file edit changes, as a patch: the form keryx's own edit cards read (`diff-summary.ts`).
//
// Claude Code names its edit by the text it replaces and codex by a list of changes, so a card that shows only the call's
// arguments cannot say which files it touches or what is added and removed. The patch is for reading only: the child's own
// tool makes the edit. It is built from the file as it is in the child's worktree when the question is asked. Undefined
// whenever keryx cannot tell what the edit does (a file that is no plain text, a text that does not match, a path outside
// the worktree); the card then shows the call as it came.

import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ChildEditChange, ChildPermissionRequest } from "./child-channel-gate";

/** A larger file is not read for a card. */
const FILE_MAX_BYTES = 1_000_000;
const CONTEXT_LINES = 3;

interface Side {
  readonly lines: readonly string[];
  /** The last line has no line break. */
  readonly open: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The path under `worktree`, with `/`; undefined when it is outside it or could not stand on a patch's header line. */
function relativeTo(worktree: string, file: string): string | undefined {
  const relative = path.relative(worktree, path.resolve(worktree, file)).split(path.sep).join("/");
  const outside = relative === "" || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative);
  return outside || /["\\]|\p{Cc}/u.test(relative) ? undefined : relative;
}

/** The file's text; null when there is none; undefined when it is no plain text file keryx may read here. */
function textOf(file: string): string | null | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return undefined;
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
    return text.includes("\0") ? undefined : text;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

function sideOf(text: string | null): Side {
  if (text === null || text === "") return { lines: [], open: false };
  const open = !text.endsWith("\n");
  return { lines: (open ? text : text.slice(0, -1)).split("\n"), open };
}

/** A line with its end: a last line without a line break differs from the same line with one. */
function lineAt(side: Side, at: number): string {
  return `${side.lines[at]}${side.open && at === side.lines.length - 1 ? "" : "\n"}`;
}

function rows(mark: string, side: Side, start: number, end: number): string[] {
  const out: string[] = [];
  for (let at = start; at < end; at += 1) {
    out.push(`${mark}${side.lines[at]}`);
    if (side.open && at === side.lines.length - 1) out.push("\\ No newline at end of file");
  }
  return out;
}

/** One file's part of the patch: a single hunk from the first changed line to the last. */
function filePatch(file: string, before: string | null, after: string | null): string | undefined {
  if (before === after) return undefined;
  const old = sideOf(before);
  const next = sideOf(after);
  const shorter = Math.min(old.lines.length, next.lines.length);
  let head = 0;
  while (head < shorter && lineAt(old, head) === lineAt(next, head)) head += 1;
  let tail = 0;
  while (tail < shorter - head && lineAt(old, old.lines.length - 1 - tail) === lineAt(next, next.lines.length - 1 - tail)) tail += 1;

  const from = Math.max(0, head - CONTEXT_LINES);
  const oldTail = old.lines.length - tail;
  const nextTail = next.lines.length - tail;
  const after3 = Math.min(tail, CONTEXT_LINES);
  const range = (count: number): string => `${count === 0 ? from : from + 1},${count}`;
  const body = [...rows(" ", old, from, head), ...rows("-", old, head, oldTail), ...rows("+", next, head, nextTail), ...rows(" ", old, oldTail, oldTail + after3)];
  const lines = [`diff --git a/${file} b/${file}`];
  if (before === null) lines.push("new file mode 100644");
  if (after === null) lines.push("deleted file mode 100644");
  if (body.length > 0) {
    lines.push(before === null ? "--- /dev/null" : `--- a/${file}`, after === null ? "+++ /dev/null" : `+++ b/${file}`);
    lines.push(`@@ -${range(oldTail + after3 - from)} +${range(nextTail + after3 - from)} @@`, ...body);
  }
  return `${lines.join("\n")}\n`;
}

/** The text after one replacement as Claude Code makes it; undefined when it would refuse it, or when keryx cannot tell. */
function replaced(text: string | null, edit: unknown): string | undefined {
  if (!isRecord(edit)) return undefined;
  const { old_string: from, new_string: to } = edit;
  if (typeof from !== "string" || typeof to !== "string") return undefined;
  if (from === "") return text === null || text === "" ? to : undefined;
  if (text === null) return undefined;
  const parts = text.split(from);
  return parts.length === 2 || (parts.length > 2 && edit["replace_all"] === true) ? parts.join(to) : undefined;
}

function claudeResult(tool: string, input: Record<string, unknown>, before: string | null): string | undefined {
  if (tool === "Write") return typeof input["content"] === "string" ? input["content"] : undefined;
  if (tool === "Edit") return replaced(before, input);
  if (tool !== "MultiEdit" || !Array.isArray(input["edits"])) return undefined;
  let text: string | null = before;
  for (const edit of input["edits"]) {
    const next = replaced(text, edit);
    if (next === undefined) return undefined;
    text = next;
  }
  return text ?? undefined;
}

function claudePatch(request: ChildPermissionRequest, worktree: string): string | undefined {
  if (!isRecord(request.input) || typeof request.input["file_path"] !== "string") return undefined;
  const file = relativeTo(worktree, request.input["file_path"]);
  if (file === undefined) return undefined;
  const before = textOf(path.join(worktree, file));
  if (before === undefined) return undefined;
  const after = claudeResult(request.tool, request.input, before);
  return after === undefined ? undefined : filePatch(file, before, after);
}

/** Codex sends an update as the hunks of a unified diff, and an added or deleted file as its whole text. */
function codexPatch(change: ChildEditChange, worktree: string): string | undefined {
  const file = relativeTo(worktree, change.path);
  if (file === undefined || change.diff === undefined || change.movedTo !== undefined) return undefined;
  if (change.kind === "add") return filePatch(file, null, change.diff);
  if (change.kind === "delete") return filePatch(file, change.diff, null);
  if (change.kind !== "update" || !change.diff.startsWith("@@ -")) return undefined;
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${change.diff}${change.diff.endsWith("\n") ? "" : "\n"}`;
}

export function childEditPatch(request: ChildPermissionRequest, worktree: string): string | undefined {
  if (request.kind !== "edit") return undefined;
  if (request.changes === undefined) return claudePatch(request, worktree);
  // Every path the request names must be one of the changes: codex may also ask to write under a folder of its choice.
  const named = new Set(request.changes.map((change) => change.path));
  if (request.changes.length === 0 || request.paths.some((asked) => !named.has(asked))) return undefined;
  const parts = request.changes.map((change) => codexPatch(change, worktree));
  return parts.includes(undefined) ? undefined : parts.join("");
}
