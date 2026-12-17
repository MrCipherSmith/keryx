import { useMemo, type ReactNode } from "react";
import { highlightDiffLines, type DiffLinesProps } from "../components/diff/DiffLines";
import { splitRows, type SplitCell, type SplitRow } from "./splitRows";

/** Same props as `DiffLines`, so the review view can switch layouts. */
export type SplitDiffProps = DiffLinesProps;

const ROW_STYLE = { display: "grid", gridTemplateColumns: "3.5rem minmax(0, 1fr) 3.5rem minmax(0, 1fr)" } as const;
const ROW_STYLE_META = { display: "grid", gridTemplateColumns: "var(--blame-w, 26ch) 3.5rem minmax(0, 1fr) 3.5rem minmax(0, 1fr)" } as const;

/** The rows of a side-by-side diff: old on the left, new on the right; a slot under any row. */
export function SplitDiff({ lines, language, html, isSelected, onPickLine, canPick = false, renderAfter, renderMeta, ariaLabel }: SplitDiffProps) {
  const rows = useMemo(() => splitRows(lines), [lines]);
  const computed = useMemo(() => (html ? null : highlightDiffLines(lines, language)), [html, lines, language]);
  const cells = html ?? computed ?? [];
  const pickable = canPick && !!onPickLine;

  const after = (...cs: (SplitCell | null)[]): ReactNode[] => {
    const seen = new Set<number>();
    const out: ReactNode[] = [];
    for (const c of cs) {
      if (!c || seen.has(c.index)) continue;
      seen.add(c.index);
      out.push(<div key={c.index}>{renderAfter?.(c.index, c.line) ?? null}</div>);
    }
    return out;
  };

  const part = (c: SplitCell | null, side: "old" | "new"): ReactNode[] => {
    if (!c) return [<span key={`g${side}`} className={`changes-gutter changes-gutter-${side}`} />, <span key={`c${side}`} className="changes-code changes-empty" />];
    const sel = isSelected?.(c.line) ? " is-selected" : "";
    const h = cells[c.index];
    const no = c.no;
    const gutter =
      no === undefined ? (
        <span key={`g${side}`} className={`changes-gutter changes-gutter-${side}`} />
      ) : pickable ? (
        <button
          key={`g${side}`}
          type="button"
          className={`changes-gutter changes-gutter-${side} is-pickable${sel}`}
          aria-label={`Comment on ${side} line ${no}`}
          title="Click to comment; Shift-click extends the range"
          onClick={(e) => onPickLine?.(side, no, e.shiftKey)}
        >
          {no}
        </button>
      ) : (
        <span key={`g${side}`} className={`changes-gutter changes-gutter-${side}${sel}`}>
          {no}
        </span>
      );
    const code = h ? (
      <span key={`c${side}`} className={`changes-code hljs changes-${c.kind}${sel}`}>
        <span className="changes-sign">{c.line.text[0]}</span>
        <span dangerouslySetInnerHTML={{ __html: h }} />
      </span>
    ) : (
      <span key={`c${side}`} className={`changes-code changes-${c.kind}${sel}`}>
        {c.line.text || " "}
      </span>
    );
    return [gutter, code];
  };

  const row = (r: SplitRow, i: number): ReactNode =>
    r.type === "span" ? (
      <div key={i} className="changes-row-group">
        <div className={`changes-line changes-${r.line.kind}`}>
          {renderMeta?.(r.index, r.line) ?? null}
          <span className="changes-code">{r.line.text || " "}</span>
        </div>
        <div>{renderAfter?.(r.index, r.line) ?? null}</div>
      </div>
    ) : (
      <div key={i} className="changes-row-group">
        <div className="changes-line changes-split-row" style={renderMeta ? ROW_STYLE_META : ROW_STYLE}>
          {renderMeta ? ((c) => (c ? renderMeta(c.index, c.line) : <span className="changes-blame" />))(r.left ?? r.right) : null}
          {part(r.left, "old")}
          {part(r.right, "new")}
        </div>
        {after(r.left, r.right)}
      </div>
    );

  return (
    <div className="changes-lines changes-split" role="group" aria-label={ariaLabel}>
      {rows.map(row)}
    </div>
  );
}
