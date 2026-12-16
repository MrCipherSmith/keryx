import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/Button";
import { DiffLines, highlightDiffLines } from "../components/diff/DiffLines";
import { languageForPath } from "../components/highlight";
import type { NumberedDiffLine } from "../components/unifiedDiff";
import type { FileDiff } from "../platform/commands";
import { extendSelection } from "../panels/ChangesPanel";
import type { LineComment } from "../session/lineComments";
import { BlameCell } from "./BlameGutter";
import { buildReviewComment } from "./reviewComments";
import { SplitDiff } from "./SplitDiff";
import type { BaseRef, BlameLine } from "./types";

const LINE_CAP = 3000;

export interface ReviewDiffProps {
  diff: FileDiff;
  /** `numberedDiffLines` of `diff.text`, computed once by the caller (it also counts the hunks). */
  lines: readonly NumberedDiffLine[];
  base: BaseRef | null;
  layout: "unified" | "split";
  wrap: boolean;
  /** The authors column: old-side blame for context and removed lines, new-side blame for added lines. */
  blame: { on: boolean; old: Record<number, BlameLine>; new: Record<number, BlameLine> };
  canComment: boolean;
  /** Add the comment to the next message; false when it could not be added. */
  onComment?: (comment: LineComment) => boolean;
  /** 1-based hunk to bring into view. */
  cursor: number;
}

type Side = "new" | "old";
type Selection = ReturnType<typeof extendSelection>;

/** The text of the open file's diff in the chosen layout, with line comments, an authors column and the current hunk marked. */
export function ReviewDiff({ diff, lines, base, layout, wrap, blame, canComment, onComment, cursor }: ReviewDiffProps) {
  const [shown, setShown] = useState(LINE_CAP);
  const [sel, setSel] = useState<Selection | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => lines.slice(0, shown), [lines, shown]);
  const html = useMemo(() => highlightDiffLines(visible, languageForPath(diff.path)), [visible, diff.path]);
  // The diff changed under an open selection (a re-read): the line numbers may no longer mean the same lines.
  useEffect(() => setSel(null), [diff.text, base?.fromRev, base?.toRev]);

  // The current hunk is marked and scrolled into view; a hunk beyond the shown lines is not drawn yet.
  useEffect(() => {
    const heads = root.current?.querySelectorAll<HTMLElement>(".changes-line.changes-hunk");
    if (!heads) return;
    heads.forEach((h) => h.removeAttribute("data-current-hunk"));
    const el = heads[cursor - 1];
    if (!el) return;
    el.setAttribute("data-current-hunk", "true");
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [cursor, visible, layout, diff.path]);

  if (diff.binary) return <div className="changes-note">Binary file; no diff to show.</div>;
  if (diff.tooLarge) return <div className="changes-note">This diff is too large to show.</div>;
  if (lines.length === 0) return <div className="changes-note">No textual changes.</div>;

  const numberOf = (l: NumberedDiffLine, side: Side) => (side === "new" ? l.newNo : l.oldNo);
  const inSel = (l: NumberedDiffLine) => {
    if (!sel) return false;
    const n = numberOf(l, sel.side);
    return n !== undefined && n >= sel.start && n <= sel.end;
  };
  let formAfter = -1;
  if (sel) visible.forEach((l, i) => { if (numberOf(l, sel.side) === sel.end) formAfter = i; });
  const pick = (side: Side, line: number, shift: boolean) => {
    setNotice(null);
    setSel((cur) => extendSelection(cur, side, line, shift));
  };
  const submit = () => {
    if (!sel || !text.trim() || !onComment) return;
    const ok = onComment(buildReviewComment(base, { path: diff.path, startLine: sel.start, endLine: sel.end, side: sel.side, text: text.trim() }));
    if (ok) {
      setSel(null);
      setText("");
      setNotice({ ok: true, text: "Comment added to your next message." });
    } else setNotice({ ok: false, text: "The comment could not be added." });
  };
  const authorOf = (l: NumberedDiffLine): BlameLine | undefined => {
    if (l.kind === "add") return l.newNo === undefined ? undefined : blame.new[l.newNo];
    if (l.kind === "del" || l.kind === "ctx") return l.oldNo === undefined ? undefined : blame.old[l.oldNo];
    return undefined;
  };
  const Diff = layout === "split" ? SplitDiff : DiffLines;

  return (
    <div ref={root} className={`review-lines${wrap ? " is-wrapped" : ""}`}>
      {notice ? <div className={`changes-note${notice.ok ? "" : " changes-error"}`} role={notice.ok ? "status" : "alert"}>{notice.text}</div> : null}
      <Diff
        lines={visible}
        html={html}
        ariaLabel={`Diff of ${diff.path}`}
        isSelected={inSel}
        canPick={canComment && !!onComment}
        onPickLine={pick}
        renderMeta={blame.on ? (_i, l) => <BlameCell line={authorOf(l)} /> : undefined}
        renderAfter={(i) => (sel && i === formAfter ? (
          <form className="changes-comment" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <label className="changes-comment-label">
              Comment on {sel.side === "old" ? "old " : ""}line{sel.end > sel.start ? `s ${sel.start}-${sel.end}` : ` ${sel.start}`}
              <textarea
                rows={2}
                value={text}
                autoFocus
                placeholder="What should change here?"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setSel(null); }
                  else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
                }}
              />
            </label>
            <div className="changes-comment-actions">
              <Button type="button" size="sm" onClick={() => setSel(null)}>Cancel</Button>
              <Button type="submit" size="sm" variant="primary" disabled={!text.trim()}>Add comment</Button>
            </div>
          </form>
        ) : null)}
      />
      {lines.length > shown ? (
        <Button type="button" size="sm" className="changes-more" onClick={() => setShown((n) => n + LINE_CAP)}>
          Show {Math.min(LINE_CAP, lines.length - shown)} more lines
        </Button>
      ) : null}
    </div>
  );
}
