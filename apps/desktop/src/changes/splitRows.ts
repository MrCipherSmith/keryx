// Side-by-side rows of a unified diff (change review spec §4). Pure, so it is unit-tested alone.

import type { NumberedDiffLine } from "../components/unifiedDiff";

export type SplitSide = "old" | "new";

/** One column's content of a row. It keeps its side and number so a comment picked here carries that side. */
export interface SplitCell {
  side: SplitSide;
  kind: "ctx" | "add" | "del";
  /** The line number on `side`; absent for a context line the diff gave no number. */
  no?: number;
  /** Index of the line in the input array (for highlight lookup and `renderAfter`). */
  index: number;
  line: NumberedDiffLine;
}

export type SplitRow =
  /** A hunk header or meta line, drawn across both columns. */
  | { type: "span"; index: number; line: NumberedDiffLine }
  /** `left` is the old side, `right` the new one; null is an empty cell. */
  | { type: "pair"; left: SplitCell | null; right: SplitCell | null };

function cell(line: NumberedDiffLine, index: number, side: SplitSide): SplitCell {
  const kind = line.kind === "add" ? "add" : line.kind === "del" ? "del" : "ctx";
  const no = side === "old" ? line.oldNo : line.newNo;
  return no === undefined ? { side, kind, index, line } : { side, kind, no, index, line };
}

/**
 * Context lines sit on both sides. Within a change block the deletions pair with the additions in order;
 * the surplus ones face an empty cell. Hunk headers and meta lines span both columns.
 */
export function splitRows(lines: readonly NumberedDiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: number[] = [];
  let adds: number[] = [];
  const flush = (): void => {
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        type: "pair",
        left: d === undefined ? null : cell(lines[d] as NumberedDiffLine, d, "old"),
        right: a === undefined ? null : cell(lines[a] as NumberedDiffLine, a, "new"),
      });
    }
    dels = [];
    adds = [];
  };
  lines.forEach((line, i) => {
    if (line.kind === "del") dels.push(i);
    else if (line.kind === "add") adds.push(i);
    else if (line.kind === "ctx") {
      flush();
      rows.push({ type: "pair", left: cell(line, i, "old"), right: cell(line, i, "new") });
    } else {
      flush();
      rows.push({ type: "span", index: i, line });
    }
  });
  flush();
  return rows;
}
