// The body of a unified diff's hunk, counted by its `@@` header. Every reader of a diff's file headers needs it: a
// removed `-- x` line is `--- x` in the diff and an added `++ y` line is `+++ y`, the very shape of a file header.

export type DiffHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number };

/**
 * Counts the body lines of the hunk being read, so a content line that starts with `--- ` or `+++ ` (a removed
 * `-- comment` or an added `++ x`) is never read as a file header. Header lines are parsed only while no hunk body
 * is open.
 */
export class HunkBodyTracker {
  private oldLeft = 0;
  private newLeft = 0;

  /** True when `line` is a body line of the open hunk (and consumes it). */
  consume(line: string): boolean {
    if (this.oldLeft <= 0 && this.newLeft <= 0) return false;
    // A body line starts with ' ', '+', '-' or '\'; anything else (`diff --git`, `@@`, a truncated hunk) ends the body.
    if (line !== "" && !/^[ +\-\\]/.test(line)) {
      this.reset();
      return false;
    }
    if (line.startsWith("\\")) return true; // "\ No newline at end of file"
    if (line.startsWith("-")) this.oldLeft -= 1;
    else if (line.startsWith("+")) this.newLeft -= 1;
    else {
      this.oldLeft -= 1;
      this.newLeft -= 1;
    }
    return true;
  }

  /** Opens a hunk body from its `@@` header; returns the parsed hunk, or undefined when `line` is not one. */
  open(line: string): DiffHunk | undefined {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match === null) return undefined;
    const hunk = {
      oldStart: Number(match[1]),
      oldLines: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newLines: match[4] === undefined ? 1 : Number(match[4]),
    };
    this.oldLeft = hunk.oldLines;
    this.newLeft = hunk.newLines;
    return hunk;
  }

  reset(): void {
    this.oldLeft = 0;
    this.newLeft = 0;
  }
}

/**
 * The lines of `patch` that are not hunk content: file headers, hunk headers and whatever stands between them. A hunk
 * counts only after a file header: `git apply` refuses a patch with a hunk before one, and a stray `@@` line must not
 * hide the headers under it.
 */
export function linesOutsideHunks(patch: string): string[] {
  const body = new HunkBodyTracker();
  let named = false;
  return patch.split(/\r?\n/).filter((line) => {
    if (body.consume(line)) return false;
    if (/^(?:diff --git|\+\+\+) /.test(line)) named = true;
    else if (named) body.open(line);
    return true;
  });
}
