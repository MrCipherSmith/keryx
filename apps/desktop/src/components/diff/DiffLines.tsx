import { memo, useMemo, type ReactNode } from "react";
import { highlightToHtml } from "../highlight";
import type { NumberedDiffLine } from "../unifiedDiff";

export type DiffSide = "new" | "old";

export interface DiffLinesProps {
  /** The numbered diff lines to draw; the caller slices them when it caps how many are shown. */
  lines: readonly NumberedDiffLine[];
  /** Highlight language for the code cells; no highlighting when absent. Ignored when `html` is given. */
  language?: string | null;
  /** Highlighted HTML per line (same index as `lines`; null for a line drawn as plain text). Overrides `language`. */
  html?: readonly (string | null)[];
  /** True for a line drawn as selected. */
  isSelected?: (line: NumberedDiffLine) => boolean;
  /** A click on a line number; `shift` is whether Shift was held. Needs `canPick`. */
  onPickLine?: (side: DiffSide, line: number, shift: boolean) => void;
  /** Whether the line numbers are buttons that pick a line. */
  canPick?: boolean;
  /** Content drawn directly under the row at `index` (a comment form, an "Ask" form). */
  renderAfter?: (index: number, line: NumberedDiffLine) => ReactNode;
  /** A leading cell of the row at `index` (the review view's authors column). Nothing is drawn when absent. */
  renderMeta?: (index: number, line: NumberedDiffLine) => ReactNode;
  /** Accessible name of the group of rows. */
  ariaLabel: string;
}

/** The highlighted HTML of each line's code (without its +/-/space sign); null where a line is not code. */
export function highlightDiffLines(lines: readonly NumberedDiffLine[], language: string | null | undefined): (string | null)[] {
  return lines.map((l) => ((l.kind === "add" || l.kind === "del" || l.kind === "ctx") && language ? highlightToHtml(l.text.slice(1), language) : null));
}

/** The rows of a unified diff: two line-number gutters, a highlighted code cell, and a slot under any row. */
export function DiffLines({ lines, language, html, isSelected, onPickLine, canPick = false, renderAfter, renderMeta, ariaLabel }: DiffLinesProps) {
  const computed = useMemo(() => (html ? null : highlightDiffLines(lines, language)), [html, lines, language]);
  const cells = html ?? computed ?? [];
  const pickable = canPick && !!onPickLine;
  const pick = onPickLine ?? noPick;
  return (
    <div className="changes-lines" role="group" aria-label={ariaLabel}>
      {lines.map((l, i) => (
        <div key={i} className="changes-row-group">
          <div className={`changes-line changes-${l.kind}${isSelected?.(l) ? " is-selected" : ""}`}>
            {renderMeta?.(i, l) ?? null}
            <Gutter line={l} side="old" enabled={pickable} onPick={pick} />
            <Gutter line={l} side="new" enabled={pickable} onPick={pick} />
            {cells[i] ? (
              <span className="changes-code hljs">
                <span className="changes-sign">{l.text[0]}</span>
                <span dangerouslySetInnerHTML={{ __html: cells[i] ?? "" }} />
              </span>
            ) : (
              <span className="changes-code">{l.text || " "}</span>
            )}
          </div>
          {renderAfter?.(i, l) ?? null}
        </div>
      ))}
    </div>
  );
}

function noPick(): void {}

const Gutter = memo(function Gutter({ line, side, enabled, onPick }: { line: NumberedDiffLine; side: DiffSide; enabled: boolean; onPick: (side: DiffSide, line: number, shift: boolean) => void }) {
  const n = side === "new" ? line.newNo : line.oldNo;
  if (n === undefined) return <span className={`changes-gutter changes-gutter-${side}`} />;
  return enabled ? (
    <button
      type="button"
      className={`changes-gutter changes-gutter-${side} is-pickable`}
      aria-label={`Comment on ${side} line ${n}`}
      title="Click to comment; Shift-click extends the range"
      onClick={(e) => onPick(side, n, e.shiftKey)}
    >
      {n}
    </button>
  ) : (
    <span className={`changes-gutter changes-gutter-${side}`}>{n}</span>
  );
});
